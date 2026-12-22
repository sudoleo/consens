/**
 * Replaces the program by a newer one, on two conditions: the manifest carries
 * the operator's signature, and the version goes up. Whoever controls the
 * server alone can therefore neither slip in a program nor bring back an old one.
 *
 *   app/consens-connect.mjs        what the service starts: it only keeps a version running
 *   app/versions/<version>.mjs     the versions
 *   app/current.json               {version, previous, trial, refused, refused_at}
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, createPublicKey, verify } from "node:crypto";

import { privateDir, readJson, writeJson, writePrivate } from "./paths.mjs";
import { RELEASE_KEY } from "./release-key.mjs";
import { VERSION } from "./version.mjs";

const MAX_BUNDLE = 10 * 1024 * 1024;
const VERSION_FORM = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
/** A failed trial may only mean that the network was gone, so the same version gets another one later. */
const REFUSED_FOR = 24 * 60 * 60_000;
/** The child's exit code for "start the version named in current.json". */
export const RESTART = 75;

export function newer(version, than) {
  const [a, b] = [version, than].map((value) => (VERSION_FORM.test(value || "") ? value.split(".").map(Number) : null));
  if (!a || !b) return false;
  const at = a.findIndex((part, index) => part !== b[index]);
  return at >= 0 && a[at] > b[at];
}

/** What the signature covers. The file name is left out: it follows from the version. */
export const signedText = ({ version, sha256, size }) => Buffer.from(`consens-connect\n${version}\n${sha256}\n${size}\n`);

const PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function trusted(manifest, key = RELEASE_KEY) {
  const raw = Buffer.from(key || "", "base64");
  if (raw.length !== 32 || !VERSION_FORM.test(manifest?.version || "") || !/^[0-9a-f]{64}$/.test(manifest.sha256 || "") || !Number.isInteger(manifest.size)) return false;
  try {
    return verify(null, signedText(manifest), createPublicKey({ key: Buffer.concat([PREFIX, raw]), format: "der", type: "spki" }), Buffer.from(manifest.signature || "", "base64"));
  } catch {
    return false;
  }
}

export const bundleName = (version) => `consens-connect-${version}.mjs`;

export class Updater {
  constructor({ paths, base, key = RELEASE_KEY, version = VERSION, request = globalThis.fetch, log = () => {} }) {
    Object.assign(this, { base, key, version, request, log });
    this.dir = paths.app;
    this.stateFile = path.join(this.dir, "current.json");
  }

  file(version) {
    return path.join(this.dir, "versions", `${version}.mjs`);
  }

  get state() {
    return readJson(this.stateFile, {}, { damaged: {} }) || {};
  }

  async get(address, limit) {
    const response = await this.request(`${this.base}/static/connect/${address}`, { redirect: "error", signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > limit) throw new Error("size");
    return bytes;
  }

  /** Resolves to true when a newer version is ready and this process should make room for it. */
  async fetch() {
    try {
      const manifest = JSON.parse(await this.get("manifest.json", 100_000));
      if (!trusted(manifest, this.key)) {
        this.log("update_unsigned", {});
        return false;
      }
      const { version, sha256, size } = manifest;
      const { refused, refused_at: refusedAt } = this.state;
      if (!newer(version, this.version) || (refused === version && Date.now() - refusedAt < REFUSED_FOR)) return false;
      const bytes = await this.get(bundleName(version), MAX_BUNDLE);
      if (bytes.length !== size || createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error("checksum");
      privateDir(path.dirname(this.file(version)));
      writePrivate(this.file(version), bytes);
      writeJson(this.stateFile, { version, previous: this.version, trial: true });
      this.log("update_ready", { version });
      return true;
    } catch (error) {
      this.log("update_failed", { error: error.message });
      return false;
    }
  }

  /** The new version has reached consens, so it stays, also as what the service starts. */
  settle() {
    const { state } = this;
    if (!state.trial || state.version !== this.version) return;
    writeJson(this.stateFile, { version: state.version, previous: state.previous });
    writePrivate(path.join(this.dir, "consens-connect.mjs"), fs.readFileSync(this.file(state.version)));
    for (const name of fs.readdirSync(path.join(this.dir, "versions"))) {
      if (![state.version, state.previous].includes(name.replace(/\.mjs$/, ""))) fs.rmSync(path.join(this.dir, "versions", name), { force: true });
    }
  }

  back() {
    const { state } = this;
    if (!state.trial) return false;
    writeJson(this.stateFile, { version: state.previous, refused: state.version, refused_at: Date.now() });
    this.log("update_undone", { version: state.version });
    return true;
  }
}

/**
 * Keeps one version running. `start(version)` runs it and resolves to its exit
 * code; a version on trial that ends, or does not settle in time, gives way to
 * the one before.
 */
export async function supervise({ updater, start, trialTime = 3 * 60_000 }) {
  for (;;) {
    const { version, trial } = updater.state;
    const own = version && fs.existsSync(updater.file(version)) ? version : null;
    const child = start(own);
    let timer;
    const late = trial && own ? new Promise((resolve) => { timer = setTimeout(() => resolve("late"), trialTime); }) : null;
    let code = await (late ? Promise.race([child.ended, late]) : child.ended);
    clearTimeout(timer);
    if (code === "late") {
      if (updater.state.trial) {
        updater.back();
        child.stop();
        await child.ended;
        continue;
      }
      code = await child.ended;
    }
    if (code === RESTART) continue;
    // Somebody ended it on purpose. That says nothing about the version, which goes on proving itself next time.
    if (code === 0) return code;
    if (updater.state.trial && updater.state.version === own) {
      updater.back();
      continue;
    }
    return code;
  }
}
