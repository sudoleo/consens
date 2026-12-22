/** Takes everything away that this program brought, and nothing that belongs to the user. */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

import { tell } from "./control.mjs";
import { POWERSHELL } from "./process.mjs";
import { dropTmp, readJson } from "./paths.mjs";
import { removeEmptyWorkspace } from "./workspace.mjs";

/** Claude Code's own records of our chats lie outside our folder and have to be forgotten one by one. */
function forgetChats(paths, claude) {
  for (const account of folders(paths.accounts)) {
    for (const chat of folders(path.join(paths.accounts, account, "chats"))) {
      const folder = readJson(path.join(paths.accounts, account, "chats", chat, "chat.json"))?.folder;
      if (!folder) continue;
      claude.forget(folder);
      removeEmptyWorkspace(folder);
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

export async function uninstall({ paths, service, account, claude, chats, platform = process.platform, start = spawn }) {
  await service.remove();
  await tell(paths, "stop", { timeout: 5000 });
  for (let i = 0; i < 50 && await tell(paths, "status", { timeout: 1000 }); i += 1) await new Promise((resolve) => { setTimeout(resolve, 100); });
  const signedIn = Boolean(account.record()?.refresh_token);
  const revoked = signedIn ? await account.signOut().catch(() => false) : true;
  if (chats) forgetChats(paths, claude);
  dropTmp(paths);
  const left = [];
  for (const name of fs.existsSync(paths.home) ? fs.readdirSync(paths.home) : []) {
    if (!chats && name === path.basename(paths.accounts)) continue;
    try {
      fs.rmSync(path.join(paths.home, name), { recursive: true, force: true });
    } catch {
      left.push(path.join(paths.home, name));
    }
  }
  if (!left.length && chats) fs.rmSync(paths.home, { recursive: true, force: true });
  if (left.length && platform === "win32") {
    // Windows does not delete a program that is running, and the one running is ours.
    const list = left.concat(chats ? [paths.home] : []).map((dir) => `'${dir.replaceAll("'", "''")}'`).join(",");
    start(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", `Start-Sleep 3; Remove-Item -Recurse -Force -LiteralPath ${list}`], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  }
  return { signedIn, revoked };
}
