/** What the overview of all tasks may cost: it runs all day on every open page, also over a phone's line. */
import assert from "node:assert/strict";
import test from "node:test";

import { Tasks, gistOf } from "../../connect/tasks.mjs";

const id = (n) => n.toString(16).padStart(32, "0");
const TITLE = "Vergleiche die drei Angebote für die Wärmepumpe im Altbau";
const step = (n) => ({ kind: "tool", name: "web_search", status: "running", queries: [`Wärmepumpe Altbau Förderung 2026 Voraussetzungen ${n}`] });

/** Eight tasks at work, two in line, and `ended` ones nobody has looked at. */
function busy({ ended = 80 } = {}) {
  const at = (minutes) => new Date(Date.UTC(2026, 11, 22, 12) - minutes * 60_000).toISOString();
  const chats = new Map();
  const running = new Map();
  for (let i = 0; i < 10; i += 1) {
    chats.set(id(i), { id: id(i), title: TITLE, updated_at: at(i) });
    running.set(id(i), { request: `r-${"x".repeat(36)}`, provider: "claude", startedAt: Date.now(), turn: { agent_settings: { label: "Claude Opus 5.6" }, agent_activity: [] }, queued: i > 7, step: step(i) });
  }
  for (let i = 10; i < 10 + ended; i += 1) {
    chats.set(id(i), { id: id(i), title: TITLE, updated_at: at(i), model_label: "Claude Opus 5.6", unseen: { state: "done", provider: "claude" },
      gist: "Angebot B ist am günstigsten, wenn die Förderung wie beantragt kommt; bei A fehlt der hydraulische Abgleich." });
  }
  return { chats, running, tasks: new Tasks({ store: { chats, get: (chat) => chats.get(chat), known: (chat) => chats.get(chat), gone: (chat) => !chats.has(chat) }, running }) };
}

const data = (frame) => JSON.parse(/\ndata: (.*)\n/.exec(frame)[1]);

test("the first state stays below 12 KiB, and what failed is always in it", async () => {
  const { chats, tasks } = busy();
  const oldest = [...chats.values()].at(-1);
  oldest.unseen = { state: "failed", provider: "claude", code: "limit_reached" };
  const { value } = await tasks.follow().next();
  assert.ok(Buffer.byteLength(value) <= 12 * 1024, String(Buffer.byteLength(value)));
  assert.ok(data(value).tasks.some((task) => task.id === oldest.id));
});

test("the first state includes a deferred worker and its idle project chat exactly once", async () => {
  const { chats, tasks } = busy({ ended: 0 });
  const lead = { id: id(51), coordinates: true, title: "Main" };
  chats.set(lead.id, lead);
  chats.set(id(52), { id: id(52), started_by: { chat: lead.id }, title: "Later" });
  chats.get(id(9)).started_by = { chat: lead.id };
  tasks.later = { chats: [id(52)], of: chat => chat === id(52) ? { at: Date.now() + 1000 } : null };
  const stream = tasks.follow();
  const { rows } = data((await stream.next()).value);
  assert.deepEqual(rows.map(row => row.id).sort(), [id(9), lead.id, id(52)]);
  assert.equal(rows.find(row => row.id === id(52)).task.by, lead.id);
  await stream.return();
});

test("eight tasks that take a step every two seconds stay below 2 KiB a second", async () => {
  const { running, tasks } = busy();
  const stream = tasks.follow();
  await stream.next();
  let bytes = 0;
  // Two seconds of it, counted in messages and not by the clock.
  for (let turn = 0; turn < 4; turn += 1) {
    for (const n of [turn * 2, turn * 2 + 1]) {
      running.get(id(n)).step = step(100 + n);
      tasks.changed(id(n), false);
    }
    bytes += Buffer.byteLength((await stream.next()).value);
  }
  assert.ok(bytes <= 4 * 1024, String(bytes));
});

test("a step travels alone, a new state with everything", async () => {
  const { running, tasks } = busy();
  const stream = tasks.follow();
  await stream.next();
  tasks.changed(id(1), false);
  assert.deepEqual(data((await stream.next()).value), { tasks: [], gone: [], steps: [{ id: id(1), step: step(1) }] });
  running.get(id(8)).queued = false;
  const asked = performance.now();
  tasks.changed(id(8));
  const change = data((await stream.next()).value);
  assert.equal(change.tasks[0].state, "running");
  assert.ok(performance.now() - asked < 250);
});

test("a finished answer's first plain line stands for it in the lists", () => {
  assert.equal(gistOf("# Ergebnis\n\n**Angebot B** ist [am günstigsten](https://a.example).\n\nMehr"), "Angebot B ist am günstigsten.");
  assert.equal(gistOf("```js\nlet a;\n```\n| a | b |\n- Erstens"), "Erstens");
  assert.equal(gistOf("## Nur eine Überschrift"), "Nur eine Überschrift");
  assert.equal(gistOf("| Stadt | Preis |\n|---|---|\n| Rom | 90 |").split(" ")[0], "Stadt");
  assert.equal(gistOf(""), "");
  assert.ok(gistOf("Wort ".repeat(200)).length <= 160);
  const drawn = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9">\n  <title>Logo</title>\n${'  <path d="M0 0h9v9z"/>\n'.repeat(400)}</svg>`;
  assert.equal(gistOf(`${drawn}\n\nDas Logo ist **fertig**.`), "Das Logo ist fertig.");
  assert.equal(gistOf('{\n  "name": "Rom",\n  "preise": [\n    "90"\n  ]\n}\nRom ist am günstigsten.'), "Rom ist am günstigsten.");
  assert.equal(gistOf("The <svg> element is closed now."), "The <svg> element is closed now.");
  assert.equal(gistOf("[Angebot B](https://a.example) gewinnt."), "Angebot B gewinnt.");
  // Nothing else in it: the page names it for what it is (connect-tasks.js).
  assert.match(gistOf(drawn), /^<svg /);
});

test("how the computer is doing travels alone, only when it changes, and never where there is nothing to tell", async () => {
  const { tasks } = busy();
  const stream = tasks.follow();
  assert.ok(!("strain" in data((await stream.next()).value)));
  const bytes = 3 * 1024 ** 3;
  const strain = { level: "critical", since: new Date().toISOString(), freed: bytes, ended: [1, 2, 3].map((n) => ({ kind: "command", chat: id(n), bytes })) };
  tasks.strained(strain);
  const { value } = await stream.next();
  assert.deepEqual(data(value), { tasks: [], gone: [], strain });
  assert.ok(Buffer.byteLength(value) <= 512, String(Buffer.byteLength(value)));
  // The next step of an answer says nothing of it again.
  tasks.changed(id(1), false);
  assert.ok(!("strain" in data((await stream.next()).value)));
  assert.deepEqual(data((await tasks.follow().next()).value).strain, strain);
  tasks.strained(null);
  assert.equal(data((await stream.next()).value).strain, null);
});
