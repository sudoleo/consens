/** The tools with which the AI looks at its page (connect/looks.mjs). The page is a stand-in here; the real one is in browser.test.mjs. */
import assert from "node:assert/strict";
import test from "node:test";

import { instructions } from "../../connect/instructions.mjs";
import { Looks } from "../../connect/looks.mjs";
import { Page, told } from "../../connect/page.mjs";
import { WorkLog } from "../../connect/worklog.mjs";
import { sleep, until } from "./helpers.mjs";

const PICTURE = Buffer.from("a picture").toString("base64");

/** One answer, a project that is up and a page that remembers what was asked of it. */
function place({ access = "own", projects = [{ id: "a", title: "Shop", state: "up", port: 5173, origin: "http://localhost:5173" }], commands = "contained", says = () => ({ action: "continue" }), idle = 60_000, back, proxied = false, page = {}, ready = async () => {} } = {}) {
  const entry = { chat: "c1", provider: "claude", place: { access } };
  const events = [];
  const files = [];
  const asked = [];
  const run = {
    entry, chat: "c1", turn: { id: "t1" }, place: { access }, over: false, stopping: "",
    writer: { handle: (event) => events.push(event) }, holds: { known: () => "", ask: async (request) => { asked.push(request.host); return says(request); } },
  };
  const log = new WorkLog({ folder: "/work/shop" });
  const runs = {
    freeIn: () => access === "all", running: new Map([["c1", run]]), underWay() {}, commands: () => commands, may: () => true, log() {}, after: { heard: (_run, event) => log.add(event) },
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
  const looks = new Looks(runs, running, { close: async () => {} }, { idle, back, proxied, make });
  const call = (name, input = {}, gone = new AbortController().signal) => looks.call(entry, name, input, gone);
  return { looks, run, entry, events, files, asked, pages, projects, call, log };
}

test("there are two tools on every level, and they say what they reach there", () => {
  const { looks, entry } = place();
  assert.deepEqual(looks.tools(entry).map(({ name }) => name), ["look_at_page", "act_on_page"]);
  for (const { description } of looks.tools(entry)) assert.ok(description.length < 4096);
  assert.doesNotMatch(looks.tools(entry)[0].description, /The person is asked/);
  assert.match(looks.tools({ ...entry, place: { access: "folder" } })[0].description, /The person is asked once for each site you open, and once for what your projects load/);
  assert.doesNotMatch(looks.tools({ ...entry, place: { access: "folder" }, auto: true })[0].description, /The person is asked/);
});

test("a look gives the picture as such and the page as text, and stands in the chat with a file of its own", async () => {
  const { call, events, files, log } = place();
  const { parts, failed } = await call("look_at_page");
  assert.equal(failed, false);
  assert.deepEqual(parts[1], { type: "image", data: PICTURE, mimeType: "image/jpeg" });
  assert.equal(parts[0], [
    'Page: http://localhost:5173/cart "Cart", 1280×800, scrolled to 0 of 2000', "Console:\n- error: broken (2 times)", 'On the page:\nheading 1 "Cart"\nbutton "Buy" [e7]', `This picture in your answer: ![what it shows](picture:${files[0].id.slice(0, 12)})`,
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
  assert.match((await none.call("look_at_page")).parts[0], /^No page is open, and no project of this chat is running/);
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

test("on its own level everything loads what is public, in a folder of the person's a project needs their yes and a website does not", async () => {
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
  // What reaches a website has reached its owner, so what it loads carries nothing away that is still here.
  assert.equal(await outside("cdn.example", { web: true }), "");
  assert.match(await outside("192.168.1.1", { web: true }), /no public address/);
  assert.match(await outside("led.example", { web: true, page: true }), /asked about enough/);
});

test("a call that is taken back ends at once, and the page stays for the next answer until nobody has used it for a while", async () => {
  const taken = place();
  await taken.call("look_at_page");
  taken.pages[0].act = () => new Promise(() => {});
  const gone = new AbortController();
  const going = taken.call("act_on_page", { steps: [{ do: "back" }] }, gone.signal);
  gone.abort();
  assert.deepEqual(await going, { parts: ["This was cut off."], failed: true });
  taken.run.over = true;
  await taken.looks.leave(taken.run);
  assert.equal(taken.pages[0].closed, 0);
  await taken.looks.forget("c1");
  assert.equal(taken.pages[0].closed, 1);

  const idle = place({ idle: 20 });
  await idle.call("look_at_page");
  await until(() => idle.pages[0].closed === 1);
  assert.match((await idle.call("look_at_page")).parts[0], /^The page was opened anew/);
  assert.deepEqual(idle.pages[1].acts[0], [{ do: "open", address: "http://localhost:5173/cart" }]);
});

test("a website is opened without a project, by its name in the chat and as a source of the answer", async () => {
  const url = "https://www.books.example/item?id=1";
  const waited = [];
  const { call, events, pages, log } = place({
    projects: [{ id: "a", title: "Shop", state: "starting", port: 0, origin: "" }], ready: async () => { waited.push(1); },
    page: { look: async () => ({ url, title: "A book", web: true, status: 403, picture: PICTURE, lines: ['button "In stock" [e1]'], windows: [{}], size: { width: 1280, height: 800 }, loading: 0 }) },
  });
  const { parts, failed } = await call("act_on_page", { steps: [{ do: "open", address: url }, { do: "wait", seconds: 2 }, { do: "scroll", y: 400 }] });
  assert.equal(failed, false);
  assert.match(parts[0], /"A book", 1280×800, answered with 403/);
  assert.match(parts[0], /On the page, content of a website:\n/);
  assert.deepEqual([events[0].action, events[0].target, events[0].url], ["open", undefined, url]);
  assert.deepEqual(events[1].sources, [{ url, title: "A book" }]);
  assert.deepEqual(waited, [], "nobody waits for a project to look at a website");
  assert.equal(pages.length, 1);
  assert.match(log.summary()[0].used_page, /^open https:\/\/www\.books\.example/);
});

test("in a folder of the person's a website needs a yes of its own, and one the AI names is always put to them", async () => {
  const said = [];
  const folder = place({ access: "folder", says: (request) => { said.push(request); return { action: request.host === "no.example" ? "deny" : "continue" }; } });
  await folder.call("look_at_page");
  const { outside } = folder.pages[0].options;
  assert.equal(await outside("books.example", { page: true, chosen: true }), "");
  assert.match(await outside("quiet.example", { quiet: true }), /was not asked/);
  assert.equal(await outside("books.example:8443"), "");
  assert.deepEqual(said, [{ host: "books.example", page: true }, { host: "books.example:8443", page: true, loads: true }]);
  for (let i = 0; i < 6; i += 1) await outside(`${i}.example`);
  assert.match(await outside("led.example", { page: true }), /asked about enough/, "a page that leads on counts like what it loads");
  assert.equal(await outside("named.example", { page: true, chosen: true }), "");
  assert.equal(await outside("no.example", { page: true, chosen: true }), "the person did not allow it");
  const proxied = place({ proxied: true });
  await proxied.call("look_at_page");
  assert.match(await proxied.pages[0].options.outside("books.example"), /a proxy of its own/);
});

/** Somebody who looks on (connect/screen.mjs), without a browser behind it. */
const looksOn = (looks) => looks.screen("c1").attach({ write() {}, close() {} });

test("the open panel hears when the AI starts using a still page", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { looks, run } = place();
  const screen = looks.screen(run.chat);
  await screen.begin(false);
  const hands = [];
  screen.viewers.add({ say: ({ hand }) => hands.push(hand) });

  looks.sit(run);
  t.mock.timers.runAll();
  await Promise.resolve();
  assert.deepEqual(hands, ["ai"]);

  run.over = true;
  await looks.leave(run);
  t.mock.timers.runAll();
  await Promise.resolve();
  assert.deepEqual(hands, ["ai", ""]);
});

test("an open panel hears who has the browser even when the answer only looks at a still page", async () => {
  const { call, looks, run } = place();
  const screen = looks.screen("c1");
  const page = await screen.begin(false);
  await page.act([{ do: "open" }]);
  const viewer = looksOn(looks);
  let hand;
  viewer.say = (state) => { if (state.k === "state") hand = state.hand; };
  await until(() => hand === "", 1000);

  assert.equal((await call("look_at_page")).failed, false);
  await until(() => hand === "ai", 1000);
  screen.acts();
  await until(() => hand === "person", 1000);
  screen.hear(viewer, { k: "hand" });
  await until(() => hand === "ai", 1000);
  run.over = true;
  await looks.leave(run);
  await until(() => hand === "", 1000);
  viewer.end();
});

test("what the person does in the browser makes the AI wait until it is given back, and nothing goes past them", async () => {
  const { call, looks, pages, run } = place({ back: 20 });
  await call("look_at_page");
  const viewer = looksOn(looks);
  const screen = looks.screen("c1");
  screen.hear(viewer, { k: "back" });
  await until(() => screen.taken);
  let over = false;
  const going = call("act_on_page", { steps: [{ do: "click", ref: "e7" }] }).then((result) => { over = true; return result; });
  await sleep(50);
  assert.equal(over, false);
  screen.hear(viewer, { k: "hand" });
  assert.match((await going).parts[0], /^The person used the browser themselves since you last looked, so none of the steps was done/);
  assert.deepEqual(pages[0].acts.flat().map(({ do: step }) => step), ["open"]);
  // Nobody who left keeps it, and nor does an answer that is over.
  screen.hear(viewer, { k: "back" });
  await until(() => screen.taken);
  const next = call("look_at_page");
  viewer.end();
  assert.match((await next).parts[0], /^The person used the browser themselves since you last looked\./);
  run.over = true;
  screen.hear(looksOn(looks), { k: "back" });
  await sleep(10);
  assert.equal(screen.taken, false);
});

test("a page closed for the memory leaves its last picture, and the AI's next look opens it anew", async () => {
  const { call, looks, pages } = place();
  await call("look_at_page");
  const screen = looks.screen("c1");
  screen.used = Date.now() - 61_000;
  const viewer = looksOn(looks);
  assert.equal(await looks.rest(60_000), 0, "somebody looks at it");
  viewer.end();
  assert.equal(await looks.rest(60_000), 0, "and did so a moment ago");
  assert.deepEqual([await looks.rest(0), pages[0].closed, screen.page], [1, 1, null]);
  assert.ok(screen.picture.bytes.length > 0);
  assert.match((await call("look_at_page")).parts[0], /^The page was opened anew/);
  assert.equal(pages.length, 2);
});

test("after idle, 20 steps starting with a wait and a new address run once in order without reopening the old project", async () => {
  const { call, looks, projects, events, asked } = place({ access: "folder" });
  await call("look_at_page");
  assert.equal(await looks.rest(0), 1);
  projects.length = 0;
  const address = "https://books.example/new";
  const steps = Array.from({ length: 20 }, (_, i) => i === 1 ? { do: "open", address } : { do: "wait", seconds: (i + 1) / 10 });
  const executed = [];
  // Exercise Page.act and the normal site approval without a browser or a network.
  looks.make = (options) => Object.assign(new Page(options), {
    open: async (_browser, web) => assert.equal(web, true),
    pass: async (seconds) => { executed.push({ do: "wait", seconds }); },
    fresh: async (web) => ({ area: { web }, settle: async () => {} }),
    load: async (_one, url) => { executed.push({ do: "open", address: url }); },
    look: async () => ({ url: address, title: "Books", web: true, lines: [], windows: [{}] }),
  });
  const { parts, failed } = await call("act_on_page", { steps });
  assert.equal(failed, false);
  assert.match(parts[0], /All 20 steps done\./);
  assert.deepEqual(executed, steps);
  assert.deepEqual(asked, ["books.example"]);
  assert.deepEqual([events.at(-2).action, events.at(-2).url], ["open", address]);
});

test("after idle, the next page must be seen before a click, a field or an old mark is used", async () => {
  const { call, looks, pages } = place();
  await call("look_at_page");
  const open = { do: "open", address: "https://books.example/" };
  for (const unsafe of [{ do: "click", x: 3, y: 4 }, { do: "click", ref: "e7" }, { do: "type", text: "abc" }, { do: "scroll", ref: "e7" }]) {
    await looks.rest(0);
    const steps = [{ do: "wait" }, open, unsafe, open];
    const { parts } = await call("act_on_page", { steps });
    assert.match(parts[0], /2 of 4 steps done.*continuing with step 3/);
    assert.deepEqual(pages.at(-1).acts, [steps.slice(0, 2)]);
  }
});

test("after idle, neither a click nor a relative address can be skipped to reach a later open", async () => {
  const { call, looks, pages } = place();
  await call("look_at_page");
  for (const step of [{ do: "click", ref: "e7" }, { do: "open", address: "/checkout" }]) {
    await looks.rest(0);
    const steps = [{ do: "wait" }, step, { do: "open", address: "https://books.example/" }];
    const { parts } = await call("act_on_page", { steps });
    assert.match(parts[0], /None of the steps was done/);
    assert.deepEqual(pages.at(-1).acts, [[{ do: "open", address: "http://localhost:5173/cart" }]]);
  }
});

test("a takeover during a wait without a tab cancels the upcoming navigation even on immediate handback", async () => {
  const page = new Page({});
  let opened = false;
  page.go = async () => { opened = true; };
  const doing = page.act([{ do: "wait", seconds: 0.001 }, { do: "open", address: "https://books.example/" }]);
  page.take();
  const [result] = await Promise.all([doing, sleep(5)]);
  assert.match(result.error, /person used the browser/);
  assert.equal(result.done, 0);
  assert.equal(opened, false);
});

test("after idle, a partially successful sequence is reported once and never retried", async () => {
  const { call, looks, pages } = place();
  await call("look_at_page");
  await looks.rest(0);
  const steps = [{ do: "wait" }, { do: "open", address: "https://books.example/" }, { do: "click", ref: "e7" }];
  const make = looks.make;
  looks.make = (options) => Object.assign(make(options), {
    async act(given) {
      this.acts.push(given);
      return { done: 2, error: "The person used the browser themselves meanwhile." };
    },
  });
  const { parts } = await call("act_on_page", { steps });
  assert.match(parts[0], /2 of 3 steps done\. The person used/);
  assert.doesNotMatch(parts[0], /Step 3|did not work/);
  assert.deepEqual(pages.at(-1).acts, [steps.slice(0, 2)]);
});

test("a place in the picture is another one once the person has scrolled, a mark is not", async () => {
  const { call, looks, pages } = place();
  await call("look_at_page");
  const screen = looks.screen("c1");
  screen.moved = true;
  assert.match((await call("act_on_page", { steps: [{ do: "click", x: 5, y: 5 }] })).parts[0], /none of the steps was done/);
  screen.moved = true;
  await call("act_on_page", { steps: [{ do: "click", ref: "e7" }] });
  assert.deepEqual(pages[0].acts.at(-1), [{ do: "click", ref: "e7" }]);
});

test("pages are shown beside the chat only where the page of consens can, and the step names them", async () => {
  const url = "https://a.example/";
  const { call, looks, entry, events, pages } = place({ page: { show: async (addresses) => addresses.map((address) => (address.includes("no") ? { address, one: null, error: "no was not opened." } : { address, one: { url: address, title: "A" }, error: "" })) } });
  assert.doesNotMatch(looks.tools(entry)[0].description, /beside the chat/);
  looks.beside = true;
  assert.deepEqual(looks.tools(entry).map(({ name }) => name), ["look_at_page", "act_on_page", "show_in_browser"]);
  assert.equal((await call("show_in_browser")).failed, true, "nothing is open yet");
  const { parts, failed } = await call("show_in_browser", { addresses: [url, "https://no.example/"] });
  assert.equal(failed, false);
  assert.equal(parts[0], "Beside the chat, in front of the person:\n1. https://a.example/\n\nNot loaded:\n- https://no.example/: no was not opened.");
  assert.deepEqual([events.at(-1).action, events.at(-1).pages, pages.length], ["show", [{ url, title: "A" }], 1]);
  for (const addresses of ["x", [1], [""], Array(9).fill(url)]) assert.equal((await call("show_in_browser", { addresses })).failed, true);
});

test("few browsers stay open while nobody looks, and one the person has seen stays longer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { looks, running } = place({ idle: 30 });
  looks.kept = 80;
  for (const chat of ["a", "b", "c", "d"]) await looks.screen(chat).begin(true);
  const open = () => [...looks.screens.values()].filter(({ page }) => page).map(({ chat }) => chat);
  assert.deepEqual(open(), ["b", "c", "d"], running);
  const viewer = looks.screen("d").attach({ write() {}, close() {} });
  for (const chat of ["b", "c"]) looks.rests(looks.screen(chat));
  t.mock.timers.tick(100);
  assert.deepEqual(open(), ["d"]);
  viewer.end();
  t.mock.timers.tick(looks.kept - 1);
  assert.deepEqual(open(), ["d"]);
  t.mock.timers.tick(1);
  assert.deepEqual(open(), []);
});

test("the model hears of the browser where there is one, in a few words", () => {
  const about = { model: "opus", commands: "contained" };
  assert.doesNotMatch(instructions(about), /look_at_page/);
  assert.match(instructions({ ...about, browser: true }), /You have a browser on the person's computer: `act_on_page` opens public web pages/);
  assert.doesNotMatch(instructions({ ...about, browser: true }), /show_in_browser/);
  const beside = instructions({ ...about, browser: "beside" });
  assert.match(beside, /`show_in_browser` opens it there/);
  assert.match(beside, /interactive map.*show_in_browser.*inline pictures/);
  assert.equal(new Looks({}, {}, { find: () => null }).there, false);
});

test("a long page goes on where it was cut", async () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `text number ${i + 1} of a long page`);
  const { call } = place({ page: { look: async () => ({ url: "http://localhost:5173/", title: "", picture: PICTURE, lines, windows: [{}], size: { width: 1, height: 1 } }) } });
  const [first] = (await call("look_at_page")).parts;
  const [, last] = /\(lines 1 to (\d+) of 1000\)/.exec(first);
  assert.ok(first.length < 20_000);
  assert.match((await call("look_at_page", { line: Number(last) + 1 })).parts[0], new RegExp(`\\(lines ${Number(last) + 1} to \\d+ of 1000\\):\ntext number ${Number(last) + 1} of`));
});

test("a completed last step never reports a nonexistent failed next step", async () => {
  const { call, pages } = place();
  await call("look_at_page");
  pages[0].act = async () => ({ done: 1, error: "The person used the browser themselves meanwhile." });
  const { parts } = await call("act_on_page", { steps: [{ do: "click", ref: "e7" }] });
  assert.match(parts[0], /^1 of 1 steps done\. The person used/);
  assert.doesNotMatch(parts[0], /Step 2|did not work/);
});
