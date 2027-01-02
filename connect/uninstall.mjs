/** Takes everything away that this program brought, and nothing that belongs to the user. */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

import { houses, hollow } from "./backups.mjs";
import { tell } from "./control.mjs";
import { merges } from "./merge_files.mjs";
import { POWERSHELL } from "./process.mjs";
import { leaving, readDevice, release } from "./pair.mjs";
import { dropTmp, ownNames, readJson, sweep } from "./paths.mjs";
import { askedAt, sessionsOf } from "./store.mjs";
import { say } from "./text.mjs";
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

/** The backups of an account, for nobody but the person deletes those: `{stay, places}`, what stays in its folder and where they lie. */
function backups(account) {
  const recovery = path.join(account, "recovery"), guides = ["de", "en"].map((lang) => say("backups.guide", lang));
  try {
    if (!fs.existsSync(recovery)) return { stay: [], places: [] };
    for (const name of folders(recovery)) hollow(path.join(recovery, name));
    const here = fs.readdirSync(recovery).some((name) => !guides.includes(name) && name !== ".DS_Store");
    // A disk that is not there right now can hold some.
    const away = houses(recovery).map(({ dir }) => dir).filter((dir) => !fs.existsSync(path.dirname(dir)) || folders(dir).length), halted = merges(recovery).map(({ record }) => record.folder);
    // Installed again, consens finds those elsewhere by what it wrote down of them.
    return { stay: [...(here ? ["recovery"] : []), ...(away.length + halted.length ? ["backups"] : [])], places: [...(here ? [recovery] : []), ...away, ...halted] };
  } catch {
    return { stay: ["recovery", "backups"], places: [recovery] };
  }
}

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
  const left = [], kept = [];
  const runtime = path.join(paths.home, "node");
  const remove = (file) => {
    try {
      fs.rmSync(file, { recursive: true, force: true });
    } catch (error) {
      // Windows can still hold node.exe after the last service connection closed.
      // Our own executable must wait for this process to exit.
      if (platform === "win32" && file === runtime && !process.execPath.toLowerCase().startsWith(file.toLowerCase() + path.sep)
          && ["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(error.code)) {
        sweep(file);
        if (!fs.existsSync(file)) return;
      }
      left.push(file);
    }
  };
  for (const name of fs.existsSync(paths.home) ? ownNames(paths) : []) if (name !== path.basename(paths.accounts)) remove(path.join(paths.home, name));
  for (const name of folders(paths.accounts)) {
    const dir = path.join(paths.accounts, name), { stay, places } = backups(dir);
    kept.push(...places);
    if (chats && places.length) for (const one of fs.readdirSync(dir)) if (!stay.includes(one)) remove(path.join(dir, one));
    if (chats && !places.length) remove(dir);
  }
  if (chats && !kept.length) remove(paths.accounts);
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
  return { signedIn, revoked, listed, kept };
}
