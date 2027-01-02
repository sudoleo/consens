// App.connect: the user's own plans (docs/connect.md).
// What this browser knows of the connected computers, and what every other
// surface asks for it: the plans' side of the model picker (agent-chat.js,
// model-picker.js), the words at the composer (agent-mode.js), the card of a
// message that stopped at the plan (agent-chat.js). connect-setup.js draws
// the set-up dialog and the rows in Settings, connect-chats.js the chats in
// the sidebar.
//
// A plan is never swapped for another one, nor for consens models, without
// the user's own pick: a pick that cannot run stays the pick, with its reason.
(function () {
  "use strict";
  const App = window.App = window.App || {};

  // How the plans are named and signed in to, in the order they are shown.
  // `family` is their place in the model registry (marks), `maker` how a
  // computer names who made them; names of products are not translated.
  // `program`: what the user signs in to on the computer itself, with the pages
  // that say how. `installs`: from which form of that ability on a computer can
  // put it there on a click, `signsIn` from which it can open its sign-in.
  const PROVIDERS = Object.freeze({
    claude: Object.freeze({ id: "claude", name: "Claude", family: "anthropic", maker: "Anthropic", usage: "https://claude.ai/settings/usage",
      title: "Claude, through your plan", using: "Using Claude plan", short: "Claude plan", where: "Claude plan on {computer}", plan: "Your Claude plan", connect: "Connect Claude", turn: "Switch to Claude", join: "Connect a Claude plan",
      requirement: "Claude requires a paid plan with Claude Code.",
      invite: "Use your Claude plan in consens", idle: "Nothing is running. What Claude does on your computer shows up here.",
      program: "Claude Code", installs: 1, setup: "https://code.claude.com/docs/en/setup", signIn: "https://code.claude.com/docs/en/authentication" }),
    chatgpt: Object.freeze({ id: "chatgpt", name: "ChatGPT", family: "openai", maker: "OpenAI", usage: "https://chatgpt.com/settings/usage",
      // `using`: the words OpenAI asks for wherever its models answer on a
      // plan. Claude's say the same in the same shape.
      title: "ChatGPT, through your plan", using: "Using ChatGPT plan", short: "ChatGPT plan", where: "ChatGPT plan on {computer}", plan: "Your ChatGPT plan", connect: "Connect ChatGPT", turn: "Switch to ChatGPT", join: "Connect a ChatGPT plan",
      requirement: "You can use ChatGPT Free if OpenAI grants access to your account.",
      invite: "Use your ChatGPT plan in consens", idle: "Nothing is running. What ChatGPT does on your computer shows up here." }),
    gemini: Object.freeze({ id: "gemini", name: "Gemini", family: "gemini", maker: "Google", usage: "https://antigravity.google/docs/plans",
      title: "Gemini, through your plan", using: "Using Gemini plan", short: "Gemini plan", where: "Gemini plan on {computer}", plan: "Your Gemini plan", connect: "Connect Gemini", turn: "Switch to Gemini", join: "Connect a Gemini plan",
      requirement: "Gemini is free with a personal Google account and has a weekly limit.",
      invite: "Use your Gemini plan in consens", idle: "Nothing is running. What Gemini does on your computer shows up here.",
      program: "Antigravity CLI", // i18n-ignore
      installs: 2, signsIn: 2, setup: "https://antigravity.google/docs/cli/getting-started", signIn: "https://antigravity.google/docs/cli/authentication",
      // What is not offered or promised with it (docs/connect.md "Was mit Gemini nicht geht"): improving an
      // answer after a check, summarizing on a click, a history of its use, a chapter in /help/connect.
      lacks: Object.freeze({ refining: true, shortening: true, history: true, guide: true }) }),
  });
  const ORDER = Object.keys(PROVIDERS);
  // Nothing after the "#": the computer is not known yet (entry, while loading).
  const PLAN_MODEL = new RegExp(`^plan:(${ORDER.join("|")}):([^#]+)(?:#(.*))?$`);
  const NAMES = Object.values(PROVIDERS).map(provider => provider.name).join("|");
  const PLAN_WORDS = new RegExp(`((?:${NAMES})[- ](?:Abo|plans?)(?![\\w-]))`);
  // Stands where a plan does for a helper that runs at consens.
  const CONSENS = "consens";
  const STATES = new Set(["absent", "installing", "signed_out", "signing_in", "ready", "limited", "error"]);
  const PICK_KEY = "consensio.planPick.v1";
  const FRESH_MS = 15000;

  const state = { uid: "", known: false, access: [], allowed: [], status: "idle", devices: [], apps: {}, mail: false, help: false, loadedAt: 0 };
  // Counts accounts: an answer for the one before never lands on the next.
  let generation = 0;
  let loading = null;
  let timer = 0;
  let offlineDevice = "", retryMs = 0, failures = 0;
  // Counts what this module knows: a surface draws again when it moved on.
  let version = 0;
  const listeners = new Set();

  const t = (text, vars) => (typeof App.t === "function" ? App.t(text, vars)
    : text.replace(/\{(\w+)\}/g, (whole, name) => vars?.[name] ?? whole));

  function text(value, limit = 200) {
    return typeof value === "string" ? value.trim().slice(0, limit) : "";
  }

  // --- What the server says -------------------------------------------------

  const tag = value => typeof value === "string" && /^[a-f0-9]{24}$/.test(value) ? value : "";
  function readProvider(raw) {
    const models = (Array.isArray(raw?.models) ? raw.models : []).filter(model => text(model?.id)).slice(0, 30)
      // Beside the mark of Claude its name stands once.
      .map(model => ({ id: text(model.id), label: text(model.label).replace(/^Claude (?=\S)/, "") || text(model.id), first: model.default === true,
        efforts: (Array.isArray(model.efforts) ? model.efforts : []).filter(effort => typeof effort === "string" && effort) }));
    const usage = (Array.isArray(raw?.usage) ? raw.usage : [])
      .filter(item => ["five_hour", "seven_day"].includes(item?.window) && Number.isFinite(item.used))
      .map(item => ({ window: item.window, left: Math.min(1, Math.max(0, 1 - item.used)), resetsAt: text(item.resets_at) }));
    const attempt = raw?.attempt;
    return { state: STATES.has(raw?.state) ? raw.state : "absent", detail: text(raw?.detail, 60),
      ...(Number.isSafeInteger(attempt?.at) && { attempt }),
      ...(/^[a-f0-9]{32}$/.test(raw?.target) && { target: raw.target }),
      downloading: raw?.downloading === true, pending: text(raw?.pending, 32), signIn: tag(raw?.sign_in),
      busy: raw?.busy === true, modelsStale: raw?.models_stale === true,
      ...(typeof raw?.path === "string" && raw.path.length <= 4096 ? { path: raw.path } : {}),
      ...(Number.isSafeInteger(raw?.resets_at) && raw.resets_at > 0 && raw.resets_at < 4102444800000 ? { resetsAt: raw.resets_at } : {}),
      subscription: tag(raw?.subscription),
      account: text(raw?.account), usageAt: text(raw?.usage_at), plan: text(raw?.plan, 40), models, usage };
  }

  const newer = new Map();
  // A new pairing always has a new id. A list already on its way to
  // another tab must not put a disconnected computer back.
  const removed = new Set();
  let peers;
  try { peers = new BroadcastChannel("consens-connect"); } catch (_) { /* each tab refreshes on its own */ }
  if (peers) peers.onmessage = ({ data }) => {
    if (data?.uid === state.uid && text(data.id)) forgetDevice(data.id);
  };
  function forgetDevice(id) {
    removed.add(id);
    state.devices = state.devices.filter(device => device.id !== id);
    newer.delete(id);
    for (const key of shows) if (key.startsWith(`${id}:`)) shows.delete(key);
    emit();
  }
  function disconnected(id) {
    forgetDevice(id);
    peers?.postMessage({ uid: state.uid, id });
  }
  function chatsOf(raw) {
    if (raw.online === true) newer.set(raw.id, Number.isInteger(raw.chats) ? raw.chats : 0);
    return newer.get(raw.id) || 0;
  }
  const shows = new Set();
  function showed(raw, name) {
    const key = `${raw.id}:${name}`;
    if (raw.online === true) shows[raw[name] >= 1 ? "add" : "delete"](key);
    return shows.has(key);
  }
  const level = value => Number.isInteger(value) ? value : 0;
  function readDevice(raw) {
    if (!text(raw?.id)) return null;
    const providers = {}, told = record(raw.providers) ? raw.providers : {};
    // `unheard`: its program speaks of other plans and not of this one, so it is from before it.
    for (const id of state.allowed) providers[id] = { ...readProvider(told[id]), ...(raw.online === true && !told[id] && Object.keys(told).length ? { unheard: true } : {}) };
    return { id: text(raw.id), name: text(raw.name) || t("Computer"), platform: text(raw.platform, 40), version: text(raw.version, 40),
      ...(raw.awaiting === "access" ? { awaiting: "access" } : {}),
      availableVersion: text(raw.available_version, 40),
      ...(raw.online && raw.update?.result === "rolled_back" && Number.isSafeInteger(raw.update.rolledBackAt)
        ? { rollback: text(raw.update.rolledBackFrom, 40) } : {}),
      online: raw.online === true, lastSeen: text(raw.last_seen_at), updateRequired: raw.update_required === true,
      // Its helpers can be models of consens (docs/connect.md): the program and the server both know how.
      consensHelpers: raw.consens_helpers === true,
      // Whether an answer there can have pictures made at consens.
      consensImages: raw.consens_images === true,
      // Whether an answer there can have the user's cloud computer work for it (docs/connect.md "Der Cloud-Rechner als Helfer").
      consensCloud: raw.consens_cloud === true,
      // Whether an answer there can change the user's memory (docs/connect.md "Gedächtnis").
      consensMemory: raw.consens_memory === true,
      // Whether it can look through the user's chats that are kept at consens (docs/connect.md "Chats schreiben sich").
      consensChats: raw.consens_chats === true,
      // Whether it finds files of a chat's folder by their name (connect-files.js).
      files: raw.files === true,
      noteImages: raw.note_images === true,
      // Whether its running projects can be looked at from here (connect-projects.js). The server says it
      // while the computer is there; this page remembers it.
      projects: showed(raw, "projects"),
      // Whether its program knows levels of access (connect-access.js).
      access: level(raw.access),
      // Whether a chat can work in a copy of its own of a project (connect-copy.js).
      copies: raw.copies >= 1, autoWorkspace: raw.copies >= 2,
      // Whether that copy is a worktree in a project with Git: with a branch to begin with, and merged by a click.
      worktrees: raw.copies >= 3, recovery: raw.copies >= 4,
      // Whether it can read what Claude and ChatGPT do there on a schedule (plan-schedules.js).
      schedules: raw.schedules >= 1,
      // Whether a chat that stopped at a limit goes on there once the plan is free again (plan-later.js).
      later: raw.later >= 1,
      balance: raw.balance === 1,
      // Whether that can be ordered ahead for all of its chats.
      ahead: raw.later >= 2,
      // Whether it keeps and runs tasks of the user's own (plan-tasks.js).
      plans: raw.schedules >= 2,
      // Whether a run of Claude's app opens there as a chat, and whether it says what it takes to make its task
      // one of the user's own (plan-schedules.js).
      takes: raw.schedules >= 3,
      gitSchedule: raw.schedules >= 4,
      // Whether it has a long chat summarized on a click (connect-context.js).
      shorten: raw.shorten >= 1,
      // Whether a message can bring the instructions of the chat's project (plan-project.js).
      guides: raw.guides >= 1,
      // Whether a chat there can hand the tasks of its project to chats of their own (chat-projects.js "The project chat").
      coordinates: raw.coordinates >= 1,
      // Also before the project has a folder, on the whole computer.
      leadsAnywhere: raw.coordinates >= 2,
      // Which programs of the plans it can put there, and open the sign-in of (connect-setup.js).
      installs: level(raw.installs), localCheck: raw.sign_in_check === 1, instance: tag(raw.instance),
      // Whether it can tell how a chat's project stands in Git (connect-git.js).
      git: raw.git >= 1,
      // Whether a conversation from somewhere else can go on there (chat-handoff.js).
      carried: raw.carried >= 1,
      // Whether the browser of a chat's AI can be seen and used from here (browser-view.js).
      browser: showed(raw, "browser"),
      // Whether a chat can be set to Full auto there (connect-access.js).
      auto: raw.auto >= 1,
      // Whether it has iOS simulators that can be shown here (simulator-view.js).
      simulator: showed(raw, "simulator"),
      // Whether it tells how much of itself is free (computer-load.js).
      load: raw.load >= 1,
      // Whether the user can have it spared (the same file).
      easy: raw.load >= 2,
      // Whether it can tell what the plans used there (usage-page.js). `usage` is what is left of them.
      spends: level(raw.usage) >= 2,
      // Whether it opens the program of a plan while the message is still being written (connect-warm.js).
      warm: raw.warm >= 1,
      // How far it has answers checked by itself (plan-checker.js): 1 the answer, 2 the work as well, 3 along with it.
      // Known only while it is there.
      check: level(raw.check),
      // Whether its chats can be searched, archived, continued in a new chat and asked on the side (docs/connect.md
      // "Suchen, archivieren, abzweigen"). The server says it while the computer is there; this page remembers it.
      chats: chatsOf(raw), providers };
  }

  function user() {
    const current = window.auth?.currentUser;
    return current && current.uid === state.uid ? current : null;
  }

  // `sign`: {device, line} of a request that a computer takes only from a
  // browser it knows (connect-key.js).
  async function request(method, path, body, sign = null, timeoutMs = undefined) {
    const current = user();
    if (!current) throw new Error("Log in first.");
    const asked = generation;
    const check = () => {
      if (asked !== generation || current.uid !== user()?.uid) throw new DOMException("Account changed", "AbortError"); // i18n-ignore
    };
    return App.withRequestDeadline(async signal => {
      const token = await current.getIdToken();
      check();
      const init = { method, signal, keepalive: body?.action === "cancel" && path.endsWith("/providers/chatgpt/login"), headers: { Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }) } };
      // Signing and any retry can outlast the account that made the choice.
      const send = text => {
        check();
        return fetch(path, { ...init, body: text });
      };
      const response = await (sign ? App.connectKey.sent({ uid: current.uid, ...sign, body, sign: true }, send) : send(JSON.stringify(body)));
      const data = await heard(await App.readJson(response));
      check();
      if (!response.ok) throw App.httpError(response, data);
      return data;
    }, { timeoutMs });
  }

  function emit() {
    version++;
    schedule();
    for (const listener of Array.from(listeners)) {
      try { listener(); } catch (error) { console.error("Drawing the own plans failed:", error); }
    }
    App.agentChat?.render?.();
  }

  // This page's own questions to one computer; `path` as it stands behind
  // /connect/d/{device}.
  const base = device => `/connect/d/${encodeURIComponent(device)}`;
  const deviceById = (id, list = state.devices) => list.find(device => device.id === id);
  // The accounts as they stand here at the click: the computer begins nothing under others
  // (connect/providers/index.mjs unlike). Always words: without any the server takes this for a page of before.
  // Of a program that reports no sign-in to ChatGPT only whose plan it is stays known while it is away.
  const signIn = (id, shown) => {
    if (!id) return undefined;
    const plans = deviceById(id, shown)?.providers;
    return `${plans?.chatgpt?.signIn || plans?.chatgpt?.subscription || ""}.${plans?.claude?.subscription || ""}`;
  };
  const OTHER = /^(\w+)_account_(changed|new)$/;
  const heard = async data => {
    if (OTHER.test(data?.code)) await load({ force: true, afterPairing: true });
    return data;
  };
  const ask = (device, method, path, body, { sign = false, timeoutMs } = {}) => request(method, base(device) + path,
    body && (/^\/planned(?:\/|$)/.test(path) && (method !== "PATCH" || Object.keys(body).length > 1 || body.enabled !== false && typeof body.project_instructions !== "string") || /\/(?:warm|resume|later|review)$/.test(path)) ? { sign_in: signIn(device), ...body } : body,
    sign ? { device, line: `${method} ${path}` } : null, timeoutMs);

  function load({ force = false, afterPairing = false } = {}) {
    if (!state.access.length || !user()) return Promise.resolve(false);
    if (loading && !afterPairing) return loading;
    if (!force && state.status === "ready" && Date.now() - state.loadedAt < FRESH_MS) return Promise.resolve(true);
    const asked = generation;
    if (state.status !== "ready") state.status = "loading";
    const running = request("GET", "/agent/connect").then(data => {
      if (asked !== generation || loading !== running) return false;
      // The computer list may already know that a plan was disabled since /user_status.
      state.allowed = Array.isArray(data?.providers) ? state.access.filter(plan => data.providers.includes(plan)) : state.access;
      state.devices = (Array.isArray(data?.devices) ? data.devices : []).filter(item => !removed.has(item?.id)).map(readDevice).filter(Boolean);
      state.apps = data?.apps && typeof data.apps === "object" ? data.apps : {};
      state.mail = data?.mail === true;
      state.help = data?.help === true;
      state.checks = record(data?.checks) ? data.checks : {};
      state.depths = Array.isArray(data?.check_depths) ? data.check_depths : [];
      state.reviewStatus = data?.review_status;
      state.reviewers = record(data?.reviewers) ? data.reviewers : {};
      state.status = "ready";
      state.loadedAt = Date.now();
      failures = 0;
      for (const device of state.devices) if (device.balance && device.online) App.connectAccess?.refresh?.(device.id);
      const ahead = (name, needed) => { if (state.devices.some(needed)) App.later?.load(name, { quiet: true }); };
      ahead("plan-later", device => device.later);
      ahead("computer-load", device => device.load);
      ahead("connect-setup", device => device.providers.chatgpt?.pending);
      return true;
    }, () => {
      if (asked === generation && loading === running && state.status !== "ready") {
        state.status = "failed";
        failures += 1;
      }
      return false;
    }).then(ok => {
      if (loading !== running) return false;
      loading = null;
      if (asked === generation) emit();
      return ok;
    });
    loading = running;
    return running;
  }

  // The guide's place for a case (an error code or a section), "" while the
  // page is not open to this account.
  const guide = (place = "") => (state.help ? `/help/connect${place && `#${place}`}` : "");

  // Where the consens program for this system can be downloaded; "" while
  // there is none. `mac` fits every Mac unless `mac_intel` has an address too:
  // the browser does not say which chip a Mac has. The one switch between the
  // download and the line for the terminal: every surface asks here.
  function app(platform) {
    const address = text(state.apps[platform], 500);
    return /^https:\/\/[^\s/]/.test(address) || /^\/[^/\\]/.test(address) ? address : "";
  }

  // What a computer reports as its system, as one of the three we know.
  const systemOf = platform => (/^(mac|darwin)/i.test(platform) ? "mac" : /^win/i.test(platform) ? "windows" : "linux");

  // While the chosen plan cannot run (computer asleep, a sign-in under way)
  // the page looks again by itself, so the way is free the moment it is.
  // Whatever answers the next message, it also does while no look has ever
  // worked: the chats, the tasks and the usage of the computers wait for it.
  function schedule() {
    clearTimeout(timer);
    timer = 0;
    const picked = entry(App.agentChat?.pick?.());
    // A service update can take the computer off the line for just a
    // second. Back off to the normal interval if it really stays away.
    const offline = picked?.reason === "offline" ? picked.device_id : "";
    retryMs = offline && offline === offlineDevice ? Math.min(20000, retryMs * 2) : 2000;
    offlineDevice = offline;
    const failed = state.status === "failed";
    // One refresh for all answers. A server setting changes less often than a cooldown.
    const reviews = state.allowed.map(plan => state.reviewStatus?.[plan]);
    const waiting = reviews.some(status => status && status !== "ready");
    if (!(picked?.reason || failed || waiting) || !state.allowed.length) return;
    timer = setTimeout(() => {
      timer = 0;
      if (document.visibilityState === "hidden") return;
      load({ force: true });
    }, offline ? retryMs : failed ? Math.min(20000, 1000 * 2 ** failures) : picked?.reason || reviews.includes("busy") ? 20000 : 120000);
  }

  function comeBack() {
    if (document.visibilityState === "hidden" || !(state.devices.length || state.status === "failed")) return;
    load({ force: entry(App.agentChat?.pick?.())?.reason === "offline" });
  }

  // firebase.js, from /user_status: a flag for each provider, or nothing
  // for an account without them.
  function setAccess(uid, plans) {
    const allowed = uid && plans && typeof plans === "object" ? ORDER.filter(id => plans[id] === true) : [];
    const same = uid === state.uid && allowed.join() === state.access.join();
    state.known = true;
    document.body.classList.toggle("viewer-has-plans", allowed.length > 0);
    if (same) return;
    generation++;
    version++;
    loading = null;
    failures = 0;
    Object.assign(state, { uid: uid || "", access: allowed, allowed, status: "idle", devices: [], apps: {}, mail: false, loadedAt: 0 });
    askedAt.clear();
    projects.clear();
    attachments.clear();
    carriedFiles.clear();
    elsewhere.clear();
    newer.clear();
    shows.clear();
    removed.clear();
    for (const listener of Array.from(listeners)) listener({ account: true });
    schedule();
    if (allowed.length) load();
  }

  // Automatic is a choice on one computer, never a provider or a model for
  // a comparison. Only its answers have an author.
  const AUTO = "plan:auto";
  // A plan at its limit is still signed in (connect/providers/index.mjs unready).
  const connectedPlan = (device, plan) => device.providers[plan]?.models.length && ["ready", "limited"].includes(device.providers[plan].state);
  const automaticDevices = () => state.devices.filter(device => device.balance && device.online && !device.updateRequired
    && state.allowed.filter(plan => connectedPlan(device, plan)).length >= 2);
  const automaticState = device => device?.balance && App.connectAccess?.of?.(device.id)?.balance;
  const participants = device => state.allowed.filter(plan => known(device, plan));
  const labels = (ids, makers = false) => new Intl.ListFormat(App.lang === "de" ? "de" : "en").format(ids.map(id => {
    const { name, maker } = PROVIDERS[id];
    return makers ? name + " (" + maker + ")" : name;
  }));
  function readBalance(raw) {
    if (typeof raw?.on !== "boolean") return null;
    const plans = key => state.allowed.filter(id => Array.isArray(raw[key]) && raw[key].includes(id));
    return { on: raw.on, plans: plans("plans"), left_out: plans("left_out") };
  }

  function automaticStatus(device) {
    if (["idle", "loading"].includes(state.status)) return "loading";
    if (state.status !== "ready") return "unknown";
    if (!device) return "gone";
    if (!device.online) return "offline";
    if (device.updateRequired || !device.balance) return "update";
    const access = App.connectAccess?.of?.(device.id);
    if (["idle", "loading"].includes(access?.status)) return "loading";
    if (access?.status !== "ready" || !access.balance) return "unknown";
    if (access.balance.on === false) return "off";
    const plans = access.balance.plans.filter(plan => connectedPlan(device, plan));
    if (!plans.length) return "unavailable";
    // The computer accepts this message and waits for the first refill.
    return plans.some(plan => !blocked(device, plan)) ? "" : "limited";
  }

  function automaticEntry(wanted) {
    if (!state.allowed.length) return null;
    const saved = remembered().device.auto;
    // A computer that was disconnected has no say in where new chats go.
    const id = wanted || (state.status !== "ready" || state.devices.some(item => item.id === saved) ? saved : "");
    // The account remembers only the model. A quick “off” on one computer
    // must not win while the one that has permission is still answering. One that is asleep holds nothing up.
    const rank = ["", "limited", "unavailable", "loading", "unknown", "off", "offline", "update"];
    const choices = id ? state.devices.filter(item => item.id === id) : state.devices;
    const [first] = choices.map(device => ({ device, reason: automaticStatus(device) }))
      .sort((a, b) => rank.indexOf(a.reason) - rank.indexOf(b.reason));
    const { device, reason = automaticStatus(null) } = first || {};
    const available = !reason || reason === "limited";
    const why = () => {
      if (reason === "offline") return t("{computer} isn’t reachable.", { computer: device.name });
      if (reason === "update") return t("The consens app on {computer} is out of date.", { computer: device.name });
      if (reason === "gone") return t("This computer is no longer connected.");
      if (reason === "unknown") return device ? t("{computer} didn’t answer. Try again.", { computer: device.name }) : t("Your computers could not be loaded.");
      return t("Automatic isn’t available. Choose a model.");
    };
    return { id: AUTO + "#" + (device?.id || id || ""), model_id: AUTO, device_id: device?.id || id || "", device, plan: "auto",
      provider: AUTO, provider_label: t("Automatic"), label: t("Automatic"), reasoning_efforts: ["default"], reasoning_available: false,
      available, reason, unavailable_reason: available || reason === "loading" ? "" : why() };
  }

  const pendingBalance = new Set();
  async function setBalance(device, on, { confirmed = false, include = false } = {}) {
    const id = device.id, access = App.connectAccess, owner = state.uid;
    if (pendingBalance.has(id)) return false;
    pendingBalance.add(id);
    try {
      if (on && !await access.refresh(id, { force: true })) throw new Error();
      const lane = access.of(id);
      const current = automaticDevices().find(item => item.id === id);
      if (on && (!current || !lane?.balance)) throw new Error();
      // The first /access reply may arrive after the click. Enabling again
      // would also enrol accounts the person has not chosen to include.
      if (on && lane.balance.on && (!include || !lane.balance.left_out.length)) return true;
      const names = on && participants(current).join();
      if (on && (!confirmed || names !== participants(device).join()) && !await App.confirm({ title: t("Use your plans automatically?"),
        body: explanation(current), confirmLabel: lane.balance?.left_out.length
          ? t("Include {plans}", { plans: labels(lane.balance.left_out) }) : t("Turn on") })) return false;
      if (on && lane.devices?.some(item => item.state === "allowed") && !await access.ready(id)) return false;
      if (!owner || owner !== state.uid || !lane || lane !== access.of(id)) return false;
      if (on && !automaticDevices().some(item => item.id === id && participants(item).join() === names)) return false;
      const response = await ask(id, "POST", "/balance", { on, lang: App.lang === "de" ? "de" : "en" },
        { sign: on && lane.key.state === "allowed" });
      const next = readBalance(response?.balance);
      if (!next || next.on !== on) throw new Error();
      if (owner !== state.uid || lane !== access.of(id)) return false;
      lane.balance = next;
      lane.seen = "";
      emit();
      return true;
    } catch (error) {
      if (owner === state.uid && error.name !== "AbortError") App.toast?.({ tone: "error", message: access.unproven(id, error.code)
        || t("{computer} didn’t answer. Try again.", { computer: device.name }) });
      return false;
    } finally { pendingBalance.delete(id); }
  }

  function explanation(device) {
    return t("consens chooses a plan for each task and can switch at a limit. Your conversations may go to these providers: {plans}.", { plans: labels(participants(device), true) });
  }

  function pending(failure, chat) {
    if ((failure?.code || failure?.error_code) !== "limit_reached") return "";
    const task = App.connectTasks?.get?.(chat);
    const latest = task && ["later", "failed", "done"].includes(task.state);
    const kind = latest ? task.balance : failure.balance;
    const time = latest ? task.later : Date.parse(failure.later);
    if (!time || !["moves", "waits"].includes(kind)) return "";
    if (kind === "moves") return t("Limit reached. Continuing on another plan…");
    return App.format.upcomingSentence(time, ["All plans are at their limit. Continuing at {time}.",
      "All plans are at their limit. Continuing tomorrow at {time}.", "All plans are at their limit. Continuing on {day} at {time}."]);
  }

  const automatic = { pending, devices: automaticDevices, state: automaticState, set: setBalance, read: readBalance,
    labels, explanation, providers: id => automaticState(deviceById(id))?.plans || [] };

  function decision(raw) {
    if (!record(raw) || !["started", "stays", "moved", "refilled", "waits"].includes(raw.kind)) return {};
    const provider = PROVIDERS[raw.provider]?.name || text(raw.label, 80);
    const reason = text(raw.reason, 160) || (raw.kind === "refilled" && provider
      ? t("{provider} is available again. Continuing there.", { provider }) : "");
    return { balance: { kind: raw.kind, reason, label: text(raw.label, 80),
      ...(raw.asked === AUTO ? { asked: AUTO } : {}), ...(raw.kind === "waits" ? { until: text(raw.until, 40) } : {}) } };
  }

  // --- The pick -------------------------------------------------------------

  // {uid, device: {provider: id}, label: {model_id: words}, efforts: {model_id:
  // [level]}, last: {provider or "consens": pick}}: which computer a plan was last used on in this browser, and what
  // its model is called and can do while the list has not come yet. The account setting holds the model alone,
  // of one side; `last` is what the way back to another one offers.
  function remembered() {
    try {
      const saved = JSON.parse(localStorage.getItem(PICK_KEY) || "null");
      if (saved && saved.uid === state.uid) return { uid: saved.uid, device: { ...saved.device }, label: { ...saved.label }, efforts: { ...saved.efforts }, last: { ...saved.last } };
    } catch (_) { /* no storage, or not ours */ }
    return { uid: state.uid, device: {}, label: {}, efforts: {}, last: {} };
  }

  function remember(value) {
    const found = entry(value);
    if (!state.allowed.length || (!found?.device && (found || parse(value?.model_id)))) return;
    const saved = remembered();
    saved.last[found?.plan || "consens"] = { model_id: value.model_id, reasoning_effort: value.reasoning_effort };
    if (found) {
      saved.device[found.plan] = found.device.id;
      saved.label = { [found.model_id]: found.label };
      saved.efforts = { [found.model_id]: found.reasoning_efforts };
    }
    try { localStorage.setItem(PICK_KEY, JSON.stringify(saved)); } catch (_) { /* no storage */ }
  }

  function parse(id) {
    const match = PLAN_MODEL.exec(String(id || ""));
    return match ? { plan: match[1], model: match[2], device: match[3] || "", model_id: `plan:${match[1]}:${match[2]}` } : null;
  }

  function owns(id) {
    if (id === AUTO) return true;
    const parsed = parse(id);
    return Boolean(parsed && state.allowed.includes(parsed.plan));
  }

  // Whose models are of this family, "" for none of the plans.
  const planOfFamily = family => ORDER.find(id => PROVIDERS[id].family === family) || "";

  // The plan that reads what `plan` wrote, where another one is asked for.
  // Whether it is ready plays no part: that would send an answer to a provider
  // nobody picked as soon as another one is signed out.
  function otherPlan(plan) {
    const others = ORDER.filter(id => id !== plan);
    return others.find(id => state.allowed.includes(id)) || others[0];
  }

  function known(device, plan) {
    const provider = device.providers[plan];
    return Boolean(provider && (provider.models.length || provider.state === "ready" || provider.state === "limited"));
  }

  // Whether a plan is connected at all: the menu shows the plans beside
  // consens only then. While the list has not come, what this browser used.
  function inUse() {
    if (state.devices.some(device => state.allowed.some(plan => known(device, plan)))) return true;
    return state.status !== "ready" && Object.keys(remembered().device).length > 0;
  }

  // The computer a plan runs on. One that was named stays named, also once it
  // is gone: another computer may be signed in with another account.
  function deviceFor(plan, wanted) {
    const having = state.devices.filter(device => known(device, plan));
    if (wanted) return deviceById(wanted) || null;
    const last = remembered().device[plan];
    const rank = device => (device.id === last ? 4 : 0) + (device.online ? 2 : 0) + (device.providers[plan].state === "ready" ? 1 : 0);
    return having.sort((a, b) => rank(b) - rank(a) || String(b.lastSeen).localeCompare(String(a.lastSeen)))[0] || null;
  }

  // The moment a used-up window is free again: the latest one that is empty.
  function resetOf(provider) {
    const times = (provider?.usage || []).filter(item => item.left <= 0.001).map(item => Date.parse(item.resetsAt)).filter(Number.isFinite);
    const reset = Math.max(provider?.resetsAt || 0, ...times.filter(at => at < 4102444800000));
    return provider?.detail === "limit_reached" && !provider.resetsAt && reset <= Date.now() ? 0 : reset;
  }

  // "Used up until …": on the same day the hour says it.
  const until = time => (new Date(time).toDateString() === new Date().toDateString() ? App.format.time(time) : App.format.upcoming(time));

  // The reasons the set-up can end.
  const SETUP = new Set(["signed_out", "signing_in", "not_eligible", "missing", "outdated"]);

  // Why a plan cannot answer now; "" when it can. {kind, words}
  function blocked(device, plan) {
    const name = PROVIDERS[plan].name;
    if (!device) return { kind: "gone", words: t("This computer is no longer connected.") };
    const provider = device.providers[plan];
    if (!device.online) return { kind: "offline", words: t("{computer} isn’t reachable.", { computer: device.name }) };
    if (device.updateRequired) return { kind: "update", words: t("The consens app on {computer} is out of date.", { computer: device.name }) };
    if (provider.state === "limited") {
      const reset = resetOf(provider);
      if (reset && reset <= Date.now()) return null;
      return { kind: "limited", words: reset ? t("Used up until {time}.", { time: until(reset) }) : t("Used up for now.") };
    }
    if (provider.state === "ready") return null;
    if (provider.state === "installing" || provider.state === "signing_in") {
      return { kind: "signing_in", words: t("{provider} is being set up on {computer}.", { provider: name, computer: device.name }) };
    }
    if (provider.unheard) return { kind: "old", words: t("The consens app on {computer} is out of date.", { computer: device.name }) };
    const { program } = PROVIDERS[plan];
    const words = App.connectDetail?.(plan, provider.detail, provider.state);
    if (words) return { words, kind: provider.detail.startsWith("update_") ? "outdated" : provider.state === "absent" ? "missing" : "signed_out" };
    if (program && provider.state === "absent") {
      return { kind: "missing", words: t("{program} isn’t installed on {computer}.", { program, computer: device.name }) };
    }
    if (program && provider.detail === "update_required") {
      return { kind: "outdated", words: t("{program} on {computer} is out of date.", { program, computer: device.name }) };
    }
    if (plan === "gemini" && provider.detail?.startsWith("verification_")) {
      return { kind: "signed_out", words: t("Verify your Google account on {computer} to use Gemini.", { computer: device.name }) };
    }
    if (provider.detail === "not_eligible") return { kind: "not_eligible", words: t("This {provider} plan can’t be used here.", { provider: name }) };
    // Nobody could tell whether the next answer comes from the same account.
    if (program && provider.detail === "account_unnamed") {
      return { kind: "signed_out", words: t("{program} on {computer} doesn’t say which account is signed in. Sign out there and in again.", { program, computer: device.name }) };
    }
    return { kind: "signed_out", words: t("{provider} is signed out on {computer}.", { provider: name, computer: device.name }) };
  }

  function several(plan) {
    return state.devices.filter(device => known(device, plan)).length > 1;
  }

  function entryOf(device, plan, model, { label = "", wanted = "" } = {}) {
    const why = blocked(device, plan);
    const model_id = `plan:${plan}:${model.id}`;
    const device_id = device?.id || wanted;
    return { id: `${model_id}#${device_id}`, model_id, device_id, device, plan,
      label: model.label || label, provider: `plan:${plan}#${device_id}`, provider_label: PROVIDERS[plan].name,
      reasoning_efforts: ["default", ...(model.efforts || []).filter(effort => effort !== "default")],
      reasoning_available: Boolean(model.efforts?.length), available: !why, reason: why?.kind || "", unavailable_reason: why?.words || "" };
  }

  // The picker's view of a pick ({model_id, device_id}, or a key of the
  // picker "plan:chatgpt:gpt#device"); null for every other model.
  function entry(value) {
    const auto = /^plan:auto(?:#([^#]+))?$/.exec(typeof value === "string" ? value : value?.model_id);
    if (auto) return automaticEntry(auto[1] || value?.device_id);
    const parsed = parse(typeof value === "string" ? value : value?.model_id);
    if (!parsed || !state.allowed.includes(parsed.plan)) return null;
    const wanted = parsed.device || value?.device_id || "";
    const device = deviceFor(parsed.plan, wanted);
    const model = device?.providers[parsed.plan].models.find(item => item.id === parsed.model);
    const last = remembered();
    const efforts = last.efforts[parsed.model_id];
    const found = entryOf(device, parsed.plan, model || { id: parsed.model, efforts: !device && Array.isArray(efforts) ? efforts : [] },
      { label: last.label[parsed.model_id] || parsed.model, wanted });
    if (state.status === "idle" || state.status === "loading") {
      return { ...found, available: false, reason: "loading", unavailable_reason: "" };
    }
    if (!device && state.status === "failed") {
      return { ...found, available: false, reason: "unknown", unavailable_reason: t("Your computers could not be loaded.") };
    }
    if (!model && device && found.available) {
      const status = device.providers[parsed.plan];
      const message = App.connectDetail?.(parsed.plan, status.modelsStale ? "models_stale" : status.detail);
      return { ...found, available: false, reason: /unconfirmed$/.test(status.detail) ? "missing" : "model", unavailable_reason: message || t("This model is no longer part of your plan.") };
    }
    return found;
  }

  // The group "Your plans": one part per plan and computer.
  function groups() {
    const parts = [];
    for (const plan of state.allowed) {
      const many = several(plan);
      for (const device of state.devices) {
        if (!known(device, plan)) continue;
        const provider = device.providers[plan];
        const models = provider.models.map(model => entryOf(device, plan, model));
        if (!models.length) continue;
        const why = blocked(device, plan);
        parts.push({ key: `plan:${plan}#${device.id}`, plan, family: PROVIDERS[plan].family, label: PROVIDERS[plan].name,
          summary: provider.modelsStale ? App.connectDetail(plan, "models_stale") : PROVIDERS[plan].plan,
          computer: many ? device.name : "", kind: why?.kind || "", reason: why?.words || "", models });
      }
    }
    return parts;
  }

  // Rows of the group that lead to the set-up: nothing connected yet, or a
  // plan that was in use and is signed out without a list of models. `help`
  // does the same for a plan whose models are listed but wait for the user.
  function rows() {
    if (!state.allowed.length || state.status !== "ready") return [];
    if (!state.devices.length) {
      return [{ key: "connect", label: connectLabel(), hint: "", run: opener => App.connectSetup?.open({ opener }) }];
    }
    const result = [];
    for (const plan of state.allowed) {
      if (state.devices.some(device => known(device, plan))) continue;
      const device = state.devices.find(item => item.online) || state.devices[0];
      if (device) {
        result.push({ key: `connect:${plan}`, plan, device: device.id, family: PROVIDERS[plan].family, label: PROVIDERS[plan].name,
          hint: blocked(device, plan)?.words || "", run: opener => App.connectSetup?.open({ opener, plan, device: device.id }) });
      }
    }
    if (!result.length && !groups().length) {
      result.push({ key: "connect", label: connectLabel(), hint: "", run: opener => App.connectSetup?.open({ opener }) });
    }
    return result;
  }

  function help(part) {
    if (part.kind === "update") return () => App.connectSetup?.update(part.models[0].device_id);
    if (!SETUP.has(part.kind)) return null;
    return opener => App.connectSetup?.open({ opener, plan: part.plan, device: part.models[0].device_id });
  }

  // What is said of several plans names the first two. With another one open it speaks of plans.
  const ofSeveral = (named, general) => (state.allowed.some(plan => ORDER.indexOf(plan) > 1) ? general : named);
  function requirements() {
    return state.allowed.map(plan => t(PROVIDERS[plan].requirement)).join(" ");
  }
  function connectLabel() {
    return state.allowed.length > 1 ? ofSeveral("Connect Claude or ChatGPT", "Connect a plan") : (PROVIDERS[state.allowed[0]] || PROVIDERS.chatgpt).connect;
  }

  // --- What is left ---------------------------------------------------------

  // Asks a computer for a fresh state of its limits, at most once a minute;
  // what comes of it is its ordinary state, a moment later. A program that
  // does not know the question says 404: then the last state stands. Resolves
  // to what became of each question: whether the computer took it, its error
  // code, and from when the state of each plan was before.
  const ASK_MS = 60000;
  const askedAt = new Map();
  async function askUsage() {
    const now = Date.now();
    const due = state.devices.filter(device => device.online && now - (askedAt.get(device.id) || 0) >= ASK_MS
      && state.allowed.some(plan => known(device, plan)));
    return Promise.all(due.map(device => {
      askedAt.set(device.id, now);
      const before = Object.fromEntries(state.allowed.filter(plan => known(device, plan)).map(plan => [plan, device.providers[plan].usageAt]));
      return request("POST", `${base(device.id)}/usage`, {}).then(() => ({ id: device.id, ok: true, status: 0, before }),
        error => ({ id: device.id, ok: false, status: error?.status || 0, before }));
    }));
  }

  // What is left of the chosen plan, for the iPhone's menu.
  function usageLines() {
    const pick = entry(App.agentChat?.pick?.());
    return usage(pick?.device, pick?.plan).filter(item => !item.over).map(item =>
      [t("{window}: {share} left", { window: t(item.name), share: item.left }), item.full].filter(Boolean).join(" · "));
  }

  function percent(share) {
    // Rounded down: "0 %" is said only when nothing is left, "1 %" before.
    return t("{share}%", { share: App.format.number(share > 0 ? Math.max(1, Math.floor(share * 100 + 1e-6)) : 0) });
  }

  const WINDOWS = { five_hour: "Five-hour limit", seven_day: "Weekly limit" };

  function usage(device, plan) {
    const provider = device?.providers[plan];
    // An undated refusal supersedes the last estimate, even if a different window still has room.
    if (provider?.state === "limited" && !resetOf(provider)) return [];
    return (provider?.usage || []).map(item => ({ window: item.window, name: WINDOWS[item.window], left: percent(item.left), share: item.left, resetsAt: item.resetsAt,
      // Refilled since: the number is of the window before.
      over: Date.parse(item.resetsAt) <= Date.now(), full: fullAgain(Date.parse(item.resetsAt)) }));
  }

  // When a window is full again: today the time alone, else the day with it.
  function fullAgain(at) {
    if (!(at > Date.now())) return "";
    return new Date(at).toDateString() === new Date().toDateString()
      ? t("Full again at {time}", { time: App.format.time(at) }) : t("Full again {time}", { time: App.format.upcoming(at) });
  }

  // One side of the model picker (model-picker.js): a plan's models under
  // each computer it runs on, or the way to connect it.
  function side(plan) {
    const provider = PROVIDERS[plan];
    const parts = groups().filter(part => part.plan === plan).map(part => {
      const device = part.models[0].device;
      return { ...part, device, tone: toneOf(part.kind), help: help(part),
        words: part.reason ? part.reason.replace(/\.$/, "") : t("Runs on {computer}", { computer: device.name }) };
    });
    const row = parts.length ? null : rows().find(item => !item.plan || item.plan === plan);
    return { plan, title: (parts.length && provider.using) || provider.title, usage: provider.usage, parts, loading: ["idle", "loading"].includes(state.status),
      failed: state.status === "failed",
      connect: row && { label: provider.connect, hint: row.hint || t(provider.requirement), run: opener => App.connectSetup?.open({ opener, plan, device: row.device || "" }) } };
  }

  // Green: it answers now. Ink: the user can do something. Grey: it is away.
  const toneOf = kind => (!kind ? "on" : ["offline", "gone"].includes(kind) ? "away" : "off");

  // What is left at a glance: the window that ends first.
  function leftOf(device, plan) {
    const tightest = usage(device, plan).filter(item => !item.over).sort((a, b) => a.share - b.share)[0];
    return tightest ? { words: t("{share} left", { share: tightest.left }), full: tightest.full } : null;
  }

  // The same for the plan in the picker, in a word: "62% left".
  function pickedLeft() {
    const pick = entry(App.agentChat?.pick?.());
    return (pick && leftOf(pick.device, pick.plan)?.words) || "";
  }

  // The menu's height, in rows: what an answering plan sums up. Longer lists
  // scroll, so that it stands still from one side to the next.
  const menuRows = () => 3;

  // A title: the plan's name never breaks at its hyphen or its space.
  function title(element, words) {
    element.replaceChildren(...t(words).split(PLAN_WORDS).map((part, index) => {
      if (index % 2 === 0) return part;
      const whole = document.createElement("span");
      whole.className = "connect-keep";
      whole.textContent = part;
      return whole;
    }).filter(Boolean));
    return element;
  }

  // Whose plan answers the next message, for the model's chip: its mark, and
  // in words the plan and the computer. `away`: it cannot answer now.
  function composer() {
    // Until the page knows better, what the last visit ended with.
    const before = App.firstFrame?.plan?.() || null;
    if (!state.known) return before;
    const pick = entry(App.agentChat?.pick?.());
    // Switching chats can select a computer already known to be away.
    if ((pick?.reason === "offline" ? pick.device_id : "") !== offlineDevice) schedule();
    if (!pick) return null;
    if (pick.plan === "auto") return { plan: "auto", family: "", families: [], count: 0, away: !pick.available,
      device: pick.device_id, computer: pick.device?.name || "", words: pick.unavailable_reason || t("Automatic") };
    const provider = PROVIDERS[pick.plan];
    const away = !pick.available && pick.reason !== "loading";
    const several = App.connectSeveral?.chosen() || [];
    return { plan: pick.plan, family: provider.family, away, count: several.length,
      families: several.length ? several.map(model => PROVIDERS[model.plan].family) : [provider.family], device: pick.device?.id || "", computer: pick.device?.name || "",
      words: away ? pick.unavailable_reason : t(provider.where, { computer: pick.device?.name || t("your computer") }) };
  }

  // --- A message that stopped at the plan -----------------------------------

  // The card's words and ways out. `failure`: {code, plan, device_name,
  // resets_at} of the turn; `device`: the computer the chat lives on. An
  // action is [action, label] or {href, label}; the first is the main one.
  // `unsent`: the message never left and is back in the field.
  function card(failure, { retry = true, answered = false, unsent = false, device = "" } = {}) {
    const view = cardOf(failure, { retry, answered, device });
    if (view && failure.plan !== CONSENS && !PROVIDERS[failure.plan]?.lacks?.guide) view.help = guide(failure.code || failure.error_code);
    if (view && unsent) view.body = [view.body, t("Your message is back in the field.")].filter(Boolean).join(" ");
    return view;
  }

  // Whether a plan that was used up can be asked again: from its reset on, and
  // where nobody knows when that is, as soon as its computer says so.
  function freeAgain(resetsAt, plan, device) {
    const reset = Date.parse(resetsAt || "");
    if (Number.isFinite(reset)) return reset <= Date.now();
    return deviceById(device)?.providers[plan]?.state === "ready";
  }

  function cardOf(failure, { retry, answered, device }) {
    const code = failure?.code || failure?.error_code || "";
    if (failure?.plan === CONSENS) return helperCard(code, device, failure.cloud);
    const plan = PROVIDERS[failure?.plan] ? failure.plan : "";
    if (!code || (!plan && !device)) return null;
    const [, asked, how] = OTHER.exec(code) || [];
    if (asked) {
      const fresh = how === "new", account = deviceById(device)?.providers[asked]?.account;
      const vars = { provider: PROVIDERS[asked].name, account };
      return { title: t(fresh ? "Check your {provider} account" : "{provider} sign-in changed", vars), actions: [],
        body: t(!account ? "Nothing was sent. Check the {provider} account, then try again."
          : fresh ? "Your computer has only just confirmed {account} for {provider}. Check the account, then try again."
            : "{provider} is now using {account}. Check the account, then try again.", vars) };
    }
    // An automatic request can be refused before a provider has been chosen.
    const provider = PROVIDERS[plan];
    const computer = text(failure.device_name) || t("Your computer");
    const vars = { provider: provider?.name, computer };
    const other = ["choose-model", "Choose another model"];
    // An answer that had begun goes on where it was; the message is not asked a second time.
    const resume = retry ? [["continue", "Continue"]] : [];
    const again = failure.resumable === true ? resume : retry ? [["retry", "Try again"]] : [];
    const partial = (title, body, actions = [...again, other]) => ({ title, tone: "partial", body, actions });
    if (provider && code === "limit_reached") {
      const reset = Date.parse(failure.resets_at || "");
      const free = freeAgain(failure.resets_at, plan, device);
      const next = retry ? continueWith(plan, device) : [other];
      const usage = { href: provider.usage, label: "Manage usage" };
      // OpenAI says no time for what other apps use, and an app can have a cap of its own. Whose plan it is
      // stands here as well: with two accounts the other one can have plenty left.
      if (plan === "chatgpt" && !Number.isFinite(reset)) {
        const computer = deviceById(device);
        const account = text(computer?.providers[plan]?.account);
        const change = computer?.online && (computer.installs === 3 || computer.localCheck) && !computer.providers[plan]?.busy;
        const cap = t("Your plan can still have room: ChatGPT lets you set a limit for each app.");
        return partial("Your ChatGPT limit for consens is used up",
          account ? `${t("consens is signed in to ChatGPT as {account}.", { account })} ${cap}` : cap,
          [...(free ? again : []), usage, ...(change ? [["switch-account", "Use another account"]] : []), ...next.slice(0, 1)]);
      }
      return partial(t(free ? "Your {provider} plan was used up" : "Your {provider} plan is used up", vars),
        free ? t("It is free again now.")
          : Number.isFinite(reset) ? t("It is free again {time}.", { time: App.format.upcoming(reset) }) : t("When it is free again isn’t known yet."),
        // OpenAI wants the way to its own page first.
        [...(free ? again : []), ...(plan === "chatgpt" ? [usage, ...next] : [...next, usage])]);
    }
    if (code === "device_offline") {
      return partial("Your computer isn’t reachable",
        t("{computer} is asleep, switched off or offline. Wake it up, then try again.", vars));
    }
    if (provider && code === "signed_out") {
      return partial(t("{provider} is signed out", vars),
        t("Sign in to {provider} on {computer}, then send your message again.", vars),
        [[`connect:${plan}`, "Show how"], ...again, other]);
    }
    if (provider && code === "not_eligible") {
      return { title: t("This {provider} plan can’t be used here", vars), tone: "dispute",
        body: t("{provider} doesn’t allow this plan in other apps. An account from work or school may need an administrator’s approval.", vars),
        actions: [other] };
    }
    if (provider && code === "sandbox_unavailable") {
      return partial("The answer couldn’t start",
        plan === "gemini" ? t("Usually this is because the project has its own hooks, plugins, servers or agents. {program} would start them on {computer} without asking you, so nothing was run.", { ...vars, program: PROVIDERS.gemini.program })
          : t("On {computer}, consens couldn’t make sure that {provider} stays within this chat’s access. That is why nothing was run.", vars),
        [other]);
    }
    if (code === "update_required") {
      return partial("The consens app is out of date",
        t("Update it on {computer}, then try again. Your chats stay.", vars),
        [["connect-update", "Show how"], ...again, other]);
    }
    if (provider && code === "session_uncertain") {
      return partial(t("{provider}’s answer broke off", vars),
        t("Some steps may have already taken effect. Check what changed before you continue. Nothing restarts automatically."),
        [...(failure.resumable === true ? resume : []), other]);
    }
    if (code === "interrupted") {
      return partial("The answer was interrupted",
        answered ? t("The consens app on {computer} stopped in the middle. The text above stays. It is unclear how far it got, so nothing starts again by itself.", vars)
          : t("The consens app on {computer} stopped in the middle. It is unclear how far it got, so nothing starts again by itself.", vars),
        [...resume, other]);
    }
    if (code === "program_outdated") {
      return partial("This model needs a newer Claude Code",
        t("Open a terminal on {computer} and run “claude update”. Then try again.", vars));
    }
    if (provider && code === "declined") {
      return partial(t("{provider} declined to go on", vars),
        t("The safeguards of {provider} stopped this answer. They are sometimes wrong. Put your message differently or choose another model.", vars),
        [other]);
    }
    if (provider && code === "cut_short") {
      return partial("The answer got too long",
        failure.resumable === true ? t("{provider} stopped in the middle. “Continue” picks up from there.", vars) : t("{provider} stopped in the middle.", vars));
    }
    const direct = ["work-direct", "Work in the project directly"];
    const simple = {
      model_unavailable: ["This model isn’t available in your plan", [other]],
      claude_models_unconfirmed: ["Claude hasn’t confirmed your models yet", [...again, ["connect:claude", "Show how"], other]],
      account_changed: provider && [t("{provider} may be logged in with another account now", vars), [...again, other], t("This was planned with the account from before, so nothing was sent.")],
      provider_busy: [provider ? t("{provider} is busy right now", vars) : "This model is busy right now", [...again, other]],
      checkout_changed: ["The pull request or local changes could no longer be confirmed. No attempt was used.", []],
      provider_error: [provider ? t("{provider} couldn’t finish this answer", vars) : "This model couldn’t finish its answer", [...again, other]],
      not_resumable: ["This answer has gone on already", []],
      busy: [failure.same_chat ? "An answer is already running in this chat" : t("{computer} is busy right now", vars), again],
      disabled: ["Your own plans aren’t available right now", [other]],
      not_found: ["This computer is no longer connected", [other]],
      helper_unavailable: ["A model you named with @ isn’t available right now", again],
      image_unavailable: ["Pictures can’t be made right now", again],
      cloud_unavailable: ["Your cloud computer isn’t available right now", again],
      disk_full: [diskFull(device), [...again, ...(deviceById(device)?.recovery ? [["backups", "Show backups"]] : [])]],
      program_error: ["The consens app on your computer couldn’t do that", again],
      chat_damaged: ["A file of this chat is damaged", []],
      copy_incomplete: ["The project copy wasn’t finished", [["own-copy", "Create a copy and send"]], t("Nothing was sent. You can discard the copy in the project panel.")],
      base_gone: ["The branch you chose is no longer there", [["own-copy", "Begin with the main branch"]], t("Nothing was sent.")],
      base_unfit: ["No worktree can begin with this branch", [["own-copy", "Begin with the main branch"]], t("Nothing was sent.")],
      setup_failed: ["The setup command of this project failed", again, t("The AI has not begun its work. The output is above. Send your message again to begin all the same.")],
      copies_full: ["There are too many project copies", [direct, ...again], t("Discard one that a chat no longer needs.")],
      copy_large: ["This project is too large for a copy of its own", [direct]],
      too_large: provider && [t("This message is too large for {provider}", vars), [other]],
      task_changed: ["The task was changed before this run could begin", []],
      source_unreadable: ["Couldn’t read the local Git commit", []],
      source_overtaken: ["The Git commit changed again before this run began", []],
      clock_changed: ["The clock was set back before this run could begin", []],
      too_late: ["This run couldn’t begin in time", []],
    }[code];
    if (!simple) return App.connectAccess?.problem(code, { device, computer, retry }) || null;
    return partial(simple[0], simple[2] || "", simple[1]);
  }

  // A helper that worked at consens: nothing of the plan has to do with it,
  // and it is the agent that goes on, not the person. `cloud`: it was the cloud computer.
  function helperCard(code, device, cloud) {
    const title = (cloud && {
      cloud_busy: "Your cloud computer is busy with something else",
      cloud_unavailable: "Your cloud computer isn’t available right now",
      cloud_time_over: "Your cloud computer’s time for today is used up",
      hold_timeout: "Nobody answered its question in time",
      not_allowed: "The cloud computer was no longer allowed for this answer",
      provider_error: "The cloud computer couldn’t finish this",
    }[code]) || {
      allowance_reached: "Today’s allowance is used up",
      not_allowed: "This model was no longer released for this answer",
      model_unavailable: "This model isn’t available right now",
      provider_busy: "This model is busy right now",
      provider_error: "This model couldn’t finish its answer",
      too_large: "The task was too large for this model",
      interrupted: "The helper was interrupted",
      device_offline: "Your computer isn’t reachable",
      disk_full: diskFull(device),
      program_error: "The consens app on your computer couldn’t do that",
    }[code];
    return title ? { title, tone: "partial", body: "", actions: [] } : null;
  }

  // The computer has no room left. What was written stays readable, and the
  // program saves it as soon as there is room again.
  function diskFull(id) {
    const device = deviceById(id);
    return { mac: "There is no storage space left on your Mac", windows: "There is no storage space left on your PC" }[device && systemOf(device.platform)]
      || "There is no storage space left on your computer";
  }

  // What a message can go on with once a plan is used up. The other plan
  // answers in the same chat, so it has to be ready on the same computer; a
  // consens model starts a new chat with the question in the field.
  function continueWith(plan, wanted) {
    const actions = [];
    for (const id of state.allowed) {
      const device = id === plan ? null : deviceFor(id, wanted);
      const ready = device && !blocked(device, id) && firstModel(device, id);
      if (ready) actions.push([`send-with:${entryOf(device, id, ready).id}`, t("Continue with {provider}", { provider: PROVIDERS[id].name })]);
    }
    actions.push(["ask-consens", "Ask a consens model"]);
    return actions;
  }

  // The first model of a plan that can answer now, its own default first.
  function firstReady(plans = state.allowed, wanted = "") {
    for (const plan of plans) {
      const device = deviceFor(plan, wanted);
      if (!device || blocked(device, plan)) continue;
      const model = firstModel(device, plan);
      if (model) return entryOf(device, plan, model);
    }
    return null;
  }

  function firstModel(device, plan) {
    const { models } = device.providers[plan];
    return models.find(item => item.first) || models[0];
  }

  // What stands in the way of the next message. `field`: the reason alone, for
  // the empty field; once something is written the line under it says it.
  function sendBlocker(value) {
    const pick = entry(value);
    if (!pick) return null;
    if (pick.available) return App.connectAccess?.blocker(pick.device_id) || null;
    if (pick.reason === "loading") return { message: "Loading your plans…", loading: true };
    const field = pick.unavailable_reason;
    const message = pick.reason === "offline" ? `${field} ${t("It may be asleep or switched off.")}` : field;
    // What the user can settle stands with its button below the field from the start: said in the field only, a phone cut it off and the way showed once something was typed.
    if (SETUP.has(pick.reason) && pick.reason !== "not_eligible") return { message, action: `connect:${pick.plan}`, label: "Show how" };
    if (pick.reason === "update") return { message, action: "connect-update", label: "Show how" };
    if (pick.reason === "unknown") return { field, message, action: "plans-reload", label: "Try again" };
    if (pick.reason === "limited") return usedUp(pick, field);
    return { field, message, action: "choose-model", label: "Choose another model" };
  }

  // Whose plan is empty until when, and who can answer meanwhile: the other
  // plan, else a consens model while today's allowance has something left.
  function usedUp(pick, field) {
    const vars = { provider: PROVIDERS[pick.plan].name };
    const reset = resetOf(pick.device.providers[pick.plan]);
    const others = state.allowed.filter(plan => plan !== pick.plan);
    const other = firstReady(others, pick.device_id) || firstReady(others);
    const way = other ? { action: `turn:${other.plan}`, label: t("Ask {provider}", { provider: PROVIDERS[other.plan].name }) }
      : App.tokenBudget?.view?.()?.left !== 0 ? { action: "turn:consens", label: "Ask a consens model" }
        : { action: "choose-model", label: "Choose another model" };
    return { limited: true, field, message: reset ? t("Your {provider} plan is used up until {time}.", { ...vars, time: until(reset) })
      : t("Your {provider} plan is used up for now.", vars), ...way };
  }

  // --- Chats on the user's computer -------------------------------------------
  // A plan's chat lives on the computer, not at consens. Here its id is
  // "pc_<device>_<chat>"; this is the one place that turns it into an address
  // under /connect/d/<device>/ and back. Every caller asks
  // `App.connect?.fetch?.(url, options) ?? fetch(url, options)`: null means
  // "not one of these chats", and the call goes out as it always did. A plan
  // chat never falls through to consens: a path that is not in ROUTES is
  // answered with 404 here, without a request.

  // Which plan answered last in a chat, for its mark in the sidebar.
  const authors = new Map();
  // Chats whose own file on the computer cannot be read any more.
  const damaged = new Set();
  // What its newest answer begins with, for the page Tasks.
  const gists = new Map();
  // Temporary chats: nothing of them is written down in this browser.
  const temporaryChats = new Set();
  const asides = new Set();
  // Entries that are in no list of this page: archived ones, and what a search found.
  const elsewhere = new Map();
  // Which level of access a chat has, as its computer said last.
  const projects = new Map();
  const LEVELS = ["own", "folder", "all"];

  const FILE_LIMIT = 5 * 1024 * 1024;
  const CHAT_ID = /^pc_(.+)_([0-9a-f]{32})$/;

  function chat(id) {
    const match = CHAT_ID.exec(String(id || ""));
    return match ? { device: match[1], chat: match[2] } : null;
  }

  function chatId(device, id) {
    return /^[0-9a-f]{32}$/.test(String(id || "")) ? `pc_${device}_${id}` : "";
  }

  // What goes to the computer: named fields alone, so nothing of the consens
  // account (a token in a body, another chat's settings) travels along.
  const ASK = ["sign_in", "question", "client_request_id", "model_id", "reasoning_effort", "file_ids", "recover_only", "stream", "timezone", "resume", "turn", "models", "consens_models", "consens_images", "consens_cloud", "project", "own_copy", "base", "auto_workspace", "coordinates", "check", "schedules", "raises", "suggest_next", "dictated", "answers", "project_page"];
  // What this browser attached itself: file id -> {name, sum}, the sum still being worked out.
  const attachments = new Map();
  // Carried ids are reused on other computers and in other chats.
  const carriedFiles = new Map();
  const ROUTES = [
    { method: "GET", path: /^\/bookmarks\/([^/]+)\/conversation$/, query: true },
    { method: "PATCH", path: /^\/bookmarks\/([^/]+)\/title$/, body: ["title"] },
    { method: "PATCH", path: /^\/bookmarks\/([^/]+)\/pin$/, body: ["pinned"] },
    { method: "PATCH", path: /^\/bookmarks\/([^/]+)\/archive$/, body: ["archived"] },
    { method: "DELETE", path: /^\/chats\/([^/]+)$/ },
    { method: "POST", path: /^\/agent\/chats\/([^/]+)\/branch$/, body: ["turn_id"] },
    { method: "GET", path: /^\/agent\/chats\/([^/]+)\/side$/ },
    { method: "POST", path: /^\/agent\/chats\/([^/]+)\/side$/, body: ["fresh", "replaces"] },
    { method: "POST", path: /^\/agent\/chats\/([^/]+)\/shorten$/, body: ["client_request_id", "model_id"] },
    { method: "GET", path: /^\/agent\/chats\/([^/]+)\/live$/, query: true },
    { method: "POST", path: /^\/agent\/chats\/([^/]+)\/turns\/([^/]+)\/pick$/, body: ["answer", "checks"] },
    { method: "POST", path: /^\/agent\/chats\/([^/]+)\/requests\/([^/]+)\/stop$/ },
    { method: "POST", path: /^\/agent\/chats\/([^/]+)\/requests\/([^/]+)\/notes$/, body: ["sign_in", "text", "image_text", "file_ids", "now", "note_id", "dictated", "answers"] },
    { method: "POST", path: /^\/agent\/chats\/([^/]+)\/questions$/, body: ["ids", "closed"] },
    { method: "POST", path: /^\/agent\/chats\/([^/]+)\/requests\/([^/]+)\/notes\/([^/]+)\/now$/ },
    { method: "DELETE", path: /^\/agent\/chats\/([^/]+)\/requests\/([^/]+)\/notes\/([^/]+)$/ },
    { method: "GET", path: /^\/agent\/chats\/([^/]+)\/changes$/ },
    { method: "POST", path: /^\/agent\/chats\/([^/]+)\/changes\/look$/, body: ["path"] },
    { method: "POST", path: /^\/agent\/chats\/([^/]+)\/requests\/([^/]+)\/hold$/, body: ["id", "action", "choice", "choices", "text", "dictated", "shown", "consens_cloud"] },
    { method: "GET", path: /^\/agent\/chats\/([^/]+)\/files$/, to: id => `/files/${id}`, files: true },
    { method: "GET", path: /^\/agent\/chats\/([^/]+)\/files\/([^/]+)$/, to: (id, file) => `/files/${id}/${file}` },
  ];

  const only = (value, names) => Object.fromEntries(names.filter(name => value?.[name] !== undefined).map(name => [name, value[name]]));

  function bodyOf(options) {
    if (options.body && typeof options.body === "object") return options.body;
    try { return JSON.parse(options.body || "null") || {}; } catch (_) { return {}; }
  }

  const refusal = (status, code) => ({ ok: false, status, headers: { get: () => null },
    json: async () => ({ code }), text: async () => JSON.stringify({ code }), blob: async () => new Blob([]) });

  // Work on the user's real files begins, or is told something, only with this
  // browser's signature. Once it is allowed there it signs whatever it says:
  // the computer alone knows for sure which chat needs it.
  const reaches = project => ["folder", "all"].includes(project?.access);
  const inFiles = project => reaches(project) || project?.keyed === true || project?.auto === true || project?.follow_auto === true;
  const signs = (device, project) => inFiles(project) || App.connectAccess?.of(device)?.key.state === "allowed";

  // {url, options, device, chat} of a plan chat's request, with `line`, `body`
  // and `sign` where it may need a signature; a ready answer ({answer}), or
  // null for every other request.
  function route(url, options = {}) {
    const method = String(options.method || "GET").toUpperCase();
    const [path, query = ""] = String(url).split("?");
    if (path === "/agent" && method === "POST") {
      const body = bodyOf(options);
      const own = chat(body.chat_id);
      if (!own) return null;
      if (parse(body.model_id)) authors.set(body.chat_id, parse(body.model_id).plan);
      const sent = { ...only(body, ASK), chat_id: own.chat, bookmark_id: own.chat };
      // Looking for an answer begins nothing: it carries no level.
      if (sent.recover_only) { delete sent.project; delete sent.own_copy; delete sent.base; delete sent.auto_workspace; delete sent.consens_cloud; }
      // Only this page knows a temporary chat and one on the side; the server decides about the rest.
      else if (!temporaryChats.has(body.chat_id)) {
        const device = deviceById(own.device);
        if (device?.consensMemory) sent.consens_memory = true;
        if (device?.consensChats) sent.consens_chats = true;
        if (device?.plans) sent.schedules = true;
        if (device?.access) sent.raises = true;
      }
      // The yes on the card, or Full auto, holds for the chat: consens hears it with every message.
      const now = { ...projects.get(body.chat_id), ...sent.project };
      if (!sent.recover_only && !sent.consens_cloud && !sent.models && (now.cloud || (sent.project || now).auto) && deviceById(own.device)?.consensCloud) sent.consens_cloud = true;
      return { device: own.device, chat: body.chat_id, url: `${base(own.device)}/agent`, line: "POST /agent", body: sent, sign: !sent.recover_only && signs(own.device, now),
        options: { ...options, body: JSON.stringify(sent) } };
    }
    const segment = path.split("/").map(part => { try { return decodeURIComponent(part); } catch (_) { return part; } })
      .find(part => part.startsWith("pc_"));
    if (!segment) return null;
    const own = chat(segment);
    if (!own) return { answer: refusal(404, "chat_not_found") };
    if (method === "GET" && new RegExp("^/bookmarks/[^/]+$").test(path)) return { answer: detail(segment) };
    if (method === "POST" && /^\/agent\/chats\/[^/]+\/files$/.test(path)) return upload(own, options, base(own.device));
    for (const entry of ROUTES) {
      const match = entry.method === method && entry.path.exec(path);
      if (!match) continue;
      try { if (decodeURIComponent(match[1]) !== segment) continue; } catch { continue; }
      // The first capture is always the chat. File routes alone have
      // another prefix on the computer.
      const target = entry.to ? entry.to(own.chat, match[2]) : path.replace(match[1], own.chat);
      const body = entry.body && only(bodyOf(options), entry.body);
      if (body && /\/(?:shorten|pick)$/.test(path)) body.sign_in = signIn(own.device);
      return { device: own.device, chat: segment, files: entry.files === true, url: base(own.device) + target + (entry.query && query ? `?${query}` : ""),
        ...(method === "POST" && /\/(?:notes|hold|pick|shorten)$/.test(path) ? { line: `${method} ${target}`, body, sign: options.sign ?? signs(own.device, projects.get(segment)) } : {}),
        options: { ...options, ...(body ? { body: JSON.stringify(body) } : {}) } };
    }
    return { answer: refusal(404, "not_available") };
  }

  // The saved chat as the page opens it: the computer keeps one entry a chat,
  // which came with the list, and its turns are read beside it.
  function detail(id) {
    const meta = (window.bookmarksData || []).find(item => item?.id === id) || elsewhere.get(id) || {};
    const bookmark = { id, chat_id: id, query: meta.query || meta.title || "", title: meta.title || "",
      title_source: "user", timestamp: meta.timestamp || null, mode: "Agent", execution_mode: "agent", responses: {} };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ bookmark }), text: async () => JSON.stringify({ bookmark }) };
  }

  // A name as it fits into the header: what is longer there arrives as none.
  const NAME_BYTES = 900;
  function headerName(name) {
    const end = /\.[^.]{1,12}$/.exec(name)?.[0] || "";
    const letters = Array.from(name.slice(0, name.length - end.length));
    while (letters.length && encodeURIComponent(letters.join("") + end).length > NAME_BYTES) letters.pop();
    return letters.join("") + end;
  }

  // Remembers a file as this browser has it, for the signature of its message.
  // Resolves the bytes to send.
  function attached(id, file, book = attachments) {
    const data = String(file.data || "").split(",").pop();
    const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : Uint8Array.from(atob(data), char => char.charCodeAt(0));
    if (App.connectKey) book.set(id, { name: headerName(file.name || ""), sum: App.connectKey.sum(bytes) });
    return bytes;
  }

  // A file goes as its bytes under an id made here. Its name stands in a header:
  // addresses end up in the logs of proxies.
  function upload(own, options, base) {
    const file = bodyOf(options);
    const id = file.carried?.id || crypto.randomUUID().replaceAll("-", "");
    const pending = file.carried ? new Map() : undefined;
    const bytes = attached(id, file, pending);
    const headers = { ...options.headers, "Content-Type": "application/octet-stream",
      ...(file.carried?.answer ? { "X-File-Turn": file.carried.turn_id } : {}),
      "X-File-Name": encodeURIComponent(headerName(file.name || "")) };
    const asked = generation, chat = chatId(own.device, own.chat);
    function confirm(received) {
      if (received?.id !== id) return false;
      if (!pending) return true;
      if (asked !== generation || options.signal?.aborted || received.size !== bytes.length
          || !["ready", "partial"].includes(received.status)
          || (file.carried.answer && received.turn_id !== file.carried.turn_id)) return false;
      if (pending.has(id)) {
        if (!carriedFiles.has(chat)) carriedFiles.set(chat, new Map());
        carriedFiles.get(chat).set(id, pending.get(id));
      }
      return true;
    }
    return { device: own.device, file: id, confirm,
      url: `${base}/files/${own.chat}/${id}`,
      options: { ...options, method: "PUT", headers, body: bytes } };
  }

  // --- What comes back ---
  // The computer is believed as little as a model's answer. Only what a plan
  // chat has is taken over; nothing that would show a consens control (a
  // Watch, a pull request, a settings change, helpers) or move the consens
  // allowance. Ids become this page's ids.
  const TURN = ["id", "turn_id", "question", "consensus", "status", "mode", "execution_mode", "attachments", "sources", "error_code",
    "created_at", "updated_at", "completed_at", "failed_at", "agent_activity", "agent_reasoning_truncated", "agent_finish_reason",
    "client_request_id", "agent_answer_fixed_at", "interim", "unread_notes", "made_images", "asked_by", "agent_memory"];
  const PLACE = /^[A-Za-z0-9_]{1,100}$/;
  const FAILURE = ["code", "error_code", "resets_at", "retry_after", "resumable", "lapsed", "later", "planned"];
  const FRAMES = new Set(["accepted", "started", "delta", "activity", "reset", "final", "error", "hold", "memory", "resources"]);

  const record = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);

  function readFailure(value, device, plan) {
    return { ...only(value, FAILURE), ...(["moves", "waits"].includes(value.balance) ? { balance: value.balance } : {}), plan, device_name: deviceById(device)?.name || "" };
  }

  const planOfTurn = id => parse(id)?.plan || (String(id || "").startsWith(`${CONSENS}:`) ? CONSENS : "");

  function readProject(raw) {
    if (!record(raw) || !LEVELS.includes(raw.access)) return null;
    return { id: /^[0-9a-f]{12}$/.test(raw.id) ? raw.id : "", name: text(raw.name), access: raw.access,
      ...(raw.keyed === true ? { keyed: true } : {}), ...(raw.auto_off === true ? { auto_off: true } : raw.auto === true ? { auto: true } : raw.follow_auto === true ? { follow_auto: true } : {}), ...(raw.cloud === true ? { cloud: true } : {}), ...(raw.copy === true ? { copy: true, ...(raw.tree === true ? { tree: true } : {}) } : {}) };
  }

  const amount = value => (Number.isSafeInteger(value) && value > 0 ? value : 0);

  // What an answer changed in its folder (changed-files.js).
  function readChanges(raw) {
    if (!record(raw) || !Array.isArray(raw.files)) return null;
    // Its place in the list is the file's address: nothing is left out here.
    const files = raw.files.slice(0, 200).map(file => ({ path: typeof file?.path === "string" ? file.path.slice(0, 1000) : "",
      kind: ["added", "deleted"].includes(file?.kind) ? file.kind : "changed", added: amount(file?.added), removed: amount(file?.removed),
      lines: file?.lines === true, ...(Array.isArray(file?.rights) && file.rights.length === 2 ? { rights: file.rights.map(value => text(value, 4)) } : {}), ...(file?.ends === true ? { ends: true } : {}),
      ...(file?.other === true ? { other: true } : {}),
      ...(file?.unsure === true ? { unsure: true } : file?.undo === true ? { undo: true, ...(file.back === true ? { back: true } : {}) } : {}),
      ...(file?.replaced === true ? { replaced: true, ...(/^[0-9a-f]{32}$/.test(file.own) ? { own: file.own } : {}) } : {}) }));
    return files.length ? { files, more: amount(raw.more), ...(raw.partial === true ? { partial: true } : {}), ...(typeof raw.project === "boolean" ? { project: raw.project } : {}) } : null;
  }

  // Why a reviewer stops the work (connect/along.mjs), as with consens' own agent.
  const HALTS = ["safety", "harm", "off_goal", "injection"];
  const STEP_KINDS = ["call", "file", "result", "context"];

  // A question that waits for the user (connect-access.js draws it), or a
  // reviewer's halt (the card of consens' own agent, agent-chat.js holdCard).
  function readHold(raw, device) {
    if (!record(raw) || typeof raw.id !== "string" || !["access", "ask", ...HALTS].includes(raw.kind)) return null;
    // `plan`: consens's own agent asks in the same frames, with other cards.
    const hold = { ...only(raw, ["id", "timeout_seconds", "kind"]), plan: true, proof: raw.proof === true, ...(raw.auto === true ? { auto: true } : {}),
      // The whole question, for the signature under the answer (send).
      shown: JSON.stringify(raw) };
    // The computer's own time, as this device's clock would say it.
    const at = (typeof raw.at === "number" ? raw.at : Date.parse(raw.at)) - (App.connectAccess?.ahead(device) || 0);
    if (Number.isFinite(at)) hold.at = new Date(at).toISOString();
    if (HALTS.includes(raw.kind)) {
      const calls = (Array.isArray(raw.step_calls) ? raw.step_calls : []).filter(record).slice(0, 8)
        .map(call => ({ tool: text(call.tool, 80), text: App.connectAccess.visible(text(call.text, 2000)) }));
      return { ...hold, plan: false, halt: true, reviewer: text(raw.reviewer, 80), reason: text(raw.reason, 1000), step: App.connectAccess.visible(text(raw.step, 2000)),
        step_kind: STEP_KINDS.includes(raw.step_kind) ? raw.step_kind : "context", step_name: text(raw.step_name, 80), step_source: text(raw.step_source, 500),
        ...(calls.length ? { step_calls: calls } : {}), ...(Number.isSafeInteger(raw.entry) ? { entry: raw.entry } : {}),
        ...(["yes", "cut", "no"].includes(raw.ran) ? { ran: raw.ran } : {}) };
    }
    if (raw.kind === "ask") {
      const options = (Array.isArray(raw.options) ? raw.options : []).map(item => ({ label: text(item?.label, 300), description: text(item?.description, 1000) }));
      const choices = (Array.isArray(raw.choices) ? raw.choices : []).map(item => text(item, 300));
      return { ...hold, ask: "choice", request: text(raw.request, 4000), choices, options, multiple: raw.multiple === true };
    }
    const access = record(raw.access) ? raw.access : {};
    if (access.kind === "network" && text(access.host)) return { ...hold, access: { kind: "network", host: text(access.host, 300), page: access.page === true, loads: access.loads === true, ...(access.whole === true ? { whole: true } : {}) } };
    if (access.kind === "command" && typeof access.command === "string") {
      return { ...hold, access: { kind: "command", command: access.command, why: text(access.why, 600), folder: text(access.folder, 500), outside: access.outside === true, ...(access.stays === true ? { stays: true } : {}), ...(access.once === true ? { once: true, ...(access.target ? { target: text(access.target, 200) } : {}) } : {}), ...(access.setup === true ? { setup: true } : {}) } };
    }
    if (access.kind === "computer") return { ...hold, access: { kind: "computer" } };
    if (access.kind === "cloud" && text(access.title)) return { ...hold, access: { kind: "cloud", title: text(access.title, 300), task: typeof access.task === "string" ? access.task : "" } };
    return null;
  }

  // How full the chat was after an answer, in the model's own measure.
  function readContext(raw) {
    if (!record(raw) || !amount(raw.used) || !amount(raw.window)) return null;
    return { used: Math.min(raw.used, raw.window), window: raw.window, ...(raw.shortened === true ? { shortened: true } : {}) };
  }

  // What a model got of the chat as it took over (connect/instructions.mjs handedOver).
  function readHandoff(raw) {
    if (!record(raw) || !Number.isInteger(raw.turns) || !Number.isInteger(raw.of) || raw.turns < 0 || raw.of < raw.turns) return null;
    const names = list => (Array.isArray(list) ? list : []).filter(name => typeof name === "string" && name).slice(0, 50).map(name => name.slice(0, 200));
    return { turns: raw.turns, of: raw.of, back: raw.back === true, files: names(raw.files), missing: names(raw.missing) };
  }

  // Another model answered than the one that was chosen, and why.
  function readRerouted(raw) {
    return record(raw) && text(raw.to, 80) ? { from: text(raw.from, 80), to: text(raw.to, 80), why: raw.why === "declined" ? "declined" : "unavailable" } : null;
  }

  // The chat on the page and how full it is, or null where its program does not
  // say. `can`: its program summarizes it on a click, and nothing runs there now.
  function room() {
    const turn = App.agentChat?.shownTurn?.();
    const own = chat(turn?.plan_chat), context = turn?.agent_context;
    if (!own || !context) return null;
    const share = context.used / context.window, plan = planOfTurn(turn.agent_settings?.model_id);
    return { ...own, id: turn.plan_chat, plan, turn, share, words: percent(share),
      can: !PROVIDERS[plan]?.lacks?.shortening && turn.status === "completed" && !App.agentChat.answering?.() && state.devices.some(item => item.id === own.device && item.online && item.shorten) };
  }

  function readModel(settings, device) {
    const model = { ...decision(settings.balance), ...only(settings, ["model_id", "reasoning_effort", "label"]), device_id: device };
    const actual = text(settings.answered_model, 80);
    if (actual) model.answered_model = actual;
    const { label, rerouted } = App.answerModel({ ...model, rerouted: readRerouted(settings.rerouted) });
    if (label) model.label = label;
    if (rerouted) model.rerouted = rerouted;
    return model;
  }

  function readTurn(raw, device, planChat) {
    if (!record(raw)) return null;
    // `plan_chat`: where a check of this answer is asked for (plan-review.js).
    const turn = { ...only(raw, TURN), execution_mode: "agent", mode: "Agent", plan_chat: planChat };
    if (raw.asked_by === "user" && typeof raw.asked_note_id === "string" && /^[0-9a-f]{12,32}$/.test(raw.asked_note_id)) {
      turn.asked_note_id = raw.asked_note_id;
    }
    const review = raw.agent_review && App.planReview?.read(raw.agent_review, raw.consensus);
    if (review) turn.agent_review = review;
    const settings = record(raw.agent_settings) ? raw.agent_settings : {};
    turn.agent_settings = { ...readModel(settings, device), ...only(settings, ["file_ids", "dictated", "answers"]), ...App.connectSeveral?.read(settings),
      // What a tab that follows this turn asks for again (agent-chat.js followRunning).
      selection: { ...only(record(settings.selection) ? settings.selection : settings, ["model_id", "reasoning_effort"]), device_id: device } };
    const { chat, entry, more } = record(raw.carried) ? raw.carried : {};
    if ([chat, entry].every(id => typeof id === "string" && PLACE.test(id))) turn.carried = { chat, entry, more: more === true };
    if (record(raw.place_names)) turn.place_names = raw.place_names;
    // The person's own model, where this answer began by itself with another one.
    if (record(settings.chosen)) turn.agent_settings.chosen = { ...only(settings.chosen, ["model_id", "reasoning_effort"]), device_id: device };
    if (settings.check === "consens") turn.agent_settings.check = "consens";
    if (["sent", "missed", "read", "unavailable", "final"].includes(settings.live_review)) turn.agent_settings.live_review = settings.live_review;
    const context = readContext(raw.agent_context), handoff = readHandoff(raw.agent_handoff);
    if (handoff) turn.agent_handoff = handoff;
    if (context) turn.agent_context = context;
    const project = readProject(settings.project), changes = readChanges(raw.changes), hold = readHold(raw.hold, device);
    if (project) turn.agent_settings.project = project;
    if (changes) turn.changes = changes;
    if (hold) turn.hold = hold;
    if (raw.suggested_next) turn.suggested_next = text(raw.suggested_next, 200);
    if (record(raw.open_questions) && Array.isArray(raw.open_questions.ids)) turn.open_questions = { ids: raw.open_questions.ids.slice(0, 3).map(id => text(id, 8)), text: text(raw.open_questions.text, 4000) };
    // Neither of these was typed: a planned task, or failed checks that go to the AI by themselves (connect-fix.js).
    // Or the agent of another chat wrote it (connect/letters.mjs).
    const chats = Array.isArray(settings.from_chats) ? settings.from_chats.slice(0, 20).map(one => readPlace(one, device)).filter(Boolean) : [];
    if (record(settings.planned) || record(settings.fixing) || chats.length) {
      // A run imported from another app also has "planned", but no consens task id.
      const id = settings.planned?.task;
      const task = !chats.length && !record(settings.fixing) && typeof id === "string" && /^[0-9a-f]{32}$/.test(id);
      turn.agent_settings.watch_run = { once: true, plan: true, ...(task ? { task_id: id } : {}),
        ...(record(settings.fixing) ? { checks: true } : {}), ...(chats.length ? { chats } : {}) };
    }
    if (record(raw.agent_schedule)) turn.agent_watch = { ...only(raw.agent_schedule, ["text", "when", "zone", "model_id", "reasoning_effort"]), device };
    if (record(raw.access_wanted) && raw.access_wanted.access === "all") turn.access_wanted = { reason: text(raw.access_wanted.reason, 300) };
    if (record(raw.agent_failure)) {
      turn.agent_failure = readFailure(raw.agent_failure, device, planOfTurn(turn.agent_settings.model_id));
    }
    if (Array.isArray(turn.agent_activity)) turn.agent_activity = turn.agent_activity.filter(record).map(item => readActivity(item, device));
    // What came of an order in a project chat (order-tasks.js).
    if (Array.isArray(raw.tasks)) turn.tasks = raw.tasks.slice(0, 200).filter(record).map(one => ({ id: chatId(device, one.id), title: text(one.title, 300), task: readGiven(one, device) })).filter(one => one.id && one.task);
    return turn;
  }

  // A chat that a project chat began (connect/coordinate.mjs): by which one, for which of its orders, whether the person has written in it, how its last answer ended, and what it told while it worked.
  function readGiven(raw, device) {
    const by = record(raw) ? chatId(device, raw.by) : "", pictures = readPictures(raw?.pictures);
    return by ? { by, serves: (Array.isArray(raw.serves) ? raw.serves : []).map(id => text(id, 64)), begun: text(raw.begun, 40), ...(raw.taken === true ? { taken: true } : {}), ...(raw.left === true ? { left: true } : {}), state: text(raw.state, 20), code: text(raw.code, 40), ...(pictures.length ? { pictures } : {}), ...(readUpdates(raw.updates).length ? { updates: readUpdates(raw.updates) } : {}), ...(readDecided(raw.decided).length ? { decided: readDecided(raw.decided) } : {}) } : null;
  }
  // What the person answered the task, the newest of it (connect/coordinate.mjs).
  const readDecided = raw => (Array.isArray(raw) ? raw : []).filter(one => record(one) && text(one.id, 64) && text(one.answer)).slice(-5)
    .map(({ id, question, answer }) => ({ id: text(id, 64), question: text(question, 600), answer: text(answer, 600) }));
  // `pictures` are ids of those the task has shown.
  const readUpdates = raw => (Array.isArray(raw) ? raw : []).filter(one => record(one) && text(one.text)).slice(-12)
    .map(({ id, at, text: words, pictures }) => ({ id: text(id, 64), at: text(at, 40), text: text(words, 400), pictures: (Array.isArray(pictures) ? pictures : []).filter(one => /^[0-9a-f]{32}$/.test(one)).slice(0, 4) }));

  // Each a file of the chat that shows it (connect/shown.mjs).
  function readPictures(raw) {
    return (Array.isArray(raw) ? raw : []).filter(one => /^[0-9a-f]{32}$/.test(one?.id) && amount(one.width) && amount(one.height))
      .slice(0, 40).map(({ id, width, height, title, svg, outdated }) => ({ id, width, height, title: text(title, 300), ...(svg === true ? { svg } : {}), ...(outdated === true ? { outdated } : {}) }));
  }

  // As long as a task can be (connect/coordinate.mjs), with the sign that more follows.
  const LETTER_CHARS = 30010;
  // Another chat on the same computer, as this page opens it. `state`: not its agent wrote, the
  // app says how an answer there ended (connect/coordinate.mjs).
  function readPlace(raw, device) {
    const id = record(raw) ? chatId(device, raw.id) : "";
    return id ? { id, title: text(raw.title, 300), ...(["done", "failed", "stopped"].includes(raw.state) ? { state: raw.state, code: text(raw.code, 40) } : {}), ...(raw.task === true ? { task: true } : {}),
      ...(raw.text ? { text: text(raw.text, LETTER_CHARS) } : {}) } : null;
  }

  function readActivity(item, device) {
    const { settings, from_chat: from, chat: about, ...given } = item;
    // Which chat a message came from, and which one a step read or wrote to (connect/chats_tool.mjs).
    if (from !== undefined) given.from_chat = readPlace(from, device);
    if (about !== undefined) given.chat = readPlace(about, device);
    // Only a program that passes the output on knows how long a command has been quiet.
    if (item.kind === "tool" && item.name === "vm_exec") given.unheard = typeof item.output !== "string";
    // A halt reads like one of consens' own agent. There, what nobody decided is "ended".
    // How a wait ended comes without its kind (connect/holds.mjs drop) and adds to what is known.
    const rest = item.kind !== "hold" ? { ...given }
      : { ...given, state: item.state === "over" ? "ended" : item.state, ...(item.halt === undefined || HALTS.includes(item.halt) ? {} : { plan: true }) };
    // What a sentence between two steps showed.
    if (item.pictures !== undefined) {
      const pictures = readPictures(item.pictures);
      if (pictures.length) rest.pictures = pictures; else delete rest.pictures;
    }
    return record(settings) ? { ...rest, settings: readModel(settings, device) } : rest;
  }

  function learn(id, raw) {
    const project = readProject(raw);
    // The computer says it (docs/connect.md "Unterschrift"); what this page has
    // just sent (connect-access.js sent) says so by its level, and it stays.
    if (project && (inFiles(project) || projects.get(id)?.keyed)) project.keyed = true;
    const before = projects.get(id);
    if (project) projects.set(id, project);
    // Every surface that says it draws again: switched on another page, or the
    // open chat was drawn before the computer said where it works.
    if (project && (before ? before.id !== project.id || before.auto_off !== project.auto_off || before.follow_auto !== project.follow_auto || Boolean(before.auto) !== Boolean(project.auto) : [App.agentChat?.openChat?.(), App.agentChat?.nextChat?.()].includes(id))) setTimeout(emit);
    return project;
  }

  function readEntry(raw, device) {
    const id = chatId(device, raw?.id);
    if (!id) return null;
    if (PROVIDERS[raw.provider]) authors.set(id, raw.provider);
    gists.set(id, text(raw.gist, 200));
    if (raw.damaged === true) damaged.add(id); else damaged.delete(id);
    learn(id, raw.project);
    return { id, chat_id: id, ...decision(raw.balance), title: text(raw.title, 300), query: text(raw.query, 2000) || text(raw.title, 300),
      // Named there (connect/naming.mjs), by the person or by nobody: consens never names it (firebase.js KEPT_TITLE_SOURCES).
      title_source: raw.title_source === "generated" ? "generated" : "user", ...(text(raw.topic, 24) ? { topic: text(raw.topic, 24) } : {}),
      timestamp: raw.timestamp || null, ...(raw.began ? { began: text(raw.began, 40) } : {}), mode: "Agent", execution_mode: "agent", project_id: null,
      pinned: raw.pinned === true, pinned_at: raw.pinned === true ? raw.pinned_at || null : null,
      ...(raw.coordinates === true ? { coordinates: true, orders: (Array.isArray(raw.orders) ? raw.orders : []).filter(record).slice(-20).map(one => ({ id: text(one.id, 64), text: text(one.text, 200), ...(one.first === true ? { first: true } : {}) })), order: text(raw.order, 64) } : {}),
      ...(readGiven(raw.task, device) ? { task: readGiven(raw.task, device) } : {}),
      ...(App.openQuestions?.read(raw.questions).length ? { questions: App.openQuestions.read(raw.questions) } : {}),
      ...(raw.archived === true ? { archived: true, archived_at: raw.archived_at || null } : {}) };
  }

  // Where the words of a search stand in a chat (chat-search.js), with the entry of that chat.
  function readHit(raw, device, entries) {
    const id = chatId(device, raw?.chat_id);
    if (!id || typeof raw.match !== "string" || !["question", "answer"].includes(raw.place)) return null;
    return { bookmark_id: id, chat_id: id, turn_id: text(raw.turn_id, 64), place: raw.place, title: entries.get(id)?.title || "",
      ...Object.fromEntries(["before", "match", "after"].map(part => [part, typeof raw[part] === "string" ? raw[part].slice(0, 400) : ""])) };
  }

  function readData(raw, device) {
    if (!record(raw)) return raw;
    const data = only(raw, ["status", "response", "turn_id", "created", "temporary", "recoverable", "recovery_state", "folder_kept", "known",
      "has_more", "next_cursor", "file", "files", "lines", "from", "cut", "seen", "seq", "text", "kind", "last_seq", "more", "done", ...FAILURE]);
    if (["moves", "waits"].includes(raw.balance)) data.balance = raw.balance;
    // The relay sends opaque bytes. Derive the preview from the computer's
    // file list so saved answers work too. HTML uses the sandbox for written
    // pages, with the same 2 MiB limit as a shared page (html_page.py).
    if (Array.isArray(raw.files)) data.files = raw.files.filter(record).map(file => {
      if (file.kind !== "vm_file") return file;
      if (file.mime === "image/svg+xml") return { ...file, picture: "svg" };
      if ((file.mime === "text/html" || /\.html?$/i.test(file.name)) && file.size <= 2 * 1024 * 1024) return { ...file, page: "html" };
      return file;
    });
    if (raw.order === "newest") data.order = "newest";
    if (typeof raw.shortening === "string") data.shortening = true;
    if (raw.chat_id) data.chat_id = chatId(device, raw.chat_id);
    if (Number.isInteger(raw.damaged)) data.damaged = raw.damaged;
    if (Array.isArray(raw.unread)) data.unread = raw.unread.map(id => chatId(device, id)).filter(Boolean);
    if (record(raw.chat)) {
      data.chat = { id: chatId(device, raw.chat.id) };
      learn(data.chat.id, raw.chat.project);
    }
    for (const name of ["bookmark", "bookmark_meta"]) if (record(raw[name])) data[name] = readEntry(raw[name], device);
    for (const name of ["bookmarks", "pinned"]) {
      if (Array.isArray(raw[name])) data[name] = raw[name].map(item => readEntry(item, device)).filter(Boolean);
    }
    if (Array.isArray(raw.results)) {
      const entries = new Map((data.bookmarks || []).map(entry => [entry.id, entry]));
      data.results = raw.results.map(hit => readHit(hit, device, entries)).filter(Boolean);
    }
    for (const entry of data.bookmarks || []) if (raw.results || entry.archived) elsewhere.set(entry.id, entry);
    if (raw.side === null) data.side = null;
    if (record(raw.side)) {
      const id = chatId(device, raw.side.chat_id);
      data.side = { chat_id: id, replaces: chatId(device, raw.side.replaces), turns: (Array.isArray(raw.side.turns) ? raw.side.turns : []).map(turn => readTurn(turn, device, id)).filter(Boolean) };
    }
    if (record(raw.turn)) data.turn = readTurn(raw.turn, device, data.chat_id);
    if (record(raw.running)) data.running = readTurn(raw.running, device, data.chat_id);
    if (Array.isArray(raw.turns)) data.turns = raw.turns.map(turn => readTurn(turn, device, data.chat_id)).filter(Boolean);
    if (record(raw.saved_answer)) data.saved_answer = readData(raw.saved_answer, device);
    if (Array.isArray(raw.events)) data.events = readFrames(raw.events, device);
    if (record(raw.reset)) {
      data.reset = { ...only(raw.reset, ["seq", "text"]), ...(Array.isArray(raw.reset.frames) ? { frames: readFrames(raw.reset.frames, device) } : {}) };
    }
    if (typeof raw.id === "string") data.id = raw.id;
    if (raw.error || data.code) {
      // Words come from the code; the computer's own sentence is not shown.
      const failure = readFailure(raw, device, "");
      data.error = failureWords(failure, device);
      data.device_name = failure.device_name;
    }
    return data;
  }

  function readFrame(type, data, device) {
    if (!FRAMES.has(type) || !record(data)) return null;
    if (type === "hold") return { hold: readHold(data.hold, device), ...(typeof data.id === "string" ? { id: data.id } : {}) };
    return type === "activity" ? readActivity(data, device) : readData(data, device);
  }

  function readFrames(frames, device) {
    return frames.filter(record).map(frame => {
      const data = readFrame(frame.type, frame.data, device);
      return data && { type: frame.type, seq: frame.seq, data };
    }).filter(Boolean);
  }

  function failureWords(failure, device) {
    if (failure.code === "chat_not_found") return "This chat is no longer on your computer.";
    if (failure.code === "device_offline") return "Your computer isn’t reachable.";
    return card(failure, { retry: false, device })?.title || "Your computer couldn’t do that. Try again.";
  }

  function readResponse(response, device, chat = "") {
    const json = async () => {
      const data = await heard(await App.readJson(response));
      // Another window has changed the level: from here on it is this one.
      if (chat && ["access_changed", "project_fixed"].includes(data?.code) && learn(chat, data.project)) App.connectAccess?.settle(chat);
      return readData(data, device);
    };
    return { ok: response.ok, status: response.status, headers: response.headers, body: response.body,
      json, text: async () => JSON.stringify(await json()), blob: () => response.blob() };
  }

  // {id: {name, sum}} of those among them that this browser attached.
  async function sums(ids, book = attachments) {
    const known = await Promise.all(ids.filter(id => book.has(id)).map(async id => [id, { name: book.get(id).name, sum: await book.get(id).sum }]));
    return Object.fromEntries(known.filter(([, { sum }]) => sum));
  }
  // What the user saw here goes under the signature with the rest: the
  // question an answer is for, and the files of a message. The computer
  // compares both with what it has. Always sent, also to a program that does
  // not look at it: which one does could only be learned over the same line.
  // Files of earlier messages lie in front of the answer as well, so they stand beside the new ones.
  async function vouched({ shown, ...body }, chat) {
    if (shown) {
      const sum = await App.connectKey.sum(shown);
      return sum ? { ...body, shown: sum } : body;
    }
    const earlier = body.chat_id && carriedFiles.get(chat);
    if (!window.crypto?.subtle || (!body.file_ids?.length && !earlier?.size)) return body;
    const attached = earlier ? await sums([...earlier.keys()], earlier) : {};
    return { ...body, attached: { ...attached, ...await sums(body.file_ids || []) } };
  }

  // A message brings the instructions of its chat's project as they are now:
  // none as well, or the chat would keep those of before. Nothing is said while
  // this page does not know the projects.
  async function guided({ device, chat: id, line, body }) {
    if (line !== "POST /agent" || body.recover_only || temporaryChats.has(id) || !App.chatProjects?.heard()
      || !deviceById(device)?.guides) return body;
    const project = App.chatProjects.guiding(id);
    const words = project ? await App.planProject.words(project, { files: inFiles({ ...projects.get(id), ...body.project }) }) : "";
    return { ...body, project_instructions: words ?? null };
  }

  // Every request that may carry a signature leaves here.
  async function send(own, init) {
    const { uid } = state;
    // It is one account's: neither its words nor what comes back outlive it on this page.
    const still = value => { if (state.uid !== uid) throw new DOMException("Another account", "AbortError"); return value; };
    if (own.body.project) App.connectAccess?.going(own.device, own.chat, own.body.project, own.body.own_copy, own.body.base);
    const body = still(await vouched(await guided(own), own.chat));
    const response = still(await App.connectKey.sent({ uid, device: own.device, line: own.line, body, sign: own.sign },
      signed => fetch(own.url, { ...init, body: signed })));
    if (response.ok && own.line !== "POST /agent" && own.body.consens_cloud) projects.set(own.chat, { access: "own", id: "", name: "", ...projects.get(own.chat), cloud: true });
    // The level of the message is the chat's from now on.
    if (response.ok && own.body.project) App.connectAccess?.sent(own.device, own.chat, own.body.project);
    else if (own.body.project) App.connectAccess?.back(own.device, own.chat);
    return response;
  }

  function planFetch(url, options) {
    const own = route(url, options);
    if (!own) return null;
    if (own.answer) return Promise.resolve(own.answer);
    return deliver(own, options?.auth);
  }

  // Routing takes the account and the body together, before authorization
  // can yield to another list of open plans.
  async function deliver(own, auth) {
    if (auth) own.options.headers = await authorized();
    const response = await (own.line && App.connectKey ? send(own, own.options) : fetch(own.url, own.options));
    // Its message names a file by the id it got here, never by another one.
    if (own.confirm && response.ok && !own.confirm((await response.clone().json().catch(() => null))?.file)) return refusal(502, "");
    // A program that keeps no list of files has none to show.
    if (own.files && response.status === 404) return { ...refusal(404, ""), ok: true, status: 200, json: async () => ({ files: [] }) };
    return readResponse(response, own.device, own.chat);
  }

  async function authorized() {
    const current = user();
    const token = await current.getIdToken();
    if (current !== user()) throw new DOMException("Account changed", "AbortError"); // i18n-ignore
    return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  }

  // The same for the one request that streams (markdown-stream.js): where it
  // goes, and what each frame may say.
  function stream(url, payload) {
    const own = route(url, { method: "POST", body: payload });
    if (!own?.url) return null;
    return { url: own.url, payload: own.body, send: init => (App.connectKey ? send(own, init) : fetch(own.url, { ...init, body: own.options.body })),
      response: response => readResponse(response, own.device, own.chat),
      frame: (type, data) => readFrame(type, data, own.device) };
  }

  // One page of a computer's list, newest first.
  async function chatPage(device, { limit = 20, cursor = "" } = {}) {
    const response = await request("GET", `${base(device)}/bookmarks?limit=${limit}`
      + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""));
    return readData(response, device);
  }

  // The chats on it whose messages hold the words, a part at a time.
  async function findIn(device, body, { signal } = {}) {
    const headers = await authorized();
    const response = await fetch(`${base(device)}/bookmarks/search`, { method: "POST", signal,
      headers, body: JSON.stringify(body) });
    const data = await App.readJson(response);
    if (!response.ok) throw App.httpError(response, data);
    return readData(data, device);
  }
  // Its archive, the last settled first.
  async function archivePage(device, cursor = "") {
    return readData(await request("GET", `${base(device)}/bookmarks/archived?limit=100`
      + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "")), device);
  }

  // Whether the program where this chat lives (or this computer's) knows the
  // newer ways with chats. One that is away keeps what it said last.
  const knows = id => (newer.get(chat(id)?.device || id) || 0) > 0;
  // A question on the side of a chat is signed as one in the chat itself: it
  // reads what stands there. Its own chat stays out of everything this browser keeps.
  function aside(main, id) {
    temporaryChats.add(id);
    asides.add(id);
    projects.set(id, { id: "", name: "", access: "own", ...(signs(chat(main).device, projects.get(main)) ? { keyed: true } : {}) });
  }

  function deviceName(id) {
    return deviceById(id)?.name || t("your computer");
  }

  function chatComputer(id) {
    return deviceName(chat(id)?.device);
  }

  // A new chat on a computer (agent-chat.js, instead of POST /chats). `named`:
  // its title is another one than its first message gives it. Where one was
  // made while that was written, it is this one.
  async function startChat(device, { title = "", named = false, temporary = false, headers = {}, signal } = {}) {
    const made = !temporary && !named && await App.connectWarm?.take(device);
    if (made) {
      App.connectAccess?.began(made);
      return { ok: true, status: 201, headers: { get: () => null }, json: async () => ({ status: "success", chat: { id: made } }) };
    }
    const response = await fetch(`${base(device)}/chats`, { method: "POST", signal,
      headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ title, temporary }) });
    const answer = readResponse(response, device);
    const data = await answer.json();
    if (data?.chat?.id) {
      if (temporary) temporaryChats.add(data.chat.id);
      App.connectAccess?.began(data.chat.id);
    }
    return { ...answer, json: async () => data };
  }

  // A conversation goes on in a chat there (chat-handoff.js). This browser vouches for it where it may.
  async function carry(device, body, signal) {
    const asked = generation;
    const headers = await authorized();
    if (asked !== generation || signal?.aborted) throw new DOMException("Canceled", "AbortError");
    const back = body.chat && chatId(device, body.chat);
    const raw = await App.withRequestDeadline(stop => App.connectKey.sent({ uid: state.uid, device, line: "POST /chats/carried", body, sign: signs(device, projects.get(back)) },
      text => fetch(`${base(device)}/chats/carried`, { method: "POST", signal: stop,
        headers, body: text })), { signal, timeoutMs: 60000 });
    const response = readResponse(raw, device);
    const data = await response.json();
    if (response.ok && !back && asked === generation && !signal?.aborted) {
      if (body.temporary) temporaryChats.add(data.chat_id);
      App.connectAccess?.began(data.chat_id);
    }
    return { response, data };
  }

  // /user_status can answer before this file has run (firebase.js).
  if (App.planAccess) setTimeout(() => setAccess(App.planAccess.uid, App.planAccess.plans), 0);
  document.addEventListener("visibilitychange", comeBack);
  window.addEventListener("focus", comeBack);
  // The program is still looking at its plans when its computer is back on the line, and says a moment later what it found.
  window.addEventListener("consensio:computer-changed", async ({ detail }) => {
    if (!detail?.known) return;
    const asked = generation;
    // What was asked before may not know it yet.
    if (loading) await loading;
    if (asked !== generation) return;
    state.loadedAt = 0;
    if (document.visibilityState !== "hidden") load({ force: true });
  });
  // A look that began without network fails after this event.
  window.addEventListener("online", () => { if (loading) loading.then(ok => { if (!ok) comeBack(); }); else comeBack(); });

  // A phone or a tablet, where the program cannot be installed.
  const agent = navigator.userAgent || "";
  const handheld = () => /iPhone|iPad|iPod|Android/i.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);

  // Whether the person sits at this computer: a window it opens is of no use to anybody else.
  const sits = device => Boolean(device?.online) && !handheld() && systemOf(device.platform) === systemOf(navigator.userAgentData?.platform || navigator.platform || "");

  App.connect = {
    automatic, handheld, sits, PROVIDERS, FILE_LIMIT, app, guide, systemOf, setAccess, side, leftOf, room, readContext, menuRows, title, author: id => authors.get(id) || "", gist: id => gists.get(id) || "", setAuthor: (id, plan) => { if (PROVIDERS[plan]) authors.set(id, plan); },
    isDamaged: id => damaged.has(id),
    isTemporary: id => temporaryChats.has(id), isAside: id => asides.has(id),
    reset() { setAccess("", null); App.connectChats?.clear(); },
    load, request, ask, inUse, disconnected, signIn, heard,
    // Who may check the answers of this plan by itself, as the operator says.
    checks: plan => (Array.isArray(state.checks?.[plan]) ? state.checks[plan] : []),
    // How far a plan may look at the work of an answer, as the operator says.
    depths: () => state.depths || [],
    // The families that read its answers at consens, without a lineup of the user's.
    reviewStatus: plan => state.reviewStatus?.[plan],
    reviewers: plan => (Array.isArray(state.reviewers?.[plan]) ? state.reviewers[plan] : []),
    // The state of the access moved on: every surface draws again.
    changed: emit, user: () => state.uid,
    project: id => projects.get(id) || null, learn,
    // Whether what is said in this chat goes out with this browser's signature.
    signs: id => Boolean(chat(id)) && signs(chat(id).device, projects.get(id)),
    // Whether the AI of a chat works in the person's files, with the level of its next message.
    inFiles: (id, level) => inFiles({ ...projects.get(id), ...level }),
    // Whether the server can send the way to the computer by email.
    mail: () => state.mail,
    // Chats on a computer: `chat(id)` tells one from its id.
    chat, chatId, fetch: planFetch,
    // What this browser attached, for a message that waits longer than the page is open (connect-outbox.js).
    sums, attached(id, { name, sum, ...file }) { if (sum) attachments.set(id, { name, sum }); else if (!attachments.has(id) && file.data) attached(id, { name, ...file }); }, stream, startChat, chatPage, readEntry, chatComputer,
    deviceName, version: () => version,
    // Whether the state is recent enough to act on without asking again.
    fresh: () => state.status === "ready" && Date.now() - state.loadedAt < 5000,
    findIn, archivePage, knows, aside, carry,
    carries: id => !id || state.devices.some(device => device.id === id && device.carried),
    // Any model of a computer, whether it can answer now or not: what a chat
    // that lives there goes on with.
    firstKnown(id) {
      const device = deviceById(id);
      const plan = device && state.allowed.find(name => firstModel(device, name));
      return plan ? entryOf(device, plan, firstModel(device, plan)) : null;
    },
    allowed: () => state.allowed.slice(), status: () => state.status, devices: () => state.devices.slice(),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    planOf: id => parse(id)?.plan || "", planOfFamily, otherPlan, owns, entry, remember, lastPick: side => remembered().last[side] || null, groups, rows, help, blocked, resetOf, until, usage, usageLines, pickedLeft, askUsage, composer, card, freeAgain, sendBlocker, connectLabel, ofSeveral, requirements,
    firstReady,
  };
})();
