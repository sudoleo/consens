import assert from "node:assert/strict";
import { test } from "node:test";

import { largest, readTop, table, visited, weighed } from "../../connect/load.mjs";

const said = (stdout, code = 0, stderr = "") => async () => ({ code, stdout, stderr });
const MB = 1024;

test("the list of processes keeps names with spaces, and ages in days", async () => {
  const rows = await table({ platform: "darwin", named: true, execute: said("  88454 88446 88446 780944 03-05:54:40 /Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code\n 12 1 12 40 00:07 node\nnonsense\n") });
  assert.deepEqual(rows, [
    { pid: 88454, parent: 88446, group: 88446, kb: 780944, age: 3 * 86400 + 5 * 3600 + 54 * 60 + 40, file: "/Applications/T3 Code (Beta).app/Contents/MacOS/T3 Code" },
    { pid: 12, parent: 1, group: 12, kb: 40, age: 7, file: "node" },
  ]);
  const windows = await table({ platform: "win32", named: true, execute: said("4 0 0 140 90000 System\r\n77 4 0 2048 12 Google Chrome.exe\r\n") });
  assert.deepEqual(windows[1], { pid: 77, parent: 4, group: 0, kb: 2048, age: 12, file: "Google Chrome.exe" });
});

test("on a Mac the sizes are those with what is packed and swapped out; without them `ps` has to do", async () => {
  assert.deepEqual([...readTop("PID    MEM\n99656  87M  \n99033  5536K+\n7* 1.5G-\nProcesses: 1422 total\n")], [[99656, 87 * MB], [99033, 5536], [7, 1.5 * MB * MB]]);
  const rows = [{ pid: 1, kb: 5 }, { pid: 2, kb: 6 }];
  assert.deepEqual(await weighed(rows, { platform: "darwin", execute: said("1 2M\n") }), [{ pid: 1, kb: 2048 }, { pid: 2, kb: 6 }]);
  assert.deepEqual(await weighed(rows, { platform: "darwin", execute: async () => { throw new Error("top"); } }), rows);
});

test("the largest other programs go by their app, with everything that belongs to it, and nothing of the system or of ours", () => {
  const row = (pid, parent, mb, file) => ({ pid, parent, group: pid, kb: mb * MB, age: 1, file });
  const rows = [
    row(1, 0, 900, "/sbin/launchd"), row(2, 1, 5000, "/System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer"),
    row(10, 1, 300, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"), row(11, 10, 2000, "/Applications/Google Chrome.app/Contents/Frameworks/X.framework/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper"),
    row(20, 1, 100, "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal"), row(21, 20, 5, "/bin/zsh"), row(22, 21, 4000, "node"),
    row(30, 1, 1500, "/System/Volumes/Preboot/Cryptexes/OS/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.WebContent.xpc/Contents/MacOS/com.apple.WebKit.WebContent"),
    row(40, 1, 800, "/opt/homebrew/bin/postgres"), row(50, 1, 3000, "/Applications/consens.app/Contents/MacOS/consens"), row(60, 50, 9000, "/usr/local/bin/claude"),
  ];
  assert.deepEqual(largest(rows, new Set([60]), { platform: "darwin" }), [{ name: "Terminal", kb: 4105 * MB }, { name: "Google Chrome", kb: 2300 * MB }, { name: "Safari", kb: 1500 * MB }]);
  const linux = [row(1, 0, 10, "systemd"), row(5, 1, 400, "gnome-shell"), row(6, 5, 900, "firefox"), row(7, 6, 1200, "Isolated Web Co"), row(2, 0, 0, "kthreadd"), row(9, 2, 800, "kworker/1:0")];
  assert.deepEqual(largest(linux, new Set(), { platform: "linux" }), [{ name: "firefox", kb: 2100 * MB }]);
  const windows = [row(4, 0, 900, "System"), row(8, 4, 100, "explorer.exe"), row(9, 8, 300, "chrome.exe"), row(10, 9, 700, "chrome.exe"), row(11, 1, 600, "MsMpEng.exe")];
  assert.deepEqual(largest(windows, new Set(), { platform: "win32" }), [{ name: "chrome", kb: 1000 * MB }]);
  assert.deepEqual(largest([row(5, 5, 900, "/opt/loop")], new Set(), { platform: "darwin" }), [{ name: "loop", kb: 900 * MB }]);
});

test("whether somebody is connected to a port; what cannot be told counts as yes", async () => {
  assert.equal(await visited(0), false);
  assert.equal(await visited(5173, { platform: "darwin", execute: said("p12\n") }), true);
  assert.equal(await visited(5173, { platform: "darwin", execute: said("", 1) }), false);
  assert.equal(await visited(5173, { platform: "darwin", execute: said("", -1) }), true);
  const proc = "  sl  local_address rem_address   st\n   0: 0100007F:1435 0100007F:D2F0 01 0\n";
  assert.equal(await visited(5173, { platform: "linux", read: () => proc }), true);
  assert.equal(await visited(5174, { platform: "linux", read: () => proc }), false);
  assert.equal(await visited(5173, { platform: "linux", read: () => { throw new Error("no file"); } }), true);
  const netstat = "  TCP    127.0.0.1:5173   0.0.0.0:0          ABHÖREN       12\r\n  TCP    127.0.0.1:5174   127.0.0.1:50001    HERGESTELLT   12\r\n  TCP    127.0.0.1:5175   127.0.0.1:50002    WARTEND       0\r\n";
  assert.deepEqual(await Promise.all([5173, 5174, 5175].map((port) => visited(port, { platform: "win32", execute: said(netstat) }))), [false, true, false]);
});
