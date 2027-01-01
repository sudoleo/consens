/** The folder a chat works in: what the page hears of it, and who may have it shown at the computer. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { branchOf, showFolder } from "../../connect/folder.mjs";
import { Browser } from "./browser.mjs";
import { computer, granted, newChat, question, tempDir } from "./helpers.mjs";

const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

test("the branch is read where Git keeps it, also from a folder within and from a worktree", (t) => {
  const home = tempDir(t);
  const shop = path.join(home, "shop"), deep = path.join(shop, "src", "pages"), beside = path.join(home, "beside");
  fs.mkdirSync(deep, { recursive: true });
  assert.equal(branchOf(deep, home), "");
  put(path.join(shop, ".git", "HEAD"), "ref: refs/heads/feat/kontakt\n");
  assert.deepEqual([branchOf(shop, home), branchOf(deep, home)], ["feat/kontakt", "feat/kontakt"]);
  put(path.join(shop, ".git", "worktrees", "beside", "HEAD"), "ref: refs/heads/other\n");
  put(path.join(beside, ".git"), `gitdir: ${path.join(shop, ".git", "worktrees", "beside")}\n`);
  assert.equal(branchOf(beside, home), "", "the repository does not know this folder");
  put(path.join(shop, ".git", "worktrees", "beside", "commondir"), "../..\n");
  put(path.join(shop, ".git", "worktrees", "beside", "gitdir"), `${path.join(beside, ".git")}\n`);
  assert.equal(branchOf(beside, home), "other");
  put(path.join(shop, ".git", "worktrees", "beside", "commondir"), "../../..\n");
  assert.equal(branchOf(beside, home), "", "not a worktree of what it shares with");
  put(path.join(shop, ".git", "HEAD"), "0123456789012345678901234567890123456789\n");
  assert.equal(branchOf(shop, home), "", "no branch, but a commit");
  for (const name of ["//Users/me/secret", "/Users/me", "a//b", "a/", "../up", "two words", "a\\b", "C:/x"]) {
    put(path.join(shop, ".git", "HEAD"), `ref: refs/heads/${name}\n`);
    assert.equal(branchOf(shop, home), "", name);
  }
});

test("a repository of the home folder itself, and a file that only looks like Git's, say nothing", (t) => {
  const home = tempDir(t), shop = path.join(home, "shop");
  fs.mkdirSync(shop);
  put(path.join(home, ".git", "HEAD"), "ref: refs/heads/dotfiles\n");
  assert.equal(branchOf(shop, home), "");
  put(path.join(home, "secret"), "password");
  put(path.join(shop, ".git"), `gitdir: ${home}\n`);
  assert.equal(branchOf(shop, home), "");
  fs.rmSync(path.join(shop, ".git"));
  fs.mkdirSync(path.join(shop, ".git", "HEAD"), { recursive: true });
  assert.equal(branchOf(shop, home), "");
});

test("only an approved browser has the folder shown, and it is the one the chat works in", async (t) => {
  const { server, app, browser, project, folder } = await granted(t);
  const shown = [];
  app.api.show = async (place) => { shown.push(place); };
  const chat = await newChat(server);
  const at = `/agent/chats/${chat}/folder`;
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" } }));
  put(path.join(project, ".git", "HEAD"), "ref: refs/heads/main\n");
  const said = await server.ask("GET", at);
  assert.deepEqual(said.json, { here: true, branch: "main" });
  assert.ok(!said.text.includes(path.basename(project)));
  assert.deepEqual([(await server.ask("POST", `${at}/open`, {})).status, shown], [403, []]);
  assert.equal((await (await Browser.make("Evil")).send(server, `POST ${at}/open`, {})).json.code, "device_unknown");
  assert.equal((await browser.send(server, `POST ${at}/open`, {})).status, 200);
  assert.deepEqual(shown, [project]);
  app.access.removeFolder(folder);
  assert.deepEqual((await server.ask("GET", at)).json, { here: false, branch: "" });
  assert.equal((await browser.send(server, `POST ${at}/open`, {})).json.code, "folder_gone");
  assert.equal(shown.length, 1);
});

test("a chat in its own folder has that one shown, and no branch", async (t) => {
  const { server, app } = await computer(t);
  const browser = await (await Browser.make()).approved(app);
  const chat = await newChat(server);
  const at = `/agent/chats/${chat}/folder`;
  await server.ask("POST", "/agent", question(chat, "hi"));
  let shown = "";
  app.api.show = async (place) => { shown = place; };
  assert.equal((await server.ask("GET", at)).json.branch, "");
  assert.equal((await server.ask("POST", `${at}/open`, {})).json.code, "proof_required");
  await browser.send(server, `POST ${at}/open`, {});
  assert.equal(shown, app.store.get(chat).folder);
  app.api.show = async () => { throw new Error("no desktop"); };
  assert.equal((await browser.send(server, `POST ${at}/open`, {})).json.code, "folder_closed");
});

test("neither a helper's folder nor another one in the place of the chat's own is opened", { skip: process.platform === "win32" }, async (t) => {
  const { server, app } = await computer(t);
  const browser = await (await Browser.make()).approved(app);
  const chat = await newChat(server);
  await server.ask("POST", "/agent", question(chat, `delegate ${JSON.stringify([{ title: "Part", task: "hi" }])}`));
  const shown = [];
  app.api.show = async (place) => { shown.push(place); };
  const [child] = app.store.children(chat);
  assert.deepEqual((await server.ask("GET", `/agent/chats/${child.id}/folder`)).json, { here: false, branch: "" });
  assert.notEqual((await browser.send(server, `POST /agent/chats/${child.id}/folder/open`, {})).status, 200);
  const { folder } = app.store.get(chat);
  fs.renameSync(folder, `${folder}-moved`);
  fs.symlinkSync(tempDir(t), folder);
  assert.equal((await server.ask("GET", `/agent/chats/${chat}/folder`)).json.here, false);
  assert.notEqual((await browser.send(server, `POST /agent/chats/${chat}/folder/open`, {})).status, 200);
  assert.deepEqual(shown, []);
});

test("the folder is only ever an argument of the system's own program", async () => {
  const calls = [];
  const run = (program, args) => { calls.push([program, args.at(-1)]); const on = { once: (name, done) => { if (name === "exit") setImmediate(done, 0); }, unref() {} }; return on; };
  await showFolder("/x/-rf & open", run);
  assert.equal(calls[0][1], "/x/-rf & open");
  await assert.rejects(showFolder("/x", () => ({ once: (name, done) => { if (name === "error") setImmediate(done, new Error("none")); } })));
  // Without a desktop the program starts, and ends at once with a complaint.
  const closed = showFolder("/x", () => ({ once: (name, done) => { if (name === "exit") setImmediate(done, 3); }, unref() {} }));
  if (process.platform === "win32") await closed;
  else await assert.rejects(closed);
});
