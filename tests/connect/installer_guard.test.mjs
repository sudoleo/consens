import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { RELEASE_KEY } from "../../connect/release-key.mjs";
import { tempDir } from "./helpers.mjs";

const unix = fs.readFileSync("static/connect/install.sh", "utf8");
const windows = fs.readFileSync("static/connect/install.ps1", "utf8");
const posix = { skip: process.platform === "win32" };

function attempt({ system = "Darwin", machine = "x86_64", chip = 0, release = "13.5", space = 600000, language = "en", unwritable = false, fail = false } = {}) {
  const HOME = tempDir(), root = path.join(HOME, ".consens");
  const bin = path.join(HOME, "bin");
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(root, "node", "bin"), { recursive: true });
  const put = (file, body) => fs.writeFileSync(file, "#!/bin/sh\n" + body + "\n", { mode: 0o700 });
  const stub = (name, body) => put(path.join(bin, name), body);
  const old = path.join(root, "node", "bin", "node");
  put(old, "echo v20.0.0");
  if (unwritable) fs.writeFileSync(path.join(root, "app"), "file");
  stub("id", "echo 501");
  stub("uname", '[ "$1" = -s ] && echo ' + system + " || echo " + machine);
  stub("sysctl", "echo " + chip);
  stub("sw_vers", "echo " + release);
  stub("df", "echo header; echo disk 999999 1 " + space + " 1% /");
  stub("curl", 'echo "$@" >> "$HOME/downloads"; ' + (fail ? "exit 1" : 'while [ "$1" != -o ]; do shift; done; echo archive > "$2"'));
  stub("sha256sum", "echo " + /darwin-x64\) node_sum=(\w+)/.exec(unix)[1]);
  stub("tar", 'mkdir -p "$4/node-v26.15.1-darwin-x64/bin"; printf "#!/bin/sh\\nif [ \\$1 = -p ]; then echo x64; else echo v26.15.1; fi\\n" > "$4/node-v26.15.1-darwin-x64/bin/node"; chmod +x "$4/node-v26.15.1-darwin-x64/bin/node"');
  // A locked destination after the previous runtime would have moved away.
  stub("mv", 'case "$1" in */node-v*) exit 1 ;; esac; exec /bin/mv "$@"');
  const env = { HOME, LANG: language, PATH: bin + ":/usr/bin:/bin:/usr/sbin:/sbin", CONSENS_BASE: "http://127.0.0.1:1" };
  const result = spawnSync("/bin/sh", ["static/connect/install.sh"], { env, encoding: "utf8", timeout: 5000 });
  assert.ifError(result.error);
  const requests = path.join(HOME, "downloads");
  return { text: result.stderr + result.stdout, downloads: fs.existsSync(requests) ? fs.readFileSync(requests, "utf8") : "", old };
}

test("a failed switch never moves the last Node into the cleanup directory", posix, () => {
  const { old } = attempt();
  assert.ok(fs.existsSync(old));
  assert.match(fs.readFileSync(old, "utf8"), /v20\.0\.0/);
});

test("old macOS, 32-bit, no space and an unwritable destination stop before any payload", posix, () => {
  for (const [options, why] of [[{ release: "13.4.1" }, /13\.5/], [{ machine: "i386" }, /64/], [{ space: 123 }, /512/], [{ unwritable: true }, /writ|permission/i]]) {
    const { downloads, text } = attempt(options);
    assert.deepEqual(downloads, "", text);
    assert.match(text, why);
  }
});

test("a blocked download names the correct architecture and address in both languages, including Rosetta", posix, () => {
  for (const chip of [0, 1]) {
    const { text } = attempt({ chip, language: chip ? "de" : "en", fail: true });
    assert.match(text, chip ? /nodejs.org.*darwin-arm64/ : /nodejs.org.*darwin-x64/);
    assert.match(text, /VPN.*Proxy/i);
    assert.match(text, chip ? /Netz/ : /network/);
  }
});

test("both installers pin the release key and verify the same manifest before starting the program", () => {
  const guard = source => source.match(/\/\/ BEGIN signature[\s\S]+?\/\/ END signature/)?.[0].replaceAll("\r", "");
  assert.ok(guard(unix)?.includes(RELEASE_KEY));
  assert.equal(guard(windows), guard(unix));
  assert.doesNotMatch(windows, /[^\x00-\x7F]|Stop-Process|schtasks \/End|ExecutionPolicy Bypass/);
  assert.match(windows, /PowerShell.*cmd/i);
  assert.match(windows, /Microsoft Store/);
});

function powershell(t, exercise) {
  const pwsh = process.platform === "win32" ? "powershell.exe" : "pwsh";
  const folder = tempDir();
  const result = spawnSync(pwsh, ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference = 'Stop'\n" + exercise], { cwd: folder, encoding: "utf8", timeout: 20000 });
  if (result.error?.code === "ENOENT" && process.platform !== "win32") return t.skip("PowerShell is not installed");
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test("PowerShell verifies the pinned SHA256 even without the optional Get-FileHash command", t => {
  const part = windows.slice(windows.indexOf("    function Test-File"), windows.indexOf("    function Test-Node"));
  const output = powershell(t, `
    function Get-FileHash { throw 'unavailable' }
    function Stop-Damaged { throw 'wrong checksum' }
    ${part}
    $target = Join-Path $PWD 'node archive.zip'
    $sum = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    [IO.File]::WriteAllText($target, 'abc')
    Test-File $target $sum
    [IO.File]::WriteAllText($target, 'ab')
    try { Test-File $target $sum } catch { Write-Output $_.Exception.Message }
    [IO.File]::Delete($target)
  `);
  if (output !== undefined) assert.equal(output.trim(), "wrong checksum");
});

test("PowerShell replaces an existing launcher atomically and a failed replacement leaves it intact", t => {
  const part = windows.slice(windows.indexOf("    function Set-InstalledFile"), windows.indexOf("    if ([Environment]::OSVersion"));
  const output = powershell(t, `
    ${part}
    [IO.File]::WriteAllText("$PWD/staged","new")
    [IO.File]::WriteAllText("$PWD/launcher","old")
    Set-InstalledFile "$PWD/staged" "$PWD/launcher"
    try { Set-InstalledFile "$PWD/missing" "$PWD/launcher" } catch { Write-Output 'interrupted' }
    [IO.File]::ReadAllText("$PWD/launcher")
  `);
  if (output !== undefined) assert.match(output, /interrupted\s+new/);
});
