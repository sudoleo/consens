// App.connectMention: "@" in the field of a chat on the user's computer names
// a model of their plans or, in a second group, one of consens (docs/connect.md,
// "Helpers"). It writes the model's name into the message and nothing else. A
// plan's model the agent knows from its tool `delegate`; a model of consens may
// help only because the message names it, so `named` reads them out of the words
// that are sent, typed by hand or not. The focus stays in the field; the
// arrows, Enter, Tab and Escape work the menu from there.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // Behind a space or at the start: the "@" of an address opens nothing.
  const TYPED = /(?:^|[\s(„“"])@([^\s@][^@\n]{0,30})?$/u;
  const NAMED = /(?:^|[\s(„“"])@/gu;
  // "@Gemini 3" is not named by "@Gemini 3.5" or "@Gemini 30".
  const GOES_ON = /^(?:[\p{L}\p{N}]|[.-]\d)/u;
  // As many as the server allows for one message (connect_helpers.py).
  const MOST_NAMED = 4;
  const EDGE = 12;

  let menu = null;
  let list = null;
  let options = [];
  // What stands behind the "@" at `at`: {at, end, found, index}
  let open = null;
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
    return taken.length < MOST_NAMED ? atConsens(pick.device_id).models.filter(model => !taken.some(one => one.model_id === model.id)) : [];
  }

  const wordOf = model => model.word || model.label;

  function typed() {
    const input = field();
    if (!input || input.selectionStart !== input.selectionEnd) return null;
    const end = input.selectionStart;
    const match = TYPED.exec(input.value.slice(Math.max(0, end - 40), end));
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
    const provider = model.consens ? { family: model.family, short: "" } : App.connect.PROVIDERS[model.plan];
    const name = Object.assign(document.createElement("span"), { className: "mention-name", textContent: model.label });
    name.setAttribute("data-i18n-skip", "");
    item.append(App.createModelMark(provider.family), name);
    if (provider.short) item.append(Object.assign(document.createElement("span"), { className: "mention-plan", textContent: provider.short }));
    return item;
  }

  function consensGroup(rows) {
    const group = document.createElement("li");
    group.className = "mention-consens";
    group.setAttribute("role", "group");
    group.setAttribute("aria-labelledby", "mentionConsens");
    group.setAttribute("aria-describedby", "mentionConsensCost");
    const heading = Object.assign(document.createElement("p"), { className: "mention-heading", id: "mentionConsens", textContent: "Models from consens" });
    const cost = Object.assign(document.createElement("p"), { className: "mention-cost", id: "mentionConsensCost",
      textContent: "What you give them goes to consens and uses your daily allowance." });
    const inner = Object.assign(document.createElement("ul"), { className: "mention-list" });
    inner.setAttribute("role", "presentation");
    inner.append(...rows);
    group.append(heading, cost, inner);
    return group;
  }

  function look() {
    const input = field();
    const now = document.activeElement === input ? typed() : null;
    if (!now) left = -1;
    const wanted = now && now.at !== left ? plain(now.words) : null;
    const found = wanted === null ? [] : [...models(), ...offered(input)].filter(model => plain(wordOf(model)).includes(wanted));
    // Written out in full: the name stands, the menu has nothing to add.
    if (!found.length || found.some(model => plain(wordOf(model)) === wanted && /\s$/.test(now.words))) { close(); return; }
    build();
    const key = found.map(model => model.id).join("\n");
    const same = open && open.at === now.at && open.key === key;
    open = { ...now, key, found, index: same ? open.index : -1 };
    if (!same) {
      options = found.map(row);
      const own = options.filter((_, index) => !found[index].consens);
      list.replaceChildren(...own, ...(own.length < options.length ? [consensGroup(options.slice(own.length))] : []));
      if (menu.hidden) {
        App.popover.opened(menu, { trigger: input });
        menu.hidden = false;
        input.setAttribute("aria-controls", list.id);
        input.setAttribute("aria-autocomplete", "list");
      }
      place();
      mark(0);
    }
  }

  function close() {
    if (!open) return;
    open = null;
    App.popover.closed(menu);
    menu.hidden = true;
    for (const name of ["aria-controls", "aria-autocomplete", "aria-activedescendant"]) field()?.removeAttribute(name);
  }

  function choose(index) {
    const model = open?.found[index];
    if (!model) return;
    const { at, end } = open;
    const input = field();
    close();
    input.focus({ preventScroll: true });
    input.setSelectionRange(at, end);
    // Through the browser's own editing, so that undo takes it back.
    const words = `@${wordOf(model)}${/^\s/.test(input.value.slice(end)) ? "" : " "}`;
    if (!document.execCommand?.("insertText", false, words)) {
      input.setRangeText(words, at, end, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  // Before the field's own keys (app-init.js): with the menu open, Enter
  // takes the model and sends nothing.
  function keys(event) {
    if (!open || event.target !== field() || event.isComposing) return;
    const count = open.found.length;
    if (event.key === "ArrowDown") mark((open.index + 1) % count);
    else if (event.key === "ArrowUp") mark((open.index + count - 1) % count);
    else if ((event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey) || (event.key === "Tab" && !event.shiftKey)) choose(open.index);
    else if (event.key === "Escape") { left = open.at; close(); }
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  document.addEventListener("input", event => { if (event.target === field()) look(); });
  document.addEventListener("selectionchange", () => { if (open) look(); });
  document.addEventListener("focusout", event => { if (open && event.target === field()) close(); });
  document.addEventListener("keydown", keys, true);
  window.addEventListener("resize", () => { if (open) place(); });
  App.connectMention = Object.freeze({ isOpen: () => Boolean(open), named });
})();
