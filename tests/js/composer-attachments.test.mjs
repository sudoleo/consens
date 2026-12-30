import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const contexts = [];
const FILE = { name: "Research notes.txt", mime: "text/plain", size: 42, data: "bm90ZXM=" };
const BODY = `<div class="input-section">
  <div class="chat-input-container"><div id="attachmentBar" data-max-files="2" data-compare-bytes="6291456" hidden></div>
    <textarea id="questionInput"></textarea><button id="attachTrigger"></button>
    <div id="attachMenu" hidden><button id="attachUploadOption"></button></div>
    <input id="attachFileInput" type="file">
  </div>
  <div id="composerTools"><p id="composerModeDescription"></p></div>
  <span id="composerModelIcons"></span>
  <div id="composerModeBar" hidden><p id="composerComparisonStatus"></p></div>
  </div>
  <input id="reasoningToggle" type="checkbox">
  <div id="threadAskAttachments"></div>
  <dialog id="attachmentViewerModal" class="modal"><div class="modal-content"><span id="attachmentViewerTitle"></span><button id="attachmentViewerAdd" hidden></button>
    <span id="attachmentViewerCount" aria-live="polite" hidden></span>
    <div id="attachmentViewerBody"></div><button id="attachmentViewerClose"></button>
    <button id="attachmentViewerPrev" hidden></button><button id="attachmentViewerNext" hidden></button><div id="attachmentViewerStrip" hidden></div></div></dialog>`;

function boot() {
  const ctx = loadScripts(["static/js/native-bridge.js", "static/js/motion.js", "static/js/modal-dialog.js", "static/js/user-settings.js", "static/js/run-mode.js", "static/js/image-zoom.js", "static/js/picture-slides.js", "static/js/attachments.js", "static/js/image-markup.js", "static/js/attachment-viewer.js", "static/js/agent-mode.js"], {
    body: BODY,
    before(window) {
      window.TextEncoder = TextEncoder;
      window.document.body.classList.add("is-hero");
      window.localStorage.setItem("runMode", "consensus");
      window.localStorage.setItem("consensio.settingsReset", "2026-10-12");
      window.App = { modelPrefs: [],
        getModelOptionLabel: () => "", getSelectedModelCount: () => 0,
        initCustomModelPicker: vi.fn(), trackAppEvent: vi.fn(), composer: {expand: vi.fn()} };
      window.URL.createObjectURL = () => "blob:preview";
      window.URL.revokeObjectURL = vi.fn();
    }
  });
  contexts.push(ctx);
  ctx.window.App.renderComposerMode();
  ctx.window.pendingAttachments = [{ ...FILE }];
  ctx.window.renderAttachmentChips();
  return ctx;
}
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

describe("composer attachment tray", () => {
  it("keeps the same tray and focused control above the question on the start screen, in a chat and in any mode", async () => {
    const { window, document } = boot();
    const tray = document.getElementById("attachmentBar");
    const field = document.querySelector(".chat-input-container");
    const preview = tray.querySelector(".attachment-chip-preview");
    expect(tray.parentNode).toBe(field);
    preview.focus();
    document.body.classList.remove("is-hero");
    await Promise.resolve();
    expect(document.getElementById("composerModeBar").hidden).toBe(true);
    expect(tray.parentNode).toBe(field);
    expect(tray.hidden).toBe(false);
    expect(document.activeElement).toBe(preview);
    window.App.runMode.set('compare');
    expect(tray.parentNode).toBe(field);
    window.App.runMode.set('consensus');
    document.body.classList.add("is-hero");
    await Promise.resolve();
    expect(tray.parentNode).toBe(field);
    expect(tray.querySelector(".attachment-chip-preview")).toBe(preview);
    expect(document.querySelectorAll("#attachmentBar")).toHaveLength(1);
    expect(window.getAttachmentsPayload()[0].data).toBe(FILE.data);
  });

  it("replaces only the selected draft picture, keeping markup out of metadata and requests", () => {
    const { window, document } = boot();
    const original = { name: "shot.png", mime: "image/png", size: 3, data: "YWJj" };
    const marked = { ...original, data: "ZGVm" };
    const markup = { original, marks: [{ x: 2, y: 3, text: "Here" }] };
    const origin = { source: "google_drive", file_id: "abc" };
    window.pendingAttachments = [{ ...original }, { ...original, origin, from: "chat-picture" }];
    window.renderAttachmentChips();
    const opened = vi.spyOn(window.App.attachmentViewer, "open").mockImplementation(() => {});
    document.querySelectorAll("#attachmentBar .attachment-chip-preview")[1].click();
    const item = opened.mock.calls[0][0];
    const edit = window.App.imageMarkup.editor(item);
    expect(edit({ ...marked, markup })).toBe(true);
    expect(window.getAttachmentsPayload()).toEqual([original, { ...marked, origin }]);
    expect(window.pendingAttachments[1]).toMatchObject({ markup, from: "chat-picture" });
    expect(window.App.attachments.messageMeta()[1]).toEqual({
      name: marked.name, size: marked.size, mime: marked.mime, origin: { source: "google_drive" },
    });
    expect(edit(original)).toBe(true);
    expect(window.pendingAttachments[1]).toEqual({ ...original, origin, from: "chat-picture" });
    window.App.attachments.exchange({ reads: 0, files: [{ ...original }] });
    expect(edit(marked)).toBe(false);
    expect(window.App.imageMarkup.editor(item)).toBeUndefined();
    expect(window.getAttachmentsPayload()).toEqual([original]);
  });

  it("warns when switching to Compare with large pictures and keeps the original files", () => {
    const { window, document } = boot();
    const files = [1, 2].map(n => ({ ...FILE, name: n + ".png", mime: "image/png", size: 4 * 1024 * 1024 }));
    window.pendingAttachments = files;
    let agent = true;
    window.App.agentMode.isAgentComposer = () => agent;
    window.renderAttachmentChips();
    for (agent of [false, true]) {
      window.App.attachments.refreshCompatibility();
      expect(Boolean(document.querySelector("#attachmentLimitNotice"))).toBe(!agent);
      expect(window.pendingAttachments).toBe(files);
    }
  });

  it("takes the note about a model that reads no files back once the agent answers", () => {
    const { window, document } = boot();
    const label = document.body.appendChild(document.createElement("select"));
    label.id = "deepseekModel";
    const box = document.body.appendChild(document.createElement("input"));
    Object.assign(box, { type: "checkbox", id: "deepseekOn", checked: true });
    window.App.setModelSelectionState = (_, selected) => { box.checked = selected; };
    window.App.modelPrefs = [{ label: "DeepSeek", checkId: "deepseekOn", selectId: "deepseekModel", handlesAttachments: false }];
    window.renderAttachmentChips();
    const note = document.getElementById("attachmentProviderNotice");
    expect(note.textContent).toContain("DeepSeek");
    expect(box.checked).toBe(false);
    window.App.attachments.refreshCompatibility();
    expect(document.getElementById("attachmentProviderNotice")).toBe(note);
    window.App.agentChat = { looksAgent: () => true, isSelected: () => false };
    window.App.renderComposerMode();
    expect(document.getElementById("attachmentProviderNotice")).toBeNull();
    expect(box.checked).toBe(true);
    window.renderAttachmentChips();
    expect(document.getElementById("attachmentProviderNotice")).toBeNull();
    window.App.agentChat.looksAgent = () => false;
    window.App.renderComposerMode();
    expect(document.getElementById("attachmentProviderNotice").textContent).toContain("DeepSeek");
  });

  it("keeps an unselected comparison model unavailable without claiming it was paused", () => {
    const { window, document } = boot();
    const box = document.body.appendChild(document.createElement("input"));
    box.type = "checkbox";
    box.id = "deepseekOn";
    window.App.modelPrefs = [{ label: "DeepSeek", checkId: box.id, handlesAttachments: false }];
    window.renderAttachmentChips();
    expect(box.disabled).toBe(true);
    expect(box.hasAttribute("aria-describedby")).toBe(false);
    expect(document.getElementById("attachmentProviderNotice")).toBeNull();
    window.pendingAttachments = [];
    window.renderAttachmentChips();
    expect(box.disabled).toBe(false);
    expect(box.checked).toBe(false);
  });

  it("hands sent files to the message, clears the draft and restores failed drafts in the visible composer", async () => {
    const { window, document } = boot();
    const sent = window.App.attachments.detachForMessage();
    expect(sent).toEqual([{ name: FILE.name, mime: FILE.mime, size: FILE.size }]);
    window.App.attachments.renderMessageAttachments(document.getElementById("threadAskAttachments"), sent);
    document.body.classList.remove("is-hero");
    await Promise.resolve();
    expect(document.getElementById("composerModeBar").hidden).toBe(true);
    expect(document.getElementById("attachmentBar").hidden).toBe(true);
    expect(document.querySelector("#threadAskAttachments .attachment-chip-name").textContent).toBe(FILE.name);
    expect(document.querySelector("#threadAskAttachments button")).toBeNull();
    expect(window.getAttachmentsPayload()).toEqual([]);
    window.pendingAttachments = [{ ...FILE }];
    window.renderAttachmentChips();
    expect(document.querySelector(".chat-input-container #attachmentBar").hidden).toBe(false);
    expect(window.App.composer.expand).toHaveBeenCalled();
  });

  // An Agent message's files wait on the message itself until stored
  // (agent-workspace.js upload), a picture as its tile in the skeleton, per
  // run.
  it("holds a sent file's tile as uploading until its run says it is stored", () => {
    const { window, document } = boot();
    const PICTURE = { name: "image.png", mime: "image/png", size: 7, data: "iVBORw0K" };
    window.pendingAttachments = [{ ...FILE }, { ...PICTURE }];
    const files = window.getAttachmentsPayload();
    window.App.attachments.markUploading("run-1", files);
    const row = document.getElementById("threadAskAttachments");
    row.classList.add("message-attachments");
    window.App.attachments.renderMessageAttachments(row, window.App.attachments.detachForMessage());
    const [text, picture] = row.querySelectorAll(".attachment-chip");
    // Drawn as uploading from the first frame: no picture shown, then covered.
    expect(picture.classList.contains("is-image-tile")).toBe(true);
    expect([text, picture].map(chip => chip.classList.contains("is-uploading"))).toEqual([true, true]);
    expect(picture.getAttribute("aria-busy")).toBe("true");
    expect(text.querySelector(".attachment-chip-status").textContent).toBe("Uploading…");
    // Another run ending leaves them; theirs ends file by file.
    window.App.attachments.markUploading("run-2", []);
    expect(picture.classList.contains("is-uploading")).toBe(true);
    window.App.attachments.markUploading("run-1", [files[1]]);
    expect([text, picture].map(chip => chip.classList.contains("is-uploading"))).toEqual([false, true]);
    window.App.attachments.markUploading("run-1", []);
    expect(picture.classList.contains("is-uploading")).toBe(false);
    expect(picture.hasAttribute("aria-busy")).toBe(false);
    // A stored file (with its id) is never marked.
    window.App.attachments.markUploading("run-3", files);
    window.App.attachments.renderMessageAttachments(row, [{ ...FILE, id: "a".repeat(32) }]);
    expect(row.querySelector(".attachment-chip").classList.contains("is-uploading")).toBe(false);
  });

  it("keeps equal-size screenshots separate across uploads and after the first receives its stored ID", async () => {
    const { window, document } = boot();
    const row = document.getElementById("threadAskAttachments");
    row.classList.add("message-attachments");
    const { attachments } = window.App;
    const picture = { name: "Screenshot.png", mime: "image/png", size: 3 };
    const prepare = data => {
      window.pendingAttachments = [{ ...picture, data }];
      const files = window.getAttachmentsPayload();
      expect(files).toEqual([{ ...picture, data }]);
      const meta = attachments.detachForMessage();
      expect(meta).toEqual([picture]);
      return { meta, files };
    };
    const first = prepare("YWJj"), second = prepare("ZGVm");
    attachments.markUploading("second", second.files);
    attachments.renderMessageAttachments(row, [...first.meta, ...second.meta]);
    expect([...row.querySelectorAll("img")].map(image => image.src)).toEqual(["data:image/png;base64,YWJj", "data:image/png;base64,ZGVm"]);
    const busy = () => [...row.querySelectorAll(".attachment-chip")].map(chip => chip.hasAttribute("aria-busy"));
    expect(busy()).toEqual([false, true]);
    attachments.markUploading("first", first.files);
    attachments.markUploading("second", []);
    expect(busy()).toEqual([true, false]);

    const id = "a".repeat(32);
    window.App.agentWorkspace = { openFile: vi.fn(async () => ({ blob: new window.Blob(["xyz"], { type: picture.mime }) })) };
    attachments.uploaded(first.files[0], id);
    attachments.markUploading("second", second.files);
    attachments.renderMessageAttachments(row, [{ ...picture, id }, ...second.meta]);
    expect(busy()).toEqual([false, true]);
    expect(row.querySelector("img").src).toBe("data:image/png;base64,YWJj");
    expect(row.querySelector(".is-thumb-loading")).toBeNull();
    expect(window.App.agentWorkspace.openFile).not.toHaveBeenCalled();
    const otherId = "b".repeat(32);
    first.meta[0].id = otherId;
    attachments.renderMessageAttachments(row, first.meta);
    expect(window.App.agentWorkspace.openFile).toHaveBeenCalledWith(otherId);
    await vi.waitFor(() => expect(row.querySelector("img").src).toBe("data:image/png;base64,eHl6"));
    attachments.renderMessageAttachments(row, [{ ...picture }]);
    expect(row.querySelector("img")).toBeNull();
  });

  it("leaves no local or stored picture or pending upload for the next account", async () => {
    const { window, document } = boot();
    const row = document.getElementById("threadAskAttachments");
    const { attachments } = window.App;
    const picture = { name: "road.png", mime: "image/png", size: 3 };
    window.pendingAttachments = [{ ...picture, data: "YWJj" }];
    attachments.markUploading("run", window.getAttachmentsPayload());
    const local = attachments.detachForMessage();
    const stored = { ...picture, id: "b".repeat(32) };
    window.App.agentWorkspace = { openFile: vi.fn(async () => ({ blob: new window.Blob(["xyz"], { type: picture.mime }) })) };
    attachments.renderMessageAttachments(row, [...local, stored]);
    expect(row.querySelectorAll("img")).toHaveLength(2);
    expect(row.querySelector(".is-uploading")).not.toBeNull();
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { uid: null } }));
    attachments.renderMessageAttachments(row, [...local, stored]);
    expect(row.querySelectorAll("img")).toHaveLength(1);
    expect(row.querySelector(".is-uploading")).toBeNull();
    expect(window.App.agentWorkspace.openFile).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(row.querySelector("img").src).toBe("data:image/png;base64,eHl6"));
  });

  // A sent message's picture tile holds the whole picture as a data: URL.
  // Kept for the whole session, a phone held every picture of every chat
  // opened since the last reload; only the newest stay.
  it("keeps the newest pictures of sent messages and loads an older one again", async () => {
    const { window, document } = boot();
    window.App.agentWorkspace = { openFile: vi.fn(async () => ({ blob: new window.Blob(["RIFF"], { type: "image/webp" }), mime: "image/webp" })) };
    const row = document.getElementById("threadAskAttachments");
    const picture = n => ({ id: n.toString(16).padStart(32, "0"), name: `picture-${n}.webp`, mime: "image/webp", size: 9 });
    const show = async n => {
      window.App.attachments.renderMessageAttachments(row, [picture(n)]);
      await vi.waitFor(() => expect(row.querySelector(".attachment-chip-thumb").getAttribute("src")).toMatch(/^data:image\/webp/));
    };
    for (let n = 1; n <= 25; n += 1) await show(n);
    expect(window.App.agentWorkspace.openFile).toHaveBeenCalledTimes(25);
    await show(25);
    expect(window.App.agentWorkspace.openFile).toHaveBeenCalledTimes(25);
    await show(1);
    expect(window.App.agentWorkspace.openFile).toHaveBeenCalledTimes(26);
    // A picture shown again counts as new: the one loaded once and never again goes first.
    await show(3);
    await show(2);
    expect(window.App.agentWorkspace.openFile).toHaveBeenCalledTimes(27);
    await show(3);
    expect(window.App.agentWorkspace.openFile).toHaveBeenCalledTimes(27);
  });

  // Excel, Word and LibreOffice put a picture of what was copied next to its
  // text; Chromium hands it over as image.png. Taking the picture dropped
  // the text.
  it("pastes cells from an office program as text, a screenshot as a picture", () => {
    const { window, document } = boot();
    const field = document.getElementById("questionInput");
    const picture = new window.File(["png"], "image.png", { type: "image/png" });
    const paste = data => {
      const event = new window.Event("paste", { bubbles: true, cancelable: true });
      event.clipboardData = { types: Object.keys(data).concat(["Files"]), files: [picture], items: [],
        getData: type => data[type] || "" };
      field.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(paste({ "text/plain": "Gold\t2400\n", "text/html": '<html xmlns:o="urn:schemas-microsoft-com:office:office"><table></table></html>' })).toBe(false);
    expect(paste({ "text/plain": "A paragraph from Word", "text/rtf": "{\\rtf1 A paragraph}" })).toBe(false);
    expect(paste({ "text/plain": "Gold\t2400", "text/html": '<meta name="generator" content="LibreOffice"><table></table>' })).toBe(false);
    expect(window.pendingAttachments.map(file => file.name)).toEqual([FILE.name]);
    // A screenshot, or a picture copied in the browser, stays a picture.
    expect(paste({})).toBe(true);
    expect(paste({ "text/html": '<img src="https://example.com/a.png">' })).toBe(true);
  });

  function agentPaste() {
    const { window, document } = boot();
    window.auth = { currentUser: { uid: "u1" } };
    window.App.agentChat = { modeState: () => ({ canUse: true }) };
    window.App.runMode.set("agent");
    window.App.composerNotice = { show: vi.fn(), clear: vi.fn() };
    window.pendingAttachments = [];
    const field = document.getElementById("questionInput");
    const paste = (text, files = [], extra = {}) => {
      const event = new window.Event("paste", { bubbles: true, cancelable: true });
      event.clipboardData = { files, getData: type => type === "text/plain" ? text : "", ...extra };
      return !field.dispatchEvent(event);
    };
    return { window, document, field, paste };
  }

  it("chooses text over a preview, but takes files when the only text names them", async () => {
    const { window, field, paste } = agentPaste();
    const photo = new window.File(["png"], "Bild 1.png", { type: "image/png" });
    const csv = new window.File(["a,b"], "Zahlen.csv", { type: "text/csv" });
    field.value = "Compare";
    expect(paste("Gold\t2400\n", [photo])).toBe(false);
    expect(paste("Bild 1.png\nZahlen.csv")).toBe(false);
    expect(paste("Bild 1.png\nwith a caption", [photo])).toBe(false);
    expect(paste('"C:\\Fotos\\Bild 1.png"\r\nZahlen.csv\r\n', [photo, csv])).toBe(true);
    await vi.waitFor(() => expect(window.App.attachments.isImporting()).toBe(false));
    expect(field.value).toBe("Compare [Image 1] ");
    expect(window.getAttachmentsPayload()).toHaveLength(2);
    expect(window.getAttachmentsPayload()).toEqual(expect.arrayContaining([
      { name: "Image 1.png", mime: "image/png", size: 3, data: "cG5n" },
      { name: csv.name, mime: "text/plain", size: 3, data: "YSxi" }
    ]));
  });

  describe("pictures the text can point at", () => {
    const png = (window, name = "image.png") => new window.File(["png"], name, { type: "image/png" });
    const settled = window => vi.waitFor(() => expect(window.App.attachments.isImporting()).toBe(false));
    const names = window => window.getAttachmentsPayload().map(file => file.name);

    it("puts the mark at the caret and the same number on file and thumbnail", async () => {
      const { window, document, field, paste } = agentPaste();
      field.value = "Make this like that.";
      field.setSelectionRange(9, 9);
      expect(paste("", [png(window)])).toBe(true);
      expect(field.value).toBe("Make this [Image 1] like that.");
      field.setSelectionRange(field.value.length, field.value.length);
      expect(paste("", [png(window, "Logo.png")])).toBe(true);
      expect(field.value).toBe("Make this [Image 1] like that. [Image 2] ");
      await settled(window);
      expect(names(window)).toEqual(["Image 1.png", "Image 2 - Logo.png"]);
      expect([...document.querySelectorAll("#attachmentBar .attachment-passage")].map(tag => [tag.textContent, tag.title]))
        .toEqual([["1", "Image 1"], ["2", "Image 2"]]);
    });

    it("takes the marks of a removed picture along and leaves the others", async () => {
      const { window, document, field, paste } = agentPaste();
      paste("", [png(window), png(window)]);
      expect(field.value).toBe("[Image 1] [Image 2] ");
      await settled(window);
      field.value = "[Image 1] is old, [Image 2] new, so not [Image 1] again";
      document.querySelector("#attachmentBar .attachment-chip-remove").click();
      expect(field.value).toBe("is old, [Image 2] new, so not again");
      expect(names(window)).toEqual(["Image 2.png"]);
    });

    it("goes on counting after the pictures already sent in the chat", async () => {
      const { window, document, field, paste } = agentPaste();
      document.body.classList.remove("is-hero");
      document.body.insertAdjacentHTML("beforeend", '<div class="message-attachments"><div class="attachment-chip is-image-tile" title="Bild 3 - Logo.png"></div></div>'
        + '<div hidden><div class="message-attachments"><div class="attachment-chip is-image-tile" title="Image 8.png"></div></div></div>');
      paste("", [png(window)]);
      expect(field.value).toBe("[Image 4] ");
      await settled(window);
      expect(names(window)).toEqual(["Image 4.png"]);
    });

    it("leaves other files and the pictures of a passage alone", async () => {
      const { window, field, paste } = agentPaste();
      paste("", [new window.File(["a,b"], "Zahlen.csv", { type: "text/csv" })]);
      window.App.quote = { link: () => "p1", numberOf: passage => passage === "p1" ? 1 : 0 };
      paste("", [png(window, "shot.png")]);
      await settled(window);
      expect(field.value).toBe("");
      expect(names(window)).toEqual(["Zahlen.csv", "shot.png"]);
    });
  });

  it("uses only the named file, even with a preview and a second representation in items", async () => {
    const { window, paste } = agentPaste();
    const pdf = new window.File(["pdf"], "Résumé.pdf", { type: "application/pdf" });
    const image = new window.File(["png"], "image.png", { type: "image/png" });
    expect(paste("file:///Docs/R%C3%A9sum%C3%A9.pdf", [pdf, image],
      { items: [{ kind: "file", getAsFile: () => pdf }] })).toBe(true);
    await vi.waitFor(() => expect(window.App.attachments.isImporting()).toBe(false));
    expect(window.getAttachmentsPayload().map(file => file.name)).toEqual([pdf.name]);
  });

  it("takes a repeated clipboard object once, keeping distinct files with the same name and size", async () => {
    const { window, paste } = agentPaste();
    const images = ["one", "two"].map(text => new window.File([text], "image.png", { type: "image/png" }));
    const items = [images[0], ...images].map(file => ({ kind: "file", getAsFile: () => file }));
    expect(paste("", [], { items })).toBe(true);
    await vi.waitFor(() => expect(window.App.attachments.isImporting()).toBe(false));
    expect(window.getAttachmentsPayload().map(file => window.atob(file.data)).sort()).toEqual(["one", "two"]);
  });

  it("explains a rejected clipboard file without inserting its path or thumbnail", () => {
    const { window, paste } = agentPaste();
    const file = new window.File(["zip"], "archive.zip");
    const thumb = new window.File(["png"], "image.png", { type: "image/png" });
    expect(paste("/home/me/archive.zip", [file, thumb])).toBe(true);
    expect(window.App.composerNotice.show).toHaveBeenCalledWith(
      expect.stringContaining("'archive.zip' is not supported."), expect.objectContaining({ tone: "error" }));
    expect(window.App.attachments.isImporting()).toBe(false);
    expect(paste("", [], { items: [{ kind: "file", getAsFile: () => null }] })).toBe(true);
    expect(window.App.composerNotice.show).toHaveBeenLastCalledWith(
      expect.stringContaining("could not be read"), expect.objectContaining({ tone: "error" }));
  });

  const log = "  if (größe > 1) {\r\n\tprint('ä🎵…');\r\n}\r\n".repeat(300);
  it("keeps compatibility characters inline and counts indentation toward the paste limit", () => {
    const { window, paste } = agentPaste();
    window.APP_LIMITS = { consensus_max_question_chars: 8 };
    expect(paste("  🎵…2³  ")).toBe(false);
    expect(paste("    12345")).toBe(true);
    expect(Buffer.from(window.getAttachmentsPayload()[0].data, "base64").toString()).toBe("    12345");
  });

  it("counts the resulting message including the quote and textarea line endings", () => {
    const { window, field, paste } = agentPaste();
    window.APP_LIMITS = { consensus_max_question_chars: 20 };
    field.value = "before OLD after";
    field.setSelectionRange(7, 10);
    const text = "🎵…\r\nÄa";
    expect(paste(text)).toBe(false);
    window.App.quote = { compose: words => words + " quote" };
    expect(paste(text)).toBe(true);
    expect(Buffer.from(window.getAttachmentsPayload()[0].data, "base64").toString()).toBe(text);
  });

  it("replaces only the selection, preserving the original UTF-8 bytes and reusing a freed name", async () => {
    const { window, document, field, paste } = agentPaste();
    field.value = "📝 vor ALT danach";
    field.setSelectionRange(7, 10);
    const input = vi.fn();
    field.addEventListener("input", input);
    expect(paste(log)).toBe(true);
    expect(paste("other: " + log)).toBe(true);
    await vi.waitFor(() => expect(window.getAttachmentsPayload()).toHaveLength(2));
    expect(field.value).toBe("📝 vor  danach");
    expect([field.selectionStart, field.selectionEnd]).toEqual([7, 7]);
    expect(input).toHaveBeenCalledTimes(1);
    const [first, second] = window.getAttachmentsPayload();
    expect([first.name, second.name]).toEqual(["Pasted text.txt", "Pasted text 2.txt"]);
    expect(Buffer.from(first.data, "base64").toString()).toBe(log);
    expect(Buffer.from(second.data, "base64").toString()).toBe("other: " + log);
    document.querySelector(".attachment-chip-remove").click();
    expect(paste(log)).toBe(true);
    await vi.waitFor(() => expect(window.getAttachmentsPayload()).toEqual([second, first]));
    window.App.attachments.detachForMessage();
    expect(paste(log)).toBe(true);
    await vi.waitFor(() => expect(window.getAttachmentsPayload()).toEqual([first]));
    expect(field.value).toBe("📝 vor  danach");
  });

  it("offers the whole text before replacing a selection when the last slot is reserved", async () => {
    const { window, field, paste } = agentPaste();
    window.pendingAttachments = [{ ...FILE }];
    window.App.confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    field.value = "vor ALT danach";
    field.setSelectionRange(4, 7);
    expect(paste("", [new window.File(["abc"], "last.txt")])).toBe(true);
    expect(paste(log)).toBe(true);
    expect(window.App.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "No space for another attachment" }));
    await vi.waitFor(() => expect(window.getAttachmentsPayload()).toHaveLength(2));
    expect(field.value).toBe("vor ALT danach");
    expect([field.selectionStart, field.selectionEnd]).toEqual([4, 7]);
    expect(paste(log)).toBe(true);
    await Promise.resolve();
    expect(field.value).toBe("vor " + log.replaceAll("\r\n", "\n") + " danach");
    expect(window.getAttachmentsPayload().map(file => file.name)).toEqual([FILE.name, "last.txt"]);
  });

  it("never applies a delayed paste to another draft with the same words", async () => {
    const { window, field, paste } = agentPaste();
    window.pendingAttachments = [{ ...FILE }, { ...FILE }];
    window.App.confirm = vi.fn().mockResolvedValue(true);
    field.value = "mine";
    expect(paste(log)).toBe(true);
    window.App.attachments.exchange(null);
    await Promise.resolve();
    expect(field.value).toBe("mine");
    expect(window.getAttachmentsPayload()).toEqual([]);
  });

  it("offers text instead of reporting a successful attachment over the byte limit", async () => {
    const { window, field, paste } = agentPaste();
    window.App.confirm = vi.fn().mockResolvedValue(false);
    field.value = "unchanged";
    expect(paste("ü".repeat(2621441))).toBe(true);
    expect(window.App.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "The pasted text is too large for a file" }));
    await Promise.resolve();
    expect(window.App.composerNotice.show).not.toHaveBeenCalled();
    expect(field.value).toBe("unchanged");
    expect(window.getAttachmentsPayload()).toEqual([]);
  });

  // A phone user pasted 8,678 characters into Agent, and Send refused the
  // message: past the limit the paste goes along as a text file instead.
  it("attaches a paste that would take an Agent message over its limit as a text file", async () => {
    const { window, document } = boot();
    window.pendingAttachments = [];
    window.APP_LIMITS = { consensus_max_question_chars: 8000 };
    window.App.composerNotice = { show: vi.fn(), clear: vi.fn() };
    window.App.agentChat = { modeState: () => ({ canUse: true }) };
    window.auth = { currentUser: { uid: "u1" } };
    const field = document.getElementById("questionInput");
    const paste = text => {
      const event = new window.Event("paste", { bubbles: true, cancelable: true });
      event.clipboardData = { types: ["text/plain"], files: [], items: [], getData: type => type === "text/plain" ? text : "" };
      field.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const long = "Spec line. ".repeat(800);
    // Compare keeps every paste as text.
    window.App.runMode.set("compare");
    expect(paste(long)).toBe(false);
    window.App.runMode.set("agent");
    expect(paste("A short question")).toBe(false);
    // A sentence into a long draft stays a sentence; Send says the limit.
    field.value = "x".repeat(7990);
    field.setSelectionRange(7990, 7990);
    expect(paste("Thanks a lot, this is the rest of it.")).toBe(false);
    field.value = "Build this app:";
    field.setSelectionRange(field.value.length, field.value.length);
    expect(paste(long)).toBe(true);
    await vi.waitFor(() => expect(window.getAttachmentsPayload()).toHaveLength(1));
    const [file] = window.pendingAttachments;
    expect(file).toMatchObject({ name: "Pasted text.txt", mime: "text/plain" });
    expect(window.atob(file.data)).toBe(long);
    expect(field.value).toBe("Build this app:");
    expect(window.App.composerNotice.show).toHaveBeenCalledWith(
      "With the pasted text your message would be over 8,000 characters, so it is attached as a text file.", { tone: "info" });
    // Together with the draft: 7,000 typed and 2,000 pasted are over too.
    field.value = "y".repeat(7000);
    field.setSelectionRange(7000, 7000);
    expect(paste("z".repeat(2000))).toBe(true);
    await vi.waitFor(() => expect(window.getAttachmentsPayload()).toHaveLength(2));
    expect(window.pendingAttachments[1].name).toBe("Pasted text 2.txt");
    // No free slot, or no account: the text stays in the field.
    expect(paste(long)).toBe(false);
    window.pendingAttachments = [];
    window.auth = { currentUser: null };
    expect(paste(long)).toBe(false);
  });

  it("ends the (+) menu above the bottom edge of a short phone, where it scrolls", () => {
    const { window, document } = boot();
    const menu = document.getElementById("attachMenu");
    const trigger = document.getElementById("attachTrigger");
    // 320x568: on the start screen the menu opens down from y=321, 341px tall
    // (8px under a composer that ends at 313). Its box on screen is still
    // mid-motion, 11px lower; the layout says where it comes to rest.
    let height = 568;
    Object.defineProperty(window, "visualViewport", { configurable: true, get: () => ({ offsetTop: 0, height }) });
    const composer = { getBoundingClientRect: () => ({ top: 174 }), clientTop: 1 };
    Object.defineProperty(menu, "offsetParent", { configurable: true, value: composer });
    Object.defineProperty(menu, "offsetTop", { configurable: true, value: 146 });
    Object.defineProperty(menu, "offsetHeight", { configurable: true, value: 341 });
    menu.getBoundingClientRect = () => ({ top: 332, bottom: 666, left: 27, right: 315, width: 282, height: 334 });
    trigger.click();
    expect(menu.hidden).toBe(false);
    expect(menu.style.maxHeight).toBe("235px");
    // With room below (390x844) the stylesheet's own limit is left alone.
    trigger.click();
    height = 844;
    trigger.click();
    expect(menu.hidden).toBe(false);
    expect(menu.style.maxHeight).toBe("");
  });

  it("separates preview from removal and returns focus to the next available action", () => {
    const { window, document } = boot();
    window.pendingAttachments.push({ ...FILE, name: "Second.txt" });
    window.renderAttachmentChips();
    const preview = document.querySelector(".attachment-chip-preview");
    expect(preview.hasAttribute("title")).toBe(false);
    expect(preview.getAttribute("aria-label")).toContain(FILE.name);
    expect(preview.querySelector(".attachment-chip-name").hasAttribute("data-tooltip-overflow")).toBe(true);
    preview.click();
    expect(document.getElementById("attachmentViewerModal").open).toBe(true);
    document.getElementById("attachmentViewerClose").click();
    const remove = document.querySelector(".attachment-chip-remove");
    expect(remove.closest(".attachment-chip-preview")).toBeNull();
    remove.dispatchEvent(new window.KeyboardEvent("keydown", {key: "Enter", bubbles: true}));
    expect(document.getElementById("attachmentViewerModal").open).toBe(false);
    remove.click();
    expect(window.pendingAttachments.map(file => file.name)).toEqual(["Second.txt"]);
    expect(document.activeElement).toBe(document.querySelector(".attachment-chip-remove"));
    document.activeElement.click();
    expect(document.getElementById("attachmentBar").hidden).toBe(true);
    expect(document.activeElement).toBe(document.getElementById("attachTrigger"));
  });

  it("shows an Agent upload failure on the pending chip", () => {
    const { window, document } = boot();
    window.pendingAttachments = [{ ...FILE, error: "Page limit: 80 pages." }];
    window.renderAttachmentChips();
    const chip = document.querySelector("#attachmentBar .attachment-chip");
    expect(chip.classList.contains("has-error")).toBe(true);
    expect(chip.querySelector(".attachment-chip-size").textContent).toBe("Couldn’t upload · Page limit: 80 pages.");
    expect(window.getAttachmentsPayload()[0].data).toBe(FILE.data);
    // Sent again without the old reason.
    expect(window.getAttachmentsPayload()[0]).not.toHaveProperty("error");
  });

  it("marks sent Agent files that were only partly readable", () => {
    const { window, document } = boot();
    const row = document.getElementById("threadAskAttachments");
    window.App.attachments.renderMessageAttachments(row, [{ ...FILE, warnings: ["Page 4 is a scanned image and was not read."] }, FILE]);
    const chips = row.querySelectorAll(".attachment-chip");
    expect(chips[0].querySelector(".attachment-chip-warning").textContent).toBe("Partly read");
    expect(chips[0].getAttribute("aria-label")).toContain("only partly readable: Page 4 is a scanned image and was not read.");
    expect(chips[1].querySelector(".attachment-chip-warning")).toBeNull();
  });

  it("opens a stored Agent file from its sent message with download and a confirmed removal", async () => {
    const { window, document } = boot();
    const id = "a".repeat(32);
    const blob = new window.Blob(["hello"], { type: "text/plain" });
    window.App.agentWorkspace = { openFile: vi.fn(async () => ({ blob, mime: "text/plain" })), removeFile: vi.fn(async () => {}) };
    const row = document.getElementById("threadAskAttachments");
    window.App.attachments.renderMessageAttachments(row, [
      { name: "notes.txt", mime: "text/plain", size: 5, id },
      { name: "old.txt", mime: "text/plain", size: 5 }
    ]);
    const chips = row.querySelectorAll(".attachment-chip");
    // Only the stored file can be opened again.
    expect(chips[1].querySelector(".attachment-chip-preview")).toBeNull();
    chips[0].querySelector(".attachment-chip-preview").click();
    expect(window.App.agentWorkspace.openFile).toHaveBeenCalledWith(id);
    const body = document.getElementById("attachmentViewerBody");
    expect(body.textContent).toContain("Loading preview");
    // A text file reads in the app's own colours, not in a frame whose white
    // page took the dark theme's light text.
    await vi.waitFor(() => expect(body.querySelector(".attachment-viewer-text")?.textContent).toBe("hello"));
    expect(body.querySelector("iframe")).toBeNull();
    const actions = body.querySelector(".attachment-viewer-actions");
    expect([...actions.querySelectorAll("button")].map(b => b.textContent)).toEqual(["Download", "Remove from chat"]);
    actions.querySelectorAll("button")[1].click();
    expect(window.App.agentWorkspace.removeFile).not.toHaveBeenCalled();
    expect(body.textContent).toContain("Remove notes.txt? The agent can no longer use it in this chat.");
    [...body.querySelectorAll(".attachment-viewer-actions button")].find(b => b.textContent === "Remove").click();
    await vi.waitFor(() => expect(document.getElementById("attachmentViewerModal").open).toBe(false));
    expect(window.App.agentWorkspace.removeFile).toHaveBeenCalledWith(id);
  });

  it("shows why a stored file could not be opened", async () => {
    const { window, document } = boot();
    window.App.agentWorkspace = { openFile: vi.fn(async () => { throw new Error("The file has expired or is no longer available."); }) };
    const row = document.getElementById("threadAskAttachments");
    window.App.attachments.renderMessageAttachments(row, [{ name: "scan.png", mime: "image/png", size: 5, id: "b".repeat(32) }]);
    row.querySelector(".attachment-chip-preview").click();
    const body = document.getElementById("attachmentViewerBody");
    await vi.waitFor(() => expect(body.textContent).toContain("The file has expired or is no longer available."));
    expect(body.querySelector(".attachment-viewer-actions")).toBeNull();
  });

  it("uses the iPhone sharing sheet for a stored picture, also after cancelling removal", async () => {
    const { window, document } = boot();
    const blob = new window.Blob(["RIFF"], { type: "image/webp" });
    window.App.native = { can: key => key === "save-file", saveFile: vi.fn(async () => true) };
    window.App.agentWorkspace = { openFile: vi.fn(async () => ({ blob, mime: blob.type })), removeFile: vi.fn() };
    window.App.attachments.openStored({ fileId: "a".repeat(32), name: "chart.webp", mime: blob.type });
    await vi.waitFor(() => expect(document.querySelector(".picture-actions .is-share")?.textContent).toBe("Share file"));
    document.querySelector(".picture-actions .is-quiet").click();
    document.querySelector(".picture-actions .is-quiet").click();
    expect(window.App.agentWorkspace.removeFile).not.toHaveBeenCalled();
    document.querySelector(".picture-actions .is-share").click();
    await vi.waitFor(() => expect(window.App.native.saveFile).toHaveBeenCalledWith(blob, "chart.webp"));
  });

  describe("a picture of the chat for the next message", () => {
    const PHOTO = { fileId: "c".repeat(32), name: "shot.png", mime: "image/png", size: 4, title: "The page now" };
    const add = document => document.getElementById("attachmentViewerAdd");
    function chat(data = "shot", type = "image/png") {
      const { window, document } = boot();
      window.auth = { currentUser: { uid: "one" } };
      window.pendingAttachments = [];
      window.App.quote = { focusComposer: vi.fn() };
      const field = document.getElementById("questionInput");
      field.getClientRects = () => [{}];
      window.App.agentWorkspace = { openFile: vi.fn(async () => ({ blob: new window.Blob([data], { type }), mime: type })) };
      return { window, document, field };
    }

    it("goes from the viewer into the field, once, and leaves the field ready to write", async () => {
      const { window, document } = chat();
      window.App.attachments.openStored(PHOTO);
      expect(add(document).hidden).toBe(false);
      await vi.waitFor(() => expect(document.querySelector(".attachment-viewer-image")).not.toBeNull());
      add(document).click();
      expect(document.getElementById("attachmentViewerModal").open).toBe(false);
      expect(window.App.quote.focusComposer).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(window.getAttachmentsPayload()).toEqual([{ name: "Image 1 - shot.png", mime: "image/png", size: 4, data: window.btoa("shot") }]));
      // The bytes the viewer shows are the ones that go: nothing is loaded twice.
      expect(window.App.agentWorkspace.openFile).toHaveBeenCalledTimes(1);
      window.App.attachments.openStored(PHOTO);
      add(document).click();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(window.pendingAttachments).toHaveLength(1);
      expect(window.App.quote.focusComposer).toHaveBeenCalledTimes(2);
    });

    it("waits in the field when it is chosen before it has loaded", async () => {
      const { window, document } = chat();
      let arrive;
      window.App.agentWorkspace.openFile = vi.fn(() => new Promise(resolve => { arrive = resolve; }));
      window.App.attachments.openStored(PHOTO);
      add(document).click();
      expect(window.App.attachments.isImporting()).toBe(true);
      expect(document.querySelector("#attachmentBar .attachment-chip-size").textContent).toBe("Loading…");
      await vi.waitFor(() => expect(window.App.agentWorkspace.openFile).toHaveBeenCalledTimes(2));
      arrive({ blob: new window.Blob(["shot"], { type: "image/png" }), mime: "image/png" });
      await vi.waitFor(() => expect(window.getAttachmentsPayload().map(file => file.name)).toEqual(["Image 1 - shot.png"]));
    });

    it("is offered for pictures only, and only where a message can be written", async () => {
      const { window, document, field } = chat();
      window.App.attachments.openStored({ name: "page.html", mime: "text/html", fileId: "d".repeat(32) });
      expect(add(document).hidden).toBe(true);
      // The one that lies in the field already.
      window.pendingAttachments = [{ name: "own.png", mime: "image/png", size: 3, data: window.btoa("own") }];
      window.renderAttachmentChips();
      document.querySelector("#attachmentBar .attachment-chip-preview").click();
      expect(add(document).hidden).toBe(true);
      field.getClientRects = () => [];
      window.App.attachments.openStored(PHOTO);
      expect(add(document).hidden).toBe(true);
      await vi.waitFor(() => expect(document.querySelector(".attachment-viewer-image")).not.toBeNull());
    });
  });

  // The pictures of a collage page through like a gallery.
  it("pages through a gallery of pictures with the arrows and the keys", async () => {
    const { window, document } = boot();
    const picture = (id, host) => ({ fileId: id.repeat(32), name: `picture-${id}.webp`, mime: "image/webp", size: 9,
      title: `Picture ${id}`, page: `https://${host}/page`, host });
    const gallery = [picture("a", "rbb24.de"), picture("b", "fupa.net"), picture("c", "nextg.tv")];
    const seen = [];
    window.trackUmamiEvent = name => seen.push(name);
    const views = () => seen.filter(name => name === "app_attachment_viewed").length;
    window.App.agentWorkspace = { openFile: vi.fn(async () => ({ blob: new window.Blob(["RIFF"], { type: "image/webp" }), mime: "image/webp" })) };
    const title = document.getElementById("attachmentViewerTitle");
    const count = document.getElementById("attachmentViewerCount");
    const [prev, next] = ["attachmentViewerPrev", "attachmentViewerNext"].map(id => document.getElementById(id));
    const body = document.getElementById("attachmentViewerBody");
    window.App.attachments.openStored({ ...gallery[0], gallery, index: 0 });
    expect([title.textContent, count.textContent, count.hidden, prev.hidden, next.hidden]).toEqual(["Picture a", "1 / 3", false, false, false]);
    await vi.waitFor(() => expect(body.querySelector(".attachment-viewer-image")).not.toBeNull());
    const source = body.querySelector("a.attachment-viewer-source");
    expect([source.textContent, source.href, source.rel]).toEqual(["rbb24.de", "https://rbb24.de/page", "noopener noreferrer nofollow"]);
    next.click();
    expect([title.textContent, count.textContent]).toEqual(["Picture b", "2 / 3"]);
    expect(window.App.agentWorkspace.openFile).toHaveBeenCalledWith(gallery[1].fileId);
    const modal = document.getElementById("attachmentViewerModal");
    modal.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(count.textContent).toBe("1 / 3");
    // The first is the end of it: the arrow stays, spent, and keeps the focus.
    modal.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    prev.focus();
    prev.click();
    expect([title.textContent, count.textContent]).toEqual(["Picture a", "1 / 3"]);
    expect([prev.getAttribute("aria-disabled"), next.getAttribute("aria-disabled"), document.activeElement]).toEqual(["true", "false", prev]);
    // A small picture leads to any of them.
    const small = [...document.querySelectorAll("#attachmentViewerStrip button")];
    expect(small.map(button => [button.getAttribute("aria-label"), button.tabIndex])).toEqual([["Picture 1 of 3", 0], ["Picture 2 of 3", -1], ["Picture 3 of 3", -1]]);
    small[2].click();
    expect([title.textContent, count.textContent, small[2].getAttribute("aria-current"), next.getAttribute("aria-disabled")]).toEqual(["Picture c", "3 / 3", "true", "true"]);
    // Each picture loads once, its neighbours before they are asked for;
    // paging is one view, not a view per picture.
    await vi.waitFor(() => expect(window.App.agentWorkspace.openFile).toHaveBeenCalledTimes(3));
    expect(views()).toBe(1);
    // With the focus on Download the keys page, and it stays on Download, now the next picture's.
    const download = body.querySelector(".attachment-viewer-action");
    download.focus();
    document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(count.textContent).toBe("2 / 3");
    expect(document.activeElement).toBe(body.querySelector(".attachment-viewer-action"));
    expect(document.activeElement).not.toBe(download);
    // What has loaded once stands at once.
    expect(body.querySelector(".attachment-viewer-image").alt).toBe("picture-b.webp");
    expect(body.textContent).not.toContain("Loading preview");
    expect(count.getAttribute("aria-live")).toBe("polite");
    // A file of its own has no arrows.
    window.App.attachments.openStored({ ...gallery[0], gallery: [gallery[0]], index: 0 });
    expect([count.hidden, prev.hidden, next.hidden, title.textContent]).toEqual([true, true, true, "Picture a"]);
    await vi.waitFor(() => expect(body.querySelector(".attachment-viewer-image")).not.toBeNull());
  });

  // A page the agent shared (agent-workspace.js pageCard) opens larger on
  // the stage: the same sandboxed frame, never the preview beside the chat,
  // which would show its source.
  it("runs a page the agent shared on the stage, in its frame, with its file to download", async () => {
    const { window, document } = boot();
    const page = { fileId: "e".repeat(32), name: "benchmark.html", mime: "text/html", size: 4200, title: "benchmark.html", htmlPage: true };
    const file = new window.Blob(["<p>page</p>"], { type: "application/octet-stream" });
    window.App.fileViewer = { open: vi.fn() };
    window.App.fileKinds = { previews: () => true, describe: () => ({ label: "HTML" }) };
    window.App.agentWorkspace = {
      pageAddress: vi.fn(async () => ({ url: "/agent/pages/address-1", until: Date.now() + 290000 })),
      pageFrame: (name, className) => {
        const frame = document.createElement("iframe");
        frame.className = className; frame.setAttribute("sandbox", "allow-scripts"); frame.setAttribute("aria-label", name);
        return frame;
      },
      openFile: vi.fn(async () => ({ blob: file, mime: "application/octet-stream" })), removeFile: vi.fn(),
    };
    const saved = [];
    window.HTMLAnchorElement.prototype.click = function () { saved.push([this.download, this.href]); };
    const body = document.getElementById("attachmentViewerBody");
    window.App.attachments.openStored(page);
    expect(document.getElementById("attachmentViewerModal").classList.contains("is-stage")).toBe(true);
    expect(document.getElementById("attachmentViewerTitle").textContent).toBe("benchmark.html");
    expect(window.App.fileViewer.open).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(body.querySelector("iframe")).not.toBeNull());
    const frame = body.querySelector("iframe");
    expect([frame.getAttribute("sandbox"), frame.getAttribute("src"), frame.getAttribute("aria-label"), frame.className])
      .toEqual(["allow-scripts", "/agent/pages/address-1", "benchmark.html", "attachment-viewer-frame"]);
    expect(window.App.agentWorkspace.pageAddress).toHaveBeenCalledWith(page.fileId);
    // The file is fetched when it is asked for, not to show the page.
    expect(window.App.agentWorkspace.openFile).not.toHaveBeenCalled();
    const actions = [...body.querySelectorAll(".attachment-viewer-actions button")];
    expect(actions.map(button => button.textContent)).toEqual(["Download", "Remove from chat"]);
    actions[0].click();
    await vi.waitFor(() => expect(saved).toEqual([["benchmark.html", "blob:preview"]]));
    expect(window.App.agentWorkspace.openFile).toHaveBeenCalledWith(page.fileId);
    // One that cannot load says why, in the dialog.
    window.App.agentWorkspace.pageAddress = vi.fn(async () => { throw new Error("The file has expired or is no longer available."); });
    window.App.attachments.openStored(page);
    await vi.waitFor(() => expect(body.textContent).toContain("The file has expired or is no longer available."));
    expect(body.querySelector("iframe")).toBeNull();
  });

  // A page written in an answer (markdown-stream.js "View as page") runs in
  // the fixed sandboxed document of app/core/html_page.py, which gets the
  // code as a message: no attribute and no markup of this page holds it.
  const pageFrame = document => (name, className) => {
    const frame = document.createElement("iframe");
    frame.className = className; frame.setAttribute("sandbox", "allow-scripts"); frame.setAttribute("aria-label", name);
    return frame;
  };

  it("runs a page written in an answer on the stage, handing its code to the sandboxed document", () => {
    const { window, document } = boot();
    window.App.fileViewer = { open: vi.fn() };
    window.App.fileKinds = { previews: () => true, describe: () => ({ label: "HTML" }) };
    window.App.agentWorkspace = { pageFrame: pageFrame(document) };
    const saved = [];
    window.HTMLAnchorElement.prototype.click = function () { saved.push([this.download, this.href]); };
    const source = "<script>window.top.ran = true</script><p>Loan</p>";
    window.App.attachments.openStored({ name: "page.html", title: "Loan calculator", mime: "text/html", htmlSource: source, outside: 0 });
    expect(document.getElementById("attachmentViewerModal").classList.contains("is-stage")).toBe(true);
    expect(document.getElementById("attachmentViewerTitle").textContent).toBe("Loan calculator");
    // Never the preview beside the chat, which would show its source.
    expect(window.App.fileViewer.open).not.toHaveBeenCalled();
    const body = document.getElementById("attachmentViewerBody");
    const frame = body.querySelector("iframe");
    expect([frame.getAttribute("sandbox"), frame.getAttribute("src"), frame.getAttribute("aria-label"), frame.className])
      .toEqual(["allow-scripts", "/agent/pages/written", "Loan calculator", "attachment-viewer-frame"]);
    expect(frame.hasAttribute("srcdoc")).toBe(false);
    expect(document.body.innerHTML).not.toContain("window.top.ran");
    expect(window.ran).toBeUndefined();
    const said = vi.spyOn(frame.contentWindow, "postMessage").mockImplementation(() => {});
    frame.dispatchEvent(new window.Event("load"));
    expect(said.mock.calls).toEqual([[{ consensPage: { source } }, "*"]]);
    expect(body.querySelector(".attachment-viewer-note")).toBeNull();
    const actions = [...body.querySelectorAll(".attachment-viewer-actions button")];
    expect(actions.map(button => button.textContent)).toEqual(["Download"]);
    actions[0].click();
    expect(saved).toEqual([["page.html", "blob:preview"]]);
  });

  it("says what a written page asks for elsewhere and does not get", () => {
    const { window, document } = boot();
    window.App.agentWorkspace = { pageFrame: pageFrame(document) };
    const note = outside => {
      window.App.attachments.openStored({ name: "page.html", title: "Page", mime: "text/html", htmlSource: "<p>x</p>", outside });
      return document.querySelector("#attachmentViewerBody .attachment-viewer-note")?.textContent;
    };
    expect(note(1)).toBe("This page runs without the network. One file it asks for at another address was not loaded.");
    expect(note(3)).toBe("This page runs without the network. 3 files it asks for at other addresses were not loaded.");
    expect(note(0)).toBeUndefined();
    // A newer page takes the stage: one frame at a time.
    expect(document.querySelectorAll("#attachmentViewerBody iframe")).toHaveLength(1);
  });

  // An SVG the agent shared is served as a download (agent_vm_tools.share).
  it("shows an SVG the agent shared as the picture diagram-render.js draws of it, with its download", async () => {
    const { window, document } = boot();
    const source = '<svg viewBox="0 0 24 12" onload="window.pwned=1"><path d="M1 1h22"/></svg>';
    const logo = { fileId: "f".repeat(32), name: "logo.svg", mime: "application/octet-stream", size: 70,
      title: "logo.svg", picture: "svg" };
    window.App.agentWorkspace = { openFile: vi.fn(async () => ({
      blob: new window.Blob([source], { type: "application/octet-stream" }), mime: "application/octet-stream" })) };
    const drawn = [];
    window.ConsensusDiagram = { request: text => {
      drawn.push(text);
      return { state: "drawn", done: Promise.resolve(), picture: { data: window.btoa('<svg xmlns="http://www.w3.org/2000/svg"/>') } };
    } };
    const body = document.getElementById("attachmentViewerBody");
    window.App.attachments.openStored({ ...logo, gallery: [logo], index: 0 });
    expect(document.getElementById("attachmentViewerModal").classList.contains("is-stage")).toBe(true);
    await vi.waitFor(() => expect(body.querySelector(".attachment-viewer-image")).not.toBeNull());
    expect(drawn).toEqual([source]);
    expect(body.querySelector(".attachment-viewer-image").src).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(body.querySelector(".attachment-viewer-image").classList.contains("is-drawing")).toBe(true);
    expect([...body.querySelectorAll(".attachment-viewer-action")].map(button => button.textContent))
      .toEqual(["Download", "Remove from chat"]);
    expect(window.pwned).toBeUndefined();
  });

  // The stage says how large a picture may become; the card around one
  // picture is the picture's size, not the window's.
  it("fits a card to one picture and waits small for gallery pictures", async () => {
    const { window, document } = boot();
    const body = document.getElementById("attachmentViewerBody");
    const card = body.parentElement;
    // The room a window of 1895 x 912 px leaves the stage (jsdom lays nothing out).
    const sized = (node, sizes) => Object.entries(sizes).forEach(([name, value]) =>
      Object.defineProperty(node, name, { configurable: true, get: () => value }));
    sized(body, { clientWidth: 1829, clientHeight: 789 });
    sized(card, { offsetWidth: 1831, clientWidth: 1829 });
    const fit = () => [card.classList.contains("is-fitted"), card.style.getPropertyValue("--viewer-fit-width"),
      card.style.getPropertyValue("--viewer-fit-height")];
    const image = () => body.querySelector(".attachment-viewer-image");
    const drawing = { name: "pelican.svg", title: "Pelican", mime: "image/svg+xml",
      data: window.btoa('<svg xmlns="http://www.w3.org/2000/svg"/>'), drawing: true, width: 546, height: 364 };
    window.App.attachments.openStored(drawing);
    // Until it is placed the card waits small, never at the window's size.
    expect(fit()).toEqual([true, "", ""]);
    await Promise.resolve();
    // Twice its own size fits: the card is that wide, with its border.
    expect([image().style.width, image().style.height]).toEqual(["1092px", "728px"]);
    expect(fit()).toEqual([true, "1094px", "728px"]);
    // A small one keeps a card wide enough for its title and its actions.
    window.App.attachments.openStored({ ...drawing, width: 24, height: 24 });
    await Promise.resolve();
    expect([image().style.width, fit()]).toEqual(["48px", [true, "322px", "48px"]]);
    // One that starts enlarged, to stay readable, keeps the room it pans in.
    window.App.attachments.openStored({ ...drawing, width: 4200, height: 600 });
    await Promise.resolve();
    expect([image().style.width, fit()]).toEqual(["1829px", [true, "1831px", "450px"]]);
    // Both galleries and single pictures wait small for their bytes.
    const shot = id => ({ fileId: id.repeat(32), name: `${id}.webp`, mime: "image/webp", size: 9, title: id });
    window.App.agentWorkspace = { openFile: vi.fn(async () => ({ blob: new window.Blob(["RIFF"], { type: "image/webp" }), mime: "image/webp" })) };
    window.App.attachments.openStored({ ...shot("a"), gallery: [shot("a"), shot("b")], index: 0 });
    expect(fit()).toEqual([true, "", ""]);
    window.App.attachments.openStored(shot("a"));
    expect(fit()).toEqual([true, "", ""]);
    await vi.waitFor(() => expect(image()).not.toBeNull());
  });

  // A picture in the viewer zooms (image-zoom.js).
  it("zooms into a picture, starts each picture fitted and pages by swipe only when it is fitted", async () => {
    const { window, document } = boot();
    const picture = id => ({ fileId: id.repeat(32), name: `picture-${id}.webp`, mime: "image/webp", size: 9, title: `Picture ${id}` });
    const gallery = [picture("a"), picture("b")];
    window.App.agentWorkspace = { openFile: vi.fn(async () => ({ blob: new window.Blob(["RIFF"], { type: "image/webp" }), mime: "image/webp" })) };
    const body = document.getElementById("attachmentViewerBody");
    const count = document.getElementById("attachmentViewerCount");
    const image = () => body.querySelector(".attachment-viewer-image");
    const swipe = (fromX, toX, second) => {
      const touch = (type, x, id = 1, primary = true) => {
        const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 100 });
        Object.defineProperties(event, { pointerId: { value: id }, pointerType: { value: "touch" }, isPrimary: { value: primary } });
        return event;
      };
      body.dispatchEvent(touch("pointerdown", fromX));
      if (second) body.dispatchEvent(touch("pointerdown", fromX + 40, 2, false));
      body.dispatchEvent(touch("pointerup", toX));
    };
    window.App.attachments.openStored({ ...gallery[0], gallery, index: 0 });
    await vi.waitFor(() => expect(image()).not.toBeNull());
    expect(image().style.touchAction).toBe("none");
    image().dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    expect(body.classList.contains("is-zoomed")).toBe(true);
    // Enlarged, a swipe or an arrow key moves the picture, not to the next
    // one; a pinch never pages.
    swipe(300, 100);
    expect(count.textContent).toBe("1 / 2");
    const arrow = new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
    document.body.dispatchEvent(arrow);
    expect(count.textContent).toBe("1 / 2");
    expect(arrow.defaultPrevented).toBe(true);
    document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: "0", bubbles: true }));
    expect(image().style.transform).toBe("");
    swipe(300, 100, true);
    expect(count.textContent).toBe("1 / 2");
    // Fitted, it pages; the next picture starts fitted.
    image().dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    document.getElementById("attachmentViewerNext").click();
    expect(count.textContent).toBe("2 / 2");
    expect(body.classList.contains("is-zoomed")).toBe(false);
    await vi.waitFor(() => expect(image()?.alt).toBe("picture-b.webp"));
    expect(image().style.transform).toBe("");
    swipe(300, 100);
    expect(count.textContent).toBe("2 / 2");
    swipe(100, 300);
    expect(count.textContent).toBe("1 / 2");
  });

  it("takes files dropped anywhere on the page, and never lets one replace it", async () => {
    const { window, document } = boot();
    const field = document.querySelector(".chat-input-container");
    field.getClientRects = () => [{}];
    let covered = false;
    window.App.composerKeys = { coveredNow: () => covered };
    window.auth = { currentUser: { uid: "u" } };
    window.pendingAttachments = [];
    const outside = document.getElementById("threadAskAttachments");
    const drag = (type, target = outside) => {
      const event = new window.Event(type, { bubbles: true, cancelable: true });
      event.dataTransfer = { types: ["Files"], files: [new window.File(["words"], "Notes.txt", { type: "text/plain" })], dropEffect: "" };
      target.dispatchEvent(event);
      return event;
    };
    const shows = () => field.classList.contains("is-image-dragover");
    drag("dragenter");
    expect(shows()).toBe(true);
    // From one element to the next the tone stays; out of the window it goes.
    drag("dragenter", document.body); drag("dragleave");
    expect(shows()).toBe(true);
    drag("dragleave", document.body);
    expect(shows()).toBe(false);

    covered = true;
    expect(drag("dragover").dataTransfer.dropEffect).toBe("none");
    expect(drag("drop").defaultPrevented).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(window.pendingAttachments).toHaveLength(0);
    covered = false;

    // A picture of the page dragged by a slip is no attachment.
    outside.dispatchEvent(new window.Event("dragstart", { bubbles: true }));
    drag("dragover");
    expect(shows()).toBe(false);
    outside.dispatchEvent(new window.Event("dragend", { bubbles: true }));

    drag("dragover");
    expect(drag("drop").defaultPrevented).toBe(true);
    expect(shows()).toBe(false);
    await vi.waitFor(() => expect(window.getAttachmentsPayload().map(file => file.name)).toEqual(["Notes.txt"]));
  });
});
