/**
 * The browser of the AI (connect/browser.mjs, page.mjs), with the one that is
 * installed here: using a page, and pages that do not behave. What a page may
 * reach is in browser_reach.test.mjs, how the browser ends in
 * browser_end.test.mjs. The files run beside each other, the tests of each one
 * after the other, so that there are never more than three browsers at a time.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { Browser, findBrowser } from "../../connect/browser.mjs";
import { Page, keyOf, keysOf } from "../../connect/page.mjs";
import { pictureOf } from "../../connect/picture_file.mjs";
import { html, open, real } from "./browser_open.mjs";
import { tempDir, until } from "./helpers.mjs";

test("the browser is one of the person's, found where each system keeps it", () => {
  const find = (platform, there, env = {}) => findBrowser({ platform, env, home: "/home/a", exists: (file) => there.includes(file) });
  assert.equal(find("darwin", []), null);
  assert.deepEqual(find("darwin", ["/home/a/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]).name, "Microsoft Edge");
  assert.deepEqual(find("linux", ["/usr/bin/chromium"], { PATH: "/opt/bin:relative" }), { command: "/usr/bin/chromium", name: "Chromium" });
  assert.deepEqual(find("win32", ["C:\\P86\\Microsoft\\Edge\\Application\\msedge.exe"], { ProgramFiles: "C:\\P", "ProgramFiles(x86)": "C:\\P86" }).name, "Microsoft Edge");
});

test("a key is a name or one character, with what is held", () => {
  assert.equal(keyOf("Enter").text, "\r");
  assert.deepEqual([keyOf("Control+a").modifiers, keyOf("Control+a").text, keyOf("Control+a").commands], [2, undefined, ["selectAll"]]);
  assert.equal(keyOf("Shift++").key, "+");
  assert.equal(keyOf("ä").text, "ä");
  for (const wrong of ["Enterr", "Hyper+a", "", undefined]) assert.equal(keyOf(wrong), null);
  assert.deepEqual([keysOf(" "), keysOf("w Space"), keysOf(" Shift ArrowUp ")].map((keys) => keys.map(({ code }) => code)), [["Space"], ["KeyW", "Space"], ["ShiftLeft", "ArrowUp"]]);
  for (const wrong of ["w nope", "", undefined, "a b c d e f"]) assert.equal(keysOf(wrong), null);
});

test("without a browser, without room and with one that does not start, there is a reason and nothing is left", async (t) => {
  const tmp = tempDir(t);
  const wants = async (options, code) => {
    const browser = new Browser({ tmp: () => tmp, room: async () => true, ...options });
    await assert.rejects(browser.context({ proxy: "127.0.0.1:1", attached() {} }), { code });
    await browser.close();
    assert.deepEqual(fs.readdirSync(tmp), []);
  };
  await wants({ find: () => null }, "no_browser");
  await wants({ find: () => ({ command: process.execPath, name: "x" }), room: async () => false }, "no_memory");
  await wants({ find: () => ({ command: path.join(tmp, "nothing"), name: "x" }) }, "no_start");
});

test("a page is read, filled in and used, and the way back works", real, async (t) => {
  const { act, look, ref, place } = await open(t);
  const first = await look();
  assert.deepEqual([first.title, first.url], ["Shop", `${place.origin}/`]);
  assert.ok(Buffer.from(first.picture, "base64").subarray(0, 2).equals(Buffer.from([0xff, 0xd8])), "a JPEG");
  const { width, height } = pictureOf(Buffer.from(first.sharp, "base64"));
  assert.deepEqual([width, height], [first.size.width * 2, first.size.height * 2], "for the person it is twice as fine");
  assert.match(first.lines.join("\n"), /heading 1 "Shop"\n"Two things to buy"\nnavigation\n {2}link "Cart" \[e\d+\] → \/cart\ntextbox "Name" \[e\d+\]/);
  assert.match(first.lines.join("\n"), /button "Sold out" \[e\d+\] disabled/);
  const name = await ref('textbox "Name"');
  assert.deepEqual(await act({ do: "type", ref: name, text: "wrong" }, { do: "type", ref: name, text: "Ada" }, { do: "type", ref: await ref('"Size"'), text: "large" }, { do: "click", ref: await ref('"Buy"') }), { done: 4, error: "" });
  assert.ok((await look()).lines.includes('"Ada Large"'));
  assert.equal(await ref('textbox "Name"'), name, "what stays on the page keeps its mark");
  await act({ do: "click", ref: await ref('"Cart"') });
  assert.equal((await look()).url, `${place.origin}/cart`);
  assert.match((await act({ do: "click", ref: name })).error, /There is no "e\d+" on this page/);
  assert.deepEqual(await act({ do: "back" }, { do: "size", width: 390, height: 844 }), { done: 2, error: "" });
  assert.deepEqual([(await look()).url, (await look()).size], [`${place.origin}/`, { width: 390, height: 844 }]);
});

test("what cannot be done says why, and the steps after it are not done", real, async (t) => {
  const { act, ref, look } = await open(t, { "/": html(`<button id=a onclick="document.title='hit'">Under</button><div style="position:fixed;inset:0" id=veil></div>
    <input aria-label=File type=file><input aria-label=Day type=date><input aria-label=Fixed readonly><select aria-label=Pick><option>One</select>`) });
  const under = await ref("Under");
  assert.deepEqual(await act({ do: "click", ref: under }, { do: "open", address: "/other" }), { done: 0, error: `${under} is covered by div#veil.`, code: "" });
  assert.equal((await look()).title, "Test");
  const says = async (step, words) => assert.match((await act(step)).error, words);
  await says({ do: "type", ref: await ref("File"), text: "/etc/hosts" }, /Files of this computer/);
  await says({ do: "type", ref: await ref("Day"), text: "31.1.2026" }, /2026-01-31/);
  await says({ do: "type", ref: await ref("Fixed"), text: "x" }, /read-only/);
  await says({ do: "type", ref: await ref("Pick"), text: "Two" }, /Options: "One"/);
  await says({ do: "click", ref: "e999" }, /There is no "e999"/);
  await says({ do: "click", x: 5000, y: 1 }, /outside the picture/);
  await says({ do: "click" }, /needs `ref`/);
  await says({ do: "size", width: 1e9 }, /whole numbers/);
  await says({ do: "fly" }, /is no step/);
  await says({ do: "accept" }, /No dialog/);
  assert.deepEqual(await act({ do: "type", ref: await ref("Day"), text: "2026-01-31" }), { done: 1, error: "" });
});

test("frames on the page are read, clicked and typed in, each at its own place", real, async (t) => {
  const { act, ref, look } = await open(t, {
    "/": html(`<div style="height:1500px">far</div><iframe title=Inner src="/inner" style="margin-left:200px"></iframe>`),
    "/inner": html(`<div style="height:90px"></div><button onclick="this.textContent='Pressed'">Press</button><input aria-label=City>`),
  });
  assert.match((await look()).lines.join("\n"), /Iframe|frame "Inner"\n {2}button "Press"/);
  assert.deepEqual(await act({ do: "click", ref: await ref("Press") }), { done: 1, error: "" });
  assert.ok((await look()).lines.some((line) => line.includes('"Pressed"')));
  assert.deepEqual(await act({ do: "type", ref: await ref("City"), text: "Bon" }, { do: "key", key: "n" }), { done: 2, error: "" });
  assert.match((await look()).lines.join("\n"), /value "Bonn" focused/);
});

test("automatic typing stops when the field moves focus or disappears", real, async (t) => {
  const { act, page, ref } = await open(t, { "/": html(`<input id=a aria-label=First><input id=b>
    <script>a.oninput = () => { if (a.value === "x") a.remove(); b.focus(); };</script>`) });
  const first = await ref("First");
  const values = () => page.now.run("[document.querySelector('#a')?.value || '', b.value]");
  await page.now.run("a.focus()");
  const held = await act({ do: "key", key: "a", seconds: 1 });
  assert.deepEqual(await values(), ["a", ""]);
  assert.match(held.error, /focus/i);
  const rest = await act({ do: "type", ref: first, text: "x" }, { do: "type", text: "rest" });
  assert.deepEqual(await values(), ["", ""]);
  assert.match(rest.error, /focus/i);
  assert.equal((await act({ do: "type", text: "new" })).error, "");
  assert.deepEqual(await values(), ["", "new"]);
});

test("a pause between automatic keystrokes does not choose another field", real, async (t) => {
  const { act, page } = await open(t, { "/": html(`<input id=a autofocus oninput="b.focus()"><input id=b>`) });
  const result = await act({ do: "key", key: "a" }, { do: "wait", seconds: 0.01 }, { do: "key", key: "b" });
  assert.deepEqual(await page.now.run("[a.value, b.value]"), ["a", ""]);
  assert.match(result.error, /focus/i);
  assert.equal(page.now.dialogs.size, 0, "the pause no longer waits for a dialog");
});

test("a field redirecting focus while selected never receives automatic text elsewhere", real, async (t) => {
  const { act, page, ref } = await open(t, { "/": html(`<input aria-label=First onfocus="queueMicrotask(() => b.focus())"><input id=b>`) });
  const result = await act({ do: "type", ref: await ref("First"), text: "wrong" });
  assert.equal(await page.now.run("b.value"), "");
  assert.match(result.error, /focus/i);
});

test("keys are held, also several at once, and let go of", real, async (t) => {
  const { act, look } = await open(t, { "/": html(`<textarea id=t></textarea><p id=out></p><script>
    const down = {}; const said = [];
    onkeydown = (e) => { if (!e.repeat) down[e.code] = performance.now(); else down.again = (down.again || 0) + 1; };
    onkeyup = (e) => { said.push(e.code, String(performance.now() - down[e.code] > 900), String(Object.keys(down).filter((one) => one !== "again").length)); out.textContent = said.join(" ") + (down.again > 5 ? " again" : ""); };
  </script>`) });
  const lines = async () => (await look()).lines.join("\n");
  assert.deepEqual(await act({ do: "key", key: "w Space", seconds: 1 }), { done: 1, error: "" });
  assert.match(await lines(), /"Space true 2 KeyW true 2 again"/);
  await act({ do: "open", address: "/" }, { do: "key", key: "Tab" }, { do: "key", key: "Shift a" }, { do: "key", key: "b" }, { do: "key", key: "Control a" });
  assert.match(await lines(), /value "Ab" focused/, "Shift counts for what is pressed with it, a shortcut writes nothing");
  assert.match(await lines(), /ShiftLeft false/);
  assert.match((await act({ do: "key", key: "w Jump" })).error, /"w Jump" is no key/);
});

test("something is held down, and dragged from one place to another", real, async (t) => {
  const { act, look, ref } = await open(t, { "/": html(`<button id=b>Hold</button><button id=from style="position:absolute;left:100px;top:200px">From</button><button id=to style="position:absolute;left:400px;top:300px">To</button><button style="position:absolute;top:9000px">Far</button><div id=card role=button draggable=true style="position:absolute;left:100px;top:400px">Card</div><div id=pile role=button style="position:absolute;left:500px;top:400px;width:80px;height:80px">Pile</div><p id=out></p><script>
    let since = 0; let moves = 0;
    b.onpointerdown = () => { since = performance.now(); };
    b.onpointerup = () => { out.textContent = "held " + (performance.now() - since > 700); };
    from.onpointerdown = (e) => { from.setPointerCapture(e.pointerId); moves = 0; since = performance.now(); };
    from.onpointermove = (e) => { if (e.buttons === 1) moves += 1; };
    from.onpointerup = (e) => { out.textContent = "dragged " + (document.elementFromPoint(e.clientX, e.clientY).id || "nothing") + " " + (moves > 5) + " " + Math.round(performance.now() - since); };
    pile.ondragover = (e) => e.preventDefault();
    pile.ondrop = () => { out.textContent = "dropped"; };
  </script>`) });
  const said = async (words) => assert.ok((await look()).lines.includes(`"${words}"`), (await look()).lines.join("\n"));
  assert.deepEqual(await act({ do: "click", ref: await ref("Hold"), seconds: 0.8 }), { done: 1, error: "" });
  await said("held true");
  const dragged = async (to) => Number(new RegExp(`"dragged ${to} true (\\d+)"`).exec((await look()).lines.join("\n"))?.[1]);
  assert.deepEqual(await act({ do: "drag", ref: await ref("From"), to: await ref('"To"'), seconds: 2 }), { done: 1, error: "" });
  const slow = await dragged("to");
  assert.ok(slow > 1900, String(slow));
  assert.deepEqual(await act({ do: "drag", x: 110, y: 210, to_x: 700, to_y: 500 }), { done: 1, error: "" });
  const quick = await dragged("nothing");
  assert.ok(quick < slow, `${quick} ms without \`seconds\`, ${slow} ms with two`);
  assert.deepEqual(await act({ do: "drag", ref: await ref("Card"), to: await ref("Pile") }), { done: 1, error: "" });
  await said("dropped");
  assert.match((await act({ do: "drag", ref: await ref("From") })).error, /It needs `to`/);
  assert.match((await act({ do: "drag", ref: await ref("From"), to: await ref("Far") })).error, /not in view together/);
});

test("errors of the console and the network are told once each, with how often", real, async (t) => {
  const { notes, place } = await open(t, { "/": html(`<script>for (let i = 0; i < 3; i++) console.error("broken", {a: 1}); fetch("/missing"); fetch("http://localhost:9/"); setTimeout(() => nothing.there, 0);</script>`) });
  const all = notes();
  assert.ok(all.some(({ kind, text, times }) => kind === "console" && /error: broken Object \(\/:1\)/.test(text) && times === 3), JSON.stringify(all));
  assert.ok(all.some(({ kind, text }) => kind === "console" && /ReferenceError: nothing is not defined/.test(text)));
  assert.ok(all.some(({ kind, text }) => kind === "network" && text === "GET /missing → 404"));
  assert.ok(all.some(({ kind, text }) => kind === "refused" && text.includes("http://localhost:9/") && text.includes("no running project")));
  assert.deepEqual(notes(), []);
  assert.ok(place.asked.includes("/missing"));
});

test("a new window is the page until it closes, and there are never many", real, async (t) => {
  const { act, look, ref, place, notes } = await open(t, {
    "/": html(`<button onclick="window.open('/second')">New</button><a target=_blank href="https://example.com/">Out</a>`),
    "/second": html(`<h1>Second</h1><button onclick="window.close()">Done</button>`),
  });
  await act({ do: "click", ref: await ref("New") });
  const second = await look();
  assert.deepEqual([second.url, second.windows.length], [`${place.origin}/second`, 2]);
  await act({ do: "window", number: 1 });
  assert.equal((await look()).url, `${place.origin}/`);
  await act({ do: "window", number: 2 });
  assert.deepEqual(await act({ do: "click", ref: await ref("Done") }), { done: 1, error: "" });
  assert.deepEqual([(await look()).url, (await look()).windows.length], [`${place.origin}/`, 1]);
  await act({ do: "click", ref: await ref("Out") });
  assert.ok(notes().some(({ text }) => text.includes("https://example.com/")));
  assert.deepEqual([(await look()).url, (await look()).windows.length], [`${place.origin}/`, 1], "one that may show nothing is closed");
  const more = await ref("New");
  for (let i = 0; i < 8; i += 1) await act({ do: "click", ref: more }, { do: "window", number: 1 });
  assert.equal((await look()).windows.length, 8);
  assert.ok(notes().some(({ text }) => /No more than 8 windows/.test(text)));
});

test("closing a popup returns to its opener even with a newer tab beside it", real, async (t) => {
  const { act, page, ref, place } = await open(t, { "/": html(`<button onclick="window.open('/popup')">New</button>`), "/other": html("Other"), "/popup": html("Popup") });
  await page.go(`${place.origin}/other`, { apart: true });
  await page.turn(page.windows[0]);
  assert.equal((await act({ do: "click", ref: await ref("New") })).error, "");
  assert.equal(page.now.url, `${place.origin}/popup`);
  await page.shut(page.now);
  assert.equal(page.now.url, `${place.origin}/`, "the tab that opened it");
});

test("a dialog is shown and answered, and nothing else happens meanwhile", real, async (t) => {
  const { act, look, ref, notes } = await open(t, { "/": html(`<button onclick="alert('Saved'); out.textContent = confirm('Delete all?') + ' ' + prompt('Name?', 'Ada')">Go</button><p id=out></p><script>onbeforeunload = (e) => e.preventDefault()</script>`) });
  const go = await ref("Go");
  assert.deepEqual(await act({ do: "click", ref: go }), { done: 1, error: "" });
  assert.ok(notes().some(({ kind, text }) => kind === "dialog" && text === "alert: Saved"));
  const shown = await look();
  assert.deepEqual([shown.dialog.type, shown.dialog.message, shown.picture], ["confirm", "Delete all?", ""]);
  assert.match((await act({ do: "click", ref: go })).error, /A dialog is open \(confirm: "Delete all\?"\)/);
  assert.deepEqual(await act({ do: "accept" }), { done: 1, error: "" });
  assert.equal((await look()).dialog.value, "Ada");
  assert.deepEqual(await act({ do: "accept", text: "Eve" }), { done: 1, error: "" });
  assert.ok((await look()).lines.includes('"true Eve"'));
  assert.deepEqual(await act({ do: "open", address: "/?again" }), { done: 1, error: "" });
});

test("a page whose script never ends is closed with a word on it, and the next one opens", real, async (t) => {
  const { act, look, ref, notes, browser, place } = await open(t, { "/": html(`<button onclick="for (;;);">Hang</button>`), "/fine": html("fine") }, { times: { hangs: 1500 } });
  const begun = Date.now();
  await act({ do: "click", ref: await ref("Hang") });
  assert.equal(await look(), null);
  assert.ok(Date.now() - begun < 8000);
  assert.ok(notes().some(({ text }) => /did not respond for 1.5 seconds.*was closed/.test(text)));
  if (browser.running) assert.deepEqual(await act({ do: "open", address: `${place.origin}/fine` }), { done: 1, error: "" });
});

test("a server that never answers and one that is gone do not hold a call", real, async (t) => {
  const { act, look, place } = await open(t, { "/": html("first"), "/slow": () => {}, "/stream": (_request, response) => { response.writeHead(200, { "content-type": "text/html" }).write(html("<p>begun</p>")); } }, { times: { load: 1500, settle: 1000 } });
  const begun = Date.now();
  assert.deepEqual(await act({ do: "open", address: "/stream" }), { done: 1, error: "" });
  assert.ok((await look()).lines.includes('"begun"'));
  assert.ok(Date.now() - begun < 6000);
  assert.match((await act({ do: "open", address: "/slow" })).error, /no answer within 1.5 seconds/);
  place.server.closeAllConnections();
  await new Promise((resolve) => { place.server.close(resolve); });
  assert.match((await act({ do: "open", address: "/" })).error, /could not be loaded: nothing answers there/);
});

test("nothing is downloaded, no file is opened and nothing of the computer is given", real, async (t) => {
  const { act, look, ref, notes, tmp } = await open(t, {
    "/": html(`<style>input::file-selector-button { width: 100%; margin: 0 }</style>
      <a download=x.txt href="/file">Load</a><input type=file aria-label=Choose><p id=out></p><script>
      Promise.all(["camera", "microphone", "geolocation", "notifications", "clipboard-read"].map((name) => navigator.permissions.query({ name }).then(({ state }) => state))).then((all) => { out.textContent = [...new Set(all)].join(); });</script>`),
    "/file": (_request, response) => response.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment" }).end("x"),
  });
  assert.ok((await look()).lines.includes('"denied"'), (await look()).lines.join("\n"));
  // The download is reported asynchronously. Give the file picker its own
  // click after that, on the button rather than the platform's filename area.
  const click = async name => assert.deepEqual(await act({ do: "click", ref: await ref(name) }), { done: 1, error: "" });
  await click("Load");
  await until(() => notes().some(({ text }) => /Not downloaded: x\.txt/.test(text)));
  await click("Choose");
  await until(() => notes().some(({ text }) => /asked for a file of this computer/.test(text)));
  const files = fs.readdirSync(tmp, { recursive: true }).filter((name) => /x\.txt|crdownload/.test(name));
  assert.deepEqual(files, []);
});

test("a page that crashes is told, and the others go on", real, async (t) => {
  const { act, look, notes, page, place } = await open(t);
  page.now.send("Page.crash").catch(() => {});
  await until(() => !page.now);
  assert.equal(await look(), null);
  assert.ok(notes().some(({ text }) => text === "The page crashed and was closed."));
  assert.deepEqual(await act({ do: "open", address: `${place.origin}/cart` }), { done: 1, error: "" });
});
