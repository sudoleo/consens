/**
 * "Go on at 14:00": the person's order to go on once a used-up plan is free
 * again (docs/connect.md, "Weitermachen, sobald es wieder geht"). One click is
 * one order: it is written down with what the click was allowed, goes out once,
 * and is asked again then whether all of that still holds. What cannot go on
 * lapses, and the chat says so. The order stands on the disk until one of the
 * two has happened, so a program that ends while it looks looks again. Nothing here tries a second
 * time for the same click, or asks another plan for it.
 *
 * The person can also order it ahead for this computer, for the limit that comes
 * while they sleep. It is off until they turn it on, and then only what they
 * asked goes on, with the rights it was asked with: once per refill, a few times
 * in a row at most, and no more once a try got nothing done.
 *
 * Where they let their plans be balanced (balancer.mjs), such an order can go
 * to another plan at once, or to the one that is free first. Which one, an AI
 * says when it is time, and the order stands until then. It is the same
 * order in everything else, so whatever takes one back takes this back too.
 */
import { above, keyed, publicProject } from "./access.mjs";
import { agree, copyTarget, departs, helperAccounts, sameTarget } from "./agreed.mjs";
import { forgetIn, readJson, writeJson } from "./paths.mjs";
import { checkBy, ROUNDS as ROUNDS_BALANCED } from "./balancer.mjs";
import { planModel } from "./providers/catalog.mjs";
import { UNKNOWN } from "./providers/index.mjs";
import { calledTool, resumable } from "./resume.mjs";
import { helping } from "./tasks.mjs";
import { say } from "./text.mjs";

const KIND = "limit";
const PREFIX = `${KIND}:`;
/** What the question of an order is sent as. One turn has one, so nothing goes out twice for it. */
const requestOf = (turn) => `later-${turn}`;
/** The providers' clocks and this one are not the same. */
const AFTER = 60_000;
/** A night: whoever asks for it in the evening has it in the morning, also with the lid closed. */
export const WAITS = 8 * 3600_000;
const DAY = 24 * 3600_000;
/** A week's limit comes back at some hour of some day, and the computer may be off for a weekend. */
export const WAITS_LONG = 3 * DAY;
/** So often one message goes on without another word from the person. */
export const ROUNDS = 3;
/** After waking up, the line and the provider need a moment. */
const LOOK_AGAIN = 30_000;
/** Another plan can take over at once. The end of the answer before has to be told first. */
const HOP = 1500;
/** A page may have wanted to take it back while this computer was away (plan-later.js leave), and hears a moment after consens that it is there. */
export const SETTLES = 10_000;

/** Nobody may have looked at these plans for hours. */
export async function askAfresh(providers, plans) {
  for (const plan of plans) {
    await providers.seen(plan);
    await providers.fresh(plan);
  }
}

/** Whether an order can go to its plans now, as it was agreed to (agreed.mjs): "", "wait" where that can still come, else why not. */
export function planState(providers, plans, agreed) {
  for (const plan of plans) {
    const state = providers.unready(plan), other = departs(providers, agreed, { plans: [plan] });
    if (other === "unsure" || providers.unconfirmed(plan) || (state && !["signed_out", "not_eligible"].includes(state))) return "wait";
    if (state === "not_eligible") return "failed";
    if (state || other) return "account";
  }
  // Another window is full by now, or all of it has been used since.
  return plans.some((plan) => providers.usedUp(plan)) ? "limit" : "";
}

export class Later {
  /** `linked()`: since when consens can be reached, 0 while it cannot and nobody could press Stop. `go(chat, body, right)` asks the question (api.mjs) and resolves to "" or the code of the refusal. */
  constructor({ clock, runs, providers, access, linked, go, file, after = AFTER, waits = WAITS, waitsLong = WAITS_LONG, again = LOOK_AGAIN, settles = SETTLES, hop = HOP, log = () => {} }) {
    Object.assign(this, { clock, runs, store: runs.store, providers, access, linked, go, file, after, waits, waitsLong, again, settles, hop, log });
    const { auto, lang } = readJson(file, null, { damaged: null }) || {};
    /** Whether it was ordered ahead for this computer, and in which language it is said to the AI then. */
    this.auto = auto === true;
    this.lang = lang === "de" ? "de" : "en";
    /** Chat to what stands for a click that is still looked at. It is gone once somebody takes it back. */
    this.asking = new Map();
    clock.on(KIND, {
      stays: true,
      ring: ({ id, data }) => this.ring(id.slice(PREFIX.length), data),
      missed: ({ id, data }) => this.lapse(id.slice(PREFIX.length), data, "late"),
    });
  }

  /** The order of a chat, or null. `at` is when its plan is free again, in ms. */
  of(chat) {
    return this.clock.get(PREFIX + chat)?.data || null;
  }

  /** The alarm is gone once the question is in line. Even after dispatch its session may need replacing. */
  running(chat) {
    const run = this.runs.running.get(chat);
    return run?.later?.order ? run : null;
  }

  /** The person writes while a chat is about to go on, on another plan or by itself after a wait, and nothing has gone out yet: their words count. */
  overtaken(chat) {
    const run = this.running(chat);
    if (run?.later.order.balance && !run.sentAt && !run.stopping) this.withdraw(chat);
  }

  /** The answer it is to go on with, also while the click is still looked at. */
  turnOf(chat) {
    return (this.of(chat) || this.asking.get(chat) || this.running(chat)?.later.order)?.turn || "";
  }

  /** Turned off, what it would have done by itself is not done either, also where that cannot be written down. What was clicked stays. */
  order(auto, lang) {
    if (auto) writeJson(this.file, { auto, lang });
    Object.assign(this, { auto, lang });
    if (auto) return;
    this.endAhead((order) => !order.balance);
    forgetIn(this.file, { auto, lang });
  }

  /** Nothing goes to another plan by itself any more. */
  unbalanced() { this.endAhead((order) => Boolean(order.balance)); }

  endAhead(which) {
    for (const chat of this.chats) if (this.of(chat).auto && which(this.of(chat))) this.drop(chat);
    for (const { chat } of this.runs.running.values()) {
      const order = this.running(chat)?.later.order;
      if (order?.auto && which(order)) this.withdraw(chat);
    }
  }

  /** Whether the switch an order comes from is still on. A click needs none. */
  wanted(order) { return !order.auto || (order.balance ? this.runs.balancer?.on === true : this.auto); }

  get chats() {
    return this.clock.of(KIND).map(({ id }) => id.slice(PREFIX.length));
  }

  /** The turn a chat ends with, if it is one that stopped at a limit. */
  stopped(chat) {
    const known = this.store.known(chat);
    if (!known || known.turn_count <= known.replacedThrough || this.runs.running.has(chat) || this.runs.going.has(chat)) return null;
    const turn = this.store.turn(chat, known.turn_count);
    return this.may(known, turn) ? turn : null;
  }

  /** What runs at set times has its next one. */
  may(chat, turn) {
    return !chat.temporary && !chat.parent && !chat.side_of && turn?.status === "failed" && turn.agent_failure?.code === "limit_reached" && !turn.agent_settings.planned;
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

  /**
   * An answer just ended at a limit, and it was ordered ahead that such go on.
   * Returns the order for that, `{ lapsed }` where it has come to an end, or null
   * where nothing goes by itself. With what the message was allowed, as with a click.
   */
  ahead(run, turn) {
    const chat = this.store.known(run.chat);
    if (!run.later || run.later.withdrawn || !this.may(chat, turn) || chat.archived_at) return null;
    const { check, signed, round, device } = run.later;
    const goes = this.runs.balancer?.ahead(chat, turn, run.later, run.who);
    if (goes?.lapsed) return goes;
    if (goes) return this.orderOf(turn, goes.at, { target: copyTarget(chat), question: say("later.go_on", this.runs.balancer.lang), timezone: run.timezone, check, who: goes.who, folder_at: run.at, device, signed, round: round + 1, auto: true, balance: goes.balance });
    if (!this.auto) return null;
    const at = this.free(turn);
    if (!this.near(at)) return null;
    if (round && !turn.assistant_response.trim() && !turn.agent_activity.some(calledTool)) return { lapsed: "idle" };
    if (round >= ROUNDS) return { lapsed: "often" };
    const plans = this.asked(turn, check);
    const atClick = run.verified || run.signedIn;
    // A second automatic continuation keeps the original permission.
    const who = { ...(run.agreed?.who || helperAccounts(this.providers, atClick)) };
    for (const plan of plans) who[plan] = this.providers.same(plan, atClick);
    if (this.plans(turn).some((plan) => !who[plan] || who[plan] === UNKNOWN)) return null;
    return this.orderOf(turn, at, { target: copyTarget(chat), question: say("later.go_on", this.lang), timezone: run.timezone, check, who, folder_at: run.at, device, signed, round: round + 1, auto: true });
  }

  /** Nobody expects today's work to begin again by itself days from now. */
  near(at) {
    return at > Date.now() && at - Date.now() <= DAY;
  }

  /** The plans a question goes to, and the one that reads the answer. */
  asked(turn, check) {
    return [...new Set([...this.plans(turn), planModel(check?.model_id).provider].filter(Boolean))];
  }

  orderOf(turn, at, given) {
    return {
      ...given, at, turn: turn.id, connection: this.access.device, until: at + (at - Date.now() > DAY ? this.waitsLong : this.waits),
      shown: { provider: turn.provider, request: turn.client_request_id, ...helping(turn), ...(turn.agent_failure.resumable ? { resumable: true } : {}), ...(given.auto ? { auto: true } : {}), ...(given.balance ? { balance: given.balance.now ? "moves" : "waits" } : {}) },
    };
  }

  /**
   * Writes the order down. `right` is what the click was allowed: `{ place, signed, key }`.
   * With a valid signature it belongs to that browser, also where none is needed.
   * Returns "" or why there is none.
   */
  async set(chat, turnId, right, { question, timezone, check }) {
    const first = this.stopped(chat);
    if (first?.id !== turnId) return "not_resumable";
    const target = copyTarget(this.store.known(chat));
    const plans = this.asked(first, check);
    const asked = this.asking.get(chat) || { turn: turnId };
    this.asking.set(chat, asked);
    const { who, folder_at } = await agree(this.providers, { plans, path: right.place.path });
    const turn = this.stopped(chat);
    if (this.asking.get(chat) !== asked || turn?.id !== turnId) return "not_resumable";
    if (this.plans(turn).some((plan) => !who[plan] || who[plan] === UNKNOWN)) return "signed_out";
    const at = this.free(turn);
    if (!at) return "reset_unknown";
    if (at <= Date.now()) return "free_again";
    this.keep(chat, this.orderOf(turn, at, { target, question, timezone, check, who, folder_at, device: right.key, signed: right.signed, round: 1 }));
    // As with a message.
    const known = this.store.known(chat);
    if (known.archived_at) this.store.keep({ ...known, archived_at: null });
    this.mark(chat, turn, "");
    this.runs.tasks.changed(chat);
    return "";
  }

  keep(chat, order, at = order.at + (order.balance?.now ? this.hop : this.after)) {
    this.clock.set({ id: PREFIX + chat, kind: KIND, at, grace: Math.max(0, order.until - at), data: order });
  }

  withdraw(chat) {
    const run = this.running(chat);
    // A reply already on the way may finish. The order cannot authorize another send.
    if (run) run.later.withdrawn = true;
    if (run?.later.sentOne) {
      // A comparison can already have an answer while another model still waits in line.
      for (const child of [...this.runs.running.values()]) {
        if (child.parent?.run === run && !child.sentAt) this.runs.stop(child.chat, child.request);
      }
    } else if (run && !run.sentAt) this.runs.stop(chat, run.request);
    const there = this.drop(chat);
    // Whoever waits for its result (coordinate.mjs) hears that none comes, but the person's own word wakes nobody.
    this.runs.coordination?.settle(chat, true);
    return there;
  }

  /** A handoff to the queue releases only the alarm. A withdrawal must reach the run too. */
  drop(chat) {
    const there = this.of(chat);
    this.asking.delete(chat);
    const kept = this.clock.drop(PREFIX + chat);
    if (there) this.runs.tasks.changed(chat);
    return kept;
  }

  /** The person's Stop, before the question of an order begins: that takes the order back, and a new click counts again. Returns whether `request` is one of its own. */
  halted(chat, request) {
    // A Stop can cross the limit notice. A separate click still has its own request.
    const order = this.of(chat) || this.running(chat)?.later.order;
    if (order?.auto && order.shown.request === request) {
      this.withdraw(chat);
      return true;
    }
    if (!request.startsWith(requestOf(""))) return false;
    if (requestOf(this.turnOf(chat)) === request) this.drop(chat);
    return true;
  }

  dropAll() {
    this.asking.clear();
    for (const chat of this.chats) this.drop(chat);
  }

  async ring(chat, order) {
    let left = "wait";
    try {
      left = await this.begin(chat, order);
    } catch (error) {
      this.log("later_failed", { chat, error: error.code || error.name });
      left = "failed";
    }
    // Taken back while it was looked at, or replaced.
    if (this.of(chat) !== order) return;
    if (left === "wait") {
      const next = Date.now() + this.again;
      try {
        if (next > order.until) left = "late";
        else {
          this.keep(chat, order, next);
          return;
        }
      } catch {
        left = "failed";
      }
    }
    if (left === "limit" && (order.balance || this.auto)) {
      left = this.renew(chat, order);
      if (!left) return;
    }
    if (left) this.lapse(chat, order, left);
    else this.drop(chat);
  }

  /** Used up again before it was asked: ordered ahead, it waits for the next refill. */
  renew(chat, order) {
    const turn = this.stopped(chat);
    const goes = turn && order.balance ? this.runs.balancer.goes(this.store.known(chat), order.who, order.balance.tried) : null;
    const at = goes ? goes.at : turn ? this.free(turn) : 0;
    if (order.balance ? !goes : !this.near(at)) return "limit";
    if (order.round >= (goes ? ROUNDS_BALANCED : ROUNDS)) return "often";
    try {
      this.keep(chat, this.orderOf(turn, at, { ...order, round: order.round + 1, auto: true, ...(goes ? { balance: goes.balance } : {}) }));
    } catch {
      return "failed";
    }
    this.runs.tasks.changed(chat);
    return "";
  }

  /** Whether nobody took it back: also what the disk did not take of that counts after a restart. */
  stands(chat, order) {
    return this.of(chat) === order && this.wanted(order) && !this.store.known(chat)?.archived_at;
  }

  /** "" once it goes on or nobody wants it any more, "wait" where that can still come, else why it lapses. */
  async begin(chat, order) {
    if (!this.stands(chat, order)) return "";
    const since = this.linked();
    if (!since || Date.now() - since < this.settles) return "wait";
    const first = this.stopped(chat);
    if (first?.id !== order.turn) return "gone";
    const plans = order.balance ? Object.keys(order.who) : this.plans(first);
    await askAfresh(this.providers, plans);
    // It would have to wait for its turn in any case, so nobody is asked in vain.
    if (order.balance && this.runs.refusal(chat, requestOf(order.turn)) === "busy") return "wait";
    const wanted = order.balance ? await this.runs.balancer.wanted(this.store.known(chat), first, order) : null;
    // Everything from here to the question is one moment.
    const turn = this.stopped(chat);
    if (!this.stands(chat, order)) return "";
    if (turn?.id !== order.turn) return "gone";
    const goes = order.balance ? this.runs.balancer.taken(this.store.known(chat), turn, order, wanted) : null;
    if (typeof goes === "string") return goes;
    const state = goes ? "" : planState(this.providers, plans, order);
    if (state) return state;
    if (!this.rightful(chat, order)) return "access";
    const { selection, several, file_ids: files } = { ...turn.agent_settings, ...(goes ? { selection: goes.selection } : {}) };
    const goesOn = !several && resumable(turn);
    const known = this.store.known(chat);
    const { id, access } = publicProject(known);
    // Alarms without a target still have the original turn's choice.
    const copy = order.copy ?? turn.agent_settings.project?.copy;
    const target = order.target ?? (copy ? copyTarget(known) || null : "");
    const unchanged = () => sameTarget(this.store.known(chat), target);
    if (!unchanged() || (order.folder_at && access === "own")) return "folder";
    if (departs(this.providers, order, { path: access === "own" ? "" : this.access.path(id) })) return "folder";
    const { provider: reader } = planModel(order.check?.model_id);
    const check = goes ? checkBy(order.check, goes.provider) : order.check;
    const words = goes && goes.provider !== turn.provider ? say("balance.go_on", this.runs.balancer.lang) : order.question;
    const code = await this.go(chat, {
      chat_id: chat, client_request_id: requestOf(turn.id), question: goesOn ? words : turn.question, dictated: !goesOn && turn.agent_settings.dictated === true, timezone: order.timezone,
      ...(goesOn ? { resume: true, turn: turn.id } : { file_ids: files }), ...selection, ...(several ? { models: several } : {}), project: { id, access },
      ...(target ? { own_copy: true } : {}),
      // Whoever is signed in there now was not asked for a check.
      check: reader && departs(this.providers, order, { plans: [reader] }) ? undefined : check,
    }, { device: order.device, signed: order.signed, round: order.round, order, balance: goes?.told, agreed: { who: order.who, folder_at: order.folder_at, target }, still: () => this.stands(chat, order) && unchanged() });
    return code === "busy" ? "wait" : code && "failed";
  }

  /** What the click was allowed holds for this chat as it is now. */
  rightful(chat, { device, connection }) {
    const known = this.store.known(chat);
    const { id, access } = publicProject(known);
    if (connection !== this.access.device || !this.access.still({ access, id: access === "own" ? "" : id, device })) return false;
    return Boolean(device) || !(keyed(known) || above(access, "own"));
  }

  /** It does not go on: the card is back, and says why. */
  lapse(chat, order, why) {
    const turn = this.stopped(chat);
    this.log("later_lapsed", { chat, why });
    if (turn?.id === order.turn) {
      if (["limit", "often"].includes(why)) {
        const at = this.free(turn);
        turn.agent_failure.resets_at = at > Date.now() ? new Date(at).toISOString() : undefined;
      }
      this.mark(chat, turn, why);
    }
    // After that: until the card says why, it is still to come.
    this.drop(chat);
    if (turn?.id === order.turn) this.runs.news.tell(chat, "failed");
    this.runs.coordination?.settle(chat);
  }

  /** `why` stands in the turn and in the chat's news, or goes from both. */
  mark(chat, turn, why) {
    const { lapsed: before, ...failure } = turn.agent_failure;
    if (!why && !before) return;
    turn.agent_failure = { ...failure, ...(why ? { lapsed: why } : {}) };
    const known = this.store.known(chat);
    this.store.keep(why ? { ...this.runs.ended(known, turn), updated_at: new Date().toISOString() } : known, turn);
  }
}
