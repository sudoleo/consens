/**
 * "Go on at 14:00": the person's order to go on once a used-up plan is free
 * again (docs/connect.md, "Weitermachen, sobald es wieder geht"). One click is
 * one order: it is written down with what the click was allowed, goes out once,
 * and is asked again then whether all of that still holds. What cannot go on
 * lapses, and the chat says so. Nothing here begins without such a click, asks
 * another plan or tries a second time.
 */
import { above, keyed, publicProject } from "./access.mjs";
import { UNKNOWN } from "./providers/index.mjs";
import { resumable } from "./resume.mjs";
import { helping } from "./tasks.mjs";

const KIND = "limit";
const PREFIX = `${KIND}:`;
/** The providers' clocks and this one are not the same. */
const AFTER = 60_000;
/** A night: whoever asks for it in the evening has it in the morning, also with the lid closed. */
export const WAITS = 8 * 3600_000;
/** After waking up, the line and the provider need a moment. */
const LOOK_AGAIN = 30_000;

/** Nobody may have looked at these plans for hours. */
export async function askAfresh(providers, plans) {
  for (const plan of plans) {
    await providers.seen(plan);
    await providers.fresh(plan);
  }
}

/** Whether an order can go to its plans now, `who` being the accounts it was given for: "", "wait" where that can still come, else why not. */
export function planState(providers, plans, who) {
  for (const plan of plans) {
    const state = providers.unready(plan);
    if (providers.account(plan) === UNKNOWN || (state && !["signed_out", "not_eligible"].includes(state))) return "wait";
    if (state === "not_eligible") return "failed";
    if (state || providers.account(plan) !== who[plan]) return "account";
  }
  // Another window is full by now, or all of it has been used since.
  return plans.some((plan) => providers.usedUp(plan)) ? "limit" : "";
}

export class Later {
  /** `linked()`: whether consens can be reached, or nobody could press Stop. `go(chat, body, right)` asks the question (api.mjs) and resolves to "" or the code of the refusal. */
  constructor({ clock, runs, providers, access, linked, go, after = AFTER, waits = WAITS, again = LOOK_AGAIN, log = () => {} }) {
    Object.assign(this, { clock, runs, store: runs.store, providers, access, linked, go, after, waits, again, log });
    /** Chat to its order while that is looked at: it stands in no file any more. */
    this.at = new Map();
    clock.on(KIND, {
      ring: ({ id, data }) => this.ring(id.slice(PREFIX.length), data),
      missed: ({ id, data }) => this.lapse(id.slice(PREFIX.length), data, "late"),
    });
  }

  /** The order of a chat, or null. `at` is when its plan is free again, in ms. */
  of(chat) {
    return this.at.get(chat) || this.clock.get(PREFIX + chat)?.data || null;
  }

  get chats() {
    return [...new Set([...this.at.keys(), ...this.clock.of(KIND).map(({ id }) => id.slice(PREFIX.length))])];
  }

  /** The turn a chat ends with, if it is one that stopped at a limit. */
  stopped(chat) {
    const known = this.store.get(chat);
    if (!known || known.temporary || known.parent || known.side_of || this.runs.running.has(chat) || this.runs.going.has(chat)) return null;
    const turn = this.store.turn(chat, known.turn_count);
    return turn?.status === "failed" && turn.agent_failure?.code === "limit_reached" ? turn : null;
  }

  plans(turn) {
    const { selection, several } = turn.agent_settings;
    return [...new Set((several || [selection]).map(({ model_id: id }) => id.split(":")[1]))];
  }

  /** When all plans the question goes to are free again, in ms, 0 where nobody knows. */
  free(turn) {
    const times = this.plans(turn).map((plan, index) => this.providers.freeAgain(plan, index ? 0 : Date.parse(turn.agent_failure.resets_at) / 1000));
    return Math.max(0, ...times.filter(Boolean)) * 1000;
  }

  /** Writes the order down. `right` is what the click was allowed: `{ place, device, signed }`. Returns "" or why there is none. */
  async set(chat, turnId, right, { question, timezone, check }) {
    const first = this.stopped(chat);
    if (first?.id !== turnId) return "not_resumable";
    const plans = [...new Set([...this.plans(first), /^plan:(claude|chatgpt):/.exec(check?.model_id || "")?.[1]].filter(Boolean))];
    const signedIn = this.providers.now();
    const who = Object.fromEntries(await Promise.all(plans.map(async (plan) => [plan, await this.providers.chosen(plan, signedIn)])));
    const turn = this.stopped(chat);
    if (turn?.id !== turnId) return "not_resumable";
    if (this.plans(turn).some((plan) => !who[plan] || who[plan] === UNKNOWN)) return "signed_out";
    const at = this.free(turn);
    if (!at) return "reset_unknown";
    if (at <= Date.now()) return "free_again";
    const { device, signed } = right;
    this.keep(chat, { at, turn: turnId, question, timezone, check, who, device, signed, connection: this.access.device, until: at + this.waits,
      shown: { provider: turn.provider, request: turn.client_request_id, ...helping(turn), ...(turn.agent_failure.resumable ? { resumable: true } : {}) } }, at + this.after);
    this.mark(chat, turn, "");
    this.runs.tasks.changed(chat);
    return "";
  }

  keep(chat, order, at) {
    this.clock.set({ id: PREFIX + chat, kind: KIND, at, grace: Math.max(0, order.until - at), data: order });
  }

  /** The person takes it back, or something else happens in the chat. Returns whether there was one. */
  drop(chat) {
    if (!this.of(chat)) return false;
    this.at.delete(chat);
    this.clock.drop(PREFIX + chat);
    this.runs.tasks.changed(chat);
    return true;
  }

  dropAll() {
    for (const chat of this.chats) this.drop(chat);
  }

  async ring(chat, order) {
    this.at.set(chat, order);
    let left = "wait";
    try {
      left = await this.begin(chat, order);
    } catch (error) {
      this.log("later_failed", { chat, error: error.code || error.name });
      left = "failed";
    }
    // Taken back while it was looked at, or replaced.
    if (this.at.get(chat) !== order) return;
    if (left === "wait") {
      const next = Date.now() + this.again;
      try {
        if (next > order.until) left = "late";
        else this.keep(chat, order, next);
      } catch {
        left = "failed";
      }
    }
    this.at.delete(chat);
    if (left && left !== "wait") this.lapse(chat, order, left);
  }

  /** "" once it goes on, "wait" where that can still come, else why it lapses. */
  async begin(chat, order) {
    if (!this.linked()) return "wait";
    const first = this.stopped(chat);
    if (first?.id !== order.turn) return "gone";
    const plans = this.plans(first);
    await askAfresh(this.providers, plans);
    // Everything from here to the question is one moment.
    const turn = this.stopped(chat);
    if (this.at.get(chat) !== order || turn?.id !== order.turn) return "gone";
    const state = planState(this.providers, plans, order.who);
    if (state) return state;
    if (!this.rightful(chat, order)) return "access";
    const { selection, several, file_ids: files } = turn.agent_settings;
    const goesOn = !several && resumable(turn);
    const { id, access } = publicProject(this.store.get(chat));
    const reader = /^plan:(claude|chatgpt):/.exec(order.check?.model_id || "")?.[1];
    const code = await this.go(chat, {
      chat_id: chat, client_request_id: `later-${turn.id}`, question: goesOn ? order.question : turn.question, timezone: order.timezone,
      ...(goesOn ? { resume: true, turn: turn.id } : { file_ids: files }), ...selection, ...(several ? { models: several } : {}), project: { id, access },
      // Whoever is signed in there now was not asked for a check.
      check: reader && this.providers.account(reader) !== order.who[reader] ? undefined : order.check,
    }, { device: order.device, signed: order.signed });
    return code === "busy" ? "wait" : code && "failed";
  }

  /** What the click was allowed holds for this chat as it is now. */
  rightful(chat, { device, connection }) {
    const known = this.store.get(chat);
    const { id, access } = publicProject(known);
    if (connection !== this.access.device || !this.access.still({ access, id: access === "own" ? "" : id, device })) return false;
    return Boolean(device) || !(keyed(known) || above(access, "own"));
  }

  /** It does not go on: the card is back, and says why. */
  lapse(chat, order, why) {
    const turn = this.stopped(chat);
    this.log("later_lapsed", { chat, why });
    if (turn?.id === order.turn) {
      if (why === "limit") {
        const at = this.free(turn);
        turn.agent_failure.resets_at = at > Date.now() ? new Date(at).toISOString() : undefined;
      }
      this.mark(chat, turn, why);
      this.runs.news.tell(chat, "failed");
    }
    this.runs.tasks.changed(chat);
  }

  /** `why` stands in the turn and in the chat's news, or goes from both. */
  mark(chat, turn, why) {
    const { lapsed: before, ...failure } = turn.agent_failure;
    if (!why && !before) return;
    turn.agent_failure = { ...failure, ...(why ? { lapsed: why } : {}) };
    const known = this.store.get(chat);
    this.store.keep(why ? { ...this.runs.ended(known, turn), updated_at: new Date().toISOString() } : known, turn);
  }
}
