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

(function () {
  // Telemetrie-Wrapper (entspricht trackAppEvent in app-core.js).
  function trackAppEvent(eventName, eventData = {}) {
    if (typeof window.trackUmamiEvent === "function") {
      window.trackUmamiEvent(eventName, eventData);
    }
  }

  // --- ATTACHMENTS (every signed-in account) ---
  const ATTACH_MAX_FILES = 2;
  const ATTACH_MAX_BYTES = 5 * 1024 * 1024;
  // Bilder werden vor dem Hochladen verkleinert, deshalb darf HIER mehr
  // reinkommen als rausgeht: ein Handyfoto hat 4-8 MB und soll nicht abgelehnt
  // werden, nur weil es aus der Kamera kommt. Was den Server erreicht, ist die
  // verkleinerte Fassung -- der Server erzwingt das noch einmal selbst.
  const IMAGE_MAX_INPUT_BYTES = 15 * 1024 * 1024;
  // Gleiche Werte wie in app/services/llm/attachments.py.
  const IMAGE_MAX_EDGE = 1568;
  const IMAGE_TARGET_BYTES = 900000;
  const IMAGE_JPEG_QUALITY = 0.82;
  const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  // Die kanonischen Typen, die auch der Server kennt. Was der Browser sonst
  // noch meldet (text/markdown, text/csv, ...), fuehrt canonicalMime hierher
  // zurueck — der `accept`-Filter des Datei-Feldes ist weiterhin grosszuegiger.
  const ATTACH_ALLOWED_MIMES = ["application/pdf", DOCX_MIME, "text/plain", "image/png", "image/jpeg", "image/webp"];
  const ATTACH_TYPES_LABEL = "PDF, Word (.docx), TXT, MD, CSV, PNG, JPG, WebP";
  // Familien, deren aktuell effektives Modell keine Anhaenge lesen kann.
  function attachmentBlockedFamilies() {
    if (window.App?.agentChat?.isSelected?.()) return [];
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

  (function initAttachments() {
    const trigger = document.getElementById("attachTrigger");
    const menu = document.getElementById("attachMenu");
    const uploadOption = document.getElementById("attachUploadOption");
    const fileInput = document.getElementById("attachFileInput");
    const bar = document.getElementById("attachmentBar");
    const inputContainer = document.querySelector(".chat-input-container");
    const questionInput = document.getElementById("questionInput");
    if (!trigger || !menu || !uploadOption || !fileInput || !bar) return;

    // Every import belongs to the tray of the draft it was added to. The tray
    // on the composer keeps its files in window.pendingAttachments
    // (``files`` is null); one put aside with its chat (exchange) keeps them
    // itself, so a file still being read then arrives in its own chat. A tray
    // given up (send, an account change) takes nothing any more, and its reads
    // no longer count against the next draft's file limit.
    let tray = { reads: 0, files: null };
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
        bar.appendChild(notice);
      }
      if (notice.dataset.words !== words) {
        notice.dataset.words = words;
        notice.textContent = words;
        notice.title = attachmentBlockMessage(families);
      }
    }

    function syncAttachmentCompatibility() {
      const families = attachmentBlockedFamilies();
      const blockedIds = new Set(families.map(family => family.checkId));
      const incompatible = hasSendableAttachments();
      renderProviderNotice(families, incompatible);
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
          checkbox.setAttribute("aria-describedby", "attachmentProviderNotice");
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

        if (checkbox.getAttribute("aria-describedby") === "attachmentProviderNotice") {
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
        if (!detachingForSend) {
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
        reader.onerror = function () { reject(new Error("Preview is not available in this browser.")); };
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

    function freeSlots() {
      return ATTACH_MAX_FILES - window.pendingAttachments.length - tray.reads;
    }

    // source: "camera", "photos" or "files".
    function pick(source) {
      const telemetry = source === "files" ? "picker" : source;
      if (!canAttach()) {
        showAttachmentSignIn(telemetry);
        return;
      }
      setMenuOpen(false);
      if (!sources.native) {
        (source === "camera" ? cameraInput : source === "photos" ? photoInput : fileInput).click();
        return;
      }
      if (freeSlots() <= 0) {
        sayAttachmentProblem("You can attach up to " + ATTACH_MAX_FILES + " files per question.");
        return;
      }
      // The app sends a file over the largest one the page takes without its
      // bytes; addFiles names it as too large.
      window.App.native.pickFiles({ source: source, count: freeSlots(), maxBytes: IMAGE_MAX_INPUT_BYTES })
        .then(function (files) { addFiles(files, { source: telemetry }); })
        .catch(function (error) {
          sayAttachmentProblem(error && error.code === "unsupported" && source === "camera"
            ? "This device has no camera." : (error && error.message) || "The files couldn’t be opened. Try again.");
        });
    }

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

    // Bilder einer gesendeten Nachricht zeigen sich als kleine Kachel statt
    // als "IMG"-Plakette. Die Nachricht traegt nur Metadaten: direkt nach dem
    // Senden kommt das Bild aus dem Composer (sentImages, Schluessel aus Name,
    // Groesse und Typ), spaeter aus der gespeicherten Agent-Datei (geladen
    // und fuer die neuesten Bilder behalten, storedImages). Fehlt beides,
    // bleibt die Plakette.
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
    function imageKey(att) {
      return [att.name, att.size || 0, att.mime].join("|");
    }
    // Files of a sent Agent message still on their way to the chat, per run
    // (agent-workspace.js upload): their place over the message waits in the
    // skeleton's light until the file is stored.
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
      const keys = new Set((files || []).map(function (file) {
        return imageKey({ name: file.name, size: file.size || 0, mime: file.mime || "" });
      }));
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
      };
      const known = sentImages.get(imageKey(att));
      if (known) {
        img.src = known;
      } else {
        // Until the stored file is here the tile is a quiet placeholder: an
        // <img> with a name and no source drew the browser's broken-image
        // glyph and the file name for the second an old chat took to load.
        img.alt = "";
        chip.classList.add("is-thumb-loading");
        storedImage(att.fileId).then(function (url) {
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
        img.src = "data:" + att.mime + ";base64," + att.data;
        chip.appendChild(img);
      } else {
        // Die Plakette traegt keine Typfarbe (monochrome
        // App): der Dateityp steht als Text darin, nicht in einem Farbton.
        const icon = document.createElement("span");
        icon.className = "attachment-chip-icon";
        icon.textContent = chipIconLabel(att.mime);
        const tile = readonly && !att.previewOnly && att.mime.indexOf("image/") === 0
          && (att.fileId || sentImages.has(imageKey(att)));
        chip.appendChild(tile ? imageTile(chip, att, icon) : icon);
      }

      const meta = document.createElement("span");
      meta.className = "attachment-chip-meta";
      const nameEl = document.createElement("span");
      nameEl.className = "attachment-chip-name";
      nameEl.textContent = att.name;
      nameEl.title = att.name;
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
      if (readonly && !att.fileId) {
        chip.dataset.attachmentKey = imageKey(att);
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
      if ((readonly && !att.fileId) || att.loading) return chip;
      if (readonly) chip.removeAttribute("role");

      // Preview and removal are sibling buttons, never nested controls.
      const preview = document.createElement("button");
      preview.type = "button";
      preview.className = "attachment-chip-preview";
      preview.title = "Preview " + att.name;
      preview.setAttribute("aria-label", chip.getAttribute("aria-label")
        ? "Preview " + chip.getAttribute("aria-label")
        : "Preview " + att.name + (att.size ? ", " + formatFileSize(att.size) : ""));
      chip.removeAttribute("aria-label");
      preview.append(...chip.childNodes);
      chip.appendChild(preview);
      preview.addEventListener("click", function () {
        // The chip gets the focus back when the preview closes, also where
        // a click does not focus a button (Safari).
        openAttachmentViewer(Object.assign({}, att, chip._picture ? window.App.agentWorkspace?.picturesFrom?.(chip) : null, { trigger: preview }));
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
          const meta = { name: att.name, mime: att.mime, size: att.size || 0 };
          if (att.mime.indexOf("image/") === 0) keepImage(sentImages, imageKey(meta), "data:" + att.mime + ";base64," + att.data);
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

    function renderAttachmentChips() {
      bar.innerHTML = "";
      const items = window.pendingAttachments;
      bar.hidden = items.length === 0;

      items.forEach(function (att, index) {
        const chip = buildAttachmentChip(att);

        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "attachment-chip-remove";
        removeBtn.title = "Remove attachment";
        removeBtn.setAttribute("aria-label", "Remove " + att.name);
        removeBtn.innerHTML = window.App?.closeIcon?.() || "";
        removeBtn.addEventListener("click", function (event) {
          event.stopPropagation();
          window.pendingAttachments.splice(index, 1);
          renderAttachmentChips();
          const next = bar.querySelectorAll(".attachment-chip-remove")[Math.min(index, window.pendingAttachments.length - 1)];
          (next || trigger).focus({ preventScroll: true });
        });
        chip.appendChild(removeBtn);

        bar.appendChild(chip);
      });

      syncAttachmentCompatibility();
      // Files arriving from the picker/paste must stay visible on mobile,
      // even if the composer collapsed while the file was being read.
      if (items.length) window.App?.composer?.expand?.();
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
      return left.files.length || left.reads ? left : null;
    }

    window.renderAttachmentChips = renderAttachmentChips;
    window.App = window.App || {};
    window.App.attachments = {
      maxFiles: ATTACH_MAX_FILES,
      freeSlots,
      detachForMessage: detachForMessage,
      // True while a picked/pasted/dropped file of the CURRENT draft is still
      // being read. Send paths refuse to go out then, so a file can never
      // silently miss its question or land on the next one.
      isImporting: function () {
        return tray.reads > 0 || (window.pendingAttachments || []).some(function (att) { return att.loading; });
      },
      messageMeta: messageMeta,
      messageText: messageText,
      // markUploading(runId, files): those files of the run's message are
      // still uploading ({name, size, mime}); an empty list ends it.
      markUploading: markUploading,
      // A stored Agent file in the viewer: picture, PDF or text, with
      // download and removal ({ fileId, name, mime, size }); or a picture
      // made in the page ({ name, mime, data, drawing, actions }).
      openStored: openAttachmentViewer,
      addPicture: addPicture,
      takesPictures: takesPictures,
      // For attachment-viewer.js: which file a chip stands for, and its type's short name.
      keyOf: imageKey,
      kindLabel: chipIconLabel,
      // save(blob, name): App.saveFile (native-bridge.js, head bundle).
      save: window.App.saveFile,
      renderMessageAttachments: renderMessageAttachments,
      exchange: exchange,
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

    // Ein Bild auf Providergroesse bringen, BEVOR es base64-kodiert im Request
    // landet. Dieselbe Datei geht an bis zu sechs Familien gleichzeitig raus;
    // bei 1568 px laengster Kante sieht keine davon weniger als vorher, der
    // Upload ist aber ein Bruchteil. Kleine Bilder bleiben unangetastet (ein
    // Screenshot behaelt seine PNG-Schaerfe).
    // Dekodiert wird mit createImageBitmap, nicht mit <img>: das braeuchte
    // eine blob:-URL, und die laesst die CSP (img-src) nicht zu: jede
    // Verkleinerung scheiterte daran still, und ein Foto ueber 5 MB lehnte
    // danach der Server ab.
    // Loest immer auf: `null` heisst "unveraendert weiterverwenden".
    function shrinkImage(file, mime) {
      if (mime.indexOf("image/") !== 0
        || typeof window.createImageBitmap !== "function"
        || typeof document.createElement("canvas").toBlob !== "function") {
        return Promise.resolve(null);
      }
      return window.createImageBitmap(file).then(function (bitmap) {
        return new Promise(function (resolve) {
          const longest = Math.max(bitmap.width, bitmap.height);
          if (!longest || (longest <= IMAGE_MAX_EDGE && file.size <= IMAGE_TARGET_BYTES)) {
            bitmap.close();
            resolve(null);
            return;
          }
          const ratio = Math.min(1, IMAGE_MAX_EDGE / longest);
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
          canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            bitmap.close();
            resolve(null);
            return;
          }
          // JPEG kennt kein Alpha: Transparenz kommt auf Weiss statt auf
          // Schwarz, sonst wird aus einem PNG-Logo eine dunkle Flaeche.
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          // Ein dekodiertes 24-MP-Foto belegt ~100 MB: gleich freigeben.
          bitmap.close();
          canvas.toBlob(function (blob) {
            resolve(blob && blob.size < file.size ? { blob: blob, mime: "image/jpeg" } : null);
          }, "image/jpeg", IMAGE_JPEG_QUALITY);
        });
      }).catch(function () {
        return null;
      });
    }

    // Aus "urlaub.png" wird nach der Neukodierung "urlaub.jpg": der Name darf
    // nicht laenger einen Typ behaupten, den die Datei nicht mehr hat.
    function renameToJpeg(name) {
      return String(name || "image").replace(/\.[^.\/]+$/, "") + ".jpg";
    }

    function readAsBase64(blob) {
      return new Promise(function (resolve, reject) {
        const reader = new FileReader();
        reader.onload = function () {
          resolve(String(reader.result || "").split(",", 2)[1] || "");
        };
        reader.onerror = function () {
          reject(new Error("The file could not be read."));
        };
        reader.readAsDataURL(blob);
      });
    }

    // Bilder duerfen groesser reinkommen, weil sie verkleinert wieder
    // rausgehen. Alles andere laesst sich nicht schrumpfen und behaelt die
    // harte Grenze.
    function maxInputBytes(mime) {
      return mime.indexOf("image/") === 0 ? IMAGE_MAX_INPUT_BYTES : ATTACH_MAX_BYTES;
    }

    function invalidateImports() {
      tray = { reads: 0, files: null };
    }
    function filesOf(own) {
      return own === tray ? window.pendingAttachments : own.files;
    }
    window.addEventListener("consensio:auth-state", invalidateImports);

    // A file that cannot come along is said at the composer, once for the
    // whole drop, instead of one browser window per file.
    function sayAttachmentProblem(message) {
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

    function addFiles(files, options) {
      const own = options?.tray || tray;
      const owner = window.auth?.currentUser?.uid;
      const source = options && options.source ? options.source : "picker";
      const imagesOnly = !!(options && options.imagesOnly);
      if (!files.length) return;

      if (!canAttach()) {
        showAttachmentSignIn(source);
        return;
      }

      let unsupported = "";
      let limitReached = false;
      const oversize = [];
      window.App?.composerNotice?.clear();

      files.forEach(function (file, index) {
        const mime = inferMime(file);
        if (!mime || (imagesOnly && mime.indexOf("image/") !== 0)) {
          if (!unsupported) {
            unsupported = imagesOnly
              ? "Only PNG, JPG, and WebP images can be pasted here."
              : "'" + (file.name || "This file") + "' is not supported. Allowed: " + ATTACH_TYPES_LABEL + ".";
          }
          return;
        }
        const sizeLimit = maxInputBytes(mime);
        if (file.size > sizeLimit) {
          oversize.push({
            name: attachmentName(file, mime, source, index),
            size: file.size,
            limitMb: Math.round(sizeLimit / (1024 * 1024))
          });
          return;
        }
        if ((filesOf(own)?.length || 0) + own.reads >= ATTACH_MAX_FILES) {
          limitReached = true;
          return;
        }

        own.reads += 1;
        const name = attachmentName(file, mime, source, index);
        shrinkImage(file, mime).then(function (shrunk) {
          const payload = shrunk ? shrunk.blob : file;
          return readAsBase64(payload).then(function (base64Data) {
            const list = filesOf(own);
            if (!list) return;
            own.reads = Math.max(0, own.reads - 1);
            if (owner !== window.auth?.currentUser?.uid || !base64Data) return;
            if (list.length >= ATTACH_MAX_FILES) return;
            const attachment = {
              name: shrunk ? renameToJpeg(name) : name,
              mime: shrunk ? shrunk.mime : mime,
              size: payload.size,
              data: base64Data
            };
            if (options && options.origin) attachment.origin = options.origin;
            if (options && options.from) attachment.from = options.from;
            list.push(attachment);
            if (own === tray) renderAttachmentChips();
            // Read for a draft that is set aside by now: it is kept with it
            // (draft-files.js), and the field shows nothing of it.
            else {
              window.App?.draftFiles?.save();
              window.App?.chatList?.draftsChanged?.();
            }
            trackAppEvent("app_attachment_added", {
              mime: shrunk ? shrunk.mime : mime,
              source: source,
              shrunk: shrunk ? 1 : 0
            });
          });
        }).catch(function () {
          // A failed read of an abandoned draft is not the new draft's error.
          if (!filesOf(own)) return;
          own.reads = Math.max(0, own.reads - 1);
          sayAttachmentProblem("The file could not be read. Please try again.");
        });
      });

      const problems = [];
      if (unsupported) problems.push(unsupported);
      if (oversize.length) problems.push(oversizeMessage(oversize));
      if (limitReached) problems.push("You can attach up to " + ATTACH_MAX_FILES + " files per question.");
      if (problems.length) sayAttachmentProblem(problems.join(" "));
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
      const own = tray;
      const owner = window.auth?.currentUser?.uid;
      const source = item.source || "remote";
      if (!canAttach()) {
        showAttachmentSignIn(source);
        return false;
      }
      if (window.pendingAttachments.length + own.reads >= ATTACH_MAX_FILES) {
        sayAttachmentProblem("You can attach up to " + ATTACH_MAX_FILES + " files per question.");
        return false;
      }
      const placeholder = { name: String(item.name || "File"), mime: item.mime || "", size: item.size || 0,
        origin: item.origin || null, from: item.from, loading: true };
      window.pendingAttachments.push(placeholder);
      renderAttachmentChips();
      function release() {
        const list = filesOf(own);
        const index = list ? list.indexOf(placeholder) : -1;
        if (index === -1) return false;
        list.splice(index, 1);
        if (own === tray) renderAttachmentChips();
        return true;
      }
      Promise.resolve().then(load).then(function (file) {
        if (owner !== window.auth?.currentUser?.uid) return;
        if (release()) addFiles([file], { source: source, origin: item.origin, from: item.from, tray: own });
      }).catch(function (failure) {
        if (release()) window.App?.showPopup?.(window.App.userError(failure, { fallback: "This file couldn’t be loaded. Try again." }));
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

    [[fileInput, "picker"], [photoInput, "photos"], [cameraInput, "camera"]].forEach(function ([input, source]) {
      input?.addEventListener("change", function () {
        const files = Array.from(input.files || []);
        input.value = "";
        addFiles(files, { source: source, imagesOnly: false });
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
      const normalized = text.normalize("NFKC").trim();
      if (normalized.length > limit * 2) return true;
      return [...normalized].length > limit;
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
      const next = (value.slice(0, start) + text.replace(/\r\n?/g, "\n") + value.slice(end)).trim();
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
      addFiles(files, { source: "paste", imagesOnly: true });
    }

    window.App.attachments.pasteLongText = pasteLongText;
    window.App.attachments.pasteImages = pasteImages;
    window.App.attachments.add = (files, source) => addFiles(files, { source });

    // A nonempty text takes precedence over its preview (including Office
    // cells without RTF or HTML). Leave ordinary edits and undo to the browser.
    function paste(clipboard) {
      const text = String(clipboard?.getData?.("text/plain") || "");
      let files = [...new Set(transferFiles(clipboard))];
      if (text.trim()) {
        files = files.length && !isOfficeText(clipboard) ? namedFiles(text, files) : [];
        if (!files.length) return pasteLongText(text) === true;
      }
      if (!files.length && !Array.from(clipboard?.items || []).some(item => item.kind === "file")) return false;
      const readable = files.filter(file => file.size !== 0);
      if (readable.length) addFiles(readable, { source: "paste" });
      if (!files.length || readable.length !== files.length) sayAttachmentProblem("The file could not be read. Please try again.");
      return true;
    }
    window.App.attachments.paste = paste;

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
        if (takes) addFiles(files, { source: "drop", imagesOnly: false });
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
        return item;
      });
  };

  // Anhänge eines gespeicherten Bookmarks. Sie gehören zu der Frage, mit der
  // sie damals rausgegangen sind, und stehen deshalb an ihr im Thread — nicht
  // im Eingabefeld, das der naechsten Frage gehoert (composer-drafts.js).
  // Reine Metadaten: die Dateien selbst sind nicht gespeichert.
  window.showBookmarkAttachments = function (attachmentsMeta) {
    window.App?.setThreadQuestionAttachments?.(attachmentsMeta);
  };
})();
