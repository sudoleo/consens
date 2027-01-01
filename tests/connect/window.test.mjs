/** The questions of the page as windows of a Mac that was connected in the terminal (connect/window.mjs). */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { hasScreen } from "../../connect/window.mjs";
import { Browser } from "./browser.mjs";
import { computer, tempDir, until } from "./helpers.mjs";

/** `click(answer)` answers the window that is open; it says what stood in it. */
async function screen(t, options = {}) {
  const shown = [];
  const windows = { lang: "en", open(question) {
    let done;
    const said = new Promise((resolve) => { done = resolve; });
    shown.push({ question, done, closed: false });
    const mine = shown.at(-1);
    return { said, close() { mine.closed = true; done(null); } };
  } };
  const user = tempDir();
  const project = path.join(user, "shop");
  fs.mkdirSync(project);
  const setup = await computer(t, { userHome: user, windows, ...options });
  const click = async (answer) => {
    const count = shown.length;
    await until(() => shown[count - 1] && !shown[count - 1].closed);
    shown[count - 1].done(answer);
    await until(() => setup.app.windows.now === null || shown.length > count);
    return shown[count - 1].question;
  };
  return { ...setup, shown, user, project, click };
}
const ask = (server, what) => server.ask("POST", "/access/ask", { what });

test("a question of the page opens a window, and a folder picked in it is one the chats work in", async (t) => {
  const { app, server, shown, project, click } = await screen(t);
  assert.deepEqual((await ask(server, "access")).json, { asking: "access" }, "nothing to type");
  const { title, buttons, folder } = await click({ button: 0, path: project });
  assert.equal(title, "What may consens do on this Mac?");
  assert.deepEqual(buttons, ["Choose a folder…", "Whole computer", "Change nothing"]);
  assert.equal(folder.button, "Allow");
  assert.equal(shown.length, 1, "one window for both");
  const { json } = await server.ask("GET", "/access");
  assert.deepEqual([json.most, json.asking, json.folders.map(({ name }) => name), json.chosen.id], ["folder", "", ["shop"], json.folders[0].id]);
  assert.equal(app.windows.now, null);
});

test("the whole computer is given by a second, explicit choice, and a folder takes nothing of it away", async (t) => {
  const { app, server, project, click } = await screen(t);
  await ask(server, "access");
  await click({ button: 1 });
  const confirm = await click({ button: 1 });
  assert.match(confirm.title, /\?$/);
  assert.match(confirm.text, /[Aa]ll chats.*web addresses/);
  assert.equal(app.access.most, "all");
  await ask(server, "folder");
  assert.equal((await click({ path: project })).title, undefined, "the system's own window for folders");
  assert.deepEqual([app.access.most, app.access.places.length], ["all", 1]);
});

test("closing it is a no, and twice no is heard", async (t) => {
  const { app, server, click } = await screen(t);
  await ask(server, "access");
  await click({ button: 2 });
  await ask(server, "folder");
  await click({ path: "" });
  assert.equal(app.access.most, "");
  assert.equal((await ask(server, "access")).json.code, "declined");
});

test("a folder that cannot be taken is asked for again with the reason", async (t) => {
  const { app, server, shown, user, project, click } = await screen(t);
  await ask(server, "folder");
  await click({ path: user });
  await until(() => shown.length === 2);
  assert.match((await click({ path: project })).folder.text, /^consens cannot use this folder\. .*Which folder/);
  assert.equal(app.access.places.length, 1);
});

test("a browser that waits is shown with its number and allowed by a click", async (t) => {
  const { app, server, click } = await screen(t);
  const browser = await Browser.make("iPhone, Safari");
  const { json } = await browser.send(server, "POST /access/devices", { spki: browser.spki, name: browser.name });
  assert.deepEqual([json.state, json.command], ["waiting", undefined]);
  const { text, buttons } = await click({ button: 0 });
  assert.match(text, new RegExp(`^iPhone, Safari\\n\\nCode: ${json.code}\\n`));
  assert.deepEqual(buttons, ["Allow", "Don’t allow"]);
  assert.deepEqual(app.access.state.devices.map(({ id }) => id), [browser.id]);
});

test("a browser that waits since before a restart gets its window again", async (t) => {
  const { app, server, home, shown } = await screen(t);
  const browser = await Browser.make("iPhone, Safari");
  await browser.send(server, "POST /access/devices", { spki: browser.spki, name: browser.name });
  await until(() => shown.length === 1);
  await app.stop();
  const after = await screen(t, { server, home });
  await until(() => after.shown.length === 1);
  assert.match((await after.click({ button: 0 })).text, /^iPhone, Safari/);
  assert.deepEqual(after.app.access.state.devices.map(({ id }) => id), [browser.id]);
});

test("answered elsewhere, the window goes; where none opens, the page has the command", async (t) => {
  const { app, server, shown } = await screen(t);
  await ask(server, "access");
  await app.person({ do: "grant", level: "folder" });
  await until(() => shown[0].closed && !app.windows.now);
  assert.equal(app.windows.able, true);
  await ask(server, "access");
  shown[1].done(null);
  await until(() => !app.windows.now);
  await app.person({ do: "decline" });
  assert.equal((await ask(server, "access")).json.command, "consens-connect access");
  assert.equal(shown.length, 2);
});

test("only the service of a logged-in Mac has a screen", () => {
  assert.equal(hasScreen({ XPC_SERVICE_NAME: "io.consens.connect" }, "darwin"), true);
  assert.equal(hasScreen({ XPC_SERVICE_NAME: "0" }, "darwin"), false);
  assert.equal(hasScreen({ XPC_SERVICE_NAME: "io.consens.connect" }, "linux"), false);
});

test("the Mac's second question starts with no and nothing else counts as a yes", async t => {
  const { app, server, click } = await screen(t);
  await ask(server, "access");
  await click({ button: 1 });
  assert.equal(app.access.most, "");
  const { buttons } = await click({ button: 0 });
  assert.deepEqual(buttons, ["Change nothing", "Allow full access"]);
  assert.equal(app.access.most, "");
});
