/**
 * A file that is still being read belongs to the draft it was added to.
 *
 * Sending the draft or an account change must discard the late FileReader
 * result instead of letting it reappear as an attachment of the next
 * question; with another chat's draft in the composer (composer-drafts.js) it
 * arrives in its own. The full module runs; only FileReader is paused.
 */

import { afterEach, describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const BODY = `<div class="chat-input-container"><button id="attachTrigger"></button>
  <div id="attachMenu"></div><button id="attachUploadOption"></button>
  <input id="attachFileInput" type="file"><div id="attachmentBar" data-max-files="2"></div>
  <textarea id="questionInput"></textarea></div>`;

const contexts = [];
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

function boot(native, session = false, max = 2) {
  const readers = [];
  const scripts = session ? ["static/js/auth-session-state.js", "static/js/run-registry.js"] : [];
  const ctx = loadScripts([...scripts, "static/js/attachments.js"], {
    body: BODY.replace('data-max-files="2"', `data-max-files="${max}"`),
    before(window) {
      window.App = { native };
      window.isUserPlus = true;
      window.alert = () => {};
      window.auth = { currentUser: { uid: "uid-a" } };
      window.FileReader = class {
        readAsDataURL() { readers.push(this); }
      };
    },
  });
  contexts.push(ctx);
  return { ...ctx, readers };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

async function pick(ctx, ...names) {
  const picker = ctx.document.getElementById("attachFileInput");
  const files = names.map(name => new ctx.window.File([name], name, { type: "text/plain" }));
  Object.defineProperty(picker, "files", { value: files, configurable: true });
  picker.dispatchEvent(new ctx.window.Event("change"));
  await settle();
}

async function finish(ctx, reader) {
  reader.result = "data:text/plain;base64,b2xk";
  reader.onload();
  await settle();
}

const names = ctx => ctx.window.pendingAttachments.map(item => item.name);

describe("attachment import generation", () => {
  it.each(["native", "browser"])("keeps a late %s picker result in the draft that opened it", async source => {
    const picked = Promise.withResolvers();
    const ctx = boot(source === "native" ? { can: () => true, pickFiles: () => picked.promise } : undefined);
    const { attachments } = ctx.window.App;
    ctx.document.getElementById("attachUploadOption").click();
    const original = attachments.exchange(null);
    expect(original).toBeTruthy();
    if (source === "browser") await pick(ctx, "one.txt");
    else {
      picked.resolve([new ctx.window.File(["one"], "one.txt", { type: "text/plain" })]);
      await settle();
    }
    expect(attachments.isImporting()).toBe(false);
    await finish(ctx, ctx.readers[0]);
    expect(names(ctx)).toEqual([]);
    attachments.exchange(original);
    expect(names(ctx)).toEqual(["one.txt"]);
    expect(attachments.isImporting()).toBe(false);
  });

  function photos() {
    const reply = Promise.withResolvers();
    let say;
    const ctx = boot({ can: () => true, pickFiles: ({ onPicked }) => { say = onPicked; return reply.promise; } }, false, 3);
    const { attachments } = ctx.window.App;
    const file = name => new ctx.window.File([name], name, { type: "image/jpeg" });
    ctx.document.getElementById("attachUploadOption").click();
    const chips = () => [...ctx.document.querySelectorAll("#attachmentBar .attachment-chip")].map(chip => chip.classList.contains("is-loading"));
    return { ...ctx, attachments, reply, file, chips, say: (...names) => say(names.map(name => ({ name, type: "image/jpeg" }))) };
  }

  it("shows the places of picked photos at once, and the photos take exactly those", async () => {
    const ctx = photos();
    ctx.say("one.jpeg", "two.jpeg");
    expect(ctx.chips()).toEqual([true, true]);
    const shown = names(ctx), words = ctx.document.getElementById("questionInput").value;
    ctx.reply.resolve([ctx.file("one.jpeg"), ctx.file("two.jpeg")]);
    await settle();
    expect(ctx.chips()).toEqual([true, true]);
    await finish(ctx, ctx.readers[1]);
    expect(ctx.chips()).toEqual([true, false]);
    await finish(ctx, ctx.readers[0]);
    expect([names(ctx), ctx.chips(), ctx.document.getElementById("questionInput").value]).toEqual([shown, [false, false], words]);
  });

  it("leaves out a photo whose place was removed while the app still read it", async () => {
    const ctx = photos();
    ctx.say("one.jpeg", "two.jpeg");
    ctx.document.querySelector("#attachmentBar .attachment-chip-remove").click();
    ctx.reply.resolve([ctx.file("one.jpeg"), ctx.file("two.jpeg")]);
    await settle();
    expect(ctx.readers).toHaveLength(1);
    await finish(ctx, ctx.readers[0]);
    expect([names(ctx).length, names(ctx)[0].includes("two")]).toEqual([1, true]);
  });

  it("gives the places back when the app cannot read the photos", async () => {
    const ctx = photos();
    ctx.say("one.jpeg");
    const ready = ctx.attachments.imported();
    ctx.reply.reject(new Error("The files couldn’t be opened. Try again."));
    await settle();
    expect([names(ctx), ctx.chips(), ctx.attachments.isImporting()]).toEqual([[], [], false]);
    // A message waiting for them does not go out without them.
    await expect(ready).resolves.toBe(false);
  });

  it.each(["read", "more words", "another draft"])("says when a waiting message may go (%s)", async what => {
    const ctx = photos(), input = ctx.document.getElementById("questionInput");
    ctx.say("one.jpeg");
    let may;
    ctx.attachments.imported().then(value => { may = value; });
    await settle();
    expect(may).toBeUndefined();
    if (what === "more words") input.dispatchEvent(new ctx.window.Event("input"));
    if (what === "another draft") ctx.attachments.exchange(null);
    ctx.reply.resolve([ctx.file("one.jpeg")]);
    await settle();
    await finish(ctx, ctx.readers[0]);
    expect(may).toBe(what !== "another draft");
  });

  it("forgets a native picker on logout even if its owner logs in again before it closes", async () => {
    const picked = Promise.withResolvers();
    const ctx = boot({ can: () => true, pickFiles: () => picked.promise });
    ctx.document.getElementById("attachUploadOption").click();
    expect(ctx.window.App.attachments.isImporting()).toBe(true);
    for (const uid of [null, "uid-a"]) {
      ctx.window.auth.currentUser = uid ? { uid } : null;
      ctx.window.dispatchEvent(new ctx.window.CustomEvent("consensio:auth-state", { detail: { uid } }));
    }
    picked.resolve([new ctx.window.File(["one"], "one.txt", { type: "text/plain" })]);
    await settle();
    expect(ctx.readers).toHaveLength(0);
    expect(ctx.window.App.attachments.isImporting()).toBe(false);
  });

  it("allows removing a Drive file during the last read and immediately frees its slot", async () => {
    const ctx = boot();
    const { attachments } = ctx.window.App;
    const origin = { source: "google_drive" };
    attachments.addRemote({ name: "plan.txt", mime: "text/plain", origin },
      () => new ctx.window.File(["plan"], "plan.txt", { type: "text/plain" }));
    await settle();
    expect(ctx.readers).toHaveLength(1);
    expect(attachments.hasDriveFiles()).toBe(true);
    expect(attachments.removeDriveFiles()).toBe(1);
    expect(attachments.isImporting()).toBe(false);
    await pick(ctx, "one.txt", "two.txt");
    await finish(ctx, ctx.readers[0]);
    expect(names(ctx)).toEqual(["one.txt", "two.txt"]);
    for (const reader of ctx.readers.slice(1)) await finish(ctx, reader);
    expect(names(ctx)).toEqual(["one.txt", "two.txt"]);
  });

  it("continues an import across repeated confirmations of the same account", async () => {
    const ctx = boot();
    const { attachments } = ctx.window.App;
    const download = Promise.withResolvers();
    const confirm = () => ctx.window.dispatchEvent(new ctx.window.CustomEvent("consensio:auth-state", { detail: { uid: "uid-a" } }));
    attachments.addRemote({ name: "plan.txt", mime: "text/plain" }, () => download.promise);
    confirm();
    download.resolve(new ctx.window.File(["plan"], "plan.txt", { type: "text/plain" }));
    await settle();
    confirm();
    expect(attachments.isImporting()).toBe(true);
    await finish(ctx, ctx.readers[0]);
    expect(ctx.window.pendingAttachments).toMatchObject([{ name: "plan.txt", data: "b2xk" }]);
    expect(attachments.isImporting()).toBe(false);
  });

  it.each(["failure", "unsupported"])("releases the remote slot after %s", async reason => {
    const ctx = boot();
    const { attachments } = ctx.window.App;
    attachments.addRemote({ name: "plan.txt", mime: "text/plain" }, () => reason === "failure"
      ? new ctx.window.File(["plan"], "plan.txt", { type: "text/plain" })
      : new ctx.window.File(["bad"], "plan.abc", { type: "application/abc" }));
    await settle();
    if (reason === "failure") {
      ctx.readers[0].onerror();
      await settle();
    }
    expect(names(ctx)).toEqual([]);
    expect(attachments.isImporting()).toBe(false);
  });

  it("brings a late import to its own draft while another one is in the composer", async () => {
    const ctx = boot();
    const { attachments } = ctx.window.App;
    await pick(ctx, "draft-a.txt");
    expect(attachments.isImporting()).toBe(true);

    const put = attachments.exchange(null);
    expect(attachments.isImporting()).toBe(false);
    await finish(ctx, ctx.readers[0]);
    expect(names(ctx)).toEqual([]);

    expect(attachments.exchange(put)).toBeNull();
    expect(names(ctx)).toEqual(["draft-a.txt"]);
    expect(attachments.isImporting()).toBe(false);
  });

  it("has a late import kept with its draft for a reload, though the field shows nothing of it", async () => {
    const ctx = boot();
    const { attachments } = ctx.window.App;
    await pick(ctx, "draft-a.txt");
    const put = attachments.exchange(null);
    const saved = [], visible = [];
    ctx.window.App.chatList = { draftsChanged: () => visible.push(put.files.map(file => file.name)) };
    ctx.window.App.draftFiles = { save: () => saved.push(put.files.map(file => file.name)) };
    await finish(ctx, ctx.readers[0]);
    expect(saved).toEqual([["draft-a.txt"]]);
    expect(visible).toEqual([["draft-a.txt"]]);
    expect(names(ctx)).toEqual([]);
  });

  it("still waits for a file that is being read when its draft comes back", async () => {
    const ctx = boot();
    const { attachments } = ctx.window.App;
    await pick(ctx, "draft-a.txt");
    attachments.exchange(attachments.exchange(null));
    expect(attachments.isImporting()).toBe(true);
    await finish(ctx, ctx.readers[0]);
    expect(names(ctx)).toEqual(["draft-a.txt"]);
    expect(attachments.isImporting()).toBe(false);
  });

  it("keeps the draft's files when a saved chat is drawn", async () => {
    // The files of its last question belong to that question in the thread.
    const ctx = boot();
    await pick(ctx, "shot.txt", "notes.txt");
    await finish(ctx, ctx.readers[0]);

    ctx.window.showBookmarkAttachments([]);
    expect(ctx.window.App.attachments.isImporting()).toBe(true);
    await finish(ctx, ctx.readers[1]);

    expect(names(ctx)).toEqual(["shot.txt", "notes.txt"]);
  });

  it("drops a late import after the draft was handed to a sent message", async () => {
    const ctx = boot();
    await pick(ctx, "draft-a.txt");
    ctx.window.App.attachments.detachForMessage();
    await finish(ctx, ctx.readers[0]);
    expect(names(ctx)).toEqual([]);
  });

  it("drops a late import after an account change", async () => {
    const ctx = boot();
    await pick(ctx, "draft-a.txt");
    ctx.window.dispatchEvent(new ctx.window.CustomEvent("consensio:auth-state", { detail: { uid: "uid-b" } }));
    await finish(ctx, ctx.readers[0]);
    expect(names(ctx)).toEqual([]);
  });

  it("a stale import neither blocks nor leaks into the next draft's limit", async () => {
    const ctx = boot();
    // Two files is the per-question limit. The old draft's pending reads must
    // not count against the new draft once it was cleared.
    await pick(ctx, "a1.txt", "a2.txt");
    ctx.window.App.attachments.detachForMessage();
    await pick(ctx, "b1.txt", "b2.txt");
    expect(ctx.readers).toHaveLength(4);

    // Old reads finish in between the new ones.
    await finish(ctx, ctx.readers[0]);
    await finish(ctx, ctx.readers[2]);
    await finish(ctx, ctx.readers[1]);
    await finish(ctx, ctx.readers[3]);

    expect(names(ctx)).toEqual(["b1.txt", "b2.txt"]);
    expect(ctx.window.App.attachments.isImporting()).toBe(false);
  });

  it("keeps order and completes a normal multi-file import", async () => {
    const ctx = boot();
    await pick(ctx, "one.txt", "two.txt");
    for (const reader of ctx.readers) await finish(ctx, reader);
    expect(names(ctx)).toEqual(["one.txt", "two.txt"]);
  });
});

describe("the order of the picked files", () => {
  function noticed(ctx) {
    const said = [];
    ctx.window.App.composerNotice = { show: message => said.push(message), clear() {} };
    return said;
  }
  const chips = ctx => [...ctx.document.querySelectorAll("#attachmentBar .attachment-chip")]
    .map(chip => [chip.querySelector(".attachment-chip-name").textContent, chip.classList.contains("is-loading")]);
  async function fail(reader) {
    reader.onerror();
    await settle();
  }

  it("keeps each file's place when the first one takes longest", async () => {
    const ctx = boot();
    await pick(ctx, "1.txt", "2.txt");
    expect(chips(ctx)).toEqual([["1.txt", true], ["2.txt", true]]);
    await finish(ctx, ctx.readers[1]);
    expect(chips(ctx)).toEqual([["1.txt", true], ["2.txt", false]]);
    expect(ctx.window.getAttachmentsPayload().map(file => file.name)).toEqual(["2.txt"]);
    expect(ctx.window.App.attachments.isImporting()).toBe(true);
    await finish(ctx, ctx.readers[0]);
    expect(chips(ctx)).toEqual([["1.txt", false], ["2.txt", false]]);
    expect(ctx.window.getAttachmentsPayload().map(file => file.name)).toEqual(["1.txt", "2.txt"]);
  });

  it("keeps the order over separate selections and a remote file", async () => {
    const ctx = boot();
    const download = Promise.withResolvers();
    ctx.window.App.attachments.addRemote({ name: "1.txt", mime: "text/plain" }, () => download.promise);
    await pick(ctx, "2.txt");
    await finish(ctx, ctx.readers[0]);
    download.resolve(new ctx.window.File(["1"], "1.txt", { type: "text/plain" }));
    await settle();
    await finish(ctx, ctx.readers[1]);
    expect(chips(ctx)).toEqual([["1.txt", false], ["2.txt", false]]);
  });

  it("keeps the order in the iPhone app's selection", async () => {
    const picked = Promise.withResolvers();
    const ctx = boot({ can: () => true, pickFiles: () => picked.promise });
    ctx.document.getElementById("attachUploadOption").click();
    picked.resolve(["1.txt", "2.txt"].map(name => new ctx.window.File([name], name, { type: "text/plain" })));
    await settle();
    await finish(ctx, ctx.readers[1]);
    await finish(ctx, ctx.readers[0]);
    expect(names(ctx)).toEqual(["1.txt", "2.txt"]);
  });

  it("keeps the order across a change of chat between the two reads", async () => {
    const ctx = boot();
    const { attachments } = ctx.window.App;
    await pick(ctx, "1.txt", "2.txt");
    const put = attachments.exchange(null);
    await finish(ctx, ctx.readers[1]);
    expect(names(ctx)).toEqual([]);
    attachments.exchange(put);
    expect(chips(ctx)).toEqual([["1.txt", true], ["2.txt", false]]);
    await finish(ctx, ctx.readers[0]);
    expect(chips(ctx)).toEqual([["1.txt", false], ["2.txt", false]]);
  });

  it("takes a file out while it is read and gives its place to the next one", async () => {
    const ctx = boot();
    await pick(ctx, "1.txt", "2.txt");
    ctx.document.querySelector(".attachment-chip-remove").click();
    await pick(ctx, "3.txt");
    await finish(ctx, ctx.readers[0]);
    expect(chips(ctx)).toEqual([["2.txt", true], ["3.txt", true]]);
    await finish(ctx, ctx.readers[2]);
    await finish(ctx, ctx.readers[1]);
    expect(names(ctx)).toEqual(["2.txt", "3.txt"]);
  });

  it("keeps the first five files and explains which one did not fit", async () => {
    const ctx = boot(undefined, false, 5);
    const said = noticed(ctx);
    await pick(ctx, "1.txt", "2.txt", "3.txt", "4.txt", "5.txt", "6.txt");
    expect(names(ctx)).toEqual(["1.txt", "2.txt", "3.txt", "4.txt", "5.txt"]);
    expect(said).toEqual(["5 of 6 files added. Missing: 6.txt. You can attach up to 5 files per question."]);
  });

  it("names the file over the limit and keeps the limit", async () => {
    const ctx = boot();
    const said = noticed(ctx);
    await pick(ctx, "1.txt", "2.txt", "3.txt");
    expect(names(ctx)).toEqual(["1.txt", "2.txt"]);
    expect(said).toEqual(["2 of 3 files added. Missing: 3.txt. You can attach up to 2 files per question."]);
    await pick(ctx, "4.txt");
    expect(said.at(-1)).toBe("“4.txt” was not added. You can attach up to 2 files per question.");
  });

  it("tells files of one name apart and does not list a whole folder", async () => {
    const ctx = boot();
    const said = noticed(ctx);
    await pick(ctx, "photo.txt", "photo.txt", "photo.txt", "b.txt", "c.txt", "d.txt", "e.txt");
    expect(said).toEqual(["2 of 7 files added. Missing: photo.txt (file 3), b.txt, c.txt and 2 more. You can attach up to 2 files per question."]);
  });

  it("releases an aborted read without blocking Send or losing the other file", async () => {
    const ctx = boot();
    const said = noticed(ctx);
    await pick(ctx, "1.txt", "2.txt");
    ctx.readers[0].onabort?.();
    await finish(ctx, ctx.readers[1]);
    expect(ctx.window.App.attachments.isImporting()).toBe(false);
    expect(names(ctx)).toEqual(["2.txt"]);
    expect(said.at(-1)).toContain("“1.txt” could not be read");
  });

  it("names a file that cannot be read together with the one over the limit", async () => {
    const ctx = boot();
    const said = noticed(ctx);
    await pick(ctx, "1.txt", "2.txt", "3.txt");
    await finish(ctx, ctx.readers[1]);
    await fail(ctx.readers[0]);
    expect(names(ctx)).toEqual(["2.txt"]);
    expect(said.at(-1)).toBe("1 of 3 files added. Missing: 1.txt, 3.txt. "
      + "“1.txt” could not be read. Please try again. You can attach up to 2 files per question.");
    expect(ctx.window.App.attachments.isImporting()).toBe(false);
  });

  it("distinguishes an empty file from a failed read and leaves its place free", async () => {
    const ctx = boot();
    const said = noticed(ctx);
    ctx.window.App.attachments.add(["", "1", "2"].map((text, index) =>
      new ctx.window.File([text], `${index}.txt`, { type: "text/plain" })), "drop");
    expect(names(ctx)).toEqual(["1.txt", "2.txt"]);
    expect(said).toEqual(["2 of 3 files added. “0.txt” is empty."]);
  });

  it("identifies which of two identically named files is empty", () => {
    const ctx = boot();
    const said = noticed(ctx);
    const file = value => new ctx.window.File([value], "photo.txt", { type: "text/plain" });
    ctx.window.App.attachments.add([file("one"), file("")], "drop");
    expect(said).toEqual(["1 of 2 files added. “photo.txt (file 2)” is empty."]);
    ctx.window.App.attachments.add([file("")], "drop");
    expect(said.at(-1)).toBe("“photo.txt” is empty.");
    ctx.window.App.attachments.add([file(""), file("")], "drop");
    expect(said.at(-1)).toContain("2 files are empty.");
  });

  it("says what is missing in the chat it is missing from", async () => {
    const ctx = boot();
    const said = noticed(ctx);
    const { attachments } = ctx.window.App;
    await pick(ctx, "1.txt", "2.txt");
    const put = attachments.exchange(null);
    await fail(ctx.readers[0]);
    expect(said).toEqual([]);
    const other = attachments.exchange(put);
    await settle();
    expect(said).toEqual(["1 of 2 files added. “1.txt” could not be read. Please try again."]);
    attachments.exchange(attachments.exchange(other));
    await settle();
    expect(said).toHaveLength(1);
  });

  it("says nothing of a failed read after an account change", async () => {
    const ctx = boot();
    const said = noticed(ctx);
    await pick(ctx, "1.txt");
    ctx.window.dispatchEvent(new ctx.window.CustomEvent("consensio:auth-state", { detail: { uid: "uid-b" } }));
    await fail(ctx.readers[0]);
    expect(said).toEqual([]);
  });
});

describe("files selected before sign-in finishes", () => {
  function signedIn(uid = "a", native) {
    const ctx = boot(native, true);
    const { window } = ctx;
    const { authState, runRegistry, attachments } = window.App;
    function identify(id, clear = true) {
      window.auth.currentUser = id ? { uid: id, emailVerified: true } : null;
      authState.setIdentity(id);
      if (clear) runRegistry.clearAll("auth_reset");
    }
    identify(uid, false);
    authState.publish(uid);
    return { ...ctx, identify, confirm: () => authState.publish(authState.uid), attachments };
  }

  it.each(["a", null])("keeps the incoming user's read when signing in from %s", async previous => {
    const ctx = signedIn(previous);
    ctx.identify("b", Boolean(previous));
    await pick(ctx, "b.txt");
    expect(ctx.attachments.isImporting()).toBe(true);
    ctx.confirm();
    expect(ctx.attachments.isImporting()).toBe(true);
    await finish(ctx, ctx.readers[0]);
    expect(names(ctx)).toEqual(["b.txt"]);
    expect(ctx.attachments.isImporting()).toBe(false);
  });

  it("keeps a download through confirmation and still respects its removal", async () => {
    const ctx = signedIn();
    ctx.identify("b");
    const result = Promise.withResolvers();
    for (const name of ["gone.txt", "stay.txt"]) {
      ctx.attachments.addRemote({ name, mime: "text/plain" }, () => result.promise);
    }
    ctx.confirm();
    expect(names(ctx)).toEqual(["gone.txt", "stay.txt"]);
    ctx.document.querySelector(".attachment-chip-remove").click();
    result.resolve(new ctx.window.File(["B"], "stay.txt", { type: "text/plain" }));
    await settle();
    expect(ctx.readers).toHaveLength(1);
    await finish(ctx, ctx.readers[0]);
    expect(names(ctx)).toEqual(["stay.txt"]);
  });

  it.each(["b", null])("revokes a previous read across a → %s → a before publication", async middle => {
    const ctx = signedIn();
    await pick(ctx, "old.txt");
    const detached = ctx.attachments.exchange(null);
    ctx.identify(middle);
    ctx.identify("a");
    await pick(ctx, "new.txt");
    ctx.confirm();
    await finish(ctx, ctx.readers[0]);
    expect(detached.files).toEqual([]);
    expect(ctx.attachments.isImporting()).toBe(true);
    await finish(ctx, ctx.readers[1]);
    expect(names(ctx)).toEqual(["new.txt"]);
  });

  it.each(["native", "browser"])("rejects a detached %s picker after a return to the same UID", async source => {
    const result = Promise.withResolvers();
    const ctx = signedIn("a", source === "native" ? { can: () => true, pickFiles: () => result.promise } : undefined);
    ctx.document.getElementById("attachUploadOption").click();
    ctx.attachments.exchange(null);
    ctx.identify("b");
    ctx.identify("a");
    if (source === "browser") await pick(ctx, "old.txt");
    else {
      result.resolve([new ctx.window.File(["A"], "old.txt", { type: "text/plain" })]);
      await settle();
    }
    expect(ctx.readers).toHaveLength(0);
    expect(names(ctx)).toEqual([]);
  });

  it("rejects a late read when the provider changes generation without publication", async () => {
    const ctx = signedIn();
    await pick(ctx, "old.txt");
    ctx.identify("b", false);
    ctx.identify("a", false);
    await finish(ctx, ctx.readers[0]);
    expect(names(ctx)).toEqual([]);
    expect(ctx.attachments.isImporting()).toBe(false);
  });

  it.each(["guest", "unverified", "unavailable"])("rejects completion without confirmation when %s", async reason => {
    const ctx = signedIn();
    ctx.identify("b");
    await pick(ctx, "pending.txt");
    if (reason === "guest") ctx.window.auth.currentUser = null;
    if (reason === "unverified") ctx.window.auth.currentUser.emailVerified = false;
    if (reason === "unavailable") ctx.document.documentElement.dataset.authUnavailable = "true";
    await finish(ctx, ctx.readers[0]);
    expect(names(ctx)).toEqual([]);
    expect(ctx.attachments.isImporting()).toBe(false);
  });

  it("discards the pending import on auth failure without blocking a new read", async () => {
    const ctx = signedIn();
    ctx.identify("b");
    await pick(ctx, "failed.txt");
    ctx.window.dispatchEvent(new ctx.window.Event("consensio:auth-unavailable"));
    expect(ctx.attachments.isImporting()).toBe(false);
    ctx.confirm();
    await pick(ctx, "retry.txt");
    await finish(ctx, ctx.readers[0]);
    await finish(ctx, ctx.readers[1]);
    expect(names(ctx)).toEqual(["retry.txt"]);
  });
});
