/** The questions of the page as windows of a Mac that was connected in the terminal (connect/window.mjs). */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { Access } from "../../connect/access.mjs";
import { say } from "../../connect/text.mjs";
import { hasScreen } from "../../connect/window.mjs";
import { Browser } from "./browser.mjs";
import { computer, granted, newChat, question, tempDir, until } from "./helpers.mjs";

/** `click(answer)` answers the window that is open; it says what stood in it. */
async function screen(t, options = {}) {
  const shown = [];
  const { platform = "darwin", ...rest } = options;
  const windows = { lang: "en", platform,
    openPair: (question, { signal, ready }) => {
      const pair = windows.open(question);
      signal.addEventListener("abort", pair.close, { once: true });
      ready();
      return pair.said;
    },
    open(question) {
    let done;
    const said = new Promise((resolve) => { done = resolve; });
    shown.push({ question, done, closed: false });
    const mine = shown.at(-1);
    return { said, close() { mine.closed = true; done(null); } };
  } };
  const user = tempDir();
  const project = path.join(user, "shop");
  fs.mkdirSync(project);
  const setup = await computer(t, { userHome: user, windows, ...rest });
  const click = async (answer) => {
    const count = shown.length;
    await until(() => shown[count - 1] && !shown[count - 1].closed);
    shown[count - 1].done(answer);
    await until(() => setup.app.windows.now === null || shown.length > count);
    return shown[count - 1].question;
  };
  return { ...setup, shown, user, project, click };
}
for (const [level, choice] of [["all", "all"], ["folder", "auto"]]) {
  test("confirming a previous " + level + " choice survives a restart and can be turned off", async t => {
    const { app: { access }, server, click } = await screen(t);
    const read = async () => {
      access.load();
      const { full_auto, needs_consent } = (await server.ask("GET", "/access")).json;
      return [full_auto, Boolean(needs_consent)];
    };
    access.save(() => ({ most: level, folderAuto: level === "folder" }));
    assert.deepEqual(await read(), [false, true]);
    for (const allow of [false, true]) {
      await ask(server, "access");
      await click(choice);
      assert.deepEqual(await read(), [false, true]);
      await click(allow ? "allow" : "cancel");
      assert.deepEqual(await read(), [allow, !allow]);
    }
    assert.equal((await server.ask("POST", "/access/auto", { on: false })).status, 200);
    assert.deepEqual(await read(), [false, false]);
    await ask(server, "access");
    const q = await click("cancel");
    assert.ok(q.buttons.some(b => b.id === choice));
    assert.deepEqual(await read(), [false, false]);
  });
}

test("a chat switched off before the local choice stays off when it resumes", async t => {
  const { app, server, click } = await screen(t);
  app.access.grant("all");
  const browser = await Browser.make();
  await browser.approved(app);
  const id = await newChat(server);
  const say = project => browser.send(server, "POST /agent", question(id, "go", { project: { access: "all", id: "", ...project } }));
  assert.equal((await say({ auto: false })).status, 200);
  await ask(server, "access");
  await click("all");
  await click("allow");
  app.access.load();
  assert.equal(app.access.fullAuto, true);
  assert.equal((await say({ follow_auto: true, consent: 2 })).status, 200);
  assert.equal(app.runs.auto(id), false);
  assert.equal(app.store.get(id).autoOff, true);
});

const ask = (server, what) => server.ask("POST", "/access/ask", { what });

test("folder access and picking a project are separate local choices", async t => {
  const { app, server, project, click } = await screen(t);
  assert.deepEqual((await ask(server, "access")).json, { asking: "access" });
  const { title } = await click("folder");
  assert.equal(title, "What can your chats do?");
  await ask(server, "folder");
  assert.equal((await click({ path: project })).folder.button, "Allow");
  const { json } = await server.ask("GET", "/access");
  assert.deepEqual([json.most, json.asking, json.folders.map(({ name }) => name), json.chosen.id], ["folder", "", ["shop"], json.folders[0].id]);
  assert.equal(app.windows.now, null);
});

test("the whole computer is given by a second, explicit choice, and a folder takes nothing of it away", async (t) => {
  const { app, server, project, click } = await screen(t);
  await ask(server, "access");
  await click("all");
  const confirm = await click("allow");
  assert.match(confirm.title, /\?$/);
  assert.match(confirm.text, /delete.*internet.*default for chats and scheduled tasks.*safeguards/);
  assert.equal(app.access.most, "all");
  await ask(server, "folder");
  assert.equal((await click({ path: project })).title, undefined, "the system's own window for folders");
  assert.deepEqual([app.access.most, app.access.places.length], ["all", 1]);
});

for (const platform of ["darwin", "win32"]) {
  test(platform + ": restricting a running reply explains the effect and keeps the saved folder", async t => {
    let answer, shown;
    const { app, server, browser, folder } = await granted(t, { windows: {
      platform, lang: "en", openPair: async (view, { ready }) => {
        shown = view;
        await ready();
        return new Promise(resolve => { answer = resolve; });
      },
    } });
    const running = async () => (await server.ask("GET", "/access")).json.local.running;
    assert.equal(await running(), false);
    const chat = await newChat(server);
    const slow = server.request("POST", "/agent", await browser.sign("POST /agent",
      question(chat, "slow", { project: { id: folder, access: "folder" } })));
    await until(() => slow.text().includes("event: delta"));
    assert.equal(await running(), true);
    assert.equal((await ask(server, "restrict")).status, 409);
    await ask(server, "access");
    await until(() => answer);
    assert.match(shown.hint, /Running replies.*will stop/);
    answer("own");
    await until(() => !app.windows.now);
    await slow.finish();
    assert.equal(app.access.most, "own");
    assert.equal(await running(), false);
    assert.equal(app.access.state.folders.length, 1);
  });
}

test("closing it is a no, and twice no is heard", async (t) => {
  const { app, server, click } = await screen(t);
  await ask(server, "access");
  await click("cancel");
  await ask(server, "folder");
  await click({ path: "" });
  assert.equal(app.access.most, "");
  assert.equal((await ask(server, "access")).json.code, "declined");
});

test("a folder that cannot be taken is asked for again with the reason", async (t) => {
  const { app, server, shown, user, project, click } = await screen(t);
  await ask(server, "folder");
  await click({ path: user });
  await until(() => shown.length === 2);
  assert.match((await click({ path: project })).folder.text, /^consens cannot use this folder\. .*Which folder/);
  assert.equal(app.access.places.length, 1);
});

test("a browser that waits is shown with its number and allowed by a click", async (t) => {
  const { app, server, click } = await screen(t);
  const browser = await Browser.make("iPhone, Safari");
  const { json } = await browser.send(server, "POST /access/devices", { spki: browser.spki, name: browser.name });
  assert.deepEqual([json.state, json.command], ["waiting", undefined]);
  const { text, buttons } = await click({ button: 0 });
  assert.match(text, new RegExp(`^iPhone, Safari\\n\\nCode: ${json.code}\\n`));
  assert.deepEqual(buttons, ["Allow", "Don’t allow"]);
  assert.deepEqual(app.access.state.devices.map(({ id }) => id), [browser.id]);
});

test("a browser that waits since before a restart gets its window again", async (t) => {
  const { app, server, home, shown } = await screen(t);
  const browser = await Browser.make("iPhone, Safari");
  await browser.send(server, "POST /access/devices", { spki: browser.spki, name: browser.name });
  await until(() => shown.length === 1);
  await app.stop();
  const after = await screen(t, { server, home });
  await until(() => after.shown.length === 1);
  assert.match((await after.click({ button: 0 })).text, /^iPhone, Safari/);
  assert.deepEqual(after.app.access.state.devices.map(({ id }) => id), [browser.id]);
});

test("answered elsewhere, the window goes; if none opens, the page offers a retry", async (t) => {
  const { app, server, shown } = await screen(t);
  await ask(server, "access");
  await app.person({ do: "grant", level: "folder" });
  await until(() => shown[0].closed && !app.windows.now);
  assert.equal(app.windows.able, true);
  await ask(server, "access");
  shown[1].done(null);
  await until(() => !app.windows.now);
  assert.equal((await server.ask("GET", "/access")).json.access_window, "failed");
  assert.equal((await ask(server, "access")).json.command, undefined);
  assert.equal(shown.length, 3);
  shown[2].done("cancel");
});

test("the Mac service and interactive Windows sessions have a screen", () => {
  assert.equal(hasScreen({ XPC_SERVICE_NAME: "io.consens.connect" }, "darwin"), true);
  assert.equal(hasScreen({ SESSIONNAME: "Console" }, "win32"), true);
  assert.equal(hasScreen({ SESSIONNAME: "Services" }, "win32"), false);
  assert.equal(hasScreen({ SSH_TTY: "ssh" }, "win32"), false);
  assert.equal(hasScreen({ XPC_SERVICE_NAME: "0" }, "darwin"), false);
  assert.equal(hasScreen({ XPC_SERVICE_NAME: "io.consens.connect" }, "linux"), false);
});

test("the Mac requires a named full access decision", async t => {
  const { app, server, click } = await screen(t);
  await ask(server, "access");
  await click("all");
  assert.equal(app.access.most, "");
  const { buttons } = await click("cancel");
  assert.deepEqual(buttons.map(b => b.label), ["Allow full access", "Cancel"]);
  assert.equal(app.access.most, "");
});

for (const platform of ["darwin", "win32"]) {
  for (const lang of ["de", "en"]) {
    test(platform + " " + lang + " changes access only on this computer, including lowering it", async t => {
      const shown = [], answers = [];
      const { app, server } = await computer(t, { windows: { platform, lang, open: () => assert.fail("unexpected dialog"),
        openPair: (q, { signal, ready, dir }) => new Promise(resolve => {
          assert.ok(dir);
          ready();
          shown.push(q);
          answers.push(resolve);
          signal.addEventListener("abort", () => resolve("cancel"), { once: true });
        }) } });
      const read = async () => (await server.ask("GET", "/access")).json;
      const reply = async answer => {
        await until(() => answers.length);
        const q = shown.shift();
        assert.equal(q.account, "a@example.com");
        answers.shift()(answer);
        await until(() => app.windows.now === null || answers.length);
        return q;
      };
      assert.equal((await read()).access_window, "ready");
      const begin = async () => {
        const { json } = await server.ask("POST", "/access/ask", { what: "access", level: "all", confirmed: true, consent: 2 });
        assert.equal(json.asking, "access");
        assert.ok(!json.command);
      };
      await begin();
      assert.equal(app.access.most, "");
      assert.equal((await ask(server, "access")).json.code, "busy");
      const first = await reply("all");
      assert.deepEqual(first.buttons.map(b => b.id), ["own", "folder", "all", "cancel"]);
      assert.equal(app.access.most, "");
      const second = await reply("allow");
      assert.match(second.text, lang === "de" ? /löschen.*Internet/ : /delete.*internet/);
      assert.equal(app.access.most, "all");
      assert.equal(app.access.fullAuto, true);
      await begin();
      await reply("folder");
      assert.equal(app.access.most, "folder");
      assert.equal(app.access.fullAuto, false);
      await begin();
      await reply("auto");
      assert.equal(app.access.fullAuto, false);
      const auto = await reply("allow");
      assert.match(auto.text, lang === "de" ? /außerhalb deiner Ordner/ : /outside your folders/);
      assert.equal(app.access.fullAuto, true);
      await begin();
      await reply("own");
      assert.equal(app.access.most, "own");
      assert.equal(app.access.fullAuto, false);
      await begin();
      await reply("all");
      await reply("cancel");
      assert.equal(app.access.most, "own");
      assert.equal((await read()).access_window, "cancelled");
    });
  }

  for (const reason of ["away", null, "timeout", "replaced"]) {
    test(platform + " leaves access unchanged when the local answer is " + reason, async t => {
      let decide;
      const { app, server } = await computer(t, { windows: { platform, lang: "en", open: () => assert.fail("unexpected dialog"), wait: reason === "timeout" ? 140 : 2000,
        openPair: async (q, { ready, signal }) => {
          ready();
          if (q.buttons[0].id !== "allow") return "all";
          return new Promise(resolve => {
            decide = resolve;
            signal.addEventListener("abort", () => resolve("allow"), { once: true });
          });
        } } });
      await ask(server, "access");
      await until(() => decide);
      if (reason === "replaced") await app.person({ do: "grant", level: "own" });
      else if (reason !== "timeout") decide(reason);
      await until(() => !app.windows.now);
      const { json } = await server.ask("GET", "/access");
      assert.equal(json.asking, "");
      assert.equal(json.most, reason === "replaced" ? "own" : "");
      if (reason !== "replaced") assert.equal(json.access_window, reason || "failed");
    });
  }
}

for (const platform of ["darwin", "win32"]) {
  for (const [result, status] of [["away", "away"], [null, "failed"], ["timeout", "timeout"]]) {
    test(platform + " can retry after two unanswered windows: " + status, async t => {
      const { app, server } = await computer(t, { windows: { platform, wait: 50, openPair: async (_, { signal }) => {
        if (result === "timeout") await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
        return result;
      } } });
      app.access.grant("all");
      for (let i = 0; i < 3; i++) {
        assert.equal((await ask(server, "access")).status, 202);
        await until(() => !app.windows.now);
      }
      const state = (await server.ask("GET", "/access")).json;
      assert.equal(state.access_window, status);
      assert.equal(state.most, "all");
      assert.deepEqual(app.access.state.declined, []);
      assert.equal((await ask(server, "access")).json.code, "paused");
      assert.ok(state.local.retry > state.now);
    });
  }
}

test("a quiet period limits questions but still permits immediate restriction", async t => {
  const { app, server, click } = await screen(t);
  app.access.grant("all");
  for (let i = 0; i < 2; i++) {
    await ask(server, "access");
    await click("cancel");
  }
  assert.equal((await ask(server, "access")).json.code, "declined");
  const { json } = await server.ask("GET", "/access");
  assert.equal(json.local?.retry, app.access.state.declined[0] + 3600000);
  assert.equal((await server.ask("POST", "/access/ask", { what: "restrict", level: "all" })).status, 200);
  assert.equal(app.access.most, "own");
  assert.equal((await ask(server, "access")).json.code, "declined");
});

test("Windows offers a local folder choice and keeps the selected path local", async t => {
  const { app, server, click, project } = await screen(t, { platform: "win32" });
  app.access.grant("folder");
  const { json } = await server.ask("POST", "/access/ask", { what: "folder", path: project });
  assert.deepEqual(json, { asking: "folder" });
  assert.equal(app.access.places.length, 0);
  const choice = await click({ path: project });
  assert.ok(choice.folder);
  // Windows has a short name for a long folder as well: both mean this one, and neither leaves the computer.
  const real = fs.realpathSync.native(project), said = JSON.stringify((await server.ask("GET", "/access")).json);
  assert.equal(app.access.places[0].path, real);
  for (const name of [project, real]) assert.ok(!said.includes(JSON.stringify(name).slice(1, -1)));
});

for (const platform of ["darwin", "win32"]) {
  test(platform + " handles an absent folder selection separately from a local cancellation", async t => {
    const { app, server, click } = await screen(t, { platform });
    app.access.grant("folder");
    await ask(server, "folder");
    await click("away");
    const { json } = await server.ask("GET", "/access");
    assert.equal(json.local.folder, "away");
    assert.equal(json.asking, "");
    assert.equal(app.access.state.declined.length, 0);
    await ask(server, "folder");
    await click(null);
    const failed = (await server.ask("GET", "/access")).json;
    assert.equal(failed.local.folder, "terminal");
    assert.equal(app.access.state.declined.length, 0);
  });
}

for (const platform of ["darwin", "win32"]) {
  for (const [lang, choice] of [["de", "cancel"], ["en", "restrict"]]) {
    test(platform + ": confirm a restriction when work began after opening the window: " + choice, async t => {
      const shown = [];
      const { app, server, browser, folder } = await granted(t, { windows: {
        platform, lang, openPair: async (view, { ready }) => {
          await ready();
          return new Promise(resolve => shown.push({ view, resolve }));
        },
      } });
      await ask(server, "access");
      await until(() => shown.length);
      assert.equal(shown[0].view.hint, "");
      const chat = await newChat(server);
      const slow = server.request("POST", "/agent", await browser.sign("POST /agent",
        question(chat, "slow", { project: { id: folder, access: "folder" } })));
      await until(() => slow.text().includes("event: delta"));
      shown[0].resolve("own");
      await until(() => shown.length > 1 || !app.windows.now);
      assert.equal(shown.length, 2);
      assert.equal(app.access.most, "all");
      assert.ok(app.runs.usingFolders);
      const { view, resolve } = shown[1];
      assert.deepEqual(view.buttons.map(b => b.id), ["restrict", "cancel"]);
      assert.equal(view.buttons[0].label, lang === "de" ? "Zugriff einschränken" : "Restrict access");
      assert.match(view.text, lang === "de" ? /laufende Antworten.*beendet/ : /stop running replies/);
      assert.equal(view.account, app.device.account);
      resolve(choice);
      await until(() => !app.windows.now);
      assert.equal(shown.length, 2);
      if (choice === "cancel") {
        assert.equal(app.access.most, "all");
        assert.ok(app.runs.usingFolders);
        app.access.restrict();
      } else assert.equal(app.access.most, "own");
      assert.equal((await slow.finish()).frames.at(-1).data.code, "cancelled");
    });
  }
}

test("the computer app and the terminal window describe the same default", () => {
  const words = fs.readFileSync(new URL("../../desktop/src/words.rs", import.meta.url), "utf8");
  for (const [choice, key] of [["access_all", "pair.full_text"], ["folder_auto_text", "pair.auto_text"]]) {
    const line = words.split("\n").find(line => line.trim().startsWith(choice + ":"));
    for (const lang of ["de", "en"]) assert.ok(line.includes(say(key, lang)), choice + " " + lang);
  }
});

for (const platform of ["darwin", "win32"]) {
  test(platform + " one cancellation and a timeout allow a fresh attempt after reopening", async t => {
    const { app, server, click } = await screen(t, { platform });
    app.access.grant("all");
    assert.equal((await ask(server, "access")).status, 202);
    await click("cancel");
    app.windows.wait = 60;
    assert.equal((await ask(server, "access")).status, 202);
    await until(() => !app.windows.now);
    assert.equal(app.windows.status, "timeout");
    app.windows.wait = 2000;
    const fresh = new Access({ file: app.access.file, device: app.access.device });
    fresh.load();
    assert.equal(fresh.state.declined.length, 1);
    assert.doesNotThrow(() => fresh.mayAsk());
    assert.equal((await ask(server, "access")).status, 202);
    await click("cancel");
    assert.equal((await ask(server, "access")).json.code, "declined");
  });
}

test("the New folder choice states the default in both languages on each surface", () => {
  const words = fs.readFileSync(new URL("../../desktop/src/words.rs", import.meta.url), "utf8");
  for (const [lang, text] of [["de", "Jeder Chat bekommt einen eigenen Ordner. Full Auto bleibt hier aus."], ["en", "Each chat gets its own folder. Full Auto is off here."]]) {
    for (const key of ["pair.own_detail", "access.first", "access.question"]) assert.ok(say(key, lang).includes(text), key + " " + lang);
    assert.ok(words.split("\n").find(line => line.includes("level_own_text:")).includes(text));
  }
});
