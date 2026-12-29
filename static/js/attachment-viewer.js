// =====================================================================
// attachment-viewer.js
// The preview of one file in its dialog: a picture (also a gallery of them)
// that zooms, a page that runs in its frame, a text, a PDF, or the note that
// a file cannot be shown. Documents go on to the preview beside the chat
// (file-viewer.js). The later group "picture-viewer": attachments.js opens it.
// Export: window.App.attachmentViewer.{open, close}.
// =====================================================================

(function () {
  "use strict";
  const trackAppEvent = (name, data) => window.trackUmamiEvent?.(name, data);
  const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

  const viewerOverlay = document.getElementById("attachmentViewerModal");
  const viewerTitle = document.getElementById("attachmentViewerTitle");
  const viewerBody = document.getElementById("attachmentViewerBody");
  const viewerClose = document.getElementById("attachmentViewerClose");
  const viewerAdd = document.getElementById("attachmentViewerAdd");
  const viewerCount = document.getElementById("attachmentViewerCount");
  let viewerObjectUrl = null;
  // The picture on show and, once it is here, its stored file.
  let viewerAtt = null, viewerFile = null;
  // The pictures a gallery pages through and the one shown (agent-workspace.js
  // picturesFrom passes the chat's with the one that was clicked), else null.
  let viewerGallery = null;
  // Stored Agent files load asynchronously; a newer open or a close makes
  // an older response stale so it can never paint into the wrong preview.
  let viewerToken = 0;
  // The picture shown zooms (image-zoom.js): pinch, double tap or click,
  // + / - / 0, the arrow keys, inside the body.
  let viewerZoom = null;
  // The file on show, for the slideshow that keeps its picture while it leaves.
  let viewerShown = "";
  const slides = viewerBody ? window.App.pictureSlides.create({
    body: viewerBody,
    prev: document.getElementById("attachmentViewerPrev"),
    next: document.getElementById("attachmentViewerNext"),
    strip: document.getElementById("attachmentViewerStrip"),
    open: function () { return Boolean(viewerOverlay?.hasAttribute("open")); },
    zoomed: function () { return Boolean(viewerZoom?.zoomed()); },
    paint: function (item) { return galleryNeighbour(item); },
    small: function (item, ask) { return window.App.agentWorkspace?.pictureOnPage?.(item.fileId, ask) || ""; },
    go: function (index) { pageGallery(index); },
  }) : null;
  let markup = null;
  // A touch can synthesize a mouse press after the label has gained focus.
  // The shorter toolbar can have moved the canvas out from under that point.
  viewerBody?.addEventListener("mousedown", event => {
    if (markup?.entering()) event.preventDefault();
  });
  function zoomable(img) {
    if (viewerZoom) viewerZoom.detach();
    viewerZoom = window.App?.imageZoom?.attach(img, { frame: viewerBody, drawing: markup,
      active: function () { return Boolean(viewerOverlay?.hasAttribute("open")); } }) || null;
    return viewerZoom;
  }

  // Pictures, drawings and PDFs take the window, less a margin
  // (components-attachment-viewer.css .is-stage); text and notes keep the
  // card.
  function setStage(on) {
    if (viewerOverlay) viewerOverlay.classList.toggle("is-stage", Boolean(on));
  }

  // Keep the gallery arrows on the dialog, outside the fitted card.
  // hug("wait") waits small for image dimensions. hug(null) measures the
  // whole available space, independent of the previous picture.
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
  // The size a picture has fitted into the room, and how much of its own that is.
  function fittedInto(roomWidth, roomHeight, width, height) {
    const scale = Math.min(roomWidth / width, roomHeight / height, PICTURE_GROWS);
    return { scale: scale, width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
  }
  // A gallery always starts fitted. Starting enlarged would hide the ends
  // of a panorama and take the arrow keys away from the slideshow.
  // ``known``: the picture's own size where the caller has it ({ width,
  // height }, a drawing made in the page): it is placed before its bytes
  // are decoded, so the card never shows at its waiting size first.
  function fitPicture(img, drawing, known) {
    const size = known && known.width > 0 && known.height > 0 ? { width: known.width, height: known.height, stored: Boolean(known.fileId || known.stored) } : null;
    viewerPicture = { img: img, drawing: Boolean(drawing), known: size };
    img.classList.toggle("is-drawing", Boolean(drawing));
    const place = function () {
      if (!viewerPicture || viewerPicture.img !== img || !img.isConnected) return;
      // A smaller copy may stand in for a stored picture until it is here.
      const own = Boolean(size && (viewerGallery || size.stored));
      const width = (own ? 0 : img.naturalWidth) || size?.width || 0, height = (own ? 0 : img.naturalHeight) || size?.height || 0;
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
      const { scale, ...fit } = fittedInto(roomWidth, roomHeight, width, height);
      const shown = [fit.width, fit.height];
      img.style.width = shown[0] + "px";
      img.style.height = shown[1] + "px";
      let start = 1;
      if (viewerGallery) start = 1;
      else if (drawing && scale < DRAWING_READABLE) start = DRAWING_READABLE / scale;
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
      if (viewerGallery) slides.fitted();
      const zoom = zoomable(img);
      if (zoom && start > 1) zoom.startAt(start);
    };
    // It zooms at once; it is sized after the source and the actions under
    // it are in (they follow in the same task), and once its own size is
    // known, before it is painted at the size it loaded with.
    zoomable(img);
    const loaded = img === markup?.canvas || (img.complete && img.naturalWidth > 0);
    // The slide distance depends on the incoming card. Measure it before
    // picture-slides starts the transition, while the dialog is already open.
    if (viewerGallery && viewerOverlay?.hasAttribute("open") && (loaded || size)) place();
    else if (loaded || size) Promise.resolve().then(place);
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
  // Paging keeps the picture before in sight until it has moved out (picture-slides.js).
  function releaseViewerContent(paging) {
    const leaving = paging && viewerPicture ? viewerPicture.img : null;
    viewerPicture = null;
    viewerBody.classList.remove("has-markup");
    markup?.panel.remove();
    markup = null;
    if (viewerZoom) {
      viewerZoom.detach();
      viewerZoom = null;
    }
    if (leaving?.isConnected) slides.hold(leaving, viewerShown);
    else slides?.clear();
    for (const child of [...(viewerBody?.children || [])]) if (child !== slides?.layer) child.remove();
    if (viewerObjectUrl) {
      URL.revokeObjectURL(viewerObjectUrl);
      viewerObjectUrl = null;
    }
  }

  function settleViewerClose() {
    // Committing a stroke redraws the tray, including the dialog's opener.
    if (document.activeElement === document.body) markup?.restoreFocus();
    const token = ++viewerToken;
    const wait = window.App?.motion ? window.App.motion.ms("state") + 60 : 0;
    window.setTimeout(function () {
      if (token === viewerToken && !(viewerOverlay && viewerOverlay.hasAttribute("open"))) releaseViewerContent();
    }, wait);
  }

  if (viewerOverlay) window.App?.modalDialog?.bind(viewerOverlay, { onClose: settleViewerClose });

  // Include the small inset beside the image in the backdrop. A pan that
  // ends there, a pinch or a press on a picture must leave the viewer open.
  let onInset = false;
  viewerBody?.addEventListener("pointerdown", event => {
    onInset = event.pointerType === "mouse" && event.target === viewerBody && viewerPicture && !viewerZoom?.zoomed();
  });
  viewerBody?.addEventListener("click", event => {
    if (onInset && event.target === viewerBody && !viewerZoom?.zoomed()) closeAttachmentViewer();
    onInset = false;
  });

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
      Promise.resolve(blob || storedFile(att).then(function (file) { return file.blob; }))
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
      row.classList.add("is-asking");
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

  const isPicture = att => att.picture === "svg" || String(att.mime || "").indexOf("image/") === 0;

  function storedFile(att) {
    if (!viewerGallery && !isPicture(att)) return window.App.agentWorkspace.openFile(att.fileId);
    let entry = galleryFiles.get(att.fileId);
    if (!entry) {
      entry = { image: "" };
      entry.load = window.App.agentWorkspace.openFile(att.fileId).then(async function (file) {
        const image = await storedPicture(att, file);
        entry.image = image;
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
      const item = items[viewerGallery.index + step];
      if (!item?.fileId) continue;
      storedFile(item).then(function (file) {
        const beside = slides.side(item.fileId);
        if (beside && file.image) sharpen(beside, file.image);
        else slides.settled();
      }).catch(function () {});
    }
  }

  // A picture of the gallery in the best copy there is: its own bytes, else
  // the smaller one the chat shows. null while there is neither.
  function galleryPicture(att) {
    const src = galleryFiles.get(att.fileId)?.image || window.App.agentWorkspace?.pictureOnPage?.(att.fileId) || "";
    if (!src) return null;
    const img = document.createElement("img");
    img.className = "attachment-viewer-image";
    img.decoding = "sync";
    img.src = src;
    return img;
  }
  // A neighbour waits at the size it will have, decoded, so nothing about it
  // changes when it is its turn.
  function galleryNeighbour(att) {
    const img = galleryPicture(att);
    if (!img) return null;
    img.classList.toggle("is-drawing", att.picture === "svg");
    const place = function () {
      const width = att.width || img.naturalWidth, height = att.height || img.naturalHeight;
      const style = getComputedStyle(viewerBody);
      const across = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const down = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
      if (!(width > 0 && height > 0 && viewerBody.clientWidth > across && viewerBody.clientHeight > down)) return;
      const fit = fittedInto(viewerBody.clientWidth - across, viewerBody.clientHeight - down, width, height);
      img.style.width = fit.width + "px";
      img.style.height = fit.height + "px";
    };
    if (img.decode) img.decode().then(place, function () {});
    place();
    return img;
  }
  // The full picture in place of its smaller copy, once it can be drawn at once.
  async function sharpen(img, image) {
    if (img.src === image) return;
    const full = new Image();
    full.src = image;
    if (full.decode) await full.decode().catch(function () {});
    img.src = image;
  }

  // Nothing waits for bytes that the chat has already: a picture, alone or in
  // the slideshow, stands at once with its source and its actions, and gets sharp.
  function showGalleryPicture(att) {
    const token = viewerToken;
    let img = slides.take(att.fileId) || galleryPicture(att);
    let loading = null;
    const put = function () {
      img.className = "attachment-viewer-image";
      img.alt = att.name;
      viewerBody.prepend(img);
      fitPicture(img, att.picture === "svg", att);
    };
    if (!img) {
      loading = document.createElement("p");
      loading.className = "attachment-viewer-loading";
      loading.textContent = "Loading preview…";
      viewerBody.appendChild(loading);
    }
    const source = sourceLink(att);
    viewerBody.classList.toggle("has-only-download", !source && att.removable === false);
    if (source) viewerBody.appendChild(source);
    viewerBody.appendChild(storedFileActions(att, null, true));
    if (img) put();
    storedFile(att).then(function (file) {
      if (token !== viewerToken) return;
      viewerFile = file;
      loading?.remove();
      if (!file.image) {
        img?.remove();
        viewerBody.prepend(viewerNotice(window.App.attachments.kindLabel(file.mime || att.mime),
          "This file type cannot be previewed here. Download it to open it."));
      } else if (img) {
        sharpen(img, file.image).then(function () {
          // Without a known size the smaller copy was fitted by its own.
          if (token === viewerToken && !viewerGallery && !(att.width > 0)) fitPicture(img, att.picture === "svg", att);
        });
      }
      else { img = galleryPicture(att); put(); }
      preloadNeighbours();
    }).catch(function (failure) {
      if (token !== viewerToken) return;
      loading?.remove();
      // The copy from the chat is better than a notice. Without it and without
      // neighbours the reason stands alone: there is nothing to save.
      if (!img && !viewerGallery) viewerBody.querySelector(".attachment-viewer-actions")?.remove();
      if (!img) viewerBody.prepend(viewerNotice(window.App.attachments.kindLabel(att.mime),
        window.App.userError(failure, { fallback: "This file couldn’t be loaded. Try again." })));
      preloadNeighbours();
    });
  }

  // A picture from the web names the page it came from (agent_web_images.py).
  function sourceLink(att) {
    if (!att.page || !att.host) return null;
    const source = document.createElement("a");
    source.className = "attachment-viewer-source";
    source.href = att.page;
    source.target = "_blank";
    source.rel = "noopener noreferrer nofollow";
    source.textContent = att.host;
    source.setAttribute("data-i18n-skip", "");
    return source;
  }

  function showStoredAttachment(att) {
    if (viewerGallery || isPicture(att)) { showGalleryPicture(att); return; }
    const token = viewerToken;
    const loading = document.createElement("p");
    loading.className = "attachment-viewer-loading";
    loading.textContent = "Loading preview…";
    viewerBody.appendChild(loading);
    storedFile(att).then(async function (file) {
      const mime = file.mime || att.mime;
      if (token !== viewerToken) return;
      viewerFile = file;
      viewerBody.innerHTML = "";
      if (mime.indexOf("text/") === 0 && file.blob.size <= TEXT_PREVIEW_BYTES) {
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
        viewerBody.appendChild(viewerNotice(window.App.attachments.kindLabel(mime),
          "This file type cannot be previewed here. Download it to open it."));
      }
      viewerBody.appendChild(storedFileActions(att, file.blob, false));
    }).catch(function (failure) {
      if (token !== viewerToken) return;
      viewerBody.innerHTML = "";
      viewerBody.appendChild(viewerNotice(window.App.attachments.kindLabel(att.mime),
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
      viewerBody.appendChild(viewerNotice(window.App.attachments.kindLabel(att.mime),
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
      key: "local:" + window.App.attachments.keyOf(att) + ":" + contentKey(att.data), name: att.name, mime: att.mime, trigger: att.trigger,
      load: function () { return Promise.resolve({ blob: base64ToBlob(att.data, att.mime), mime: att.mime }); },
      downloads: [{ label: label, run: function () { window.App.saveFile(base64ToBlob(att.data, att.mime), att.name); } }],
    });
    return true;
  }

  async function editDraft(att, img) {
    const token = viewerToken;
    const source = att.markup ? new Image() : img;
    if (att.markup) source.src = "data:" + att.markup.original.mime + ";base64," + att.markup.original.data;
    try {
      await source.decode();
      if (token !== viewerToken || !img.isConnected) return;
      markup = window.App.imageMarkup.create(att, source, original => {
        window.App.saveFile(base64ToBlob(original.data, original.mime), original.name);
      });
    } catch {
      // A browser that cannot decode or draw still has the ordinary preview.
      return;
    }
    if (!markup) return;
    const { canvas, panel } = markup;
    img.replaceWith(canvas);
    viewerBody.classList.add("has-markup");
    viewerCard.append(panel);
    fitPicture(canvas, false, { width: canvas.width, height: canvas.height });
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
    viewerFile = null;
    // The focus stays on the action it was on, now of the next picture.
    const acting = att.paged && viewerBody.contains(document.activeElement);
    releaseViewerContent(att.paged);
    viewerTitle.textContent = att.title || att.name;
    showGalleryPlace(att);
    const mime = String(att.mime || "");
    const shown = Boolean(att.fileId || att.data) && !att.previewOnly;
    const picture = shown && !runs && (mime.indexOf("image/") === 0 || att.picture === "svg");
    setStage(written || (shown && (picture || mime === "application/pdf" || runs)));
    if (!att.paged || !picture) hug(picture ? "wait" : null);
    if (att.draftPicture) att.replacePicture = window.App.imageMarkup.editor(att);
    // One that lies in the message field already has nowhere to go.
    viewerAtt = picture && !att.replacePicture && !att.trigger?.closest?.("#attachmentBar") ? att : null;
    if (viewerAdd) viewerAdd.hidden = !viewerAtt || !window.App.attachments.takesPictures?.();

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
      icon.textContent = window.App.attachments.kindLabel(att.mime);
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
      if (att.replacePicture) editDraft(att, img);
    } else if (att.mime.indexOf("text/") === 0 && att.data.length * 3 / 4 <= TEXT_PREVIEW_BYTES) {
      try {
        viewerBody.appendChild(textPreview(base64Text(att.data), att.name));
      } catch (e) {
        viewerBody.appendChild(viewerNotice(window.App.attachments.kindLabel(att.mime), "Preview is not available in this browser."));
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

    if (acting) viewerBody.querySelector(".attachment-viewer-action")?.focus({ preventScroll: true });
    if (!viewerOverlay.hasAttribute("open")) {
      if (window.App?.modalDialog) window.App.modalDialog.open(viewerOverlay, {
        opener: att.trigger, focus: window.App.popover?.phone?.() ? viewerTitle : viewerClose,
      });
      else viewerOverlay.setAttribute("open", "");
      // Now there is room to measure.
      slides.opened();
    }
    // Paging through a gallery is still the one view.
    if (!att.paged) trackAppEvent("app_attachment_viewed", { mime: att.mime, preview_only: !!att.previewOnly, stored: !!att.fileId });
  }

  // The models read PNG, JPEG and WebP. A drawing or a GIF goes as the still
  // picture it shows, on the ground it was drawn for.
  const TAKEN = /^image\/(png|jpeg|webp)$/;
  const STILL_EDGE = 1568;
  async function stillPicture(url, size, ground) {
    const img = new Image();
    img.src = url;
    await img.decode();
    const width = size?.width || img.naturalWidth, height = size?.height || img.naturalHeight;
    const scale = Math.min(3, STILL_EDGE / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = ground;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(img, 0, 0, canvas.width, canvas.height);
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) { if (blob) resolve(blob); else reject(new Error("The file could not be read.")); }, "image/png");
    });
  }

  function addToChat() {
    const att = viewerAtt, file = viewerFile;
    if (!att) return;
    const mime = String(file?.mime || att.mime);
    const taken = TAKEN.test(mime) && att.picture !== "svg";
    const name = taken ? att.name : String(att.name || "picture").replace(/\.[^.\/]+$/, "") + ".png";
    const item = { name: name, mime: taken ? mime : "image/png", size: att.size || 0,
      from: att.fileId || contentKey(att.data), origin: att.origin };
    const ground = getComputedStyle(viewerCard).backgroundColor;
    const bytes = att.data ? base64ToBlob(att.data, att.mime) : file?.blob;
    closeAttachmentViewer();
    window.App.attachments.addPicture(item, taken && bytes ? new Blob([bytes], { type: mime }) : async function () {
      const loaded = att.data ? null : file || await window.App.agentWorkspace.openFile(att.fileId);
      if (taken) return new File([loaded.blob], name, { type: mime });
      const url = att.data ? "data:" + att.mime + ";base64," + att.data : await storedPicture(att, loaded);
      return new File([await stillPicture(url, att, ground)], name, { type: "image/png" });
    });
    trackAppEvent("app_picture_to_chat", { mime: mime });
  }

  if (viewerClose) viewerClose.addEventListener("click", closeAttachmentViewer);
  if (viewerAdd) viewerAdd.addEventListener("click", addToChat);

  // The pictures of the chat one after the other (picture-slides.js): the
  // arrows, ← and →, a swipe or a small picture; "2 / 5" beside the title.
  function showGalleryPlace(att) {
    const items = Array.isArray(att.gallery) ? att.gallery : [];
    viewerGallery = items.length > 1 ? { items: items, index: Math.min(Math.max(0, att.index || 0), items.length - 1) } : null;
    viewerShown = att.fileId || "";
    // Another gallery (or none) keeps none of the last one's pictures.
    const ids = viewerGallery ? new Set(items.map(function (item) { return item.fileId; })) : new Set();
    for (const id of [...galleryFiles.keys()]) if (!ids.has(id)) galleryFiles.delete(id);
    if (viewerCount) {
      viewerCount.hidden = !viewerGallery;
      viewerCount.textContent = viewerGallery ? (viewerGallery.index + 1) + " / " + items.length : "";
    }
    viewerCard?.classList.toggle("has-slides", !!viewerGallery);
    if (viewerBody) viewerBody.classList.toggle("is-gallery", !!viewerGallery);
    slides?.show(viewerGallery ? items : null, viewerGallery ? viewerGallery.index : 0);
  }

  function pageGallery(index) {
    const items = viewerGallery?.items;
    if (!items?.[index] || index === viewerGallery.index || !viewerOverlay?.hasAttribute("open")) return;
    slides.page(index, function () {
      openAttachmentViewer(Object.assign({}, items[index], { gallery: items, index: index, paged: true }));
    });
  }

  // On the document: a page step empties the body, and what had the focus in
  // it leaves it on <body>. An enlarged picture moves with the arrows instead
  // (image-zoom.js listens after us).
  if (viewerOverlay) {
    document.addEventListener("keydown", function (event) {
      if (!viewerGallery || !viewerOverlay.hasAttribute("open")) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (viewerZoom?.zoomed()) return;
      event.preventDefault();
      slides.turnTo(event.key === "ArrowLeft" ? -1 : 1);
    });
  }

  window.App.attachmentViewer = { open: openAttachmentViewer, close: closeAttachmentViewer };
})();
