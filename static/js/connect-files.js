// App.connectFiles: files and folders of the folder a chat on the user's
// computer works in, for the "@" of connect-mention.js, and their paths in the
// message field: marked, and deleted as a whole (docs/connect.md).
//
//   find(words, changed)  -> {files: [{path, folder}], waiting, current}, or null where
//        there are none to offer; `changed()` once the computer has answered
//   finish(changed)       forget the results when that picker closes
//   token(file)           the path as it is written into the message
//   add(token)            it stands in the field now
//   known(words)          whether these words behind an "@" are such a path
//
// The field stays a plain text field. Names are asked for, shown and forgotten:
// nothing of them is stored here.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const FRESH_MS = 5000;
  const WAIT_MS = 70;
  const MOST_KEPT = 60;
  const MOST_WORDS = 120;
  // What of the field's own look decides where its words stand.
  const SAME = ["font-family", "font-size", "font-weight", "font-style", "font-stretch", "font-feature-settings", "font-kerning", "letter-spacing", "word-spacing",
    "line-height", "text-indent", "text-transform", "text-rendering", "text-align", "tab-size", "direction", "word-break", "overflow-wrap",
    "padding-top", "padding-right", "padding-bottom", "padding-left"];

  const field = () => document.getElementById("questionInput");
  const fold = text => text.normalize("NFC").toLowerCase();

  // --- Asking the computer ------------------------------------------------------------------
  // place and words -> {at, files}
  const answers = new Map();
  let last = { place: "", files: [] };
  let asking = null;
  let picker = null;
  let timer = 0;

  // Where the next message works: {key, ask(words)}, or null.
  function place() {
    const pick = App.agentChat?.pick?.();
    const device = pick?.device_id && App.connect?.entry?.(pick)?.device;
    if (!device?.files || !device.online || !App.agentChat.looksAgent?.()) return null;
    const own = App.connect.chat(App.agentChat.nextChat?.() || "");
    if (own && own.device !== device.id) return null;
    // Before the first message only the chosen folder has anything to find,
    // and the computer shows it to nobody but an approved browser.
    const folder = own ? "" : App.connectAccess?.folderAhead?.(device.id);
    if (!own && !folder) return null;
    const path = own ? `/agent/chats/${own.chat}/find` : `/access/folders/${folder}/find`;
    return { key: `${App.connect.user()}\n${device.id}\n${path}`, ask: words => App.connect.ask(device.id, "POST", path, { words }, { sign: !own }) };
  }

  function read(raw) {
    return (Array.isArray(raw?.files) ? raw.files : []).filter(file => typeof file?.path === "string" && file.path && !/[\p{Cc}"]/u.test(file.path))
      .slice(0, 50).map(file => ({ path: file.path, folder: file.folder === true }));
  }

  // Meanwhile what is known of the answer before, as far as it still fits.
  function fits(path, words) {
    let at = -1;
    for (const letter of words) if ((at = path.indexOf(letter, at + 1)) < 0) return false;
    return true;
  }

  function find(words, changed) {
    const here = words.length <= MOST_WORDS && !/\s/.test(words) ? place() : null;
    if (!here) { stop(); return null; }
    picker = changed;
    const current = () => place()?.key === here.key;
    const key = `${here.key}\n${words}`;
    const known = answers.get(key);
    if (known && Date.now() - known.at < FRESH_MS) {
      stop();
      last = { place: here.key, files: known.files };
      return { files: known.files, waiting: false, current };
    }
    if (asking?.key !== key) {
      stop();
      const mine = asking = { key };
      const send = async () => {
        // The folder may change while the keystrokes are being grouped.
        if (!current()) { if (asking === mine) asking = null; return; }
        const files = read(await here.ask(words).catch(() => null));
        if (asking !== mine) return;
        asking = null;
        // Another chat, computer or account meanwhile: not its files.
        if (!current()) return;
        answers.set(key, { at: Date.now(), files });
        while (answers.size > MOST_KEPT) answers.delete(answers.keys().next().value);
        changed();
      };
      if (words) timer = setTimeout(send, WAIT_MS);
      else send();
    }
    const wanted = fold(words);
    return { files: last.place === here.key ? last.files.filter(file => fits(fold(file.path), wanted)) : [], waiting: true, current };
  }
  // Keep the cache while typing. The next @ may be for a file just created.
  function finish(changed) {
    if (picker !== changed) return;
    picker = null;
    stop();
    answers.clear();
    last = { place: "", files: [] };
  }
  function stop() {
    clearTimeout(timer);
    asking = null;
  }

  // --- The paths in the field -------------------------------------------------------------------
  let tokens = new Set();
  let layer = null;

  function token({ path, folder }) {
    const whole = folder ? `${path}/` : path;
    return /\s/.test(whole) ? `@"${whole}"` : `@${whole}`;
  }

  // Where they stand in these words: [{start, end}].
  function places(text) {
    const found = [];
    for (const word of tokens) {
      for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) {
        const end = at + word.length;
        if ((!at || /[\s(„“"]/u.test(text[at - 1])) && (end === text.length || /[\s),.;:!?“”"]/u.test(text[end]))) found.push({ start: at, end });
      }
    }
    return found.sort((a, b) => a.start - b.start || b.end - a.end).filter((one, index, all) => !index || one.start >= Math.max(...all.slice(0, index).map(({ end }) => end)));
  }

  // A sheet behind the field with the same words in the same places: it shows
  // only the ground under a path. There only while the field has one.
  function draw() {
    const input = field();
    const found = input && tokens.size && input.value.includes("@") ? places(input.value) : [];
    if (!found.length) { layer?.remove(); layer = null; return; }
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "composer-paths";
      layer.setAttribute("aria-hidden", "true");
      layer.dataset.i18nSkip = "";
      layer.append(document.createElement("div"));
    }
    if (layer.nextElementSibling !== input) input.before(layer);
    const words = layer.firstChild, parts = [];
    let at = 0;
    for (const { start, end } of found) {
      const mark = document.createElement("span");
      mark.textContent = input.value.slice(start, end);
      parts.push(input.value.slice(at, start), mark);
      at = end;
    }
    words.replaceChildren(...parts, `${input.value.slice(at)}\n`);
    fit();
  }
  function fit() {
    const input = field();
    if (!layer || !input) return;
    const style = getComputedStyle(input), words = layer.firstChild;
    for (const name of SAME) words.style.setProperty(name, style.getPropertyValue(name));
    // The part its words scroll in: without its border and its scrollbar.
    Object.assign(layer.style, { left: `${input.offsetLeft + input.clientLeft}px`, top: `${input.offsetTop + input.clientTop}px`, width: `${input.clientWidth}px`, height: `${input.clientHeight}px` });
    words.style.transform = `translateY(${-input.scrollTop}px)`;
  }

  let deleting = false;
  document.addEventListener("beforeinput", event => {
    const input = field();
    if (deleting || event.target !== input || !tokens.size || !/^delete(Content|Word)(Backward|Forward)$/.test(event.inputType) || input.selectionStart !== input.selectionEnd) return;
    const at = input.selectionStart, back = event.inputType.endsWith("Backward");
    const one = places(input.value).find(({ start, end }) => back ? at > start && at <= end : at >= start && at < end);
    if (!one || !event.cancelable) return;
    event.preventDefault();
    deleting = true;
    input.setSelectionRange(one.start, one.end);
    // Through the browser's own editing, so that undo brings it back.
    if (!document.execCommand?.("delete")) {
      input.setRangeText("", one.start, one.end, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    deleting = false;
  });
  document.addEventListener("input", event => { if (event.target === field() && (tokens.size || layer)) draw(); });
  document.addEventListener("scroll", event => { if (layer && event.target === field()) fit(); }, true);
  if (typeof ResizeObserver === "function") {
    const watch = new ResizeObserver(() => { if (layer) fit(); });
    // The box, too: what comes over the field, and its own glide, move the field without a new size.
    const begin = () => { for (const node of [field(), field()?.parentElement]) if (node) watch.observe(node); };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", begin); else begin();
  }

  // Of the account that was here.
  let account;
  window.addEventListener("consensio:auth-state", event => {
    const uid = event.detail?.uid || "";
    if (account !== undefined && account !== uid) {
      finish(picker);
      tokens = new Set();
      draw();
    }
    account = uid;
  });

  App.connectFiles = Object.freeze({ find, token, stop, finish, known: words => tokens.has(`@${words}`),
    add(word) { tokens.add(word); if (tokens.size > MOST_KEPT) tokens.delete(tokens.values().next().value); } });
})();
