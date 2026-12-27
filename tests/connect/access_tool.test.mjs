/** The AI of a chat asks for the whole computer (connect/access_tool.mjs): a card in the turn, never a right. */
import assert from "node:assert/strict";
import test from "node:test";

import { AccessTool } from "../../connect/access_tool.mjs";
import { callTool } from "./fake_driver.mjs";
import { granted, newChat, question, until } from "./helpers.mjs";

const reason = "Der Ordner „Fotos“ liegt außerhalb.";

async function scene(t, more) {
  const setup = await granted(t);
  const { server, browser, folder, app } = setup;
  const names = (chat) => app.runs.toolbox.parts.find((part) => part instanceof AccessTool).tools({ chat }).map(({ name }) => name);
  /** An answer in which the tool is called once: what the model hears, and the turn. */
  const call = async (chat, args, body = {}) => {
    const sent = question(chat, "hush", { project: { id: folder, access: "folder" }, raises: true, ...body });
    browser.send(server, "POST /agent", sent);
    const run = await until(() => { const found = app.runs.running.get(chat); return found?.entry?.door && found.begun !== undefined && found; });
    const { message } = await callTool(run.entry.door, "tools/call", { name: "ask_for_access", arguments: args });
    const { access_wanted: wanted } = run.turn, { instructions } = run.entry.opened;
    app.runs.stop(chat, sent.client_request_id);
    await until(() => !app.runs.running.has(chat));
    return { text: message.result?.content[0].text, wanted, instructions };
  };
  return { ...setup, names, call, ...more };
}

test("the request stands in the turn and the chat stays on the access it has", async (t) => {
  const { app, server, call } = await scene(t);
  const chat = await newChat(server);
  const { text, wanted, instructions } = await call(chat, { reason });
  assert.match(text, /Nothing has changed yet/);
  assert.match(instructions, /ask_for_access/);
  assert.deepEqual(wanted, { access: "all", reason });
  assert.equal(app.store.get(chat).project.access, "folder");
});

test("it says no where nobody could see the card, and to a reason that is none", async (t) => {
  const { server, call } = await scene(t);
  const chat = await newChat(server);
  const old = await call(chat, { reason }, { raises: undefined });
  assert.match(old.text, /cannot be asked here/);
  assert.equal(old.wanted, undefined);
  for (const wrong of [{}, { reason: " " }, { reason: "x".repeat(301) }]) {
    const { text, wanted } = await call(chat, wrong);
    assert.match(text, /1 to 300 characters/);
    assert.equal(wanted, undefined);
  }
});

test("only a chat that could be raised has the tool", async (t) => {
  const { app, server, browser, folder, names } = await scene(t);
  const signed = await newChat(server), open = await newChat(server);
  await browser.send(server, "POST /agent", question(signed, "hi", { project: { id: folder, access: "folder" } }));
  await server.ask("POST", "/agent", question(open, "hi"));
  assert.deepEqual([names(signed), names(open)], [["ask_for_access"], []]);
  await browser.send(server, "POST /agent", question(signed, "again", { project: { id: folder, access: "all" } }));
  assert.equal(app.store.get(signed).project.access, "all");
  assert.deepEqual(names(signed), []);
});
