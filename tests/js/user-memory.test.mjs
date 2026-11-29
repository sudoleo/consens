/**
 * user-memory.js -- der Schalter "Use my memory".
 *
 * Der Server antwortet mit dem gespeicherten Profil INKLUSIVE seiner
 * schema_version, und PUT /api/my/memory verbietet unbekannte Felder. Wer die
 * Antwort ungefiltert zurueckschickt, bekommt 422 -- und der Schalter sprang
 * genau deshalb in seine alte Stellung zurueck. Diese Tests halten fest, dass
 * der Body nur die Felder der Schnittstelle enthaelt.
 */

import { beforeEach, describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const SETTINGS = `
  <section id="memorySettingsSection">
    <label for="memoryEnabledSwitch"><input type="checkbox" id="memoryEnabledSwitch"></label>
    <textarea id="memoryRoleInput" maxlength="250"></textarea>
    <textarea id="memoryFocusInput" maxlength="250"></textarea>
    <textarea id="memoryStyleInput" maxlength="250"></textarea>
    <textarea id="memoryConstraintsInput" maxlength="250"></textarea>
    <textarea id="memoryNotesInput" maxlength="800"></textarea>
    <button id="saveMemoryBtn" type="button">Save memory</button>
    <button id="clearMemoryBtn" type="button">Clear</button>
    <p id="memoryStatus"></p>
  </section>
  <button id="editSystemPromptBtn" type="button">Settings</button>
`;

// Was der Server tatsaechlich liefert: sanitize_profile() setzt schema_version.
function storedProfile(enabled) {
  return {
    schema_version: 2,
    enabled,
    role: "Anaesthetist",
    focus: "",
    style: "",
    constraints: "",
    notes: "A note the user maintains."
  };
}

function boot() {
  const calls = [];
  const { window, document } = loadScripts(["static/js/user-memory.js"], {
    body: SETTINGS,
    before(win) {
      win.auth = { currentUser: { uid: "uid-1", getIdToken: async () => "token" } };
      win.fetch = async (url, options = {}) => {
        const body = options.body ? JSON.parse(options.body) : null;
        calls.push({ url, method: options.method, body });
        // Der Server spiegelt nur bekannte Felder zurueck; unbekannte lehnt er
        // mit 422 ab. Genau dieses Verhalten bildet der Stub nach.
        if (options.method === "PUT") {
          const unknown = Object.keys(body).filter(
            key => !["enabled", "auto_memory", "role", "focus", "style", "constraints", "notes", "expected_revision"].includes(key)
          );
          if (unknown.length) {
            return {
              ok: false,
              status: 422,
              json: async () => ({
                detail: unknown.map(key => ({ type: "extra_forbidden", loc: ["body", key] }))
              })
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ memory: storedProfile(body.enabled), revision: body.expected_revision + 1, limits: { notes_chars: 800 } })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ memory: storedProfile(true), revision: 4, limits: { notes_chars: 800 } })
        };
      };
    }
  });
  return { window, document, calls };
}

async function settle() {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe("memory switch", () => {
  let ctx;
  beforeEach(async () => {
    ctx = boot();
    // jsdom steht beim Einfuegen der Skripte noch auf readyState "loading";
    // das Modul bindet sich erst mit DOMContentLoaded, genau wie im Browser.
    ctx.document.dispatchEvent(new ctx.window.Event("DOMContentLoaded"));
    ctx.document.getElementById("editSystemPromptBtn").click();
    await settle();
  });

  it("loads the stored profile into the form", () => {
    expect(ctx.document.getElementById("memoryEnabledSwitch").checked).toBe(true);
    expect(ctx.document.getElementById("memoryRoleInput").value).toBe("Anaesthetist");
  });

  it("turns memory off and stays off", async () => {
    const box = ctx.document.getElementById("memoryEnabledSwitch");
    box.checked = false;
    box.dispatchEvent(new ctx.window.Event("change"));
    await settle();

    const put = ctx.calls.find(call => call.method === "PUT");
    expect(put).toBeTruthy();
    expect(put.body.enabled).toBe(false);
    expect(Object.keys(put.body).sort()).toEqual(
      ["auto_memory", "constraints", "enabled", "expected_revision", "focus", "notes", "role", "style"]
    );
    // The switch writes against the revision it loaded (compare-and-swap).
    expect(put.body.expected_revision).toBe(4);
    expect(box.checked).toBe(false);
  });

  it("keeps the saved text when only the switch is written", async () => {
    const box = ctx.document.getElementById("memoryEnabledSwitch");
    box.checked = false;
    box.dispatchEvent(new ctx.window.Event("change"));
    await settle();

    const put = ctx.calls.find(call => call.method === "PUT");
    expect(put.body.role).toBe("Anaesthetist");
    expect(put.body.notes).toBe("A note the user maintains.");
  });
});

// The first read failed: what the reader types could only be refused (the
// server takes no Save without the revision it was written on), and the
// reload that message asked for threw the typing away.
describe("a Memory that could not be read", () => {
  function bootFailing() {
    const state = { fail: true, calls: [] };
    const { window, document } = loadScripts(["static/js/user-memory.js"], {
      body: SETTINGS,
      before(win) {
        win.auth = { currentUser: { uid: "uid-1", getIdToken: async () => "token" } };
        win.fetch = async (url, options = {}) => {
          state.calls.push(options.method || "GET");
          if (state.fail) {
            return { ok: false, status: 503, json: async () => ({ error: "Memory is temporarily unavailable." }) };
          }
          return { ok: true, status: 200, json: async () => ({ memory: storedProfile(true), revision: 4, limits: { notes_chars: 800 } }) };
        };
      }
    });
    document.dispatchEvent(new window.Event("DOMContentLoaded"));
    return { window, document, state };
  }

  it("keeps the fields and switches closed and offers another read", async () => {
    const ctx = bootFailing();
    ctx.document.getElementById("editSystemPromptBtn").click();
    await settle();

    const status = ctx.document.getElementById("memoryStatus");
    expect(status.textContent).toContain("Memory is temporarily unavailable.");
    expect(ctx.document.getElementById("memoryRoleInput").disabled).toBe(true);
    expect(ctx.document.getElementById("saveMemoryBtn").disabled).toBe(true);
    expect(ctx.document.getElementById("memoryEnabledSwitch").disabled).toBe(true);

    ctx.state.fail = false;
    status.querySelector('[data-memory-retry="load"]').click();
    await settle();

    expect(ctx.document.getElementById("memoryRoleInput").disabled).toBe(false);
    expect(ctx.document.getElementById("memoryRoleInput").value).toBe("Anaesthetist");
    expect(status.textContent).toBe("");
    expect(ctx.state.calls).not.toContain("PUT");
  });

  it("leaves the switch as it was when its read fails", async () => {
    const ctx = bootFailing();
    const box = ctx.document.getElementById("memoryEnabledSwitch");
    box.checked = false;
    box.dispatchEvent(new ctx.window.Event("change"));
    for (let i = 0; i < 5; i += 1) await new Promise(resolve => setTimeout(resolve, 0));

    expect(ctx.state.calls).toEqual(["GET"]);
    expect(box.checked).toBe(true);
  });
});

/**
 * A stale editor (second tab, or Memory changed by Remember/Correct)
 * gets 409 from the server. The draft must survive, and the user chooses
 * between loading the newer Memory and keeping the draft deliberately.
 */
describe("memory save conflicts", () => {
  function bootWithServer({ flat = false } = {}) {
    const server = { revision: 4, profile: storedProfile(true), puts: [] };
    const { window, document } = loadScripts(["static/js/user-memory.js"], {
      body: SETTINGS,
      before(win) {
        win.auth = { currentUser: { uid: "uid-1", getIdToken: async () => "token" } };
        win.fetch = async (url, options = {}) => {
          if (options.method === "PUT") {
            const body = JSON.parse(options.body);
            server.puts.push(body);
            if (body.expected_revision !== server.revision) {
              return {
                ok: false,
                status: 409,
                // Production envelope: main.py lays the detail flat; older
                // servers nested it under "error".
                json: async () => (flat ? {
                  error: "Memory changed in another tab or through Remember/Correct memory. Your draft was not saved.",
                  code: "revision_conflict",
                  error_code: "revision_conflict",
                  revision: server.revision
                } : {
                  error: {
                    error_code: "revision_conflict",
                    message: "Memory changed in another tab or through Remember/Correct memory. Your draft was not saved.",
                    revision: server.revision
                  }
                })
              };
            }
            const { expected_revision: _ignored, ...fields } = body;
            server.revision += 1;
            server.profile = { schema_version: 2, ...fields };
            return { ok: true, status: 200, json: async () => ({ memory: server.profile, revision: server.revision }) };
          }
          return { ok: true, status: 200, json: async () => ({ memory: server.profile, revision: server.revision }) };
        };
      }
    });
    document.dispatchEvent(new window.Event("DOMContentLoaded"));
    return { window, document, server };
  }

  async function openSettings(ctx) {
    ctx.document.getElementById("editSystemPromptBtn").click();
    await settle();
  }

  function type(ctx, id, value) {
    const input = ctx.document.getElementById(id);
    input.value = value;
    input.dispatchEvent(new ctx.window.Event("input"));
  }

  it("keeps the draft and offers reload when another writer won", async () => {
    const ctx = bootWithServer();
    await openSettings(ctx);
    // Another tab (or an AI edit) saves first.
    ctx.server.revision = 5;
    ctx.server.profile = { ...storedProfile(true), role: "Newer from tab two" };

    type(ctx, "memoryRoleInput", "My unsaved draft");
    ctx.document.getElementById("saveMemoryBtn").click();
    await settle();

    expect(ctx.server.puts[0].expected_revision).toBe(4);
    expect(ctx.server.profile.role).toBe("Newer from tab two");
    expect(ctx.document.getElementById("memoryRoleInput").value).toBe("My unsaved draft");
    const status = ctx.document.getElementById("memoryStatus");
    expect(status.dataset.tone).toBe("error");
    expect(status.querySelector("[data-memory-conflict='reload']")).toBeTruthy();

    status.querySelector("[data-memory-conflict='reload']").click();
    await settle();
    expect(ctx.document.getElementById("memoryRoleInput").value).toBe("Newer from tab two");
  });

  it("can deliberately overwrite the newer Memory with the kept draft", async () => {
    const ctx = bootWithServer();
    await openSettings(ctx);
    ctx.server.revision = 5;
    type(ctx, "memoryRoleInput", "My unsaved draft");
    ctx.document.getElementById("saveMemoryBtn").click();
    await settle();

    ctx.document.querySelector("[data-memory-conflict='keep']").click();
    ctx.document.getElementById("saveMemoryBtn").click();
    await settle();

    expect(ctx.server.puts.map(put => put.expected_revision)).toEqual([4, 5]);
    expect(ctx.server.profile.role).toBe("My unsaved draft");
  });

  // "Keep my draft" moved the revision for everything,
  // so a switch afterwards sent the OLD saved texts with the NEW revision and
  // silently replaced the newer Memory, and the draft was never saved.
  it("lets only Save use the kept draft's revision, never a switch", async () => {
    const ctx = bootWithServer();
    await openSettings(ctx);
    ctx.server.revision = 5;
    ctx.server.profile = { ...storedProfile(true), role: "Newer from tab two" };
    type(ctx, "memoryRoleInput", "My unsaved draft");
    ctx.document.getElementById("saveMemoryBtn").click();
    await settle();
    ctx.document.querySelector("[data-memory-conflict='keep']").click();

    const box = ctx.document.getElementById("memoryEnabledSwitch");
    box.checked = false;
    box.dispatchEvent(new ctx.window.Event("change"));
    await settle();
    // The switch writes against what it loaded: refused, nothing replaced.
    expect(ctx.server.puts.map(put => put.expected_revision)).toEqual([4, 4]);
    expect(ctx.server.profile.role).toBe("Newer from tab two");
    expect(ctx.document.getElementById("memoryRoleInput").value).toBe("My unsaved draft");
  });

  it("keeps the newer revision from the flat error shape too", async () => {
    const ctx = bootWithServer({ flat: true });
    await openSettings(ctx);
    ctx.server.revision = 5;
    type(ctx, "memoryRoleInput", "My unsaved draft");
    ctx.document.getElementById("saveMemoryBtn").click();
    await settle();

    const status = ctx.document.getElementById("memoryStatus");
    expect(status.textContent).toContain("Memory changed in another tab");
    ctx.document.querySelector("[data-memory-conflict='keep']").click();
    ctx.document.getElementById("saveMemoryBtn").click();
    await settle();

    expect(ctx.server.puts.map(put => put.expected_revision)).toEqual([4, 5]);
    expect(ctx.server.profile.role).toBe("My unsaved draft");
  });

  it("an AI edit reload does not wipe an unsaved settings draft", async () => {
    const ctx = bootWithServer();
    await openSettings(ctx);
    type(ctx, "memoryNotesInput", "Half-typed note");
    ctx.server.revision = 5;

    await ctx.window.App.userMemory.load(true, { keepDraft: true });

    expect(ctx.document.getElementById("memoryNotesInput").value).toBe("Half-typed note");
    ctx.document.getElementById("saveMemoryBtn").click();
    await settle();
    expect(ctx.server.puts[0].expected_revision).toBe(4);
    expect(ctx.document.getElementById("memoryStatus").querySelector("[data-memory-conflict]")).toBeTruthy();
  });
});

/**
 * The daily review (memory_review.py) tidies the memory from the chats.
 * Nothing of it shows in a chat; Settings names its latest change for a
 * week in one line, with one Undo for all of it.
 */
describe("daily tidy-up line", () => {
  const ITEMS = `
    <p id="memoryReviewLine" hidden></p>
    <ul id="memoryItemsList"></ul>
    <p id="memoryItemsEmpty"></p>
    <span id="memoryItemsCount"></span>
    <span id="memoryItemsStatus"></span>
  `;

  function bootWithReview(review) {
    const calls = [];
    let current = review;
    const { window, document } = loadScripts(["static/js/user-memory.js"], {
      body: SETTINGS + ITEMS,
      before(win) {
        win.auth = { currentUser: { uid: "uid-1", getIdToken: async () => "token" } };
        win.fetch = async (url, options = {}) => {
          calls.push({ url, method: options.method || "GET" });
          if (String(url).includes("/undo")) current = { ...current, undone: true };
          return {
            ok: true,
            status: 200,
            json: async () => ({
              memory: storedProfile(true), revision: 4, limits: { notes_chars: 800, items: 100, item_chars: 300 },
              items: [{ id: "m000001", text: "Lives in Hannover.", origin: "agent", created_at: null, updated_at: null }],
              items_revision: 2, last_review: current
            })
          };
        };
      }
    });
    return { window, document, calls };
  }

  async function open(ctx) {
    ctx.document.dispatchEvent(new ctx.window.Event("DOMContentLoaded"));
    ctx.document.getElementById("editSystemPromptBtn").click();
    await settle();
  }

  it("names the latest review and undoes it in one step", async () => {
    const ctx = bootWithReview({ change_id: "0123456789abcdef", at: new Date().toISOString(),
                                 added: 2, updated: 0, deleted: 1, undone: false });
    await open(ctx);
    const line = ctx.document.getElementById("memoryReviewLine");
    expect(line.hidden).toBe(false);
    const parts = [...line.querySelectorAll("span")].map(span => span.textContent);
    expect(parts[0]).toMatch(/^Last tidy-up from your chats: /);
    expect(parts.slice(1)).toEqual(["2 added", "1 removed"]);
    line.querySelector("button").click();
    await settle();
    await settle();
    expect(ctx.calls.some(call => call.method === "POST" && call.url.endsWith("/changes/0123456789abcdef/undo")))
      .toBe(true);
    expect(line.hidden).toBe(true);
    expect(ctx.document.getElementById("memoryItemsStatus").textContent).toBe("Tidy-up undone.");
  });

  it("stays away when there was none, nothing changed or it is older than a week", async () => {
    for (const review of [
      null,
      { change_id: "0123456789abcdef", at: new Date().toISOString(), added: 0, updated: 0, deleted: 0, undone: false },
      { change_id: "0123456789abcdef", at: new Date(Date.now() - 8 * 86400000).toISOString(),
        added: 1, updated: 0, deleted: 0, undone: false },
    ]) {
      const ctx = bootWithReview(review);
      await open(ctx);
      expect(ctx.document.getElementById("memoryReviewLine").hidden).toBe(true);
    }
  });
});

/**
 * A saved memory being edited in Settings: the list is drawn anew whenever
 * it is read back (an Agent run remembering something, a 409 because one
 * did, another memory added). What the person typed into the open edit is
 * theirs until they save or cancel it.
 */
describe("editing a saved memory", () => {
  const ITEMS = `
    <p id="memoryReviewLine" hidden></p>
    <ul id="memoryItemsList"></ul>
    <p id="memoryItemsEmpty"></p>
    <span id="memoryItemsCount"></span>
    <form id="memoryItemAddForm"><input id="memoryItemInput" maxlength="300"><button id="memoryItemAddBtn">Add</button></form>
    <span id="memoryItemsStatus"></span>
  `;

  // frames: a frame comes after the script's turn, as in a browser (the
  // helper runs requestAnimationFrame at once, before a new field is placed).
  function bootWithItems({ frames = false } = {}) {
    const server = {
      itemsRevision: 2,
      items: [
        { id: "m000001", text: "Lives in Hannover.", origin: "agent", created_at: null, updated_at: null },
        { id: "m000002", text: "Prefers short answers.", origin: "user", created_at: null, updated_at: null },
      ],
      posts: [],
    };
    const listing = () => ({
      memory: storedProfile(true), revision: 4, limits: { notes_chars: 800, items: 100, item_chars: 300 },
      items: server.items.map(item => ({ ...item })), items_revision: server.itemsRevision, last_review: null,
    });
    const { window, document } = loadScripts(["static/js/user-memory.js"], {
      body: SETTINGS + ITEMS,
      before(win) {
        win.auth = { currentUser: { uid: "uid-1", getIdToken: async () => "token" } };
        if (frames) win.requestAnimationFrame = fn => setTimeout(() => fn(0), 0);
        win.fetch = async (url, options = {}) => {
          if (String(url).endsWith("/api/my/memory/items") && options.method === "POST") {
            const body = JSON.parse(options.body);
            server.posts.push(body);
            if (body.expected_revision !== server.itemsRevision) {
              return {
                ok: false, status: 409,
                json: async () => ({ error: "Memory changed in the meantime.", code: "revision_conflict",
                                     error_code: "revision_conflict" })
              };
            }
            for (const change of body.changes) {
              if (change.op === "add") server.items.push({ id: `m00000${server.items.length + 1}`, text: change.text, origin: "user" });
              if (change.op === "update") server.items = server.items.map(item => item.id === change.id ? { ...item, text: change.text } : item);
            }
            server.itemsRevision += 1;
            return { ok: true, status: 200, json: async () => listing() };
          }
          return { ok: true, status: 200, json: async () => listing() };
        };
      }
    });
    document.dispatchEvent(new window.Event("DOMContentLoaded"));
    return { window, document, server };
  }

  async function startEditing(ctx, id, text) {
    ctx.document.getElementById("editSystemPromptBtn").click();
    await settle();
    ctx.document.querySelector(`[data-item-id="${id}"] button`).click();
    const input = editInput(ctx);
    input.value = text;
    input.dispatchEvent(new ctx.window.Event("input"));
  }

  const editInput = ctx => ctx.document.querySelector(".settings-memory-item.is-editing input");

  // A save that meets a conflict reads the list again before it settles.
  async function drain() {
    for (let i = 0; i < 5; i += 1) {
      await settle();
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }

  it("keeps what was typed when an Agent run changes the list meanwhile", async () => {
    const ctx = bootWithItems();
    await startEditing(ctx, "m000001", "Lives in Berlin.");
    ctx.server.items.push({ id: "m000003", text: "Has a dog.", origin: "agent" });
    ctx.server.itemsRevision = 3;

    ctx.window.dispatchEvent(new ctx.window.Event("consensio:memory-changed"));
    await drain();

    expect(ctx.document.querySelectorAll(".settings-memory-item")).toHaveLength(3);
    expect(editInput(ctx).value).toBe("Lives in Berlin.");
  });

  it("keeps what was typed for the next try after a conflict on Save", async () => {
    const ctx = bootWithItems();
    await startEditing(ctx, "m000001", "Lives in Berlin.");
    ctx.server.itemsRevision = 3; // an Agent run wrote in between

    editInput(ctx).nextElementSibling.click(); // Save
    await drain();

    expect(ctx.document.getElementById("memoryItemsStatus").textContent).toMatch(/changed in the meantime/);
    expect(editInput(ctx).value).toBe("Lives in Berlin.");
    editInput(ctx).nextElementSibling.click();
    await drain();
    expect(ctx.server.posts.at(-1)).toEqual({
      changes: [{ op: "update", id: "m000001", text: "Lives in Berlin." }], expected_revision: 3
    });
    expect(ctx.server.items[0].text).toBe("Lives in Berlin.");
    expect(editInput(ctx)).toBeNull();
  });

  it("leaves an open edit alone when another memory is added", async () => {
    const ctx = bootWithItems();
    await startEditing(ctx, "m000001", "Lives in Berlin.");
    ctx.document.getElementById("memoryItemInput").value = "Has a dog.";

    ctx.document.getElementById("memoryItemAddForm").dispatchEvent(new ctx.window.Event("submit", { cancelable: true }));
    await drain();

    expect(ctx.server.items.map(item => item.text)).toContain("Has a dog.");
    expect(editInput(ctx).value).toBe("Lives in Berlin.");
  });

  const frame = () => new Promise(resolve => setTimeout(resolve, 0));

  it("keeps the focus where the reader types when the list is drawn anew", async () => {
    const ctx = bootWithItems({ frames: true });
    await startEditing(ctx, "m000001", "Lives in Berlin.");
    await frame(ctx);
    expect(ctx.document.activeElement).toBe(editInput(ctx));
    const role = ctx.document.getElementById("memoryRoleInput");
    role.focus();

    ctx.window.dispatchEvent(new ctx.window.Event("consensio:memory-changed"));
    await drain();
    await frame(ctx);
    expect(ctx.document.activeElement).toBe(role);

    // Typing in the edit itself: the field drawn in its place takes over,
    // caret and all.
    editInput(ctx).focus();
    editInput(ctx).setSelectionRange(5, 5);
    ctx.window.dispatchEvent(new ctx.window.Event("consensio:memory-changed"));
    await drain();
    await frame(ctx);
    expect(ctx.document.activeElement).toBe(editInput(ctx));
    expect(editInput(ctx).selectionStart).toBe(5);
  });

  it("gives a save the server refused its focus back once, never on a later redraw", async () => {
    const ctx = bootWithItems({ frames: true });
    await startEditing(ctx, "m000001", "Lives in Berlin.");
    await frame(ctx);
    const fetch = ctx.window.fetch;
    ctx.window.fetch = async (url, options = {}) => (options.method === "POST"
      ? { ok: false, status: 503, json: async () => ({ error: "Memory is temporarily unavailable." }) }
      : fetch(url, options));
    ctx.document.activeElement.blur();

    editInput(ctx).nextElementSibling.click(); // Save
    await drain();
    expect(ctx.document.getElementById("memoryItemsStatus").textContent).toBe("Memory is temporarily unavailable.");
    expect(ctx.document.activeElement).toBe(editInput(ctx));

    const role = ctx.document.getElementById("memoryRoleInput");
    role.focus();
    ctx.window.fetch = fetch;
    ctx.window.dispatchEvent(new ctx.window.Event("consensio:memory-changed"));
    await drain();
    await frame(ctx);
    expect(ctx.document.activeElement).toBe(role);
  });

  it("keeps the newer list when an older read answers late", async () => {
    const ctx = bootWithItems();
    ctx.document.getElementById("editSystemPromptBtn").click();
    await drain();
    // Deleted in another tab.
    ctx.server.items = ctx.server.items.slice(0, 1);
    ctx.server.itemsRevision = 3;
    ctx.window.dispatchEvent(new ctx.window.Event("consensio:memory-changed"));
    await drain();
    expect(ctx.document.querySelectorAll(".settings-memory-item")).toHaveLength(1);

    // A read sent before the delete, answering after it.
    const late = {
      memory: storedProfile(true), revision: 4, items_revision: 2, last_review: null,
      items: [{ id: "m000001", text: "Lives in Hannover.", origin: "agent" }, { id: "m000002", text: "Prefers short answers.", origin: "user" }],
    };
    ctx.window.fetch = async () => ({ ok: true, status: 200, json: async () => late });
    ctx.window.dispatchEvent(new ctx.window.Event("consensio:memory-changed"));
    await drain();

    expect(ctx.document.querySelectorAll(".settings-memory-item")).toHaveLength(1);
  });

  it("opens a new edit with the saved text, not an earlier abandoned one", async () => {
    const ctx = bootWithItems();
    await startEditing(ctx, "m000001", "Lives in Berlin.");
    editInput(ctx).parentElement.querySelectorAll("button")[1].click(); // Cancel

    ctx.document.querySelector('[data-item-id="m000001"] button').click();
    expect(editInput(ctx).value).toBe("Lives in Hannover.");
  });
});
