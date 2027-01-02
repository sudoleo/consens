import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { Computer } from "../../connect/computer.mjs";
import { openPairWindow } from "../../connect/pair_window.mjs";
import test from "node:test";

import { accessOf } from "../../connect/app.mjs";
import { listen } from "../../connect/control.mjs";
import { VERSION } from "../../connect/version.mjs";
import { Service } from "../../connect/service.mjs";
import { main } from "../../connect/cli.mjs";
import { readDevice } from "../../connect/pair.mjs";
import { locate, writeJson } from "../../connect/paths.mjs";
import { pairingNumber } from "../../connect/proof.mjs";
import { Browser } from "./browser.mjs";
import { FakeServer, tempDir } from "./helpers.mjs";

const code = "K7QXM-3PRTA";
const account = "alex@example.org";
const device = { device_id: "new", token: "cns_dev_" + "b".repeat(43), account_key: "c0".repeat(12), pending: true };

async function trial(t, answers, { lang = "de", previous, fallback = [], steps = true, seconds = 300, automatic = false, failStep, expires, repairStatus, selection, folders, events = [] } = {}) {
  const paths = locate({ CONSENS_HOME: tempDir(t), CONSENS_FILES: tempDir(t) });
  if (selection) writeJson(path.join(paths.app, "current.json"), selection);
  if (folders) writeJson(path.join(paths.accounts, device.account_key, "access.json"), { folders });
  if (repairStatus) {
    const door = await listen(paths, { status: typeof repairStatus === "function" ? repairStatus : () => repairStatus });
    t.after(() => door.close());
  }
  const key = await Browser.make("Safari\n\u202e$(whoami) & _");
  const reports = [], windows = [], terminal = [], printed = [];
  const server = await FakeServer.open(t, { pages: {
    "/connect/pair/inspect": { account, key, pairing_id: "a".repeat(32), steps, service_steps: true, deferred: true, seconds, account_key: previous === account ? "ab".repeat(12) : device.account_key },
    "/connect/pair/step": body => { reports.push(body.step); return body.step === expires ? [410, { detail: { code: "expired_code" } }] : body.step === failStep ? [503, {}] : [204, ""]; },
    "/connect/pair/decline": body => { events.push(body.reason); return [204, ""]; },
    "/connect/pair": () => [201, device],
    "/connect/device/pairing": () => [204, ""],
    "/connect/device": () => [204, ""],
  } });
  if (previous) writeJson(paths.device, { id: "original", token: "old", key: "ab".repeat(12), base: server.base, account: previous });
  if (automatic) t.mock.method(Service.prototype, "install", async function () {
    const door = await listen(paths, { status: () => ({ device: device.device_id, online: true }) });
    t.after(() => door.close());
    this.wait = async () => {};
    return true;
  });
  const result = await main([previous ? "repair" : "pair", code, "--home", paths.home, "--base", server.base, ...automatic ? [] : ["--no-service"]], {
    env: { LANG: lang, CONSENS_FILES: paths.files },
    openPair: async (question, { ready, signal }) => {
      windows.push(question);
      const answer = answers.shift();
      if (answer === null) return null;
      await ready();
      if (answer === "timeout" && !signal.aborted) await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      return answer;
    },
    print: line => printed.push(line),
    ask: async prompt => { terminal.push(prompt); return fallback.shift() ?? null; },
  });
  return { windows, reports, printed, terminal, result, paths, server, key };
}

for (const lang of ["de", "en"]) {
  test(lang + ": two local decisions, full access takes a third and no prompt can answer them", async t => {
    for (const [level, answers] of [["own", ["connect", "own"]], ["folder", ["connect", "folder"]], ["all", ["connect", "all", "allow"]]]) {
      const { windows, reports, printed, terminal, result, paths, key } = await trial(t, answers, { lang });
      assert.equal(result, 0);
      const saved = readDevice(paths);
      assert.equal(saved.account, account);
      assert.equal(accessOf(paths, saved).most, level);
      assert.equal(accessOf(paths, saved).fullAuto, level === "all");
      assert.equal(accessOf(paths, saved).local().devices[0].id, key.id);
      assert.deepEqual(terminal, []);
      assert.deepEqual(reports, ["window", "access_window", ...(level === "all" ? ["all_window"] : [])]);
      for (const q of windows.slice(1)) assert.equal(q.account, account);
      assert.equal(windows[0].number, pairingNumber(code, key.id));
      assert.ok(JSON.stringify(windows[0]).includes(account));
      assert.ok(!JSON.stringify(windows[0]).includes("\u202e"));
      assert.deepEqual(windows[1].buttons.map(b => b.id), ["own", "folder", "all", "cancel"]);
      assert.ok(windows[1].buttons.slice(0, 3).every(b => b.detail?.length > 15));
      for (const { buttons } of windows) {
        assert.ok(buttons.every(b => b.label && !/^(?:yes|no|ja|nein|ok)$/i.test(b.label) && !b.default));
      }
      assert.equal(printed.length, 1);
      assert.doesNotMatch(printed.join(" "), /access|consens-connect|folder/i);
      if (level === "all") assert.match(windows[2].text, lang === "de" ? /ohne zu fragen/ : /without asking/);
    }
  });
}
for (const choices of [["cancel"], ["mismatch"], ["close"], ["connect", "cancel"], ["connect", "all", "cancel"], ["connect", "all", "all"], ["timeout"]]) {
  test("no exchange or terminal retry after " + choices.join(", "), async t => {
    const { server, terminal, result, paths, printed } = await trial(t, [...choices], { seconds: choices[0] === "timeout" ? 0.1 : 300, previous: "before@example.com" });
    assert.equal(result, 1);
    assert.deepEqual(terminal, []);
    assert.ok(!server.asked.includes("/connect/pair"));
    assert.ok(server.asked.includes("/connect/pair/decline"));
    assert.equal(readDevice(paths).id, "original");
    assert.match(printed.join(" "), /neue Zeile/);
  });
}
for (const steps of [true, false]) test("terminal confirmation reaches the saved grant, steps=" + steps, async t => {
  const { paths, result, terminal } = await trial(t, [null], { steps, fallback: ["j", "j", "1", "j"] });
  assert.equal(result, 0);
  assert.match(terminal.at(-1), /löschen.*Internet/);
  const grant = accessOf(paths, readDevice(paths));
  assert.equal(grant.most, "all");
  assert.equal(grant.fullAuto, true);
});

test("a failed window falls back once, with the number still to compare", async t => {
  const { terminal, result, reports, windows } = await trial(t, [null], { fallback: ["j", "j", "3"] });
  assert.equal(result, 0);
  assert.equal(terminal.length, 3);
  assert.equal(windows.length, 1);
  assert.deepEqual(reports, ["terminal", "number", "access_terminal"]);
  assert.match(terminal[1], /\d{4} \d{4}/);
});
test("a failed access window repeats only that question and still checks full access", async t => {
  const { terminal, result, reports } = await trial(t, ["connect", null], { fallback: ["1", "n"] });
  assert.equal(result, 1);
  assert.equal(terminal.length, 2);
  assert.deepEqual(reports, ["window", "access_terminal", "all_terminal"]);
});
test("the old server needs no extra calls, account changes show both addresses", async t => {
  const { windows, reports, result } = await trial(t, ["connect", "folder"], { steps: false, previous: "before@example.com" });
  assert.equal(result, 0);
  assert.match(JSON.stringify(windows[0]), /before@example.com/);
  assert.match(JSON.stringify(windows[0]), /unterbricht/);
  assert.deepEqual(reports, []);
});

test("SSH, non-interactive sessions and Linux stay in the terminal", async () => {
  const { localScreen } = await import("../../connect/pair_window.mjs");
  for (const platform of ["darwin", "win32", "linux"]) {
    for (const key of ["SSH_TTY", "SSH_CLIENT", "SSH_CONNECTION", "CI"]) assert.equal(localScreen({ [key]: "test" }, platform), false);
  }
  assert.equal(localScreen({ SESSIONNAME: "Services" }, "win32"), false);
  assert.equal(localScreen({ SESSIONNAME: "Console" }, "win32"), true);
  assert.equal(localScreen({ DISPLAY: ":0" }, "linux"), false);
});

for (const platform of ["darwin", "win32"]) {
  test(platform + ": readiness, closure, failure and timeout are exclusive, no data is executable", async () => {
    const { spawn } = await import("node:child_process");
    const { openPairWindow } = await import("../../connect/pair_window.mjs");
    const name = "test$_(&)\n\u202e • ' \" <Markup/>";
    const q = { name, buttons: [{ id: "allow" }] };
    for (const [result, script, startup] of [
      ["cancel", "console.log('cancel')"],
      [null, "process.exit(1)"], [null, "setInterval(()=>{},100)", 100],
      ["cancel", "console.log('ready');process.exitCode=1"], ["cancel", "console.log('ready\\nother')"],
      ["allow", "console.log('ready\\nallow')"],
    ]) {
      let visible = 0;
      const signal = AbortSignal.timeout(6000);
      const answer = await openPairWindow(q, { signal, platform, startup, ready: async () => { visible++; },
        start: (file, args, opts) => {
          assert.ok(!opts.shell);
          if (platform === "win32") assert.ok(file.length + args.join(" ").length < 32000);
          const source = platform === "win32" ? Buffer.from(args.at(-1), "base64").toString("utf16le") : args.at(-1);
          assert.ok(!source.includes(name) && !args.join(" ").includes(name));
          assert.match(source, platform === "win32" ? /HighContrast/ : /NSImageView/);
          assert.match(source, platform === "win32" ? /WTSGetActiveConsoleSessionId/ : /CGSessionCopyCurrentDictionary/);
          assert.match(source, platform === "win32" ? /OpenInputDesktop/ : /CGSSessionScreenIsLocked/);
          assert.match(source, platform === "win32" ? /IsDefault = \$false/ : /keyEquivalent = ""/);
          assert.match(source, platform === "win32" ? /IsEnabled = \$false/ : /enabled = false/);
          return spawn(process.execPath, ["-e", "const q=JSON.parse(require('fs').readFileSync(0,'utf8')); if(q.guard<600||q.name!=="+JSON.stringify(name)+") process.exit(2);"+script], opts);
        } });
      assert.equal(answer, result);
      assert.equal(visible, Number(script.includes("ready")));
    }
  });
}

test("Windows verifies the local foreground before opening the system picker", async () => {
  let script, length;
  const result = await openPairWindow({ folder: { text: "Which folder?", button: "Allow" } }, {
    platform: "win32", signal: AbortSignal.timeout(6000),
    ready() { assert.fail("no local session"); },
    start(file, args, opts) {
      script = Buffer.from(args.at(-1), "base64").toString("utf16le");
      length = file.length + args.join(" ").length;
      return spawn(process.execPath, ["-e", "process.stdin.resume(); console.log('away')"], opts);
    },
  });
  assert.ok(length < 32000);
  assert.match(script, /if .*owner[.]Activate.*[\s\S]*?away[\s\S]*?FolderChoice.*Pick/);
  assert.ok(script.includes("dialog.Show(owner)"));
  assert.match(script, /[$]owner[.]Icon = .*FromBase64String[(][$]q.icon[)]/);
  assert.equal(result, "away");
});

test("repair of the same account retires the line without changing the existing browser or level", async t => {
  const events = [];
  t.mock.method(Service.prototype, "repair", async () => { events.push("repair"); return { ok: true }; });
  const { server, paths, windows, terminal, result } = await trial(t, [], { previous: account, events, repairStatus: { pid: 19, online: true, device: "original" } });
  assert.deepEqual(events, ["repair", "kept"]);
  assert.equal(result, 0);
  assert.deepEqual(windows, []);
  assert.deepEqual(terminal, []);
  assert.equal(readDevice(paths).token, "old");
  assert.deepEqual(server.asked, ["/connect/pair/inspect", "/connect/pair/step", "/connect/pair/decline"]);
});

test("only readiness and verified completion go to the terminal on a normal first connection", async t => {
  const { result, printed, terminal } = await trial(t, ["connect", "folder"], { automatic: true });
  assert.equal(result, 0);
  assert.deepEqual(terminal, []);
  assert.deepEqual(printed, [
    "Weiter geht’s im Fenster „consens“.",
    "Fertig. Du kannst dieses Fenster schließen und im Browser weitermachen.",
  ]);
});

test("a failed progress request closes the attempt, without exchanging the code or changing the old account", async t => {
  const { result, server, terminal, paths } = await trial(t, ["connect", "folder"], { previous: "before@example.com", failStep: "access_window" });
  assert.equal(result, 1);
  assert.deepEqual(terminal, []);
  assert.equal(readDevice(paths).id, "original");
  assert.ok(!server.asked.includes("/connect/pair"));
  assert.equal(server.asked.at(-1), "/connect/pair/decline");
});

for (const lang of ["de", "en"]) {
  test(lang + ": one question, explicit actions and the scope of full access", async () => {
    const { PairQuestions } = await import("../../connect/pair_questions.mjs");
    const q = Object.assign(new PairQuestions({ lang }), { account, name: "Safari" });
    for (const previous of ["", "kim@example.org"]) {
      for (const number of ["", "4186 0927"]) {
        const question = Object.assign(q, { previous, number }).question("");
        assert.match(question.title, /\?$/);
        assert.equal(question.buttons.at(-1).id, "cancel");
        assert.equal(question.buttons.length, 2);
        if (number) assert.match(question.compare, lang === "de" ? /bleibt für den gewählten Zugriff zugelassen/ : /stays approved for the access you choose/);
        if (previous) assert.match(question.account, lang === "de" ? /^Neu/ : /^New/);
        if (number) assert.match(question.buttons[0].label, lang === "de" ? /Zahl stimmt/ : /Numbers match/);
        if (previous) assert.match(question.text, lang === "de" ? /unterbricht/ : /interrupts/);
      }
    }
    const access = q.question("access"), full = q.question("all");
    for (const question of [access, full]) assert.match(question.title, /\?$/);
    const [own, folder, all] = access.buttons;
    assert.match(own.detail, lang === "de" ? /andere Dateien/ : /other files/);
    assert.match(folder.detail, lang === "de" ? /Zustimmung/ : /approval/);
    assert.match(all.detail, lang === "de" ? /Full Auto.*Befehle.*Internetadressen/ : /Full Auto.*commands.*web addresses/);
    assert.match(full.text, lang === "de" ? /Rechten.*Dateien.*löschen.*Befehle.*Schutzregeln/ : /permissions.*files.*delete|delete files.*commands.*safeguards/);
    assert.doesNotMatch(all.detail, /in allen Chats|in all chats/i);
    for (const confirmation of [full, q.question("auto")]) {
      assert.match(confirmation.text, lang === "de" ? /Vorgabe für Chats und geplante Aufgaben auf diesem Computer/ : /default for chats and scheduled tasks on this computer/);
    }
    assert.match(full.hint, lang === "de" ? /Einstellungen → Verbindungen/ : /Settings → Connections/);
    assert.match(full.text, lang === "de" ? /Daten ins Internet senden/ : /send data over the internet/);
    for (const view of [access, full]) assert.match(view.hint, lang === "de" ? /geöffneten Tab/ : /open consens.io tab/);
    assert.equal(full.buttons[0].label, lang === "de" ? "Vollzugriff erlauben" : "Allow full access");
  });
}

test("repair waits for the matching online worker before retiring a line as kept", async t => {
  for (const online of [true, false]) {
    const events = [];
    const task = t.mock.method(Service.prototype, "repair", async () => { events.push("repair"); return { ok: online }; });
    const { result, reports } = await trial(t, [], { previous: account, events, repairStatus: { device: "other", online } });
    assert.equal(result, 1);
    assert.deepEqual(events, ["repair", "repair_failed"]);
    assert.deepEqual(reports, ["checking"]);
    task.mock.restore();
  }
});

test("saved folder grants accompany the choice on reconnection", async t => {
  const name = path.resolve("/Example\n\u202e & (folder)");
  const { windows, result } = await trial(t, ["connect", "all", "allow"], {
    folders: [{ id: "123456789abc", path: name }], previous: "kim@example.org",
  });
  assert.equal(result, 0);
  assert.match(windows[1].folders[0], /Example.*folder/);
  assert.doesNotMatch(windows[1].folders[0], /[\n\u202e]/);
});

test("the newest attempt takes the place of an open question", async t => {
  const paths = locate({ CONSENS_HOME: tempDir(t), CONSENS_FILES: tempDir(t) });
  const server = await FakeServer.open(t, { pages: {
    "/connect/pair/inspect": ({ code: typed }) => [200, { account: typed === code ? account : "kim@example.org",
      order: typed === code ? 1 : 2, seconds: 2, steps: true, pairing_id: (typed === code ? "a" : "b").repeat(32) }],
    "/connect/pair/step": () => [204, ""], "/connect/pair/decline": () => [204, ""],
  } });
  const { promise, resolve } = Promise.withResolvers();
  let active = 0, peak = 0;
  const start = value => main(["pair", value, "--home", paths.home, "--base", server.base, "--no-service"], {
    env: { CONSENS_FILES: paths.files }, ask: () => assert.fail(), print() {},
    openPair: async (q, { signal, ready }) => {
      peak = Math.max(peak, ++active);
      await ready();
      if (q.account === account) {
        resolve();
        await new Promise(done => signal.addEventListener("abort", done, { once: true }));
      }
      active--;
      return "cancel";
    },
  });
  const first = start(code);
  await promise;
  const then = Date.now();
  await Promise.all([first, start("A7QXM-3PRTA")]);
  assert.equal(peak, 1);
  assert.ok(Date.now() - then < 1500);
});

for (const platform of ["darwin", "win32"]) {
  test(platform + ": local confirmation belongs to the interactive user", async t => {
    const dir = tempDir(t);
    const worker = new Computer({ dir, platform });
    const sent = [];
    worker.start = async () => {};
    worker.send = async kind => sent.push(kind);
    const outcome = await openPairWindow({ buttons: [{ id: "cancel" }] }, { dir, platform,
      signal: AbortSignal.timeout(3000),
      start: (_program, _args, opts) => spawn(process.execPath, ["-e", "process.stdin.resume(); console.log('ready'); setTimeout(()=>console.log('cancel'),350)"], opts),
      ready: async () => {
        for (const kind of ["click", "key", "type"]) await assert.rejects(worker.ask(kind, { window: 12 }), { code: "persons" });
      } });
    assert.equal(outcome, "cancel");
    await worker.ask("key");
    assert.deepEqual(sent, ["key"]);
  });
}

test("an older worker can finish its update before an account change", async t => {
  const events = [];
  let reads = 0;
  const repairStatus = () => ++reads <= 2
    ? { pid: 18, version: "1.17.19", online: true, update: { available: "1.18.0", holding: { answers: 1 } } }
    : { pid: 19, localPrompts: true, device: "original", online: true };
  const { windows, reports, paths } = await trial(t, ["cancel"], { previous: "kim@example.org", events, repairStatus });
  assert.deepEqual(reports, ["busy", "updating", "window"]);
  assert.match(windows[0].previous, /kim@example.org/);
  assert.equal(readDevice(paths).id, "original");
});

test("an unavailable upgrade keeps the active account and tells the page", async t => {
  const events = [];
  const { windows, paths } = await trial(t, [], { previous: "kim@example.org", events,
    repairStatus: { pid: 18, online: true, version: "1.17.19", update: { result: "failed" } } });
  assert.deepEqual(events, ["update"]);
  assert.equal(windows.length, 0);
  assert.equal(readDevice(paths).id, "original");
});

test("an occupied computer continues the same check when free", async t => {
  const events = [];
  let busy = true;
  t.mock.method(Service.prototype, "repair", async () => {
    if (!busy) return { ok: true };
    busy = false;
    return { ok: false, reason: "busy" };
  });
  const { result, reports, printed } = await trial(t, [], { previous: account, events, repairStatus: { pid: 19, device: "original", online: true } });
  assert.match(printed.at(-1), /Seite neu/);
  assert.deepEqual(reports, ["checking", "busy", "checking"]);
  assert.deepEqual(events, ["kept"]);
  assert.equal(result, 0);
});

for (const [reason, outcome] of [["not_running", "repair_failed"], ["permission", "repair_failed"]]) {
  test("explains an unsuccessful connection check: " + reason, async t => {
    const events = [];
    t.mock.method(Service.prototype, "repair", async () => ({ ok: false, reason }));
    const { result, printed } = await trial(t, [], { previous: account, events });
    assert.deepEqual(events, [outcome]);
    assert.match(printed.at(-1), /automatisch starten/);
    assert.equal(result, 1);
  });
}

for (const result of ["deferred", "rolled_back"]) {
  test("a postponed update ends this switch immediately: " + result, async t => {
    const events = [];
    const { reports, paths, printed, windows } = await trial(t, [], { previous: "kim@example.org", events, seconds: 2,
      repairStatus: { pid: 18, online: true, version: "1.17.19", update: { available: "1.18.0", result } } });
    assert.deepEqual(events, ["deferred"]);
    assert.deepEqual(reports, []);
    assert.deepEqual(windows, []);
    assert.match(printed.at(-1), /später/);
    assert.equal(readDevice(paths).id, "original");
  });
}

test("a current worker also finishes running work before switching", async t => {
  let reads = 0;
  const { reports, windows, printed } = await trial(t, ["cancel"], { previous: "kim@example.org",
    repairStatus: () => ({ pid: 18, localPrompts: true, device: "original", busy: true, holding: { answers: reads++ ? 0 : 1, projects: [] } }) });
  assert.deepEqual(reports, ["answers", "window"]);
  assert.equal(windows.length, 1);
  assert.match(printed[0], /wartet auf eine laufende Antwort.*stoppe sie/);
});

test("an open view and a running project do not hold the window up, it names them", async t => {
  const holding = { answers: 0, projects: ["Shop\u202e", "x".repeat(200), "API", "Docs"], more: 1, viewing: true, other: false };
  const { reports, windows } = await trial(t, ["cancel"], { previous: "kim@example.org", seconds: 2,
    repairStatus: { pid: 18, localPrompts: true, device: "original", busy: true, holding } });
  assert.deepEqual(reports, ["window"]);
  const [{ text }] = windows;
  assert.match(text, /laufende Antworten.*Dabei endet auch: laufende Projekte \(Shop/);
  assert.match(text, /\+2\), ein offenes Browser- oder Simulatorfenster/);
  assert.ok(text.length < 420 && !text.includes("\u202e"));
});

test("without a window the terminal names what the switch ends", async t => {
  const { printed, terminal } = await trial(t, [null], { previous: "kim@example.org", lang: "en", seconds: 2,
    repairStatus: { pid: 18, localPrompts: true, device: "original", busy: true, holding: { answers: 0, projects: ["Shop"], more: 0, viewing: false } } });
  assert.match(printed.join("\n"), /This also ends: running projects \(Shop\)/);
  assert.equal(terminal.length, 1);
});

test("an older worker says everything that may hold it up", async t => {
  let reads = 0;
  const { reports, printed } = await trial(t, ["cancel"], { previous: "kim@example.org",
    repairStatus: () => ({ pid: 18, localPrompts: true, device: "original", busy: !reads++ }) });
  assert.deepEqual(reports, ["busy", "window"]);
  assert.match(printed[0], /Antworten.*Projekte.*Browser- und Simulatoransichten/);
});

for (const [name, status, words] of [
  ["an answer", { localPrompts: true, device: "original", busy: true, holding: { answers: 1, projects: [] } }, /laufende Antwort/],
  ["an older worker's work", { busy: true }, /Projekte/],
  ["an update", { update: { available: "1.18.0" } }, /aktualisiert/],
]) {
  test("time that ran out while waiting for " + name + " says so", async t => {
    const events = [];
    const { printed, result } = await trial(t, [], { previous: "kim@example.org", seconds: 2, events, repairStatus: { pid: 18, ...status } });
    assert.deepEqual(events, ["timeout"]);
    assert.equal(result, 1);
    assert.match(printed.at(-1), words);
    assert.match(printed.at(-1), /neue Zeile/);
    assert.doesNotMatch(printed.join(" "), /Code ist abgelaufen/);
  });
}

test("a code that runs out at consens while an answer is awaited is explained by the wait", async t => {
  const { printed } = await trial(t, [], { previous: "kim@example.org", expires: "answers", seconds: 2,
    repairStatus: { pid: 18, localPrompts: true, device: "original", busy: true, holding: { answers: 1, projects: [] } } });
  assert.match(printed.join(" "), /Zeit.*laufende Antwort/);
  assert.doesNotMatch(printed.join(" "), /Code ist abgelaufen/);
});

test("the same computer's repair also explains what it waited for", async t => {
  t.mock.method(Service.prototype, "repair", async () => ({ ok: false, reason: "busy" }));
  const { printed, reports } = await trial(t, [], { previous: account, seconds: 2, repairStatus: { pid: 18, device: "original" } });
  assert.deepEqual(reports, ["checking", "busy"]);
  assert.doesNotMatch(printed.join(" "), /Code ist abgelaufen/);
  assert.match(printed.at(-1), /Projekte.*neue Zeile/);
});

test("after a failed update the next line can switch the same installation and reach the new account", async t => {
  const events = [];
  let live = { pid: 18, version: "1.17.19", update: { result: "failed" } };
  const { paths, server, windows } = await trial(t, [], { previous: "kim@example.org", events, repairStatus: () => live });
  assert.deepEqual(events, ["update"]);
  assert.equal(readDevice(paths).id, "original");
  assert.equal(windows.length, 0);
  live = { pid: 19, device: "original", localPrompts: true, online: true };
  t.mock.method(Service.prototype, "install", async function () {
    this.wait = async () => {};
    live = { pid: 20, device: readDevice(paths).id, online: true };
    return true;
  });
  const answers = ["connect", "own"];
  const output = [];
  const result = await main(["repair", "C7QXM-3PRTA", "--home", paths.home, "--base", server.base], {
    env: { LANG: "en", CONSENS_FILES: paths.files }, print: line => output.push(line),
    openPair: async (q, { ready }) => { windows.push(q); await ready(); return answers.shift(); },
    ask: () => assert.fail("unexpected terminal question"),
  });
  assert.equal(result, 0);
  assert.match(windows[0].previous, /kim@example.org/);
  assert.match(windows[0].account, /alex@example.org/);
  assert.equal(readDevice(paths).account, account);
  assert.equal(live.device, device.device_id);
  assert.match(output.at(-1), /^Done/);
});

for (const [label, status, reason] of [
  ["missing", null, "repair_failed"],
  ["stopping", { pid: 21, device: "original", online: false, stopping: true }, "repair_failed"],
  ["disconnected", { pid: 21, device: "original", online: false }, "offline"],
]) {
  test("a connection check distinguishes a " + label + " worker", async t => {
    t.mock.method(Service.prototype, "repair", async () => ({ ok: true }));
    const events = [];
    const { printed } = await trial(t, [], { previous: account, seconds: 1, events, repairStatus: status, lang: "en" });
    assert.deepEqual(events, [reason]);
    assert.match(printed.at(-1), reason === "offline" ? /internet connection/ : /start automatically/);
  });
}

test("a stopped worker with a withdrawn version says how to start it again", async t => {
  const events = [];
  const { windows, paths, printed } = await trial(t, [], { previous: "kim@example.org", events,
    selection: { version: "1.0.0", refused: VERSION, refused_at: Date.now() } });
  assert.deepEqual(events, ["stopped"]);
  assert.deepEqual(windows, []);
  assert.equal(readDevice(paths).id, "original");
  assert.match(printed.at(-1), /läuft.*nicht.* repair\n/);
  assert.doesNotMatch(printed[0], /^Du kannst im bisherigen Konto weiterarbeiten/);
});
