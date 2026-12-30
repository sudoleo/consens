/**
 * The person lets the AI in this app balance their own plans (docs/connect.md,
 * "Abos von selbst ausgleichen"): off until they turn it on, and the same on
 * every device because it is kept here. What an agent hands over, it chooses
 * the plan for itself, with the facts of balance.mjs before it. Where nobody is
 * there to choose, for a new chat on "plan:auto" and where a chat has to leave
 * its plan after a limit, a small model of one of these plans is asked, shortly
 * and once. A chat whose own plan can go on stays there without a question. Its answer is checked
 * against what is possible, and without a usable one the plain way out counts.
 *
 * Turned on, a conversation can go to another provider without another word. So
 * the yes is for the accounts that are signed in at that moment, and both are
 * written down together. Somebody else who signs in later, or a plan that is
 * added, gets nothing by itself until the person turns it on once more. That
 * also holds for whoever is asked to choose. Only their own plans count: never
 * a model of consens, which has an allowance of its own. What was agreed to for
 * one plan stays with it: a task at a set time (planned.mjs) and the notes of
 * failed checks (check_fixer.mjs).
 */
import { OWN, publicProject } from "./access.mjs";
import { agree } from "./agreed.mjs";
import { askAside } from "./aside.mjs";
import { DECIDING, GOALS, REASON, bounds, choiceRequest, fallback, levelOf, likeIt, originOf, planFacts, readChoice, reasonLine } from "./balance.mjs";
import { iso } from "./frames.mjs";
import { groundNow } from "./gate.mjs";
import { forgetIn, readJson, writeJson } from "./paths.mjs";
import { CATALOG } from "./providers/catalog.mjs";
import { UNKNOWN } from "./providers/index.mjs";
import { roomForSecond } from "./resources.mjs";
import { calledTool } from "./resume.mjs";

/** As a page or the AI of a chat names it in place of a model. */
export const AUTO = "plan:auto";
/** Between the choice and the moment the answer is among those at work. */
const ABOUT_TO = 20_000;
const MINUTE = 60_000;
/** What was used is asked anew when it is older than this. */
const OLD = 10 * MINUTE;
/** All of it together, the look at the plans included: the person waits for their answer meanwhile. */
const LONGEST = 3000;
const LOOK = 1000;
/** So long the facts an agent was given are fresh enough to choose by. */
const FRESH = 5 * MINUTE;
/** Calls that were written in one go with the first come within this time. An agent that has read the facts takes longer. */
const TOGETHER = 4000;
/** A plan can name the time of its refill a week ahead. */
const AHEAD = 8 * 86_400_000;
/** So often one message goes on without another word from the person, to another plan or after a refill. */
export const ROUNDS = 8;

export class Balancer {
  /** `ended()`: it was turned off, and what waits because of it waits no more. `reviews` opens the small question (review.mjs `reader`). */
  constructor({ file, providers, runs, reviews = null, room = roomForSecond, ended = () => {}, longest = LONGEST, log = () => {} }) {
    Object.assign(this, { file, providers, runs, reviews, room, ended, longest, log, picks: [] });
    /** What goes on by itself asks one after the other: many chats can stop at the same limit. */
    this.line = Promise.resolve();
    const { on, who, lang } = readJson(file, null, { damaged: null }) || {};
    this.on = on === true;
    /** Plan to the account the yes was for, as in agreed.mjs. */
    this.who = this.on && who && typeof who === "object" ? who : {};
    this.lang = lang === "de" ? "de" : "en";
  }

  /** Throws where a yes cannot be written down. A no holds in any case. */
  async set(on, lang) {
    const asked = this.asked = Symbol("asked");
    if (on) {
      const { who } = await agree(this.providers, { plans: this.providers.ids.filter((id) => this.providers.allowed.includes(id)) });
      // Turned off, or on once more, while it was asked who is signed in.
      if (this.asked !== asked) return;
      const known = Object.fromEntries(Object.entries(who).filter(([, account]) => account && account !== UNKNOWN));
      writeJson(this.file, { on, lang, who: known });
      Object.assign(this, { on, lang, who: known });
      return;
    }
    Object.assign(this, { on: false, who: {}, lang });
    this.ended();
    forgetIn(this.file, { on: false, lang });
  }

  /** Whether the yes covers whoever is signed in there now. */
  holds(id, who = this.who) { return this.on && Boolean(who[id]) && this.providers.account(id) === who[id]; }

  /** `plans`: those that take part. `left_out`: signed in as well, but not when it was turned on, or as somebody else. */
  shown() {
    const there = this.on ? this.providers.ids.filter((id) => !this.providers.unready(id)) : [];
    const sure = there.filter((id) => this.providers.account(id) !== UNKNOWN);
    return { on: this.on, plans: there.filter((id) => this.holds(id)), left_out: sure.filter((id) => !this.holds(id)) };
  }

  /** Answers of this plan that are at work or wait in line, and those chosen for it a moment ago that are not there yet. */
  work(id) {
    const now = Date.now();
    this.picks = this.picks.filter(({ at }) => now - at < ABOUT_TO && at <= now);
    const picks = this.picks.filter(({ plan }) => plan === id), runs = [...this.runs.running.values()].filter((run) => run.provider === id && !run.several && !run.over);
    const begun = picks.length ? runs.filter(({ startedAt }) => startedAt >= picks[0].at).length : 0;
    return runs.length + Math.max(0, picks.length - begun);
  }

  plans(access = "own", who = this.who) {
    const { providers } = this, runs = [...this.runs.running.values()];
    return providers.ids.filter((id) => providers.allowed.includes(id)).map((id) => {
      const { models, usage, usage_at } = providers.states[id], since = Date.parse(usage_at) || 0;
      const picks = this.picks.filter(({ plan, at }) => plan === id && at > since).length, work = this.work(id);
      return {
        id, state: providers.unready(id) || "", agreed: this.holds(id, who), models, usage, usage_at, work, commands: providers.commands(id, access), until: providers.spentUntil(id),
        fresh: since ? Math.min(work, Math.max(picks, runs.filter((run) => run.provider === id && !run.over && !run.several && run.startedAt > since).length)) : 0,
      };
    });
  }

  bounds(access, { who, without } = {}) { return bounds({ plans: this.plans(access, who), now: Date.now(), folder: Boolean(access && access !== "own"), without }); }

  /** The words of balance.mjs for an agent that chooses itself, with what the plans have right now. */
  facts(access, zone) {
    const folder = Boolean(access && access !== "own"), now = Date.now();
    return this.plans(access).map((plan) => `${planFacts(plan, { now, zone, folder })}${this.on && !plan.state && !plan.agreed ? "\n- the person has not agreed to this account for balancing: use it only where they name it" : ""}`).join("\n\n");
  }

  /** Nobody may have asked for hours what the plans have left. Without an answer in time the last known state counts. */
  async look(patience = LOOK) {
    if (!this.on) return;
    const old = Object.keys(this.who).filter((id) => this.holds(id) && !(Date.now() - Date.parse(this.providers.states[id].usage_at) < OLD));
    if (!old.length) return;
    let timer;
    await Promise.race([Promise.all(old.map((id) => this.providers.askUsage(id))), new Promise((resolve) => { timer = setTimeout(resolve, patience); })]);
    clearTimeout(timer);
  }

  /** What was chosen, in what a run needs. `by`: "ai", "agent", "kept" with the plan of the chat, "only" where there was no other, or "fallback". */
  made({ plan, model, effort, reason = "" }, by, passed = {}, counts = true) {
    if (counts) this.picks.push({ plan: plan.id, at: Date.now() });
    return { provider: plan.id, model_id: `plan:${plan.id}:${model.id}`, label: model.label || model.id, reasoning_effort: effort, reason, by, passed };
  }

  /**
   * What stands at the answer, for the page. `kind`: "started", "stays",
   * "moved" to another plan after a limit, "refilled" where the plan it had is
   * free again, or "waits" where every plan is used up. `reason` is a sentence
   * for the person, "" where nobody wrote one.
   */
  told({ provider, model_id, label, reason, by, passed }, kind, { asked = false, from = null, until = 0 } = {}) {
    const other = from && from.provider !== provider;
    return {
      kind, by, provider, model_id, label, reason, passed, ...(asked ? { asked: AUTO } : {}), ...(until ? { until: iso(until / 1000) } : {}),
      ...(kind === "moved" && other ? { from: { provider: from.provider, label: from.label, until: iso(this.providers.spentUntil(from.provider) / 1000) } } : {}),
    };
  }

  /** Where no plan can take it, the code that says why. */
  static refusal(passed) {
    const why = Object.values(passed);
    return why.includes("not_agreed") ? "account_changed" : why.find((code) => ["update_required", "provider_busy"].includes(code)) || (why.includes("no_model") ? "model_unavailable" : "signed_out");
  }

  /** The plan of the chat that was used last on this computer. */
  lastUsed() {
    let last = null;
    for (const chat of this.runs.store.chats.values()) if (!chat.parent && chat.turn_count && (!last || chat.updated_at > last.updated_at)) last = chat;
    return last?.provider || "";
  }

  /**
   * Asks a small model for one of the plans in `able`. Resolves to its choice
   * as `readChoice` gives it, or to null: nobody was there to ask, it took too
   * long, or what it said is none. It never throws. Only a plan of `able` is
   * asked, so nobody hears of the work who could not get it as well: first the
   * one that has the conversation already.
   */
  async decide({ chat, able, task, why, origin, wants, access, zone, longest = this.longest }) {
    const { runs, reviews, providers, room } = this;
    const asks = able.filter(({ id }) => CATALOG[id].bare);
    const asked = fallback(asks, { now: Date.now(), origin });
    if (!asked || !reviews) return null;
    const { id } = asked, began = Date.now(), folder = Boolean(access && access !== "own");
    const text = choiceRequest({ able, task, why, had: origin?.label || origin?.model, wants, folder, now: began, zone, lang: this.lang });
    let found = null, code = "failed";
    let timer;
    // Also what askAside waits for before it asks, such as a look at the memory.
    const late = new Promise((resolve) => { timer = setTimeout(resolve, longest, null); });
    try {
      const result = await Promise.race([late, askAside({ runs, reviews, providers, room, longest }, {
        chat, provider: id, who: this.who[id], ground: groundNow({ chat, place: { ...OWN, id: publicProject(runs.store.get(chat)).id, path: "" } }),
      }, { system: DECIDING, text, still: () => this.on && this.holds(id), ended: late })]);
      found = result?.k === "done" ? readChoice(result.text, able) : null;
      code = found ? "ok" : result ? result.code || "unusable" : "late";
    } catch (error) {
      code = error?.code || error?.name || code;
    }
    clearTimeout(timer);
    this.log("plan_chosen", { chat, provider: id, code, ms: Date.now() - began });
    return found;
  }

  /** `found` as far as it still stands, else the plain way out. Nothing waits in here. */
  settled(found, { able, passed }, { origin, wants }, counts) {
    const plan = found && able.find(({ id }) => id === found.plan.id);
    if (plan) return this.made({ ...found, plan }, "ai", passed, counts);
    const other = fallback(able, { now: Date.now(), origin, last: origin ? "" : this.lastUsed() });
    const model = likeIt(other, origin);
    return this.made({ plan: other, model, effort: levelOf(model.efforts, wants) }, able.length > 1 ? "fallback" : "only", passed, counts);
  }

  /**
   * A message for "plan:auto": the model it goes to, with what stands at the
   * answer, or `{ refusal }`. Null for any other message, and while it is off:
   * then the name means nothing, as before. A chat that has begun keeps its
   * plan as long as that can answer.
   */
  async message(id, body) {
    if (body?.model_id !== AUTO || body.models !== undefined || !this.on) return null;
    const began = Date.now(), chat = this.runs.store.get(id), access = body.project?.access || publicProject(chat).access;
    const last = chat.turn_count ? this.runs.store.turn(id, chat.turn_count)?.agent_settings : null;
    const origin = last && originOf(last.model_id, last.label), wants = body.reasoning_effort;
    const given = (made, kind, more) => ({ model_id: made.model_id, reasoning_effort: made.reasoning_effort, balance: this.told(made, kind, { asked: true, from: origin, ...more }) });
    let now = this.bounds(access);
    const stays = Balancer.stays(now.able, origin);
    if (stays) return given(this.kept(stays, origin, wants, now.passed), "stays");
    let found = null;
    if (now.able.length > 1) {
      await this.look();
      now = this.bounds(access);
      const why = origin ? "The person writes in a chat whose plan is used up." : "The person begins a new chat.";
      if (now.able.length > 1) found = await this.decide({ chat: id, able: now.able, task: body.question, why, origin, wants, access, zone: body.timezone, longest: Math.max(0, this.longest - (Date.now() - began)) });
      // Time has passed.
      now = this.bounds(access);
    }
    if (now.able.length) return given(this.settled(found, now, { origin, wants }), origin && now.passed[origin.provider] ? "moved" : "started");
    if (!now.next) return { refusal: Balancer.refusal(now.passed) };
    // It is asked, refuses, and goes on by itself once it is free (later.mjs).
    return given(this.settled(null, { ...now, able: [now.next] }, { origin, wants }), "waits", { until: now.next.until });
  }

  /** An agent has these facts before it, or gets them now: then it chooses among them. */
  informed(run, by = "") { Object.assign(run, { toldPlans: Date.now(), toldBy: by }); }

  /**
   * The model for a task or a helper that an answer hands over. Null: it named
   * one, or balancing is off, and the call goes on as ever. `{ ask }`: it has
   * to choose first and gets the facts for that, once. Else the only plan
   * there is, or where the agent leaves it open all the same, the plain way
   * out. `waits`: all are used up.
   */
  handed(run, { model = "", level, reads = false }) {
    if (!this.on || (model && model !== AUTO)) return null;
    const { selection, label } = run.turn.agent_settings, { access } = run.place;
    const origin = originOf(selection.model_id, label), wants = level || selection.reasoning_effort, now = this.bounds(reads ? "own" : access);
    if (!now.able.length) {
      if (!now.next) return { refusal: Balancer.refusal(now.passed) };
      return this.handedTo(this.settled(null, { ...now, able: [now.next] }, { origin, wants }), "waits", now.next.until);
    }
    const since = Date.now() - (run.toldPlans || 0);
    if (now.able.length > 1 && since < TOGETHER && run.toldBy === "call") return { ask: "The plans were just listed." };
    if (now.able.length > 1 && since > FRESH) {
      this.informed(run, "call");
      return { ask: `The person lets you choose the plan for each task. Call again with \`model\`, where it matters \`effort\`, and \`reason\` for each: ${REASON}.\n\n${GOALS}\n\n${this.facts(access, run.timezone)}\n\n` };
    }
    return this.handedTo(this.settled(null, now, { origin, wants }), "started");
  }

  handedTo(made, kind, until = 0) { return { ...made, ...(until ? { until } : {}), balance: this.told(made, kind, { until }) }; }

  /** What stands at a task or helper whose model the agent named itself, or null while it is off. */
  chosen(modelId, label, reason) {
    const { provider } = originOf(modelId, label) || {};
    if (!this.on || !provider) return null;
    this.picks.push({ plan: provider, at: Date.now() });
    return this.told({ provider, model_id: modelId, label, reason: reasonLine(reason), by: "agent", passed: {} }, "started");
  }

  /**
   * An answer just ended at a limit: `{ at, who, balance }` for its order
   * (later.mjs), `{ lapsed }`, or null where balancing has nothing to say.
   * `now`: another plan can take it at once. `tried`: the plans that refused since
   * anything last got done, so that nothing goes round in a circle. `asked`:
   * the account that had the question.
   */
  ahead(chat, turn, { round = 0, order } = {}, asked = "") {
    // What was said to an account the yes was not for does not go to the others by itself.
    if (!this.on || turn.agent_settings.several || !this.holds(turn.provider) || (asked && asked !== this.who[turn.provider])) return null;
    if (round >= ROUNDS) return { lapsed: "often" };
    const idle = !turn.assistant_response.trim() && !turn.agent_activity.some(calledTool);
    const tried = [...(idle && order?.balance?.tried) || [], turn.provider];
    const who = Object.fromEntries(Object.entries(this.who).filter(([id]) => this.holds(id)));
    const goes = this.goes(chat, who, tried);
    if (idle && round && goes && !goes.balance.now && !order?.balance?.now) return { lapsed: "idle" };
    return goes && { ...goes, who };
  }

  /** When and how it goes on, or null where nobody knows. */
  goes(chat, who, without) {
    const { able, next } = this.bounds(publicProject(chat).access, { who, without });
    if (able.length) return { at: Date.now(), balance: { now: true, tried: without } };
    return next && next.until - Date.now() <= AHEAD ? { at: next.until, balance: { now: false, tried: [] } } : null;
  }

  /**
   * What a chat was asked, whether anything came of it, and `home`, the model
   * that has the work: the last one that did any of it, else the one that was
   * asked first. An answer that goes on is only told to, and a plan that
   * refused at once knows nothing of the work.
   */
  workOf(chat, turn) {
    const worked = (one) => Boolean(one.agent_activity.some(calledTool) || one.assistant_response.trim());
    let first = turn, last = worked(turn) ? turn : null;
    while ((first.resumed || first.repeats) && first.position > 1) {
      const before = this.runs.store.turn(chat.id, first.position - 1);
      if (!before) break;
      first = before;
      last ||= worked(first) ? first : null;
    }
    const { selection, label } = (last || first).agent_settings;
    return { task: first.question, begun: Boolean(last), home: originOf(selection.model_id, label), wants: selection.reasoning_effort };
  }

  /** The plan of `origin` where it can go on with the same model: then there is nothing to choose. */
  static stays(able, origin) { return origin && able.find((plan) => plan.id === origin.provider && plan.models.some((one) => one.id === origin.model)); }

  kept(plan, origin, wants, passed) {
    const model = likeIt(plan, origin);
    return this.made({ plan, model, effort: levelOf(model.efforts, wants) }, "kept", passed);
  }

  /** It is time, and there is a choice: what a model says to that, or null. `taken` looks whether it still stands. Where the plan that has the work is free again, it goes on there and nobody is asked. */
  wanted(chat, turn, { who, timezone, balance: { tried } }) {
    const { access } = publicProject(chat), { task, begun, home, wants } = this.workOf(chat, turn);
    const able = () => this.bounds(access, { who, without: tried }).able;
    const open = () => able().length > 1 && !Balancer.stays(able(), home);
    return this.next(async () => {
      if (!open()) return null;
      await this.look();
      return !open() ? null : this.decide({
        chat: chat.id, able: able(), task, access, zone: timezone, origin: home, wants,
        why: `The plan of a chat was used up ${begun ? "in the middle of its work" : "before the work began"}, and it goes on now.`,
      });
    });
  }

  /** One after the other. */
  next(work) {
    const mine = this.line.then(work);
    this.line = mine.catch(() => {});
    return mine.catch(() => null);
  }

  /**
   * The model that takes it and what stands at the answer, or why not, in the
   * words of later.mjs: "wait" where it can still come, "limit", or "account".
   */
  taken(chat, turn, { who, balance: { tried } }, found) {
    const now = this.bounds(publicProject(chat).access, { who, without: tried });
    if (!now.able.length) {
      if (now.next || Object.values(now.passed).includes("refused")) return "limit";
      return Object.keys(who).some((id) => this.providers.account(id) === UNKNOWN || ["provider_error", "provider_busy"].includes(now.passed[id])) ? "wait" : "account";
    }
    const { provider, agent_settings: { selection, label, balance } } = turn;
    const { home, wants } = this.workOf(chat, turn), stays = Balancer.stays(now.able, home);
    const made = stays ? this.kept(stays, home, wants, now.passed) : this.settled(found, now, { origin: home, wants });
    return {
      provider: made.provider, selection: { model_id: made.model_id, reasoning_effort: made.reasoning_effort },
      told: this.told(made, [provider, home.provider].includes(made.provider) ? "refilled" : "moved", { asked: balance?.asked === AUTO, from: originOf(selection.model_id, label) }),
    };
  }

  /** The plan of a chat others write to (letters.mjs) is used up: who reads it instead, as `wanted` and `taken` in one. */
  asReader(chat, selection, text, zone) {
    const origin = originOf(selection?.model_id, chat.model_label), { access } = publicProject(chat);
    if (!this.on || !origin || !this.holds(origin.provider)) return null;
    const without = [origin.provider], wants = selection.reasoning_effort;
    const why = "Another chat sends its result to a chat whose plan is used up. That chat has to read it and decide what comes next.";
    return {
      found: async () => {
        const { able } = this.bounds(access, { without });
        return able.length < 2 ? null : this.next(() => this.decide({ chat: chat.id, able, task: text, why, origin, wants, access, zone }));
      },
      taken: (found) => {
        const now = this.bounds(access, { without });
        if (!this.holds(origin.provider) || !now.able.length) return null;
        const made = this.settled(found, now, { origin, wants });
        return { selection: { model_id: made.model_id, reasoning_effort: made.reasoning_effort }, who: { [made.provider]: this.who[made.provider] }, balance: this.told(made, "moved", { from: origin }) };
      },
    };
  }
}

/**
 * The check a person wished for, once another plan writes the answer: the same
 * model reads it, whoever that is to the new one (checks.mjs `read`).
 */
export function checkBy(check, provider) {
  const from = originOf(check?.model_id);
  return from ? { ...check, source: from.provider === provider ? "same" : "other" } : check;
}
