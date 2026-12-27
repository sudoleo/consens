// App.connectMention: "@" in the field of a chat on the user's computer names
// a file of the folder it works in (connect-files.js), a model of their plans
// or, in a group of its own, one of consens (docs/connect.md, "Helpers"). It
// writes the path or the model's name into the message and nothing else. A
// plan's model the agent knows from its tool `delegate`; a model of consens may
// help only because the message names it, so `named` reads them out of the words
// that are sent, typed by hand or not. "@Image" stands beside those models and
// allows, for the answer to one message, pictures made at consens (docs/connect.md
// "Bilder"), "@Cloud" the user's cloud computer ("Der Cloud-Rechner als Helfer").
// The focus stays in the field; the
// arrows, Enter, Tab and Escape work the menu from there.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // Behind a space or at the start: the "@" of an address opens nothing.
  const TYPED = /(?:^|[\s(„“"])@([^\s@][^@\n]{0,30})?$/u;
  // A path has no blank in it, and may be longer than any model's name.
  const PATH = /(?:^|[\s(„“"])@([^\s@]{0,120})$/u;
  const NAMED = /(?:^|[\s(„“"])@/gu;
  // "@Gemini 3" is not named by "@Gemini 3.5" or "@Gemini 30", nor by a file "gemini 3.md".
  const GOES_ON = /^(?:[\p{L}\p{N}/]|[.-]\d|\.\p{Ll})/u;
  // As many as the server allows for one message (connect_helpers.py).
  const MOST_NAMED = 4;
  const EDGE = 12;
  // Files beside the models, and once letters narrow them down.
  const FILES_FIRST = 5;
  const FILES_FOUND = 8;
  // So long the first opening waits for the files: put in later, they would move the rows.
  const HOLD_MS = 400;

  let menu = null;
  let list = null;
  let options = [];
  // What stands behind the "@" at `at`: {at, end, found, index, late}
  let open = null;
  // The "@" whose files are still awaited: {at, until, timer}
  let held = null;
  // The "@" the person closed the menu at.
  let left = -1;

  const field = () => document.getElementById("questionInput");
  const plain = value => value.toLowerCase().replace(/[\s._-]+/g, "");

  // Every model that can take a part right now, of the chat's own computer,
  // but the one that answers.
  function models() {
    const pick = App.agentChat?.pick?.();
    if (!pick?.device_id || !App.connect?.owns?.(pick.model_id) || !App.agentChat.looksAgent()) return [];
    return App.connect.groups().filter(group => !group.kind).flatMap(group => group.models)
      .filter(model => model.device_id === pick.device_id && model.available && model.model_id !== pick.model_id)
      .sort((a, b) => Number(a.plan === App.connect.planOf(pick.model_id)) - Number(b.plan === App.connect.planOf(pick.model_id)));
  }

  // The models of consens that can help on this computer. One that a plan has
  // under the same name says in the message whose it is.
  function atConsens(device) {
    const parts = App.connect.groups().filter(group => group.models[0].device_id === device);
    if (!parts[0]?.models[0].device?.consensHelpers) return { plans: [], models: [] };
    const plans = parts.flatMap(group => group.models.map(model => model.label));
    const same = new Set(plans.map(plain));
    return { plans, models: (App.agentChat.consensModels?.() || []).map(model => ({ id: `consens:${model.id}`, label: model.label,
      word: same.has(plain(model.label)) ? `${model.label} (consens)` : model.label, family: model.provider, consens: true })) };
  }

  // One word for it, in the language of the page; read back in both, for a
  // message can be sent again after the language changed.
  const t = words => App.t?.(words) ?? words;
  const able = (device, what) => App.connect.groups().some(group => group.models[0].device_id === device && group.models[0].device?.[what]);
  const paints = device => able(device, "consensImages");
  const SERVICES = [
    { what: "consensImages", id: "consens:image", label: "Image", words: ["Image", "Bild"], note: "goes to an image provider", image: true,
      sign: "M5.5 4.5h13a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2zM4 17l5-5 4 4 2.5-2.5L20 18M15.5 9h.01" },
    { what: "consensCloud", id: "consens:cloud", label: "Cloud", words: ["Cloud"], note: "your computer at consens",
      sign: "M7 18.5a4.3 4.3 0 0 1-.5-8.6 5.8 5.8 0 0 1 11.2 1.3 3.7 3.7 0 0 1-.4 7.3z" },
  ];
  const says = ({ label, words }, text) => [...String(text || "").matchAll(NAMED)].some(match => {
    const rest = text.slice(match.index + match[0].length).toLowerCase();
    return [t(label), ...words].some(word => rest.startsWith(word.toLowerCase()) && !GOES_ON.test(rest.slice(word.length)));
  });
  const asks = what => (words, device) => able(device, what) && says(SERVICES.find(service => service.what === what), words);
  const images = asks("consensImages"), cloud = asks("consensCloud");

  // The models of consens these words name, as the message to `device` carries them.
  function named(words, device) {
    const { plans, models: offered } = atConsens(device);
    const known = [...plans.map(word => ({ word })), ...offered].sort((a, b) => b.word.length - a.word.length);
    const found = new Map();
    for (const match of String(words || "").matchAll(NAMED)) {
      const rest = words.slice(match.index + match[0].length);
      const model = known.find(({ word }) => rest.toLowerCase().startsWith(word.toLowerCase()) && !GOES_ON.test(rest.slice(word.length)));
      if (model?.consens && found.size < MOST_NAMED) found.set(model.id, { model_id: model.id, label: model.label, family: model.family });
    }
    return [...found.values()];
  }

  // Only what the next message can bring along: words into a running answer
  // and a question to several models at once name nobody at consens.
  function offered(input) {
    const pick = App.agentChat?.pick?.();
    if (!pick?.device_id || !App.connect?.owns?.(pick.model_id) || !App.agentChat.looksAgent()) return [];
    if (App.agentChat.steering?.() || App.connectSeveral?.chosen?.().length) return [];
    const taken = named(input.value, pick.device_id);
    return [...SERVICES.filter(service => able(pick.device_id, service.what) && !says(service, input.value)).map(service => ({ ...service, label: t(service.label), consens: true, service: true })),
      ...(taken.length < MOST_NAMED ? atConsens(pick.device_id).models.filter(model => !taken.some(one => one.model_id === model.id)) : [])];
  }

  const wordOf = model => model.word || model.label;

  function typed() {
    const input = field();
    if (!input || input.selectionStart !== input.selectionEnd) return null;
    const end = input.selectionStart;
    const before = input.value.slice(Math.max(0, end - 130), end);
    const match = PATH.exec(before) || TYPED.exec(before);
    return match ? { at: end - (match[1] || "").length - 1, end, words: match[1] || "" } : null;
  }

  function build() {
    if (menu) return;
    menu = document.createElement("div");
    menu.className = "mention-menu";
    menu.id = "mentionMenu";
    menu.hidden = true;
    const heading = Object.assign(document.createElement("p"), { className: "mention-heading", id: "mentionHeading", textContent: "Give a part to another model" });
    list = Object.assign(document.createElement("ul"), { className: "mention-list", id: "mentionList" });
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-labelledby", heading.id);
    menu.append(heading, list);
    document.body.append(menu);
    App.popover.register(menu, { close: () => close(), sheet: false });
    // The press must not take the focus, and with it the keyboard of a phone.
    menu.addEventListener("pointerdown", event => event.preventDefault());
    menu.addEventListener("mousedown", event => event.preventDefault());
    list.addEventListener("click", event => {
      const row = event.target.closest("[role=option]");
      if (row) choose(Number(row.dataset.index));
    });
    list.addEventListener("pointermove", event => {
      const row = event.target.closest("[role=option]");
      if (row && event.pointerType === "mouse") mark(Number(row.dataset.index));
    });
  }

  function mark(index) {
    if (!open || open.index === index && list.querySelector("[aria-selected=true]")) return;
    open.index = index;
    for (const row of options) row.setAttribute("aria-selected", String(Number(row.dataset.index) === index));
    const row = options[index];
    row?.scrollIntoView({ block: "nearest" });
    if (row) field().setAttribute("aria-activedescendant", row.id);
  }

  // Where the "@" stands in the field: the same words in a box as wide.
  function placeOf(input, at) {
    const style = getComputedStyle(input);
    const copy = document.createElement("div");
    for (const name of ["font", "letterSpacing", "lineHeight", "padding", "border", "textIndent", "wordSpacing"]) copy.style[name] = style[name];
    Object.assign(copy.style, { position: "absolute", visibility: "hidden", whiteSpace: "pre-wrap", overflowWrap: "break-word", boxSizing: "border-box", width: `${input.clientWidth}px`, left: "0", top: "0" });
    const sign = document.createElement("span");
    sign.textContent = "@";
    copy.append(input.value.slice(0, at), sign);
    document.body.append(copy);
    const x = sign.offsetLeft;
    copy.remove();
    return x;
  }

  // Under the field where there is room, else over it, and never outside the window.
  function place() {
    const box = field().closest(".chat-input-container")?.getBoundingClientRect() || field().getBoundingClientRect();
    const view = window.visualViewport;
    const top = view?.offsetTop || 0, height = view?.height || window.innerHeight, width = window.innerWidth;
    const { offsetHeight: tall, offsetWidth: wide } = menu;
    const below = top + height - box.bottom - EDGE - 8, above = box.top - top - EDGE - 8;
    const over = tall > below && above > below;
    const x = width <= 640 ? box.left : field().getBoundingClientRect().left + placeOf(field(), open.at) - 20;
    menu.style.maxHeight = `${Math.max(120, Math.min(340, over ? above : below))}px`;
    menu.style.left = `${Math.max(EDGE, Math.min(x, width - wide - EDGE))}px`;
    menu.style.top = over ? "auto" : `${box.bottom + 8}px`;
    menu.style.bottom = over ? `${document.documentElement.clientHeight - box.top + 8}px` : "auto";
  }

  function row(model, index) {
    const item = document.createElement("li");
    item.id = `mention-${index}`;
    item.className = "mention-option";
    item.dataset.index = index;
    item.setAttribute("role", "option");
    if (model.path) return fileRow(item, model);
    if (model.service) return serviceRow(item, model);
    const provider = model.consens ? { family: model.family, short: "" } : App.connect.PROVIDERS[model.plan];
    const name = Object.assign(document.createElement("span"), { className: "mention-name", textContent: model.label });
    name.setAttribute("data-i18n-skip", "");
    item.append(App.createModelMark(provider.family), name);
    if (provider.short) item.append(Object.assign(document.createElement("span"), { className: "mention-plan", textContent: provider.short }));
    return item;
  }

  function iconOf(path) {
    const NS = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(NS, "svg"), line = document.createElementNS(NS, "path");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("class", "mention-file");
    icon.setAttribute("aria-hidden", "true");
    line.setAttribute("d", path);
    icon.append(line);
    return icon;
  }

  function serviceRow(item, { label, note, sign, image = false }) {
    item.classList.toggle("is-image", image);
    const name = Object.assign(document.createElement("span"), { className: "mention-name", textContent: label });
    name.setAttribute("data-i18n-skip", "");
    item.append(iconOf(sign), name, Object.assign(document.createElement("span"), { className: "mention-plan", textContent: note }));
    return item;
  }

  // Its name first, then the folder it lies in.
  function fileRow(item, { path, folder }) {
    const cut = path.lastIndexOf("/") + 1;
    const icon = iconOf(folder ? "M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" : "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5");
    item.title = path;
    item.setAttribute("data-i18n-skip", "");
    item.append(icon, Object.assign(document.createElement("span"), { className: "mention-name", textContent: path.slice(cut) }));
    item.classList.toggle("is-in-folder", cut > 0);
    if (cut) item.append(Object.assign(document.createElement("span"), { className: "mention-plan mention-folder", textContent: path.slice(0, cut - 1) }));
    return item;
  }

  const HEADINGS = { files: "Files and folders", models: "Give a part to another model", consens: "Models from consens" };
  function groupOf(kind, rows) {
    const group = document.createElement("li");
    const id = `mention${kind[0].toUpperCase()}${kind.slice(1)}`;
    group.className = "mention-consens";
    group.setAttribute("role", "group");
    group.setAttribute("aria-labelledby", id);
    group.append(Object.assign(document.createElement("p"), { className: "mention-heading", id, textContent: HEADINGS[kind] }));
    if (kind === "consens") {
      group.setAttribute("aria-describedby", "mentionConsensCost");
      group.append(Object.assign(document.createElement("p"), { className: "mention-cost", id: "mentionConsensCost",
        textContent: rows.every(row => row.classList.contains("is-image")) ? "Description and photo go to consens and use your daily allowance."
          : "What you give them goes to consens and uses your daily allowance." }));
    }
    const inner = Object.assign(document.createElement("ul"), { className: "mention-list" });
    inner.setAttribute("role", "presentation");
    inner.append(...rows);
    group.append(inner);
    return group;
  }
  const kindOf = item => item.path ? "files" : item.consens ? "consens" : "models";

  // The first group has the menu's own heading. The models of consens always
  // stand under one of their own, for what they cost.
  function fillList(found) {
    const kinds = [...new Set(found.map(kindOf))];
    const first = kinds[0] === "consens" ? "models" : kinds[0];
    document.getElementById("mentionHeading").textContent = HEADINGS[first];
    const of = kind => options.filter((_, index) => kindOf(found[index]) === kind);
    list.replaceChildren(...of(first), ...kinds.filter(kind => kind !== first).map(kind => groupOf(kind, of(kind))));
  }

  // Which files fit, and whether the computer is still looking for better ones.
  function files(now) {
    const words = now && PATH.exec(`@${now.words}`) ? now.words : null;
    if (words === null || App.connectFiles?.known(words)) {
      App.connectFiles?.finish?.(look);
      return { found: [], waiting: false };
    }
    const found = App.connectFiles?.find(words.replace(/^"/, ""), look);
    if (!found) return { found: [], waiting: false };
    return { waiting: found.waiting, found: found.files.slice(0, words ? FILES_FOUND : FILES_FIRST).map(file => ({ ...file, current: found.current, id: `file:${file.path}` })) };
  }
  // The models lead where the letters begin a word of one of their names, and
  // where the files came after the menu had opened without them.
  const leads = (found, words) => Boolean(words) && found.some(model => new RegExp(`(?:^|[\\s(-])${words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(wordOf(model)));

  function look() {
    const input = field();
    const now = document.activeElement === input ? typed() : null;
    if (!now) left = -1;
    const wanted = now && now.at !== left ? plain(now.words) : null;
    const named = wanted === null ? [] : [...models(), ...offered(input)].filter(model => plain(wordOf(model)).includes(wanted));
    // Written out in full: the name stands, the menu has nothing to add.
    const written = named.some(model => plain(wordOf(model)) === wanted && /\s$/.test(now.words));
    const { found: paths, waiting } = files(wanted === null || written ? null : now);
    const there = open?.at === now?.at ? open : null;
    if (waiting && !there && hold(now.at)) return;
    const late = there ? there.late : waiting;
    const found = written ? [] : late || leads(named, now?.words) ? [...named, ...paths] : [...paths, ...named];
    // Nothing of what is shown fits any more, and the answer is on its way:
    // the rows stay for that moment, and none of them can be taken.
    list?.classList.toggle("is-waiting", Boolean(waiting && !found.length && there));
    if (waiting && !found.length && there) { Object.assign(there, now, { found: [], key: "" }); mark(-1); return; }
    if (!found.length) { close(); return; }
    build();
    const key = found.map(model => model.id).join("\n");
    const same = open && open.at === now.at && open.key === key;
    const chosen = open?.at === now.at && open.moved ? found.findIndex(item => item.id === open.found[open.index]?.id) : -1;
    open = { ...now, key, found, late, moved: chosen >= 0, index: same ? open.index : -1 };
    release();
    if (!same) {
      options = found.map(row);
      fillList(found);
      if (menu.hidden) {
        menu.removeAttribute("aria-hidden");
        App.popover.opened(menu, { trigger: input });
        menu.hidden = false;
        input.setAttribute("aria-controls", list.id);
        input.setAttribute("aria-autocomplete", "list");
      }
      place();
      mark(Math.max(0, chosen));
    }
  }

  function hold(at) {
    if (held?.at !== at) {
      release();
      held = { at, until: Date.now() + HOLD_MS, timer: setTimeout(look, HOLD_MS + 10) };
    }
    return Date.now() < held.until;
  }
  function release() {
    clearTimeout(held?.timer);
    held = null;
  }

  function close() {
    App.connectFiles?.finish?.(look);
    release();
    if (!open) return;
    open = null;
    App.popover.closed(menu);
    // The closing transition keeps the options on screen for a moment.
    menu.setAttribute("aria-hidden", "true");
    menu.hidden = true;
    for (const name of ["aria-controls", "aria-autocomplete", "aria-activedescendant"]) field()?.removeAttribute(name);
  }

  function choose(index) {
    const model = open?.found[index];
    if (!model) return;
    if (model.path && !model.current()) { close(); look(); return; }
    const { at, end } = open;
    const input = field();
    close();
    input.focus({ preventScroll: true });
    input.setSelectionRange(at, end);
    // Through the browser's own editing, so that undo takes it back.
    const word = model.path ? App.connectFiles.token(model) : `@${wordOf(model)}`;
    if (model.path) App.connectFiles.add(word);
    const words = `${word}${/^\s/.test(input.value.slice(end)) ? "" : " "}`;
    if (!document.execCommand?.("insertText", false, words)) {
      input.setRangeText(words, at, end, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  // "Change" at a picture of this chat (agent-workspace.js): the message it
  // begins needs the word, or the answer to it could make none.
  function picture(chatId) {
    const input = field(), device = App.connect?.chat?.(chatId)?.device;
    if (!input || !device || !paints(device) || images(input.value, device)) return;
    input.setRangeText(`@${t("Image")} `, 0, 0, "end");
    input.setSelectionRange(input.value.length, input.value.length);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  // Before the field's own keys (app-init.js): with the menu open, Enter
  // takes the model and sends nothing.
  function keys(event) {
    if ((!open && !held) || event.target !== field() || App.isComposingKey(event)) return;
    const accept = event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey;
    if (!open) {
      if (event.key === "Escape") { left = held.at; close(); }
      else if (!accept) return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const count = open.found.length;
    const step = index => { if (!count) return; mark(index % count); open.moved = true; };
    if (event.key === "ArrowDown") step(open.index + 1);
    else if (event.key === "ArrowUp") step(open.index + count - 1);
    else if (accept || (event.key === "Tab" && !event.shiftKey)) choose(open.index);
    else if (event.key === "Escape") { left = open.at; close(); }
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  document.addEventListener("input", event => { if (event.target === field()) look(); });
  document.addEventListener("selectionchange", () => { if (open || held) look(); });
  document.addEventListener("focusout", event => { if ((open || held) && event.target === field()) close(); });
  document.addEventListener("keydown", keys, true);
  window.addEventListener("resize", () => { if (open) place(); });
  App.connectMention = Object.freeze({ isOpen: () => Boolean(open), named, images, cloud, picture });
  // It may come with the first letter of a message (bundles.json "mention").
  if (document.activeElement === field()) look();
})();
