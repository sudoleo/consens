/**
 * A message to a chat on a computer that is away (static/js/connect-outbox.js):
 * it waits in this browser, goes out once when the computer is back, and never
 * by itself once it is a day old. Two pages of one browser share the store.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";
import { database } from "./helpers/indexedDb.mjs";

const HEX = "a".repeat(32);
const CHAT = `pc_mac_${HEX}`;
const HERE = "e".repeat(32);
const HOUR = 3600 * 1000;
const contexts = [];
afterEach(() => { contexts.splice(0).forEach(app => app.dom.window.close()); vi.restoreAllMocks(); });
const settle = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));

/** The computer: what it was asked, begun once per request id. */
function computer() {
  const it = { online: false, deleted: false, project: { id: "", access: "own" }, begun: [], asked: [], looked: [], ending: false, files: [], made: [], listed: true, answer: null };
  it.consens = async (url, body) => {
    const said = (status, data = {}) => new Response(JSON.stringify(data), { status });
    if (url.includes("/live?")) { it.looked.push(url); return said(200, it.ending ? { known: true, done: false } : { known: true, done: true }); }
    if (url === "/chats") { it.made.push(body); return said(200, { chat: { id: HERE } }); }
    if (url.endsWith("/files")) { it.files.push(body); return said(200, { file: { id: `f${it.files.length}`, name: body.name } }); }
    const { status, code, detail } = it.post(body);
    if (status === 200) return new Response("event: start\n\n", { headers: { "Content-Type": "text/event-stream" } });
    return said(status, { ...(code ? { code } : {}), ...(detail ? { detail } : {}) });
  };
  it.post = body => {
    it.asked.push(body);
    if (it.answer) { const said = it.answer(body); if (said) return said; }
    if (it.deleted) return { status: 404, code: "chat_not_found" };
    if (it.begun.some(one => one.client_request_id === body.client_request_id)) return { status: 409, code: "request_running" };
    if (body.recover_only) return { status: 404, code: "answer_unavailable" };
    it.begun.push(body);
    return { status: 200 };
  };
  return it;
}

function boot(base, mac, { bus = [], access = 1, uid = "u1", scripts = [] } = {}) {
  const listeners = [];
  const state = { uid, generation: 1, known: null, needed: false, attached: new Map() };
  const seen = { back: [], popups: [], followed: [], refreshed: [], begun: [], open: CHAT };
  const app = loadScripts([...scripts, "static/js/device-store.js", "static/js/agent-activity.js", "static/js/connect-outbox.js"], { before(window) {
    Object.defineProperty(window, "indexedDB", { configurable: true, value: base });
    window.AbortController = AbortController;
    Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => mac.net !== false });
    // What consens itself is asked, begun once per request as well.
    window.fetch = async (url, options) => { if (mac.net === false) throw new TypeError("Failed to fetch"); return mac.consens(url, options.body && JSON.parse(options.body)); };
    window.BroadcastChannel = class {
      constructor() { bus.push(this); }
      postMessage(data) { bus.filter(other => other !== this).forEach(other => setTimeout(() => other.onmessage?.({ data: structuredClone(data) }))); }
    };
    window.auth = { currentUser: { uid, getIdToken: async () => "token" } };
    const device = () => ({ id: "mac", name: "MacBook", online: mac.online, providers: mac.providers, access });
    const chat = id => (/^pc_mac_[0-9a-f]{32}$/.test(id || "") ? { device: "mac", chat: id.slice(7) } : null);
    window.App = {
      authState: { known: true, get uid() { return state.uid; }, get generation() { return state.generation; } },
      t: (text, vars) => text.replace(/\{(\w+)\}/g, (whole, name) => vars?.[name] ?? whole),
      showPopup: words => seen.popups.push(words),
      attachments: { maxFiles: 2 },
      aiConsent: { needed: () => state.needed },
      agentChat: { syncComposer() {}, openChat: () => seen.open, followRunning: async what => { seen.followed.push(what); return !mac.over; }, begun: what => seen.begun.push(what) },
      bookmarkUi: { refresh: id => seen.refreshed.push(id), gone: id => window.App.connectOutbox.gone(id) },
      composerDrafts: { giveBack: (context, message) => { seen.back.push({ ...context.bookmark, ...message }); return true; } },
      connect: {
        user: () => state.uid, allowed: () => ["claude"], status: () => "ready", chat, isTemporary: () => false,
        devices: () => (mac.disconnected ? [] : [device()]), deviceName: () => "MacBook", planOf: () => "claude",
        entry: pick => (pick?.model_id ? { ...pick, device_id: "mac", available: mac.online && !mac.limited, reason: !mac.online ? "offline" : mac.limited ? "limited" : "",
          unavailable_reason: mac.limited ? "Used up for now." : "" } : null),
        startChat: async (device, { title }) => { mac.made.push(title); return { ok: true, status: 201, json: async () => ({ chat: { id: `pc_mac_${"d".repeat(32)}` } }) }; },
        sums: async ids => Object.fromEntries(ids.filter(id => state.attached.has(id)).map(id => [id, state.attached.get(id)])),
        attached: (id, { name, sum, data }) => { if (sum || data) state.attached.set(id, { name, sum: sum || `sum of ${data}` }); },
        project: () => state.known, load() {}, card: ({ code }) => (code === "limit_reached" ? { title: "Usage limit reached" } : null),
        subscribe: listener => listeners.push(listener),
        chatPage: async () => { if (!mac.online) throw new Error("offline"); if (mac.listed) state.known = mac.project; return { bookmarks: mac.listed ? [{ id: CHAT }] : [] }; },
        fetch: async (url, { body }) => { mac.files.push(JSON.parse(body)); const id = `f${mac.files.length}`; return { ok: true, status: 200, json: async () => ({ file: { id, name: JSON.parse(body).name } }) }; },
        stream: (url, body) => ({
          send: async () => { if (!mac.online) throw new TypeError("Failed to fetch"); return mac.post(body); },
          response: said => { if (said.project) state.known = said.project; return { ok: said.status === 200, status: said.status, json: async () => ({ code: said.code, turn: said.status === 200 ? { id: "saved" } : null }) }; } }),
      },
    };
  } });
  contexts.push(app);
  const { window } = app;
  return { ...seen, seen, state, window, outbox: window.App.connectOutbox,
    tell: change => listeners.forEach(listener => listener(change)),
    /** Somebody else signs in on this page, or nobody. */
    become(uid) {
      Object.assign(state, { uid, generation: state.generation + 1 });
      window.auth.currentUser = uid ? { uid, getIdToken: async () => `token of ${uid}` } : null;
      window.dispatchEvent(new window.CustomEvent("consensio:auth-state"));
      listeners.forEach(listener => listener({ account: true }));
    },
    row: (chat = CHAT) => window.App.connectOutbox.waiting(chat)[0] || null,
    drawn: () => window.App.connectOutbox.draw(window.App.connectOutbox.waiting(CHAT)[0]) };
}

const message = (text = "And in winter?", more = {}) => ({ text, files: [], model_id: "plan:claude:sonnet", reasoning_effort: "default", ...more });
const pick = { model_id: "plan:claude:sonnet", device_id: "mac" };
/** One to consens' own agent. */
const plain = (text = "And in winter?", more = {}) => ({ text, files: [], model_id: "ember", reasoning_effort: "default", body: { bookmark_id: "b_1", model_id: "ember", reasoning_effort: "default", comparison_models: { a: "b" }, reviewers: "off" }, ...more });
const age = (base, hours) => { for (const value of base.records.values()) value.at -= hours * HOUR; };

describe("App.connectOutbox", () => {
  it("names the sleeping computer even when the automatic choice has no current status", async () => {
    const mac = computer(), page = boot(database(), mac);
    page.window.App.connect.entry = () => ({ available: false, reason: "unknown", unavailable_reason: "Try again." });
    await page.outbox.put(CHAT, message("One", { model_id: "plan:auto" }));
    expect(page.row()?.label).toBe("Waits for your computer");
  });

  it("takes a message only for a chat of a computer that is away", () => {
    const mac = computer();
    const page = boot(database(), mac);
    expect([page.outbox.takes(pick, CHAT), page.outbox.takes(pick, ""), page.outbox.takes(pick, HEX)]).toEqual([true, false, false]);
    page.window.pendingAttachments = [{ origin: { source: "google_drive" } }];
    expect(page.outbox.takes(pick, CHAT)).toBe(false);
    page.window.pendingAttachments = [];
    mac.online = true;
    expect(page.outbox.takes(pick, CHAT)).toBe(false);
  });

  it("stands in the field of the chat the conversation went on in, and goes out nowhere by itself", async () => {
    const mac = computer(), page = boot(database(), mac);
    await page.outbox.put(CHAT, message());
    await page.outbox.moved(CHAT, "b_agent_new");
    expect(page.row()).toBeNull();
    expect(page.seen.back).toEqual([expect.objectContaining({ id: "b_agent_new", text: "And in winter?" })]);
    mac.online = true;
    page.tell();
    await settle(120);
    expect(mac.asked).toEqual([]);
    await page.outbox.moved(CHAT, "b_agent_new");
    expect(page.seen.back).toHaveLength(1);
  });

  it("asks for one that may have arrived before it follows its conversation", async () => {
    for (const there of [false, true]) {
      const base = database(), mac = computer(), page = boot(base, mac);
      await page.outbox.put(CHAT, message("And in winter?", { id: "r1", tried: true }));
      await page.outbox.moved(CHAT, "b_agent_new");
      expect(page.row()).toMatchObject({ editable: false });
      expect(page.seen.back).toEqual([]);
      if (there) mac.begun.push({ client_request_id: "r1" });
      // The page may have been opened again in between.
      for (const value of base.records.values()) value.moved_at -= 6000;
      const later = boot(base, mac);
      later.tell({ account: true });
      await settle();
      mac.online = true;
      later.tell();
      await settle(120);
      later.tell();
      await settle();
      expect(mac.asked.map(body => body.recover_only)).toEqual([true]);
      expect(later.row()).toBeNull();
      expect(later.seen.back).toEqual(there ? [] : [expect.objectContaining({ id: "b_agent_new", text: "And in winter?" })]);
    }
  });

  it("names no account for a message that an earlier page kept without one", async () => {
    const base = database(), mac = computer();
    expect(await boot(base, mac).outbox.put(CHAT, message())).toBe(true);
    await settle();
    mac.online = true;
    const page = boot(base, mac);
    page.tell({ account: true });
    await settle(120);
    expect(mac.begun[0].sign_in).toBe(".");
  });

  it("waits through a reload and goes out once when the computer is back", async () => {
    const base = database(), mac = computer();
    const sign_in = `${"a".repeat(24)}.${"c".repeat(24)}`;
    expect(await boot(base, mac).outbox.put(CHAT, message(undefined, { sign_in }))).toBe(true);
    await settle();
    expect(mac.asked).toEqual([]);
    const page = boot(base, mac);
    page.tell({ account: true });
    await settle();
    expect(page.row()).toMatchObject({ text: "And in winter?", label: "Waits for your computer", editable: true });
    mac.online = true;
    page.tell(); page.tell();
    await settle(120);
    page.tell();
    await settle();
    expect(mac.asked.length).toBe(1);
    expect(mac.begun[0]).toMatchObject({ sign_in, question: "And in winter?", model_id: "plan:claude:sonnet", project: { id: "", access: "own" } });
    expect(page.row()).toBeNull();
    expect(base.records.size).toBe(0);
    expect(page.seen.followed).toEqual([expect.objectContaining({ chatId: CHAT, after: true })]);
    expect(page.seen.followed[0].turn.client_request_id).toBe(mac.begun[0].client_request_id);
  });

  it("says that it was dictated, also joined with a typed one and taken back", async () => {
    const base = database(), mac = computer(), page = boot(base, mac);
    await page.outbox.put(CHAT, message("Read the male", { spoken: ["Read the male"] }));
    await page.outbox.put(CHAT, message("Typed"));
    page.drawn().querySelector(".agent-queue-edit").click();
    await settle();
    expect(page.seen.back).toEqual([expect.objectContaining({ spoken: ["Read the male"] })]);
    await page.outbox.put(CHAT, message("Read the male", { spoken: ["Read the male"] }));
    mac.online = true;
    page.tell();
    await settle(120);
    expect(mac.begun[0]).toMatchObject({ question: "Read the male", dictated: true });
    expect(mac.begun[0]).not.toHaveProperty("spoken");
  });

  it("keeps which open questions it answers, also where other words join it", async () => {
    const base = database(), mac = computer(), page = boot(base, mac);
    await page.outbox.put(CHAT, message("Mac?\n→ Ja", { answers: ["aaaaaaaa"] }));
    await page.outbox.put(CHAT, message("Symbol?\n→ Stern", { answers: ["bbbbbbbb"] }));
    expect(page.outbox.answers(CHAT)).toEqual(["aaaaaaaa", "bbbbbbbb"]);
    mac.online = true;
    page.tell();
    await settle(120);
    expect(mac.begun).toMatchObject([{ question: "Mac?\n→ Ja\n\nSymbol?\n→ Stern", answers: ["aaaaaaaa", "bbbbbbbb"] }]);
    expect(page.outbox.answers(CHAT)).toEqual([]);
    mac.online = false;
    await page.outbox.put(CHAT, message("Mac?\n→ Ja", { answers: ["aaaaaaaa"] }));
    await page.outbox.put(CHAT, message("And hurry"));
    mac.online = true;
    page.tell();
    await settle(120);
    expect(mac.begun[1]).toMatchObject({ question: "Mac?\n→ Ja\n\nAnd hurry", answers: ["aaaaaaaa"] });
  });

  it("goes out from one of two pages, and both show the answer", async () => {
    const base = database(), mac = computer(), bus = [];
    const one = boot(base, mac, { bus }), two = boot(base, mac, { bus });
    for (const page of [one, two]) page.window.App.runRegistry = { outrun: vi.fn() };
    await one.outbox.put(CHAT, message());
    await settle();
    expect(two.row()?.text).toBe("And in winter?");
    mac.online = true;
    one.tell(); two.tell();
    await settle(150);
    expect(mac.asked.length).toBe(1);
    expect([one.row(), two.row()]).toEqual([null, null]);
    expect([one.seen.followed.length, two.seen.followed.length]).toEqual([1, 1]);
    for (const page of [one, two]) {
      expect(page.window.App.runRegistry.outrun).toHaveBeenCalledWith(CHAT, { request: mac.begun[0].client_request_id });
    }
  });

  it("can be changed and taken back, and what follows joins it", async () => {
    const base = database(), mac = computer(), page = boot(base, mac);
    const file = { name: "plan.pdf", mime: "application/pdf", size: 3, data: "AAA" };
    await page.outbox.put(CHAT, message("First", { files: [file] }));
    await page.outbox.put(CHAT, message("Second"));
    expect(page.row()).toMatchObject({ text: "First\n\nSecond", label: "Waits for your computer, with 1 file" });
    const row = page.drawn();
    expect([...row.querySelectorAll("button")].map(button => button.getAttribute("aria-label") || button.textContent)).toEqual(["Edit waiting message", "Remove waiting message"]);
    // The same two as beside a message that waits for the next step.
    const beside = page.window.App.agentActivity.changeButtons(() => {});
    expect([...row.querySelectorAll("button")].map(button => button.outerHTML)).toEqual(beside.map(button => button.outerHTML));
    row.querySelector(".agent-queue-edit").click();
    await settle();
    expect(page.seen.back).toEqual([expect.objectContaining({ id: CHAT, text: "First\n\nSecond", files: [file] })]);
    expect(page.row()).toBeNull();
    await page.outbox.put(CHAT, message("Third"));
    page.drawn().querySelector(".agent-queue-remove").click();
    await settle();
    expect(page.row()).toBeNull();
    mac.online = true;
    page.tell();
    await settle();
    expect(mac.asked).toEqual([]);
  });

  it("takes comments on changed lines and paths along, whole and in one block", async () => {
    const scripts = ["static/js/line-notes.js", "static/js/composer-quote.js"];
    const base = database(), mac = computer();
    const page = boot(base, mac, { scripts });
    const note = (path, text) => ({ path, first: 3, last: 3, before: false, lines: [["+", "  two"]], text });
    const write = (words, notes) => { page.window.App.lineNotes.set(notes); return page.window.App.quote.compose(words); };
    const [one, two] = [note("src/a.js", "why?"), note("b.js", "and here?")];
    await page.outbox.put(CHAT, message(write("Look at @src/a.js", [one])));
    expect(page.drawn().querySelector(".agent-queue-text").textContent).toBe("Look at @src/a.js");
    page.drawn().querySelector(".agent-queue-edit").click();
    await settle();
    expect(page.seen.back).toEqual([expect.objectContaining({ id: CHAT, text: "Look at @src/a.js", quote: { quote: "", lines: [one] } })]);
    // Two that wait are one message, and after a reload it is still whole.
    await page.outbox.put(CHAT, message(write("Look at @src/a.js", [one])));
    await page.outbox.put(CHAT, message(write("", [two])));
    const later = boot(base, mac, { scripts });
    mac.online = true;
    later.tell({ account: true });
    await settle(120);
    expect(mac.begun).toHaveLength(1);
    expect(mac.begun[0].question).toBe("Look at @src/a.js\n\nComments on changed lines:\n\n[1] src/a.js, line 3\n| +  two\n↳ why?\n\n[2] b.js, line 3\n| +  two\n↳ and here?");
    expect(later.seen.followed).toEqual([expect.objectContaining({ chatId: CHAT })]);
  });

  it("keeps image ordinals with their passages when joining and reopening drafts", async () => {
    const page = boot(database(), computer(), { scripts: ["static/js/composer-quote.js"] });
    const { quote, attachments } = page.window.App;
    attachments.maxFiles = 5;
    const picture = { mime: "image/png", name: "same.png", data: "QQ==" };
    for (const [text, count] of [["First", 2], ["Second", 3]]) {
      const files = Array.from({ length: count }, () => ({ ...picture, passage: text }));
      quote.set([{ text, comment: "", link: text }]);
      await page.outbox.put(CHAT, message(quote.compose("", files), { files }));
    }
    const joined = page.row().text;
    expect(quote.split(joined).items.map(item => item.images)).toEqual([[1, 2], [3, 4, 5]]);
    expect(await page.outbox.put(CHAT, message("One more", { files: [picture] }))).toBe(false);
    page.drawn().querySelector(".agent-queue-edit").click();
    await settle();
    const [back] = page.seen.back;
    quote.set(back.quote);
    expect(quote.compose(back.text, back.files)).toBe(joined);
  });

  it("stores five full files, then explains when the outbox itself is full", async () => {
    const page = boot(database(), computer());
    page.window.App.attachments.maxFiles = 5;
    const size = 5 * 1024 * 1024;
    const files = Array.from({ length: 5 }, (_, i) => ({ name: i + ".pdf", size, data: "A".repeat(4 * Math.ceil(size / 3)) }));
    const refused = vi.fn();
    expect(await page.outbox.put(CHAT, message("First", { files }))).toBe(true);
    expect(await page.outbox.put("", message("Second", { files }), { refused })).toBe(false);
    expect(refused).toHaveBeenCalledWith(expect.stringMatching(/storage|space/i));
    expect(page.row().text).toBe("First");
  });

  it("does not take a message it has no room for", async () => {
    const page = boot(database(), computer());
    const file = { name: "a", data: "A" };
    await page.outbox.put(CHAT, message("First", { files: [file, file] }));
    expect(await page.outbox.put(CHAT, message("Second", { files: [file] }))).toBe(false);
    expect(page.row().text).toBe("First");
    const blocked = boot({ open() { throw new Error("blocked"); } }, computer());
    expect(await blocked.outbox.put(CHAT, message())).toBe(false);
    expect(blocked.row()).toBeNull();
  });

  it("stays as a draft once it is a day old", async () => {
    const base = database(), mac = computer(), page = boot(base, mac);
    await page.outbox.put(CHAT, message());
    age(base, 25);
    page.tell({ account: true });
    await settle();
    expect(page.row()).toMatchObject({ label: "Not sent", editable: true });
    mac.online = true;
    page.tell();
    await settle();
    expect(mac.asked).toEqual([]);
    page.drawn().querySelector(".agent-queue-edit").click();
    await settle();
    expect(page.seen.back[0].text).toBe("And in winter?");
  });

  it.each(["a day old", "refused"])("does not wake a message that is %s with a new one: its words return to the field", async why => {
    const base = database(), mac = computer(), page = boot(base, mac);
    await page.outbox.put(CHAT, message("Old"));
    if (why === "refused") {
      mac.online = true;
      mac.answer = () => ({ status: 409, code: "limit_reached" });
      page.tell();
      await settle();
      mac.online = false;
      mac.answer = null;
    } else {
      age(base, 25);
      page.tell({ account: true });
      await settle();
    }
    await page.outbox.put(CHAT, message("New"));
    await settle();
    expect(page.row()).toMatchObject({ text: "New", label: "Waits for your computer" });
    expect(page.seen.back.map(one => one.text)).toEqual(["Old"]);
    mac.asked.length = 0;
    mac.online = true;
    page.tell();
    await settle(120);
    expect(mac.begun.map(one => one.question)).toEqual(["New"]);
  });

  it("checks a vanished sender immediately but never takes a live sender's claim", async () => {
    const base = database(), mac = computer();
    const first = boot(base, mac), second = boot(base, mac);
    let held = false;
    const locks = { request: vi.fn(async (name, options, take) => {
      expect(options.ifAvailable).toBe(true);
      if (held) return take(null);
      held = true;
      try { return await take({ name }); } finally { held = false; }
    }) };
    for (const page of [first, second]) Object.defineProperty(page.window.navigator, "locks", { value: locks });
    const sending = Promise.withResolvers();
    mac.answer = () => sending.promise;
    await first.outbox.put(CHAT, message("Two", { id: "two" }));
    mac.online = true;
    first.tell();
    await vi.waitFor(() => expect(mac.asked).toHaveLength(1));
    second.tell({ account: true });
    await vi.waitFor(() => expect(locks.request).toHaveBeenCalledTimes(2));
    expect(mac.asked).toHaveLength(1);
    // The browser drops the Web Lock at reload. The IndexedDB lease is still fresh.
    held = false;
    mac.answer = null;
    second.tell();
    await vi.waitFor(() => expect(second.row()).toBeNull());
    expect(mac.asked.map(body => [body.client_request_id, Boolean(body.recover_only)])).toEqual([
      ["two", false], ["two", true], ["two", false],
    ]);
    sending.resolve({ status: 503, code: "device_offline" });
    await vi.waitFor(() => expect(first.row()).toBeNull());
    expect(mac.begun).toHaveLength(1);
  });

  it.each(["legacy", "unsupported"])("respects a lease without a verifiable Web Lock (%s)", async mode => {
    const base = database(), mac = computer(), page = boot(base, mac);
    const locks = { request: vi.fn(async (_name, _options, take) => take({})) };
    if (mode === "legacy") Object.defineProperty(page.window.navigator, "locks", { value: locks });
    await page.outbox.put(CHAT, message("Two", { id: "two", tried: true, by: "active", lease: Date.now() + 30000, locked: mode === "unsupported" }));
    mac.online = true;
    page.tell();
    await settle();
    expect(page.row()?.sending).toBe(true);
    expect(mac.asked).toEqual([]);
  });

  it("sends nothing that was taken back in another tab after its lease was over", async () => {
    const base = database(), mac = computer(), bus = [];
    const one = boot(base, mac, { bus }), two = boot(base, mac, { bus });
    await one.outbox.put(CHAT, message("Old"));
    await settle();
    // The first page hangs while it asks the computer for its list.
    let list;
    const { chatPage } = one.window.App.connect;
    one.window.App.connect.chatPage = async () => { await new Promise(resolve => { list = resolve; }); mac.online = true; return chatPage(); };
    mac.online = true;
    one.tell();
    await settle();
    mac.online = false;
    for (const value of base.records.values()) value.lease = 0;
    two.tell({ account: true });
    await settle();
    two.drawn().querySelector(".agent-queue-remove").click();
    await settle();
    await two.outbox.put(CHAT, message("New"));
    list();
    await settle(120);
    expect(mac.begun.filter(sent => sent.question === "Old")).toEqual([]);
    expect([...base.records.values()].every(value => value.text === "New" && !value.tried)).toBe(true);
  });

  it("leaves what another tab added to it when an old row is pressed", async () => {
    const base = database(), mac = computer();
    const one = boot(base, mac), two = boot(base, mac);
    await one.outbox.put(CHAT, message("First"));
    two.tell({ account: true });
    await settle();
    const [old, older] = [one.drawn(), one.drawn()];
    await two.outbox.put(CHAT, message("Second"));
    old.querySelector(".agent-queue-remove").click();
    older.querySelector(".agent-queue-edit").click();
    await settle();
    expect(one.seen.back).toEqual([]);
    expect(one.row().text).toBe("First\n\nSecond");
  });

  it("gives nothing back into another account", async () => {
    const base = database(), page = boot(base, computer());
    await page.outbox.put(CHAT, message("Mine"));
    page.drawn().querySelector(".agent-queue-edit").click();
    page.state.uid = "u2";
    await settle();
    expect(page.seen.back).toEqual([]);
  });

  it("asks first for a message that may have arrived, and never sends an old one again", async () => {
    const base = database(), mac = computer(), page = boot(base, mac);
    await page.outbox.put(CHAT, message("Arrived", { id: "r1", tried: true }));
    expect(page.row().editable).toBe(false);
    mac.begun.push({ client_request_id: "r1" });
    mac.online = true;
    page.tell();
    await settle();
    expect(mac.asked.map(body => body.recover_only)).toEqual([true]);
    // The server passes nothing on that does not name its model.
    expect(mac.asked[0].model_id).toMatch(/^plan:/);
    expect(page.row()).toBeNull();

    mac.online = false;
    await page.outbox.put(CHAT, message("Lost", { id: "r2", tried: true }));
    age(base, 30);
    page.tell({ account: true });
    await settle();
    mac.online = true;
    page.tell();
    await settle();
    expect(mac.begun.length).toBe(1);
    expect(page.row()).toMatchObject({ label: "Not sent", editable: true });
  });

  it("uses a reconnection that overtakes the reply from an offline computer", async () => {
    const mac = computer(), page = boot(database(), mac);
    await page.outbox.put(CHAT, message("Next", { id: "request", tried: true }));
    const first = Promise.withResolvers();
    mac.answer = () => first.promise;
    mac.online = true;
    page.tell();
    await vi.waitFor(() => expect(mac.asked).toHaveLength(1));
    mac.online = false;
    page.tell();
    mac.online = true;
    page.tell();
    mac.answer = null;
    first.resolve({ status: 503, code: "device_offline" });
    await vi.waitFor(() => expect(page.row()).toBeNull());
    expect(mac.asked.map(body => Boolean(body.recover_only))).toEqual([true, true, false]);
    expect(mac.begun.map(body => body.client_request_id)).toEqual(["request"]);
  });

  it("sends the same request again after a line that broke in the middle", async () => {
    const base = database(), mac = computer(), page = boot(base, mac);
    await page.outbox.put(CHAT, message());
    mac.online = true;
    mac.answer = body => { mac.answer = null; mac.begun.push(body); throw new TypeError("Failed to fetch"); };
    page.tell();
    await settle();
    expect(page.row()).toMatchObject({ editable: false });
    page.tell();
    await settle();
    expect(mac.begun.length).toBe(1);
    expect(mac.asked[1]).toMatchObject({ recover_only: true, client_request_id: mac.begun[0].client_request_id });
    expect(page.row()).toBeNull();
  });

  it("a tab waking after another lost the receipt cannot upload or send from its old copy", async () => {
    const base = database(), mac = computer();
    const first = boot(base, mac), second = boot(base, mac);
    await first.outbox.put(CHAT, message("Look", { files: [{ name: "plan.txt", data: "QQ==" }] }));
    const paused = Promise.withResolvers();
    first.window.App.connect.chatPage = vi.fn(() => paused.promise);
    mac.online = true;
    first.tell();
    await vi.waitFor(() => expect(first.window.App.connect.chatPage).toHaveBeenCalledOnce());
    for (const value of base.records.values()) value.lease = 0;
    mac.answer = body => { mac.answer = null; mac.begun.push(body); throw new TypeError("Failed to fetch"); };
    second.tell({ account: true });
    await vi.waitFor(() => expect(second.row()).toMatchObject({ sending: false, editable: false }));
    paused.resolve({ bookmarks: [{ id: CHAT }] });
    await vi.waitFor(() => expect(first.row()?.sending).toBe(false));
    second.tell();
    await vi.waitFor(() => expect(second.row()).toBeNull());
    expect(mac.files).toHaveLength(1);
    expect(mac.asked.map(body => [body.client_request_id, body.file_ids, !!body.recover_only])).toEqual([
      [mac.begun[0].client_request_id, ["f1"], false], [mac.begun[0].client_request_id, ["f1"], true],
    ]);
  });

  it("does not show a different request as the receipt for a waiting message", async () => {
    const mac = computer(), page = boot(database(), mac);
    await page.outbox.put(CHAT, message("Look", { tried: true, fileIds: ["f1"] }));
    mac.answer = () => ({ status: 409, code: "request_conflict" });
    mac.online = true;
    page.tell();
    await vi.waitFor(() => expect(page.row()).toMatchObject({ label: "Not sent. Another message has the same request ID.", editable: true }));
    expect(page.seen.followed).toEqual([]);
    expect(mac.asked).toHaveLength(1);
    expect(mac.asked[0]).toMatchObject({ file_ids: ["f1"], recover_only: true });
  });

  it("brings its files along, each once", async () => {
    const mac = computer(), page = boot(database(), mac);
    await page.outbox.put(CHAT, message("Look", { files: [{ name: "a.txt", data: "QQ==" }, { name: "b.txt", data: "Qg==" }] }));
    mac.online = true;
    mac.answer = () => { mac.answer = null; return { status: 409, code: "busy" }; };
    page.tell();
    await settle(120);
    expect(page.row()).toMatchObject({ editable: true });
    page.tell();
    await settle(120);
    expect(mac.files.map(file => file.name)).toEqual(["a.txt", "b.txt"]);
    expect(mac.begun[0].file_ids).toEqual(["f1", "f2"]);
  });

  it("still knows after a reload what it attached", async () => {
    const base = database(), mac = computer(), page = boot(base, mac);
    const sums = { f1: { name: "a.txt", sum: "sum of QQ==" }, f2: { name: "b.txt", sum: "sum of Qg==" } };
    await page.outbox.put(CHAT, message("Look", { files: [{ name: "a.txt", data: "QQ==" }, { name: "b.txt", data: "Qg==" }] }));
    mac.online = true;
    mac.answer = () => { mac.answer = null; return { status: 409, code: "busy" }; };
    page.tell();
    await settle(120);
    const next = boot(base, mac);
    next.tell({ account: true });
    await settle(120);
    expect(mac.begun.length).toBe(1);
    expect(Object.fromEntries(next.state.attached)).toEqual(sums);
    // One whose bytes this browser let go of already, because the message was about to be answered.
    mac.online = false;
    next.state.attached = new Map([["f9", { name: "c.txt", sum: "abc" }]]);
    await next.outbox.put(CHAT, message("And this", { fileIds: ["f9"], meta: [] }));
    const last = boot(base, mac);
    mac.online = true;
    last.tell({ account: true });
    await settle(120);
    expect(mac.begun[1].file_ids).toEqual(["f9"]);
    expect(last.state.attached.get("f9")).toEqual({ name: "c.txt", sum: "abc" });
  });

  it("never asks for more access than the chat has now, nor than it had then", async () => {
    const all = { id: "a00000000001", access: "all" }, folder = { ...all, access: "folder" }, auto = { ...folder, auto: true };
    for (const [then, now, sent] of [[all, folder, folder], [folder, all, folder], [auto, auto, auto], [auto, folder, folder]]) {
      const mac = computer(), page = boot(database(), mac);
      await page.outbox.put(CHAT, message("Go", { project: then }));
      Object.assign(mac, { online: true, project: now });
      page.tell();
      await vi.waitFor(() => expect(mac.begun).toHaveLength(1));
      expect(mac.begun[0].project).toEqual({ auto: false, ...sent });
    }
    // An older program knows no levels.
    const mac = computer(), page = boot(database(), mac, { access: 0 });
    await page.outbox.put(CHAT, message("Go", { project: all }));
    mac.online = true;
    page.tell();
    await vi.waitFor(() => expect(mac.begun).toHaveLength(1));
    expect(mac.begun[0].project).toBeUndefined();
  });

  it.each([
    ["folder", { id: "a00000000001", access: "folder" }],
    ["whole computer", { id: "", access: "all" }],
    ["Full auto", { id: "", access: "own", auto: true }],
    ["chat outside the page", null],
  ])("holds a message written without a known level after reload: %s", async (_, now) => {
    const base = database(), mac = computer();
    const page = boot(base, mac, { scripts: ["static/js/connect-key.js", "static/js/connect-access.js"] });
    const project = page.window.App.connectAccess.known("mac", CHAT);
    expect(project).toBeUndefined();
    await page.outbox.put(CHAT, message("Go", { device: "mac", project, files: [{ name: "a.txt", data: "QQ==" }] }));
    Object.assign(mac, { online: true, listed: Boolean(now), project: now });
    const next = boot(base, mac);
    next.tell({ account: true });
    await vi.waitFor(() => expect(next.row()).toMatchObject({ text: "Go", editable: true, label: "Not sent" }));
    expect(mac.files).toEqual([]);
    expect(mac.asked).toEqual([]);
  });

  it("retains the role of a project waiting for its first message", async () => {
    const mac = computer(), page = boot(database(), mac);
    const project = { id: "a1b2c3d4e5f6", access: "folder", auto: false };
    await page.outbox.put(CHAT, message("Go", { project, coordinates: true }));
    Object.assign(mac, { online: true, project });
    page.tell();
    await vi.waitFor(() => expect(mac.begun[0]).toMatchObject({ project, coordinates: true }));
  });

  it("still leaves it to the computer where the chat works, once the message goes out", async () => {
    const mac = computer(), page = boot(database(), mac), folder = { id: "a1b2c3d4e5f6", access: "folder", auto: false };
    mac.project = folder;
    await page.outbox.put(CHAT, message("Go", { project: folder, auto_workspace: true }));
    mac.online = true;
    page.tell();
    await vi.waitFor(() => expect(mac.begun.length).toBe(1), 3000);
    expect(mac.begun[0].auto_workspace).toBe(true);
  });

  it("keeps the wish for a copy of its own, and never moves into the project instead", async () => {
    const folder = { id: "a00000000001", access: "folder" };
    const mac = computer(), page = boot(database(), mac);
    await page.outbox.put(CHAT, message("Go", { project: folder, own_copy: true }));
    Object.assign(mac, { online: true, project: folder });
    page.tell();
    await settle();
    expect(mac.begun).toEqual([expect.objectContaining({ project: { ...folder, auto: false }, own_copy: true })]);
  });

  it("checks again if the chat gained access during the upload", async () => {
    const mac = computer(), page = boot(database(), mac);
    await page.outbox.put(CHAT, message("Go", { files: [{ name: "a.txt", data: "QQ==" }] }));
    const { connect } = page.window.App, upload = connect.fetch;
    connect.fetch = async (...args) => {
      const response = await upload(...args);
      page.state.known = { id: "", access: "all" };
      return response;
    };
    mac.online = true;
    page.tell();
    await vi.waitFor(() => expect(page.row()).toMatchObject({ editable: true, label: "Not sent" }));
    expect(mac.files).toHaveLength(1);
    expect(mac.asked).toEqual([]);
  });

  it.each(["own", "folder", "all"])("does not send with %s access when Full auto is on beyond the first page", async access => {
    const mac = computer(), page = boot(database(), mac);
    const own = { id: "", access: "own" };
    await page.outbox.put(CHAT, message("Go", { project: { id: "", access } }));
    const { connect } = page.window.App;
    const list = connect.chatPage;
    const next = vi.fn((device, { cursor }) => cursor === "next" ? list(device) : { bookmarks: [], has_more: true, next_cursor: "next" });
    connect.chatPage = next;
    page.state.known = own;
    Object.assign(mac, { online: true, project: { ...own, auto: true } });
    page.tell();
    await settle();
    expect(mac.asked).toEqual([]);
    expect(next).toHaveBeenCalledTimes(2);
    expect(page.row()).toMatchObject({ editable: true, label: "Not sent" });
  });

  it("uses the current lower level on a later page, including a pinned chat", async () => {
    const mac = computer(), page = boot(database(), mac);
    await page.outbox.put(CHAT, message("Go", { project: { id: "", access: "all" } }));
    page.state.known = { id: "", access: "all" };
    page.window.App.connect.chatPage = async (_, { cursor }) => {
      if (!cursor) return { bookmarks: [], has_more: true, next_cursor: "next" };
      page.state.known = { id: "", access: "own" };
      return { pinned: [{ id: CHAT }] };
    };
    mac.online = true;
    page.tell();
    await vi.waitFor(() => expect(mac.begun).toHaveLength(1));
    expect(mac.asked.map(body => body.project)).toEqual([{ id: "", access: "own", auto: false }]);
  });

  it.each([false, true])("holds the message if no current level can be found (repeating cursor: %s)", async repeat => {
    const mac = computer(), page = boot(database(), mac);
    const project = { id: "", access: "own" };
    await page.outbox.put(CHAT, message("Go", { project }));
    page.state.known = project;
    const list = vi.fn(async () => ({ bookmarks: [], has_more: repeat, next_cursor: "same" }));
    page.window.App.connect.chatPage = list;
    mac.online = true;
    page.tell();
    await settle();
    expect(mac.asked).toEqual([]);
    expect(list).toHaveBeenCalledTimes(repeat ? 2 : 1);
    expect(page.row()).toMatchObject({ editable: true, label: "Not sent" });
  });

  it("stops at a refusal and says why, and waits while the plan is used up", async () => {
    const mac = computer(), page = boot(database(), mac);
    await page.outbox.put(CHAT, message());
    mac.online = true;
    mac.limited = true;
    page.tell();
    await settle();
    expect(mac.asked).toEqual([]);
    expect(page.row().label).toBe("Used up for now");
    mac.limited = false;
    mac.answer = () => ({ status: 409, code: "limit_reached" });
    page.tell();
    await settle();
    page.tell();
    await settle();
    expect(mac.asked.length).toBe(1);
    expect(page.row()).toMatchObject({ label: "Usage limit reached", editable: true });
  });

  it("asks nobody without the user's consent", async () => {
    const mac = computer(), page = boot(database(), mac);
    await page.outbox.put(CHAT, message());
    page.state.needed = true;
    mac.online = true;
    page.tell();
    await settle();
    expect(mac.asked).toEqual([]);
  });

  it("gives the words back where the chat or the computer is gone", async () => {
    const mac = computer(), page = boot(database(), mac);
    await page.outbox.put(CHAT, message("Keep me"));
    Object.assign(mac, { online: true, deleted: true });
    page.tell();
    await settle();
    expect(page.seen.back).toEqual([expect.objectContaining({ released: true, text: "Keep me" })]);
    expect(page.seen.popups[0]).toContain("no longer on your computer");
    Object.assign(mac, { online: false });
    await page.outbox.put(CHAT, message("Me too"));
    mac.disconnected = true;
    page.tell();
    await settle();
    expect(page.seen.back[1]).toMatchObject({ released: true, text: "Me too" });
    expect(page.row()).toBeNull();
  });

  it("goes with the chat that is deleted here", async () => {
    const page = boot(database(), computer());
    await page.outbox.put(CHAT, message());
    page.outbox.drop(CHAT);
    await settle();
    expect([page.row(), page.seen.back.length]).toEqual([null, 0]);
  });

  it("drops a deleted cloud bookmark by its bookmark id even in another tab", async () => {
    const base = database(), mac = Object.assign(computer(), { net: false });
    const sending = boot(base, mac), deleting = boot(base, mac);
    await sending.outbox.put(HERE, plain("Deleted"));
    const other = plain("Keep");
    other.body.bookmark_id = "b_2";
    await sending.outbox.put(HEX, other);
    await deleting.outbox.drop("b_1");
    mac.net = true;
    const next = boot(base, mac);
    next.tell({ account: true });
    await vi.waitFor(() => expect(base.records.size).toBe(0));
    expect(mac.begun.map(body => body.question)).toEqual(["Keep"]);
    expect(next.seen.back).toEqual([]);
  });

  it("is gone after signing out, and nobody else ever sees or sends it", async () => {
    const base = database(), mac = computer(), page = boot(base, mac);
    await page.outbox.put(CHAT, message());
    const other = boot(base, mac, { uid: "u2" });
    other.tell({ account: true });
    await settle();
    expect(other.row()).toBeNull();
    page.state.uid = "";
    page.window.dispatchEvent(new page.window.CustomEvent("consensio:auth-state"));
    page.tell({ account: true });
    await settle();
    expect([page.row(), base.records.size]).toEqual([null, 0]);
    mac.online = true;
    page.tell(); other.tell();
    await settle();
    expect(mac.asked).toEqual([]);
  });

  // Each case: what another tab did meanwhile, without a word to this one.
  it.each(["refused", "taken back", "signed out"])("sends nothing from a tab that still shows what was %s in another", async how => {
    const base = database(), mac = computer(), one = boot(base, mac), two = boot(base, mac);
    await one.outbox.put(CHAT, message());
    two.tell({ account: true });
    await settle();
    expect(two.row()).toBeTruthy();
    if (how === "refused") {
      mac.online = true;
      mac.answer = () => ({ status: 403, code: "access_denied" });
      one.tell();
      await settle(100);
      mac.answer = null;
      mac.asked.length = 0;
    } else if (how === "taken back") one.drawn().querySelector(".agent-queue-remove").click();
    else await one.window.App.deviceStore.forget();
    await settle();
    mac.online = true;
    two.tell(); one.tell();
    await settle(100);
    expect(mac.asked).toEqual([]);
    if (how === "refused") expect([one.row(), two.row()].map(row => row.label)).toEqual(["Not sent", "Not sent"]);
    else expect([one.row(), two.row()]).toEqual([null, null]);
  });

  it("sends nothing after a night asleep in the middle of it", async () => {
    const base = database(), mac = computer(), page = boot(base, mac);
    await page.outbox.put(CHAT, message());
    let token;
    page.window.auth.currentUser.getIdToken = () => new Promise(resolve => { token = resolve; });
    mac.online = true;
    page.tell();
    await vi.waitFor(() => expect(token).toBeTypeOf("function"));
    const then = Date.now() + 30 * HOUR;
    page.window.Date.now = () => then;
    token("token");
    await settle(100);
    expect(mac.asked).toEqual([]);
    expect(page.row()).toMatchObject({ label: "Not sent", editable: true });
  });
});

describe("App.connectOutbox after a Stop", () => {
  const busy = { id: "r2", busy: true, after: "r1" };
  const waiting = page => page.row(HERE);

  it("goes out once when the stopped answer has ended, from one of two tabs, and can be taken back until then", async () => {
    const base = database(), mac = computer(), bus = [];
    mac.ending = true;
    await boot(base, mac, { bus }).outbox.put(HERE, plain("Other one", busy));
    // The page was opened again, twice.
    const pages = [boot(base, mac, { bus }), boot(base, mac, { bus })];
    for (const page of pages) { page.seen.open = HERE; page.tell({ account: true }); }
    // One tab can check the running answer before the other finishes loading its outbox.
    await vi.waitFor(() => {
      expect(mac.looked.at(-1)).toMatch(new RegExp(`^/agent/chats/${HERE}/live\\?request_id=r1&`));
      for (const page of pages) expect(waiting(page)).toMatchObject({ text: "Other one", label: "Waits until it can be sent", editable: true, sending: false });
    });
    expect(mac.asked).toEqual([]);
    mac.ending = false;
    await vi.waitFor(() => expect(mac.begun).toHaveLength(1), { timeout: 3000 });
    await settle(1200);
    expect(mac.asked).toEqual([expect.objectContaining({ client_request_id: "r2", question: "Other one" })]);
    for (const page of pages) expect([waiting(page), page.seen.followed.length]).toEqual([null, 1]);
  });

  it("keeps a background follow-up separate from other messages and a duplicate tab", async () => {
    const mac = computer(), page = boot(database(), mac);
    mac.ending = true;
    const item = plain("First", { ...busy, id: "queue-1-abb" });
    expect(await page.outbox.put(HERE, item, { separate: true })).toBe(true);
    expect(await page.outbox.put(HERE, item, { separate: true })).toBe(true);
    expect(await page.outbox.put(HERE, plain("Other", { id: "different" }), { separate: true })).toBe(false);
    expect(waiting(page).text).toBe("First");
  });

  it("is joined by what is written after it, and by nothing once it is on its way", async () => {
    const mac = computer(), page = boot(database(), mac), own = { model_id: "ember" };
    mac.ending = true;
    await page.outbox.put(HERE, plain("Other one", busy));
    expect([page.outbox.takes(own, HERE), page.outbox.takes(own, ""), page.outbox.takes(pick, HERE)]).toEqual([true, false, false]);
    await page.outbox.put(HERE, plain("And this"));
    expect(waiting(page).text).toBe("Other one\n\nAnd this");
    mac.ending = false;
    await vi.waitFor(() => expect(mac.begun.map(body => body.question)).toEqual(["Other one\n\nAnd this"]), { timeout: 3000 });
    await vi.waitFor(() => expect(waiting(page)).toBeNull());
    expect(page.outbox.takes(own, HERE)).toBe(false);
  });

  it.each(["does not end", "is refused again and again"])("returns to the field with a word where the stopped answer %s", async how => {
    const mac = computer(), base = database(), page = boot(base, mac);
    if (how === "does not end") mac.ending = true;
    else mac.answer = () => ({ status: 409, code: "closing" });
    await page.outbox.put(HERE, plain("Other one", busy));
    await settle(120);
    expect(waiting(page)).toMatchObject({ label: "Waits until it can be sent", editable: true });
    age(base, 31 / 3600);
    page.window.document.dispatchEvent(new page.window.Event("visibilitychange"));
    await vi.waitFor(() => expect(page.seen.back).toEqual([expect.objectContaining({ id: "b_1", text: "Other one" })]), { timeout: 3000 });
    expect(page.seen.popups).toEqual(["The stopped answer hasn’t ended yet. Your message is back in the field."]);
    expect([base.records.size, mac.begun.length, waiting(page)]).toEqual([0, 0, null]);
  });

  it("waits for the chat on a computer too, also where its program is an older one that only says busy", async () => {
    const mac = Object.assign(computer(), { online: true }), base = database(), page = boot(base, mac);
    let busyFor = 1;
    mac.answer = () => (busyFor-- > 0 ? { status: 409, code: "busy" } : null);
    await page.outbox.put(CHAT, message("Other one", busy));
    await settle(120);
    expect(page.row()).toMatchObject({ label: "Waits until it can be sent", editable: true });
    await vi.waitFor(() => expect(mac.begun).toHaveLength(1), { timeout: 3000 });
    expect([mac.asked.length, mac.looked.length]).toEqual([2, 0]);
  });

  it("is asked for first where the line broke as it went out", async () => {
    const mac = computer(), page = boot(database(), mac);
    mac.answer = body => { mac.answer = null; mac.begun.push(body); throw new TypeError("Failed to fetch"); };
    await page.outbox.put(HERE, plain("Other one", busy));
    await vi.waitFor(() => expect(waiting(page)).toBeNull(), { timeout: 3000 });
    expect(mac.asked.map(body => body.recover_only === true)).toEqual([false, true]);
    expect(mac.begun).toHaveLength(1);
  });
});

describe("App.connectOutbox without network", () => {
  const away = () => Object.assign(computer(), { net: false });
  const back = async (page, mac) => { mac.net = true; page.window.dispatchEvent(new page.window.Event("online")); await settle(120); };

  it.each([false, true])("resumes a batch after a reload at the first missing file (computer: %s)", async plan => {
    const base = database(), mac = Object.assign(away(), { online: true }), page = boot(base, mac);
    const files = [{ name: "a.txt", data: "QQ==" }, { name: "b.txt", data: "Qg==" }];
    const transport = plan ? page.window.App.connect : page.window;
    const upload = transport.fetch;
    transport.fetch = async (url, init) => {
      if (url.endsWith("/files") && JSON.parse(init.body).name === "b.txt") throw new TypeError("offline");
      return upload(url, init);
    };
    const chat = plan ? CHAT : HERE;
    await page.outbox.put(chat, (plan ? message : plain)("Look", { files }));
    await back(page, mac);
    await vi.waitFor(() => {
      expect(mac.files).toHaveLength(1);
      expect(page.row(chat)?.editable).toBe(true);
    });
    page.window.close();
    const next = boot(base, mac);
    next.tell({ account: true });
    await vi.waitFor(() => expect(mac.begun).toHaveLength(1));
    expect(mac.files.map(file => file.name)).toEqual(["a.txt", "b.txt"]);
    expect(mac.begun[0].file_ids).toEqual(["f1", "f2"]);
    if (plan) expect(next.state.attached.get("f1")).toEqual({ name: "a.txt", sum: "sum of QQ==" });
  });

  it.each([
    ["tools", { servers: ["other"] }, {}],
    ["reviewers", {}, { reviewers: "all", comparison_models: { other: "model" } }],
    ["instructions", {}, { reviewer_instructions: "Use my other project" }],
    ["replaced turn", {}, { replaces: "turn2" }],
  ])("keeps a second offline message in the field when its %s differ", async (_, extra, body) => {
    const page = boot(database(), away());
    await page.outbox.put("", plain("First", { servers: ["a"] }));
    const second = plain("Second", { servers: ["a"], ...extra });
    Object.assign(second.body, body);
    expect(await page.outbox.put("", second)).toBeNull();
    expect(page.row("").text).toBe("First");
  });

  it("takes what goes to consens, to a chat on a computer and to a new one, but nothing temporary", () => {
    const mac = Object.assign(away(), { online: true }), page = boot(database(), mac), own = { model_id: "ember" };
    expect([[own, HERE], [own, ""], [pick, CHAT], [pick, ""]].map(([one, chat]) => page.outbox.takes(one, chat))).toEqual([true, true, true, true]);
    page.window.App.temporaryChat = { armed: () => true };
    expect([page.outbox.takes(own, ""), page.outbox.takes(pick, "")]).toEqual([false, false]);
    page.window.App.temporaryChat = null;
    mac.net = true;
    expect([[own, HERE], [own, ""], [pick, CHAT], [pick, ""]].map(([one, chat]) => page.outbox.takes(one, chat))).toEqual([false, false, false, false]);
  });

  it.each([
    { reviewers: "workspace" }, { comparison_models: { a: "other" } },
    { reviewer_instructions: "Check the totals." }, { findings_to_agent: true }, { suggest_next: true },
  ])("keeps the first message's settings across reconnection when the next changes %o", async change => {
    const mac = away(), page = boot(database(), mac);
    const first = plain("First");
    first.body.reviewers = "always";
    await page.outbox.put(HERE, first);
    expect(await page.outbox.put(HERE, plain("Second", { body: { ...first.body, ...change } }))).toBeNull();
    await back(page, mac);
    expect(mac.begun).toEqual([expect.objectContaining({ ...first.body, question: "First" })]);
    expect(page.row(HERE)).toBeNull();
  });

  it("joins equal reviewer selections regardless of order but keeps a different tool choice apart", async () => {
    const page = boot(database(), away());
    const first = plain("First", { servers: ["docs"] });
    first.body.comparison_models = { a: "alpha", b: "beta" };
    await page.outbox.put("", first);
    const second = plain("Second", { servers: ["docs"], body: { ...first.body, comparison_models: { b: "beta", a: "alpha" } } });
    expect(await page.outbox.put("", second)).toBe(true);
    expect(await page.outbox.put("", { ...second, servers: ["other"] })).toBeNull();
    expect(page.row("").text).toBe("First\n\nSecond");
  });

  it("waits through a reload and goes out once, from one of two tabs", async () => {
    const base = database(), mac = away(), bus = [];
    await boot(base, mac).outbox.put(HERE, plain());
    const one = boot(base, mac, { bus }), two = boot(base, mac, { bus });
    for (const page of [one, two]) page.seen.open = HERE;
    one.tell({ account: true }); two.tell({ account: true });
    await settle(120);
    expect(mac.asked).toEqual([]);
    expect(two.row(HERE)).toMatchObject({ text: "And in winter?", label: "Waits for the connection", editable: true });
    two.window.dispatchEvent(new two.window.Event("online"));
    await back(one, mac);
    expect(mac.asked).toEqual([expect.objectContaining({ chat_id: HERE, question: "And in winter?", bookmark_id: "b_1", model_id: "ember", comparison_models: { a: "b" }, stream: true, google_data_consent: false })]);
    expect(base.records.size).toBe(0);
    for (const page of [one, two]) {
      expect(page.row(HERE)).toBeNull();
      expect(page.seen.followed).toEqual([expect.objectContaining({ chatId: HERE, bookmarkId: "b_1", after: true })]);
    }
  });

  it("keeps every message sent over a dead line, each once and in order", async () => {
    // The device believes it is connected: nothing says that nobody hears it.
    const mac = computer(), page = boot(database(), mac), own = { model_id: "ember" };
    const server = mac.consens;
    mac.consens = async () => { throw new TypeError("Failed to fetch"); };
    await page.outbox.put(HERE, plain("First", { id: "r1", tried: true }));
    expect(page.outbox.takes(own, HERE)).toBe(true);
    expect(await page.outbox.put(HERE, plain("Second"))).toBe(true);
    expect(await page.outbox.put(HERE, plain("Third"))).toBe(true);
    const lines = () => page.outbox.waiting(HERE).map(row => [row.text, row.editable]);
    expect(lines()).toEqual([["First", false], ["Second\n\nThird", true]]);
    mac.consens = server;
    await back(page, mac);
    await vi.waitFor(() => expect(mac.begun.map(body => body.question)).toEqual(["First", "Second\n\nThird"]), { timeout: 4000 });
    await vi.waitFor(() => expect(lines()).toEqual([]));
  });

  it("carries answers to open questions behind a message that may have arrived", async () => {
    const mac = computer(), page = boot(database(), mac), server = mac.consens;
    mac.consens = async () => { throw new TypeError("Failed to fetch"); };
    await page.outbox.put(HERE, plain("First", { id: "r1", tried: true }));
    await page.outbox.put(HERE, plain("Mac?\n→ Ja", { answers: ["aaaaaaaa"] }));
    await page.outbox.put(HERE, plain("And hurry"));
    expect(page.outbox.answers("b_1")).toEqual(["aaaaaaaa"]);
    mac.consens = server;
    await back(page, mac);
    await vi.waitFor(() => expect(mac.begun.map(body => [body.question, body.answers])).toEqual([["First", undefined], ["Mac?\n→ Ja\n\nAnd hurry", ["aaaaaaaa"]]]), { timeout: 4000 });
    await vi.waitFor(() => expect(page.outbox.answers("b_1")).toEqual([]));
  });

  it("takes back either of two that wait", async () => {
    const mac = away(), page = boot(database(), mac);
    await page.outbox.put(HERE, plain("First", { id: "r1", tried: true }));
    await page.outbox.put(HERE, plain("Second"));
    const press = (row, name) => page.outbox.draw(row).querySelectorAll("button")[name === "edit" ? 0 : page.outbox.draw(row).querySelectorAll("button").length - 1];
    press(page.outbox.waiting(HERE)[1], "edit").click();
    await vi.waitFor(() => expect(page.outbox.waiting(HERE).map(row => row.text)).toEqual(["First"]));
    expect(page.seen.back).toEqual([expect.objectContaining({ id: "b_1", text: "Second" })]);
    await page.outbox.put(HERE, plain("Third"));
    press(page.outbox.waiting(HERE)[0], "remove").click();
    await vi.waitFor(() => expect(page.outbox.waiting(HERE).map(row => row.text)).toEqual(["Third"]));
  });

  it("goes on in the new chat with what was written behind its first message", async () => {
    const mac = computer(), page = boot(database(), mac);
    const server = mac.consens;
    mac.consens = async () => { throw new TypeError("Failed to fetch"); };
    await page.outbox.put("", plain("First", { id: "r1", tried: true, chat: HERE }));
    page.outbox.stay("r1");
    expect(page.outbox.takes({ model_id: "ember" }, "")).toBe(true);
    expect(await page.outbox.put("", plain("Second"))).toBe(true);
    mac.consens = server;
    await back(page, mac);
    await vi.waitFor(() => expect(mac.begun.map(body => [body.chat_id, body.question, body.bookmark_id])).toEqual([[HERE, "First", "b_1"], [HERE, "Second", "b_1"]]), { timeout: 4000 });
    expect(mac.made).toEqual([]);
  });

  it("keeps its line still through a short attempt, and takes back what was pressed meanwhile", async () => {
    const mac = away(), page = boot(database(), mac);
    await page.outbox.put(HERE, plain("Keep still", { tried: true }));
    mac.net = true;
    let fail = null;
    mac.consens = () => new Promise((_, reject) => { fail = () => reject(new TypeError("Failed to fetch")); });
    page.window.dispatchEvent(new page.window.Event("online"));
    await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
    expect(page.row(HERE)).toMatchObject({ label: "Waits for the connection", sending: false });
    await settle(650);
    expect(page.row(HERE)).toMatchObject({ label: "Sending…", sending: true });
    const line = page.outbox.draw({ ...page.row(HERE), sending: false });
    line.querySelector("button:last-of-type").click();
    fail();
    await vi.waitFor(() => expect(page.row(HERE)).toBeNull());
  });

  it.each([
    ["text/html", "<title>Sign in</title>"],
    ["application/json", "{}"],
    ["application/json", ""],
  ])("keeps the message when the outbox receives no receipt (%s %s)", async (type, response) => {
    const mac = away(), page = boot(database(), mac);
    await page.outbox.put(HERE, plain("Keep this"));
    const server = mac.consens;
    const called = vi.fn(async () => new Response(response, { headers: { "Content-Type": type } }));
    mac.consens = called;
    mac.net = true;
    page.tell();
    await vi.waitFor(() => expect(called).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(page.row(HERE)).toMatchObject({ text: "Keep this", sending: false, editable: false }));
    mac.consens = server;
    page.tell();
    await vi.waitFor(() => expect(page.row(HERE)).toBeNull());
    expect(mac.asked.map(body => Boolean(body.recover_only))).toEqual([true, false]);
  });

  it.each([["at consens", plain, "p_new"], ["on the computer", (text, more) => message(text, { device: "mac", ...more }), undefined]])("keeps the project it begins, over a reload too, until that stands: %s", async (_, write, named) => {
    const base = database(), mac = Object.assign(computer(), { net: false }), project_id = "p_new", stands = new Set();
    // chat-projects.js: what it knows, what it was told to bring back, and where a chat was put.
    const projects = page => { page.made = []; page.told = []; page.window.App.chatProjects = {
      sketch: id => (id === project_id && !stands.has(id) ? { id, name: "Lisbon", created_at: "now" } : null), awaited: list => page.told.push(list.map(one => one.name)),
      made: async id => { page.made.push(id); stands.add(id); return id; }, unsaved: id => !stands.has(id), join: (chat, id) => page.made.push(`${id} has ${chat ? "a chat" : ""}`) }; return page; };
    const sent = write("Three days in Lisbon", { project_id });
    if (sent.body) sent.body.project_id = project_id;
    const first = projects(boot(base, mac));
    expect(await first.outbox.put("", sent)).toBe(true);
    expect([first.outbox.begins(project_id), first.told.at(-1)]).toEqual([true, ["Lisbon"]]);
    const second = projects(boot(base, mac));
    second.window.dispatchEvent(new second.window.CustomEvent("consensio:auth-state"));
    await vi.waitFor(() => expect(second.told.at(-1)).toEqual(["Lisbon"]));
    Object.assign(mac, { net: true, online: true });
    second.window.dispatchEvent(new second.window.Event("online"));
    second.tell();
    await vi.waitFor(() => expect(mac.begun).toHaveLength(1));
    expect([second.made[0], mac.begun[0].project_id, second.made.includes(`${project_id} has a chat`)]).toEqual([project_id, named, !named]);
    await vi.waitFor(() => expect(second.outbox.begins(project_id)).toBe(false));
  });

  it("goes out as a chat of its own where its project was deleted", async () => {
    const base = database(), mac = Object.assign(computer(), { net: false }), page = boot(base, mac), text = plain("Three days in Lisbon", { project_id: "p_new" });
    let there = true;
    page.window.App.chatProjects = { sketch: id => ({ id, name: "Lisbon", created_at: "now" }), awaited() {}, made: async id => (there ? id : null), unsaved: () => there };
    text.body.project_id = "p_new";
    await page.outbox.put("", text);
    there = false;
    await page.outbox.apart("p_new");
    expect(page.outbox.begins("p_new")).toBe(false);
    mac.net = true;
    page.window.dispatchEvent(new page.window.Event("online"));
    await vi.waitFor(() => expect(mac.begun).toHaveLength(1));
    expect(mac.begun[0]).not.toHaveProperty("project_id");
  });

  it("asks consens first for what may have arrived, in the same words", async () => {
    for (const there of [true, false]) {
      const mac = away(), page = boot(database(), mac);
      await page.outbox.put(HERE, plain("Lost?", { id: "r1", tried: true, fileIds: ["f7"], meta: [] }));
      if (there) mac.begun.push({ client_request_id: "r1" });
      await back(page, mac);
      expect(mac.asked.map(body => [body.recover_only, body.client_request_id, body.file_ids])).toEqual([[true, "r1", ["f7"]], ...(there ? [] : [[undefined, "r1", ["f7"]]])]);
      expect(mac.begun).toHaveLength(1);
      expect(page.row(HERE)).toBeNull();
    }
  });

  it("makes a new chat once it can, and only one", async () => {
    const mac = away(), page = boot(database(), mac);
    page.seen.open = "";
    await page.outbox.put("", plain("Hello", { files: [{ name: "a.txt", data: "QQ==" }], servers: ["m1"] }));
    expect(page.row("")).toMatchObject({ label: "Waits for the connection, with 1 file" });
    mac.answer = body => { mac.answer = null; mac.begun.push(body); throw new TypeError("Failed to fetch"); };
    await back(page, mac);
    expect(page.row("")).toMatchObject({ editable: false });
    await back(page, mac);
    await vi.waitFor(() => expect(page.seen.begun).toHaveLength(1));
    expect(mac.made).toEqual([{ title: "Hello", execution_mode: "agent", mcp_servers: ["m1"] }]);
    expect([mac.files.length, mac.begun.length]).toEqual([1, 1]);
    expect(page.seen.begun).toEqual([expect.objectContaining({ id: HERE, bookmark: "b_1", title: "Hello" })]);
    expect(page.row("")).toBeNull();
  });

  it("makes it on the computer where it was meant for one, with the access chosen for it", async () => {
    const mac = Object.assign(away(), { online: true }), page = boot(database(), mac), folder = { id: "a00000000001", access: "folder" };
    await page.outbox.put("", message("Hello", { device: "mac", project: folder }));
    await back(page, mac);
    await vi.waitFor(() => expect(page.seen.begun).toHaveLength(1));
    expect(mac.made).toEqual(["Hello"]);
    expect(mac.begun).toEqual([expect.objectContaining({ question: "Hello", project: folder })]);
    expect(page.seen.begun).toEqual([expect.objectContaining({ id: `pc_mac_${"d".repeat(32)}` })]);
  });

  it("keeps Full Auto off for the first offline message of a new project chat", async () => {
    const mac = Object.assign(away(), { online: true }), page = boot(database(), mac);
    const project = { id: "a00000000001", access: "folder", consent: 2, auto: false };
    await page.outbox.put("", message("Hello", { device: "mac", project, coordinates: true }));
    await back(page, mac);
    await vi.waitFor(() => expect(page.seen.begun).toHaveLength(1));
    expect(mac.begun).toEqual([expect.objectContaining({ project, coordinates: true })]);
  });

  it.each([false, true])("stops a conflicting request at consens, including receipt recovery (%s)", async tried => {
    const mac = away(), page = boot(database(), mac);
    await page.outbox.put(HERE, plain("Keep me", { tried }));
    mac.answer = () => ({ status: 409, code: "request_conflict" });
    await back(page, mac);
    await back(page, mac);
    expect(page.row(HERE)).toMatchObject({ label: "Not sent. Another message has the same request ID.", editable: true });
    expect(mac.asked).toHaveLength(1);
    expect(Boolean(mac.asked[0].recover_only)).toBe(tried);
    expect(page.seen.followed).toEqual([]);
  });

  it("waits for an answer that runs in its chat, and says a refusal in the words of consens", async () => {
    const mac = away(), page = boot(database(), mac);
    page.window.App.userError = error => error.words;
    page.window.App.httpError = (_, data) => ({ words: data.detail });
    await page.outbox.put(HERE, plain());
    mac.answer = () => ({ status: 409, detail: "Another response is running." });
    await back(page, mac);
    expect(page.row(HERE)).toMatchObject({ label: "Waits until it can be sent", editable: true });
    mac.answer = () => ({ status: 403, detail: "This model needs Pro." });
    await back(page, mac);
    await back(page, mac);
    expect(mac.asked).toHaveLength(2);
    expect(page.row(HERE)).toMatchObject({ label: "This model needs Pro.", editable: true });
  });

  it("gives the words back where the chat is gone or it is changed", async () => {
    const mac = away(), page = boot(database(), mac);
    await page.outbox.put(HERE, plain("Keep me"));
    mac.answer = () => ({ status: 404, detail: "Chat not found" });
    await back(page, mac);
    expect(page.seen.back).toEqual([expect.objectContaining({ id: "b_1", released: true, text: "Keep me" })]);
    mac.net = false;
    await page.outbox.put("", plain("New one"));
    page.window.App.connectOutbox.draw(page.row("")).querySelector(".agent-queue-edit").click();
    await settle();
    expect(page.seen.back[1]).toMatchObject({ released: true, text: "New one" });
  });
});

// Where the page waits when the session ends, and what goes on without it.
describe("App.connectOutbox when the session ends while it sends", () => {
  const files = [{ name: "a.txt", data: "QQ==" }];
  const cases = [["", plain("Mine", { files })], [HERE, plain("Mine", { files })], ["", message("Mine", { device: "mac", files })], [CHAT, message("Mine", { files })]];
  const places = [["a first message at consens", 0], ["one in a chat at consens", 1], ["a first message on the computer", 2], ["one in a chat on the computer", 3]];
  const steps = ["the login", "the new chat", "the list", "the file", "the message"];

  for (const [next, how] of [["u2", "another account"], ["", "nobody"], ["u1", "the same account anew"]]) {
    it.each(places.flatMap(([name, at]) => steps.map(step => [name, step, at])))(`leaves nothing of %s, waiting for %s, with ${how}`, async (_, step, at) => {
      const base = database(), mac = Object.assign(computer(), { net: false }), bus = [];
      const page = boot(base, mac, { bus }), heard = [];
      const { window: w, seen } = page, { connect } = w.App;
      bus.push({ onmessage: ({ data }) => heard.push(data) });
      seen.open = cases[at][0];
      Object.assign(w.App, { chatProjects: { sketch: () => null, awaited() {}, join: (...what) => heard.push(what) } });
      await page.outbox.put(...cases[at]);
      // Every way out waits at `step` until it is let go.
      let go = null;
      const gate = new Promise(resolve => { go = resolve; });
      let reached = false;
      const hold = async (name, work) => { const done = await work(); if (name === step) { reached = true; await gate; } return done; };
      const { fetch: ask } = w, { stream, startChat, chatPage, fetch: askThere } = connect;
      w.fetch = (url, init) => hold(url === "/chats" ? "the new chat" : url.endsWith("/files") ? "the file" : "the message", () => ask(url, init));
      connect.startChat = (...all) => hold("the new chat", () => startChat(...all));
      connect.chatPage = (...all) => hold("the list", () => chatPage(...all));
      connect.fetch = (...all) => hold("the file", () => askThere(...all));
      connect.stream = (...all) => { const own = stream(...all); return { ...own, send: init => hold("the message", () => own.send(init)) }; };
      w.auth.currentUser.getIdToken = () => hold("the login", async () => "token");
      Object.assign(mac, { online: true, net: true });
      w.dispatchEvent(new w.Event("online"));
      await settle(80);
      // Not every message asks for each of them.
      if (!reached) { go(); return; }
      const asked = mac.asked.length;
      heard.length = 0;
      if (next === "u1") page.become("");
      page.become(next);
      await settle();
      go();
      await settle(120);
      expect(mac.asked.length).toBe(asked);
      expect([seen.begun, seen.followed, seen.back, seen.refreshed, seen.popups]).toEqual([[], [], [], [], []]);
      expect(heard.filter(item => Array.isArray(item) || item.arrived)).toEqual([]);
      expect([base.records.size, page.outbox.waiting(cases[at][0])]).toEqual([0, []]);
    });
  }

  it("goes on for the account that is still there", async () => {
    const mac = Object.assign(computer(), { net: false }), page = boot(database(), mac);
    page.seen.open = "";
    await page.outbox.put(...cases[0]);
    mac.net = true;
    page.tell({ account: true });
    await vi.waitFor(() => expect(page.seen.begun).toHaveLength(1));
    expect(page.seen.begun).toEqual([expect.objectContaining({ id: HERE, auth: { uid: "u1", generation: 1 } })]);
  });

  it("writes nothing down that was sent by whoever has just left", async () => {
    const base = database(), page = boot(base, computer());
    let known;
    page.window.App.connect.sums = () => new Promise(resolve => { known = resolve; });
    const stored = page.outbox.put(CHAT, message("Mine", { fileIds: ["f1"], meta: [] }));
    page.become("u2");
    known({});
    await stored;
    expect(base.records.size).toBe(0);
  });
});

describe("App.connectOutbox with several new chats", () => {
  const away = () => Object.assign(computer(), { net: false, online: true });
  const back = async (mac, ...pages) => { mac.net = true; for (const page of pages) page.window.dispatchEvent(new page.window.Event("online")); await settle(200); };
  const mine = (text, more = {}) => message(text, { device: "mac", project: { id: "a1", access: "folder" }, ...more });
  const view = page => { const it = { at: 1 }; page.window.App.runRegistry = { intent: () => it.at, list: () => [] }; return it; };

  it("keeps the first offline message’s reviewer choice locally when the chat gets its id", async () => {
    const mac = away(), page = boot(database(), mac);
    const chatReviewers = { plan_checker: "off" }, remember = vi.fn();
    page.window.App.userSettings = { chatReviewers: { remember } };
    expect(await page.outbox.put("", mine("Start", { chatReviewers, check: null }))).toBe(true);
    await back(mac, page);
    await vi.waitFor(() => expect(remember).toHaveBeenCalledOnce());
    expect(remember).toHaveBeenCalledWith(mac.begun[0].chat_id, chatReviewers);
    expect(mac.begun[0]).not.toHaveProperty("chatReviewers");
  });

  it("keeps two from two tabs apart: each begins its own chat, and each goes its own way", async () => {
    const base = database(), mac = away(), bus = [], sent = [];
    const one = boot(base, mac, { bus }), two = boot(base, mac, { bus });
    for (const page of [one, two]) {
      const { fetch: ask } = page.window;
      page.window.fetch = (url, init) => { sent.push([url, String(init?.body)]); return ask(url, init); };
      page.seen.open = "";
    }
    const file = { name: "plan.pdf", data: "QQ==" };
    expect([one.outbox.takes(pick, ""), two.outbox.takes({ model_id: "ember" }, "")]).toEqual([true, true]);
    await one.outbox.put("", mine("mac-only", { files: [file] }));
    await two.outbox.put("", plain("new-consens"));
    await vi.waitFor(() => expect(one.outbox.waiting("")).toHaveLength(2));
    // Both stand over the field of a new chat, in every tab.
    for (const page of [one, two]) expect(page.outbox.waiting("").map(row => row.text)).toEqual(["mac-only", "new-consens"]);
    await back(mac, one, two);
    await vi.waitFor(() => {
      expect([...one.seen.begun, ...two.seen.begun]).toHaveLength(2);
      expect([base.records.size, one.outbox.waiting(""), two.outbox.waiting("")]).toEqual([0, [], []]);
    });
    expect(mac.begun.map(body => body.question).sort()).toEqual(["mac-only", "new-consens"]);
    expect(mac.made).toHaveLength(2);
    const toConsens = sent.map(([url, body]) => url + body).join();
    expect(toConsens).toContain("new-consens");
    expect(toConsens).not.toMatch(/mac-only|plan\.pdf|QQ==/);
    expect([...one.seen.begun, ...two.seen.begun].map(what => what.turn.question).sort()).toEqual(["mac-only", "new-consens"]);
  });

  it("joins what is written after it in the same view, and begins another chat after another choice", async () => {
    const mac = away(), page = boot(database(), mac), shown = view(page);
    await page.outbox.put("", plain("First"));
    await page.outbox.put("", plain("and this"));
    expect(page.outbox.waiting("").map(row => row.text)).toEqual(["First\n\nand this"]);
    shown.at = 2;
    await page.outbox.put("", plain("Second"));
    // One that was sent as a run before joins nothing, and is joined once its view is back.
    await page.outbox.put("", plain("Third", { id: "r3" }));
    shown.at = 3;
    page.outbox.stay("r3");
    await page.outbox.put("", plain("and that"));
    expect(page.outbox.waiting("").map(row => row.text)).toEqual(["First\n\nand this", "Second", "Third\n\nand that"]);
    // Each can be changed or taken back alone.
    page.outbox.draw(page.outbox.waiting("")[1]).querySelector(".agent-queue-remove").click();
    await settle();
    await back(mac, page);
    expect(mac.begun.map(body => body.question)).toEqual(["First\n\nand this", "Third\n\nand that"]);
  });

  it.each([
    ["another model", { model_id: "plan:claude:opus" }], ["another effort", { reasoning_effort: "high" }], ["another computer", { device: "pc" }],
    ["another folder", { project: { id: "a2", access: "folder" } }], ["more access", { project: { id: "a1", access: "all" } }], ["a level where none was", { project: undefined }],
    ["a copy of its own", { own_copy: true }], ["another project", { project_id: "p2" }], ["consens", { ...plain("Second"), device: undefined, project: undefined }],
  ])("never joins one that goes to %s: it stays in the field", async (_, more) => {
    const base = database(), mac = away(), page = boot(base, mac);
    await page.outbox.put("", mine("First"));
    expect(await page.outbox.put("", { ...mine("Second"), ...more })).toBeNull();
    expect(page.outbox.waiting("").map(row => row.text)).toEqual(["First"]);
    await back(mac, page);
    expect(mac.begun).toEqual([expect.objectContaining({ question: "First", model_id: "plan:claude:sonnet", project: { id: "a1", access: "folder" } })]);
  });

  // The id of such a chat holds only for the request it was made for, and that one gives way to the joined message.
  it("begins a chat for a joined message whose first part named one that was never opened", async () => {
    const mac = computer(), page = boot(database(), mac), first = plain("One", { id: "r1", tried: true, chat: "f".repeat(32) });
    first.body.new_chat = { title: "One" };
    mac.answer = body => (body.recover_only ? null : { status: 429 });
    await page.outbox.put("", first);
    page.outbox.stay("r1");
    await vi.waitFor(() => expect(page.row("")?.editable).toBe(true));
    mac.net = false;
    expect(await page.outbox.put("", plain("Two"))).toBe(true);
    Object.assign(mac, { net: true, answer: body => (body.chat_id === HERE ? null : { status: 404 }) });
    page.window.dispatchEvent(new page.window.Event("online"));
    await vi.waitFor(() => expect(mac.begun).toHaveLength(1));
    expect(mac.begun[0]).toMatchObject({ chat_id: HERE, question: "One\n\nTwo" });
    expect(page.seen.back).toEqual([]);
  });

  it("never joins messages with different or only one known access level in an existing chat", async () => {
    const folder = { id: "a1", access: "folder" }, page = boot(database(), computer());
    await page.outbox.put(CHAT, message("First", { project: folder }));
    expect(await page.outbox.put(CHAT, message("Second", { model_id: "plan:claude:opus", project: folder }))).toBeNull();
    expect(await page.outbox.put(CHAT, message("Second", { project: { id: "a1", access: "own" } }))).toBeNull();
    expect(await page.outbox.put(CHAT, message("Second"))).toBeNull();
    expect(await page.outbox.put(CHAT, message("Second", { project: folder }))).toBe(true);
    expect(page.row().text).toBe("First\n\nSecond");
    const other = boot(database(), computer());
    await other.outbox.put(CHAT, message("First"));
    expect(await other.outbox.put(CHAT, message("Second", { project: folder }))).toBeNull();
    expect(other.row().text).toBe("First");
  });

  it("joins nothing whose files only the other side has", async () => {
    const page = boot(database(), computer());
    await page.outbox.put(CHAT, message("Look", { id: "r1", fileIds: ["f9"], meta: [] }));
    expect(await page.outbox.put(CHAT, message("Second"))).toBe(false);
    expect(page.row().text).toBe("Look");
  });

  it("goes on after a reload in the middle of it, once and in one chat", async () => {
    const base = database(), mac = away(), page = boot(base, mac);
    await page.outbox.put("", plain("First"));
    const receipt = Promise.withResolvers();
    page.window.fetch = (ask => async (url, init) => { const said = await ask(url, init); if (url === "/agent") await receipt.promise; return said; })(page.window.fetch);
    mac.net = true;
    page.window.dispatchEvent(new page.window.Event("online"));
    await vi.waitFor(() => expect([mac.made.length, mac.begun.length]).toEqual([1, 1]), { timeout: 3000 });
    const next = boot(base, mac);
    next.seen.open = "";
    for (const value of base.records.values()) value.lease = 0;
    next.tell({ account: true });
    await vi.waitFor(() => expect(next.seen.begun).toHaveLength(1), { timeout: 3000 });
    expect([mac.made.length, mac.begun.length, mac.asked.at(-1).recover_only]).toEqual([1, 1, true]);
    expect(next.outbox.waiting("")).toEqual([]);
    receipt.resolve();
    await vi.waitFor(() => expect(page.outbox.waiting("")).toEqual([]));
    expect(page.seen.begun).toEqual([]);
  });

  // Records of the version before, which kept every first message under one key.
  it("still brings what an earlier version wrote down where it was meant to go", async () => {
    const old = { at: Date.now(), tried: false, reasoning_effort: "default", timezone: "" };
    for (const [record, wanted] of [
      [{ ...old, id: "o1", text: "Old", files: [], model_id: "ember", body: plain().body }, { question: "Old", model_id: "ember" }],
      [{ ...old, id: "o2", text: "Old", files: [{ name: "a.txt", data: "QQ==" }], model_id: "plan:claude:sonnet", device: "mac", project: { id: "a1", access: "folder" } }, { question: "Old", project: { id: "a1", access: "folder" }, file_ids: ["f1"] }],
      [{ ...old, id: "o3", text: "Old", files: [], model_id: "ember", body: plain().body, chat: HERE, tried: true }, { question: "Old", chat_id: HERE }],
    ]) {
      const base = database(), mac = away(), page = boot(base, mac);
      base.records.clear();
      await page.window.App.deviceStore.area("outbox", { most: 10, days: 7, chars: 30000000, strict: true }).put("new", record);
      page.tell({ account: true });
      await vi.waitFor(() => expect(page.outbox.waiting("")).toEqual([expect.objectContaining({ key: record.id, text: "Old" })]));
      // A new one does not touch it.
      await page.outbox.put("", plain("New"));
      expect(page.outbox.waiting("").map(row => row.text)).toEqual(["Old", "New"]);
      await back(mac, page);
      await vi.waitFor(() => expect(base.records.size).toBe(0));
      expect(mac.begun).toEqual([expect.objectContaining({ ...wanted, client_request_id: record.id }), expect.objectContaining({ question: "New" })]);
    }
  });

  it("sends nowhere what an earlier version joined from one for the computer and one for consens", async () => {
    const base = database(), mac = away(), page = boot(base, mac);
    await page.window.App.deviceStore.area("outbox", { most: 10, days: 7, chars: 30000000, strict: true })
      .put("new", { ...plain("mac-only\n\nnew-consens"), id: "o1", at: Date.now(), tried: false, device: "mac", project: { id: "a1", access: "folder" } });
    page.tell({ account: true });
    await settle();
    await back(mac, page);
    expect([mac.asked, mac.made]).toEqual([[], []]);
    expect(page.outbox.waiting("")).toEqual([expect.objectContaining({ label: "Not sent", editable: true })]);
  });
});

describe("App.connectOutbox when the conversation moves while it sends", () => {
  const ENTRY = "b_agent_new", files = [{ name: "a.txt", data: "QQ==" }];
  /** The computer answers `step` only once it is let go. */
  function held(page, step) {
    const { connect } = page.window.App;
    const it = { reached: false, go: null };
    const gate = new Promise(resolve => { it.go = resolve; });
    const hold = async (name, work) => { const done = await work(); if (name === step) { it.reached = true; await gate; } return done; };
    const { stream, chatPage, fetch: askThere } = connect;
    connect.chatPage = (...all) => hold("the list", () => chatPage(...all));
    connect.fetch = (...all) => hold("the file", () => askThere(...all));
    connect.stream = (...all) => { const own = stream(...all); return { ...own, send: init => hold("the message", () => own.send(init)) }; };
    page.window.auth.currentUser.getIdToken = () => hold("the login", async () => "token");
    return it;
  }
  async function under(step, { answer = null } = {}) {
    const base = database(), mac = computer(), bus = [], page = boot(base, mac, { bus });
    await page.outbox.put(CHAT, message("Later", { files }));
    const gate = held(page, step);
    mac.online = true;
    if (answer) mac.answer = () => answer;
    page.tell();
    await vi.waitFor(() => expect(gate.reached).toBe(true));
    return { base, mac, bus, page, gate };
  }

  it.each(["the login", "the list", "the file"])("goes out nowhere where that is written down while it waits for %s", async step => {
    const { base, mac, page, gate } = await under(step);
    await page.outbox.moved(CHAT, ENTRY);
    gate.go();
    await settle(120);
    expect(mac.asked).toEqual([]);
    expect(page.seen.back).toEqual([expect.objectContaining({ id: ENTRY, released: false, text: "Later", files })]);
    expect([base.records.size, page.row()]).toEqual([0, null]);
  });

  it("stands in the field of the tab where the conversation moved, though another one was sending", async () => {
    const { base, mac, bus, page, gate } = await under("the list");
    const other = boot(base, mac, { bus });
    // It has not even drawn the row yet.
    await other.outbox.moved(CHAT, ENTRY);
    gate.go();
    await vi.waitFor(() => expect(other.seen.back).toHaveLength(1));
    expect(mac.asked).toEqual([]);
    expect([page.seen.back, other.seen.back]).toEqual([[], [expect.objectContaining({ id: ENTRY, text: "Later" })]]);
    expect(base.records.size).toBe(0);
  });

  it("stands in the field of this one where the other tab was closed", async () => {
    const { base, mac, page, gate } = await under("the list");
    await boot(base, mac).outbox.moved(CHAT, ENTRY);
    gate.go();
    // Simulate the other tab's absence only after the sending tab has
    // finished its transaction and released the message.
    await vi.waitFor(() => expect([...base.records.values()][0]?.lease).toBe(0));
    expect(page.seen.back).toEqual([]);
    for (const value of base.records.values()) value.moved_at -= 6000;
    page.tell({ account: true });
    await vi.waitFor(() => expect(page.seen.back).toHaveLength(1));
    expect([mac.asked, page.seen.back]).toEqual([[], [expect.objectContaining({ id: ENTRY, text: "Later" })]]);
  });

  it.each([["takes it", null, 1, 0], ["is busy", { status: 409, code: "busy" }, 0, 1], ["refuses it", { status: 409, code: "limit_reached" }, 0, 1]])(
    "stays where it is once it is on its way and the computer %s, and moves on where nothing began", async (_, answer, begun, back) => {
      const { base, mac, page, gate } = await under("the message", { answer });
      await page.outbox.moved(CHAT, ENTRY);
      expect(page.seen.back).toEqual([]);
      gate.go();
      await settle(120);
      expect([mac.begun.length, mac.asked.length]).toEqual([begun, 1]);
      expect(page.seen.back).toEqual(back ? [expect.objectContaining({ id: ENTRY, text: "Later" })] : []);
      expect([base.records.size, page.row()]).toEqual([0, null]);
    });
});

it.each([null, { source: "other", model_id: "plan:chatgpt:astra" }])("delivers the queued reviewer %j even if another chat is open", async check => {
  const base = database(), mac = computer();
  const page = boot(base, mac);
  expect(await page.outbox.put(CHAT, message("First", { check }))).toBe(true);
  expect(await page.outbox.put(CHAT, message("Second", { check: { source: "same" } }))).toBeNull();
  const later = boot(base, mac);
  later.window.App.planChecker = { wish: () => ({ source: "same" }) };
  mac.online = true;
  later.tell({ account: true });
  await settle(120);
  expect(mac.begun).toHaveLength(1);
  expect(mac.begun[0].check ?? null).toEqual(check);
  expect(mac.begun[0].question).toBe("First");
});

it("waits for a sleeping computer that reported no sign-in to ChatGPT, and goes out once", async () => {
  const mac = computer();
  mac.providers = { chatgpt: { state: "ready" } };
  const page = boot(database(), mac);
  const refused = [], sign_in = `${"3".repeat(24)}.${"2".repeat(24)}`;
  expect(await page.outbox.put(CHAT, message("Later", { device: "mac", sign_in }), { refused: words => refused.push(words) })).toBe(true);
  expect([refused, page.row()?.text]).toEqual([[], "Later"]);
  mac.online = true;
  page.tell({ account: true });
  await settle(120);
  expect(mac.begun.map(({ question, sign_in: named }) => [question, named])).toEqual([["Later", sign_in]]);
});
