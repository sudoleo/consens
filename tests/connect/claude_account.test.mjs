/** Who is signed in to Claude Code is told without starting it, but never on the word of an earlier sign-in. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { ClaudeAccount, signInSeal } from "../../connect/providers/claude_account.mjs";
import { tempDir } from "./helpers.mjs";

function computer() {
  const home = tempDir();
  fs.mkdirSync(path.join(home, ".claude"));
  const write = (name, data) => fs.writeFileSync(path.join(home, name), typeof data === "string" ? data : JSON.stringify(data));
  const person = (id, more = {}) => write(".claude.json", { oauthAccount: { emailAddress: `${id}@example.com`, accountUuid: id, organizationUuid: "o" }, ...more });
  const command = path.join(home, "claude");
  const state = { key: "", asked: 0, during: null };
  person("a");
  write(path.join(".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "1" } });
  write("claude", "1");
  const account = new ClaudeAccount({
    seal: (program) => signInSeal(program, { home, entry: async () => state.key }),
    ask: async () => {
      state.asked += 1;
      const { oauthAccount } = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
      state.during?.();
      return oauthAccount ? { state: "ready", owner: oauthAccount.accountUuid } : { state: "signed_out", owner: "" };
    },
  });
  return { home, write, person, command, state, account, owner: async (options) => (await account.status(command, options)).owner };
}

test("Claude Code is asked once, and not again when it only wrote down something else", async () => {
  const { person, state, owner } = computer();
  for (const more of [{}, { numStartups: 7 }, { projects: { "/u/shop": {} } }]) {
    person("a", more);
    assert.equal(await owner(), "a");
  }
  assert.equal(state.asked, 1);
  assert.equal(await owner({ anew: true }), "a");
  assert.equal(state.asked, 2);
});

const changes = {
  "another account": ({ person }) => person("b"),
  "another account at the same moment of the file": ({ home, person }) => {
    const file = path.join(home, ".claude.json"), { atime, mtime } = fs.statSync(file);
    person("b");
    fs.utimesSync(file, atime, mtime);
  },
  "a renewed key in the file": ({ write }) => write(path.join(".claude", ".credentials.json"), { claudeAiOauth: { accessToken: "2" } }),
  "a new entry in the keychain": ({ state }) => { state.key = '"mdat"2'; },
  "a key for the API in the settings": ({ write }) => write(path.join(".claude", "settings.json"), { apiKeyHelper: "echo key" }),
  "a key for the API beside the account": ({ person }) => person("a", { primaryApiKey: "key" }),
  "a new version of the program": ({ write }) => write("claude", "22"),
};
for (const [name, change] of Object.entries(changes)) {
  test(`Claude Code is asked again after ${name}`, async () => {
    const all = computer();
    await all.owner();
    change(all);
    assert.equal(await all.owner(), name.startsWith("another") ? "b" : "a");
    assert.equal(all.state.asked, 2);
    await all.owner();
    assert.equal(all.state.asked, 2);
  });
}

test("whoever signed out is gone at once, and nobody's answer is kept", async () => {
  const { home, write, state, account, command, owner } = computer();
  await owner();
  write(".claude.json", {});
  assert.equal((await account.status(command)).state, "signed_out");
  assert.equal((await account.status(command)).state, "signed_out");
  assert.equal(state.asked, 3);
  fs.rmSync(path.join(home, ".claude", ".credentials.json"));
  await owner();
  assert.equal(state.asked, 4);
});

test("an answer behind which somebody signed in is not kept", async () => {
  const { person, state, owner } = computer();
  state.during = () => person("b");
  assert.equal(await owner(), "a");
  state.during = null;
  assert.equal(await owner(), "b");
  assert.equal(state.asked, 2);
});

test("where the places cannot be read, Claude Code is asked every time", async () => {
  const { home, person, state, account, command } = computer();
  account.ask = async () => { state.asked += 1; return { state: "ready", owner: "a" }; };
  for (const spoil of [
    () => fs.writeFileSync(path.join(home, ".claude.json"), "{"),
    () => fs.rmSync(path.join(home, ".claude.json")),
    () => { person("a"); fs.rmSync(path.join(home, ".claude", ".credentials.json")); },
    () => fs.mkdirSync(path.join(home, ".claude", ".credentials.json")),
  ]) {
    spoil();
    const before = state.asked;
    await account.status(command);
    await account.status(command);
    assert.equal(state.asked, before + 2, String(spoil));
  }
});
