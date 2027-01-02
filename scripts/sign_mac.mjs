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
    (Number(match[2]) === 17 && Number(match[3]) > 20)))), "Zuerst eine neuere Connect-Fassung freigeben.");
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
    for (const required of [step, "Recover in Applications after hard interruptions", "Adopt the terminal service in personal Applications"])
      assert(job.steps.some(s => s.name === required && s.conclusion === "success"));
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

function save(file, value) {
  const tmp = file + ".new";
  fs.writeFileSync(tmp, JSON.stringify(value), { flush: true, mode: 0o600 });
  fs.renameSync(tmp, file);
  const fd = fs.openSync(path.dirname(file), "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

const read = file => JSON.parse(fs.readFileSync(file, "utf8"));

// shlock publishes the PID atomically and reclaims it if the owner died.
export function exclusive(folder) {
  const file = path.join(folder, "signing.lock");
  const lock = spawnSync("/usr/bin/shlock", ["-p", String(process.pid), "-f", file], { encoding: "utf8" });
  if (lock.error) throw lock.error;
  if (lock.status !== 0) throw new Error("Die Signierung läuft bereits oder der Arbeitsordner ist gesperrt. " + (lock.stderr?.trim() || ""));
  return () => {
    if (fs.existsSync(file) && Number(fs.readFileSync(file, "utf8")) === process.pid) fs.unlinkSync(file);
  };
}

// A new release always starts at the tip. Only a pinned, already signed
// job may finish after a fast-forward, with the original build evidence.
export function checkHead(commit, continuing, get = api) {
  const head = get("git/ref/heads/main").object.sha;
  if (head === commit) return;
  assert(continuing, "Für eine neue Signierung muss dieser Stand die Spitze von main sein.");
  const comparison = get("compare/" + commit + "..." + head + "?per_page=1");
  assert(comparison.status === "ahead" && comparison.merge_base_commit?.sha === commit, "Der geprüfte Stand ist nicht mehr in main. Freigabe angehalten.");
  console.log("main ist inzwischen weiter. Fortgesetzt wird nur die geprüfte Fassung " + commit + ".");
}

function obtain(folder, commit, version) {
  const ticket = path.join(folder, "run.json");
  const state = path.join(folder, "signed.json");
  const continuing = fs.existsSync(ticket) && fs.existsSync(state);
  checkHead(commit, continuing);
  const inputs = { mac_packages: true, mac: "macos-15", mac_source: commit };
  const id = fs.existsSync(ticket) ? read(ticket).id :
    api("actions/workflows/desktop.yml/dispatches", { input: JSON.stringify({ ref: "main", inputs }) }).workflow_run_id;
  assert(Number.isSafeInteger(id));
  save(ticket, { id });
  console.log("GitHub prüft beide Mac-Typen. https://github.com/" + repo + "/actions/runs/" + id);
  const route = "actions/runs/" + id;
  if (api(route).status !== "completed") {
    const watch = spawnSync("gh", ["run", "watch", String(id), "--repo", repo, "--interval", "20"], { stdio: "inherit" });
    if (watch.signal) throw new Error("Abgebrochen. " + watch.signal);
    if (watch.error) throw watch.error;
    if (watch.status !== 0) throw new Error("GitHub-Lauf " + id + " konnte nicht verfolgt werden (" + watch.status + ").");
  }
  const result = api(route);
  if (result.status === "completed" && result.conclusion !== "success") {
    if (!fs.existsSync(path.join(folder, "signed.json"))) fs.unlinkSync(ticket);
    throw new Error("GitHub-Lauf " + id + " endete mit " + result.conclusion + ".");
  }
  const artifact = evidence(commit, id, result, api(route + "/jobs?per_page=100").jobs, api(route + "/artifacts").artifacts);
  const archive = path.join(folder, "build.zip");
  const bytes = fs.existsSync(archive) && "sha256:" + digest(archive) === artifact.digest
    ? fs.readFileSync(archive) : api("actions/artifacts/" + artifact.id + "/zip", { binary: true });
  for (const name of ["build.zip", "consens-" + version + "-mac-universal.dmg"]) fs.rmSync(path.join(folder, name), { force: true });
  const { dmg, record } = unpack(folder, bytes, artifact.digest, version);
  verify(dmg, record, version, source(commit, String(id), "1", "refs/heads/main", commit), folder);
  if (continuing) assert.equal(read(state).source, record.image, "Die begonnene Freigabe gehört zu einem anderen Paket.");
  checkHead(commit, continuing);
  return { dmg, record, continuing };
}

export function verify(dmg, record, version, origin, folder) {
  assert.equal(digest(dmg), record.image);
  assert.deepEqual(manifest(dmg, version, origin, folder), record);
}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function apple(call, command, argument, remember) {
  const args = ["notarytool", command, ...(argument ? [argument] : []), "--keychain-profile", "consens-mac", "--output-format", "json"];
  const result = call("/usr/bin/xcrun", args, { encoding: "utf8" });
  let reply;
  try { reply = JSON.parse(result.stdout); } catch { /* diagnostic below */ }
  if (remember && uuid.test(reply?.id)) remember(reply.id);
  if (result.error) throw result.error;
  if (result.signal) throw new Error("Abgebrochen. " + result.signal);
  if (result.status !== 0 || !reply) {
    const cause = result.stderr?.trim() || reply?.message || result.stdout?.trim() || "Keine lesbare Antwort von Apple.";
    throw new Error("notarytool " + command + " (" + result.status + ") " + cause);
  }
  return reply;
}

// A submission can outlive the terminal. Save its ID before waiting and never
// attach it to different bytes. A lost submit response needs reconciliation.
export function notarize(file, call = spawnSync, folder, retry) {
  const name = path.basename(file);
  const ticket = folder && path.join(folder, name + ".json");
  const sum = folder && digest(file);
  let receipt;
  if (ticket && fs.existsSync(ticket)) {
    receipt = read(ticket);
    assert.equal(receipt.sum, sum, "Die Datei passt nicht mehr zur Apple-Einreichung.");
    if (!receipt.id) {
      const lookup = () => {
        const answer = apple(call, "history");
        assert(Array.isArray(answer.history) && !answer.truncated && answer.history.every(item => typeof item?.name === "string"), "Apple-Verlauf unklar. Keine erneute Übermittlung.");
        const found = answer.history.filter(item => item.name === name);
        assert(found.length <= 1, "Einreichung unklar. Bei Apple gibt es mehrere Einträge für " + name + ".");
        return found[0];
      };
      let match = lookup();
      if (!match) {
        assert(retry, "Einreichung unklar. Die Übermittlung wurde nicht wiederholt.");
        const message = "Apple zeigt keinen Eintrag für " + name + ". Die Datei ist seit der Prüfung unverändert. Nur wenn Apple sie nicht erhalten hat, tippe ERNEUT und drücke die Eingabetaste. ";
        if (retry(message) !== true) throw new Error("Abgebrochen. Keine erneute Übermittlung.");
        assert.equal(digest(file), sum, "Die geprüfte Datei wurde verändert.");
        match = lookup();
      }
      if (match) {
        assert.match(match.id, uuid, "Apple-Verlauf unklar.");
        receipt.id = match.id;
      }
    }
  }
  if (!receipt?.id) {
    if (folder) assert.equal(digest(file), sum, "Die geprüfte Datei wurde verändert.");
    if (ticket) save(ticket, { sum });
    const submitted = apple(call, "submit", file, id => {
      if (ticket) save(ticket, { sum, id });
    });
    receipt = { sum, id: submitted.id };
  }
  assert.match(receipt.id, uuid, "Apple hat keine gültige Einreichungskennung geliefert.");
  if (ticket) save(ticket, receipt);
  console.log("Apple prüft " + name + " · " + receipt.id);
  const waited = apple(call, "wait", receipt.id);
  if (waited.status !== "Accepted") throw new Error("Apple · " + receipt.id + " · " + waited.status + " · " + (waited.message || "Einreichung nicht angenommen."));
  const answer = waited.id === undefined ? apple(call, "info", receipt.id) : waited;
  assert.equal(answer.id, receipt.id, "Die Einreichungskennung der Antwort stimmt nicht überein.");
  if (answer.status !== "Accepted") throw new Error("Apple · " + receipt.id + " · " + answer.status + " · " + (answer.message || "Einreichung nicht angenommen."));
  console.log("Apple hat " + name + " angenommen. " + receipt.id);
}

export function trusted(file, ...args) {
  const result = spawnSync("/usr/sbin/spctl", ["--assess", "-vv", ...args, file], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr + result.stdout, /source=Notarized Developer ID/);
  run("xcrun", ["stapler", "validate", file]);
}

export function identity() {
  const list = run("security", ["find-identity", "-v", "-p", "codesigning"]);
  const matches = list.split("\n").filter(line => line.includes('"Developer ID Application: ') && line.endsWith("(" + team() + ')"'));
  assert.equal(matches.length, 1, "Genau ein gültiges Zertifikat „Developer ID Application“ für das Team von consens wählen.");
  return /\b[\da-f]{40}\b/i.exec(matches[0])[0];
}

// Only detach a volume belonging to a known image at our private mount point.
export function recoverVolume(folder, files) {
  const volume = path.join(folder, "volume");
  if (!fs.existsSync(volume)) return;
  const plist = image(["info", "-plist"]);
  const owners = [];
  // hdiutil also reports dates and binary data that cannot be represented as JSON.
  const extract = key => run("plutil", ["-extract", key, "raw", "-o", "-", "-"], { input: plist });
  const count = key => {
    const size = Number(extract(key));
    assert(Number.isSafeInteger(size) && size >= 0);
    return size;
  };
  const total = count("images");
  for (let i = 0; i < total; i++) {
    const key = "images." + i;
    const entries = key + ".system-entities";
    const devices = count(entries);
    for (let j = 0; j < devices; j++) {
      const device = entries + "." + j;
      if (!extract(device).split("\n").includes("mount-point")) continue;
      if (extract(device + ".mount-point") === volume) owners.push(extract(key + ".image-path"));
    }
  }
  if (owners.length) {
    assert(owners.length === 1 && files.includes(owners[0]), "Unbekanntes Volume. Bitte im Finder prüfen.");
    image(["detach", "-quiet", volume]);
  }
  if (fs.existsSync(volume)) fs.rmdirSync(volume);
}

function checkApp(volume, record, key, stapled = false) {
  const app = path.join(volume, "consens.app");
  unchanged(contents(volume, record.version, stapled), record.files);
  signed(app, "universal", key);
  return app;
}

// All mounts close before the network wait. Preserve each signed input byte for byte.
export function finish(folder, dmg, record, key = "-", retry) {
  const draft = path.join(folder, "copy.dmg");
  const signedState = path.join(folder, "signed.json");
  const finalState = path.join(folder, "final.json");
  const stem = "consens-" + record.image;
  const zip = path.join(folder, stem + ".zip");
  const final = path.join(folder, stem + ".dmg");
  const real = key !== "-";
  if (!fs.existsSync(signedState)) {
    assert(!fs.existsSync(zip + ".json") && !fs.existsSync(finalState));
    image(["convert", "-ov", dmg, "-format", "UDRW", "-o", draft]);
    mounted(draft, false, volume => {
      assert.deepEqual(contents(volume, record.version), record.files);
      const app = path.join(volume, "consens.app");
      signed(app, "universal");
      sign(app, "universal", folder, key);
      unchanged(contents(volume, record.version), record.files);
      if (real) {
        fs.rmSync(zip, { force: true });
        run("ditto", ["-c", "-k", "--keepParent", app, zip]);
      }
    }, folder);
    save(signedState, { key, source: record.image, draft: digest(draft), zip: real ? digest(zip) : null });
  }
  assert.deepEqual(read(signedState), { key, source: record.image, draft: digest(draft), zip: real ? digest(zip) : null });
  if (!fs.existsSync(finalState)) {
    assert(!fs.existsSync(final + ".json"));
    let input = draft;
    if (real) {
      mounted(draft, true, volume => checkApp(volume, record, key), folder);
      notarize(zip, spawnSync, folder, retry);
      input = path.join(folder, "stapled.dmg");
      fs.copyFileSync(draft, input);
      mounted(input, false, volume => {
        const app = checkApp(volume, record, key);
        run("xcrun", ["stapler", "staple", app]);
        run("xcrun", ["stapler", "validate", app]);
      }, folder);
    }
    image(["convert", "-ov", input, "-format", "ULMO", "-o", final]);
    if (real) run("codesign", ["--sign", key, "--timestamp", final]);
    save(finalState, { key, source: record.image, image: digest(final) });
  }
  assert.deepEqual(read(finalState), { key, source: record.image, image: digest(final) });
  let output = final;
  if (real) {
    run("codesign", ["--verify", "--strict", final]);
    describe(final, [], key);
    mounted(final, true, volume => checkApp(volume, record, key, true), folder);
    notarize(final, spawnSync, folder, retry);
    output = path.join(folder, "consens.dmg");
    fs.copyFileSync(final, output);
    run("xcrun", ["stapler", "staple", output]);
    run("codesign", ["--verify", "--strict", output]);
    describe(output, [], key);
    trusted(output, "-t", "open", "--context", "context:primary-signature");
  }
  assert(fs.statSync(output).size <= limit);
  mounted(output, true, volume => {
    const app = checkApp(volume, record, key, real);
    if (real) {
      trusted(app, "-t", "execute");
      run("syspolicy_check", ["distribution", app]);
    }
  }, folder);
  return output;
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

export function confirm(message, input = process.stdin, output = process.stdout) {
  return new Promise((resolve, reject) => {
    const terminal = createInterface({ input, output });
    const cancel = () => reject(new Error("Abgebrochen. Keine Freigabe erteilt."));
    terminal.once("close", cancel);
    terminal.once("SIGINT", () => terminal.close());
    terminal.once("line", answer => {
      if (answer === "SIGNIEREN") resolve();
      else cancel();
      terminal.close();
    });
    output.write(message);
  });
}

function privateDirectory(dir) {
  fs.mkdirSync(dir, { mode: 0o700, recursive: true });
  const info = fs.lstatSync(dir);
  assert(info.isDirectory() && info.uid === process.getuid() && !(info.mode & 0o077), "Privaten Arbeitsordner prüfen. " + dir);
}

export function deliver(final, output) {
  const temp = fs.mkdtempSync(path.join(path.dirname(output), ".signing-"));
  const staged = path.join(temp, "verified.dmg");
  try {
    fs.copyFileSync(final, staged, fs.constants.COPYFILE_EXCL);
    assert.equal(digest(staged), digest(final));
    fs.linkSync(staged, output);
  } finally {
    fs.rmSync(staged, { force: true });
    fs.rmdirSync(temp);
  }
}

function confirmRetry(message) {
  // Read only a fresh typed line from the controlling terminal.
  const terminal = fs.openSync("/dev/tty", "r+");
  try {
    fs.writeSync(terminal, message);
    const line = Buffer.alloc(80);
    const n = fs.readSync(terminal, line);
    return line.toString("utf8", 0, n) === "ERNEUT\n";
  } finally {
    fs.closeSync(terminal);
  }
}

export function redeliver(folder, output, done, verify = file => trusted(file, "-t", "open", "--context", "context:primary-signature")) {
  const saved = path.join(folder, "consens.dmg");
  assert(fs.existsSync(saved), "Die lokale Sicherung fehlt. Stelle das fertige Paket aus deinem Backup wieder her. Ursprünglicher Ort: " + done.output);
  assert.equal(digest(saved), done.sum, "Die Sicherung stimmt nicht mit dem fertigen Paket überein.");
  verify(saved);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  deliver(saved, output);
  console.log("Geprüftes Paket wiederhergestellt. " + output + "\nSHA-256 " + done.sum);
}

async function main(commit) {
  assert(process.platform === "darwin" && !process.env.CI && process.stdin.isTTY && process.stdout.isTTY, "Nur persönlich in Terminal auf dem Mac starten.");
  process.chdir(root);
  process.umask(0o077);
  const version = checkout(commit);
  const output = path.join(root, "desktop/target/pack", "consens-" + version + "-" + commit + ".dmg");
  const base = path.join(os.homedir(), "Library/Application Support/consens/MacSigning");
  privateDirectory(base);
  const unlock = exclusive(base);
  process.once("exit", unlock);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => {
    console.error("Abgebrochen. " + signal);
    process.exit(1);
  });
  const folder = path.join(base, commit);
  assert(!fs.existsSync(output), "Das Paket existiert bereits. " + output);
  privateDirectory(folder);
  const done = path.join(folder, "done.json");
  if (fs.existsSync(done)) return redeliver(folder, output, read(done));
  const input = "consens-" + version + "-mac-universal.dmg";
  const names = [input, "copy.dmg", "stapled.dmg", "consens.dmg"];
  const state = path.join(folder, "signed.json");
  if (fs.existsSync(state)) names.push("consens-" + read(state).source + ".dmg");
  recoverVolume(folder, names.map(name => path.join(folder, name)));
  const { dmg, record, continuing } = obtain(folder, commit, version);
  assert.equal(checkout(commit), version);
  await confirm("consens " + version + " (" + commit + ") lokal signieren und zur Prüfung an Apple senden? Tippe SIGNIEREN zum Fortfahren. ");
  assert.equal(checkout(commit), version);
  checkHead(commit, continuing);
  const final = finish(folder, dmg, record, identity(), confirmRetry);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  deliver(final, output);
  console.log("Geprüft und lokal gespeichert. " + output + "\nSHA-256 " + digest(output));
  save(path.join(folder, "done.json"), { output, sum: digest(output) });
  const stem = "consens-" + record.image;
  for (const file of [...names, "build.zip", stem + ".dmg", stem + ".zip"]) {
    if (path.join(folder, file) !== final) fs.rmSync(path.join(folder, file), { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv[2]).catch(error => {
    console.error(error.signal ? "Abgebrochen. " + error.signal : error.message);
    process.exitCode = 1;
  });
}
