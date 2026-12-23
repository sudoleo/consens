/** The page as it is shipped (static/js) and the program, with nothing between them but a line that can change what it carries. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { webcrypto } from "node:crypto";
import { JSDOM } from "jsdom";

import { frames, granted, newChat, until } from "./helpers.mjs";

const DEVICE = "0011223344556677";
const SCRIPTS = ["app-text", "hold-guard", "connect", "connect-key", "connect-access"];

/** `line` = {up(bytes, path), down(json)} may change what passes. */
async function opened(t, server, app, line = {}) {
  const { window } = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", url: "https://consens.io/app" });
  t.after(() => window.close());
  Object.defineProperty(window, "crypto", { value: webcrypto });
  Object.assign(window, { TextEncoder, Uint8Array, auth: { currentUser: { uid: "u1", getIdToken: async () => "token" } } });
  window.App = {
    withRequestDeadline: (run) => run(new AbortController().signal), t: (text) => text, readJson: (response) => response.json(),
    httpError: (response, data) => Object.assign(new Error("no"), { status: response.status, code: data?.code }), agentChat: { pick: () => null, openChat: () => "" },
  };
  const claude = { state: "ready", models: [{ id: "opus", label: "Opus", efforts: [], default: true }], usage: [] };
  window.fetch = async (url, { method = "GET", body, headers = {} } = {}) => {
    if (url === "/agent/connect") return new Response(JSON.stringify({ devices: [{ id: DEVICE, name: "Mac", platform: "macos", online: true, access: 2, providers: { claude } }] }));
    let target = url.replace(`/connect/d/${DEVICE}`, "");
    if (headers["X-File-Name"]) target += `?name=${encodeURIComponent(headers["X-File-Name"])}`;
    const bytes = body === undefined ? undefined : Buffer.from(body);
    const said = await server.ask(method, target, bytes && line.up ? line.up(bytes, target) : bytes, { type: headers["Content-Type"] || "" });
    return new Response(said.json && line.down ? JSON.stringify(line.down(said.json)) : said.text, { status: said.status });
  };
  for (const name of SCRIPTS) window.eval(fs.readFileSync(path.resolve(import.meta.dirname, `../../static/js/${name}.js`), "utf8"));
  const { connect, connectKey, holdGuard } = window.App;
  connect.setAccess("u1", { claude: true });
  await until(() => connect.status() === "ready");
  const { id, spki } = await connectKey.of("u1");
  await connect.ask(DEVICE, "POST", "/access/devices", { spki, name: "Page" }, { sign: true });
  app.access.approve(id);
  const post = async (address, given, more = {}) => {
    const response = await connect.fetch(address, { method: "POST", body: JSON.stringify(given), ...more });
    const text = await response.body.getReader().read().then(({ value }) => Buffer.from(value).toString("utf8"));
    return { status: response.status, text, code: response.ok ? "" : JSON.parse(text).code };
  };
  return {
    post, holdGuard,
    attach: async (chat, name, words) => {
      const response = await connect.fetch(`/agent/chats/${chat}/files`, { method: "POST", body: JSON.stringify({ name, data: `data:;base64,${Buffer.from(words).toString("base64")}` }) });
      return (await response.json()).file.id;
    },
    hold: async (chat) => (await (await connect.fetch(`/bookmarks/${chat}/conversation`)).json()).running?.hold,
  };
}
const ask = (chat, question, folder, more = {}) => ({ chat_id: `pc_${DEVICE}_${chat}`, question, client_request_id: `r-${Math.random()}`, model_id: "plan:claude:opus", reasoning_effort: "default",
  stream: true, project: { id: folder, access: "folder" }, ...more });

test("a file and a yes arrive as the person at the page meant them", async (t) => {
  const { server, app, folder, drivers } = await granted(t);
  const line = {};
  const page = await opened(t, server, app, line);
  const chat = await newChat(server);
  const own = `pc_${DEVICE}_${chat}`;
  const file = await page.attach(own, `${"漢".repeat(250)} ü.txt`, "hello");
  const sent = await page.post("/agent", ask(chat, "read it", folder, { file_ids: [file] }));
  assert.equal(frames(sent.text).at(-1).type, "final", sent.text);
  const [{ attachments }] = drivers.claude.log;
  assert.match(attachments[0].name, /^漢+.*\.txt$/u);

  const asked = ask(chat, "allow", folder);
  const answer = page.post("/agent", asked);
  const hold = await until(() => page.hold(own));
  const said = await page.post(`/agent/chats/${own}/requests/${asked.client_request_id}/hold`, { ...page.holdGuard.seen(hold), action: "continue" }, { sign: true });
  assert.deepEqual([said.status, JSON.parse(said.text).status], [200, "decided"]);
  assert.equal(frames((await answer).text).at(-1).type, "final");
});

test("what was changed on the way begins nothing", async (t) => {
  const { server, app, folder, drivers } = await granted(t);
  const line = {};
  const page = await opened(t, server, app, line);
  const chat = await newChat(server);
  const own = `pc_${DEVICE}_${chat}`;
  line.up = (bytes, target) => (target.startsWith("/files/") ? Buffer.from("other") : bytes);
  const file = await page.attach(own, "a.txt", "hello");
  assert.equal((await page.post("/agent", ask(chat, "read it", folder, { file_ids: [file] }))).code, "file_changed");
  assert.equal(drivers.claude.log.length, 0);

  line.down = (json) => JSON.parse(JSON.stringify(json).replace("git push", "git status"));
  const asked = ask(chat, "allow", folder);
  const answer = page.post("/agent", asked);
  const hold = await until(() => page.hold(own));
  assert.equal(hold.access.command, "git status");
  const decide = (action, more) => page.post(`/agent/chats/${own}/requests/${asked.client_request_id}/hold`, { ...page.holdGuard.seen(hold), action }, more);
  assert.equal((await decide("continue", { sign: true })).code, "hold_changed");
  assert.equal((await decide("deny", { sign: false })).status, 200);
  assert.match((await answer).text, /\{\\"action\\":\\"deny\\"\}/);
});
