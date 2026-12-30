// The passages collected for one message, for a finger: in the iPhone app and
// in a browser. With a mouse passage-notes.js shows them.
// An iPhone keeps one compact card above the normal editor. Its numbered
// passages live only in this draft. No copy of the answer enters the DOM
// at its original location, so text selection and review marks still work.
(function () {
  "use strict";
  const App = window.App;
  if (App.native && !App.native.can("chat-controls")) return;
  const box = document.getElementById("composerQuote");
  const source = document.getElementById("composerQuoteText");
  const page = document.getElementById("appMain");
  if (!box || !source || !page) return;

  // An existing collection stays editable with the web field in landscape.
  const enabled = () => !App.native || document.documentElement.classList.contains("native-chat") || box.classList.contains("has-passages");
  const label = (key, n) => App.t(key, { number: n });
  const button = (name, action) => {
    const node = document.createElement("button");
    node.type = "button";
    node.className = name;
    node.addEventListener("click", action);
    return node;
  };
  let items = [];
  let owner;
  let sheet, photoEdit;
  let reading;
  let frame = 0;
  let pins = [];
  function tint(ranges) {
    if (!window.CSS?.highlights) return;
    document.documentElement.toggleAttribute("data-tint-draft-passages", ranges.length > 0);
    if (ranges.length) CSS.highlights.set("draft-passages", new Highlight(...ranges));
    else CSS.highlights.delete("draft-passages");
  }
  const layout = new ResizeObserver(schedule);
  const layer = document.createElement("div");
  layer.className = "passage-pins";
  const editCard = button("passage-edit", () => edit(items.at(-1)));
  const count = button("passage-count", () => edit());
  const title = document.createElement("span");
  title.className = "passage-note";
  title.id = "passageNote";
  title.setAttribute("data-i18n-skip", "");
  const number = document.createElement("span");
  number.className = "passage-number";
  number.setAttribute("aria-hidden", "true");
  box.append(number, title, editCard, count);

  function schedule() {
    if (items.length && !frame) frame = requestAnimationFrame(position);
  }

  function position() {
    frame = 0;
    if (!items.length || sheet?.open) return;
    if (!App.native && pins.length) App.passageNotes?.find(items);
    // The keyboard may pan WebKit's visual viewport independently of
    // scrollY. Use one coordinate space for the document and its pins.
    const origin = layer.getBoundingClientRect();
    const occupied = [];
    const width = document.body.clientWidth;
    const marks = [];
    const points = pins.map(({ item }) => {
      const range = item.range;
      if (!range?.startContainer.isConnected || range.collapsed) return null;
      const rect = Array.from(range.getClientRects()).findLast(r => r.height && r.width);
      if (!rect) return null;
      marks.push(range);
      const end = range.endContainer;
      const block = (end.nodeType === 1 ? end : end.parentElement)?.closest("p, li");
      let right = width;
      if (block) {
        const rest = document.createRange();
        rest.selectNodeContents(block);
        rest.setStart(end, range.endOffset);
        // A selected word can repeat later on the same line. Only use
        // the space after the last word when it really is empty. Measure
        // where the text lands, even part way through its return spring.
        if (!rest.toString().trim()) right = rect.right - (parseFloat(getComputedStyle(block).translate) || 0);
      }
      const margin = right + 21 > width - 12;
      const x = (margin ? width - 10 : right + 21) - origin.left;
      const y = rect.top + rect.height / 2 - origin.top;
      if (occupied.some(p => Math.abs(p.x - x) < 22 && Math.abs(p.y - y) < 22)) return null;
      const point = { x, y, margin };
      occupied.push(point);
      return point;
    });
    tint(marks);
    pins.forEach(({ pin }, i) => {
      const point = points[i];
      pin.hidden = !point;
      if (!point) return;
      pin.classList.toggle("at-edge", point.margin);
      pin.style.left = point.x + "px";
      pin.style.top = point.y + "px";
    });
  }

  function render(next) {
    if (sheet?.open) {
      reading = null;
      App.modalDialog.close(sheet);
    }
    const grew = next.length > pins.length;
    items = next;
    owner = App.authState?.snapshot();
    layer.replaceChildren();
    pins = [];
    layout.disconnect();
    tint([]);
    const noted = App.passageNotes?.render(next);
    const on = next.length > 0 && enabled() && !noted;
    box.classList.toggle("has-passages", on);
    if (!on) {
      title.textContent = "";
      sheet?.querySelector(".passage-list").replaceChildren();
      layer.remove();
      return;
    }
    if (!layer.isConnected) page.append(layer);
    const item = items.at(-1);
    const n = items.length;
    number.textContent = String(n);
    number.classList.toggle("has-comment", !!item.comment.trim());
    // The field below is where its comment is being written.
    box.classList.toggle("is-asked", !!item.asked && !item.comment.trim());
    title.textContent = box.classList.contains("is-asked") ? "" : item.comment.trim() || App.t("Add a comment");
    editCard.setAttribute("aria-label", label("Comment on passage {number}", n));
    editCard.setAttribute("aria-describedby", "composerQuoteText passageNote");
    count.textContent = "+" + (n - 1);
    count.hidden = n < 2;
    count.setAttribute("aria-label", App.t("Show all {count} passages", { count: n }));
    box.classList.toggle("has-stack", n > 1);
    // The first one comes in with the tray (composer-tray.js).
    if (grew && n > 1 && !App.motion?.reduced?.()) {
      box.animate([{ transform: "translateY(7px) scale(.97)", opacity: .5 },
        { transform: "translateY(-1px) scale(1.005)", opacity: 1, offset: .7 }, { transform: "none" }],
        { duration: App.motion.ms("state"), easing: App.motion.ease("standard") });
    }
    pins = items.map((item, index) => {
      const pin = button("passage-pin", () => edit(item));
      pin.textContent = String(index + 1);
      pin.classList.toggle("has-comment", !!item.comment.trim());
      pin.setAttribute("aria-label", label("Comment on passage {number}", index + 1));
      pin.setAttribute("aria-description", item.comment || item.text);
      pin.hidden = true;
      layer.append(pin);
      if (grew && index === n - 1) pin.classList.add("is-new");
      if (item.range?.startContainer.parentElement) layout.observe(item.range.startContainer.parentElement);
      return { item, pin };
    });
    layout.observe(page);
    schedule();
  }

  function passageButton(zone, item, number, edit) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "passage-attach";
    button.title = App.t("Add pictures to passage {number}", { number });
    button.setAttribute("aria-label", button.title);
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.5"/><path d="m4 18 5-4 3 2 4-5 5 5"/></svg>';
    App.attachments.bindPassage(button, zone, item, edit);
    return button;
  }

  function showProblem(message) {
    if (!sheet?.open) return false;
    sheet.querySelector(".passage-problem").textContent = message;
    return true;
  }

  function showPhotos() {
    if (!sheet?.open || !photoEdit) return;
    for (const row of sheet.querySelectorAll(".passage-row")) {
      const item = items[Number(row.dataset.index)];
      const files = item.link ? window.pendingAttachments.filter(file => file.passage === item.link && !photoEdit.removed.has(file)) : [];
      const strip = row.querySelector(".passage-images");
      const buttons = files.map(file => {
        const kept = photoEdit.buttons.get(file);
        if (kept) return kept;
        const remove = button("passage-image", () => {
          const next = remove.nextElementSibling || remove.previousElementSibling;
          photoEdit.removed.add(file);
          sheet.querySelector(".passage-problem").textContent = "";
          showPhotos();
          (next && !next.disabled ? next : row.querySelector(".passage-attach")).focus();
        });
        photoEdit.buttons.set(file, remove);
        if (file.data) {
          remove.setAttribute("aria-label", App.t("Remove {name}", { name: file.name }));
          const image = document.createElement("img");
          image.src = "data:" + file.mime + ";base64," + file.data;
          image.alt = "";
          remove.append(image);
          remove.insertAdjacentHTML("beforeend", App.closeIcon());
        } else {
          remove.disabled = true;
          remove.title = App.t("Loading {name}…", { name: file.name });
          remove.setAttribute("aria-label", remove.title);
          remove.textContent = "…";
        }
        return remove;
      });
      // Reparenting even the same button would drop keyboard focus.
      for (const old of [...strip.children]) if (!buttons.includes(old)) old.remove();
      let next = strip.firstElementChild;
      for (const button of buttons) {
        if (button === next) next = next.nextElementSibling;
        else strip.insertBefore(button, next);
      }
    }
  }
  window.addEventListener("consensio:attachments-change", showPhotos);

  function editor() {
    const dialog = document.createElement("dialog");
    dialog.className = "modal passage-sheet";
    dialog.setAttribute("aria-labelledby", "passageTitle");
    dialog.innerHTML = '<div class="modal-content"><header><button type="button" class="passage-cancel"></button>'
      + '<h2 id="passageTitle"></h2><button type="button" class="passage-done"></button></header>'
      + '<div class="passage-problem" role="status"></div><div class="passage-list"></div></div>';
    const cancel = dialog.querySelector(".passage-cancel");
    cancel.textContent = App.t("Cancel");
    cancel.addEventListener("click", () => App.modalDialog.close(dialog));
    dialog.querySelector("h2").textContent = App.t("Selected passages");
    const done = dialog.querySelector(".passage-done");
    done.textContent = App.t("Done");
    done.addEventListener("click", () => {
      const kept = Array.from(dialog.querySelectorAll(".passage-row"), row => {
        const item = items[Number(row.dataset.index)], comment = row.querySelector("textarea").value.trim();
        return { ...item, comment, ...(item.spoken ? { spoken: App.dictated.after(item.spoken, item.comment, comment) } : {}) };
      });
      const { removed } = photoEdit;
      photoEdit = null;
      App.modalDialog.close(dialog);
      if (removed.size) {
        window.pendingAttachments = window.pendingAttachments.filter(file => !removed.has(file));
        window.renderAttachmentChips();
      }
      App.quote.apply(kept);
      App.haptic?.("light");
    });
    // A longer comment grows even when the sheet has reached the
    // keyboard. Scroll only its own list, not the underlying page.
    const list = dialog.querySelector(".passage-list");
    const resizing = new ResizeObserver(() => {
      const field = document.activeElement;
      if (!dialog.open || !list.contains(field) || field.tagName !== "TEXTAREA") return;
      const box = field.getBoundingClientRect();
      const limit = list.getBoundingClientRect();
      const below = box.bottom + 10 - limit.bottom;
      if (below > 0) list.scrollTop += below;
    });
    list.addEventListener("focusin", ({ target }) => {
      if (target.tagName === "TEXTAREA") resizing.observe(target);
    });
    list.addEventListener("focusout", () => resizing.disconnect());
    document.body.append(dialog);
    App.modalDialog.bind(dialog, { onClose() {
      if (photoEdit) {
        photoEdit.cancelled = true;
        const { added } = photoEdit;
        photoEdit = null;
        const keep = window.pendingAttachments.filter(file => !added.has(file));
        if (keep.length !== window.pendingAttachments.length) {
          window.pendingAttachments = keep;
          window.renderAttachmentChips();
        }
      }
      // On short screens focusing a field near the keyboard can pan
      // WebKit's document underneath a fixed dialog. Keep the line the
      // reader left. An already raised keyboard has its own return trip.
      if (reading?.width === innerWidth && reading.top !== scrollY) {
        window.scrollTo({ top: reading.top, behavior: "instant" });
      }
      reading = null;
      schedule();
      // Keep the content for the dismissal animation only.
      setTimeout(() => {
        if (!dialog.open) dialog.querySelector(".passage-list").replaceChildren();
      }, App.motion.ms("sheet-out") + 100);
    } });
    return dialog;
  }

  function edit(chosen) {
    if (App.passageNotes?.edit(chosen)) return;
    if (!items.length || sheet?.open || (chosen && !items.includes(chosen))) return;
    App.quote.settle();
    sheet ??= editor();
    photoEdit = { added: new WeakSet(), removed: new Set(), buttons: new WeakMap() };
    sheet.querySelector(".passage-problem").textContent = "";
    reading = App.composerKeyboard?.room() ? null : { width: innerWidth, top: scrollY };
    tint([]);
    const list = sheet.querySelector(".passage-list");
    list.replaceChildren();
    let focus;
    items.forEach((item, index) => {
      const row = document.createElement("div");
      row.className = "passage-row";
      row.dataset.index = String(index);
      const tag = document.createElement("span");
      tag.className = "passage-number";
      tag.textContent = String(index + 1);
      const words = button("passage-words", () => {
        words.setAttribute("aria-expanded", String(words.getAttribute("aria-expanded") !== "true"));
      });
      const excerpt = document.createElement("span");
      excerpt.textContent = item.text;
      words.append(excerpt);
      words.setAttribute("data-i18n-skip", "");
      words.setAttribute("aria-expanded", "false");
      words.id = "passage-" + index;
      const remove = button("passage-remove", () => {
        if (item.link) for (const file of window.pendingAttachments) {
          if (file.passage === item.link) photoEdit.removed.add(file);
        }
        sheet.querySelector(".passage-problem").textContent = "";
        const next = row.nextElementSibling || row.previousElementSibling;
        row.remove();
        (next?.querySelector(".passage-remove") || sheet.querySelector(".passage-done")).focus();
        if (!list.childElementCount) list.textContent = App.t("No passages selected");
      });
      remove.setAttribute("aria-label", label("Remove passage {number}", index + 1));
      remove.innerHTML = App.closeIcon();
      const input = document.createElement("textarea");
      input.setAttribute("aria-label", label("Comment on passage {number}", index + 1));
      input.setAttribute("aria-describedby", words.id);
      input.placeholder = App.t("Optional comment");
      input.rows = 1;
      input.value = item.comment;
      if (item === chosen) focus = input;
      const pictures = document.createElement("div");
      pictures.className = "passage-images";
      row.append(tag, words, remove, input, passageButton(row, item, index + 1, photoEdit), pictures);
      list.append(row);
    });
    list.scrollTop = 0;
    const title = sheet.querySelector("h2");
    title.tabIndex = -1;
    App.modalDialog.open(sheet, { opener: editCard, focus: focus || title });
    showPhotos();
    if (focus) focus.setSelectionRange(focus.value.length, focus.value.length);
  }

  window.addEventListener("resize", schedule, { passive: true });
  window.visualViewport?.addEventListener("resize", schedule, { passive: true });
  window.addEventListener("consensio:run-registry-change", schedule);
  window.addEventListener("consensio:auth-state", ({ detail }) => {
    if (items.length && owner && (owner.uid !== detail?.uid || owner.generation !== detail?.generation)) App.quote.clear();
  });
  App.passages = { enabled, render, edit, schedule, passageButton, showProblem, removing: file => photoEdit?.removed.has(file) };
  // A draft can stand in the field before this is there (composer-quote.js).
  if (App.quote.has()) App.quote.set(App.quote.snapshot());
})();
