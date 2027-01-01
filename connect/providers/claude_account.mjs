/**
 * Who is signed in to Claude Code, told right before every question. `claude
 * auth status` asks nobody else: it answers from a few places on this computer,
 * and starting it takes longer than everything else on a question's way through
 * this program. So its answer holds for as long as all of these places hold
 * what they held around it. If anything differs, or cannot be read, it is asked.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { run } from "../process.mjs";
import { claudeStatus } from "./claude.mjs";

/** In ms. Reading what is on this computer takes a few, so whatever takes longer waits for something. */
const LONGEST = 1000;
const MANAGED = {
  darwin: "/Library/Application Support/ClaudeCode/managed-settings.json",
  win32: "C:\\Program Files\\ClaudeCode\\managed-settings.json",
}[process.platform] || "/etc/claude-code/managed-settings.json";

function read(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

/**
 * The entry of Claude Code in the Mac's keychain: when it was made and last
 * written, never the key in it. Every sign-in writes it, as does a renewed key.
 */
async function keychainEntry() {
  const { code, stdout } = await run("/usr/bin/security", ["find-generic-password", "-a", os.userInfo().username, "-s", "Claude Code-credentials"], { timeout: LONGEST });
  return code === 0 && stdout.includes('"mdat"') ? stdout : "";
}

/** All that `claude auth status` answers from, as one hash that stays in memory, or "" when it does not show who is signed in. */
export async function signInSeal(command, { home = os.homedir(), entry = process.platform === "darwin" ? keychainEntry : async () => "" } = {}) {
  try {
    const key = await entry();
    const file = read(path.join(home, ".claude", ".credentials.json"));
    const { oauthAccount: account, primaryApiKey } = JSON.parse(read(path.join(home, ".claude.json")));
    if (!account?.emailAddress || !(key || file)) return "";
    const { mtimeMs, size } = fs.statSync(command);
    const settings = [path.join(home, ".claude", "settings.json"), path.join(home, ".claude", "remote-settings.json"), MANAGED].map(read);
    return createHash("sha256").update(JSON.stringify([
      command, mtimeMs, size, account.emailAddress, account.accountUuid, account.organizationUuid, primaryApiKey, key, file, settings,
    ])).digest("hex");
  } catch {
    return "";
  }
}

export class ClaudeAccount {
  constructor({ seal = signInSeal, ask = claudeStatus } = {}) {
    Object.assign(this, { seal, ask, held: null });
  }

  /** As `claudeStatus`. `anew`: Claude Code itself is asked in any case. */
  async status(command, { anew = false, snapshot } = {}) {
    const seal = await this.seal(command);
    if (!anew && seal && seal === this.held?.seal) return { ...this.held.status };
    const status = await this.ask(command);
    // Somebody can sign in while it answers. Then the answer counts once, and never for what is there now.
    this.held = status.state === "ready" && seal && seal === await this.seal(command) ? { seal, status } : null;
    if (snapshot) Object.assign(snapshot, { seal, changed: Boolean(seal && !this.held) });
    return status;
  }

  /** A lookup may overlap a sign-in or another lookup. Only compare with this lookup's own starting point. */
  async confirms(command, { seal, changed }, status) {
    if (changed) return false;
    if (seal) return seal === await this.seal(command);
    // Without a local seal, ask for the account again, including when initialize omitted its email.
    const after = await this.ask(command);
    return Boolean(status.owner && after.state === "ready" && after.owner === status.owner && after.plan === status.plan);
  }
}
