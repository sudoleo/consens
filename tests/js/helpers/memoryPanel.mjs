/**
 * Settings › Memory as the app ships it, for the memory suites: the panel's
 * markup read from templates/index.html (so a test fails when an id or a
 * role it relies on goes), the import and connect sheets, and a small
 * in-memory server with the contract of users.py, memory_import.py and
 * memory_connections.py (one revision for the profile document, one for
 * the list, a change log with `undoable`, a token shown once).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadScripts } from "./appWindow.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const TEMPLATE = readFileSync(path.join(ROOT, "templates/index.html"), "utf8");

function between(start, end) {
  const from = TEMPLATE.indexOf(start);
  const to = TEMPLATE.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error(`template part not found: ${start}`);
  return TEMPLATE.slice(from, to);
}

// Jinja comments are the template's, not the page's.
const strip = html => html.replace(/\{#-?[\s\S]*?-?#\}/g, "");

export const PANEL = strip(between('<section id="memorySettingsSection"', '<section id="connectionsSettingsSection"'));
export const SHEETS = strip(between('<dialog id="memoryImportDialog"', "<!-- Help (native <dialog>)"));

export const MARKUP = `
  <dialog id="systemPromptModal" class="modal" open>
    <div class="settings-layout"><div class="settings-body">${PANEL}</div></div>
  </dialog>
  <button id="editSystemPromptBtn" type="button">Settings</button>
  ${SHEETS}
`;

export const GROUPS = ["role", "focus", "style", "constraints"];

const LIMITS = { items: 100, item_chars: 300, field_chars: 250, notes_chars: 12000, import_chars: 24000 };

export const IMPORTED_FROM = ["chat_assistant", "claude_code", "codex", "notes"];

export function item(id, text, group = null, { origin = "user", days = 1, importedFrom = null } = {}) {
  const stamp = new Date(Date.UTC(2026, 11, 10, 9) - days * 86400000).toISOString();
  return { id, text, group, origin, created_at: stamp, updated_at: stamp,
    ...(importedFrom ? { imported_from: importedFrom } : {}) };
}

/** The nurse of the screenshots, newest of each group first after sorting. */
export function profileItems() {
  return [
    item("m01", "Nurse on a cardiology ward in Hamburg", "role", { days: 9 }),
    item("m02", "Works night shifts, usually three in a row", "role", { origin: "agent", days: 2 }),
    item("m03", "Writing a master’s thesis on sleep and shift work", "focus", { days: 20 }),
    item("m04", "Short answers, conclusion first", "style", { days: 12 }),
    item("m05", "Has a cat called Miso", null, { origin: "agent", days: 0 }),
  ];
}

export function manyItems(count) {
  return Array.from({ length: count }, (_, index) => item(`n${String(index).padStart(2, "0")}`,
    index === 3 ? "Prefers Müller’s straße maps" : `Memory number ${index}`, GROUPS[index % 4], { days: index }));
}

const refusal = (status, code, message, extra = {}) => ({ status, body: { error: message, code, error_code: code, ...extra } });

export class MemoryServer {
  constructor({ items = [], enabled = true, auto = false, fields = {}, notes = "", changes = [],
    connections = [], proposals = null } = {}) {
    this.profile = { schema_version: 2, enabled, auto_memory: auto, role: "", focus: "", style: "", constraints: "",
      notes, ...fields };
    this.revision = 3;
    this.items = items.map(entry => ({ ...entry }));
    this.itemsRevision = 7;
    this.changes = changes;
    this.connections = connections;
    this.proposals = proposals;
    this.lastReview = null;
    this.calls = [];
    this.failNext = {};
    this.hold = {};
    this.counter = 0;
  }

  listing() {
    return { items: this.items.map(entry => ({ ...entry })), items_revision: this.itemsRevision,
      last_review: this.lastReview, groups: GROUPS, limits: LIMITS };
  }

  log(source, ops, extra = {}) {
    this.counter += 1;
    const change = { id: `c${this.counter}`, at: new Date().toISOString(), source, ops, undone: false, undoable: true, ...extra };
    this.changes.unshift(change);
    return change;
  }

  answer(name, method, url, body) {
    const failed = this.failNext[name];
    if (failed) {
      delete this.failNext[name];
      return failed;
    }
    if (name === "memory") {
      if (method === "PUT") {
        if (body.expected_revision !== this.revision) {
          return refusal(409, "revision_conflict", "Memory changed in the meantime.", { revision: this.revision });
        }
        const { expected_revision: _ignored, ...fields } = body;
        this.profile = { ...this.profile, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null)) };
        this.revision += 1;
        return { status: 200, body: { memory: { ...this.profile }, revision: this.revision, limits: LIMITS } };
      }
      return { status: 200, body: { memory: { ...this.profile }, revision: this.revision, ...this.listing() } };
    }
    if (name === "items") {
      if (method === "DELETE") {
        this.items = [];
        this.itemsRevision += 1;
        return { status: 200, body: { status: "success", result: "cleared", ...this.listing() } };
      }
      if (body.expected_revision !== this.itemsRevision) {
        return refusal(409, "revision_conflict", "Memory changed in the meantime.", { revision: this.itemsRevision });
      }
      const ops = [];
      for (const change of body.changes) {
        if (change.op === "add") {
          if (this.items.length >= LIMITS.items) return refusal(409, "memory_full", "Memory is full (100 memories).");
          this.counter += 1;
          const entry = item(`a${this.counter}`, change.text, change.group ?? null, { days: 0 });
          entry.created_at = entry.updated_at = new Date().toISOString();
          this.items.push(entry);
          ops.push({ op: "add", item_id: entry.id, before: null, after: { text: entry.text, group: entry.group } });
        } else {
          const entry = this.items.find(candidate => candidate.id === change.id);
          if (!entry) return refusal(404, "not_found", "This memory no longer exists.");
          const before = { text: entry.text, group: entry.group };
          if (change.op === "delete") {
            this.items = this.items.filter(candidate => candidate !== entry);
            ops.push({ op: "delete", item_id: entry.id, before, after: null });
          } else {
            if (change.text) Object.assign(entry, { text: change.text, origin: "user" });
            if ("group" in change) entry.group = change.group;
            ops.push({ op: "update", item_id: entry.id, before, after: { text: entry.text, group: entry.group } });
          }
        }
      }
      this.itemsRevision += 1;
      const change = this.log("user", ops);
      return { status: 200, body: { status: "success", result: "applied", change_id: change.id, ...this.listing() } };
    }
    if (name === "changes") return { status: 200, body: { changes: this.changes } };
    if (name === "undo") {
      const id = url.split("/").at(-2);
      const change = this.changes.find(candidate => candidate.id === id);
      if (!change) return refusal(404, "not_found", "This memory change is no longer available.");
      if (!change.undoable) return refusal(409, "undo_conflict", "This memory was changed again afterwards.");
      for (const op of [...change.ops].reverse()) {
        const current = this.items.find(candidate => candidate.id === op.item_id);
        if (op.op === "add" && current) this.items = this.items.filter(candidate => candidate !== current);
        if (op.op === "update" && current) Object.assign(current, op.before);
        if (op.op === "delete" && !current) this.items.push(item(op.item_id, op.before.text, op.before.group));
      }
      if (change.note_cleared) {
        this.profile.notes = change.note;
        this.revision += 1;
      }
      Object.assign(change, { undone: true, undoable: false });
      this.itemsRevision += 1;
      return { status: 200, body: { status: "success", result: "undone", ...this.listing() } };
    }
    if (name === "preview") {
      if (body.imported_from !== undefined && (body.source === "note" || !IMPORTED_FROM.includes(body.imported_from))) {
        return refusal(422, "invalid_request", "Send either the text to import or source \"note\".");
      }
      const text = body.source === "note" ? this.profile.notes : body.text || "";
      if (body.source === "note" && !text.trim()) return refusal(422, "no_note", "There is no earlier note to turn into memories.");
      const proposals = this.proposals || text.split("\n").filter(line => line.trim())
        .map(line => ({ text: line.replace(/^[-•*\s]+/, "").trim(), group: null }));
      return { status: 200, body: { status: "success", proposals, skipped: { duplicates: 1, secrets: 2 },
        truncated: false, room: LIMITS.items - this.items.length, items_revision: this.itemsRevision,
        memory_revision: this.revision } };
    }
    if (name === "import") {
      const stale = body.expected_revision !== this.itemsRevision
        || (body.clear_note && body.expected_memory_revision !== this.revision);
      if (stale) {
        return refusal(409, "revision_conflict", "Memory changed in the meantime.",
          { items_revision: this.itemsRevision, memory_revision: this.revision });
      }
      const fresh = body.items.filter(entry => !this.items.some(saved => saved.text === entry.text));
      if (!fresh.length && !body.clear_note) {
        return { status: 200, body: { status: "success", result: "unchanged", change_id: null, ...this.listing() } };
      }
      if (body.imported_from !== undefined && !IMPORTED_FROM.includes(body.imported_from)) {
        return refusal(422, "invalid_request", "Unknown source.");
      }
      const importedFrom = body.imported_from || null;
      const ops = fresh.map(entry => {
        this.counter += 1;
        const saved = item(`i${this.counter}`, entry.text, entry.group ?? null, { origin: "import", days: 0, importedFrom });
        this.items.push(saved);
        return { op: "add", item_id: saved.id, before: null,
          after: { text: saved.text, group: saved.group, ...(importedFrom ? { imported_from: importedFrom } : {}) } };
      });
      const extra = importedFrom ? { imported_from: importedFrom } : {};
      if (body.clear_note) {
        Object.assign(extra, { note_cleared: true, note: this.profile.notes });
        this.profile.notes = "";
        this.revision += 1;
      }
      this.itemsRevision += 1;
      const change = this.log("import", ops, extra);
      return { status: 200, body: { status: "success", result: "applied", change_id: change.id,
        note_cleared: Boolean(body.clear_note), ...this.listing() } };
    }
    if (name === "connections") {
      if (method === "POST") {
        if (this.connections.length >= 10) return refusal(409, "limit_reached", "You can have up to 10 connections. Remove one first.");
        this.counter += 1;
        const connection = { id: `k${this.counter}`, name: body.name, created_at: new Date().toISOString(), last_used_at: null };
        this.connections = [connection, ...this.connections];
        return { status: 201, body: { connection, token: `cns_mem_secret${this.counter}` } };
      }
      return { status: 200, body: { connections: this.connections, limit: 10 } };
    }
    if (name === "connection") {
      const id = url.split("/").at(-1);
      if (!this.connections.some(connection => connection.id === id)) return refusal(404, "not_found", "Gone.");
      this.connections = this.connections.filter(connection => connection.id !== id);
      return { status: 200, body: { status: "success" } };
    }
    return { status: 404, body: { error: "Not found" } };
  }

  route(url, method) {
    const pathOnly = url.replace(/^https?:\/\/[^/]+/, "");
    if (pathOnly === "/api/my/memory") return "memory";
    if (pathOnly === "/api/my/memory/items") return "items";
    if (pathOnly === "/api/my/memory/changes") return "changes";
    if (/^\/api\/my\/memory\/changes\/[^/]+\/undo$/.test(pathOnly)) return "undo";
    if (pathOnly === "/api/my/memory/import/preview") return "preview";
    if (pathOnly === "/api/my/memory/import") return "import";
    if (pathOnly === "/api/my/memory/connections") return "connections";
    if (pathOnly.startsWith("/api/my/memory/connections/")) return "connection";
    return method === "POST" && pathOnly === "/api/my/ai-consent" ? "consent" : "other";
  }

  fetch() {
    return async (url, options = {}) => {
      const method = options.method || "GET";
      const body = options.body ? JSON.parse(options.body) : null;
      const name = this.route(String(url), method);
      this.calls.push({ name, url: String(url), method, body });
      // Answered as the server stood when the request arrived; a held one
      // reaches the page later with what it said then.
      const { status, body: payload } = name === "consent" ? { status: 200, body: {} } : this.answer(name, method, String(url), body);
      if (this.hold[name]) {
        const gate = this.hold[name];
        delete this.hold[name];
        await gate.promise;
        if (options.signal?.aborted) throw Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
      }
      const text = JSON.stringify(payload);
      return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, text: async () => text };
    };
  }

  /** The next request to `name` waits until the returned release() runs. */
  holdNext(name) {
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    this.hold[name] = { promise };
    return release;
  }

  last(name) {
    return this.calls.filter(call => call.name === name).at(-1);
  }
}

export const MEMORY_SCRIPTS = [
  "static/js/app-core.js",
  "static/js/answer-copy.js", "static/js/native-bridge.js", "static/js/motion.js", "static/js/popover.js", "static/js/modal-dialog.js", "static/js/notices.js",
  "static/js/confirm-dialog.js", "static/js/disclosure.js", "static/js/ai-consent.js",
  "static/js/user-memory.js", "static/js/memory-history.js", "static/js/memory-import.js",
  "static/js/memory-connections.js",
];

export async function settle(rounds = 80) {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

/**
 * A signed-in page with the panel; `open: true` opens Settings (the first
 * read). `extra` scripts load after the memory modules.
 */
export async function bootPanel(serverOptions = {}, { open = true, extra = [], body = "", before } = {}) {
  const server = serverOptions instanceof MemoryServer ? serverOptions : new MemoryServer(serverOptions);
  const ctx = loadScripts([...MEMORY_SCRIPTS, ...extra], {
    body: MARKUP + body,
    before(win) {
      win.auth = { currentUser: { uid: "uid-1", getIdToken: async () => "token" } };
      win.fetch = server.fetch();
      win.HTMLDialogElement.prototype.showModal ||= function () { this.open = true; };
      win.HTMLDialogElement.prototype.close ||= function () { this.open = false; this.dispatchEvent(new win.Event("close")); };
      win.Element.prototype.scrollIntoView ||= function () {};
      win.App = win.App || {};
      win.App.trackAppEvent = () => {};
      before?.(win);
    },
  });
  ctx.document.dispatchEvent(new ctx.window.Event("DOMContentLoaded"));
  const result = { ...ctx, server };
  if (open) {
    ctx.document.getElementById("editSystemPromptBtn").click();
    await settle();
  }
  return result;
}

export const $ = (ctx, id) => ctx.document.getElementById(id);
export const rows = ctx => [...ctx.document.querySelectorAll("#memoryItemsList .memory-row:not(.is-leaving)")];
export const rowOf = (ctx, id) => ctx.document.querySelector(`#memoryItemsList .memory-row[data-item-id="${id}"]`);
export const sectionOf = (ctx, group) => ctx.document.querySelector(`#memoryItemsList .memory-group[data-group="${group}"]`);
export const textsOf = (ctx, group) => [...sectionOf(ctx, group).querySelectorAll(".memory-row:not(.is-leaving) .memory-text")]
  .map(node => node.textContent);

export function key(target, name, init = {}) {
  const event = new target.ownerDocument.defaultView.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

export function type(field, value) {
  field.value = value;
  field.dispatchEvent(new field.ownerDocument.defaultView.Event("input", { bubbles: true }));
}

/** The toast on screen (notices.js); `.toast-text` and `.toast-action` inside. */
export function toast(ctx) {
  const all = ctx.document.querySelectorAll("#appToasts .toast");
  return all[all.length - 1] || null;
}

/** Answers the confirm dialog (confirm-dialog.js) that is open. */
export async function answerConfirm(ctx, yes) {
  await settle();
  const dialog = ctx.document.querySelector(".confirm-dialog[open]") || ctx.document.querySelector(".confirm-dialog");
  if (!dialog) throw new Error("no confirm dialog");
  const button = yes ? dialog.querySelector(".confirm-accept") : dialog.querySelector(".confirm-cancel");
  button.click();
  await settle();
  return dialog;
}
