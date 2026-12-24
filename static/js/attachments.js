// =====================================================================
// attachments.js
// Datei-Anhaenge (jedes angemeldete Konto): Attach-Menue, Upload-/Paste-/
// Drop-Validierung, Chips, Viewer-Vorschau, Bookmark-Vorschau-Chips. In
// eigene IIFE gekapselt.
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

    // --- Viewer (einfache Vorschau beim Klick auf einen Chip) ---
    const viewerOverlay = document.getElementById("attachmentViewerModal");
    const viewerTitle = document.getElementById("attachmentViewerTitle");
    const viewerBody = document.getElementById("attachmentViewerBody");
    const viewerClose = document.getElementById("attachmentViewerClose");
    const viewerCount = document.getElementById("attachmentViewerCount");
    const viewerPrev = document.getElementById("attachmentViewerPrev");
    const viewerNext = document.getElementById("attachmentViewerNext");
    let viewerObjectUrl = null;
    // The pictures a gallery pages through and the one shown (agent-workspace.js
    // passes them with a picture of a line), else null.
    let viewerGallery = null;
    // Stored Agent files load asynchronously; a newer open or a close makes
    // an older response stale so it can never paint into the wrong preview.
    let viewerToken = 0;
    // The picture shown zooms (image-zoom.js): pinch, double tap or click,
    // + / - / 0, the arrow keys, inside the body.
    let viewerZoom = null;
    function zoomable(img) {
      if (viewerZoom) viewerZoom.detach();
      viewerZoom = window.App?.imageZoom?.attach(img, { frame: viewerBody,
        active: function () { return Boolean(viewerOverlay?.hasAttribute("open")); } }) || null;
      return viewerZoom;
    }

    // Pictures, drawings and PDFs take the window, less a margin
    // (components-attachment-viewer.css .is-stage); text and notes keep the
    // card.
    function setStage(on) {
      if (viewerOverlay) viewerOverlay.classList.toggle("is-stage", Boolean(on));
    }

    // One picture gets a card of its own size, not the stage's
    // (components-attachment-viewer.css .is-fitted): the stage only says how
    // large it may become. A window-wide card around a picture that fills a
    // third of it looks odd. A gallery keeps the stage, so
    // its arrows stay where they are while it pages; a PDF and a page fill
    // it anyway. hug("wait"): the picture's size is not known yet, the card
    // waits small; hug(null): the stage's own size, also to measure its room.
    const viewerCard = viewerBody ? viewerBody.parentElement : null;
    // The narrowest such card: its title and its actions keep their line.
    const FITTED_MIN = 320;
    function hug(width, height) {
      if (!viewerCard) return;
      viewerCard.classList.toggle("is-fitted", width != null);
      for (const [name, value] of [["--viewer-fit-width", width], ["--viewer-fit-height", height]]) {
        if (typeof value === "number") viewerCard.style.setProperty(name, Math.ceil(value) + "px");
        else viewerCard.style.removeProperty(name);
      }
    }

    // A picture as large as the window allows: fitted into the body, beside
    // the source and actions under it, and grown up to PICTURE_GROWS times
    // its own size (a drawing is drawn anew at any size; a small photo grows
    // soft). A drawing that would show smaller than DRAWING_READABLE of its
    // own size (labels under 10.5 px, as in the chat: diagram.css) starts
    // enlarged at its beginning, and so does a strip of a photo (a page
    // screenshot, a panorama: one side over STRIP times the other) that
    // would fill less than THIN_SHARE of the body across or down: it pans
    // from there, and a double click or 0 shows it whole. A photo of an
    // ordinary shape stays fitted, also across a phone.
    const PICTURE_GROWS = 2;
    const DRAWING_READABLE = 0.75;
    const STRIP = 3;
    const THIN_SHARE = 0.45;
    let viewerPicture = null;
    // ``known``: the picture's own size where the caller has it ({ width,
    // height }, a drawing made in the page): it is placed before its bytes
    // are decoded, so the card never shows at its waiting size first.
    function fitPicture(img, drawing, known) {
      const size = known && known.width > 0 && known.height > 0 ? { width: known.width, height: known.height } : null;
      viewerPicture = { img: img, drawing: Boolean(drawing), known: size };
      img.classList.toggle("is-drawing", Boolean(drawing));
      const place = function () {
        if (!viewerPicture || viewerPicture.img !== img || !img.isConnected) return;
        const width = img.naturalWidth || size?.width || 0, height = img.naturalHeight || size?.height || 0;
        if (!(width > 0 && height > 0)) { zoomable(img); return; }
        // The room is the stage's, whatever the card hugged before.
        const fitted = Boolean(viewerCard?.classList.contains("is-fitted"));
        if (fitted) hug(null);
        const style = getComputedStyle(viewerBody);
        const gap = parseFloat(style.rowGap) || 0;
        const across = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
        const down = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
        let beside = 0;
        for (const child of viewerBody.children) {
          // A phone keeps picture controls outside the image area.
          if (child !== img && getComputedStyle(child).position !== "absolute") beside += child.offsetHeight + gap;
        }
        const roomWidth = viewerBody.clientWidth - across;
        const roomHeight = viewerBody.clientHeight - down - beside;
        if (!(roomWidth > 0 && roomHeight > 0)) {
          if (fitted) hug("wait");
          zoomable(img);
          return;
        }
        const scale = Math.min(roomWidth / width, roomHeight / height, PICTURE_GROWS);
        const shown = [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale))];
        img.style.width = shown[0] + "px";
        img.style.height = shown[1] + "px";
        let start = 1;
        if (drawing && scale < DRAWING_READABLE) start = DRAWING_READABLE / scale;
        else if (!drawing && height > STRIP * width && width * scale < THIN_SHARE * roomWidth) {
          start = Math.min(roomWidth / (width * scale), 1 / scale);
        } else if (!drawing && width > STRIP * height && height * scale < THIN_SHARE * roomHeight) {
          start = Math.min(roomHeight / (height * scale), 1 / scale);
        }
        // The card around the picture as it starts: one that starts enlarged
        // keeps the room it pans in.
        if (fitted && viewerCard) {
          const frame = [Math.min(roomWidth, Math.max(shown[0] * start, FITTED_MIN)), Math.min(roomHeight, shown[1] * start)];
          hug(frame[0] + across + viewerCard.offsetWidth - viewerCard.clientWidth, frame[1] + down + beside);
        }
        const zoom = zoomable(img);
        if (zoom && start > 1) zoom.startAt(start);
      };
      // It zooms at once; it is sized after the source and the actions under
      // it are in (they follow in the same task), and once its own size is
      // known, before it is painted at the size it loaded with.
      zoomable(img);
      const loaded = img.complete && img.naturalWidth > 0;
      if (loaded || size) Promise.resolve().then(place);
      if (!loaded) img.addEventListener("load", place, { once: true });
    }
    // A new size of the window fits the picture again.
    let refitFrame = 0;
    window.addEventListener("resize", function () {
      if (!viewerPicture || !viewerOverlay?.hasAttribute("open")) return;
      window.cancelAnimationFrame(refitFrame);
      refitFrame = window.requestAnimationFrame(function () {
        if (viewerPicture) fitPicture(viewerPicture.img, viewerPicture.drawing, viewerPicture.known);
      });
    });

    // The preview is a native <dialog> (App.modalDialog): focus goes in and
    // back, Tab stays inside, Escape and the backdrop close it. Its content
    // is emptied once it has faded out, not while it still shows.
    function releaseViewerContent() {
      viewerPicture = null;
      if (viewerZoom) {
        viewerZoom.detach();
        viewerZoom = null;
      }
      if (viewerBody) viewerBody.innerHTML = "";
      if (viewerObjectUrl) {
        URL.revokeObjectURL(viewerObjectUrl);
        viewerObjectUrl = null;
      }
    }

    function settleViewerClose() {
      const token = ++viewerToken;
      const wait = window.App?.motion ? window.App.motion.ms("state") + 60 : 0;
      window.setTimeout(function () {
        if (token === viewerToken && !(viewerOverlay && viewerOverlay.hasAttribute("open"))) releaseViewerContent();
      }, wait);
    }

    if (viewerOverlay) window.App?.modalDialog?.bind(viewerOverlay, { onClose: settleViewerClose });

    function closeAttachmentViewer() {
      if (!viewerOverlay) return;
      if (!viewerOverlay.hasAttribute("open")) return;
      if (window.App?.modalDialog) window.App.modalDialog.close(viewerOverlay);
      else {
        viewerOverlay.removeAttribute("open");
        settleViewerClose();
      }
    }

    function base64ToBlob(base64Data, mime) {
      const binary = atob(base64Data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }

    // A text file (.txt, .csv, .md) reads in the app's own colours and type,
    // its lines wrapped: in a frame the browser drew it with the dark theme's
    // light text on the frame's white page, unreadable. Larger
    // files keep the frame (on a light page, components-attachment-viewer.css).
    const TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;
    function textPreview(text, name) {
      const pre = document.createElement("pre");
      pre.className = "attachment-viewer-text";
      pre.setAttribute("data-i18n-skip", "");
      pre.tabIndex = 0;
      pre.setAttribute("aria-label", name);
      pre.textContent = text;
      return pre;
    }

    function base64Text(base64Data) {
      const binary = atob(base64Data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    }

    function viewerNotice(label, message) {
      const notice = document.createElement("div");
      notice.className = "attachment-viewer-notice";
      const icon = document.createElement("span");
      icon.className = "attachment-chip-icon";
      icon.textContent = label;
      const text = document.createElement("p");
      text.textContent = message;
      notice.appendChild(icon);
      notice.appendChild(text);
      return notice;
    }

    function readDataUrl(blob) {
      return readBlob(blob, "readAsDataURL");
    }

    function readBlob(blob, how) {
      return new Promise(function (resolve, reject) {
        const reader = new FileReader();
        reader.onload = function () { resolve(String(reader.result || "")); };
        reader.onerror = function () { reject(new Error("Preview is not available in this browser.")); };
        reader[how](blob);
      });
    }

    // Download and removal for a stored Agent file. Removal asks once more
    // inline: it is permanent and the agent loses access to the file.
    // Without `blob` (a page that runs in a frame, showStoredPage) the file
    // is fetched when it is asked for.
    function storedFileActions(att, blob, picture = false) {
      const row = document.createElement("div");
      row.className = "attachment-viewer-actions";
      const download = document.createElement("button");
      download.type = "button";
      download.className = "attachment-viewer-action";
      const share = picture && window.App?.native?.can("save-file");
      download.textContent = share ? "Share file" : "Download";
      if (picture) {
        row.classList.add("picture-actions");
        if (share) download.classList.add("is-share");
      }
      download.addEventListener("click", function () {
        Promise.resolve(blob || window.App.agentWorkspace.openFile(att.fileId).then(function (file) { return file.blob; }))
          .then(function (data) { window.App.saveFile(data, att.name); })
          .catch(function (failure) {
            window.App?.showPopup?.(window.App.userError(failure, { fallback: "The file request failed. Try again." }));
          });
      });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "attachment-viewer-action is-quiet";
      remove.textContent = "Remove from chat";
      remove.addEventListener("click", function () {
        row.replaceChildren();
        const question = document.createElement("span");
        question.className = "attachment-viewer-confirm";
        question.textContent = "Remove " + att.name + "? The agent can no longer use it in this chat.";
        const confirm = document.createElement("button");
        confirm.type = "button";
        confirm.className = "attachment-viewer-action is-danger";
        confirm.textContent = "Remove";
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "attachment-viewer-action is-quiet";
        cancel.textContent = "Cancel";
        cancel.addEventListener("click", function () {
          const restored = storedFileActions(att, blob, picture);
          row.replaceWith(restored);
          restored.querySelector(".is-quiet")?.focus({ preventScroll: true });
        });
        confirm.addEventListener("click", async function () {
          confirm.disabled = cancel.disabled = true;
          confirm.textContent = "Removing…";
          try {
            await window.App.agentWorkspace.removeFile(att.fileId);
            closeAttachmentViewer();
          } catch (failure) {
            window.App?.showPopup?.(window.App.userError(failure, { context: "delete" }));
            confirm.disabled = cancel.disabled = false;
            confirm.textContent = "Remove";
          }
        });
        row.append(question, confirm, cancel);
        cancel.focus();
      });
      // A created document's PDF is removed with its version, from the
      // document's own row (agent-workspace.js): its preview only downloads.
      if (att.removable === false) row.append(download);
      else row.append(download, remove);
      return row;
    }

    // What a picture made in the page offers besides itself (a drawing in an
    // answer, diagram-render.js: its code to copy, its file to download):
    // { label, run, done } each, `done` the word the button says for a moment
    // once `run` has succeeded.
    function pictureActions(actions) {
      const row = document.createElement("div");
      row.className = "attachment-viewer-actions";
      actions.forEach(function (action) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "attachment-viewer-action";
        button.textContent = action.label;
        button.addEventListener("click", function () {
          Promise.resolve().then(action.run).then(function () {
            if (!action.done) return;
            button.textContent = action.done;
            clearTimeout(button._doneTimer);
            button._doneTimer = setTimeout(function () { button.textContent = action.label; }, 1600);
          }, function (failure) {
            window.App?.showPopup?.(window.App.userError(failure, { fallback: "That didn’t work. Try again." }));
          });
        });
        row.appendChild(button);
      });
      return row;
    }

    // A gallery's pictures load once each, and its neighbours before they
    // are asked for: paging is a slideshow, not a download each time.
    let galleryFiles = new Map();

    // A stored file as the picture it shows, a data: URL, or "": a picture
    // by its type, or an SVG the agent shared (att.picture "svg"), which is
    // served as a download and drawn here as an image that runs nothing
    // (diagram-render.js), for the theme on screen.
    async function storedPicture(att, file) {
      if (att.picture === "svg") {
        const drawings = window.ConsensusDiagram;
        if (!drawings) return "";
        const entry = drawings.request(await readBlob(file.blob, "readAsText"));
        await entry.done;
        return entry.state === "drawn" ? "data:image/svg+xml;base64," + entry.picture.data : "";
      }
      return String(file.mime || att.mime).indexOf("image/") === 0 ? readDataUrl(file.blob) : "";
    }

    function storedFile(att) {
      if (!viewerGallery) return window.App.agentWorkspace.openFile(att.fileId);
      let entry = galleryFiles.get(att.fileId);
      if (!entry) {
        entry = { done: false };
        entry.load = window.App.agentWorkspace.openFile(att.fileId).then(async function (file) {
          const image = await storedPicture(att, file);
          entry.done = true;
          return Object.assign({}, file, { image: image });
        });
        // A failed load may be asked for again.
        entry.load.catch(function () { if (galleryFiles.get(att.fileId) === entry) galleryFiles.delete(att.fileId); });
        galleryFiles.set(att.fileId, entry);
      }
      return entry.load;
    }

    function preloadNeighbours() {
      if (!viewerGallery) return;
      const items = viewerGallery.items;
      for (const step of [1, -1]) {
        const item = items[(viewerGallery.index + step + items.length) % items.length];
        if (item?.fileId) storedFile(item).catch(function () {});
      }
    }

    function showStoredAttachment(att) {
      const token = viewerToken;
      if (!galleryFiles.get(att.fileId)?.done) {
        const loading = document.createElement("p");
        loading.className = "attachment-viewer-loading";
        loading.textContent = "Loading preview…";
        viewerBody.appendChild(loading);
      }
      storedFile(att).then(async function (file) {
        const mime = file.mime || att.mime;
        const image = file.image !== undefined ? file.image : await storedPicture(att, file);
        if (token !== viewerToken) return;
        viewerBody.innerHTML = "";
        if (image) {
          const img = document.createElement("img");
          img.className = "attachment-viewer-image";
          img.alt = att.name;
          img.src = image;
          viewerBody.appendChild(img);
          fitPicture(img, att.picture === "svg");
          // A picture from the web names the page it came from (agent_web_images.py).
          if (att.page && att.host) {
            const source = document.createElement("a");
            source.className = "attachment-viewer-source";
            source.href = att.page;
            source.target = "_blank";
            source.rel = "noopener noreferrer nofollow";
            source.textContent = att.host;
            source.setAttribute("data-i18n-skip", "");
            viewerBody.appendChild(source);
          }
        } else if (mime.indexOf("text/") === 0 && file.blob.size <= TEXT_PREVIEW_BYTES) {
          const text = await readBlob(file.blob, "readAsText");
          if (token !== viewerToken) return;
          viewerBody.appendChild(textPreview(text, att.name));
        } else if (mime === "application/pdf" || mime.indexOf("text/") === 0) {
          viewerObjectUrl = URL.createObjectURL(mime.indexOf("text/") === 0
            ? new Blob([file.blob], { type: "text/plain;charset=utf-8" }) : file.blob);
          const frame = document.createElement("iframe");
          frame.className = "attachment-viewer-frame";
          frame.title = att.name;
          frame.src = viewerObjectUrl;
          viewerBody.appendChild(frame);
        } else {
          viewerBody.appendChild(viewerNotice(chipIconLabel(mime),
            "This file type cannot be previewed here. Download it to open it."));
        }
        viewerBody.appendChild(storedFileActions(att, file.blob, Boolean(image)));
        preloadNeighbours();
      }).catch(function (failure) {
        if (token !== viewerToken) return;
        viewerBody.innerHTML = "";
        viewerBody.appendChild(viewerNotice(chipIconLabel(att.mime),
          window.App.userError(failure, { fallback: "This file couldn’t be loaded. Try again." })));
      });
    }

    // A page the agent shared (agent-workspace.js pageCard), on the stage:
    // the same frame as under its answer, at the window's size, loaded from
    // an address of its own.
    function showStoredPage(att) {
      const token = viewerToken;
      const loading = document.createElement("p");
      loading.className = "attachment-viewer-loading";
      loading.textContent = "Loading preview…";
      viewerBody.appendChild(loading);
      window.App.agentWorkspace.pageAddress(att.fileId).then(function (address) {
        if (token !== viewerToken) return;
        viewerBody.innerHTML = "";
        const frame = window.App.agentWorkspace.pageFrame(att.name, "attachment-viewer-frame");
        frame.src = address.url;
        viewerBody.appendChild(frame);
        viewerBody.appendChild(storedFileActions(att, null));
      }).catch(function (failure) {
        if (token !== viewerToken) return;
        viewerBody.innerHTML = "";
        viewerBody.appendChild(viewerNotice(chipIconLabel(att.mime),
          window.App.userError(failure, { fallback: "This file couldn’t be loaded. Try again." })));
      });
    }

    // A page written in an answer (markdown-stream.js "View as page"), on
    // the stage. Its code never runs in this page: the frame loads the fixed
    // document of app/core/html_page.py (written_document), whose answer is
    // sandboxed like a shared page's, and that document gets the code as a
    // message once it stands. Its origin is no address, so the message can
    // name none; it goes to the window of this frame.
    const WRITTEN_PAGE = "/agent/pages/written";
    function showWrittenPage(att) {
      const frame = window.App.agentWorkspace.pageFrame(att.title || att.name, "attachment-viewer-frame");
      frame.addEventListener("load", function () {
        // An empty frame reports a load of its own when it enters the page.
        if (!frame.getAttribute("src")) return;
        frame.contentWindow?.postMessage({ consensPage: { source: att.htmlSource } }, "*");
      });
      frame.src = WRITTEN_PAGE;
      viewerBody.appendChild(frame);
      // A file from a linked computer must download byte-for-byte, even if
      // decoding the preview removed a BOM.
      if (att.fileId) {
        viewerBody.appendChild(storedFileActions(att, null));
        return;
      }
      const row = document.createElement("div");
      row.className = "attachment-viewer-actions";
      // What the page asks for elsewhere stays out (the policy of its
      // answer): said once, so a page that looks unfinished explains itself.
      if (att.outside > 0) {
        const note = document.createElement("span");
        note.className = "attachment-viewer-note";
        note.textContent = att.outside === 1
          ? "This page runs without the network. One file it asks for at another address was not loaded."
          : `This page runs without the network. ${att.outside} files it asks for at other addresses were not loaded.`;
        row.appendChild(note);
      }
      const download = document.createElement("button");
      download.type = "button";
      download.className = "attachment-viewer-action";
      download.textContent = "Download";
      download.addEventListener("click", function () {
        window.App.saveFile(new Blob([att.htmlSource], { type: "text/html;charset=utf-8" }), att.name);
      });
      row.appendChild(download);
      viewerBody.appendChild(row);
    }

    // Another file with the same name, size and type is another preview:
    // the key also takes a fingerprint of the bytes (FNV-1a over the Base64).
    function contentKey(data) {
      let hash = 0x811c9dc5;
      for (let i = 0; i < data.length; i++) {
        hash ^= data.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
      }
      return (hash >>> 0).toString(16);
    }

    // Documents, code and text open in the preview beside the chat
    // (file-viewer.js); pictures stay in this dialog, which pages
    // through a gallery. A stored file previews as the server's preview of it
    // (an Office file's PDF, a Word file's text), a file only in this page
    // (Compare) from its bytes; a Word file there keeps the note below.
    function openInFileViewer(att) {
      const viewer = window.App?.fileViewer;
      if (!viewer || !att || String(att.mime || "").indexOf("image/") === 0 || !window.App.fileKinds.previews(att)) return false;
      const type = window.App.fileKinds.describe(att);
      const label = (String(att.name || "").match(/\.([a-z0-9]{1,5})$/i)?.[1] || type.label).toUpperCase();
      if (att.fileId && window.App?.agentWorkspace?.openPreview) {
        viewer.open({
          key: att.fileId, name: att.name, title: att.title, mime: att.mime, preview: att.preview, kind: att.kind,
          family: att.family, trigger: att.trigger,
          load: function () { return window.App.agentWorkspace.openPreview(att.fileId); },
          downloads: att.downloads || [{ label: label, run: function () {
            return window.App.agentWorkspace.openFile(att.fileId).then(function (file) { window.App.saveFile(file.blob, att.name); });
          } }],
          remove: att.removable === false ? null : function () { return window.App.agentWorkspace.removeFile(att.fileId); },
        });
        return true;
      }
      if (!att.data || att.previewOnly || (type.view === "pdf" && att.mime !== "application/pdf")) return false;
      viewer.open({
        key: "local:" + imageKey(att) + ":" + contentKey(att.data), name: att.name, mime: att.mime, trigger: att.trigger,
        load: function () { return Promise.resolve({ blob: base64ToBlob(att.data, att.mime), mime: att.mime }); },
        downloads: [{ label: label, run: function () { window.App.saveFile(base64ToBlob(att.data, att.mime), att.name); } }],
      });
      return true;
    }

    function openAttachmentViewer(att) {
      if (!viewerOverlay || !viewerBody) return;
      const written = typeof att?.htmlSource === "string" && Boolean(window.App?.agentWorkspace?.pageFrame);
      const runs = written || Boolean(att?.htmlPage && att.fileId && window.App?.agentWorkspace?.pageAddress);
      if (!att?.gallery && !runs && openInFileViewer(att)) {
        if (viewerOverlay.hasAttribute("open")) closeAttachmentViewer();
        return;
      }
      // A newer preview makes an older stored file's answer stale; an open
      // dialog stays open and only changes what it shows.
      viewerToken++;
      releaseViewerContent();
      viewerTitle.textContent = att.title || att.name;
      showGalleryPlace(att);
      const mime = String(att.mime || "");
      const shown = Boolean(att.fileId || att.data) && !att.previewOnly;
      const picture = shown && !runs && (mime.indexOf("image/") === 0 || att.picture === "svg");
      setStage(written || (shown && (picture || mime === "application/pdf" || runs)));
      hug(picture && !viewerGallery ? "wait" : null);

      if (written) {
        showWrittenPage(att);
      } else if (runs) {
        showStoredPage(att);
      } else if (att.fileId && window.App?.agentWorkspace?.openFile) {
        showStoredAttachment(att);
      } else if (att.previewOnly || !att.data) {
        const notice = document.createElement("div");
        notice.className = "attachment-viewer-notice";
        const icon = document.createElement("span");
        icon.className = "attachment-chip-icon";
        icon.textContent = chipIconLabel(att.mime);
        const text = document.createElement("p");
        text.textContent = "This file was attached to the saved chat. To keep storage light, only the file name is stored – not the file itself.";
        notice.appendChild(icon);
        notice.appendChild(text);
        viewerBody.appendChild(notice);
      } else if (att.mime === DOCX_MIME) {
        // Browser können DOCX nicht inline rendern – nur Hinweis zeigen.
        const notice = document.createElement("div");
        notice.className = "attachment-viewer-notice";
        const icon = document.createElement("span");
        icon.className = "attachment-chip-icon";
        icon.textContent = "DOC";
        const text = document.createElement("p");
        text.textContent = "Word documents cannot be previewed here. The extracted text is sent to the models with your question.";
        notice.appendChild(icon);
        notice.appendChild(text);
        viewerBody.appendChild(notice);
      } else if (att.mime.indexOf("image/") === 0) {
        const img = document.createElement("img");
        img.className = "attachment-viewer-image";
        img.alt = att.name;
        img.src = "data:" + att.mime + ";base64," + att.data;
        viewerBody.appendChild(img);
        if (att.actions?.length) viewerBody.appendChild(pictureActions(att.actions));
        fitPicture(img, att.drawing, att);
      } else if (att.mime.indexOf("text/") === 0 && att.data.length * 3 / 4 <= TEXT_PREVIEW_BYTES) {
        try {
          viewerBody.appendChild(textPreview(base64Text(att.data), att.name));
        } catch (e) {
          viewerBody.appendChild(viewerNotice(chipIconLabel(att.mime), "Preview is not available in this browser."));
        }
      } else {
        try {
          viewerObjectUrl = URL.createObjectURL(base64ToBlob(att.data, att.mime));
          const frame = document.createElement("iframe");
          frame.className = "attachment-viewer-frame";
          frame.title = att.name;
          frame.src = viewerObjectUrl;
          viewerBody.appendChild(frame);
        } catch (e) {
          const fallback = document.createElement("p");
          fallback.className = "attachment-viewer-notice";
          fallback.textContent = "Preview is not available in this browser.";
          viewerBody.appendChild(fallback);
        }
      }

      if (!viewerOverlay.hasAttribute("open")) {
        if (window.App?.modalDialog) window.App.modalDialog.open(viewerOverlay, {
          focus: window.App.popover?.phone?.() ? viewerTitle : viewerClose,
        });
        else viewerOverlay.setAttribute("open", "");
      }
      // Paging through a gallery is still the one view.
      if (!att.paged) trackAppEvent("app_attachment_viewed", { mime: att.mime, preview_only: !!att.previewOnly, stored: !!att.fileId });
    }

    if (viewerClose) viewerClose.addEventListener("click", closeAttachmentViewer);

    // A gallery's pictures one after the other: the arrows, ← and → or a
    // swipe, from the last back to the first; "2 / 5" beside the title.
    function showGalleryPlace(att) {
      const items = Array.isArray(att.gallery) ? att.gallery : [];
      viewerGallery = items.length > 1 ? { items: items, index: Math.min(Math.max(0, att.index || 0), items.length - 1) } : null;
      // Another gallery (or none) keeps none of the last one's pictures.
      const ids = viewerGallery ? new Set(items.map(function (item) { return item.fileId; })) : new Set();
      for (const id of [...galleryFiles.keys()]) if (!ids.has(id)) galleryFiles.delete(id);
      if (viewerCount) {
        viewerCount.hidden = !viewerGallery;
        viewerCount.textContent = viewerGallery ? (viewerGallery.index + 1) + " / " + items.length : "";
      }
      if (viewerPrev) viewerPrev.hidden = !viewerGallery;
      if (viewerNext) viewerNext.hidden = !viewerGallery;
      if (viewerBody) viewerBody.classList.toggle("is-gallery", !!viewerGallery);
    }

    function pageGallery(step) {
      if (!viewerGallery || !viewerOverlay?.hasAttribute("open")) return;
      const items = viewerGallery.items;
      const index = (viewerGallery.index + step + items.length) % items.length;
      openAttachmentViewer(Object.assign({}, items[index], { gallery: items, index: index, paged: true }));
    }

    if (viewerPrev) viewerPrev.addEventListener("click", function () { pageGallery(-1); });
    if (viewerNext) viewerNext.addEventListener("click", function () { pageGallery(1); });
    // On the document: a page step empties the body, and a focused Download
    // or source link inside it leaves the focus on <body>. An enlarged
    // picture moves with the arrows instead (image-zoom.js listens after us).
    if (viewerOverlay) {
      document.addEventListener("keydown", function (event) {
        if (!viewerGallery || !viewerOverlay.hasAttribute("open")) return;
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        if (viewerZoom?.zoomed()) return;
        event.preventDefault();
        pageGallery(event.key === "ArrowLeft" ? -1 : 1);
      });
    }
    if (viewerBody) {
      let swipe = null;
      // A second finger pinches and an enlarged picture pans: neither pages.
      viewerBody.addEventListener("pointerdown", function (event) {
        swipe = viewerGallery && event.pointerType !== "mouse" && event.isPrimary !== false && !viewerZoom?.zoomed()
          ? { x: event.clientX, y: event.clientY } : null;
      });
      viewerBody.addEventListener("pointercancel", function () { swipe = null; });
      viewerBody.addEventListener("pointerup", function (event) {
        if (!swipe) return;
        const dx = event.clientX - swipe.x, dy = event.clientY - swipe.y;
        swipe = null;
        if (Math.abs(dx) > 48 && Math.abs(dx) > 1.5 * Math.abs(dy)) pageGallery(dx < 0 ? 1 : -1);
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
        sizeEl.textContent = "Loading from Google Drive…";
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
        openAttachmentViewer(Object.assign({}, att, { trigger: preview }));
      });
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
    function messageMeta() {
      return (window.pendingAttachments || [])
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
    function messageText() {
      return (window.pendingAttachments || [])
        .filter(function (att) { return !att.previewOnly && att.data; })
        .map(function (att) { return String(att.name || "").trim(); })
        .filter(Boolean)
        .join(", ");
    }

    function detachForMessage() {
      invalidateImports();
      const meta = messageMeta();
      if (window.pendingAttachments.length) {
        window.pendingAttachments = [];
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
      if (source === "paste") {
        return "pasted-image-" + Date.now() + (index ? "-" + (index + 1) : "") + "." + imageExtension(mime);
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
            list.push(attachment);
            if (own === tray) renderAttachmentChips();
            // Read for a draft that is set aside by now: it is kept with it
            // (draft-files.js), and the field shows nothing of it.
            else window.App?.draftFiles?.save();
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
        origin: item.origin || null, loading: true };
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
        if (release()) addFiles([file], { source: source, origin: item.origin, tray: own });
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

    function isImageLike(file) {
      if (String(file.type || "").toLowerCase().indexOf("image/") === 0) return true;
      const name = String(file.name || "").toLowerCase();
      return /\.(png|jpe?g|webp)$/.test(name);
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
      if (!clipboard || typeof clipboard.getData !== "function") return false;
      if (!String(clipboard.getData("text/plain") || "").trim()) return false;
      if (Array.from(clipboard.types || []).indexOf("text/rtf") !== -1) return true;
      return /urn:schemas-microsoft-com:office|ProgId|LibreOffice/i.test(String(clipboard.getData("text/html") || ""));
    }

    // Counted as Send counts an Agent message (validateInputText, app-init.js).
    function messageLength(text) {
      return [...String(text).normalize("NFKC").trim()].length;
    }

    function pastedTextName() {
      const base = window.App?.t?.("Pasted text") || "Pasted text";
      const taken = new Set((window.pendingAttachments || []).map(function (att) { return att.name; }));
      let name = base + ".txt";
      for (let n = 2; taken.has(name); n++) name = base + " " + n + ".txt";
      return name;
    }

    // Text that would take an Agent message over its limit goes along as a
    // text file: Send would refuse the message, and attaching a file by hand
    // is a detour on a phone. Only Agent reads a text file whole; a guest,
    // a draft with no free slot, or a short paste (a sentence into a long
    // draft) keeps the text in the field, where Send says what is wrong.
    function pasteLongText(text) {
      if (window.App?.runMode?.effective?.() !== "agent" || !canAttach()) return;
      if (window.pendingAttachments.length + tray.reads >= ATTACH_MAX_FILES) return;
      const maxChars = Number(window.APP_LIMITS?.consensus_max_question_chars || 8000);
      if (!text.trim() || messageLength(text) <= maxChars / 8) return;
      const value = questionInput.value;
      const start = questionInput.selectionStart ?? value.length;
      const end = questionInput.selectionEnd ?? start;
      if (messageLength(value.slice(0, start) + text + value.slice(end)) <= maxChars) return;
      addFiles([new File([text], pastedTextName(), { type: "text/plain" })], { source: "paste_text" });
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

    // What the clipboard holds besides words for the field: true when it was
    // taken as a picture or a text file.
    function paste(clipboard) {
      const files = isOfficeText(clipboard) ? [] : transferFiles(clipboard).filter(isImageLike);
      if (!files.length) return pasteLongText(String(clipboard?.getData?.("text/plain") || "")) === true;
      pasteImages(files);
      return true;
    }
    window.App.attachments.paste = paste;

    if (questionInput) {
      questionInput.addEventListener("paste", function (event) {
        if (paste(event.clipboardData)) event.preventDefault();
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
        // Drag-and-drop supports the same whitelist as the file picker.
        // Only clipboard paste stays image-only so normal text paste keeps
        // behaving like text input.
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
