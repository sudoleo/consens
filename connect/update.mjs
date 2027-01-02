/**
 * Replaces the program by a newer one, on two conditions: the manifest carries
 * the operator's signature, and the version goes up. Whoever controls the
 * server alone can therefore neither slip in a program nor bring back an old one.
 *
 *   app/consens-connect.mjs        what the service starts: it only keeps a version running
 *   app/versions/<version>.mjs     the versions
 *   app/current.json               version and digest, trial until installed, pending after welcome
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, createPublicKey, verify } from "node:crypto";

import { updateFailure } from "./log.mjs";
import { locked, readJson, writeJson, writePrivate } from "./paths.mjs";
import { RELEASE_KEY } from "./release-key.mjs";
import { VERSION } from "./version.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function contents(file) {
  try {
    return fs.readFileSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function complete(file, sha256) {
  try {
    if (!sha256) return fs.statSync(file, { throwIfNoEntry: false })?.size > 0;
    const bytes = contents(file);
    return bytes?.length && digest(bytes) === sha256;
  } catch {
    // A virus scanner may hold the file. It is not safe to start until verified.
    return false;
  }
}

const MAX_BUNDLE = 10 * 1024 * 1024;
const VERSION_FORM = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
/** A failed trial may only mean that the network was gone, so the same version gets another one later. */
const REFUSED_FOR = 24 * 60 * 60_000;
export const postponed = (state, version) => state.refused === version && Date.now() - state.refused_at < REFUSED_FOR;
/** The child's exit code for "start the version named in current.json". */
export const RESTART = 75;
export const ALREADY = 3;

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
    this.launcher = path.join(this.dir, "consens-connect.mjs");
    this.check = { result: "unknown", attemptedAt: null, confirmedAt: null, version: null };
    this.stateFile = path.join(this.dir, "current.json");
    const state = this.state;
    // Only the worker gets a base URL. A supervisor can itself be the previous
    // version while starting a perfectly healthy trial.
    if (base && (state.trial || state.pending) && state.previous === version && newer(state.version, version)) {
      this.undoPending = state.version;
      const now = Date.now();
      this.check = { ...this.check, result: "rolled_back", attemptedAt: now, rolledBackAt: now, rolledBackFrom: state.version };
    } else if (state.version === version && newer(state.refused, version) && Date.now() - state.refused_at < REFUSED_FOR) {
      this.check = { ...this.check, result: "rolled_back", attemptedAt: state.refused_at, rolledBackAt: state.refused_at, rolledBackFrom: state.refused };
    }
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
    if (this.undoPending && !this.settle()) return false;
    this.check = { ...this.check, result: "checking", attemptedAt: Date.now() };
    const confirmed = (result, version) => {
      this.check = { ...this.check, result, confirmedAt: Date.now(), version };
      return result === "ready";
    };
    try {
      const manifest = JSON.parse(await this.get("manifest.json", 100_000));
      if (!trusted(manifest, this.key)) {
        this.check.result = "failed";
        this.log("update_unsigned", {});
        return false;
      }
      const { version, sha256, size } = manifest;
      const state = this.state;
      const { sha256: saved } = state;
      if (!newer(version, this.version)) return confirmed(version === this.version ? "current" : "older", version);
      if (postponed(state, version)) return confirmed("rolled_back", version);
      const bytes = await this.get(bundleName(version), MAX_BUNDLE);
      if (!bytes.length || bytes.length !== size || digest(bytes) !== sha256) throw new Error("checksum");
      const previous = !saved && contents(this.launcher);
      const previousSha256 = saved || (previous ? digest(previous) : undefined);
      writePrivate(this.file(version), bytes);
      // An enforced upgrade can arrive before the first welcome finishes a pending install.
      const previousPending = state.version === this.version && state.pending
        ? { previous: state.previous, previousSha256: state.previousSha256 } : undefined;
      writeJson(this.stateFile, { version, sha256, previous: this.version, previousSha256, previousPending, trial: true });
      this.log("update_ready", { version });
      return confirmed("ready", version);
    } catch (error) {
      this.check.result = "failed";
      this.log("update_failed", { error: updateFailure(error) });
      return false;
    }
  }

  /** The supervisor hears about the welcome separately, even if this write fails. */
  settle() {
    try {
      if (this.undoPending) {
        this.back({ version: this.undoPending, incomplete: true });
        this.undoPending = null;
      }
      const { state } = this;
      const legacy = state.previous && !state.sha256;
      if (state.version !== this.version || !(state.trial || state.pending || legacy)) return true;
      return locked(this.stateFile, (held) => {
        const { version, previous, sha256, trial, pending, previousSha256, previousPending, refused, refused_at } = this.state;
        if (version !== this.version) return true;
        const launcher = contents(this.launcher);
        let bytes = contents(this.file(version));
        // A crash between the two renames may leave only the launcher intact.
        if (!bytes?.length || (sha256 && digest(bytes) !== sha256)) {
          if (!launcher?.length || !sha256 || digest(launcher) !== sha256) throw new Error("checksum");
          writePrivate(this.file(version), launcher, held);
          bytes = launcher;
        }
        // Installations from an older supervisor have no saved digest.
        const installed = { version, previous, sha256: sha256 || digest(bytes), refused, refused_at };
        if (!launcher?.equals(bytes)) {
          // On the first update the launcher may be the only copy of the previous release.
          if (VERSION_FORM.test(previous) && previousSha256 && launcher && digest(launcher) === previousSha256
            && !complete(this.file(previous), previousSha256)) writePrivate(this.file(previous), launcher, held);
          // A supervisor from 1.17.13 through 1.17.17 hears welcome over IPC, but only rolls a crash back while trial is set.
          if (!pending || !trial) writeJson(this.stateFile, { ...installed, previousSha256, previousPending, trial: true, pending: true }, held);
          writePrivate(this.launcher, bytes, held);
        }
        writeJson(this.stateFile, installed, held);
        try {
          const dir = path.join(this.dir, "versions");
          for (const name of fs.readdirSync(dir)) {
            if (![version, previous].includes(name.replace(/\.mjs$/, ""))) fs.rmSync(path.join(dir, name), { force: true });
          }
        } catch (error) {
          this.log("update_cleanup_failed", { error: updateFailure(error) });
        }
        return true;
      });
    } catch (error) {
      this.log("update_pending", { error: updateFailure(error) });
      return false;
    }
  }

  back({ version, incomplete = false } = {}) {
    return locked(this.stateFile, (held) => {
      const { state } = this;
      if (version && version !== state.version) return false;
      if (state.pending ? !incomplete : !state.trial) return false;
      if (state.pending && VERSION_FORM.test(state.previous) && state.previousSha256 && !complete(this.launcher, state.previousSha256)) {
        const previous = contents(this.file(state.previous));
        if (previous && digest(previous) === state.previousSha256) writePrivate(this.launcher, previous, held);
      }
      const pending = state.previousPending;
      writeJson(this.stateFile, {
        version: state.previous, sha256: state.previousSha256, refused: state.version, refused_at: Date.now(),
        ...(pending && { pending: true, previous: pending.previous, previousSha256: pending.previousSha256 }),
      }, held);
      this.log("update_undone", { version: state.version });
      return true;
    });
  }
}

/**
 * A trial that stays silent gives way to the previous version. The worker
 * can acknowledge its connection over IPC before it has room to save it.
 */
export async function supervise({ updater, start, trialTime = 3 * 60_000 }) {
  let fallback;
  // Even a disk that refuses the rollback record must not prevent a
  // verified previous copy from starting.
  const undo = (version, { silent = false } = {}) => {
    try {
      return updater.back({ version, incomplete: !silent });
    } catch (error) {
      updater.log("update_rollback_pending", { error: updateFailure(error) });
      const state = updater.state;
      if (state.version !== version || (state.pending ? silent : !state.trial)) return false;
      if (!VERSION_FORM.test(state.previous) || !state.previousSha256) return false;
      if (silent && !complete(updater.file(state.previous), state.previousSha256) && !complete(updater.launcher, state.previousSha256)) return false;
      fallback = { version: state.previous, sha256: state.previousSha256 };
      return true;
    }
  };
  for (;;) {
    const { version, trial, pending, sha256 } = fallback || updater.state;
    fallback = undefined;
    const own = VERSION_FORM.test(version || "") && complete(updater.file(version), sha256) ? version : null;
    if (!own && (!sha256 || !complete(updater.launcher, sha256))) {
      if (trial || pending) {
        if (!undo(version)) return 1;
        continue;
      }
      if (sha256) {
        updater.log("update_incomplete", { version });
        return 1;
      }
    }
    let timer;
    let connected = false;
    let reverted = false;
    let child;
    try {
      child = start(own, () => {
        connected = true;
        clearTimeout(timer);
      });
    } catch (error) {
      if ((trial || pending) && undo(version)) continue;
      throw error;
    }
    let retrying = false;
    const check = () => {
      if (connected) return;
      try {
        const state = updater.state;
        if (!state.trial || state.pending || state.version !== version) return;
        reverted = retrying ? undo(version, { silent: true }) : updater.back({ version });
      } catch (error) {
        // Give an in-flight welcome a chance before stopping a silent worker.
        updater.log("update_rollback_pending", { error: updateFailure(error) });
        retrying = true;
      }
      if (reverted) child.stop();
      else if (retrying) timer = setTimeout(check, trialTime);
    };
    if (trial && !pending && own && !connected) timer = setTimeout(check, trialTime);
    const code = await child.ended;
    clearTimeout(timer);
    if (code === ALREADY) return code;
    const state = updater.state;
    const unconfirmed = (trial || pending) && state.version === version && (state.trial || state.pending);
    if (reverted || (code === RESTART && !unconfirmed)) continue;
    // Somebody ended it on purpose. That says nothing about the version, which goes on proving itself next time.
    if (code === 0) return code;
    // A welcome protects a living worker from the deadline. Only settle confirms it across a crash.
    if (unconfirmed && undo(version)) continue;
    return code;
  }
}
