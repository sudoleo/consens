// App.connectCloud: the cloud computer at work for a chat on the user's own
// computer (docs/connect.md, "Der Cloud-Rechner als Helfer"). Its row among the
// helpers opens the account's workspace beside the chat (workspace-view.js), as
// it stands there right now. The order runs at consens as a chat of its own,
// so what it does, what it asks and the answer to that go between this page and
// consens, never over the user's computer: a key saved here reaches the
// workspace alone. One order works at a time, so one is on show.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const ANSWER_MS = 15000;
  const LOST = { decide: "Your decision did not reach the server. Try again.", secret: "The key did not reach your workspace. Try again." };
  const works = helper => helper.state === "queued" || helper.state === "running";

  // {helper, device, uid, control, events, step, hold, deciding, trouble, over, host, pressed}
  let now = null;

  // Only ever with the sign-in of the account that opened it.
  async function headers(own) {
    const user = window.auth?.currentUser;
    const token = user?.uid === own.uid ? await user.getIdToken() : null;
    if (!token || window.auth.currentUser !== user) throw new DOMException("Another account", "AbortError");
    return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  }

  async function open(helper, device) {
    const user = window.auth?.currentUser;
    if (!user || !(await App.later.load("workspace-view")) || user !== window.auth?.currentUser) return;
    if (now?.helper.id !== helper.id || now.over) {
      leave();
      now = { helper, device, uid: window.auth?.currentUser?.uid || null, control: new AbortController(), step: "", hold: null, deciding: "", trouble: "",
        over: false, host: Object.assign(document.createElement("div"), { className: "agent-hold", hidden: true }), pressed: null, offered: "" };
      follow(now);
    }
    App.workspaceView.open({ takeOver: now.hold?.ask === "browser" });
    show();
  }

  function clearKey(own) {
    const field = own.host.querySelector("textarea");
    if (field) field.value = "";
  }

  function leave() {
    if (!now) return;
    clearKey(now);
    now.control.abort();
    now = null;
  }

  // --- What it does ----------------------------------------------------------------

  function follow(own) {
    own.watch?.stop();
    const seen = App.agentLive.sequence(), { signal } = own.control;
    const watch = own.watch = App.agentLive.watch({ chatId: own.helper.id, requestId: own.helper.id, headers: () => headers(own), signal, cursor: () => seen.last,
      paused: () => Boolean(own.hold),
      deliver(type, data, seq) {
        if (signal.aborted || own.watch !== watch || !seen.accept(seq, type) || !data) return;
        if (type === "hold") {
          if (!data.hold && data.id && data.id !== own.hold?.id) return;
          asks(own, data.hold);
        } else if (type === "activity") {
          const words = App.agentActivity.stepWords(data, false);
          if (words) own.step = App.t(words);
        } else return;
        show();
      },
      // It is no saved chat: what consens no longer holds is over, or has not begun there.
      recover: async () => (own.helper.state === "queued" ? "running" : null) });
    watch.reconnect();
    watch.finished.then(result => {
      if (signal.aborted || own.watch !== watch) return;
      ended(own, result?.ok ? "done" : own.helper.state);
    });
  }

  function asks(own, hold) {
    if (!hold || !own.hold || own.hold.secret !== hold.secret
        || !App.holdGuard.same(App.holdGuard.seen(own.hold), App.holdGuard.seen(hold))) {
      clearKey(own);
      own.deciding = own.trouble = "";
      own.host._hold = null;
    }
    own.hold = hold && typeof hold.id === "string" ? hold : null;
  }

  function ended(own, state) {
    own.helper = { ...own.helper, state: works({ state }) ? "done" : state };
    own.over = true;
    asks(own, null);
    show();
  }

  // The user's computer says how it stands with it as well, and is the first to
  // know that it left the line, was stopped or failed.
  function told(helper) {
    if (now?.helper.id !== helper.id || now.over) return;
    const waited = now.helper.state === "queued";
    now.helper = helper;
    if (!works(helper)) { ended(now, helper.state); return; }
    if (waited && helper.state === "running") { follow(now); show(); }
  }

  // --- What stands in the view ---------------------------------------------------------

  function show() {
    const own = now, view = App.workspaceView;
    if (!own || !view?.isOpen()) return;
    const { helper, hold } = own;
    const browser = hold?.ask === "browser";
    draw(own);
    view.errand({ title: helper.title || App.t("Cloud computer"), over: own.over, card: own.host,
      state: own.over ? helper.code === "cancelled" ? "Stopped" : helper.state === "failed" ? "Not finished" : "Done" : helper.state === "queued" ? "Starting…" : "",
      waits: browser ? String(hold.request || "") : null, step: own.over || hold ? null : own.step || null,
      details: from => App.connectHelpers.open(own.helper, own.device, from, { inWords: true }),
      closed: () => { if (now === own) leave(); } });
    // It asked for the user's hand and the view is open: the browser is theirs, once for each question.
    if (browser && own.offered !== hold.id && view.holder() === "agent") {
      own.offered = hold.id;
      view.open({ takeOver: true });
    }
  }

  function draw(own) {
    const { host, hold } = own;
    // The bar over the picture has the browser's turns.
    if (!hold || ["browser", "takeover"].includes(hold.ask)) {
      if (host.hidden) return;
      const held = host.contains(document.activeElement);
      host._hold = null;
      host.hidden = true;
      host.replaceChildren();
      if (held) document.querySelector(".workspace-view-errand-details")?.focus({ preventScroll: true });
      return;
    }
    const asked = App.holdGuard.seen(hold);
    if (!App.holdGuard.same(host._hold, asked)) {
      host._hold = asked;
      // Without a kind of its own it is a yes or no.
      const card = App.agentChat.askCard({ ...hold, request: hold.request || hold.reason || hold.step || "" }, { shell: App.connectHold.shell,
        decide: (action, choice = null) => answer(own, asked, "hold", { action, revision: asked.revision, ...(choice === null ? {} : { choice }),
          ...(action === "continue" && asked.mcpHash ? { mcp_hash: asked.mcpHash } : {}) }),
        save(input) {
          if (!input.value.trim()) { input.focus(); return; }
          answer(own, asked, "secret", () => ({ value: input.value }));
        } });
      host.replaceChildren(card);
      host.hidden = false;
      App.holdGuard.settle(host);
    }
    for (const field of host.querySelectorAll("button, textarea")) field.disabled = Boolean(own.deciding);
    const said = host.querySelector(".agent-hold-clock");
    if (said.textContent !== App.t(own.trouble)) said.textContent = own.trouble;
    said.hidden = !own.trouble;
    said.dataset.state = own.trouble ? "error" : "";
  }

  // Resolves to whether consens took it. A question that is over, here or in
  // another window, takes its card along.
  async function answer(own, asked, path, body) {
    const { hold } = own;
    // A replay keeps the same card. An answer in flight belongs only to it.
    const current = () => own === now && own.host._hold === asked;
    if (!current() || own.deciding || !hold || !App.holdGuard.same(App.holdGuard.seen(hold), asked)) return false;
    const tried = Boolean(own.trouble);
    Object.assign(own, { deciding: path, trouble: "" });
    show();
    let ok = false, code = "";
    try {
      await App.withRequestDeadline(async signal => {
        const auth = await headers(own);
        if (!current() || signal.aborted) return;
        const payload = typeof body === "function" ? body() : body;
        const response = await fetch(`/agent/chats/${own.helper.id}/requests/${own.helper.id}/${path}`,
          { method: "POST", headers: auth, body: JSON.stringify({ id: hold.id, ...payload }), signal });
        ok = response.ok;
        if (!ok) code = (await response.json().catch(() => null))?.code || "";
      }, { timeoutMs: ANSWER_MS });
    } catch (_) { /* it says so and can be sent again */ }
    if (!current()) return false;
    own.deciding = "";
    const over = ["hold_over", "not_running"].includes(code);
    if (own.hold?.id === hold.id) {
      if (ok || over) asks(own, null);
      else own.trouble = path === "secret" ? LOST.secret : LOST.decide;
    }
    if (over) App.holdGuard.late(tried);
    if (now === own) show();
    return ok;
  }

  window.addEventListener("consensio:auth-state", event => { if (now && now.uid !== (event.detail?.uid || null)) leave(); });
  // While the user has the browser no other question of the order can stand beside it.
  window.addEventListener("consensio:workspace-holder", () => { if (now) show(); });

  App.connectCloud = Object.freeze({ open, told });
})();
