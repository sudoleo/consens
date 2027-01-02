/**
 * What this computer is working on, for every page of its owner at once: one
 * small stream with the state of each task. The text of an answer is not in
 * it; that goes only to a page that shows the chat (live.mjs).
 *
 * A stream begins with everything (`all`) and goes on with what changed; where
 * that is only what a task is doing, `steps` says it without the rest. A page
 * that comes back simply begins again. `projects` has the programs that go on
 * after an answer (hosting.mjs), by chat. `rows` has the chats whose entry in
 * the list a page changed (name, pin, put away), as the list itself names them.
 * `suggested` has what the person may write next in a chat (next.mjs).
 */
import { bookmarkMeta, iso } from "./frames.mjs";
import { shownOpen } from "./questions.mjs";
import { withoutRefs } from "./quote_refs.mjs";

const SETTLE = 40;
/** What a task is doing changes many times a second; nobody reads that fast. */
const PACE = 400;
const ENDED_SHOWN = 20;
/** So many chats are told of again to a page that comes back. The turn of each has it as well. */
const SUGGESTED = 20;
const WORDS = 160;
const SAID = 600;

const short = (value) => {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return text.length > WORDS ? `${text.slice(0, WORDS - 1).trimEnd()}…` : text;
};

/** Source that stands in an answer as it is: a drawing, a page, data. */
const DRAWN = /<(svg|style|script|head)(?=\s+[\w:-]+\s*=|\s*>\s*(?:<|\n))[\s\S]*?(?:<\/\1\s*>|$)/gi;
const DATA = /^[{[][ \t]*\n[\s\S]*?\n[}\]];?[ \t]*$/gm;
const SOURCE = /^(?:<[a-z!?/]|[{}\]]|\[\s*(?:$|["'{[])|"[^"]*"\s*:)/i;

/** What a finished answer begins with, as one plain line for the lists. */
export function gistOf(answer) {
  // Far enough to find the sentence under a drawing.
  const lines = withoutRefs(String(answer || "").slice(0, 60_000)).replace(/```[\s\S]*?(?:```|$)/g, "\n").replace(DRAWN, "\n").replace(DATA, "\n")
    .split("\n").map((line) => line.trim()).filter((line) => !SOURCE.test(line));
  const said = lines.find((line) => line && !/^(?:#{1,6}\s|\||[-*_=]{3,}$|!\[)/.test(line)) || lines.find((line) => /^#{1,6}\s/.test(line))
    // Only a table or code: its own words then, for an answer never has nothing to say.
    || String(answer || "").slice(0, 4000).replace(/^```.*$/gm, "").replace(/[|`]|-{3,}/g, " ");
  return short(said.replace(/^(?:#{1,6}|>|[-*+]|\d{1,3}[.)])\s+/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*|__|`/g, ""));
}

/** The step in the fields the page words it from, as an entry of the activity. */
export function stepOf(item) {
  if (item?.kind === "progress" && !item.from_user && !item.from_agent) return { kind: "progress", text: short(item.text) };
  // A command behind the answer (behind.mjs) is not what the answer does now, nor is its end.
  // Neither is what helpers write to each other, nor the plan.
  if (item?.kind !== "tool" || item.behind !== undefined || item.messages || item.items) return null;
  const step = { kind: "tool", name: item.name, status: item.status };
  for (const key of ["path", "command", "host", "server", "tool", "action"]) if (item[key]) step[key] = short(item[key]);
  if (item.name === "wait" && item.ends_at) step.ends_at = item.ends_at;
  if (item.queries?.[0]) step.queries = [short(item.queries[0])];
  return step;
}

/** What the model said last between its steps, for the page to pick its sentence from; "" for anything else, such as why something was refused (runs.mjs `blocked`). */
export const saidIn = (item) => (item?.kind === "progress" && /^(?!blocked-).*\/note$/s.test(item.id) ? String(item.text || "").slice(0, SAID).toWellFormed() : "");

/** The helpers of a turn, each once and as it is now: one that went on stands in several entries. */
export const helpersOf = (turn) => [...new Map(turn.agent_activity.flatMap((item) => item.helpers || []).map((helper) => [helper.id || helper.request, helper])).values()];

/** Those in numbers, and whose plans the turn uses. Nothing for a turn without any. */
export function helping(turn) {
  const all = helpersOf(turn);
  if (!all.length) return {};
  return { helpers: { done: all.filter(({ state }) => state === "done" || state === "failed").length, total: all.length }, plans: [...new Set([turn.provider, ...all.map(({ provider }) => provider)])] };
}

/** Whether an answer or one of its helpers waits for the person. */
export const waits = (run) => Boolean(run.holds?.open || run.helpers?.some(({ helper }) => helper.waiting));

/** The open question of the AI in its own words, so that a list can say what it is about. */
const askedOf = (run) => {
  const { hold, request } = run.holds?.open || {};
  return { ...(hold ? { ask: hold.id } : {}), ...(request?.question ? { asks: String(request.question).slice(0, 300).toWellFormed() } : {}) };
};

/** Whether an answer waits for room. One of several models does nothing itself: it waits as long as all of them do. */
export const inLine = (run) => run.queued || Boolean(run.several && run.helpers.every(({ helper }) => helper.state === "queued"));

/** The turn a page must show for the news of a chat to be over. A chat from before that was kept names none: its last one then. */
export const newsOf = (chat) => chat.unseen.turn || chat.turns?.at(-1);

export class Tasks {
  constructor({ store, running }) {
    Object.assign(this, { store, running });
    this.followers = new Set();
    this.seq = 0;
    this.hosting = null;
    /** Which chats go on by themselves once a plan is free again (later.mjs). */
    this.later = null;
    /** What the person is told of a computer that struggles (relief.mjs), null while there is nothing to tell. */
    this.strain = null;
    /** What they are told of backups that grow (growth.mjs), null the same way. */
    this.saved = null;
    /** Hears that a chat began, waits, ended or was read (standing.mjs). */
    this.standing = null;
    /** Chat to {chat, turn, text}. */
    this.suggested = new Map();
  }

  /** Every page hears of it, whatever it shows. */
  strained(strain, saved = this.saved) {
    Object.assign(this, { strain, saved });
    for (const follower of this.followers) {
      follower.strain = true;
      follower.quick = true;
      follower.wake?.();
    }
  }

  /** `quick` changes (begun, ended) go out at once, the others at a calm pace. Of a temporary chat no page hears, not even that there is one. */
  changed(chat, quick = true) {
    if (this.store.known(chat)?.temporary) return;
    if (quick) this.standing?.changed();
    for (const follower of this.followers) {
      follower.dirty.add(chat);
      follower.quick ||= quick;
      follower.wake?.();
    }
  }

  /** Its entry in the list is another one, by the hand of one page: the others follow. */
  listed(chat) {
    const kept = this.store.known(chat);
    if (!kept || kept.temporary || kept.parent) return;
    for (const follower of this.followers) follower.rows.add(chat);
    this.changed(chat);
  }

  /** What the person may write next there, for the pages that show the chat. */
  suggests(one) {
    this.suggested.delete(one.chat);
    this.suggested.set(one.chat, one);
    if (this.suggested.size > SUGGESTED) this.suggested.delete(this.suggested.keys().next().value);
    for (const follower of this.followers) {
      follower.suggested.add(one.chat);
      follower.quick = true;
      follower.wake?.();
    }
  }

  /** A running project of this chat stands differently now. */
  hosted(chat) {
    if (this.store.known(chat)?.temporary) return;
    for (const follower of this.followers) {
      follower.projects.add(chat);
      follower.quick = true;
      follower.wake?.();
    }
  }

  /** Why the answer or one of its helpers waits in line. */
  shortOf(run) { return !inLine(run) ? "" : run.short || (run.helpers || []).map(({ helper }) => this.running.get(helper.id)?.short).find(Boolean) || ""; }

  /** null for a chat with nothing to say. A temporary chat is in no list, and a helper's is part of another. */
  describe(id) {
    const chat = this.store.known(id);
    if (!chat || chat.temporary || chat.parent) return null;
    const run = this.running.get(id);
    const shared = { id, title: chat.title, updated_at: chat.updated_at };
    if (run) {
      const short = this.shortOf(run);
      const questions = (run.helpers || []).map(({ helper }) => helper.question_key).filter(Boolean);
      return {
        ...shared, state: inLine(run) ? "queued" : "running", ...(short ? { short } : {}), request: run.request, provider: run.provider, label: run.turn.agent_settings.label,
        since: new Date(run.startedAt).toISOString(), step: inLine(run) ? null : run.step || null, ...(run.said ? { said: run.said } : {}), ...(waits(run) ? { waiting: true } : {}), ...askedOf(run), ...helping(run.turn),
        ...(questions.length ? { questions } : {}),
        // Which folder of the person's it works in itself, not in a copy of it: whoever begins there meanwhile can choose a copy.
        ...(run.place?.path && !run.several && !run.side && !chat.twin && !chat.apart && !chat.coordinates ? { works_in: run.place.id } : {}),
      };
    }
    const later = this.later?.of(id);
    // Also once the person has seen how it ended: this is still to come.
    if (later) return { ...shared, ...later.shown, state: "failed", label: chat.model_label, turn: later.turn, gist: "", code: "limit_reached", resets_at: iso(later.at / 1000), later: iso(later.at / 1000), ended_at: chat.updated_at };
    if (chat.archived_at || !chat.unseen) return null;
    const { helpers, plans } = chat.unseen;
    return { ...shared, ...(helpers ? { helpers, plans } : {}), state: chat.unseen.state, provider: chat.unseen.provider, label: chat.model_label, turn: newsOf(chat), request: chat.unseen.request, gist: chat.gist || "", code: chat.unseen.code || "", resets_at: chat.unseen.resets_at || null, ...(chat.unseen.resumable ? { resumable: true } : {}), ...(chat.unseen.lapsed ? { lapsed: chat.unseen.lapsed } : {}), ...(chat.unseen.planned ? { planned: true } : {}), ...(chat.unseen.quiet ? { quiet: true } : {}), ended_at: chat.updated_at };
  }

  all() {
    // What failed waits for the person and must not drop out behind what is merely done.
    const later = (chat) => Number(chat.unseen.state !== "failed");
    const coming = (this.later?.chats || []).filter((id) => !this.running.has(id));
    const ended = [...this.store.chats.values()].filter((chat) => chat.unseen && !chat.archived_at && !chat.temporary && !this.running.has(chat.id) && !coming.includes(chat.id))
      .sort((a, b) => later(a) - later(b) || (a.updated_at < b.updated_at ? 1 : -1)).slice(0, ENDED_SHOWN);
    return [...this.running.keys(), ...coming, ...ended.map((chat) => chat.id)].map((id) => this.describe(id)).filter(Boolean);
  }

  projectsOf(chats) { return Object.fromEntries(chats.map((chat) => [chat, this.hosting.standing(chat)])); }

  /** `leave` ends the stream for a page that went away while nothing changes. */
  follow() {
    const follower = { dirty: new Set(), rows: new Set(), projects: new Set(), suggested: new Set(), quick: false, wake: null, left: false };
    const stream = this.stream(follower);
    stream.leave = () => {
      follower.left = true;
      this.followers.delete(follower);
      follower.wake?.();
    };
    return stream;
  }

  async* stream(follower) {
    const frame = (data) => {
      this.seq += 1;
      return `id: ${this.seq}\nevent: tasks\ndata: ${JSON.stringify(data)}\n\n`;
    };
    const sent = new Map(), words = new Map();
    /** Whether the page has all of it already, but for the step and the words with it. */
    const known = ({ step, said, ...rest }) => {
      const text = JSON.stringify(rest);
      const same = sent.get(rest.id) === text;
      sent.set(rest.id, text);
      if (!same) words.set(rest.id, said);
      return same;
    };
    this.followers.add(follower);
    try {
      const tasks = this.all();
      tasks.forEach(known);
      const hosted = (this.hosting?.chats || []).filter((chat) => !this.store.known(chat)?.temporary);
      // On reconnect a worker may predate the first page of chats. A task
      // alone has neither its project folder nor the chat that gave it work.
      const members = new Map();
      for (const task of tasks) {
        if (!task.later && !["queued", "running"].includes(task.state)) continue;
        const chat = this.store.known(task.id);
        if (!chat?.started_by && !chat?.coordinates && !chat?.archived_at) continue;
        members.set(chat.id, chat);
        // A folder project is recognized by its coordinator, which can be
        // older than every waiting task and have no unread answer of its own.
        const lead = chat.started_by && this.store.known(chat.started_by.chat);
        if (lead?.coordinates && !lead.archived_at && !lead.temporary && !lead.parent) members.set(lead.id, lead);
      }
      // Who needs the person can be older than the page's list, and answered while the page was away: whoever is not in `asking` has nothing open.
      const asking = [...this.store.chats.values()].filter((chat) => !chat.archived_at && shownOpen(chat).length);
      for (const chat of asking) members.set(chat.id, chat);
      const rows = [...members.values()].map(bookmarkMeta);
      yield frame({ all: true, now: new Date().toISOString(), tasks, gone: [], asking: asking.map(({ id }) => id), ...(rows.length ? { rows } : {}), projects: this.projectsOf(hosted), ...(this.strain ? { strain: this.strain } : {}), ...(this.saved ? { saved: this.saved } : {}), ...(this.suggested.size ? { suggested: [...this.suggested.values()] } : {}) });
      for (;;) {
        while (!follower.dirty.size && !follower.projects.size && !follower.strain && !follower.suggested.size && !follower.left) await this.wait(follower);
        if (follower.left) return;
        await this.wait(follower, follower.quick ? SETTLE : PACE);
        if (follower.quick) await new Promise((resolve) => { setTimeout(resolve, SETTLE).unref(); });
        const ids = [...follower.dirty];
        follower.dirty.clear();
        follower.quick = false;
        const { strain } = follower;
        follower.strain = false;
        const hosts = [...follower.projects];
        follower.projects.clear();
        const listed = new Set(follower.rows);
        follower.rows.clear();
        const suggested = [...follower.suggested].map((id) => this.suggested.get(id)).filter(Boolean);
        follower.suggested.clear();
        const change = { tasks: [], gone: [], ...(suggested.length ? { suggested } : {}), ...(hosts.length ? { projects: this.projectsOf(hosts) } : {}), ...(strain ? { strain: this.strain, ...(this.saved ? { saved: this.saved } : {}) } : {}) };
        for (const id of ids) {
          const task = this.describe(id), before = sent.get(id);
          if (!task) {
            sent.delete(id);
            change.gone.push(id);
            if (this.store.gone(id)) (change.deleted ||= []).push(id);
          } else if (known(task)) {
            // The words stand through many steps, so they go out once.
            (change.steps ||= []).push({ id, step: task.step || null, ...(task.said !== words.get(id) ? { said: task.said } : {}) });
            words.set(id, task.said);
          } else change.tasks.push(task);
          // How a task of a project chat ended stands in its entry, also once it was read (coordinate.mjs).
          if (sent.get(id) !== before && this.store.known(id)?.started_by) listed.add(id);
        }
        const rows = [...listed].map((id) => this.store.known(id)).filter(Boolean).map(bookmarkMeta);
        yield frame({ ...change, ...(rows.length ? { rows } : {}) });
      }
    } finally {
      this.followers.delete(follower);
    }
  }

  /** Until something quick happens, or anything at all where no `limit` is given. */
  wait(follower, limit = 0) {
    return new Promise((resolve) => {
      if (limit && follower.quick) {
        resolve();
        return;
      }
      const timer = limit ? setTimeout(resolve, limit) : null;
      follower.wake = () => {
        if (limit && !follower.quick && !follower.left) return;
        clearTimeout(timer);
        follower.wake = null;
        resolve();
      };
      timer?.unref();
    });
  }
}
