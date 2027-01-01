// Run from a reviewed, clean checkout. Only Apple's tools use the local signing key.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { contents, describe, digest, hash, image, manifest, mounted, root, run, sign, signed, source, team, unchanged } from "../desktop/mac/package.mjs";

const repo = "sudoleo/consens";
const project = 934855738;
const workflow = ".github/workflows/desktop.yml";
const limit = 68 * 1024 * 1024;

export function versionForRelease(record) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(record.version);
  assert(match && (Number(match[1]) > 1 || (Number(match[1]) === 1 && (Number(match[2]) > 17 ||
    (Number(match[2]) === 17 && Number(match[3]) > 19)))), "Zuerst eine neuere Connect-Fassung freigeben.");
  assert.equal(record.file, "consens-connect-" + record.version + ".mjs");
  return record.version;
}

export function evidence(commit, id, result, jobs, artifacts) {
  assert(result.repository.id === project && result.head_repository.id === project && result.id === id);
  assert(result.event === "workflow_dispatch" && result.path === workflow && result.run_attempt === 1);
  assert(result.head_branch === "main" && result.head_sha === commit && result.conclusion === "success");
  for (const [name, runner, step] of [
    ["mac", "macos-15", "Check approved Connect"],
    ["mac-other", "macos-15-intel", "Check the same package and Connect bundle"],
  ]) {
    const matches = jobs.filter(j => j.name === name);
    assert.equal(matches.length, 1);
    const [job] = matches;
    assert(job.run_id === id && job.head_sha === commit && job.conclusion === "success" && job.labels.includes(runner));
    assert(job.steps.some(s => s.name === step && s.conclusion === "success"));
    assert(job.steps.some(s => s.name.includes("update") && s.conclusion === "success"));
  }
  const found = artifacts.filter(a => a.name === "mac-test-only");
  assert.equal(found.length, 1);
  const [artifact] = found;
  const from = artifact.workflow_run;
  assert(!artifact.expired && from.id === id && from.repository_id === project && from.head_repository_id === project);
  assert(from.head_branch === "main" && from.head_sha === commit && Number.isSafeInteger(artifact.id));
  assert.match(artifact.digest, /^sha256:[a-f0-9]{64}$/);
  return artifact;
}

const api = (resource, options = {}) => {
  const args = ["api", "--hostname", "github.com", "-H", "X-GitHub-Api-Version: 2026-03-10", "repos/" + repo + "/" + resource];
  if (options.input) args.push("--method", "POST", "--input", "-");
  const bytes = execFileSync("gh", args, { maxBuffer: limit + 1024 * 1024, ...options });
  return options.binary ? bytes : JSON.parse(bytes);
};

// Only extract two known, bounded, regular files. Never apply paths or file modes from the archive.
export function unpack(folder, bytes, expected, version) {
  assert.equal("sha256:" + hash(bytes), expected);
  const archive = path.join(folder, "build.zip");
  fs.writeFileSync(archive, bytes, { flag: "wx" });
  const name = "consens-" + version + "-mac-universal.dmg";
  assert.deepEqual(run("unzip", ["-Z1", archive]).split("\n").sort(), ["build.json", name]);
  const read = (file, maxBuffer) => execFileSync("/usr/bin/unzip", ["-p", archive, file], { maxBuffer });
  const dmg = path.join(folder, name);
  fs.writeFileSync(dmg, read(name, limit), { flag: "wx" });
  return { dmg, record: JSON.parse(read("build.json", 65536)) };
}

async function obtain(folder, commit, version) {
  const checkHead = () => assert.equal(api("git/ref/heads/main").object.sha, commit, "Der gewählte Stand muss die Spitze von main sein.");
  checkHead();
  const inputs = { mac_packages: true, mac: "macos-15", mac_source: commit };
  const id = api("actions/workflows/desktop.yml/dispatches", { input: JSON.stringify({ ref: "main", inputs }) }).workflow_run_id;
  assert(Number.isSafeInteger(id));
  console.log("GitHub prüft beide Mac-Typen. https://github.com/" + repo + "/actions/runs/" + id);
  execFileSync("gh", ["run", "watch", String(id), "--repo", repo, "--interval", "20", "--exit-status"], { stdio: "inherit" });
  const route = "actions/runs/" + id;
  const artifact = evidence(commit, id, api(route), api(route + "/jobs?per_page=100").jobs, api(route + "/artifacts").artifacts);
  const bytes = api("actions/artifacts/" + artifact.id + "/zip", { binary: true });
  const { dmg, record } = unpack(folder, bytes, artifact.digest, version);
  verify(dmg, record, version, source(commit, String(id), "1", "refs/heads/main", commit));
  checkHead();
  return { dmg, record };
}

export function verify(dmg, record, version, origin) {
  assert.equal(digest(dmg), record.image);
  assert.deepEqual(manifest(dmg, version, origin), record);
}

export function notarize(file, call = spawnSync) {
  const result = call("/usr/bin/xcrun", ["notarytool", "submit", file, "--keychain-profile", "consens-mac", "--wait", "--output-format", "json"], { encoding: "utf8" });
  assert.equal(result.status, 0, "Apple-Prüfung fehlgeschlagen. Prüfe das Profil consens-mac.");
  const answer = JSON.parse(result.stdout);
  assert.match(answer.id, /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
  assert.equal(answer.status, "Accepted", "Apple hat die Einreichung " + answer.id + " nicht angenommen.");
  console.log("Apple hat " + path.basename(file) + " angenommen. " + answer.id);
}

function trusted(file, ...args) {
  const result = spawnSync("/usr/sbin/spctl", ["--assess", "-vv", ...args, file], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr + result.stdout, /source=Notarized Developer ID/);
  run("xcrun", ["stapler", "validate", file]);
}

function identity() {
  const list = run("security", ["find-identity", "-v", "-p", "codesigning"]);
  const matches = list.split("\n").filter(line => line.includes('"Developer ID Application: ') && line.endsWith("(" + team() + ')"'));
  assert.equal(matches.length, 1, "Genau ein gültiges Zertifikat „Developer ID Application“ für das Team von consens wählen.");
  return /\b[\da-f]{40}\b/i.exec(matches[0])[0];
}

// Reuse the tested Finder volume, including its alias and layout. The rehearsal only uses ad hoc signatures.
export function finish(folder, dmg, record, key = "-") {
  const draft = path.join(folder, "copy.dmg");
  const final = path.join(folder, "consens.dmg");
  image(["convert", dmg, "-format", "UDRW", "-o", draft]);
  mounted(draft, false, volume => {
    assert.deepEqual(contents(volume, record.version), record.files);
    const app = path.join(volume, "consens.app");
    signed(app, "universal");
    sign(app, "universal", folder, key);
    unchanged(contents(volume, record.version), record.files);
    if (key !== "-") {
      const zip = path.join(folder, "consens.zip");
      run("ditto", ["-c", "-k", "--keepParent", app, zip]);
      notarize(zip);
      run("xcrun", ["stapler", "staple", app]);
    }
  });
  image(["convert", draft, "-format", "ULMO", "-o", final]);
  if (key !== "-") {
    run("codesign", ["--sign", key, "--timestamp", final]);
    describe(final, [], key);
    notarize(final);
    run("xcrun", ["stapler", "staple", final]);
    run("codesign", ["--verify", "--strict", final]);
    describe(final, [], key);
    trusted(final, "-t", "open", "--context", "context:primary-signature");
  }
  assert(fs.statSync(final).size <= limit);
  mounted(final, true, volume => {
    unchanged(contents(volume, record.version, key !== "-"), record.files);
    const app = path.join(volume, "consens.app");
    signed(app, "universal", key);
    if (key !== "-") {
      trusted(app, "-t", "execute");
      run("syspolicy_check", ["distribution", app]);
    }
  });
  return final;
}

function checkout(commit) {
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.equal(run("git", ["rev-parse", "HEAD"]), commit);
  assert.equal(run("git", ["status", "--porcelain"]), "", "Verwende einen unveränderten Checkout.");
  const record = JSON.parse(fs.readFileSync("static/connect/manifest.json"));
  const version = versionForRelease(record);
  const approved = JSON.parse(fs.readFileSync("scripts/connect-release.json"));
  assert.deepEqual(approved, { version, sha256: record.sha256 });
  assert.equal(digest(path.join("static/connect", record.file)), record.sha256);
  return version;
}

async function main(commit) {
  assert(process.platform === "darwin" && !process.env.CI && process.stdin.isTTY && process.stdout.isTTY, "Nur persönlich in Terminal auf dem Mac starten.");
  process.chdir(root);
  process.umask(0o077);
  const version = checkout(commit);
  const output = path.join(root, "desktop/target/pack", "consens-" + version + "-" + commit + ".dmg");
  assert(!fs.existsSync(output), output);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "consens-sign-"));
  const cleanup = () => fs.rmSync(folder, { recursive: true, force: true });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => process.exit(1));
  process.once("exit", cleanup);
  const { dmg, record } = await obtain(folder, commit, version);
  assert.equal(checkout(commit), version);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await terminal.question("consens " + version + " (" + commit + ") lokal signieren und zur Prüfung an Apple senden? Tippe SIGNIEREN zum Fortfahren. ");
  terminal.close();
  assert.equal(answer, "SIGNIEREN", "Abgebrochen.");
  assert.equal(checkout(commit), version);
  assert.equal(api("git/ref/heads/main").object.sha, commit, "main hat sich während der Bestätigung geändert.");
  const key = identity();
  const final = finish(folder, dmg, record, key);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.copyFileSync(final, output, fs.constants.COPYFILE_EXCL);
  assert.equal(digest(output), digest(final));
  console.log("Geprüft und lokal gespeichert. " + output + "\nSHA-256 " + digest(output));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
}
