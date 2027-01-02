/** Native installers with a test release and a private home, without registering a service. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";

import { listen } from "../../connect/control.mjs";
import { locate, readJson, writeJson } from "../../connect/paths.mjs";
import { RELEASE_KEY } from "../../connect/release-key.mjs";
import { Updater, supervise } from "../../connect/update.mjs";
import { describe } from "../../scripts/build_connect.mjs";
import { FakeServer, tempDir } from "../../tests/connect/helpers.mjs";

const exec = promisify(execFile);
const windows = process.platform === "win32";
const states = ["present", "missing", "damaged"];

for (const shell of windows ? ["powershell.exe", "pwsh.exe"] : ["/bin/sh", "pwsh"]) {
  const ps = shell !== "/bin/sh";
  test(shell + ": a verified launch survives all combinations of state, version and launcher", { timeout: 240_000 }, async t => {
    if (ps && !windows && !await exec(shell, ["-Version"]).catch(() => null)) return t.skip("no PowerShell");
    // PowerShell expands short names in the Windows temp directory before the worker starts.
    const dir = fs.realpathSync.native(tempDir()), root = path.join(dir, "Profile with space", ".consens");
    const paths = locate({ CONSENS_HOME: root });
    const app = new Updater({ paths });
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const key = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
    const pem = path.join(dir, "test.pem");
    fs.writeFileSync(pem, privateKey.export({ format: "pem", type: "pkcs8" }));
    const bytes = Buffer.from(`
      if (process.argv[2] === "--version") console.log("2.0.0");
      else if (process.argv[2] === "repair") process.exit(2);
      else if (["pair", "status"].includes(process.argv[2])) console.log("verified " + process.argv[2]);
      else process.exit(97);
    `);
    const manifest = describe(bytes, "2.0.0", pem);
    const previous = Buffer.from("previous verified program");
    const saved = describe(previous, "1.0.0");
    const server = await FakeServer.open(t, { pages: { "/static/connect/manifest.json": manifest, ["/static/connect/" + manifest.file]: bytes } });
    const name = ps ? "install.ps1" : "install.sh";
    const file = path.join(dir, name);
    let source = fs.readFileSync("connect/" + name, "utf8").replace(RELEASE_KEY, key).replace("26.15.1", process.versions.node);
    if (ps && !windows) {
      // Only OS detection and Windows ACLs are unavailable in PowerShell on a Mac.
      source = source.replace(/if \(\[Environment\]::OSVersion[\s\S]*?\$root = \[IO.Path\]/, "$processor = '" + process.arch + "'\n    $root = [IO.Path]")
        .replace(/    & "\$env:SystemRoot[^\n]+\n    if \(\$LASTEXITCODE\)[^\n]+/, "");
    }
    fs.writeFileSync(file, source);
    const runtime = path.join(root, "node", ps ? "node.exe" : "bin/node");
    fs.mkdirSync(path.dirname(runtime), { recursive: true });
    fs.copyFileSync(process.execPath, runtime);
    const env = { ...process.env, CONSENS_HOME: root, CONSENS_BASE: server.base, HOME: dir, IN_SCRIPT: file, LANG: "en_US.UTF-8" };
    const args = ps ? ["-NoProfile", "-NonInteractive", "-Command",
      "$PSNativeCommandUseErrorActionPreference = $true; & ([scriptblock]::Create([IO.File]::ReadAllText($env:IN_SCRIPT))) K7QXM-3PRTA; exit $LASTEXITCODE"] : [file, "K7QXM-3PRTA"];
    const chat = path.join(paths.accounts, "one/chats/test/chat.json");
    writeJson(chat, { title: "Kept" });
    writeJson(paths.settings, { kept: true });
    const seed = (file, state, data) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (state === "missing") fs.rmSync(file, { force: true });
      else fs.writeFileSync(file, state === "damaged" ? "incomplete" : data);
    };
    const stable = { version: saved.version, sha256: saved.sha256 };
    writeJson(paths.device, { account: "test@example.com", token: "old", key: "ab".repeat(12) });
    writeJson(app.stateFile, stable);
    seed(app.launcher, "present", previous);
    const worker = await listen(paths, {});
    try {
      await exec(shell, args, { env, timeout: 30_000 });
      assert.deepEqual(app.state, stable, "a running worker chooses the update itself");
    } finally { worker.close(); }
    const refused = { ...stable, refused: manifest.version, refused_at: Date.now() };
    writeJson(app.stateFile, refused);
    await exec(shell, args, { env, timeout: 30_000 });
    assert.deepEqual(app.state, refused, "a restart keeps the 24-hour pause");
    writeJson(app.stateFile, { ...refused, refused_at: refused.refused_at - 24 * 60 * 60_000 });
    await exec(shell, args, { env, timeout: 30_000 });
    assert.equal(app.state.version, manifest.version, "after the pause the next line can prepare the verified update");
    assert.ok(app.state.trial);
    assert.deepEqual(fs.readFileSync(app.launcher), previous);
    for (const paired of [false, true]) {
      const device = paired ? { account: "test@example.com", token: "old", key: "ab".repeat(12) } : { revoked: true };
      writeJson(paths.device, device);
      for (const state of states) for (const version of states) for (const launcher of states) {
        const what = JSON.stringify({ paired, state, version, launcher });
        seed(app.stateFile, state, JSON.stringify({ version: saved.version, sha256: saved.sha256 }));
        seed(app.file(saved.version), version, previous);
        seed(app.launcher, launcher, previous);
        const { stdout } = await exec(shell, args, { env, timeout: 30_000 }).catch(async error => {
          const version = ps && await exec(shell, ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"]).catch(() => null);
          const reason = [shell, version?.stdout?.trim(), process.arch, what, error.code, error.stderr].filter(Boolean).join(" ");
          if (process.env.GITHUB_ACTIONS) console.error("::error::" + reason.replace(/[\r\n]+/g, " "));
          throw new Error(reason, { cause: error });
        });
        assert.ok(stdout.includes("verified " + (paired ? "status" : "pair")), what + stdout);
        const recoverable = paired && state === "present" && (version === "present" || launcher === "present");
        assert.deepEqual(fs.readFileSync(app.launcher), recoverable ? previous : bytes, what);
        assert.equal(await supervise({ updater: app, start(selected) {
          assert.deepEqual(fs.readFileSync(selected ? app.file(selected) : app.launcher), bytes, what);
          return { ended: Promise.resolve(0) };
        } }), 0, what);
        assert.deepEqual(readJson(paths.device), device);
        assert.deepEqual(readJson(paths.settings), { kept: true });
        assert.deepEqual(readJson(chat), { title: "Kept" });
      }
    }
  });
}
