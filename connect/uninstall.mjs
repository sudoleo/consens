/** Takes everything away that this program brought, and nothing that belongs to the user. */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

import { tell } from "./control.mjs";
import { POWERSHELL } from "./process.mjs";
import { leaving, readDevice, release } from "./pair.mjs";
import { dropTmp, ownNames, readJson, sweep } from "./paths.mjs";
import { askedAt, sessionsOf } from "./store.mjs";
import { provenWorkspace, removeEmptyWorkspace } from "./workspace.mjs";

/** Claude Code's own records of our chats lie outside our folder and have to be forgotten one by one. */
function forgetChats(paths, claude) {
  for (const account of folders(paths.accounts)) {
    for (const chat of folders(path.join(paths.accounts, account, "chats"))) {
      const dir = path.join(paths.accounts, account, "chats", chat);
      let folder = "";
      let at = "";
      let sessions = [];
      try {
        const kept = readJson(path.join(dir, "chat.json")) || {};
        ({ folder = "", folder_at: at = "" } = kept);
        sessions = sessionsOf(kept);
        if (folder) at ||= provenWorkspace(paths.files, folder, askedAt(dir, kept.proves));
      } catch { /* one that cannot be read must not keep the others */ }
      claude.forget(folder, sessions);
      removeEmptyWorkspace(paths.files, folder, at);
    }
  }
}

const folders = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
};

export const countChats = (paths) => folders(paths.accounts).reduce((sum, account) => sum + folders(path.join(paths.accounts, account, "chats")).length, 0);

export async function uninstall({ paths, service, account, claude, chats, platform = process.platform, start = spawn, request }) {
  try {
    if (service.ours()) await service.remove();
  } catch {
    // Keep the command, registration and credentials together for another attempt.
    return { serviceFailed: true };
  }
  await tell(paths, "stop", { timeout: 5000 });
  for (let i = 0; i < 50 && await tell(paths, "status", { timeout: 1000 }); i += 1) await new Promise((resolve) => { setTimeout(resolve, 100); });
  const signedIn = Boolean(account.record()?.refresh_token);
  const revoked = signedIn ? await account.signOut().catch(() => false) : true;
  let listed = true;
  try {
    const device = readDevice(paths) || leaving(paths);
    listed = Boolean(device) && !await release(device, request);
  } catch { /* unreadable: consens may still know this computer */ }
  if (chats) forgetChats(paths, claude);
  dropTmp(paths);
  const left = [];
  for (const name of fs.existsSync(paths.home) ? ownNames(paths) : []) {
    if (!chats && name === path.basename(paths.accounts)) continue;
    const target = path.join(paths.home, name);
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch (error) {
      // Windows can still hold node.exe after the last service connection closed.
      // Our own executable must wait for this process to exit.
      if (platform === "win32" && name === "node" && !process.execPath.toLowerCase().startsWith(target.toLowerCase() + path.sep)
          && ["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(error.code)) {
        sweep(target);
        if (!fs.existsSync(target)) continue;
      }
      left.push(target);
    }
  }
  const bin = path.join(paths.home, "bin");
  for (const name of ["consens-connect", "consens-connect.cmd"]) sweep(path.join(bin, name));
  try {
    fs.rmdirSync(bin);
  } catch { /* not there, or somebody else's program is in it */ }
  if (!left.length && chats) {
    try {
      fs.rmdirSync(paths.home);
    } catch { /* gone, or somebody else keeps something there */ }
  }
  if (left.length && platform === "win32") {
    // Windows does not delete a program that is running, and the one running is ours.
    const list = left.map((dir) => `'${dir.replaceAll("'", "''")}'`).join(",");
    const home = chats ? `; if (-not (Get-ChildItem -Force -LiteralPath '${paths.home.replaceAll("'", "''")}')) { Remove-Item -LiteralPath '${paths.home.replaceAll("'", "''")}' }` : "";
    start(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", `Start-Sleep 3; Remove-Item -Recurse -Force -LiteralPath ${list}${home}`], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  }
  return { signedIn, revoked, listed };
}
