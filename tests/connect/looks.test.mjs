/** The tools with which the AI looks at its page (connect/looks.mjs). The page is a stand-in here; the real one is in browser.test.mjs. */
import assert from "node:assert/strict";
import test from "node:test";

import { Looks } from "../../connect/looks.mjs";
import { told } from "../../connect/page.mjs";
import { WorkLog } from "../../connect/worklog.mjs";
import { until } from "./helpers.mjs";

const PICTURE = Buffer.from("a picture").toString("base64");

/** One answer, a project that is up and a page that remembers what was asked of it. */
function place({ access = "own", projects = [{ id: "a", title: "Shop", state: "up", port: 5173, origin: "http://localhost:5173" }], commands = "contained", says = () => ({ action: "continue" }), idle = 60_000, page = {}, ready = async () => {} } = {}) {
  const entry = { chat: "c1", provider: "claude", place: { access } };
  const events = [];
  const files = [];
  const asked = [];
  const run = {
    entry, chat: "c1", turn: { id: "t1" }, place: { access }, over: false, stopping: "",
    writer: { handle: (event) => events.push(event) }, holds: { known: () => "", ask: async (request) => { asked.push(request.host); return says(request); } },
  };
  const log = new WorkLog({ folder: "/w" });
  const runs = {
    running: new Map([["c1", run]]), underWay() {}, commands: () => commands, may: () => true, log() {}, after: { heard: (_run, event) => log.add(event) },
    store: { saveFile: (chat, file, bytes) => files.push({ chat, ...file, bytes }), dropFile() {} },
  };
  const pages = [];
  const make = (options) => {
    const one = {
      options, now: null, ended: "", acts: [], closed: 0, open: async () => {}, ours: () => true,
      act: async (steps) => { one.acts.push(steps); one.now = {}; return { done: steps.length, error: "" }; },
      news: () => ({ notes: [{ kind: "console", text: "error: broken", times: 2 }], left: { network: 3 } }),
      look: async () => ({ url: "http://localhost:5173/cart", title: "Cart", picture: PICTURE, lines: ['heading 1 "Cart"', 'button "Buy" [e7]'], windows: [{}], size: { width: 1280, height: 800 }, scrolled: [0, 2000], loading: 0 }),
      close: async () => { one.closed += 1; one.ended ||= "closed"; }, ...page,
    };
    pages.push(one);
    return one;
  };
  const running = { of: () => projects, address: async () => null, ready };
  const looks = new Looks(runs, running, { close: async () => {} }, { idle, make });
  const call = (name, input = {}, gone = new AbortController().signal) => looks.call(entry, name, input, gone);
  return { looks, run, entry, events, files, asked, pages, projects, call, log };
}

test("there are two tools where a chat can have a project, and none elsewhere", () => {
  const { looks, entry } = place();
  assert.deepEqual(looks.tools(entry).map(({ name }) => name), ["look_at_page", "act_on_page"]);
  for (const { description } of looks.tools(entry)) assert.ok(description.length < 4096);
  const without = place({ commands: "", projects: [] });
  assert.deepEqual(without.looks.tools(without.entry), []);
  assert.match(place({ access: "folder" }).looks.tools({ ...entry, place: { access: "folder" } })[0].description, /asked of the person once per address/);
});

test("a look gives the picture as such and the page as text, and stands in the chat with a file of its own", async () => {
  const { call, events, files, log } = place();
  const { parts, failed } = await call("look_at_page");
  assert.equal(failed, false);
  assert.deepEqual(parts[1], { type: "image", data: PICTURE, mimeType: "image/jpeg" });
  assert.equal(parts[0], [
    'Page: http://localhost:5173/cart "Cart", 1280×800, scrolled to 0 of 2000', "Console:\n- error: broken (2 times)", 'On the page:\nheading 1 "Cart"\nbutton "Buy" [e7]',
  ].join("\n\n"));
  assert.deepEqual(events.map(({ name, state, action }) => [name, state, action]), [["browse", "running", "look"], ["browse", "succeeded", "look"]]);
  assert.deepEqual([files[0].kind, files[0].turn_id, String(files[0].bytes)], ["page_view", "t1", "a picture"]);
  assert.deepEqual(events[1].view, { id: files[0].id, width: 1280, height: 800 });
  assert.equal(JSON.stringify(events).includes(PICTURE), false, "the picture itself is not in the turn");
  assert.deepEqual(log.summary().map(({ used_page: used, returned }) => [used, returned.startsWith("Page: ")]), [["look http://localhost:5173/cart", true]]);
});

test("steps are named by what they were done to, never by what was typed", async () => {
  const { call, events, pages } = place();
  await call("look_at_page");
  await call("act_on_page", { steps: [{ do: "click", ref: "e7" }] });
  await call("act_on_page", { steps: [{ do: "type", ref: "e7", text: "secret" }] });
  await call("act_on_page", { steps: [{ do: "type", text: "secret" }, { do: "key", key: "Enter" }] });
  assert.deepEqual(events.filter(({ state }) => state === "running").map(({ action, target }) => [action, target]), [["look", undefined], ["click", "Buy"], ["type", "Buy"], ["use", undefined]]);
  assert.equal(JSON.stringify(events).includes("secret"), false);
  assert.equal(pages.length, 1);
});

test("a step that does not work is told with its number, together with the page as it is", async () => {
  const { call, pages } = place();
  await call("look_at_page");
  pages[0].act = async () => ({ done: 1, error: "e9 is covered by div#veil." });
  const { parts, failed } = await call("act_on_page", { steps: [{ do: "click", ref: "e7" }, { do: "click", ref: "e9" }, { do: "back" }] });
  assert.match(parts[0], /^1 of 3 steps done\. Step 2 \(click\) did not work: e9 is covered by div#veil\.\n\nPage: /);
  assert.deepEqual([failed, parts.length], [false, 2]);
});

test("wrong steps are refused before anything happens", async () => {
  const { call, events } = place();
  for (const steps of [undefined, [], "click", [null], Array.from({ length: 21 }, () => ({ do: "back" }))]) assert.equal((await call("act_on_page", { steps })).failed, true);
  assert.deepEqual(events, []);
});

test("without a project there is no page, and one on its way is waited for", async () => {
  const none = place({ projects: [] });
  assert.match((await none.call("look_at_page")).parts[0], /^No project of this chat is running/);
  assert.equal(none.pages.length, 0);
  const coming = [{ id: "a", title: "Shop", state: "starting", port: 0, origin: "" }];
  const later = place({ projects: coming, ready: async () => { Object.assign(coming[0], { state: "up", port: 5173 }); } });
  assert.equal((await later.call("look_at_page")).failed, false);
});

test("why there is no page is said to the AI and, as a word the page knows, to the person", async () => {
  for (const code of ["no_browser", "no_memory", "no_start"]) {
    const { call, events } = place({ page: { open: async () => { throw Object.assign(new Error(code), { code }); } } });
    const { parts, failed } = await call("look_at_page");
    assert.ok(failed && parts[0].length > 20);
    assert.deepEqual([events.at(-1).state, events.at(-1).reason], ["failed", code]);
  }
  const { call, pages, events } = place();
  await call("look_at_page");
  pages[0].act = async () => { pages[0].ended = "memory"; throw told("The browser ended.", "memory"); };
  assert.match((await call("act_on_page", { steps: [{ do: "back" }] })).parts[0], /too much memory/);
  assert.equal(events.at(-1).reason, "memory");
  // The next one is a new page, and says so.
  assert.match((await call("look_at_page")).parts[0], /^The page was opened anew/);
  assert.equal(pages.length, 2);
});

test("on its own level a page loads what is public, in a folder of the person's each address needs their yes", async () => {
  const own = place();
  await own.call("look_at_page");
  assert.deepEqual([await own.pages[0].options.outside("fonts.example"), own.asked], ["", []]);
  for (const host of ["192.168.1.1", "127.0.0.1", "[::1]", "[fd00::1]", "169.254.169.254"]) assert.match(await own.pages[0].options.outside(host), /no public address/);
  const all = place({ access: "all" });
  await all.call("look_at_page");
  assert.match(await all.pages[0].options.outside("10.0.0.1"), /no public address/);

  const folder = place({ access: "folder", says: ({ host }) => ({ action: host === "yes.example" ? "continue" : "deny" }) });
  await folder.call("look_at_page");
  const { outside } = folder.pages[0].options;
  assert.equal(await outside("yes.example"), "");
  assert.equal(await outside("no.example"), "the person did not allow it");
  for (let i = 0; i < 6; i += 1) await outside(`${i}.example`);
  assert.equal(folder.asked.length, 5, "nobody has to say no to every address a page names");
  assert.match(await outside("another.example"), /asked about enough/);
});

test("a call that is taken back ends at once, and the page ends with the answer or after a while", async () => {
  const taken = place();
  await taken.call("look_at_page");
  taken.pages[0].act = () => new Promise(() => {});
  const gone = new AbortController();
  const going = taken.call("act_on_page", { steps: [{ do: "back" }] }, gone.signal);
  gone.abort();
  assert.deepEqual(await going, { parts: ["This was cut off."], failed: true });
  taken.run.over = true;
  await taken.looks.leave(taken.run);
  assert.equal(taken.pages[0].closed, 1);

  const idle = place({ idle: 20 });
  await idle.call("look_at_page");
  await until(() => idle.pages[0].closed === 1);
  assert.match((await idle.call("look_at_page")).parts[0], /^The page was opened anew/);
  assert.deepEqual(idle.pages[1].acts[0], [{ do: "open", address: "http://localhost:5173/cart" }]);
});

test("a long page goes on where it was cut", async () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `text number ${i + 1} of a long page`);
  const { call } = place({ page: { look: async () => ({ url: "http://localhost:5173/", title: "", picture: PICTURE, lines, windows: [{}], size: { width: 1, height: 1 } }) } });
  const [first] = (await call("look_at_page")).parts;
  const [, last] = /\(lines 1 to (\d+) of 1000\)/.exec(first);
  assert.ok(first.length < 20_000);
  assert.match((await call("look_at_page", { line: Number(last) + 1 })).parts[0], new RegExp(`\\(lines ${Number(last) + 1} to \\d+ of 1000\\):\ntext number ${Number(last) + 1} of`));
});
