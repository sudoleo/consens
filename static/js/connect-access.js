// App.connectAccess: what the AI may touch on the user's computer
// (docs/connect.md "An echten Projekten arbeiten"): the button that says where
// a chat works (its menu is connect-place.js), what a message carries of it,
// and the questions that come back. The computer alone decides and keeps it; this page asks,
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
  const DIRECT_KEY = "consensio.planDirect.v1", WORK_KEY = "consensio.planWork.v1";
  const FRESH_MS = 15000;
  const ASKING_MS = 2000;
  // A browser waits for its yes for up to a week.
  const WAITING_MS = 10000;
  const AHEAD_KEY = "consensio.approveAhead.v1";
  const AHEAD_DAYS = 3;
  const ORDER = ["own", "folder", "all"];
  const rank = access => ORDER.indexOf(access);
  const OWN = Object.freeze({ access: "own", id: "", name: "" });

  const svg = inner => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
  const drawing = d => svg(`<path d="${d}"/>`);
  const ICONS = {
    folder: drawing("M5 5h4l3 2h7q2 0 2 2v8q0 2-2 2H5q-2 0-2-2V7q0-2 2-2Z"),
    copy: svg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M5 16q-1 0-1-2V6q0-2 2-2h8q2 0 2 1"/>'),
    all: drawing("M5 6h14v10H5zM3 19h18"),
    cloud: drawing("M7 18a4 4 0 1 1 0-8 6 6 0 0 1 11 1 3.5 3.5 0 0 1 0 7z"),
    network: svg('<circle cx="12" cy="12" r="8.5"/><ellipse cx="12" cy="12" rx="3.5" ry="8.5"/><path d="M4 12h16"/>'),
    computer: drawing("M21 10V5H3v12h8M8 20h4M14 12l2 8 2-3 3-2z"),
    command: drawing("M6 7.5l4.5 4.5L6 16.5M12.5 17H18"),
    question: svg('<circle cx="12" cy="12" r="8.5"/><path d="M9.7 9.7a2.4 2.4 0 1 1 3.5 2.1q-1.2.6-1.2 1.7M12 16.4v.1"/>'),
  };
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
  // of a question under way there {wanted, command, trouble}. connect-tools.js
  // reads `tools`, connect-approve.js tracks the pending request in `tool`.
  const lanes = new Map();
  // chat id -> the level picked for its next message, above the one it has
  const picks = new Map();
  let last = {};
  // {device, level, chat, until}: a new chat that takes up another one's question (chat-branch.js) begins with that
  // one's level, once; what other new chats begin with stays as it was picked.
  let once = null;
  // The new chat stands in a project or begins one: what was picked last, for another one, is not put there.
  let apiece = false;
  // Chats that are to work in a copy of the project (a new one: the computer's id), and those whose person
  // wants to stay in the project although another chat works there.
  const copies = new Set(), direct = new Set();
  // The branch the worktree of a new chat is to begin with, under the same names, and what there is to choose from.
  const bases = new Map(), branches = new Map();
  // The computers for whose next new chat the person said something since the last one went out.
  const said = new Set();
  let directRead = false;
  // Chats this page began, until the computer took a first message: "new", or "sent" while that is on its way.
  // The computer names a project of each from the start, so that does not tell them from the others.
  const begins = new Map();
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
      // Whether the program finds a chat's folder by itself: then nobody has to see the choice (tucked).
      autoFolder: raw?.auto_folder === true,
      accessWindow: raw?.access_window, fullAuto: typeof raw?.full_auto === "boolean" ? raw.full_auto : null,
      // Whether its chats go on by themselves after a limit (plan-later.js); null where nobody knows.
      goesOn: typeof raw?.later?.auto === "boolean" ? raw.later.auto : null,
      balance: connect.automatic?.read(raw?.balance),
      // Whether the user has it spared (computer-load.js), likewise.
      // Whether the AI may use the computer itself; null where it cannot or nobody knows.
      computer: typeof raw?.computer?.on === "boolean" ? raw.computer.on : null,
      // Whether ChatGPT answers fast there, likewise (connect-approve.js).
      fast: typeof raw?.fast?.on === "boolean" ? raw.fast.on : null,
      easy: typeof raw?.easy?.on === "boolean" ? raw.easy.on : null,
      // How commands go there on each level: {claude: {own, folder, all}, chatgpt}.
      commands: raw?.commands && typeof raw.commands === "object" ? raw.commands : {},
      // The folder last chosen at the computer, also when it is the same again.
      chosen: { id: text(raw?.chosen?.id), at: raw?.chosen?.at ?? "" },
      folders: list(raw?.folders).slice(0, 50).filter(item => text(item.id)).map(item => ({ id: text(item.id), name: text(item.name) || t("Folder"), place: text(item.place), gone: item.gone === true })),
      key: { id: text(raw?.key?.id), state: one(raw?.key?.state, ["unknown", "waiting", "allowed"]), code: text(raw?.key?.code, 20) },
      devices: list(raw?.devices).slice(0, 50).filter(item => text(item.id)).map(item => ({ id: text(item.id), name: text(item.name) || t("Browser"),
        state: one(item.state, ["waiting", "allowed"]), used: typeof item.used_at === "number" ? item.used_at : Date.parse(item.used_at) || 0 })) };
  }

  // Asked when somebody looks, never in the background; only while a question
  // stands open at the computer, or Send waits for this answer after a failure,
  // does the page look again by itself.
  function refresh(id, { force = false } = {}) {
    if (!able(id)) return Promise.resolve(false);
    const own = lane(id);
    if (own.loading) return own.loading;
    if (!force && own.status === "ready" && (!deviceOf(id)?.balance || own.balance) && Date.now() - own.at < FRESH_MS) return Promise.resolve(true);
    const uid = connect.user();
    if (own.status !== "ready") own.status = "loading";
    own.loading = (async () => {
      let ok = true;
      try {
        const key = await App.connectKey.of(uid);
        if (lanes.get(id) !== own) return false;
        const raw = await connect.ask(id, "GET", `/access${key ? `?key=${key.id}` : ""}`);
        if (uid !== connect.user() || lanes.get(id) !== own) return false;
        take(id, own, read(raw));
      } catch (_) {
        if (uid !== connect.user() || lanes.get(id) !== own) return false;
        ok = false;
        // A previous “off” must not replace the account pick after a failed lookup.
        own.balance = null;
        if (own.status !== "ready") own.status = "failed";
      }
      own.loading = null;
      own.at = Date.now();
      const seen = JSON.stringify([own.status, own.icons, own.most, own.asking, own.folders, own.key, own.devices, own.command, own.trouble, own.tools, own.goesOn, own.easy, own.fast, own.computer, own.balance, own.autoFolder, own.fullAuto, own.accessWindow]);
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
        // Some windows there let the person pick the folder in the same step.
        if (wanted !== "folder") choose(wanted, null, id);
        else if (own.chosen.at === before.chosen.at && !connect.handheld()) askThere(id, "folder");
      }
      if (before.asking === "folder" || (before.asking === "access" && wanted === "folder")) {
        const [first] = own.folders;
        // A program without `chosen`: a new first folder is the one.
        const folder = !own.chosen.id ? before.asking === "folder" && JSON.stringify(first) !== JSON.stringify(before.folders[0]) && first
          : own.chosen.at !== before.chosen.at && own.folders.find(item => item.id === own.chosen.id);
        if (folder && !folder.gone) choose("folder", folder, id);
      }
    }
  }

  function watch() {
    clearTimeout(timer);
    const entering = own => own.tools?.some(item => /open/.test(Object.values(item.logins)));
    const here = place()?.device;
    const open = [...lanes].filter(([id, own]) => (own.asking || entering(own) || own.key?.state === "waiting" || (own.status === "failed" && id === here)) && deviceOf(id)?.online);
    if (open.length) timer = setTimeout(() => { if (document.visibilityState !== "hidden") open.forEach(([id]) => refresh(id, { force: true })); else watch(); }, open.some(([, own]) => own.asking || entering(own)) ? ASKING_MS : WAITING_MS);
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
    last = { ...remembered() };
    if (level) last[id] = { access: level.access, id: level.id, name: level.name, ...(typeof level.auto === "boolean" ? { auto: level.auto } : {}) };
    else delete last[id];
    try { localStorage.setItem(PICK_KEY, JSON.stringify({ uid: connect.user(), devices: last })); } catch (_) { /* this page remembers it */ }
  }

  // {device, chat} the next message goes to; null outside the user's own plans.
  function place() {
    const pick = connect.entry(App.agentChat?.pick?.());
    if (!pick?.device_id || !able(pick.device_id)) return null;
    const chat = App.agentChat?.nextChat?.() || "";
    return { device: pick.device_id, chat: connect.chat(chat)?.device === pick.device_id ? chat : "" };
  }

  // An approved browser can let the agent locate a project. A folder chosen
  // for one chat is no reason to put the next unrelated task there.
  const finds = id => lane(id).autoFolder && lane(id).most === "all" && lane(id).key.state === "allowed";
  // Only a computer that advertises its default understands the separate, revocable choice.
  function level(id, chat = "") {
    const now = selected(id, chat), own = lane(id);
    if (own.fullAuto == null) return now;
    if (chat && (now.auto != null || now.auto_off)) return now;
    if (!chat && once?.device === id && once.switched) return { ...now, auto: once.level.auto };
    const { auto, follow_auto, ...rest } = now;
    return own.fullAuto && allowed(id) ? { ...rest, follow_auto: true } : rest;
  }

  function selected(id, chat) {
    if (chat) return picks.get(chat) || connect.project(chat) || OWN;
    const own = lane(id);
    if (once && "until" in once && once.until !== App.runRegistry?.intent()) once = null;
    // The folder of a project's last chat may be gone by now.
    const lost = once?.along && once.level.access === "folder" && own.status === "ready" && !own.folders.some(item => item.id === once.level.id && !item.gone);
    const previous = remembered()[id];
    const automatic = finds(id) && previous?.access !== "own";
    const saved = once?.device === id && !lost ? once.level
      : lost ? OWN : automatic ? null : apiece ? OWN : previous;
    const wanted = saved && ORDER.includes(saved.access) ? { access: saved.access, id: text(saved.id), name: text(saved.name), ...(startsAuto(id, saved) ? { auto: true } : {}) } : { access: "all", id: "", name: "" };
    if (own.status !== "ready") return saved ? wanted : OWN;
    if (rank(wanted.access) > rank(own.most)) return OWN;
    if (wanted.access !== "folder") return wanted;
    const folder = own.folders.find(item => item.id === wanted.id);
    return folder ? { ...wanted, name: folder.name } : OWN;
  }

  // --- Full auto --------------------------------------------------------------
  // A chat overrides the computer default. Older programs keep their own per-chat protocol.

  const planNow = () => connect.entry(App.agentChat?.pick?.())?.plan;
  // Only where a question could come at all. Not known yet: in a folder there is always one, for pages of the web.
  const wouldAsk = (id, access, plan = planNow()) => Boolean(deviceOf(id)?.auto) && (lane(id).fullAuto != null || access === "folder" || (access === "own" && lane(id).commands?.[plan]?.own === "asks"));
  // As it was last switched for a new chat. Until then it is on in a folder, but only where the person gave the AI the
  // whole computer: a command it runs unasked reaches as far.
  const startsAuto = (id, { access, auto }) => wouldAsk(id, access) && (auto ?? (access === "folder" && lane(id).most === "all"));
  const autoWords = plan => plan === "auto"
    ? t("The selected model runs commands and opens pages without asking. Commands can also reach files outside the folder.")
    : t("{provider} runs commands and opens pages without asking. Commands can also reach files outside the folder.", { provider: connect.PROVIDERS[plan]?.name || "Claude" });

  // Resolves to "" once it is so, else to why not in words; null where the person took the approval back.
  async function setAuto(on, { device, chat } = place() || {}) {
    if (!device) return null;
    if (!chat) {
      if (lane(device).fullAuto != null && once?.device !== device) once = { device, level: level(device), chat: "" };
      if (apiece && once?.device !== device) once = { device, along: true, level: { ...OWN }, chat: "" };
      const now = level(device), { auto, follow_auto, ...rest } = once?.device === device ? once.level : now;
      if (once?.device === device) { Object.assign(once, { level: { ...rest, auto: on }, switched: true }); drafted(device); }
      else remember(device, { ...rest, auto: on });
      connect.changed();
      return "";
    }
    if (on && !(await ready(device))) return null;
    try {
      const data = await connect.ask(device, "PATCH", `/chats/${connect.chat(chat).chat}/auto`, { on }, { sign: on });
      const now = connect.learn(chat, data?.project), pick = picks.get(chat);
      if (pick) picks.set(chat, { ...pick, auto: now?.auto, auto_off: now?.auto_off, follow_auto: now?.follow_auto });
      connect.changed();
      return "";
    } catch (error) {
      if (error?.name === "AbortError") return null;
      return elsewhere(error?.code, device)?.[1] || unproven(device, error?.code)
        || (error?.code === "device_offline" ? t("{computer} isn’t reachable.", { computer: computer(device) }) : t("Full auto couldn’t be changed. Try again."));
    }
  }
  // From the menu: what went wrong has no other place there.
  async function switchAuto(on, { say = false } = {}) {
    const here = place();
    const wrong = await setAuto(on, here || undefined);
    if (wrong) App.toast?.({ message: wrong, tone: "error" });
    else if (say && on && wrong === "") App.toast?.({ message: autoWords(planNow()) });
  }
  // On a question, by the button that answers it with this. The next words that say what holds now are the chat's own.
  async function autoAt(device, chat, plan) {
    const wrong = await setAuto(true, { device, chat });
    if (wrong === "") App.toast?.({ message: autoWords(plan ?? planNow()), action: { label: t("Undo"), onAction: () => setAuto(false, { device, chat }).then(words => { if (words) App.toast?.({ message: words, tone: "error" }); }) } });
    return wrong;
  }

  // --- A copy of its own ------------------------------------------------------
  // Only a competing writer in the same folder calls for a copy. The person
  // can still choose the original for a chat that needs its running programs.

  const placed = here => here && level(here.device, here.chat);
  const inFolder = now => Boolean(now?.id) && now.access !== "own";
  const canCopy = (id, chat) => Boolean(deviceOf(id)?.copies) && inFolder(level(id, chat));
  // What was chosen for a new chat stands under its computer until its first message goes out.
  const keys = (id, chat) => (!chat ? [id] : begins.get(chat) === "new" ? [chat, id] : [chat]);
  // That choice was made with a folder open. In another project it says nothing, and waits until that folder is back.
  const meant = new Map();
  const fits = (id, folder = level(id).id) => !meant.get(id) || meant.get(id) === folder;
  const chosen = (set, id, chat) => keys(id, chat).some(key => set.has(key) && (key !== id || fits(id)));
  const apart = (id, chat) => connect.project(chat)?.copy === true || (canCopy(id, chat) && chosen(copies, id, chat));
  // What was chosen in another folder is over once something is chosen in this one: its branches are others.
  const anew = ({ device, chat }) => { if (!chat && !fits(device)) { copies.delete(device); bases.delete(device); staying().delete(device); } };
  function setCopy(on, here = place()) {
    if (!here) return;
    anew(here);
    for (const key of keys(here.device, here.chat)) {
      if (on === true) copies.add(key);
      else copies.delete(key);
      if (on !== true) bases.delete(key);
      stays(key, on === false);
    }
    if (!here.chat) { said.add(here.device); mean(here.device); }
    // Chosen anew over the words of a refused message: what that one kept (back) is over.
    if (!here.chat && !on) begins.forEach((state, chat) => { if (state === "new" && connect.chat(chat)?.device === here.device) copies.delete(chat); });
    connect.changed();
  }
  function staying() {
    if (!directRead) try { directRead = true; JSON.parse(localStorage.getItem(DIRECT_KEY) || "[]").forEach(id => direct.add(id)); } catch (_) { /* no storage */ }
    return direct;
  }
  function stays(chat, on = true) {
    if (on) staying().add(chat);
    else staying().delete(chat);
    const kept = [...direct].filter(id => connect.chat(id) && !connect.isTemporary(id)).slice(-50);
    try { localStorage.setItem(DIRECT_KEY, JSON.stringify(kept)); } catch (_) { /* this page remembers it */ }
  }

  // Where a new chat works in its folder: "auto" leaves it to the computer, which gives it a worktree only beside another writer.
  const setWork = (mode, here) => setCopy(mode === "auto" ? null : mode === "apart", here);
  function setBase(name, here = place()) {
    if (!here) return;
    anew(here);
    for (const key of keys(here.device, here.chat)) if (name) bases.set(key, name); else bases.delete(key);
    if (!here.chat) { said.add(here.device); mean(here.device); }
    connect.changed();
  }
  function mean(id, folder = level(id).id) {
    if (folder) meant.set(id, folder); else meant.delete(id);
    drafted(id);
  }
  // What was chosen for a new chat outlives a reload of this tab, as its words do: how it works, with which branch and in which folder.
  function drafted(id) {
    try {
      const all = JSON.parse(sessionStorage.getItem(WORK_KEY) || "{}");
      let mode = copies.has(id) ? "apart" : staying().has(id) ? "project" : "";
      const now = once?.device === id && !once.chat && !once.along && !("until" in once) && (once.level.access === "folder" || once.switched) ? once.level : null;
      // Chosen in another folder it says nothing about this one.
      if (mode && now && !fits(id, now.id)) mode = "";
      if (mode || now) all[id] = { mode, base: mode && bases.get(id) || "", folder: now?.id || meant.get(id) || "", ...(now ? { once: now.name || "", ...(now.access !== "folder" ? { access: now.access } : {}), ...(once.switched ? { auto: now.auto === true } : {}) } : {}) }; else delete all[id];
      sessionStorage.setItem(WORK_KEY, JSON.stringify(all));
    } catch (_) { /* this page remembers it */ }
  }
  function redraft() {
    try {
      for (const [id, { mode, base, folder, once: name, auto, access = "folder" }] of Object.entries(JSON.parse(sessionStorage.getItem(WORK_KEY) || "{}"))) {
        if (mode) said.add(id);
        if (typeof folder === "string" && folder) meant.set(id, folder);
        if (typeof name === "string" && typeof folder === "string" && ORDER.includes(access) && (folder || access !== "folder")) {
          once = { device: id, level: { access, id: folder, name, auto }, switched: typeof auto === "boolean", chat: "" };
        }
        if (mode === "project") staying().add(id);
        else if (mode) { copies.add(id); if (typeof base === "string" && base) bases.set(id, base); }
      }
    } catch (_) { /* no storage, or nothing that can be read */ }
  }
  redraft();
  const baseOf = (id, chat) => keys(id, chat).filter(key => key !== id || fits(id)).map(key => bases.get(key)).find(Boolean) || "";
  // What goes with a message that is to have a copy: `ownCopy` as it was when the person wrote it.
  const asCopy = own => (own ? { own_copy: true, ...(typeof own === "string" ? { base: own } : {}) } : {});

  // Asked while the menu is open. `undefined` until it is known, null for a folder without Git: its chats get a copy.
  async function askBranches(id, folder) {
    const key = `${id}/${folder}`, had = branches.get(key);
    if (!deviceOf(id)?.worktrees || !folder || !allowed(id) || (had && Date.now() - had.at < 20_000)) return;
    const asked = { at: Date.now(), found: had?.found, failed: false };
    branches.set(key, asked);
    try {
      const { branches: raw } = await connect.ask(id, "POST", `/access/folders/${folder}/branches`, {}, { sign: true });
      const name = value => typeof value === "string" && value.length > 0 && value.length <= 200;
      asked.found = raw && Array.isArray(raw.names) ? { current: name(raw.current) ? raw.current : "", first: name(raw.first) ? raw.first : name(raw.current) ? raw.current : "", names: raw.names.filter(name).slice(0, 1000) } : null;
    } catch (_) { asked.failed = true; }
    if (branches.get(key) === asked) connect.changed();
  }
  function workOf(id, chat, now) {
    if (!deviceOf(id)?.worktrees || !inFolder(now) || (chat && !begins.has(chat)) || App.chatProjects?.[chat ? "handsOut" : "leads"]?.(chat)) return null;
    const { found, failed = false } = branches.get(`${id}/${now.id}`) || {}, base = baseOf(id, chat);
    return { mode: chosen(copies, id, chat) ? "apart" : chosen(staying(), id, chat) ? "project" : "auto", branches: found, base: found ? base : "", ...(failed && !found ? { failed, wish: base } : {}) };
  }

  // Only the computer sees all writers when two tabs send together.
  function autoWorkspace(id, chat, project) {
    return Boolean(deviceOf(id)?.autoWorkspace && inFolder(project) && !connect.project(chat)?.copy
      && !chosen(copies, id, chat) && !chosen(staying(), id, chat));
  }
  function ownCopy(id, chat, project) {
    return Boolean(deviceOf(id)?.copies && inFolder(project) && chosen(copies, id, chat)) && ((deviceOf(id).worktrees && baseOf(id, chat)) || true);
  }

  const nameOf = own => (own.access === "own" ? t("No folder") : own.access === "all" ? t("Whole computer") : own.name || t("Your folders"));
  const wordsOf = (id, chat) => { const name = nameOf(level(id, chat)); return !apart(id, chat) ? name : t(connect.project(chat)?.tree || (!connect.project(chat)?.copy && deviceOf(id)?.worktrees && branches.get(`${id}/${level(id, chat).id}`)?.found !== null) ? "{folder} · worktree" : "{folder} · copy", { folder: name }); };
  const computer = id => connect.deviceName(id);

  // `folder`: the one of the list, for "folder".
  // `only`: it holds for this chat and is no wish for the next new ones.
  async function choose(access, folder = null, id = place()?.device, { only = false } = {}) {
    if (!id) return;
    const here = place();
    const chat = here?.device === id ? here.chat : "";
    // A folder says nothing about whether the next new chat asks, only the switch does.
    const switched = !chat && once?.device === id && once.switched === true, auto = switched ? once.level.auto : remembered()[id]?.auto;
    if (!chat) { once = null; apiece = false; bases.delete(id); }
    const has = chat ? connect.project(chat) || OWN : null;
    const next = { access, id: folder?.id || "", name: folder?.name || "" };
    if (access !== "folder" && has) Object.assign(next, { id: has.id, name: has.name });
    if (!only && finds(id) && access === "folder") {
      // A one-off choice, including the new chat opened from another chat's menu.
      if (!has || next.id !== has.id) once = { device: id, level: { ...next, auto }, ...(switched ? { switched } : {}), chat: "" };
    } else if (!only) remember(id, { ...(access === "folder" ? next : { ...OWN, access }), ...(lane(id).fullAuto == null ? { auto } : {}) });
    if (switched && !only) once = { device: id, level: { ...next, auto }, switched, chat: "" };
    // Another folder keeps how the chat is to work, but its branches are others.
    if (!chat) mean(id, next.id);
    if (has?.auto) next.auto = true;
    if (has?.auto_off) next.auto_off = true;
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
    const { access, id, name, auto } = connect.project(chat) || OWN;
    const attached = access === "folder" || (device && access === "all" && id && finds(device));
    once = device ? { device, level: { ...(attached ? { access, id, name } : { ...OWN, access }), ...(access === "folder" ? { auto: auto === true } : {}) }, chat: "" } : null;
    if (device) drafted(device);
    connect.changed();
  }
  // A first message that waited comes back into the field (connect-outbox.js), and with it where and how it was to work.
  function again(device, { project, own_copy: copy, base, auto_workspace: auto }) {
    if (!project || !able(device)) return;
    const { access, id = "" } = project;
    once = { device, level: { access, id, name: lane(device).folders.find(item => item.id === id)?.name || "", auto: project.auto === true }, switched: true, chat: "" };
    setWork(copy ? "apart" : auto || !id ? "auto" : "project", { device, chat: "" });
    setBase((copy && base) || "", { device, chat: "" });
  }

  // A new chat of a project works where its last one on a computer does; null: it is in no project any more
  // (chat-projects.js).
  function along(chat) {
    apiece = Boolean(chat);
    if (chat && connect.project(chat)) {
      like(chat);
      // Only the place is the project's. Whether a new chat asks stays as it was picked.
      Object.assign(once, { along: true, level: { ...once.level, auto: remembered()[once.device]?.auto } });
      return;
    }
    if (once?.along && !once.chat) once = null;
    connect.changed();
  }
  // A new project has no prior folder. Approved computers can locate one.
  function blank() {
    once = null;
    apiece = true;
    connect.changed();
  }
  // The same in a folder the page of a project is about (connect-folders.js start).
  function inside(device, { id, name, located }) {
    apiece = true;
    const access = located && finds(device) ? "all" : "folder";
    once = { device, along: true, level: { access, id, name, auto: remembered()[device]?.auto }, chat: "" };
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
    if (now.access === "own" && !now.auto && !now.follow_auto && !keyed(id)) return null;
    const say = (message, action, label) => ({ message, action, label });
    if (rank(now.access) > rank(own.most)) return say(t("This chat may no longer work there. Choose its access again."), "access", "Choose access");
    if (now.access !== "own" && now.id && own.folders.some(item => item.id === now.id && item.gone)) {
      return say(t("The folder “{folder}” is no longer there.", { folder: now.name }), "access", "Choose access");
    }
    if (!allowed(id)) return say(t("Allow this device on {computer} once.", { computer: computer(id) }), "approve", own.key.state === "waiting" ? "Show code" : "Allow");
    return null;
  }

  // Without the approval: a new chat gets a folder of its own. One that has
  // worked in the user's files takes nothing unsigned on any level, so what
  // stands in the field moves to a new chat.
  function without(id) {
    // Without the approval everything that needs one is asked about.
    once = null;
    if (!keyed(id)) { remember(id, OWN); return choose("own", null, id); }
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

  const messageLevel = ({ id, access, auto, follow_auto }) => ({ id, access, ...(follow_auto ? { follow_auto: true } : typeof auto === "boolean" ? { auto } : {}) });

  // For the body of POST /agent; undefined where the program knows no levels.
  async function forMessage(id, chat = "") {
    if (!able(id)) return undefined;
    if (lane(id).status !== "ready") await refresh(id, { force: true });
    return messageLevel(level(id, chat));
  }

  // The same as far as it is known without asking (connect-outbox.js).
  function known(id, chat) {
    return able(id) && (!chat || picks.has(chat) || connect.project(chat)) ? messageLevel(level(id, chat)) : undefined;
  }
  // The first message of a new chat waits (connect-outbox.js) and has taken along what was chosen for it: what is
  // chosen from here on is for the next new chat. A level for once holds until another conversation is on the page.
  function waits(id) {
    copies.delete(id);
    bases.delete(id);
    direct.delete(id);
    if (once?.device === id) once.until = App.runRegistry?.intent();
    forgets(id);
    connect.changed();
  }
  const forgets = id => { said.delete(id); meant.delete(id); drafted(id); };
  // It goes out in this chat now, and takes nothing of the next one's.
  function follows(chat, copy) {
    begins.set(chat, "sent");
    if (copy) copies.add(chat);
  }

  // On its way. Not taken, the message keeps its level for the next try: a
  // chat that has not begun yet knows none of its own.
  function going(id, chat, project, copy = false, base = "") {
    // An explicit copy must stay a copy on retry.
    if (copy) copies.add(chat);
    if (copy && base) bases.set(chat, base);
    lane(id).checked = "";
    const has = connect.project(chat);
    // What was chosen for a new chat is this one's now.
    if (begins.get(chat) === "new" || (!has && !begins.has(chat))) {
      begins.set(chat, "sent");
      if (once?.device === id) { once.chat = chat; drafted(id); }
      if (fits(id, project.id)) {
        if (copies.delete(id)) copies.add(chat);
        bases.delete(id);
        if (direct.delete(id)) stays(chat);
        forgets(id);
      }
    }
    if (has?.access === project.access && has.id === project.id && has.auto === project.auto && has.follow_auto === project.follow_auto) return;
    picks.set(chat, { ...project, name: lane(id).folders.find(item => item.id === project.id)?.name || "" });
  }

  // Refused: a chat that did not begin leaves its choice to the next new one, for its words are often sent as
  // that. It keeps it as well: sent again, it never works in the project unasked. What the person chose for
  // the next one meanwhile stands.
  function back(id, chat) {
    if (begins.get(chat) !== "sent") return;
    begins.set(chat, "new");
    if (said.has(id)) return;
    if (copies.has(chat)) copies.add(id);
    if (bases.has(chat)) bases.set(id, bases.get(chat));
    if (direct.has(chat)) direct.add(id);
    mean(id, connect.project(chat)?.id || picks.get(chat)?.id || "");
  }

  // A fast folder selection can reach this page before the acceptance of the original request.
  function sent(id, chat, project) {
    const name = lane(id).folders.find(item => item.id === project.id)?.name || connect.project(chat)?.name || "";
    const arrived = connect.project(chat);
    if (!(project.access === "all" && !project.id && arrived?.access === "all" && arrived.id)) {
      connect.learn(chat, { ...project, name, copy: arrived?.copy, auto_off: project.auto === false || arrived?.auto_off });
    }
    if (once?.chat === chat) once = null;
    begins.delete(chat);
    bases.delete(chat);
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
  // first question may be far from the computer. Gone for good once this
  // browser asked there or it stood there on a few days. While the question
  // waits at the computer, this is the way back to its number.
  function ahead(id) {
    if (!deviceOf(id)?.online || !unallowed(id) || !lane(id).key.id) return null;
    const key = `${AHEAD_KEY}:${connect.user()}:${id}`;
    if (lane(id).key.state === "waiting") {
      try { localStorage.setItem(key, Array(AHEAD_DAYS).fill("-").join(" ")); } catch (_) { /* no storage: it never stands there */ }
      return { message: t("Allow this device on {computer} once.", { computer: computer(id) }), action: "approve-ahead", label: "Show code" };
    }
    try {
      const days = (localStorage.getItem(key) || "").split(" ").filter(Boolean), today = new Date().toDateString().replaceAll(" ", "-");
      if (!days.includes(today)) {
        if (days.length >= AHEAD_DAYS) return null;
        localStorage.setItem(key, [...days, today].join(" "));
      }
    } catch (_) { return null; }
    return { message: connect.handheld() ? "Approve steps from your phone:" : "Approve steps from here:", action: "approve-ahead", label: "Allow this device" };
  }
  function approveAhead() {
    const here = place();
    if (here) App.connectApprove?.open(here.device);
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

  // OpenAI's Fast for every ChatGPT chat there (connect/fast.mjs): from the model picker and from Settings.
  async function hurry(id, on) {
    const own = lane(id);
    // Only a computer that knows its browsers wants to hear it from one of them.
    if (on && own.devices.length && !await ready(id)) return;
    // An answer on its way would bring back what held before.
    await own.loading;
    const before = own.fast;
    own.fast = on;
    connect.changed();
    try {
      await connect.ask(id, "POST", "/fast", { on }, { sign: on && own.key.state === "allowed" });
    } catch (error) {
      own.fast = before;
      connect.changed();
      if (error?.name === "AbortError") return;
      const where = { computer: computer(id) };
      App.toast?.({ tone: "error", message: unproven(id, error?.code) || (error?.code === "disk_full" ? t("{computer} couldn’t save this, because it has no storage space left.", where)
        : t("{computer} didn’t answer. Try again.", where)) });
    }
    await refresh(id, { force: true });
  }

  // Why the computer did not take an answer to one of its questions.
  function refused(id, code) {
    const where = { computer: computer(id) };
    if (["device_unknown", "proof_required"].includes(code)) {
      refresh(id, { force: true });
      return t("Allow this device on {computer} first.", where);
    }
    if (code === "proof_expired") return t("Set the time on this device and on {computer} to automatic, then try again.", where);
    if (code === "hold_changed") return t("{computer} is asking something else than what stands here. Open this chat again and look.", where);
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
    const choice = ["access", "Choose access"], folder = ["access", "Choose a folder"];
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
      project_fixed: ["This chat stays in its folder", t("Start a new chat for another folder."), [...again, choice]],
      folder_unknown: ["The folder is no longer in your list", t("Choose it again on {computer}.", { computer: where }), [folder]],
      folder_gone: ["The folder is no longer there", t("It was moved, renamed or deleted on {computer}. Another folder starts a new chat.", { computer: where }), [folder, ...again]],
      file_changed: ["An attachment arrived changed", t("Attach it again and send your message once more."), []],
      device_unknown: ["This device isn’t allowed yet", t("Allow it on {computer} once. Then send your message again.", { computer: where }), [["approve", "Allow"]]],
      proof_expired: ["The clocks don’t match", t("Set the time on this device and on {computer} to automatic, then try again.", { computer: where }), again],
    };
    const [title, body, actions] = cards[code === "proof_required" ? "device_unknown" : code] || elsewhere(code, device) || [];
    return title ? { title, tone: "partial", body, actions } : null;
  }

  // --- Where it works -------------------------------------------------------------

  // What the open question at the computer is waiting for, or why there is none.
  function waiting(id, what) {
    const own = lane(id);
    if (own.trouble && !own.asking) return own.trouble;
    if (own.asking !== what) return "";
    return what === "folder" ? t("The window is open on {computer}.", { computer: computer(id) }) : t("Confirm it on {computer}.", { computer: computer(id) });
  }

  // Nobody has said there yet how far the AI may go. The computer does not
  // tell whether its window for that still stands open.
  const undecided = id => t(lane(id).asking === "access" ? "A question is waiting for you on {computer}." : "Choose on {computer} what the AI may work with.", { computer: computer(id) });

  // {device, chat, own, now, granted, copy, auto} of the next message, for the menu (connect-place.js); null outside the
  // user's own plans. `copy`: whether it works in a copy, or null where that is not to be chosen; `auto` the same of Full auto.
  function here() {
    const at = place();
    if (!at) return null;
    const { device, chat } = at, own = lane(device);
    refresh(device);
    const has = chat ? connect.project(chat) : null, now = placed(at);
    return { device, chat, own, now, has, granted: rank(own.most),
      copy: deviceOf(device)?.copies && !deviceOf(device).autoWorkspace && now.access === "folder" && !has?.copy
        && !(chat ? App.chatProjects?.handsOut?.(chat) : App.chatProjects?.leads?.()) ? Boolean(ownCopy(device, chat, now)) : null,
      work: workOf(device, chat, now),
      auto: wouldAsk(device, now.access) || now.auto ? Boolean(now.auto || now.follow_auto) : null,
      autoNote: autoWords(planNow()) };
  }

  // Only for a program that cannot switch off Full auto on the whole computer.
  function tucked(id, now) {
    return lane(id).fullAuto == null && now.access === "all" && finds(id);
  }

  // Where the next message works, in words. `open`: a new chat that has no folder yet, an invitation. `tucked`: said in
  // the (+) menu alone.
  function shown() {
    const at = place();
    if (!at) return null;
    const { device, chat } = at, now = placed(at);
    // Not known yet: no word that the next moment takes back.
    if (chat ? !picks.has(chat) && !connect.project(chat) : !["ready", "failed"].includes(lane(device).status) && !remembered()[device]) return null;
    // Nor a button that goes again as soon as the computer has said that it finds the folder.
    if (now.access === "all" && deviceOf(device)?.online && ["idle", "loading"].includes(lane(device).status)) return null;
    const words = wordsOf(device, chat), folder = now.access !== "own" && now.name ? now.id : "";
    const open = now.access === "own" && !chat;
    const hidden = tucked(device, now);
    return { device, folder, open, tucked: hidden, sign: apart(device, chat) ? "copy" : now.access === "all" ? "all" : "folder",
      words: hidden ? nameOf(now) : open ? t("Choose a folder") : folder && now.access === "all" ? `${now.name} · ${words}` : words };
  }

  // Where a folder lies, only where two of them have the same name.
  const placeOf = (folders, { name, place, id }) => (folders.some(other => other.id !== id && other.name.toLowerCase() === name.toLowerCase()) ? place : "");

  // The three ways a new chat can work in its folder. Without Git, or before that is known, one of its own is a copy.
  const WAYS = ({ branches }) => [
    { mode: "auto", name: "Choose automatically" },
    { mode: "project", name: "In the project folder" },
    { mode: "apart", name: branches !== null ? "In a worktree of its own" : "In a copy of its own" },
  ];

  // What a new worktree can begin with, what it begins with by itself first.
  const starts = ({ branches: { first, current, names } }) => [...new Set([first, current, ...names])].filter(Boolean);

  // The same in the iPhone app's own menus (native-chat.js). They close with
  // the pick, so what the computer waits for is said beside it.
  function nativeRow() {
    const at = here();
    if (!at) return null;
    const { device: id, chat, own, now, has, granted, copy, auto, work } = at;
    if (work) void askBranches(id, now.id);
    const tell = async (what, wanted) => {
      await askThere(id, what, wanted);
      const words = waiting(id, what);
      if (words) App.toast?.({ message: words });
    };
    const folders = granted < 1 ? [] : own.folders.map(folder => ({ title: folder.name, identity: ["access", folder.id], detail: folder.gone ? t("No longer there") : placeOf(own.folders, folder),
      disabled: folder.gone, checked: now.access === "folder" && now.id === folder.id, run: () => choose("folder", folder) }));
    const level = (name, access) => ({ title: t(name), identity: ["access", access], checked: now.access === access,
      ...(rank(access) > Math.max(0, granted) ? { detail: t("Confirm it on {computer}.", { computer: computer(id) }), run: () => tell("access", access) } : { run: () => choose(access) }) });
    const switches = [...(copy === null ? [] : [{ title: t("In a copy of its own"), identity: ["access", "copy"], checked: copy, run: () => setCopy(!copy) }]),
      ...(auto === null ? [] : [{ title: t("Full auto"), identity: ["access", "auto"], checked: auto, run: () => switchAuto(!auto, { say: true }) }])];
    const ways = !work ? [] : [...WAYS(work).map(({ mode, name }) => ({ title: t(name), identity: ["access", "work", mode], checked: work.mode === mode, run: () => setWork(mode) })),
      ...(work.mode === "apart" && work.branches && starts(work).length > 1 ? [{ title: t("Begins with {branch}", { branch: work.base || work.branches.first }), identity: ["access", "base"], children: starts(work).slice(0, 200)
        .map(name => ({ title: name, identity: ["access", "base", name], checked: name === (work.base || work.branches.first), run: () => setBase(name) })) }] : [])];
    const said = shown();
    return { title: t("Folder"), symbol: "folder", detail: said?.words, children: [
      ...(chat && own.folders.some(folder => folder.id !== has?.id) && folders.length ? [{ title: t("Another folder starts a new chat."), disabled: true }] : []), ...folders,
      granted < 1 ? { title: t("Choose a folder"), identity: ["access", "folder"], detail: t("Confirm it on {computer}.", { computer: computer(id) }), run: () => tell("access", "folder") }
        : { title: t("You choose new folders on {computer}.", { computer: computer(id) }), disabled: true },
      { section: true, children: [level("No folder", "own"), level("Whole computer", "all")] },
      ...(ways.length ? [{ section: true, children: ways }] : []),
      ...(switches.length ? [{ section: true, children: switches }] : [])] };
  }

  // The button that says it and opens the menu. Before the first message it is a choice and stands at the field; a chat
  // stays where it began, so there it stands over the chat. On a phone the field belongs to the words: it stands in the
  // head from the start, on the page of a new project in the bar of that page.
  const phone = window.matchMedia?.("(max-width: 640px)");
  function home(chat, choice) {
    const header = document.querySelector(".app-mobile-header"), small = phone?.matches === true;
    header?.classList.toggle("has-place", Boolean(chat));
    header?.classList.toggle("has-choice", small && choice);
    if (!small) return document.querySelector(chat ? ".app-top-actions" : ".composer-lead");
    return (!chat && document.body.classList.contains("is-project-new") && document.getElementById("projectPagePlace")) || header;
  }
  // The row in the (+) menu, for as long as there is no button.
  function entry(words) {
    const row = document.getElementById("attachPlaceOption");
    document.querySelector(".chat-input-container")?.classList.toggle("has-tucked-place", Boolean(words));
    if (!row) return;
    row.hidden = !words;
    const value = row.querySelector(".attach-menu-value > span");
    if (words && value.textContent !== words) value.textContent = words;
  }
  // What opens the menu: the button, or (+) while the choice is a row in there.
  const door = () => document.getElementById("composerAccess") || (shown()?.tucked ? document.getElementById("attachTrigger") : null);
  function chip() {
    let button = document.getElementById("composerAccess");
    // In a project the place is the project's, and there is nothing to choose.
    const at = shown(), chat = at && place().chat, works = !chat && App.chatProjects?.fixes() ? null : at, now = works?.tucked ? null : works, stand = home(now && chat, Boolean(now && !chat));
    entry(works?.tucked ? works.words : "");
    document.querySelector(".chat-input-container")?.classList.toggle("has-access-picker",
      Boolean(now && stand?.matches(".composer-lead")));
    App.composerStarters?.inFolder(Boolean(works?.folder));
    if (!now || !stand) {
      // Its menu goes with it, and the keyboard goes on where the choice is now.
      const held = button && works?.tucked && [button, document.getElementById("connectPlaceMenu")].some(node => node?.contains(document.activeElement));
      if (button?.getAttribute("aria-expanded") === "true") App.connectPlace?.close();
      button?.remove();
      if (held) document.getElementById("attachTrigger")?.focus({ preventScroll: true });
      return;
    }
    if (!button) {
      button = given(el("button", "composer-access"));
      Object.assign(button, { type: "button", id: "composerAccess" });
      button.setAttribute("aria-haspopup", "dialog");
      button.setAttribute("aria-expanded", "false");
      const arrow = el("span", "chevron");
      arrow.setAttribute("aria-hidden", "true");
      button.append(el("span", "composer-access-mark"), el("span", "composer-access-name"), arrow);
      button.addEventListener("click", () => App.connectPlace?.toggle(button));
    }
    const [mark, name] = button.children;
    const { sign, device, folder, words, open } = now;
    if (mark.dataset.level !== sign) {
      mark.dataset.level = sign;
      App.connectFolders?.decorate?.(mark, "", "");
      mark.innerHTML = ICONS[sign];
    }
    if (button.parentElement !== stand) { if (stand.matches(".app-top-actions")) stand.prepend(button); else stand.append(button); }
    App.connectFolders?.decorate?.(mark, device, folder);
    button.classList.toggle("is-open-choice", open);
    if (name.textContent !== words) name.textContent = words;
    const said = open ? words : `${t("Chat works in")}: ${words}`;
    if (button.getAttribute("aria-label") !== said) { button.setAttribute("aria-label", said); button.title = said; }
  }

  // What to type at a computer that shows no windows: always this page's own words, with the program where it was installed.
  function line(id, what) {
    return connect.systemOf(deviceOf(id)?.platform) === "windows" ? `& "$HOME\\.consens\\bin\\consens-connect.cmd" ${what}` : `~/.consens/bin/consens-connect ${what}`; // i18n-ignore
  }

  function open() {
    App.composer?.expand?.();
    App.connectPlace?.open(door());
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
  function card(hold, { shell, status, actions, button, decide, provider, device = place()?.device, elsewhere = false }) {
    const { access } = hold;
    const { card: node, body, alert, title } = shell(`agent-ask-card is-plain is-permission is-${access.kind}`, ICONS[access.kind]);
    alert.prepend(given(el("span", "permission-source", "consens")));
    given(title).append(...(access.once ? [t("Apply these changes to the project?")] : access.setup ? [t("May this project’s setup command run in the new worktree?")] : access.kind === "cloud" ? [t("May {provider} use your cloud computer?", { provider })] : access.kind === "computer" ? [t("May the AI use this computer itself?")] : access.kind === "network" ? around(access.whole ? "May the project load from the web, starting with {host}?" : access.loads ? "May the page {provider} has open load from {host}?" : access.page ? "May {provider} read pages from {host}?" : "May {provider} reach {host} with a command?", { provider, host: access.host })
      : [t(access.stays ? "May {provider} start this and leave it running?" : access.outside ? "May {provider} run this command outside the folder?" : "May {provider} run this command?", { provider })]));
    if (access.kind === "network") body.append(el("p", "agent-hold-note", access.whole
      ? "This lets the project load content from other websites in this chat."
      : "A request to this address can send data from your computer."));
    if (access.why) alert.append(given(el("p", "agent-ask-request", access.why)));
    if (access.command) {
      if (!access.setup && !access.stays) body.append(el("p", "agent-hold-note", access.once
        ? "This changes the shared project and needs your approval each time."
        : "This command can run with your permissions and reach files outside the folder."));
      const box = el("figure", "agent-hold-evidence");
      const words = given(el("pre", "agent-hold-evidence-text", visible(access.command)));
      words.tabIndex = 0;
      words.setAttribute("role", "region");
      words.setAttribute("aria-label", t("Command"));
      box.append(words);
      if (access.folder && !access.outside) box.append(given(el("figcaption", "agent-hold-where", t("In the folder {folder}", { folder: visible(access.folder) }))));
      body.append(box);
    }
    // What would go there, in full: the order is all the cloud computer gets to know.
    if (access.kind === "cloud") {
      const order = el("details", "agent-hold-order"), summary = el("summary", "");
      const arrow = el("span", "chevron");
      arrow.setAttribute("aria-hidden", "true");
      summary.append(given(el("span", "", access.title)), arrow);
      order.append(summary, given(el("p", "", visible(access.task))));
      body.append(order, el("p", "agent-hold-note", "It works at consens, apart from your own computer, and uses your daily allowance."));
    }
    if (access.kind === "computer") {
      body.append(el("p", "agent-ask-request", "It then sees the screen, clicks and types in your programs, as you would. It types no passwords and waits while you use the mouse."),
        el("p", "agent-hold-note", "Your choice counts for all chats on this computer. You can change it in Settings under Connections."));
    }
    const no = button(access.setup ? "Go on without it" : "Don’t allow", "text-link agent-hold-deny", () => decide("deny"));
    const yes = button(access.setup ? "Run it" : ["network", "cloud"].includes(access.kind) ? (elsewhere ? "Allow for this task" : "Allow for this chat") : access.kind === "computer" ? "Allow" : "Allow once", "btn agent-hold-continue", () => decide(access.whole ? "always" : "continue"));
    // What goes on after the answer is asked about each time.
    if (access.stays) body.append(el("p", "agent-ask-request", "It runs without the usual limits until you stop it."));
    // One quiet choice beside yes and no: everything from here on, or where that cannot be had, this command.
    if (access.setup) body.append(el("p", "agent-hold-note", "It stands in the project and prepares each new worktree, for example by installing packages. The AI begins without it as well."));
    if (hold.auto && !access.setup && !access.once) body.append(el("p", "agent-hold-note",
      "Full auto skips future command and address prompts until you turn it off at the folder button."));
    const always = access.setup ? button("Always run it in this project", "text-link agent-hold-always", () => decide("always")) : hold.auto && !access.once ? button(elsewhere ? "Turn on Full auto for this task" : "Turn on Full auto for this chat", "text-link agent-hold-always", () => decide("auto")) : access.kind === "command" && !access.stays && !access.once
      ? button(elsewhere ? "Always allow this command in this task" : "Always allow this command in this chat", "text-link agent-hold-always", () => decide("always")) : null;
    if (hold.proof && device) body.append(unprovenNote(device));
    body.append(status(), App.seenOrder(actions(no, always, yes), "(max-width: 640px)"));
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

  const unreached = (device, error) => (error?.code === "device_offline" ? t("{computer} isn’t reachable.", { computer: computer(device) }) : t("That didn’t work. Try again."));

  // `turn`: a saved answer, of a chat on the user's computer or one that worked in the workspace.
  function changes(body, turn) {
    results(body, turn);
    App.connectMore?.under(body, turn); // below its files
  }
  function results(body, turn) {
    App.connectProjects?.under(body, turn);
    App.browserPages?.under(body, turn);
    App.simulatorPages?.under(body, turn);
    if (body?._logins || turn?.agent_activity?.some(step => step.login)) App.connectLogin?.under(body, turn);
    // From here on the computer alone says it: a copy can be discarded in another window, too.
    if (turn?.status === "completed" && connect.project(turn.plan_chat)?.copy) copies.delete(turn.plan_chat);
    if (!body || !App.changedFiles) return;
    body._changesOf = turn;
    if (body._order || turn?.tasks || App.chatProjects?.handsOut?.(turn?.plan_chat)) {
      if (App.later?.ready("tasks") === false) App.later.load("tasks", { quiet: true }).then(there => { if (there && body._changesOf === turn) App.orderTasks.under(body, turn); });
      else App.orderTasks?.under(body, turn);
    }
    if (!turn?.changes || turn.status === "pending" || App.connectPanel?.separate?.(turn)) { App.changedFiles.draw(body, null); return; }
    // What the reviewers say about its files, with the same words as in the panel.
    const notes = App.connectGit?.of(turn);
    if (!notes && turn.agent_review?.audit?.process?.some(one => one.file) && App.later?.ready("connect-git") === false)
      App.later.load("connect-git", { quiet: true }).then(there => { if (there && body._changesOf === turn) changes(body, turn); });
    App.changedFiles.draw(body, { turn, files: turn.changes.files, notes });
  }

  // --- Wiring -----------------------------------------------------------------------------

  // Logging out takes this browser off the computers' lists, as far as they
  // can be reached, and its key with it (firebase.js performLogout).
  async function leave() {
    const uid = connect.user();
    App.planOffer?.forgetSetup?.();
    const mine = [...lanes].filter(([id, own]) => own.key.id && own.key.state !== "unknown" && deviceOf(id)?.online);
    await Promise.allSettled(mine.map(([id, own]) => connect.ask(id, "DELETE", `/access/devices/${own.key.id}`)));
    try { localStorage.removeItem(PICK_KEY); localStorage.removeItem(DIRECT_KEY); sessionStorage.removeItem(WORK_KEY); localStorage.removeItem("consensio.planProject.v1"); localStorage.removeItem("consensio.planLeft.v1"); } catch (_) { /* no storage */ }
    if (uid) await App.connectKey.forget(uid);
  }

  connect.subscribe(change => {
    if (change?.account) {
      clearTimeout(timer);
      lanes.clear();
      picks.clear();
      copies.clear();
      bases.clear();
      meant.clear();
      branches.clear();
      said.clear();
      direct.clear();
      begins.clear();
      directRead = false;
      last = {};
      once = null;
      apiece = false;
      redraft();
    } else if (connect.status() === "ready") {
      for (const id of lanes.keys()) if (!deviceOf(id)) {
        lanes.delete(id);
        if (remembered()[id]) remember(id, null);
      }
      if (once && !deviceOf(once.device)) once = null;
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
  phone?.addEventListener?.("change", chip);
  // It opens in place of the (+) menu; the click goes no further, or it would count as one beside the new menu.
  document.getElementById("attachPlaceOption")?.addEventListener("click", event => {
    event.stopPropagation();
    App.connectPlace?.open(document.getElementById("attachTrigger"));
  });
  // One that was asked without network fails only after this event.
  window.addEventListener("online", () => {
    const here = place();
    if (here) Promise.resolve(lane(here.device).loading).then(() => { if (lane(here.device).status === "failed") refresh(here.device); });
  });
  document.addEventListener("visibilitychange", () => {
    const here = document.visibilityState !== "hidden" && place();
    if (here) refresh(here.device);
  });

  App.connectAccess = Object.freeze({ of: id => (able(id) ? lane(id) : null), refresh, hurry, askThere, ready, leave, blocker, problem, refused, unproven, unreached, folderAhead, forMessage, known, waits, follows, going, sent, back, settle,
    here, shown, setAuto: switchAuto, autoAt, wouldAsk, nativeRow, visible, undecided, waiting, setCopy, setWork, setBase, askBranches, asCopy, ways: WAYS, starts, line, ahead: id => lanes.get(id)?.ahead || 0, chip, open, card, question, changes, choose, like, again, along, blank, inside, without, keyed, holdsBack,
    // {device, access, id} of the next message; null outside the user's own plans.
    next() {
      const here = place();
      return here && { device: here.device, ...level(here.device, here.chat) };
    },
    ownCopy, autoWorkspace, apart, placeOf, began: chat => { begins.set(chat, "new"); }, beginning: chat => begins.has(chat), dropped: chat => { copies.delete(chat); bases.delete(chat); },
    reload() { const here = place(); if (here) refresh(here.device, { force: true }); },
    early: ahead, approveAhead,
    approve() { const here = place(); if (here) App.connectApprove?.open(here.device, { instead: true }); } });
})();
