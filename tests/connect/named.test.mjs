/** A file an answer names, opened on the page: only one of the folder the chat works in, and only for an approved browser. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { MOST_TEXT, placeIn } from "../../connect/named.mjs";
import { granted, newChat, question, tempDir } from "./helpers.mjs";

test("a path with its line, as the provider programs write it", () => {
  for (const [said, name, line] of [["src/a.js", "src/a.js", 0], ["src/a.js:12", "src/a.js", 12], ["/x/a.js:12:3", "/x/a.js", 12], ["a.js#L7", "a.js", 7], ["a.js#L7-L9", "a.js", 7], ["a.js:7-9", "a.js", 7], ["C:\\x\\a.js:4", "C:\\x\\a.js", 4], ["a b.md", "a b.md", 0]]) {
    assert.deepEqual(placeIn(said), { name, line });
  }
});

test("shows a file of the project by the way it was named, and nothing else", async (t) => {
  const { server, app, browser, project, folder } = await granted(t);
  const chat = await newChat(server), at = `/agent/chats/${chat}/file`;
  const put = (name, text) => { fs.mkdirSync(path.dirname(path.join(project, name)), { recursive: true }); fs.writeFileSync(path.join(project, name), text); };
  for (const [name, text] of Object.entries({ "src/price.js": "one\n", "src/a/index.js": "a\n", "src/b/index.js": "b\n", ".env": "KEY=1\n", "infra/.aws/config": "a\n", "x.bin": "a\0b", "large.txt": "x".repeat(MOST_TEXT + 1) })) put(name, text);
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" } }));
  const ask = async (said) => { const { json, status } = await browser.send(server, `POST ${at}`, { path: said }); return json.code || [status, json.path, json.line, json.text]; };
  assert.equal((await server.ask("POST", at, { path: "src/price.js" })).json.code, "proof_required");
  const found = [200, "src/price.js", 3, "one\n"];
  for (const said of ["src/price.js:3", "./src/price.js#L3", `${path.join(project, "src", "price.js")}:3`, "price.js:3"]) assert.deepEqual(await ask(said), found, said);
  assert.equal(await ask("index.js"), "file_unclear");
  assert.equal((await ask("b/index.js"))[1], "src/b/index.js");
  for (const said of ["../x", "gone.js", "/etc/hosts", "src", ".git/config"]) assert.equal(await ask(said), "file_gone", said);
  for (const said of [".env", "infra/.aws/config", "x.bin", "large.txt"]) assert.equal(await ask(said), "file_unreadable", said);
  if (process.platform !== "win32") {
    const outside = path.join(tempDir(t), "secret.txt");
    fs.writeFileSync(outside, "no");
    fs.symlinkSync(outside, path.join(project, "link.txt"));
    assert.equal(await ask("link.txt"), "file_unreadable");
  }
  app.access.removeFolder(folder);
  assert.equal(await ask("src/price.js"), "folder_gone");
});
