// Quoted passages with a mouse. The comment is written at the passage, in a
// small field; its number stands beside the text and opens it again; a quiet
// list over the message field shows them all, each to change or to take out.
// A finger has native-passages.js, which asks this file first.
//
// The passages belong to the draft (composer-quote.js: text, comment, range).
// Numbers and field lie in a layer over the answer and the tone is a highlight
// of the browser's: nothing enters the answer itself.
//
// App.passageNotes:
//   render(items)  draws them; false: a finger's page, nothing is drawn here
//   edit(item)     opens the comment; false as above
//   write()        the same for the passage just asked about
//   find(items)    gives passages back their place in the answers
(function () {
  "use strict";
  const App = window.App;
  if (App.native) return;
  const box = document.getElementById("composerQuote");
  const page = document.getElementById("appMain");
  if (!box || !page) return;

  const hand = window.matchMedia?.("(hover: hover) and (pointer: fine)");
  const mouse = () => Boolean(hand?.matches);
  const label = (key, number) => App.t(key, { number });
  const button = (name, action) => {
    const node = document.createElement("button");
    node.type = "button";
    node.className = name;
    node.addEventListener("click", action);
    return node;
  };
  const field = () => document.getElementById("questionInput");
  let items = [];
  // One number for each: [button, …]
  let pins = [];
  let frame = 0;
  const layer = document.createElement("div");
  layer.className = "passage-pins";
  const rows = document.createElement("div");
  rows.className = "passage-rows";
  rows.setAttribute("role", "group");
  box.append(rows);

  function render(next) {
    // A new draft or a passage taken out: what was being written is in it.
    writing?.node.remove();
    writing = meant = null;
    const listed = next.length > 0 && mouse();
    const latest = next.length > pins.length && !items.includes(next.at(-1)) ? next.at(-1) : null;
    items = listed ? next : [];
    box.classList.toggle("has-rows", listed);
    layout.disconnect();
    pins = items.map((item, index) => {
      const pin = stressing(button("passage-pin", () => edit(item, "pin")), item);
      pin.textContent = String(index + 1);
      pin.setAttribute("aria-label", label("Comment on passage {number}", index + 1));
      pin.classList.toggle("is-new", item === latest);
      pin.hidden = true;
      return pin;
    });
    layer.replaceChildren(...pins);
    list();
    if (!listed) {
      layer.remove();
      mark("draft-notes", []);
      stress();
      return false;
    }
    if (!layer.isConnected) page.append(layer);
    layout.observe(page);
    const composer = document.querySelector(".input-section");
    if (composer) layout.observe(composer);
    position();
    return true;
  }

  // --- Beside the text ------------------------------------------------------------
  const layout = new ResizeObserver(schedule);
  function schedule() {
    if (items.length && !frame) frame = requestAnimationFrame(position);
  }
  function mark(name, ranges, priority = 0) {
    if (!window.CSS?.highlights) return;
    document.documentElement.toggleAttribute(`data-tint-${name}`, ranges.length > 0);
    if (!ranges.length) { CSS.highlights.delete(name); return; }
    CSS.highlights.set(name, Object.assign(new Highlight(...ranges), { priority }));
  }
  const rectsOf = item => alive(item.range) ? [...item.range.getClientRects()].filter(rect => rect.width && rect.height) : [];
  const columnOf = item => {
    const { startContainer: node } = item.range;
    return ((node.nodeType === 1 ? node : node.parentElement).closest(ANSWERS) || page).getBoundingClientRect();
  };

  function position() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!items.length) return;
    find(items);
    const origin = layer.getBoundingClientRect();
    // A docked panel is the page's padding.
    const edge = document.body.getBoundingClientRect().right - parseFloat(getComputedStyle(document.body).paddingRight || 0) - 10;
    const taken = [];
    items.forEach((item, index) => {
      const pin = pins[index], rect = rectsOf(item).at(-1);
      pin.hidden = !rect;
      if (!rect) return;
      let x = Math.min(columnOf(item).right + 21, edge), y = rect.top + rect.height / 2;
      // Passages that end on one line stand side by side, else one under the other.
      while (taken.some(other => Math.abs(other.x - x) < 22 && Math.abs(other.y - y) < 22)) {
        if (x + 24 <= edge) x += 24;
        else y += 22;
      }
      taken.push({ x, y });
      pin.style.left = x - origin.left + "px";
      pin.style.top = y - origin.top + "px";
    });
    mark("draft-notes", items.filter(item => rectsOf(item).length).map(item => item.range));
    stress();
    if (writing?.bubble) place();
  }

  // --- Where a passage stands ---------------------------------------------------
  // After a reload or once the answer was drawn anew a passage has only its
  // words. They are looked for in the answers, the newest first.
  const ANSWERS = "#agentAnswerBody, #consensusAnswerBody, .agent-progress-update, .thread-history-answer-body, .thread-history-answer";
  const SEEK_MS = 800;
  let sought = 0, again = 0;
  const alive = range => Boolean(range?.startContainer.isConnected && !range.collapsed);
  const bare = text => text.replace(/\s+/g, "");

  function find(wanted) {
    const lost = wanted.filter(item => !alive(item.range));
    if (!lost.length || again) return;
    const wait = sought + SEEK_MS - Date.now();
    if (wait > 0) {
      again = setTimeout(() => { again = 0; schedule(); App.passages.schedule(); }, wait);
      return;
    }
    sought = Date.now();
    const answers = [...page.querySelectorAll(ANSWERS)].reverse();
    for (const item of lost) {
      // A passage cut at its longest ends in a sign the answer does not have.
      const words = bare(item.text.replace(/…$/, ""));
      const found = words && answers.reduce((range, answer) => range || search(answer, words), null);
      if (!found) continue;
      item.range = found;
    }
  }

  function search(answer, words) {
    const walker = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT, node =>
      node.parentElement.closest("button, script, style, [aria-hidden='true']") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
    const parts = [];
    let text = "";
    for (let node; (node = walker.nextNode());) {
      parts.push({ node, from: text.length });
      text += bare(node.data);
    }
    const start = text.indexOf(words);
    if (start < 0) return null;
    // The place of a letter, counted without the spaces.
    const at = letter => {
      const { node, from } = parts.findLast(part => part.from <= letter && bare(part.node.data));
      let left = letter - from, offset = 0;
      while (/\s/.test(node.data[offset]) || left-- > 0) offset += 1;
      return [node, offset];
    };
    const range = document.createRange();
    range.setStart(...at(start));
    const [node, offset] = at(start + words.length - 1);
    range.setEnd(node, offset + 1);
    return range;
  }

  // The one meant now, by its number, its line in the list or its open
  // comment, stands out from the others.
  let meant = null;
  function stress(item = meant) {
    meant = item;
    const one = writing?.item || meant;
    pins.forEach((pin, index) => pin.classList.toggle("is-meant", items[index] === one));
    mark("draft-note", one && items.includes(one) && alive(one.range) ? [one.range] : [], 1);
  }
  const stressing = (node, item) => {
    for (const type of ["pointerenter", "focus"]) node.addEventListener(type, () => stress(item));
    for (const type of ["pointerleave", "blur"]) node.addEventListener(type, () => stress(null));
    return node;
  };

  // --- A comment being written, with a mouse -------------------------------------
  // {item, before, field, node, bubble, back}: at the passage (`bubble`) or in
  // the passage's line of the list. The words are the draft's from the first
  // letter on, so a reload or a click elsewhere never loses them.
  let writing = null;

  function input(item) {
    const { spoken } = item, field = document.createElement("textarea");
    field.className = "passage-field";
    field.rows = 1;
    field.value = item.comment;
    field.placeholder = App.t("Add a comment");
    field.setAttribute("aria-label", label("Comment on passage {number}", items.indexOf(item) + 1));
    field.setAttribute("data-i18n-skip", "");
    const grow = () => { field.style.height = "auto"; if (field.scrollHeight) field.style.height = field.scrollHeight + "px"; };
    field.addEventListener("focus", grow);
    field.addEventListener("input", () => {
      if (item.spoken) item.spoken = App.dictated.after(item.spoken, item.comment, field.value);
      item.comment = field.value;
      grow();
      said(item);
      if (writing?.bubble) place();
    });
    field.addEventListener("keydown", event => {
      // Nothing of the page's own keys: Escape there would stop the answer.
      event.stopPropagation();
      if (App.isComposingKey?.(event) || event.isComposing) return;
      if (event.key === "Escape") Object.assign(item, { comment: writing.before }, spoken && { spoken });
      else if (event.key !== "Enter" || event.shiftKey) return;
      event.preventDefault();
      finish({ focus: true });
    });
    return field;
  }

  // What shows a comment, after it changed.
  function said(item) {
    const at = items.indexOf(item), comment = item.comment.trim();
    const line = rows.children[at], words = line?.querySelector(".passage-line-words");
    for (const tag of [pins[at], line?.querySelector(".passage-number")]) tag?.classList.toggle("has-comment", !!comment);
    pins[at]?.setAttribute("aria-description", comment || item.text);
    if (!words) return;
    words.querySelector(".passage-line-note").textContent = comment;
    words.classList.toggle("has-note", !!comment);
    words.setAttribute("aria-label", [label("Comment on passage {number}", at + 1), item.text, comment].filter(Boolean).join(". "));
  }

  function finish({ focus = false } = {}) {
    if (!writing) return;
    const { item, node, words, back } = writing;
    writing = null;
    const at = items.indexOf(item);
    if (at < 0) { node.remove(); return; }
    item.comment = item.comment.trim();
    // Nothing is drawn anew: this may be the first half of a click on it.
    if (words) node.replaceWith(words);
    else node.remove();
    said(item);
    stress();
    if (App.agentChat?.isSelected?.()) window.updateQuestionInputAccess?.();
    if (!focus) return;
    const next = back === "pin" ? pins[at] : null;
    (next && !next.hidden ? next : field())?.focus({ preventScroll: true });
  }

  const inSight = item => {
    const [top, bottom] = room();
    return !document.querySelector("dialog[open]") && rectsOf(item).some(rect => rect.bottom > top && rect.top < bottom);
  };
  // What the page shows of the answer: under its head, over the message field.
  const room = () => {
    const composer = document.querySelector(".input-section")?.getBoundingClientRect();
    return [Math.max(0, page.getBoundingClientRect().top), composer?.height ? Math.min(innerHeight, composer.top) : innerHeight];
  };

  function edit(item, back) {
    if (!mouse() || !items.includes(item)) return false;
    if (writing?.item === item) { writing.field.focus({ preventScroll: true }); return true; }
    finish();
    if (!inSight(item)) { inLine(item); return true; }
    const field = input(item);
    const node = document.createElement("div");
    node.className = "passage-bubble";
    const done = button("passage-bubble-done", () => finish({ focus: true }));
    done.setAttribute("aria-label", App.t("Done"));
    done.title = App.t("Done");
    done.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m5.5 12.5 4 4 9-9"/></svg>';
    node.append(field, App.passages.passageButton(node, item, items.indexOf(item) + 1), done);
    layer.append(node);
    writing = { item, before: item.comment, field, node, bubble: true, back };
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
    place();
    stress();
    return true;
  }
  function write() {
    if (!mouse() || !items.length) return false;
    App.composer?.expand?.();
    // Asked about a passage that lies in the draft already, that one is open.
    return Boolean(writing) || edit(items.at(-1));
  }

  // Under the passage, over it where the message field begins, and at the
  // edge of what is seen where the passage fills it all.
  const GAP = 8;
  function place() {
    const { item, node } = writing;
    const rects = rectsOf(item);
    if (!rects.length) return;
    const last = rects.at(-1), first = rects[0];
    const origin = layer.getBoundingClientRect();
    const column = columnOf(item);
    const { offsetWidth: width, offsetHeight: height } = node;
    // The first photo raises the composer. Keep the editor above it even
    // when the passage itself has disappeared beneath the thumbnails.
    const [top, bottom] = room();
    const floor = bottom - GAP - height;
    if (!writing.side || (writing.side === "under" && last.bottom + GAP > floor)) {
      writing.side = last.bottom + GAP <= floor ? "under" : first.top - GAP - height >= top + GAP ? "over" : "edge";
    }
    const y = Math.min(floor, writing.side === "under" ? last.bottom + GAP
      : writing.side === "over" ? first.top - GAP - height : floor) - origin.top;
    const x = Math.max(column.left - 10, Math.min(last.left - 10, column.right - width));
    node.style.left = x - origin.left + "px";
    node.style.top = y + "px";
  }

  // A click elsewhere takes the words as they stand.
  document.addEventListener("pointerdown", event => {
    if (writing && !writing.node.contains(event.target)) finish();
  }, true);
  document.addEventListener("focusin", event => {
    if (writing && !writing.node.contains(event.target)) finish();
  });

  // --- The list over the message field, with a mouse -------------------------------
  function list() {
    rows.setAttribute("aria-label", App.t("Selected passages"));
    const at = rows.scrollTop, more = items.length > rows.childElementCount;
    rows.replaceChildren(...items.map((item, index) => {
      const line = document.createElement("div");
      line.className = "passage-line";
      const tag = document.createElement("span");
      tag.className = "passage-number";
      tag.textContent = String(index + 1);
      tag.setAttribute("aria-hidden", "true");
      const words = button("passage-line-words", () => inLine(item));
      words.setAttribute("data-i18n-skip", "");
      for (const [name, text] of [["passage-line-source", item.text], ["passage-line-note", item.comment]]) {
        const part = document.createElement("span");
        part.className = name;
        part.textContent = text;
        words.append(part);
      }
      const remove = button("passage-line-remove", () => {
        App.quote.apply(items.filter(one => one !== item));
        (rows.querySelectorAll(".passage-line-remove")[Math.min(index, items.length - 1)]
          || field())?.focus({ preventScroll: true });
      });
      remove.setAttribute("aria-label", label("Remove passage {number}", index + 1));
      remove.innerHTML = App.closeIcon();
      line.append(tag, words, App.passages.passageButton(line, item, index + 1), remove);
      return stressing(line, item);
    }));
    items.forEach(said);
    rows.scrollTop = more ? rows.scrollHeight : at;
  }

  function inLine(item) {
    finish();
    const line = rows.children[items.indexOf(item)];
    if (!line) return;
    const field = input(item);
    const node = document.createElement("div");
    node.className = "passage-line-writing";
    node.append(line.querySelector(".passage-line-source").cloneNode(true), field);
    const words = line.querySelector(".passage-line-words");
    words.replaceWith(node);
    writing = { item, before: item.comment, field, node, words };
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
    stress();
  }

  window.addEventListener("resize", schedule, { passive: true });
  window.addEventListener("consensio:run-registry-change", schedule);
  // A mouse was plugged in or taken away.
  hand?.addEventListener?.("change", () => App.quote.set(App.quote.snapshot()));
  App.passageNotes = Object.freeze({ render, edit, write, find });
})();
