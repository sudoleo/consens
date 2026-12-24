// App.connectAccess: what the AI may touch on the user's computer
// (docs/connect.md "An echten Projekten arbeiten"): the level in the model
// menu and beside the model, what a message carries of it, and the questions
// that come back. The computer alone decides and keeps it; this page asks,
// shows and signs (connect-key.js). connect-approve.js has the window in which
// a browser is approved.
//
// A computer whose program knows no levels (Device.access) shows nothing here
// and gets no `project`.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect } = App;
  if (!connect || !App.connectKey) return;
  const t = (text, vars) => App.t(text, vars);
  const PICK_KEY = "consensio.planAccess.v1";
  const FRESH_MS = 15000;
  const ASKING_MS = 2000;
  const AHEAD_KEY = "consensio.approveAhead.v1";
  const AHEAD_DAYS = 3;
  const ORDER = ["own", "folder", "all"];
  const rank = access => ORDER.indexOf(access);
  const OWN = Object.freeze({ access: "own", id: "", name: "" });

  const svg = inner => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
  const ICONS = {
    folder: svg('<path d="M3.5 7.4a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.5.7l1 1.2h6.9a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"></path>'),
    all: svg('<path d="M5.5 5.5h13a1 1 0 0 1 1 1v9h-15v-9a1 1 0 0 1 1-1zM2.5 18.5h19"></path>'),
    network: svg('<circle cx="12" cy="12" r="8.5"></circle><path d="M3.5 12h17M12 3.5c2.6 2.4 3.6 5.4 3.6 8.5s-1 6.1-3.6 8.5c-2.6-2.4-3.6-5.4-3.6-8.5s1-6.1 3.6-8.5z"></path>'),
    command: svg('<path d="M6 7.5l4.5 4.5L6 16.5M12.5 17H18"></path>'),
    question: svg('<circle cx="12" cy="12" r="8.5"></circle><path d="M9.7 9.7a2.4 2.4 0 1 1 3.5 2.1c-.8.4-1.2.9-1.2 1.7M12 16.4v.1"></path>'),
  };
  const LEVELS = [
    { id: "own", name: "New folder", what: "Every chat gets a folder of its own." },
    { id: "folder", name: "Your folders", what: "Works in the folder you choose." },
    { id: "all", name: "Whole computer", what: "Works everywhere and doesn’t ask first. Only a backup or Git can undo changes, not consens." },
  ];

  function el(tag, className, words = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (words) node.textContent = words;
    return node;
  }
  // Names, commands and sentences with a name in them: never looked up as a
  // text of the page, and never read as anything but text.
  function given(node) {
    node.translate = false;
    node.dataset.i18nSkip = "";
    return node;
  }
  function icon(className, drawing) {
    const mark = el("span", className);
    mark.setAttribute("aria-hidden", "true");
    mark.innerHTML = drawing;
    return mark;
  }

  // --- What a computer says ---------------------------------------------------

  // device id -> {status, at, most, asking, folders, key, devices, seen}, and
  // of a question under way there {wanted, command, trouble}; `tools` and
  // `tool` are connect-tools.js's
  const lanes = new Map();
  // chat id -> the level picked for its next message, above the one it has
  const picks = new Map();
  let last = {};
  // {device, level, chat}: a new chat that takes up another one's question (chat-branch.js) begins with that one's
  // level, once; what other new chats begin with stays as it was picked.
  let once = null;
  let timer = 0;
  let ids = 0;

  const text = (value, limit = 200) => (typeof value === "string" ? value.trim().slice(0, limit) : "");
  const list = value => (Array.isArray(value) ? value.filter(item => item && typeof item === "object") : []);
  const one = (value, known) => (known.includes(value) ? value : known[0]);
  const deviceOf = id => connect.devices().find(item => item.id === id) || null;
  const able = id => (deviceOf(id)?.access || 0) >= 1;

  function lane(id) {
    if (!lanes.has(id)) {
      lanes.set(id, { status: "idle", at: 0, most: "", asking: "", chosen: { id: "", at: "" }, folders: [], devices: [], key: { id: "", state: "unknown", code: "" },
        tools: null, tool: null, seen: "", wanted: "", command: "", trouble: "", checked: "" });
    }
    return lanes.get(id);
  }

  function read(raw) {
    return { icons: raw?.folder_icons === true, ahead: Number.isFinite(raw?.now) ? raw.now - Date.now() : 0, most: one(raw?.most, ["", ...ORDER]), asking: one(raw?.asking, ["", "access", "folder", "device", "tool"]),
      tools: App.connectTools?.read(raw?.tools) ?? null,
      // The folder last chosen at the computer, also when it is the same again.
      chosen: { id: text(raw?.chosen?.id), at: raw?.chosen?.at ?? "" },
      folders: list(raw?.folders).slice(0, 50).filter(item => text(item.id)).map(item => ({ id: text(item.id), name: text(item.name) || t("Folder"), place: text(item.place), gone: item.gone === true })),
      key: { id: text(raw?.key?.id), state: one(raw?.key?.state, ["unknown", "waiting", "allowed"]), code: text(raw?.key?.code, 20) },
      devices: list(raw?.devices).slice(0, 50).filter(item => text(item.id)).map(item => ({ id: text(item.id), name: text(item.name) || t("Browser"),
        state: one(item.state, ["waiting", "allowed"]), used: typeof item.used_at === "number" ? item.used_at : Date.parse(item.used_at) || 0 })) };
  }

  // Asked when somebody looks, never in the background; only while a question
  // stands open at the computer does the page look again by itself.
  function refresh(id, { force = false } = {}) {
    const own = lane(id);
    if (own.loading) return own.loading;
    if (!able(id) || (!force && own.status === "ready" && Date.now() - own.at < FRESH_MS)) return Promise.resolve(own.status === "ready");
    const uid = connect.user();
    if (own.status !== "ready") own.status = "loading";
    own.loading = (async () => {
      let ok = true;
      try {
        const key = await App.connectKey.of(uid);
        const raw = await connect.ask(id, "GET", `/access${key ? `?key=${key.id}` : ""}`);
        if (uid !== connect.user()) return false;
        take(id, own, read(raw));
      } catch (_) {
        if (uid !== connect.user()) return false;
        ok = false;
        if (own.status !== "ready") own.status = "failed";
      }
      own.loading = null;
      own.at = Date.now();
      const seen = JSON.stringify([own.status, own.icons, own.most, own.asking, own.folders, own.key, own.devices, own.command, own.trouble, own.tools]);
      if (own.seen !== seen) { own.seen = seen; connect.changed(); }
      watch();
      return ok;
    })();
    return own.loading;
  }

  function take(id, own, next) {
    const before = { ...own };
    Object.assign(own, next, { status: "ready" });
    if (before.asking && !own.asking) {
      const { wanted } = before;
      Object.assign(own, { wanted: "", command: "", tool: null });
      // Answered there: what was picked here is now what it is.
      if (before.asking === "access" && wanted && rank(wanted) <= rank(own.most)) {
        // A folder is still to be picked: the menu has its list now.
        if (wanted !== "folder") choose(wanted, null, id);
      }
      if (before.asking === "folder") {
        const [first] = own.folders;
        // A program without `chosen`: a new first folder is the one.
        const folder = !own.chosen.id ? JSON.stringify(first) !== JSON.stringify(before.folders[0]) && first
          : own.chosen.at !== before.chosen.at && own.folders.find(item => item.id === own.chosen.id);
        if (folder && !folder.gone) choose("folder", folder, id);
      }
    }
  }

  function watch() {
    clearTimeout(timer);
    const open = [...lanes].filter(([id, own]) => own.asking && deviceOf(id)?.online).map(([id]) => id);
    if (open.length) timer = setTimeout(() => { if (document.visibilityState !== "hidden") open.forEach(id => refresh(id, { force: true })); else watch(); }, ASKING_MS);
  }

  // --- The level of the next message --------------------------------------------

  function remembered() {
    try {
      const saved = JSON.parse(localStorage.getItem(PICK_KEY) || "null");
      if (saved?.uid === connect.user() && saved.devices) return saved.devices;
    } catch (_) { /* no storage, or not ours */ }
    return last;
  }
  function remember(id, level) {
    last = { ...remembered(), [id]: { access: level.access, id: level.id, name: level.name } };
    try { localStorage.setItem(PICK_KEY, JSON.stringify({ uid: connect.user(), devices: last })); } catch (_) { /* this page remembers it */ }
  }

  // {device, chat} the next message goes to; null outside the user's own plans.
  function place() {
    const pick = connect.entry(App.agentChat?.pick?.());
    if (!pick?.device_id || !able(pick.device_id)) return null;
    const chat = App.agentChat?.openChat?.() || "";
    return { device: pick.device_id, chat: connect.chat(chat)?.device === pick.device_id ? chat : "" };
  }

  // A chat keeps its own; a new one begins with the last one picked in this
  // browser, at first with the whole computer, as far as the user allowed it there.
  function level(id, chat = "") {
    if (chat) return picks.get(chat) || connect.project(chat) || OWN;
    const own = lane(id);
    const saved = once?.device === id ? once.level : remembered()[id];
    const wanted = saved && ORDER.includes(saved.access) ? { access: saved.access, id: text(saved.id), name: text(saved.name) } : { access: "all", id: "", name: "" };
    if (own.status !== "ready") return saved ? wanted : OWN;
    if (rank(wanted.access) > rank(own.most)) return OWN;
    if (wanted.access !== "folder") return wanted;
    const folder = own.folders.find(item => item.id === wanted.id);
    return folder ? { ...wanted, name: folder.name } : OWN;
  }

  const nameOf = own => (own.access === "own" ? t("New folder") : own.access === "all" ? t("Whole computer") : own.name || t("Your folders"));
  const computer = id => connect.deviceName(id);

  // `folder`: the one of the list, for "folder".
  async function choose(access, folder = null, id = place()?.device) {
    if (!id) return;
    const here = place();
    const chat = here?.device === id ? here.chat : "";
    if (!chat) once = null;
    const has = chat ? connect.project(chat) || OWN : null;
    const next = { access, id: folder?.id || "", name: folder?.name || "" };
    if (access !== "folder" && has) Object.assign(next, { id: has.id, name: has.name });
    remember(id, access === "folder" ? next : { ...OWN, access });
    if (has && access === "folder" && next.id !== has.id) {
      // A chat stays in the folder it began in.
      App.agentChat.anotherChat?.();
    } else if (has && rank(access) < rank(has.access)) {
      picks.delete(chat);
      await lower(id, chat, access);
    } else if (has) {
      if (access === has.access) picks.delete(chat); else picks.set(chat, next);
    }
    connect.changed();
  }

  // Less is given at once, without a signature; an answer with more ends.
  async function lower(id, chat, access) {
    try {
      const data = await connect.ask(id, "PATCH", `/chats/${connect.chat(chat).chat}/access`, { access });
      connect.learn(chat, data?.project);
    } catch (error) {
      if (error?.name === "AbortError") return;
      const [title, , actions] = elsewhere(error?.code, id) || [];
      App.toast?.(title ? { message: t(title), action: { label: actions[0][1], onAction: () => App.agentChat.act?.(actions[0][0]) } }
        : { message: t("The access couldn’t be changed. Try again."), tone: "error" });
    }
  }

  // The next new chat works where this one does and may do no more. What the
  // person picked for its next message and has not sent is no part of it.
  function like(chat) {
    const device = connect.chat(chat)?.device;
    const { access, id, name } = connect.project(chat) || OWN;
    once = device ? { device, level: access === "folder" ? { access, id, name } : { ...OWN, access }, chat: "" } : null;
    connect.changed();
  }

  // Asks at the computer. What comes of it arrives with the next look (take).
  async function askThere(id, what, wanted = "") {
    const own = lane(id);
    // It stands open there already: this is what its answer is for.
    if (own.asking === what) {
      Object.assign(own, { wanted, trouble: "" });
      connect.changed();
      return;
    }
    Object.assign(own, { wanted, command: "", trouble: "" });
    try {
      const data = await connect.ask(id, "POST", "/access/ask", { what });
      own.asking = one(data?.asking, [what, "access", "folder", "device", "tool"]);
      own.command = text(data?.command, 100);
    } catch (error) {
      if (error?.name === "AbortError") return;
      own.trouble = error?.code === "busy" ? t("Another question is still open on {computer}.", { computer: computer(id) })
        : error?.code === "declined" ? t("This was declined on {computer}. You can ask again in an hour.", { computer: computer(id) })
          : t("{computer} didn’t answer. Try again.", { computer: computer(id) });
    }
    connect.changed();
    watch();
  }

  // --- What a message carries ----------------------------------------------------

  const allowed = id => lane(id).key.state === "allowed";

  // Whether the open chat takes only signed messages, on whatever level.
  function keyed(id) {
    const here = place();
    return here?.device === id && connect.project(here.chat)?.keyed === true;
  }

  // What stands in the way of the next message (connect.js sendBlocker).
  function blocker(id) {
    if (!able(id)) return null;
    const own = lane(id);
    if (own.status === "idle") refresh(id);
    if (own.status === "idle" || own.status === "loading") return { message: "Loading your plans…", loading: true };
    if (own.status === "failed") {
      return { field: t("{computer} isn’t reachable.", { computer: computer(id) }), message: t("{computer} isn’t reachable.", { computer: computer(id) }),
        action: "access-reload", label: "Try again" };
    }
    const here = place();
    const now = level(id, here?.device === id ? here.chat : "");
    if (now.access === "own" && !keyed(id)) return null;
    const say = (words, action, label) => ({ field: words, message: words, action, label });
    if (rank(now.access) > rank(own.most)) return say(t("This chat may no longer work there. Choose its access again."), "access", "Choose access");
    if (now.access !== "own" && now.id && own.folders.some(item => item.id === now.id && item.gone)) {
      return say(t("The folder “{folder}” is no longer there.", { folder: now.name }), "access", "Choose access");
    }
    if (!allowed(id)) return say(t("Allow this device on {computer} once.", { computer: computer(id) }), "approve", "Allow");
    return null;
  }

  // Without the approval: a new chat gets a folder of its own. One that has
  // worked in the user's files takes nothing unsigned on any level, so what
  // stands in the field moves to a new chat.
  function without(id) {
    if (!keyed(id)) return choose("own", null, id);
    remember(id, OWN);
    App.agentChat.anotherChat?.();
    connect.changed();
    return undefined;
  }

  // The folder a new chat would begin in, once this browser may ask about it.
  function folderAhead(id) {
    const now = able(id) ? level(id) : OWN;
    return now.access === "folder" && allowed(id) ? now.id : "";
  }

  // For the body of POST /agent; undefined where the program knows no levels.
  async function forMessage(id, chat = "") {
    if (!able(id)) return undefined;
    if (lane(id).status !== "ready") await refresh(id, { force: true });
    const now = level(id, chat);
    return { id: now.id, access: now.access };
  }

  // The same as far as it is known without asking (connect-outbox.js).
  function known(id, chat) {
    const now = able(id) && (picks.get(chat) || connect.project(chat));
    return now ? { id: now.id, access: now.access } : undefined;
  }

  // On its way. Not taken, the message keeps its level for the next try: a
  // chat that has not begun yet knows none of its own.
  function going(id, chat, project) {
    lane(id).checked = "";
    const has = connect.project(chat);
    if (!has && once?.device === id) once.chat = chat;
    if (has?.access === project.access && has.id === project.id) return;
    picks.set(chat, { ...project, name: lane(id).folders.find(item => item.id === project.id)?.name || "" });
  }

  // The computer took a message on this level: it is the chat's now.
  function sent(id, chat, project) {
    const name = lane(id).folders.find(item => item.id === project.id)?.name || connect.project(chat)?.name || "";
    connect.learn(chat, { ...project, name });
    if (once?.chat === chat) once = null;
    const pick = picks.get(chat);
    if (pick?.access === project.access && pick.id === project.id) picks.delete(chat);
    setTimeout(connect.changed);
  }
  const settle = chat => { picks.delete(chat); setTimeout(connect.changed); };

  // Whether a word into the running answer has to wait for the approval. The
  // window for it opens then, and the words stay in the field.
  function holdsBack(id) {
    if (lane(id).status !== "ready" || !keyed(id) || allowed(id)) return false;
    App.connectApprove?.open(id);
    return true;
  }

  // This browser cannot say yes to anything there yet. Known only once the computer has answered.
  const unallowed = id => { const own = able(id) ? lane(id) : null; return own?.status === "ready" && own.key.state !== "allowed"; };

  // Said ahead, over the field of a new chat: whoever reads it only at the
  // first question may be far from the computer. Gone for good once the user
  // looked at it or it stood there on a few days.
  function ahead(id) {
    if (!deviceOf(id)?.online || !unallowed(id) || !lane(id).key.id || lane(id).key.state === "waiting") return null;
    const key = `${AHEAD_KEY}:${connect.user()}:${id}`;
    try {
      const days = (localStorage.getItem(key) || "").split(" ").filter(Boolean), today = new Date().toDateString().replaceAll(" ", "-");
      if (!days.includes(today)) {
        if (days.length >= AHEAD_DAYS) return null;
        localStorage.setItem(key, [...days, today].join(" "));
      }
    } catch (_) { return null; }
    return { message: "Say yes when you’re away, too:", action: "approve-ahead", label: "Allow this device" };
  }
  function approveAhead() {
    const here = place();
    if (!here) return;
    try { localStorage.setItem(`${AHEAD_KEY}:${connect.user()}:${here.device}`, Array(AHEAD_DAYS).fill("-").join(" ")); } catch (_) { /* no storage: it never stood there */ }
    App.connectApprove?.open(here.device);
    connect.changed();
  }

  // The same on a question that this browser cannot answer with yes yet.
  function unprovenNote(id) {
    const note = given(el("p", "agent-hold-first"));
    note.dataset.device = id;
    note.textContent = t("Allow this device on {computer} once first. After that you decide here, also when you’re away.", { computer: computer(id) });
    note.hidden = !unallowed(id);
    return note;
  }

  // Whether this browser may say yes: approved already, or once the window for it closed well.
  async function ready(id) {
    if (!able(id)) return true;
    if (!allowed(id)) await refresh(id, { force: true });
    return allowed(id) || Boolean(await App.connectApprove?.open(id));
  }

  // Why the computer did not take an answer to one of its questions.
  function refused(id, code) {
    const where = { computer: computer(id) };
    if (["device_unknown", "proof_required"].includes(code)) {
      refresh(id, { force: true });
      return t("Allow this device on {computer} first.", where);
    }
    if (code === "proof_expired") return t("Set the time on this device and on {computer} to automatic, then try again.", where);
    if (code === "hold_changed") return t("{computer} is asking something else than what stands here. Reload the page and look again.", where);
    return code === "device_offline" ? t("{computer} isn’t reachable. Your answer did not arrive.", where) : t("Your answer did not arrive. Try again.");
  }

  // The same for what is no answer to a question: "" where the signature was not the reason.
  const unproven = (id, code) => (["device_unknown", "proof_required", "proof_expired"].includes(code) ? refused(id, code) : "");

  // What only a new chat can have.
  function elsewhere(code, id) {
    const where = { computer: computer(id) };
    return { folder_needed: ["Your folders need a new chat", t("This chat began without one of your folders. Choose the folder in a new chat."), [["new-chat-folder", "Start a new chat"]]],
      chat_unsigned: ["More access needs a new chat", t("Some messages here came from a browser that wasn’t allowed on {computer}. This chat keeps its own folder.", where),
        [["new-chat", "Start a new chat"], ["access", "Choose access"]]] }[code];
  }

  // The card of a message that the computer did not take (connect.js card).
  function problem(code, { device, computer: where, retry }) {
    const again = retry ? [["retry", "Send again"]] : [];
    const choice = ["access", "Choose access"], folder = ["access-folders", "Choose a folder"];
    const now = level(device, place()?.chat || "");
    // What this page knew was out of date. Once for each message: the card is
    // drawn again with every change, also with the one this brings.
    const own = lane(device);
    if (["device_unknown", "proof_required", "folder_gone", "folder_unknown", "access_denied"].includes(code) && own.checked !== code) {
      own.checked = code;
      setTimeout(() => refresh(device, { force: true }));
    }
    const cards = {
      access_changed: ["This chat’s access has changed", t("It now works here: {place}.", { place: nameOf(now) }), [...again, choice]],
      access_denied: [t("Not allowed on {computer}", { computer: where }), t("What this chat may do there was changed. Choose its access again."), [choice]],
      project_fixed: ["This chat stays in its folder", t("Start a new chat for another folder."), [choice]],
      folder_unknown: ["The folder is no longer in your list", t("Choose it again on {computer}.", { computer: where }), [folder]],
      folder_gone: ["The folder is no longer there", t("It was moved, renamed or deleted on {computer}. Another folder starts a new chat.", { computer: where }), [folder, ...again]],
      file_changed: ["An attachment arrived changed", t("Attach it again and send your message once more."), []],
      device_unknown: ["This device isn’t allowed yet", t("Allow it on {computer} once. Then send your message again.", { computer: where }), [["approve", "Allow"]]],
      proof_expired: ["The clocks don’t match", t("Set the time on this device and on {computer} to automatic, then try again.", { computer: where }), again],
    };
    const [title, body, actions] = cards[code === "proof_required" ? "device_unknown" : code] || elsewhere(code, device) || [];
    return title ? { title, tone: "partial", body, actions } : null;
  }

  // --- In the model menu ------------------------------------------------------------

  function option(name, what, { selected = false, key, open = false, raw = false, disabled = false, onPick }) {
    const row = el("button", "model-picker-option model-picker-access-option");
    row.type = "button";
    row.tabIndex = -1;
    row.disabled = disabled;
    row.dataset.focusKey = `access:${key}`;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(selected));
    row.classList.toggle("is-selected", selected);
    if (open) row.dataset.pickerLevel = key;
    const label = el("span", "model-picker-option-label", name);
    row.append(raw ? given(label) : label);
    if (open) {
      const chevron = el("span", "model-picker-option-chevron");
      chevron.setAttribute("aria-hidden", "true");
      row.append(chevron);
    }
    if (what) row.append(given(el("span", "model-picker-option-description", t(what))));
    row.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); onPick(); });
    return row;
  }

  // What the open question at the computer is waiting for, or why there is none.
  function waiting(id, what) {
    const own = lane(id);
    if (own.trouble && !own.asking) return own.trouble;
    if (own.asking !== what) return "";
    if (own.command) return t("Type this on {computer}: {command}", { computer: computer(id), command: own.command });
    return what === "folder" ? t("The window is open on {computer}.", { computer: computer(id) }) : t("Confirm it on {computer}.", { computer: computer(id) });
  }

  // Nobody has said there yet how far the AI may go. The computer does not
  // tell whether its window for that still stands open.
  const undecided = id => t(lane(id).asking === "access" ? "A question is waiting for you on {computer}." : "Choose on {computer} what the AI may work with.", { computer: computer(id) });

  const handheld = () => connect.handheld();

  function draw(menu, { view, running, back, enter, close }) {
    const here = place();
    if (!here) return;
    const { device: id, chat } = here;
    const own = lane(id);
    refresh(id);
    const now = level(id, chat);
    if (view === "folders") {
      back("Your folders", "access", "access:folder");
      const has = chat && connect.project(chat);
      if (has && own.folders.some(item => item.id !== has.id)) menu.append(el("p", "model-picker-access-note", "Another folder starts a new chat."));
      for (const folder of own.folders) {
        menu.append(option(folder.name, folder.gone ? t("No longer there") : folder.place, { raw: true, key: folder.id, disabled: folder.gone,
          selected: now.access === "folder" && now.id === folder.id, onPick() { choose("folder", folder); close(); } }));
      }
      if (handheld()) {
        menu.append(given(el("p", "model-picker-access-note", t("You choose new folders on {computer}.", { computer: computer(id) }))));
      } else menu.append(option("Choose another folder", waiting(id, "folder"), { key: "choose", onPick: () => askThere(id, "folder") }));
      return;
    }
    back("Access", "overview", "level:access");
    for (const item of LEVELS) {
      const selected = now.access === item.id;
      const granted = rank(item.id) <= Math.max(0, rank(own.most));
      const ends = running && chat && rank(item.id) < rank(connect.project(chat)?.access || "own");
      const words = (own.wanted === item.id && waiting(id, "access")) || (selected && item.id === "folder" && now.name)
        || (ends ? "Ends the running answer." : item.what);
      menu.append(option(item.name, words, { key: item.id, selected, open: item.id === "folder" && granted, onPick() {
        if (!granted) askThere(id, "access", item.id);
        else if (item.id === "folder") enter("folders");
        else { choose(item.id); close(); }
      } }));
    }
    if (own.status === "ready" && !own.most && !own.wanted) menu.append(given(el("p", "model-picker-access-note", undecided(id))));
  }

  // The row of the menu's foot that leads there; null where there is none.
  function value() {
    const here = place();
    return here ? nameOf(level(here.device, here.chat)) : null;
  }

  // The same in the iPhone app's own menu (native-chat.js). That menu closes
  // with the pick, so what the computer waits for is said beside it.
  function nativeRow() {
    const here = place();
    if (!here) return null;
    const { device: id, chat } = here;
    const own = lane(id), now = level(id, chat);
    refresh(id);
    const has = chat && connect.project(chat);
    const folders = own.folders.map(folder => ({ title: folder.name, identity: ["access", folder.id], detail: folder.gone ? t("No longer there") : folder.place,
      disabled: folder.gone, checked: now.access === "folder" && now.id === folder.id, run: () => choose("folder", folder) }));
    return { title: t("Access"), symbol: "folder", detail: nameOf(now), children: LEVELS.map(item => {
      const open = rank(item.id) <= Math.max(0, rank(own.most));
      if (!open) return { title: t(item.name), identity: ["access", item.id], detail: t("Confirm it on {computer}.", { computer: computer(id) }), async run() {
        await askThere(id, "access", item.id);
        const words = waiting(id, "access");
        if (words) App.toast?.({ message: words });
      } };
      if (item.id !== "folder") return { title: t(item.name), identity: ["access", item.id], checked: now.access === item.id, run: () => choose(item.id) };
      return { title: t(item.name), detail: now.access === "folder" ? now.name : "", children: [
        ...(has && folders.length ? [{ title: t("Another folder starts a new chat."), disabled: true }] : []), ...folders,
        { title: t("You choose new folders on {computer}.", { computer: computer(id) }), disabled: true }] };
    }) };
  }

  // --- At the closed field --------------------------------------------------------------

  // What stands beside the model: nothing while every chat has its own folder.
  function shown() {
    const here = place();
    const now = here && level(here.device, here.chat);
    return now && now.access !== "own" ? now : null;
  }

  function chip() {
    const controls = document.getElementById("agentModelControls");
    if (!controls) return;
    let button = document.getElementById("composerAccess");
    const now = shown();
    if (!now) { button?.remove(); return; }
    if (!button) {
      button = given(el("button", "composer-access"));
      Object.assign(button, { type: "button", id: "composerAccess" });
      button.setAttribute("aria-haspopup", "dialog");
      const arrow = el("span", "chevron");
      arrow.setAttribute("aria-hidden", "true");
      button.append(el("span", "composer-access-mark"), el("span", "composer-access-name"), arrow);
      button.addEventListener("click", event => {
        event.stopPropagation();
        open(button.classList.contains("has-folder") ? "folders" : "access");
      });
      controls.prepend(button);
    }
    const [mark, name] = button.children;
    if (mark.dataset.level !== now.access) {
      mark.dataset.level = now.access;
      App.connectFolders?.decorate?.(mark, "", "");
      mark.classList.remove("with-icon");
      mark.innerHTML = ICONS[now.access];
    }
    const folder = now.id && now.name ? now.id : "";
    const device = place().device;
    const tools = document.getElementById("composerTools");
    const parent = folder && tools && !tools.hidden && document.body.classList.contains("asks-own-plan") ? tools : controls;
    if (button.parentElement !== parent) parent.prepend(button);
    App.connectFolders?.decorate?.(mark, device, folder);
    button.classList.toggle("has-folder", Boolean(folder));
    const words = folder && now.access === "all" ? `${now.name} · ${nameOf(now)}` : nameOf(now);
    if (name.textContent !== words) name.textContent = words;
    const said = `${t("Access")}: ${words}`;
    if (button.getAttribute("aria-label") !== said) { button.setAttribute("aria-label", said); button.title = said; }
  }

  function open(level = "access") {
    App.composer?.expand?.();
    App.openModelPicker?.(document.getElementById("agentModelDropdown"), { level });
  }

  // --- A question of the program -----------------------------------------------------------

  // An address stays in one piece as long as a line can hold it.
  function around(words, vars) {
    const [before, after] = t(words, { ...vars, host: "\n" }).split("\n");
    return [before, el("span", "agent-access-host", vars.host), after];
  }

  // A command shows every sign it has: one that is invisible or turns the
  // reading direction stands there as its number, as at the computer
  // (connect/proof.mjs visible).
  const visible = command => command.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Cn}\u115f\u1160\u3164\uffa0]/gu, sign => (sign === "\n" || sign === "\t" ? sign
    : `\\u{${sign.codePointAt(0).toString(16)}}`));

  // `card` and `question` know no chat: several may stand at once (the chat's
  // own and a helper's), each with its own `hold` and `decide`.
  function card(hold, { shell, status, actions, button, decide, provider, device = place()?.device }) {
    const { access } = hold;
    const { card: node, body, alert, title } = shell(`agent-ask-card is-plain is-${access.kind}`, ICONS[access.kind]);
    given(title).append(...(access.kind === "network" ? around(access.loads ? "May the page {provider} has open load from {host}?" : access.page ? "May {provider} read pages from {host}?" : "May {provider} reach {host} with a command?", { provider, host: access.host })
      : [t(access.stays ? "May {provider} start this and leave it running?" : access.outside ? "May {provider} run this command outside the folder?" : "May {provider} run this command?", { provider })]));
    if (access.why) alert.append(given(el("p", "agent-ask-request", access.why)));
    if (access.command) {
      const box = el("figure", "agent-hold-evidence");
      const words = given(el("pre", "agent-hold-evidence-text", visible(access.command)));
      words.tabIndex = 0;
      words.setAttribute("role", "region");
      words.setAttribute("aria-label", t("Command"));
      box.append(words);
      if (access.folder && !access.outside) box.append(given(el("figcaption", "agent-hold-where", t("In the folder {folder}", { folder: visible(access.folder) }))));
      body.append(box);
    }
    const no = button("Don’t allow", "text-link agent-hold-deny", () => decide("deny"));
    const yes = button(access.kind === "network" ? "Allow for this chat" : "Allow once", "btn agent-hold-continue", () => decide("continue"));
    // What goes on after the answer is asked about each time.
    if (access.stays) body.append(el("p", "agent-ask-request", "It runs without the usual limits until you stop it."));
    const always = access.kind === "command" && !access.stays
      ? button("Always allow in this chat", "text-link agent-hold-always", () => decide("always")) : null;
    if (hold.proof && device) body.append(unprovenNote(device));
    body.append(status(), actions(no, always, yes));
    return node;
  }

  // The AI's own question. Answers with a word of explanation, or several at a
  // time, stand as rows; plain ones as buttons.
  function question(hold, { shell, status, actions, button, decide }) {
    const { card: node, body, title } = shell("agent-ask-card is-plain is-question", ICONS.question);
    given(title).textContent = hold.request;
    const answers = (hold.options?.length ? hold.options : hold.choices.map(label => ({ label, description: "" }))).slice(0, 12);
    if (!hold.multiple && !answers.some(answer => answer.description)) {
      body.append(status(), actions(...answers.map((answer, index) => given(button(answer.label, "agent-ask-choice", () => decide("choose", { choice: index }))))));
      return node;
    }
    const rows = el("div", "agent-ask-rows");
    const picked = new Set();
    const send = hold.multiple ? button("Send answer", "btn agent-hold-continue", () => { if (picked.size) decide("choose", { choices: [...picked].sort((a, b) => a - b) }); }) : null;
    const usable = () => send.setAttribute("aria-disabled", String(!picked.size));
    rows.setAttribute("role", "group");
    title.id ||= `plan-question-${++ids}`;
    rows.setAttribute("aria-labelledby", title.id);
    answers.forEach((answer, index) => {
      const row = given(button(answer.label, "agent-ask-row", () => {
        if (!hold.multiple) { decide("choose", { choice: index }); return; }
        if (picked.has(index)) picked.delete(index); else picked.add(index);
        row.setAttribute("aria-checked", String(picked.has(index)));
        usable();
      }));
      const words = el("span", "agent-ask-row-words");
      words.append(el("strong", "", answer.label), ...(answer.description ? [el("span", "", answer.description)] : []));
      row.replaceChildren(words);
      if (hold.multiple) {
        row.setAttribute("role", "checkbox");
        row.setAttribute("aria-checked", "false");
        row.prepend(icon("agent-ask-row-check", svg('<path d="m6.5 12.5 3.7 3.7 7.3-8"></path>')));
      }
      rows.append(row);
    });
    if (send) usable();
    body.append(rows, status(), ...(send ? [actions(send)] : []));
    return node;
  }

  // --- What an answer changed (changed-files.js) ------------------------------------------

  // Which files the AI handed over: those stand in the answer already
  // (agent-workspace.js). It names them without their folder, so of two with
  // one name nobody knows which one it was.
  function handedOver(turn) {
    const nameIn = file => file.path.split("/").at(-1);
    const handed = new Set((turn.agent_activity || []).filter(item => item.name === "vm_share_file" && item.status === "succeeded").map(item => item.path));
    const names = turn.changes.files.map(nameIn);
    return file => handed.has(nameIn(file)) && names.indexOf(nameIn(file)) === names.lastIndexOf(nameIn(file));
  }

  // `turn`: a saved answer of a chat on the user's computer, else nothing is drawn.
  function changes(body, turn) {
    App.connectProjects?.under(body, turn);
    if (!body || !App.changedFiles) return;
    const own = turn?.changes && turn.status !== "pending" ? connect.chat(turn.plan_chat) : null;
    if (!own) { App.changedFiles.draw(body, null); return; }
    const base = `/chats/${own.chat}/turns/${turn.id || turn.turn_id}`;
    App.changedFiles.draw(body, { key: `${turn.plan_chat}:${turn.id || turn.turn_id}`, ...turn.changes, there: handedOver(turn),
      lines: index => connect.ask(own.device, "GET", `${base}/changes/${index}`)
        .catch(error => { if (error?.code === "changes_gone") return null; throw error; }),
      own: file => App.agentWorkspace.download(turn.plan_chat, { id: file.own, name: file.path.split("/").at(-1) }),
      trouble: error => (error?.status === 404 ? t("This version isn’t available anymore.")
        : error?.code === "device_offline" ? t("{computer} isn’t reachable.", { computer: computer(own.device) })
        : t("That didn’t work. Try again.")) });
  }

  // --- Wiring -----------------------------------------------------------------------------

  // Logging out takes this browser off the computers' lists, as far as they
  // can be reached, and its key with it (firebase.js performLogout).
  async function leave() {
    const uid = connect.user();
    const mine = [...lanes].filter(([id, own]) => own.key.id && own.key.state !== "unknown" && deviceOf(id)?.online);
    await Promise.allSettled(mine.map(([id, own]) => connect.ask(id, "DELETE", `/access/devices/${own.key.id}`)));
    try { localStorage.removeItem(PICK_KEY); } catch (_) { /* no storage */ }
    if (uid) await App.connectKey.forget(uid);
  }

  connect.subscribe(change => {
    if (change?.account) {
      clearTimeout(timer);
      lanes.clear();
      picks.clear();
      last = {};
      once = null;
    }
    setTimeout(() => {
      const here = place();
      // Away and back: asked again, so a level taken away there is known here.
      if (here && deviceOf(here.device)?.online && ["idle", "failed"].includes(lane(here.device).status)
        && Date.now() - lane(here.device).at > ASKING_MS) refresh(here.device);
      chip();
      document.querySelectorAll(".agent-hold-first").forEach(note => { note.hidden = !unallowed(note.dataset.device); });
    });
  });
  document.addEventListener("visibilitychange", () => {
    const here = document.visibilityState !== "hidden" && place();
    if (here) refresh(here.device);
  });

  App.connectAccess = Object.freeze({ of: id => (able(id) ? lane(id) : null), refresh, askThere, ready, leave, blocker, problem, refused, unproven, folderAhead, forMessage, known, going, sent, settle,
    draw, value, nativeRow, visible, undecided, ahead: id => lanes.get(id)?.ahead || 0, chip, open, card, question, changes, choose, like, without, keyed, holdsBack,
    // {device, access, id} of the next message; null outside the user's own plans.
    next: () => { const here = place(); return here && { device: here.device, ...level(here.device, here.chat) }; },
    // For a phone's start screen: "Claude plan · website".
    beside: () => (shown() ? nameOf(shown()) : ""),
    reload() { const here = place(); if (here) refresh(here.device, { force: true }); },
    early: ahead, approveAhead,
    approve() { const here = place(); if (here) App.connectApprove?.open(here.device, { instead: true }); } });
})();
