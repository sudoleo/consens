// =====================================================================
// attachments.js
// Datei-Anhaenge (jedes angemeldete Konto): Attach-Menue, Upload-/Paste-/
// Drop-Validierung, Chips, Bookmark-Vorschau-Chips und der Weg zur Vorschau
// (attachment-viewer.js).
// Exporte: window.pendingAttachments, window.renderAttachmentChips,
// window.getAttachmentsPayload, window.showBookmarkAttachments,
// window.App.attachments.
// Call-time-Abhaengigkeiten: window.auth, window.trackUmamiEvent,
// DOM (#attachTrigger, #attachMenu, #attachFileInput, #attachmentBar, ...).
// =====================================================================

(function (window, document) {
  // Telemetrie-Wrapper (entspricht trackAppEvent in app-core.js).
  function trackAppEvent(eventName, eventData = {}) {
    if (typeof window.trackUmamiEvent === "function") {
      window.trackUmamiEvent(eventName, eventData);
    }
  }

  // --- ATTACHMENTS (every signed-in account) ---
  const ATTACH_MAX_BYTES = 5 * 1024 * 1024;
  // Bilder werden vor dem Hochladen verkleinert, deshalb darf HIER mehr
  // reinkommen als rausgeht: ein Handyfoto hat 4-8 MB und soll nicht abgelehnt
  // werden, nur weil es aus der Kamera kommt. Was den Server erreicht, ist die
  // verkleinerte Fassung -- der Server erzwingt das noch einmal selbst.
  const IMAGE_MAX_INPUT_BYTES = 15 * 1024 * 1024;
  const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  // Die kanonischen Typen, die auch der Server kennt. Was der Browser sonst
  // noch meldet (text/markdown, text/csv, ...), fuehrt canonicalMime hierher
  // zurueck — der `accept`-Filter des Datei-Feldes ist weiterhin grosszuegiger.
  const ATTACH_ALLOWED_MIMES = ["application/pdf", DOCX_MIME, "text/plain", "image/png", "image/jpeg", "image/webp"];
  const ATTACH_TYPES_LABEL = "PDF, Word (.docx), TXT, MD, CSV, PNG, JPG, WebP";
  // Familien, deren aktuell effektives Modell keine Anhaenge lesen kann.
  function attachmentBlockedFamilies() {
    const app = window.App;
    if (app?.agentMode?.isAgentComposer?.() ?? app?.agentChat?.isSelected?.()) return [];
    return (window.App?.modelPrefs || []).filter(pref => {
      const model = document.getElementById(pref.selectId)?.value;
      const accepts = typeof window.App?.modelAcceptsAttachments === "function"
        ? window.App.modelAcceptsAttachments(pref, model)
        : pref.handlesAttachments !== false;
      return !accepts;
    });
  }

  function attachmentBlockMessage(families) {
    const names = families.map(pref => pref.label);
    if (!names.length) return "";
    const listed = names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
    const verb = names.length === 1 ? "is" : "are";
    const pronoun = names.length === 1 ? "its" : "their";
    return `${listed} ${verb} paused for this question because ${pronoun} API cannot read `
      + `attachments. Remove the files to use ${listed} again.`;
  }
  window.pendingAttachments = [];

  // The same file has separate objects for the draft, upload and message.
  // Keep the link local: neither the request nor a bookmark needs a preview key.
  let localKeys = new WeakMap(), nextLocalKey = 0;
  function identify(file, item) {
    if (!localKeys.has(file)) localKeys.set(file, String(++nextLocalKey));
    localKeys.set(item, localKeys.get(file));
    return item;
  }

  (function initAttachments() {
    const trigger = document.getElementById("attachTrigger");
    const menu = document.getElementById("attachMenu");
    const uploadOption = document.getElementById("attachUploadOption");
    const queueOption = document.getElementById("attachQueueOption");
    const fileInput = document.getElementById("attachFileInput");
    const bar = document.getElementById("attachmentBar");
    const inputContainer = document.querySelector(".chat-input-container");
    const questionInput = document.getElementById("questionInput");
    if (!trigger || !menu || !uploadOption || !fileInput || !bar) return;

    const ATTACH_MAX_FILES = Number(bar.dataset.maxFiles);
    const compareBytes = Number(bar.dataset.compareBytes);

    // Every import belongs to the tray of the draft it was added to. The tray
    // on the composer keeps its files in window.pendingAttachments
    // (``files`` is null); one put aside with its chat (exchange) keeps them
    // itself, so a file still being read then arrives in its own chat. A tray
    // given up (send, an account change) takes nothing any more, and its files
    // no longer count against the next draft's limit. ``reads`` are pickers of
    // the iPhone app whose files are not here yet; a file being read lies in
    // the list itself, as a loading chip at the place it was picked for.
    let tray = { reads: 0, files: null };
    let session = {
      uid: window.auth?.currentUser?.uid || window.App?.expectedSession?.()?.uid,
      generation: window.App?.authState?.generation
    };
    const pickers = new Map();
    let dragOver = null, dragFromPage = false;
    // Auswahlzustand je blockierter Familie vor dem Anhang.
    const selectionBeforeAttachment = new Map();
    // Waehrend des Abgebens beim Senden ist der Composer zwar leer, die Dateien
    // sind aber gerade RAUSGEGANGEN: der Lauf-Block bleibt dann bestehen.
    let detachingForSend = false;

    function hasSendableAttachments() {
      return (window.pendingAttachments || []).some(function (att) {
        return !att.previewOnly && !!att.data;
      });
    }

    // The line belongs to the run mode as much as to the files: a restored
    // draft stands there before the mode is known, and switching the mode
    // changes nothing about the files.
    function renderProviderNotice(families, incompatible) {
      const words = incompatible && families.length
        ? families.map(family => family.label).join(", ") + " paused · No attachment support" : "";
      let notice = document.getElementById("attachmentProviderNotice");
      if (!words) { notice?.remove(); return; }
      if (!notice) {
        notice = document.createElement("p");
        notice.id = "attachmentProviderNotice";
        notice.className = "attachment-provider-notice";
        notice.setAttribute("role", "status");
        notice.setAttribute("aria-live", "polite");
        bar.after(notice);
      }
      if (notice.dataset.words !== words) {
        notice.dataset.words = words;
        notice.textContent = words;
        notice.title = attachmentBlockMessage(families);
      }
    }

    function syncLimitNotice() {
      const compare = !(window.App?.agentMode?.isAgentComposer?.() ?? window.App?.agentChat?.isSelected?.());
      const files = chips.filter(({ chip, att }) => !chip.hidden && !att.previewOnly && att.data && !window.App.passages?.removing?.(att)).map(({ att }) => att);
      const warning = files.length > ATTACH_MAX_FILES ? limitMessage()
        : compare && files.reduce((total, file) => total + file.size, 0) > compareBytes
          ? translated("The attachments are too large together. The limit is 6 MB per question.") : "";
      let notice = document.getElementById("attachmentLimitNotice");
      if (warning) {
        if (!notice) {
          notice = document.createElement("p");
          notice.id = "attachmentLimitNotice";
          notice.className = "attachment-provider-notice";
          notice.setAttribute("role", "status");
          bar.after(notice);
        }
        notice.textContent = warning;
      } else notice?.remove();
    }

    function syncAttachmentCompatibility() {
      const families = attachmentBlockedFamilies();
      const blockedIds = new Set(families.map(family => family.checkId));
      const incompatible = hasSendableAttachments();
      const paused = families.filter(({ checkId }) =>
        selectionBeforeAttachment.get(checkId) ?? document.getElementById(checkId)?.checked);
      renderProviderNotice(paused, incompatible);
      syncLimitNotice();
      const message = attachmentBlockMessage(families);

      (window.App?.modelPrefs || []).forEach(family => {
        const checkbox = document.getElementById(family.checkId);
        if (!checkbox) return;
        const label = document.querySelector(`label[for='${family.checkId}']`);
        const responseBox = document.getElementById(family.responseId);
        const excludeButton = responseBox?.querySelector(".exclude-btn");

        if (incompatible && blockedIds.has(family.checkId)) {
          if (!selectionBeforeAttachment.has(family.checkId)) {
            selectionBeforeAttachment.set(family.checkId, checkbox.checked);
          }
          if (checkbox.checked) {
            window.App?.setModelSelectionState?.(family.responseId, false, {
              persist: false,
              syncCheckbox: true,
              animate: true
            });
          }
          checkbox.disabled = true;
          if (paused.includes(family)) checkbox.setAttribute("aria-describedby", "attachmentProviderNotice");
          if (label) {
            label.classList.add("is-attachment-incompatible");
            label.title = message;
          }
          if (excludeButton) {
            excludeButton.disabled = true;
            excludeButton.title = message;
            excludeButton.setAttribute("aria-label", message);
          }
          return;
        }

        if (selectionBeforeAttachment.has(family.checkId)) {
          checkbox.disabled = false;
          checkbox.removeAttribute("aria-describedby");
        }
        if (label) label.classList.remove("is-attachment-incompatible");
        if (excludeButton) excludeButton.disabled = false;

        // Der Composer ist leer, WEIL der Nutzer die Dateien entfernt hat: der
        // naechste Lauf geht ohne Anhaenge raus, also faellt auch der Lauf-Block.
        // Beim Senden (detachingForSend) ist der Composer ebenfalls leer, die
        // Dateien sind aber gerade mit der Frage rausgegangen — dort bleibt der
        // Block bis zum naechsten Senden stehen.
        // Solange eine Datei noch gelesen wird, steht nicht fest, ob der
        // naechste Lauf ohne Anhaenge rausgeht.
        if (!detachingForSend && !window.pendingAttachments.some(att => att.loading)) {
          window.App?.setRunModelBlock?.(family.responseId, false);
        }

        if (selectionBeforeAttachment.has(family.checkId)) {
          const shouldRestore = selectionBeforeAttachment.get(family.checkId);
          selectionBeforeAttachment.delete(family.checkId);
          window.App?.setModelSelectionState?.(family.responseId, shouldRestore, {
            persist: false,
            syncCheckbox: true,
            animate: true
          });
        }
      });
    }

    // The (+) menu is one of the app's popovers (App.popover): opening it
    // closes every other menu or card, it comes out of (+) and goes back
    // into it, and it belongs to the keyboard like the account menu: focus
    // goes to its first row, the arrows and Home/End move, Escape closes it
    // and gives focus back to (+), Tab leaves it.
    function menuItems() {
      return Array.from(menu.querySelectorAll(
        "button:not([hidden]):not(:disabled), label.attach-menu-toggle:not([hidden]) input:not(:disabled)"
      )).filter(function (item) { return !item.closest("[hidden]") && item.getClientRects().length > 0; });
    }

    // On the start screen the menu opens down from the centred composer. On
    // a short phone (320x568) its last rows lay below the screen edge, out
    // of reach of its own scroll; it ends above the edge and scrolls.
    // In a chat it opens upward with its own limit (shell.css). Measured
    // from the layout, not the box on screen: that is still mid-motion
    // (overlays.css), moved and scaled by up to 11px.
    function fitMenuToViewport() {
      menu.style.removeProperty("max-height");
      const viewport = window.visualViewport;
      const floor = (viewport ? viewport.offsetTop + viewport.height : window.innerHeight) - 12;
      const parent = menu.offsetParent;
      const top = parent ? parent.getBoundingClientRect().top + parent.clientTop + menu.offsetTop
        : menu.getBoundingClientRect().top;
      if (top + menu.offsetHeight > floor) menu.style.maxHeight = Math.max(160, Math.floor(floor - top)) + "px";
    }

    function setMenuOpen(open, options) {
      const focus = options && options.focus;
      if (menu.hidden === !open) {
        if (open && focus === "first") window.App?.popover?.focusItem(menu, menuItems, 0);
        return;
      }
      if (open) {
        // A sheet draws a hairline over a row that follows a row not
        // [hidden]; the workspace row is otherwise only gone by style.css
        // (.workspace-only) and would put one over the first row.
        if (queueOption) queueOption.hidden = !window.App?.agentChat?.canQueue?.();
        const workspaceRow = document.getElementById("attachWorkspaceOption");
        if (workspaceRow) workspaceRow.hidden = !document.body.classList.contains("viewer-has-workspace");
        window.App?.popover?.opened(menu, { trigger: trigger });
      } else window.App?.popover?.closed(menu);
      menu.hidden = !open;
      if (open) fitMenuToViewport();
      trigger.setAttribute("aria-expanded", String(open));
      trigger.classList.toggle("is-open", open);
      if (inputContainer) inputContainer.classList.toggle("attach-menu-open", open);
      // Genau EIN Popup im Composer: der Modell-Picker stoppt auf seinem
      // Trigger die Propagation, also erreicht ihn unser document-Listener nie
      // — er muss hier ausdruecklich zugemacht werden.
      if (open) window.App?.collapseExpandedModelPicker?.();
      if (open && focus === "first") window.App?.popover?.focusItem(menu, menuItems, 0);
      if (open && focus === "last") window.App?.popover?.focusItem(menu, menuItems, -1);
      if (!open && focus === "trigger") trigger.focus({ preventScroll: true });
    }

    window.App?.popover?.register(menu, { close: function () { setMenuOpen(false); } });
    window.App?.popover?.menuKeys(menu, {
      items: menuItems,
      close: function (options) { setMenuOpen(false, { focus: options && options.focus ? "trigger" : null }); },
      opener: trigger,
    });

    // Andere Composer-Popups schliessen dieses Menue ueber window.App.
    window.App = window.App || {};
    window.App.closeAttachMenu = function () {
      if (!menu.hidden) setMenuOpen(false);
    };

    // A pointer press leaves the focus where the pointer is (no ring jumps
    // into the menu); a key press (Enter, Space: detail 0) goes in.
    trigger.addEventListener("click", function (event) {
      event.stopPropagation();
      setMenuOpen(menu.hidden, { focus: event.detail === 0 ? "first" : null });
    });
    trigger.addEventListener("keydown", function (event) {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      setMenuOpen(true, { focus: event.key === "ArrowDown" ? "first" : "last" });
    });

    document.addEventListener("click", function (event) {
      if (!menu.hidden && !menu.contains(event.target) && event.target !== trigger) {
        setMenuOpen(false);
      }
    });

    // Escape from anywhere else (the field, (+) itself) closes the menu too,
    // and focus goes back to (+) if it was in the menu.
    document.addEventListener("keydown", function (event) {
      if (event.key !== "Escape" || event.defaultPrevented || menu.hidden) return;
      const inside = menu.contains(document.activeElement);
      setMenuOpen(false, { focus: inside || document.activeElement === trigger ? "trigger" : null });
    });

    // A chip's or a stored file's preview (attachment-viewer.js), loaded with
    // the first one. A document goes on to the preview beside the chat, which
    // then is on its way at the same time.
    function openAttachmentViewer(att) {
      if (window.App.fileKinds?.previews(att)) window.App.later?.load("file-viewer", { quiet: true });
      window.App.attachmentViewer?.open(att);
    }
    function readDataUrl(blob) {
      return new Promise(function (resolve, reject) {
        const reader = new FileReader();
        reader.onload = function () { resolve(String(reader.result || "")); };
        reader.onabort = reader.onerror = function () { reject(new Error("This file can’t be previewed here.")); };
        reader.readAsDataURL(blob);
      });
    }

    // Files are open to every account: they are paid from the same account
    // as the question. They still need an account,
    // so a guest is asked to sign in instead of seeing a file picker.
    function canAttach() {
      return Boolean(window.auth?.currentUser);
    }
    // The login dialog with the reason, as at every door a guest meets
    // (App.askToLogIn). The focus goes back to (+),
    // whose menu closes.
    function showAttachmentSignIn(source) {
      setMenuOpen(false);
      trackAppEvent("app_attachment_locked_click", { source: source });
      window.App?.composerInvite?.wantFiles?.(source);
      if (window.App?.askToLogIn) window.App.askToLogIn("Log in to add files.", { trigger, source: "attachments" });
      else window.App?.showPopup?.("Log in to add files.");
    }

    // The ways to attach, as the device offers them: a tile is only there if
    // it opens what it names. A phone's browser opens its camera or its
    // image picker straight from an input (capture, accept). In the iPhone
    // app the app opens them itself (native-bridge.js "pick-files"): WebKit
    // tells the app neither accept nor capture, so every input there opened
    // the same question first. Without either (a desktop, an older app)
    // there is Files alone, and it takes pictures too.
    const cameraOption = document.getElementById("attachCameraOption");
    const photosOption = document.getElementById("attachPhotosOption");
    const photoInput = document.getElementById("attachPhotoInput");
    const cameraInput = document.getElementById("attachCameraInput");
    const DOCUMENT_ACCEPT = ".pdf,.docx,.txt,.md,.csv,application/pdf," + DOCX_MIME + ",text/plain,text/markdown,text/csv";
    function attachSources() {
      const native = window.App?.native;
      if (native) {
        const picks = native.can("pick-files");
        return { camera: picks, photos: picks, native: picks };
      }
      const capture = Boolean(cameraInput && photoInput && "capture" in HTMLInputElement.prototype);
      return { camera: capture, photos: capture, native: false };
    }
    const sources = attachSources();
    if (cameraOption) cameraOption.hidden = !sources.camera;
    if (photosOption) photosOption.hidden = !sources.photos;
    // Beside Photos and Camera, Files is for documents: iOS opens its file
    // browser at once for those, but asks between the photo library, the
    // camera and files first as soon as pictures are accepted.
    if (sources.photos && !sources.native) fileInput.accept = DOCUMENT_ACCEPT;

    function freeSlots(own = tray, edit) {
      // A sent photo stays recoverable until its receipt. It already belongs
      // to another message and must not consume a slot in this draft.
      const reserved = own === tray ? window.App.agentChat?.waitingAttachments?.() : null;
      const files = filesOf(own);
      const replacing = edit ? files.filter(file => edit.removed.has(file)).length : 0;
      return Math.max(0, ATTACH_MAX_FILES - files.length + replacing + (reserved?.length || 0) - own.reads);
    }

    // source: "camera", "photos" or "files".
    async function pick(source, target = {}) {
      const telemetry = source === "files" ? "picker" : source;
      if (!canAttach()) {
        showAttachmentSignIn(telemetry);
        return;
      }
      const owner = importSession();
      const passage = target.passage || window.App.quote?.link?.();
      setMenuOpen(false);
      if (!sources.native) {
        const input = source === "camera" ? cameraInput : source === "photos" ? photoInput : fileInput;
        // A browser may close a file dialog without a change or cancel
        // event. Keep its draft alive, but never block Send on that event.
        endPicker(input);
        tray.picks = (tray.picks || 0) + 1;
        pickers.set(input, { tray, owner, passage, ...target });
        input.click();
        return;
      }
      const count = freeSlots(tray, target.edit);
      if (count <= 0) {
        sayAttachmentProblem(limitMessage());
        return;
      }
      // The app sends a file over the largest one the page takes without its
      // bytes; addFiles names it as too large.
      const own = tray;
      own.reads++;
      let files, slots = [];
      try {
        files = await window.App.native.pickFiles({ source, count, maxBytes: IMAGE_MAX_INPUT_BYTES,
          onPicked: picked => { if (current(owner)) slots = reserve(picked, { source: telemetry, tray: own, passage, ...target }); } });
      } catch (error) {
        for (const slot of slots) if (slot) finishImport(own, slot);
        const next = destination(own);
        next.missed = (next.missed || 0) + 1;
        if (next === tray && current(owner)) {
          sayAttachmentProblem(error && error.code === "unsupported" && source === "camera"
            ? "This device has no camera." : (error && error.message) || "The files couldn’t be opened. Try again.");
        }
        return;
      } finally {
        destination(own).reads--;
        if (!files?.length) window.dispatchEvent(new CustomEvent("consensio:attachments-change"));
      }
      const next = destination(own);
      if (current(owner) && filesOf(next)) addFiles(files, { source: telemetry, tray: next, passage, ...target, slots });
    }

    queueOption?.addEventListener("click", function () {
      setMenuOpen(false);
      window.App.agentChat?.steer({ afterAnswer: true });
    });
    uploadOption.addEventListener("click", function () { pick("files"); });
    cameraOption?.addEventListener("click", function () { pick("camera"); });
    photosOption?.addEventListener("click", function () { pick("photos"); });

    function isDriveFile(att) {
      return Boolean(att && att.origin && att.origin.source === "google_drive");
    }

    function formatFileSize(bytes) {
      if (bytes >= 1024 * 1024) return window.App.format.number(bytes / (1024 * 1024), { digits: 1 }) + " MB";
      return Math.max(1, Math.round(bytes / 1024)) + " KB";
    }

    // A name, size and MIME type can describe several different screenshots.
    // Once stored, only the file ID identifies a picture.
    const sentImages = new Map();
    const storedImages = new Map();
    // Each holds whole pictures as data: URLs, a megabyte and more each, for
    // the whole session: on a phone, every chat with pictures opened since
    // the last reload. The newest are kept; an older stored one loads again.
    const KEPT_IMAGES = 24;
    function keepImage(images, key, value) {
      images.delete(key);
      images.set(key, value);
      while (images.size > KEPT_IMAGES) images.delete(images.keys().next().value);
    }
    function viewerKey(att) {
      return [att.name, att.size || 0, att.mime].join("|");
    }
    // Files of a sent Agent message still on their way to the chat, per run
    // (agent-workspace.js upload).
    const uploadingRuns = new Map();
    function isUploading(key) {
      for (const keys of uploadingRuns.values()) if (keys.has(key)) return true;
      return false;
    }
    function markChipUploading(chip, on) {
      chip.classList.toggle("is-uploading", on);
      if (on) chip.setAttribute("aria-busy", "true"); else chip.removeAttribute("aria-busy");
    }
    function markUploading(owner, files) {
      const keys = new Set((files || []).map(file => localKeys.get(file)).filter(Boolean));
      if (keys.size) uploadingRuns.set(owner, keys); else uploadingRuns.delete(owner);
      document.querySelectorAll(".message-attachments .attachment-chip[data-attachment-key]").forEach(function (chip) {
        markChipUploading(chip, isUploading(chip.dataset.attachmentKey));
      });
    }
    function storedImage(fileId) {
      let load = storedImages.get(fileId);
      if (!load) {
        load = window.App?.agentWorkspace?.openFile
          ? window.App.agentWorkspace.openFile(fileId).then(function (file) {
            if ((file.mime || file.blob.type || "").indexOf("image/") !== 0) throw new Error("Not an image");
            // A data: URL like the viewer: the CSP's img-src allows data:,
            // not blob:, so a blob URL tile failed and fell back to "IMG".
            return readDataUrl(file.blob);
          })
          : Promise.reject(new Error("Files are not available"));
        // A failed load (chat changed, file removed) may be retried later.
        load.catch(function () { if (storedImages.get(fileId) === load) storedImages.delete(fileId); });
      }
      keepImage(storedImages, fileId, load);
      return load;
    }
    function imageTile(chip, att, icon) {
      const img = document.createElement("img");
      img.className = "attachment-chip-thumb";
      img.alt = att.name;
      img.decoding = "async";
      chip.classList.add("is-image-tile");
      chip.title = att.name;
      const fallback = function () {
        chip.classList.remove("is-image-tile", "is-thumb-loading");
        img.replaceWith(icon);
        chip.querySelector(".attachment-passage")?.remove();
      };
      const number = pictureNumber(att.name);
      if (number) {
        // The name of the picture says it as well.
        const tag = Object.assign(document.createElement("span"), { className: "attachment-passage", textContent: String(number) });
        tag.setAttribute("aria-hidden", "true");
        chip.append(tag);
      }
      const known = att.fileId ? storedImages.get(att.fileId) : sentImages.get(att.localKey);
      if (typeof known === "string") {
        img.src = known;
      } else {
        // Until the stored file is here the tile is a quiet placeholder: an
        // <img> with a name and no source drew the browser's broken-image
        // glyph and the file name for the second an old chat took to load.
        img.alt = "";
        chip.classList.add("is-thumb-loading");
        const session = localKeys;
        storedImage(att.fileId).then(function (url) {
          if (session !== localKeys) return fallback();
          img.addEventListener("load", function () {
            img.alt = att.name;
            chip.classList.remove("is-thumb-loading");
            if (img.animate && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
              img.animate([{ opacity: 0 }, { opacity: 1 }], {
                duration: window.App?.motion?.ms?.("state") ?? 200,
                easing: window.App?.motion?.ease?.("out") ?? "ease-out"
              });
            }
          }, { once: true });
          img.src = url;
        }, fallback);
      }
      img.addEventListener("error", fallback, { once: true });
      return img;
    }

    // Baut den Chip einer Datei. `readonly` macht ihn zum reinen
    // Anzeigeelement: kein Viewer, kein Entfernen — so haengt er an einer
    // bereits gesendeten Nachricht, deren Datei es nicht mehr gibt.
    function buildAttachmentChip(att, options) {
      const readonly = Boolean(options && options.readonly);
      const chip = document.createElement("div");
      chip.className = "attachment-chip";
      if (att.previewOnly) chip.classList.add("is-preview-only");

      if (!att.previewOnly && att.mime.indexOf("image/") === 0 && att.data) {
        const img = document.createElement("img");
        img.className = "attachment-chip-thumb";
        img.alt = "";
        img.decoding = "async";
        img.src = "data:" + att.mime + ";base64," + att.data;
        chip.appendChild(img);
      } else {
        // Die Plakette traegt keine Typfarbe (monochrome
        // App): der Dateityp steht als Text darin, nicht in einem Farbton.
        const icon = document.createElement("span");
        icon.className = "attachment-chip-icon";
        icon.textContent = chipIconLabel(att.mime);
        const tile = readonly && !att.previewOnly && att.mime.indexOf("image/") === 0
          && (att.fileId || sentImages.has(att.localKey));
        chip.appendChild(tile ? imageTile(chip, att, icon) : icon);
      }

      const meta = document.createElement("span");
      meta.className = "attachment-chip-meta";
      const nameEl = document.createElement("span");
      nameEl.className = "attachment-chip-name";
      nameEl.textContent = att.name;
      nameEl.setAttribute("data-tooltip-overflow", "");
      const sizeEl = document.createElement("span");
      sizeEl.className = "attachment-chip-size";
      // A file from Google Drive is an ordinary file of the message; only its
      // origin is named, because Google data changes the chat's rules.
      const fromDrive = isDriveFile(att);
      if (fromDrive) chip.classList.add("is-drive");
      if (att.loading) {
        chip.classList.add("is-loading");
        sizeEl.textContent = fromDrive ? "Loading from Google Drive…" : "Loading…";
      } else if (att.error) {
        // Agent uploads keep a rejected file in the composer with the server's
        // reason, so the user can remove or replace it and send again.
        chip.classList.add("has-error");
        sizeEl.textContent = "Couldn’t upload · " + att.error;
        sizeEl.title = att.error;
      } else if (readonly) {
        sizeEl.textContent = att.size ? formatFileSize(att.size) : "";
      } else {
        sizeEl.textContent = att.previewOnly
          ? (att.size ? formatFileSize(att.size) + " · saved chat" : "saved chat")
          : formatFileSize(att.size);
      }
      if (fromDrive && !att.loading && !att.error) {
        sizeEl.textContent = "Google Drive" + (sizeEl.textContent ? " · " + sizeEl.textContent : "");
      }
      meta.appendChild(nameEl);
      meta.appendChild(sizeEl);
      chip.appendChild(meta);
      // A sent file without its stored id may still be uploading (markUploading).
      if (readonly && !att.fileId && att.localKey) {
        chip.dataset.attachmentKey = att.localKey;
        const status = document.createElement("span");
        status.className = "attachment-chip-status";
        status.textContent = "Uploading…";
        meta.appendChild(status);
        markChipUploading(chip, isUploading(chip.dataset.attachmentKey));
      }

      // Older image uploads carry a capability note, not a reading limit.
      const warnings = Array.isArray(att.warnings)
        ? att.warnings.filter(w => w && !String(w).startsWith("Visual content is sent only to models")) : [];
      if (readonly && warnings.length) {
        // Agent files that were only partly readable (scans, limits) say so
        // on the message they were sent with, not only in the files list.
        chip.classList.add("has-warning");
        const badge = document.createElement("span");
        badge.className = "attachment-chip-warning";
        badge.textContent = "Partly read";
        badge.title = warnings.join(" ");
        meta.appendChild(badge);
        chip.setAttribute("aria-label", att.name + ", only partly readable: " + warnings.join(" "));
        chip.setAttribute("role", "group");
      }

      // A sent message's file can only be opened again when it was stored
      // (Agent chats); other sent chips are plain labels. A file still
      // loading from Drive has nothing to preview yet.
      if (att.loading && !readonly) {
        // Reserve exactly the preview's height while the picker reads the
        // file. The native editor uses the height of this row as its inset.
        const pending = document.createElement("span");
        pending.className = "attachment-chip-preview is-pending";
        pending.append(...chip.childNodes);
        chip.append(pending);
        return chip;
      }
      if ((readonly && !att.fileId) || att.loading) return chip;
      if (readonly) chip.removeAttribute("role");

      // Preview and removal are sibling buttons, never nested controls.
      const preview = document.createElement("button");
      preview.type = "button";
      preview.className = "attachment-chip-preview";
      if (att.fileId) preview.dataset.dialogKey = "attachment:" + att.fileId;
      preview.setAttribute("aria-label", chip.getAttribute("aria-label")
        ? "Preview " + chip.getAttribute("aria-label")
        : "Preview " + att.name + (att.size ? ", " + formatFileSize(att.size) : ""));
      chip.removeAttribute("aria-label");
      preview.append(...chip.childNodes);
      chip.appendChild(preview);
      preview.addEventListener("click", function () {
        // The chip gets the focus back when the preview closes, also where
        // a click does not focus a button (Safari).
        const item = { ...att, ...(chip._picture && window.App.agentWorkspace?.picturesFrom?.(chip)), trigger: preview };
        if (!readonly && att.data && !att.previewOnly) {
          const own = tray;
          item.draftPicture = { file: att, key: window.App.composerDrafts?.current(), here: () => tray === own, limit: ATTACH_MAX_BYTES };
        }
        openAttachmentViewer(item);
      });
      // Among the pictures of the chat that its viewer pages through.
      if (readonly && att.mime.indexOf("image/") === 0) {
        chip._picture = { fileId: att.fileId, name: att.name, mime: att.mime, size: att.size, title: att.name, origin: att.origin };
      }
      return chip;
    }

    // Anhaenge einer bereits gesendeten Frage. Sie stehen im Thread an ihrer
    // Nachricht und sind reine Metadaten — die Dateien selbst sind mit dem
    // Lauf rausgegangen und werden nicht aufbewahrt.
    function renderMessageAttachments(container, attachmentsMeta) {
      if (!container) return 0;
      container.innerHTML = "";
      const items = (Array.isArray(attachmentsMeta) ? attachmentsMeta : [])
        .filter(function (item) { return item && item.name; });
      items.forEach(function (item) {
        container.appendChild(buildAttachmentChip({
          name: String(item.name),
          mime: String(item.mime || ""),
          size: Number(item.size) || 0,
          warnings: Array.isArray(item.warnings) ? item.warnings.map(String).slice(0, 5) : [],
          // Agent uploads stay in their chat, so the chip can open them again.
          localKey: localKeys.get(item),
          fileId: /^[a-f0-9]{32}$/.test(String(item.id || "")) ? String(item.id) : "",
          origin: item.source === "google_drive" || item.kind === "drive_file" || item.origin?.source === "google_drive"
            ? { source: "google_drive" } : null,
          data: null
        }, { readonly: true }));
      });
      container.hidden = items.length === 0;
      return items.length;
    }

    // Beim Senden gibt der Composer seine Anhaenge ab: die Chips wandern an
    // die Nachricht, das Feld startet leer in die naechste Frage. Ein Anhang,
    // der nach dem Senden ueber dem leeren Feld haengen bleibt, behauptet
    // sonst, er gehoere zur naechsten Frage — mitgeschickt wurde er aber mit
    // der letzten.
    // Was von den Anhaengen an der Nachricht haengen bleibt: reine Metadaten.
    // Die Blase der gerade abgeschickten Frage braucht sie schon, BEVOR der
    // Composer die Dateien abgibt.
    function messageMeta(files = window.pendingAttachments) {
      return (files || [])
        .filter(function (att) { return !att.previewOnly && att.data; })
        .map(function (att) {
          const meta = identify(att, { name: att.name, mime: att.mime, size: att.size || 0 });
          if (att.mime.indexOf("image/") === 0) keepImage(sentImages, localKeys.get(meta), "data:" + att.mime + ";base64," + att.data);
          if (isDriveFile(att)) meta.origin = { source: "google_drive" };
          return meta;
        });
    }

    // What a message of files alone says: their names. A run needs a
    // question, and a name is the user's own, not words put in their mouth
    // (a user typed "." to send a screenshot).
    function messageText(files = window.pendingAttachments) {
      return (files || [])
        .filter(function (att) { return !att.previewOnly && att.data; })
        .map(function (att) { return String(att.name || "").trim(); })
        .filter(Boolean)
        .join(", ");
    }

    function detachForMessage(files) {
      // A paused message shares the tray with other drafts. An import begun
      // while the offline outbox stored this selection belongs to those.
      if (!files) invalidateImports();
      const meta = messageMeta(files);
      if (window.pendingAttachments.length && (!files || files.length)) {
        window.pendingAttachments = files ? window.pendingAttachments.filter(file => !files.includes(file)) : [];
        detachingForSend = true;
        try {
          renderAttachmentChips();
        } finally {
          detachingForSend = false;
        }
      }
      return meta;
    }

    // Completing a file must not decode the other photos again, or take
    // focus from their buttons. Never keep a file after its chip is gone.
    let chips = [];
    // Keep the original with its draft for undo, reload and a failed send.
    // A waiting message already shows it, so it isn't a new attachment.
    function syncQueued() {
      if (!chips.length) { if (!bar.hidden) bar.hidden = true; return; }
      const reserved = window.App.agentChat?.waitingAttachments?.() || [];
      let any = false;
      for (const { att, chip } of chips) {
        const hidden = reserved.includes(att);
        if (chip.hidden !== hidden) chip.hidden = hidden;
        if (!hidden) any = true;
      }
      if (bar.hidden === any) bar.hidden = !any;
    }
    function syncPassages() {
      for (const { att, chip } of chips) {
        const passage = window.App.quote?.numberOf?.(att.passage);
        const number = passage || pictureNumber(att.name);
        let tag = chip.querySelector(".attachment-passage");
        if (!number) { tag?.remove(); continue; }
        if (!tag) {
          tag = document.createElement("span");
          tag.className = "attachment-passage";
          chip.append(tag);
        }
        tag.textContent = String(number);
        tag.title = passage ? translated("Passage {number}", { number }) : pictureLabel(number);
        tag.setAttribute("role", "img");
        tag.setAttribute("aria-label", tag.title);
      }
    }

    function renderAttachmentChips() {
      const items = window.pendingAttachments;

      const before = chips;
      chips = items.map(function (att) {
        const state = [att.name, att.mime, att.size, att.loading, att.error, att.previewOnly, att.data, att.fileId, isDriveFile(att)];
        const kept = before.findIndex(item => item.att === att && item.state.every((value, i) => value === state[i]));
        if (kept >= 0) return before.splice(kept, 1)[0];
        const chip = buildAttachmentChip(att);
        chip.classList.toggle("attachment-picture", att.mime.startsWith("image/") && !att.error && !isDriveFile(att));

        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "attachment-chip-remove";
        removeBtn.title = "Remove attachment";
        removeBtn.setAttribute("aria-label", "Remove " + att.name);
        removeBtn.innerHTML = window.App?.closeIcon?.() || "";
        removeBtn.addEventListener("click", function (event) {
          event.stopPropagation();
          const index = chips.findIndex(item => item.chip === chip);
          if (index < 0 || window.pendingAttachments[index] !== att) return;
          window.pendingAttachments.splice(index, 1);
          unpoint(att);
          renderAttachmentChips();
          const next = (chips.slice(index).find(item => !item.chip.hidden) || chips.findLast(item => !item.chip.hidden))?.chip.querySelector(".attachment-chip-remove");
          (next || trigger).focus({ preventScroll: true });
        });
        chip.appendChild(removeBtn);

        return { att, state, chip };
      });
      for (const { chip } of before) chip.remove();
      let next = bar.firstElementChild;
      for (const { chip } of chips) {
        if (chip === next) next = next.nextElementSibling;
        else bar.insertBefore(chip, next);
      }

      syncQueued();
      syncPassages();
      syncAttachmentCompatibility();
      // Files arriving from the picker/paste must stay visible on mobile,
      // even if the composer collapsed while the file was being read.
      if (!bar.hidden) window.App?.composer?.expand?.();
      // A Drive file brings Google data (consent, agent-google.js).
      window.dispatchEvent(new CustomEvent("consensio:attachments-change"));
    }

    // Another draft takes the composer (composer-drafts.js): its tray, null
    // for an empty one. Returns the tray that lay there, null when it was empty.
    function exchange(next) {
      const left = tray;
      left.files = window.pendingAttachments;
      tray = next || { reads: 0, files: null };
      window.pendingAttachments = tray.files || [];
      tray.files = null;
      if (left.files.length || window.pendingAttachments.length) renderAttachmentChips();
      if (tray.problem) {
        // Filling in the words of this draft clears the notice of the one before.
        const own = tray;
        queueMicrotask(() => {
          if (own !== tray || !own.problem) return;
          sayAttachmentProblem(own.problem);
          own.problem = "";
        });
      }
      return left.files.length || left.reads || left.picks || left.watch ? left : null;
    }

    window.renderAttachmentChips = renderAttachmentChips;
    window.App = window.App || {};
    window.App.attachments = {
      maxFiles: ATTACH_MAX_FILES,
      acceptsMime: mime => ATTACH_ALLOWED_MIMES.includes(canonicalMime(mime)),
      // A refused message may have returned beside a full second draft.
      overLimit(files = window.pendingAttachments) {
        if (files.length <= ATTACH_MAX_FILES) return false;
        sayAttachmentProblem(limitMessage());
        return true;
      },
      freeSlots,
      limitMessage,
      syncQueued() { syncQueued(); syncLimitNotice(); },
      syncPassages,
      bindPassage,
      detachForMessage: detachForMessage,
      // True while a picked/pasted/dropped file of the CURRENT draft is still
      // being read. Send waits for it then (imported), so a file can never
      // silently miss its question or land on the next one.
      isImporting: isImporting,
      // Resolves once nothing of this draft is being read any more: false where
      // a file did not make it, which is said at the composer, or where
      // another draft took the field.
      imported() {
        const own = tray, missed = own.missed || 0;
        return new Promise(resolve => {
          const end = value => {
            window.removeEventListener("consensio:attachments-change", check);
            resolve(value);
          };
          const check = () => {
            if (own !== tray) end(false);
            else if (!isImporting()) end((own.missed || 0) === missed);
          };
          window.addEventListener("consensio:attachments-change", check);
          check();
        });
      },
      messageMeta: messageMeta,
      messageText: messageText,
      // markUploading(runId, files): those files of the run's message are
      // still uploading ({name, size, mime}); an empty list ends it.
      markUploading: markUploading,
      // Only a successful upload can associate these exact bytes with the server ID.
      uploaded(file, id) {
        const image = sentImages.get(localKeys.get(file));
        if (image && /^[a-f0-9]{32}$/.test(id)) keepImage(storedImages, id, image);
      },
      // RunRegistry clones metadata and upload bytes independently.
      copyIdentity(file, copy) {
        if (localKeys.has(file)) localKeys.set(copy, localKeys.get(file));
      },
      // A stored Agent file in the viewer: picture, PDF or text, with
      // download and removal ({ fileId, name, mime, size }); or a picture
      // made in the page ({ name, mime, data, drawing, actions }).
      openStored: openAttachmentViewer,
      addPicture: addPicture,
      takesPictures: takesPictures,
      // For attachment-viewer.js: which file a chip stands for, and its type's short name.
      keyOf: viewerKey,
      kindLabel: chipIconLabel,
      // save(blob, name): App.saveFile (native-bridge.js, head bundle).
      save: window.App.saveFile,
      renderMessageAttachments: renderMessageAttachments,
      exchange: exchange,
      // Drive can return from an external consent dialog long after
      // this draft was sent or another chat took its place.
      watchDraft() {
        const own = tray;
        return own.watch ||= () => destination(own) === tray;
      },
      refreshCompatibility: syncAttachmentCompatibility
    };

    // Was der Browser als Typ meldet, ist je nach Betriebssystem verschieden:
    // dieselbe .md kommt als "text/markdown", "text/plain" oder ganz ohne Typ.
    // Der Server kennt nur die kanonischen Typen — ohne diese Tabelle fiel eine
    // .csv still aus dem gespeicherten Chat heraus, obwohl der Lauf mit ihr
    // funktioniert hat (dort entscheiden die Bytes, nicht die Client-Angabe).
    const ATTACH_MIME_ALIASES = {
      "text/markdown": "text/plain",
      "text/x-markdown": "text/plain",
      "text/csv": "text/plain",
      "application/csv": "text/plain",
      "image/jpg": "image/jpeg"
    };

    function canonicalMime(mime) {
      const normalized = String(mime || "").split(";")[0].trim().toLowerCase();
      return ATTACH_MIME_ALIASES[normalized] || normalized;
    }

    function inferMime(file) {
      const declared = canonicalMime(file.type);
      if (ATTACH_ALLOWED_MIMES.indexOf(declared) !== -1) return declared;
      const name = (file.name || "").toLowerCase();
      if (name.endsWith(".pdf")) return "application/pdf";
      if (name.endsWith(".docx")) return DOCX_MIME;
      if (name.endsWith(".txt") || name.endsWith(".md") || name.endsWith(".markdown") || name.endsWith(".csv")) return "text/plain";
      if (name.endsWith(".png")) return "image/png";
      if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
      if (name.endsWith(".webp")) return "image/webp";
      return null;
    }

    function chipIconLabel(mime) {
      if (mime.indexOf("image/") === 0) return "IMG";
      if (mime === DOCX_MIME) return "DOC";
      if (mime.indexOf("text/") === 0) return "TXT";
      return "PDF";
    }

    function imageExtension(mime) {
      if (mime === "image/jpeg") return "jpg";
      if (mime === "image/webp") return "webp";
      return "png";
    }

    function attachmentName(file, mime, source, index) {
      const originalName = String(file.name || "").trim();
      if (originalName) return originalName;
      if (source === "paste" && mime.startsWith("image/")) {
        return "pasted-image-" + Date.now() + (index ? "-" + (index + 1) : "") + "." + imageExtension(mime);
      }
      if (source === "paste") {
        const extension = mime === DOCX_MIME ? "docx" : mime === "application/pdf" ? "pdf" : "txt";
        return "pasted-file-" + Date.now() + "-" + (index + 1) + "." + extension;
      }
      return "image-" + Date.now() + (index ? "-" + (index + 1) : "") + "." + imageExtension(mime);
    }

    // Bilder duerfen groesser reinkommen, weil sie verkleinert wieder
    // rausgehen. Alles andere laesst sich nicht schrumpfen und behaelt die
    // harte Grenze.
    function maxInputBytes(mime) {
      return mime.indexOf("image/") === 0 ? IMAGE_MAX_INPUT_BYTES : ATTACH_MAX_BYTES;
    }

    function isImporting() {
      return tray.reads > 0 || (window.pendingAttachments || []).some(function (att) { return att.loading; });
    }

    function invalidateImports() {
      tray = { reads: 0, files: null };
    }
    // When two drafts are combined, outstanding reads of either tray
    // finish in the combined one, even across a second move.
    function destination(own) {
      while (own.movedTo) own = own.movedTo;
      return own;
    }
    function filesOf(own) {
      return own === tray ? window.pendingAttachments : own.files;
    }
    // Firebase sets the incoming identity before loading the account. Its
    // later publication must not cancel an import already begun for it.
    function importSession() {
      const uid = window.auth.currentUser.uid;
      if (session.uid !== uid || session.generation !== window.App.authState?.generation) resetSession(uid);
      return session;
    }
    function current(owner) {
      const user = window.auth?.currentUser;
      const state = window.App.authState;
      return owner === session && user && owner.uid === user.uid && user.emailVerified !== false
        && document.documentElement.dataset.authUnavailable !== "true"
        && (state?.isCurrent?.(owner.uid, owner.generation, user.uid) ?? owner.generation === state?.generation);
    }
    function resetSession(uid) {
      session = { uid, generation: window.App.authState?.generation };
      invalidateImports();
      if (window.pendingAttachments.some(att => att.loading)) {
        window.pendingAttachments = window.pendingAttachments.filter(att => !att.loading);
        renderAttachmentChips();
      }
      localKeys = new WeakMap();
      sentImages.clear();
      storedImages.clear();
      uploadingRuns.clear();
    }
    // A reset can precede publication or be the last event of the session.
    // Revoke outstanding pickers and detached trays even on a return to the same UID.
    window.addEventListener("consensio:run-registry-change", event => {
      if (event.detail?.type === "cleared") resetSession(window.App.authState?.uid);
    });
    window.addEventListener("consensio:auth-unavailable", () => resetSession(null));
    window.addEventListener("consensio:auth-state", event => {
      const uid = event.detail?.uid;
      if (!uid || uid !== session.uid || !current(session)) resetSession(uid);
    });

    // A file that cannot come along is said at the composer, once for the
    // whole drop, instead of one browser window per file.
    function sayAttachmentProblem(message) {
      if (window.App.passages?.showProblem?.(message)) return;
      if (window.App?.composerNotice) {
        window.App.composerNotice.show(message, { tone: "error", duration: 9000 });
      } else {
        window.App?.toast?.({ message: message, tone: "error" });
      }
    }
    function oversizeMessage(items) {
      if (items.length === 1) {
        const only = items[0];
        return "'" + only.name + "' is " + formatFileSize(only.size) + ". The limit is " + only.limitMb + " MB per file.";
      }
      const names = items.map(function (item) { return "'" + item.name + "' (" + formatFileSize(item.size) + ")"; });
      const limits = Array.from(new Set(items.map(function (item) { return item.limitMb; })));
      return names.slice(0, -1).join(", ") + " and " + names[names.length - 1]
        + " are over the limit of " + limits.join(" / ") + " MB per file.";
    }

    // The pictures of a message are numbered, so that its words can point at one: "[Image 2]" in the text is
    // the file "Image 2.png". The number is part of the name, for that is what every model is told of a file,
    // here, in a comparison and on the user's own computer.
    const NUMBERED = /^(?:Image|Bild) (\d+)(?= - |\.[a-z]+$|$)/i;
    // Names that say nothing: every clipboard picture and every photo of a camera has the same one.
    const NAMELESS = /^(?:image|photo|pasted-image-\d+(?:-\d+)?|image-\d+(?:-\d+)?)$/i;
    const pictureNumber = name => Number(NUMBERED.exec(name || "")?.[1]) || 0;
    const pictureLabel = number => translated("Image {n}", { n: number });
    function numbered(name, number) {
      const dot = name.lastIndexOf("."), ending = dot > 0 ? name.slice(dot) : "";
      // A picture that was in a message before brings its old number.
      const stem = (dot > 0 ? name.slice(0, dot) : name).replace(/^(?:Image|Bild) \d+(?: - |$)/i, "");
      return pictureLabel(number) + (!stem || NAMELESS.test(stem) ? "" : " - " + stem) + ending;
    }
    // It goes on through the chat: "Image 1" of a later message would be the second one of that name there.
    function nextNumber(files, inChat) {
      const sent = inChat && !document.body.classList.contains("is-hero")
        ? [...document.querySelectorAll(".message-attachments .attachment-chip.is-image-tile")].filter(chip => !chip.closest("[hidden]"))
        : [];
      return Math.max(0, ...files.map(file => pictureNumber(file.name)), ...sent.map(chip => pictureNumber(chip.title))) + 1;
    }
    // Where the caret is. On the iPhone the app keeps it, and the page has it since the last keystroke.
    function pointAt(slots) {
      const numbers = slots.map(slot => pictureNumber(slot.name)).filter(Boolean);
      if (!numbers.length || !questionInput || questionInput.disabled || questionInput.readOnly) return;
      const { value, selectionEnd } = questionInput, at = selectionEnd ?? value.length;
      questionInput.setSelectionRange(at, at);
      const words = numbers.map(number => "[" + pictureLabel(number) + "]").join(" ");
      const text = (at && !/\s/.test(value[at - 1]) ? " " : "") + words + (/\s/.test(value[at] || "") ? "" : " ");
      if (window.App.composerKeys?.insert) window.App.composerKeys.insert(questionInput, text);
      else replaceSelection(text, at, at);
    }
    // The words must not point at a picture that is not there.
    function unpoint(att) {
      const number = pictureNumber(att.name);
      if (!number || !questionInput || questionInput.disabled || questionInput.readOnly) return;
      const { value, selectionEnd } = questionInput;
      const without = text => text.replace(new RegExp("\\[(?:Image|Bild) " + number + "\\] ?", "g"), "");
      const next = without(value);
      if (next === value) return;
      const caret = without(value.slice(0, selectionEnd ?? value.length)).length;
      window.App.repress?.(without);
      questionInput.value = next;
      questionInput.setSelectionRange(caret, caret);
      questionInput.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }

    // Files can finish in any order. Each holds its
    // place in the list as a loading chip that can be removed, and the
    // finished file takes exactly that place.
    function finishImport(original, placeholder, attachment) {
      const own = destination(original);
      const list = filesOf(own);
      if (!list) return false;
      const index = list.indexOf(placeholder);
      if (index < 0) return false;
      list.splice(index, 1, ...(attachment ? [attachment] : []));
      if (own === tray) {
        if (!attachment) unpoint(placeholder);
        renderAttachmentChips();
      } else {
        window.App?.draftFiles?.save();
        window.App?.chatList?.draftsChanged?.();
      }
      return true;
    }

    function translated(text, params) {
      if (window.App?.t) return window.App.t(text, params);
      return text.replace(/\{(\w+)\}/g, (whole, key) => params?.[key] ?? whole);
    }
    function limitMessage() { return translated("You can attach up to {0} files per question.", { 0: ATTACH_MAX_FILES }); }
    const MISSING_NAMED = 3;

    // What of one selection is missing, and why. ``batch.missing``: the files
    // left out, {index, name, reason}, the reason one of "limit", "empty", "read" or a
    // whole sentence.
    function missingMessage(batch) {
      const missing = batch.missing.slice().sort((a, b) => a.index - b.index);
      function displayName({ name, index }) {
        // Every photo of a camera is "photo.jpg", every clipboard picture "image.png".
        return batch.names.filter(other => other === name).length > 1
          ? translated("{name} (file {n})", { name, n: index + 1 }) : name;
      }
      const names = missing.slice(0, MISSING_NAMED).map(displayName);
      const parts = [];
      if (batch.total > 1) {
        const params = { added: batch.total - missing.length, total: batch.total, names: names.join(", "), more: missing.length - names.length };
        if (missing.length === 1 && ["empty", "read"].includes(missing[0].reason)) {
          parts.push(translated("{added} of {total} files added.", params));
        } else parts.push(params.more
          ? translated("{added} of {total} files added. Missing: {names} and {more} more.", params)
          : translated("{added} of {total} files added. Missing: {names}.", params));
      }
      for (const reason of new Set(missing.map(file => file.reason))) {
        if (reason === "limit") {
          if (batch.total === 1) parts.push(translated("“{name}” was not added.", { name: names[0] }));
          parts.push(limitMessage());
        } else if (reason === "empty") {
          const empty = missing.filter(file => file.reason === "empty");
          parts.push(empty.length === 1
            ? translated("“{name}” is empty.", { name: displayName(empty[0]) })
            : translated("{n} files are empty.", { n: empty.length }));
        } else if (reason === "read") {
          const unread = missing.filter(file => file.reason === "read");
          parts.push(unread.length === 1
            ? translated("“{name}” could not be read. Please try again.", { name: displayName(unread[0]) })
            : translated("{n} files could not be read. Please try again.", { n: unread.length }));
        } else parts.push(translated(reason));
      }
      return parts.join(" ");
    }
    // In the chat the files were picked for: at once, or when it is open again.
    function sayMissing(original, batch) {
      const own = destination(original);
      own.missed = (own.missed || 0) + 1;
      if (own === tray) sayAttachmentProblem(missingMessage(batch));
      else own.problem = missingMessage(batch);
    }

    // The place of a file in the list while it is being read.
    function slotFor({ name, mime }, { origin, from, passage, edit }, own) {
      const list = filesOf(own);
      // A picture for a quoted passage belongs to that one already.
      const given = mime.startsWith("image/") && !passage ? numbered(name, nextNumber(list, own === tray)) : name;
      // Without a size: a photo's own is not the one that is sent.
      const slot = { name: given, mime, size: 0, origin: origin || null, from, loading: true };
      if (passage && mime.startsWith("image/")) slot.passage = passage;
      edit?.added.add(slot);
      list.push(slot);
      return slot;
    }
    // The app names what was picked before it has read it (native-bridge.js):
    // the places are there at once. One for each file, null where none is taken.
    function reserve(files, options) {
      const own = destination(options.tray);
      if (!filesOf(own) || options.edit?.cancelled) return [];
      // The pick itself holds one place until it is over (reads).
      own.reads--;
      const slots = files.map((file, index) => {
        const mime = inferMime(file);
        return mime && freeSlots(own, options.edit) > 0
          ? slotFor({ name: attachmentName(file, mime, options.source, index), mime }, options, own) : null;
      });
      own.reads++;
      const taken = slots.filter(Boolean);
      if (taken.length && own === tray) {
        window.App?.composerNotice?.clear();
        renderAttachmentChips();
        pointAt(taken);
      }
      return slots;
    }

    function addFiles(files, options) {
      const placeholder = options?.placeholder, reserved = options?.slots || [];
      const edit = options?.edit;
      if (edit?.cancelled) return;
      const source = options && options.source ? options.source : "picker";
      const imagesOnly = !!(options && options.imagesOnly);
      if (!files.length) return;

      if (!canAttach()) {
        if (placeholder) finishImport(options.tray, placeholder);
        showAttachmentSignIn(source);
        return;
      }
      const owner = importSession();
      const own = destination(options?.tray || tray);
      const list = filesOf(own);
      if (!list) return;

      let unsupported = "";
      const oversize = [], slots = [];
      const batch = { total: files.length, names: files.map(file => String(file.name || "").trim()), missing: [] };
      if (own === tray) window.App?.composerNotice?.clear();

      files.forEach(function (file, index) {
        const mime = inferMime(file);
        if (!mime || (imagesOnly && mime.indexOf("image/") !== 0)) {
          if (!unsupported) {
            unsupported = imagesOnly
              ? "Only PNG, JPG, and WebP images can be pasted here."
              : "'" + (file.name || "This file") + "' is not supported. Allowed: " + ATTACH_TYPES_LABEL + ".";
          }
          batch.missing.push({ index, name: batch.names[index] || translated("File {n}", { n: index + 1 }), reason: "unsupported" });
          return;
        }
        const given = attachmentName(file, mime, source, index), held = placeholder || reserved[index];
        let name = given;
        const sizeLimit = maxInputBytes(mime);
        if (file.size > sizeLimit) {
          oversize.push({
            name,
            size: file.size,
            limitMb: Math.round(sizeLimit / (1024 * 1024))
          });
          batch.missing.push({ index, name, reason: "oversize" });
          return;
        }
        if (file.size === 0) {
          batch.missing.push({ index, name, reason: "empty" });
          return;
        }
        // Removed while it was still being read.
        if (reserved[index] && !list.includes(held)) { batch.total--; return; }
        if (!held && freeSlots(own, edit) <= 0) {
          // A pasted picture has no name of its own, only a place.
          batch.missing.push({ index, name: batch.names[index] || translated("File {n}", { n: index + 1 }), reason: "limit" });
          return;
        }
        const slot = held || slotFor({ name, mime }, options || {}, own);
        if (!held || pictureNumber(slot.name)) name = slot.name;
        slots.push({ file, mime, name, given, slot, index });
      });

      for (const file of batch.missing) {
        if (file.reason === "unsupported") file.reason = unsupported;
        if (file.reason === "oversize") file.reason = oversizeMessage(oversize);
      }
      if (batch.missing.length) {
        if (placeholder) finishImport(own, placeholder);
        for (const { index } of batch.missing) if (reserved[index]) finishImport(own, reserved[index]);
        sayMissing(own, batch);
      }
      const added = slots.map(({ slot }) => slot).filter(slot => slot !== placeholder && !reserved.includes(slot));
      if (added.length && own === tray) {
        renderAttachmentChips();
        pointAt(added);
      }
      slots.forEach(read);

      function failed(slot, index, name, reason = "read") {
        // Removed while it was read: no longer part of the selection.
        if (!finishImport(own, slot)) { batch.total--; return; }
        if (!current(owner)) return;
        batch.missing.push({ index, name, reason });
        sayMissing(own, batch);
      }

      async function read({ file, mime, name, given, slot, index }) {
        let shrunk, payload, data;
        try {
          if (mime.startsWith("image/") && typeof window.createImageBitmap === "function") {
            shrunk = await window.App.attachmentImage.shrink(file, name);
            // A missing module must not silently send the full original.
            if (shrunk === undefined) {
              finishImport(own, slot);
              return;
            }
          }
          payload = shrunk ? shrunk.blob : file;
          // The server checks the incoming bytes before its own image processing.
          if (payload.size > ATTACH_MAX_BYTES) {
            failed(slot, index, given, translated("“{name}” couldn’t be reduced enough to upload. The limit is {limit} MB per file.",
              { name: given, limit: ATTACH_MAX_BYTES / (1024 * 1024) }));
            return;
          }
          data = window.App.native?.pickedData?.(payload) || (await readDataUrl(payload)).split(",", 2)[1] || "";
        } catch {
          failed(slot, index, given);
          return;
        }
        if (!current(owner)) {
          finishImport(own, slot);
          return;
        }
        if (!data) {
          failed(slot, index, given);
          return;
        }
        const attachment = {
          name: shrunk ? shrunk.name : name,
          mime: shrunk ? shrunk.mime : mime,
          size: payload.size,
          data
        };
        if (slot.passage) attachment.passage = slot.passage;
        edit?.added.add(attachment);
        if (options?.origin) attachment.origin = options.origin;
        if (options?.from) attachment.from = options.from;
        if (!finishImport(own, slot, attachment)) { batch.total--; return; }
        trackAppEvent("app_attachment_added", { mime: attachment.mime, source, shrunk: shrunk ? 1 : 0 });
      }
    }

    // A picture of the chat goes into the message being written, so that the
    // answer can be about it. `source`: its bytes, or what fetches them.
    // `from` names the picture: one that lies in the field already stays the one.
    function addPicture(item, source) {
      if (!window.pendingAttachments.some(function (att) { return att.from && att.from === item.from; })) {
        if (source instanceof Blob) {
          addFiles([new File([source], item.name, { type: source.type })], { source: "chat_picture", from: item.from, origin: item.origin });
        } else {
          addRemote({ name: item.name, mime: item.mime, size: item.size, from: item.from, origin: item.origin, source: "chat_picture" }, source);
        }
      }
      window.App.quote?.focusComposer?.();
    }
    // Whether there is a message field on this page to put something into.
    function takesPictures() {
      const input = document.getElementById("questionInput");
      return canAttach() && Boolean(input) && !input.disabled
        && (document.documentElement.classList.contains("native-chat") || input.getClientRects().length > 0);
    }

    // A file that first has to be fetched (Google Drive). It holds its slot as
    // a loading chip, so Send waits and the file limit counts it; the fetched
    // bytes then pass the same checks as a picked file. Removing the chip
    // while it loads drops the result.
    function addRemote(item, load) {
      const source = item.source || "remote";
      if (!canAttach()) {
        showAttachmentSignIn(source);
        return false;
      }
      const owner = importSession();
      const own = tray;
      if (freeSlots(own) <= 0) {
        const name = String(item.name || "File");
        sayAttachmentProblem(missingMessage({ total: 1, names: [name], missing: [{ index: 0, name, reason: "limit" }] }));
        return false;
      }
      const placeholder = { name: String(item.name || "File"), mime: item.mime || "", size: item.size || 0,
        origin: item.origin || null, from: item.from, loading: true };
      if (placeholder.mime.startsWith("image/")) placeholder.passage = window.App.quote?.link?.();
      const picture = placeholder.mime.startsWith("image/") && !placeholder.passage;
      if (picture) placeholder.name = numbered(placeholder.name, nextNumber(window.pendingAttachments, true));
      window.pendingAttachments.push(placeholder);
      renderAttachmentChips();
      if (picture) pointAt([placeholder]);
      Promise.resolve().then(load).then(function (file) {
        const target = destination(own);
        if (!filesOf(target)?.includes(placeholder)) return;
        if (!current(owner)) return finishImport(own, placeholder);
        addFiles([file], { source, origin: item.origin, from: item.from, tray: target, placeholder });
      }).catch(function (failure) {
        if (!finishImport(own, placeholder) || !current(owner)) return;
        const message = window.App.userError(failure, { fallback: "This file couldn’t be loaded. Try again." });
        if (destination(own) === tray) window.App.showPopup?.(message);
        else destination(own).problem = translated(message);
      });
      return true;
    }
    window.App.attachments.addRemote = addRemote;
    window.App.attachments.hasDriveFiles = function () {
      return (window.pendingAttachments || []).some(isDriveFile);
    };
    window.App.attachments.removeDriveFiles = function () {
      const before = window.pendingAttachments.length;
      window.pendingAttachments = window.pendingAttachments.filter(function (att) { return !isDriveFile(att); });
      if (window.pendingAttachments.length !== before) renderAttachmentChips();
      return before - window.pendingAttachments.length;
    };

    function transferFiles(dataTransfer) {
      if (!dataTransfer) return [];
      const directFiles = Array.from(dataTransfer.files || []);
      if (directFiles.length) return directFiles;
      return Array.from(dataTransfer.items || [])
        .filter(function (item) { return item.kind === "file"; })
        .map(function (item) { return item.getAsFile(); })
        .filter(Boolean);
    }

    function isFileDrag(event) {
      return Array.from((event.dataTransfer && event.dataTransfer.types) || []).indexOf("Files") !== -1;
    }

    function clearDragState() {
      dragOver = null;
      if (inputContainer) inputContainer.classList.remove("is-image-dragover");
    }

    function endPicker(input) {
      const picker = pickers.get(input);
      if (picker) {
        pickers.delete(input);
        destination(picker.tray).picks--;
      }
      return picker;
    }
    [[fileInput, "picker"], [photoInput, "photos"], [cameraInput, "camera"]].forEach(function ([input, source]) {
      input?.addEventListener("cancel", () => endPicker(input));
      input?.addEventListener("change", function () {
        const files = Array.from(input.files || []);
        input.value = "";
        const picker = endPicker(input);
        const own = picker && destination(picker.tray);
        if (picker && (!current(picker.owner) || !filesOf(own))) return;
        addFiles(files, { ...picker, source, tray: own, passage: picker ? picker.passage : window.App.quote?.link?.() });
      });
    });

    // Excel, Word and LibreOffice put a picture of the cells or the page next
    // to the text, and Chromium hands it over as image.png: what the reader
    // copied there is the text.
    function isOfficeText(clipboard) {
      if (Array.from(clipboard.types || []).indexOf("text/rtf") !== -1) return true;
      return /urn:schemas-microsoft-com:office|ProgId|LibreOffice/i.test(String(clipboard.getData("text/html") || ""));
    }

    // The string alongside a copied file can be its path. Only discard it
    // when every line identifies an actual file. A preview may be extra.
    function namedFiles(text, files) {
      const remaining = files.slice(), named = [];
      const lines = text.trim().split(/\r\n?|\n/, files.length + 1);
      if (lines.length > files.length) return [];
      for (let line of lines) {
        line = line.trim().replace(/^"(.*)"$/, "$1");
        if (/^file:\/\//i.test(line)) {
          try { line = decodeURIComponent(new URL(line).pathname); }
          catch { return []; }
        }
        const name = /^(?:[a-z]:)?[\\/]/i.test(line) ? line.split(/[\\/]/).pop() : line;
        if (!name) return [];
        const index = remaining.findIndex(file => file.name?.normalize() === name.normalize());
        if (index < 0) return [];
        named.push(remaining.splice(index, 1)[0]);
      }
      return named;
    }

    // Count as Send does, without spreading a multi-megabyte log into an array.
    function longerThan(text, limit) {
      if (text.length > limit * 2) return true;
      return [...text].length > limit;
    }

    function pastedTextName() {
      const base = window.App?.t?.("Pasted text") || "Pasted text";
      const taken = new Set((window.pendingAttachments || []).map(function (att) { return att.name; }));
      let name = base + ".txt";
      for (let n = 2; taken.has(name); n++) name = base + " " + n + ".txt";
      return name;
    }

    function replaceSelection(text, start, end) {
      questionInput.setRangeText(text, start, end, "end");
      questionInput.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }

    function offerText(title, text, start, end) {
      const own = tray, owner = window.auth.currentUser.uid, value = questionInput.value;
      if (!window.App.confirm) {
        sayAttachmentProblem(title);
        return false;
      }
      window.App.confirm({
        title,
        body: "Paste the full text into your message? You’ll need to shorten it before sending.",
        confirmLabel: "Paste as text"
      }).then(accepted => {
        if (!accepted || own !== tray || owner !== window.auth?.currentUser?.uid
            || !questionInput.isConnected || questionInput.disabled || questionInput.readOnly || questionInput.value !== value) return;
        replaceSelection(text, start, end);
      });
      return true;
    }

    // The bytes are already here. Finish before returning from paste, so
    // selection, file and name change together, even on two rapid pastes.
    function base64Text(bytes) {
      if (bytes.toBase64) return bytes.toBase64();
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return btoa(binary);
    }

    function pasteLongText(text) {
      if (window.App?.runMode?.effective?.() !== "agent" || !canAttach()) return;
      const maxChars = Number(window.APP_LIMITS?.consensus_max_question_chars || 8000);
      if (!longerThan(text, maxChars / 8)) return;
      const value = questionInput.value;
      const start = questionInput.selectionStart ?? value.length;
      const end = questionInput.selectionEnd ?? start;
      const next = value.slice(0, start) + text.replace(/\r\n?/g, "\n") + value.slice(end);
      if (!longerThan(window.App.quote?.compose?.(next) ?? next, maxChars)) return;
      if (freeSlots() <= 0) return offerText("No space for another attachment", text, start, end);
      const bytes = new TextEncoder().encode(text);
      if (bytes.length > ATTACH_MAX_BYTES) return offerText("The pasted text is too large for a file", text, start, end);
      const mime = "text/plain";
      window.pendingAttachments.push({ name: pastedTextName(), mime, size: bytes.length, data: base64Text(bytes) });
      if (start !== end) replaceSelection("", start, end);
      renderAttachmentChips();
      trackAppEvent("app_attachment_added", { mime, source: "paste_text", shrunk: 0 });
      const limit = window.App?.format?.number?.(maxChars) || String(maxChars);
      window.App?.composerNotice?.show(`With the pasted text your message would be over ${limit} characters, so it is attached as a text file.`, { tone: "info" });
      return true;
    }

    function pasteImages(files) {
      addFiles(files, { source: "paste", imagesOnly: true, passage: window.App.quote?.link?.() });
    }

    window.App.attachments.pasteLongText = pasteLongText;
    window.App.attachments.pasteImages = pasteImages;
    window.App.attachments.add = (files, source) => addFiles(files, { source, passage: window.App.quote?.link?.() });

    // A nonempty text takes precedence over its preview (including Office
    // cells without RTF or HTML). Leave ordinary edits and undo to the browser.
    function paste(clipboard, target) {
      const text = String(clipboard?.getData?.("text/plain") || "");
      let files = [...new Set(transferFiles(clipboard))];
      if (text.trim()) {
        files = files.length && !isOfficeText(clipboard) ? namedFiles(text, files) : [];
        if (!files.length) return !target && pasteLongText(text) === true;
      }
      if (!files.length && !Array.from(clipboard?.items || []).some(item => item.kind === "file")) return false;
      if (files.length) addFiles(files, { source: "paste", passage: target ? window.App.quote.link(target.item) : window.App.quote?.link?.(), imagesOnly: !!target, edit: target?.edit });
      else sayAttachmentProblem("The file could not be read. Please try again.");
      return true;
    }
    window.App.attachments.paste = paste;

    // These editors live outside the main field, including in a modal. Bind
    // the picker to the passage at the click, before a chat or selection changes.
    function bindPassage(button, zone, item, edit) {
      button.addEventListener("click", () => pick("photos", { passage: window.App.quote.link(item), imagesOnly: true, edit }));
      zone.addEventListener("paste", event => {
        if (!event.defaultPrevented && paste(event.clipboardData, { item, edit })) event.preventDefault();
      });
      for (const type of ["dragenter", "dragover", "drop"]) zone.addEventListener(type, event => {
        if (!isFileDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        clearDragState();
        event.dataTransfer.dropEffect = "copy";
        zone.classList.toggle("is-picture-target", type !== "drop");
        if (type === "drop") addFiles(transferFiles(event.dataTransfer),
          { source: "drop", passage: window.App.quote.link(item), imagesOnly: true, edit });
      });
      zone.addEventListener("dragleave", event => {
        if (!zone.contains(event.relatedTarget)) zone.classList.remove("is-picture-target");
      });
    }

    if (questionInput) {
      questionInput.addEventListener("paste", function (event) {
        if (!event.defaultPrevented && paste(event.clipboardData)) event.preventDefault();
      });
    }

    if (inputContainer) {
      // The whole page takes files, and the field shows where they go. A
      // file dropped beside a target would open in place of the page.
      // A picture of the page itself, dragged a little by a slip, counts as a
      // file too in Chromium: that one is taken only at the field.
      const takesDrop = function (event) {
        if (inputContainer.contains(event.target)) return true;
        return !dragFromPage && inputContainer.getClientRects().length > 0 && !inputContainer.closest("[inert]")
          && !window.App?.composerKeys?.coveredNow?.();
      };
      const ownTarget = event => Boolean(event.target?.closest?.("input[type=file]"));

      document.addEventListener("dragstart", function () { dragFromPage = true; });
      document.addEventListener("dragenter", function (event) {
        if (!isFileDrag(event) || ownTarget(event)) return;
        event.preventDefault();
        dragOver = event.target;
        inputContainer.classList.toggle("is-image-dragover", takesDrop(event));
      });

      document.addEventListener("dragover", function (event) {
        if (!isFileDrag(event) || ownTarget(event)) return;
        event.preventDefault();
        const takes = takesDrop(event);
        if (event.dataTransfer) event.dataTransfer.dropEffect = takes ? "copy" : "none";
        inputContainer.classList.toggle("is-image-dragover", takes);
      });

      // The next element is entered before the last one is left: only the way
      // out of the window leaves the one entered last.
      document.addEventListener("dragleave", function (event) {
        if (event.target === dragOver) clearDragState();
      });

      document.addEventListener("drop", function (event) {
        if (!isFileDrag(event) || ownTarget(event)) return;
        event.preventDefault();
        const takes = takesDrop(event);
        const files = transferFiles(event.dataTransfer);
        clearDragState();
        if (takes) addFiles(files, { source: "drop", passage: window.App.quote?.link?.() });
      });

      window.addEventListener("dragend", function () {
        dragFromPage = false;
        clearDragState();
      });
      window.addEventListener("drop", clearDragState);
    }

    window.addEventListener("pageshow", function () {
      window.setTimeout(syncAttachmentCompatibility, 0);
    });
  })();

  window.getAttachmentsPayload = function () {
    return (window.pendingAttachments || [])
      .filter(function (att) { return !att.previewOnly && att.data; })
      .map(function (att) {
        const item = { name: att.name, mime: att.mime, size: att.size, data: att.data };
        // Only Agent chats take Drive files; the upload names their origin.
        if (att.origin && att.origin.source === "google_drive") item.origin = att.origin;
        return identify(att, item);
      });
  };

  // Anhänge eines gespeicherten Bookmarks. Sie gehören zu der Frage, mit der
  // sie damals rausgegangen sind, und stehen deshalb an ihr im Thread — nicht
  // im Eingabefeld, das der naechsten Frage gehoert (composer-drafts.js).
  // Reine Metadaten: die Dateien selbst sind nicht gespeichert.
  window.showBookmarkAttachments = function (attachmentsMeta) {
    window.App?.setThreadQuestionAttachments?.(attachmentsMeta);
  };
})(window, document);
