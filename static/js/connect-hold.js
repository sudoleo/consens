// App.connectHold: a question that somebody beside the chat puts to the user:
// a helper, or one of several models with the same question (docs/connect.md
// "Rückfragen"). It stands where that one is read (helper-window.js,
// connect-several.js), as the card the chat's own questions have
// (connect-access.js), and the answer goes to the chat of the one who asks.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const ANSWER_MS = 20000;
  let serial = 0;

  const element = (tag, className, parts = []) => {
    const node = Object.assign(document.createElement(tag), { className });
    node.append(...parts);
    return node;
  };

  // `reader` as connect-reader.js opens it: what it waits for, if anything.
  const open = reader => (reader && !reader.turn && reader.hold && App.connectAccess ? reader.hold : null);

  // Several stand on a page at once, so each title has a name of its own.
  function shell(className, glyph) {
    const mark = element("span", "agent-hold-glyph");
    mark.innerHTML = glyph;
    const title = element("h2", "agent-hold-title");
    title.id = `connect-hold-${++serial}`;
    const alert = element("div", "agent-hold-alert", [title]);
    alert.setAttribute("role", "alert");
    const body = element("div", "agent-hold-body", [alert]);
    const card = element("section", `agent-hold-card ${className}`, [mark, body]);
    card.setAttribute("aria-labelledby", title.id);
    return { card, body, alert, title };
  }

  function status() {
    const node = element("p", "agent-hold-clock");
    node.setAttribute("role", "status");
    node.hidden = true;
    return node;
  }

  const actions = (...buttons) => element("div", "agent-hold-actions", buttons.filter(Boolean));

  // `focus`: where the keyboard goes on once the card it was in is gone. `reader.own`: it asks as a chat of its own
  // (order-asks.js), so what is allowed for good holds there and not in the chat on the page.
  function draw(host, reader, { provider = "", focus = null } = {}) {
    const hold = open(reader);
    const held = host.contains(document.activeElement);
    if (!hold) {
      if (!host._hold) return;
      host._hold = null;
      host.hidden = true;
      host.replaceChildren();
      if (held) focus?.focus({ preventScroll: true });
      return;
    }
    const asked = App.holdGuard.seen(hold), { request } = reader.helper;
    if (host._request !== request || !App.holdGuard.same(host._hold, asked)) {
      host._request = request;
      host._hold = asked;
      host._pressed = null;
      const button = (label, className, run) => {
        const node = element("button", className, [label]);
        node.type = "button";
        node.addEventListener("click", () => { host._pressed = node; run(); });
        return node;
      };
      const answer = (action, more) => decide(reader, action, more, asked, request);
      host.replaceChildren(hold.halt ? App.agentChat.haltCard(hold, { shell, decide: answer })
        : App.connectAccess[hold.access ? "card" : "question"](hold, { shell, status, actions, button, provider, device: reader.device, decide: answer, elsewhere: Boolean(reader.own) }));
      host.hidden = false;
      App.holdGuard.settle(host);
      if (held) focus?.focus({ preventScroll: true });
    }
    // Disabling a focused choice would send the keyboard to the document
    // before the answer arrives and the card can return focus.
    if (held && reader.deciding) focus?.focus({ preventScroll: true });
    for (const node of host.querySelectorAll("button")) {
      node.disabled = Boolean(reader.deciding);
      node.classList.toggle("is-busy", Boolean(reader.deciding) && node === host._pressed);
    }
    const said = host.querySelector(".agent-hold-clock");
    if (!said) return;
    const trouble = reader.trouble || "";
    if (said.textContent !== trouble) said.textContent = trouble;
    said.hidden = !trouble;
    said.dataset.state = trouble ? "error" : "";
  }

  // Resolves to whether the computer took this answer. `more`: choice, choices, text.
  // `seen`: the question the person had before them. Another one may have
  // come by now, and a yes never goes to that one.
  async function decide(reader, action, more, seen, request = reader.helper.request) {
    const hold = open(reader);
    if (!hold || reader.deciding || reader.helper.request !== request || !App.holdGuard.same(App.holdGuard.seen(hold), seen)) return false;
    // A resumed helper may repeat even the same card under a different request.
    const mine = () => reader.helper.request === request && open(reader) === hold;
    // Full auto is a chat's: of the one that asks, or where a helper does, of the one it works for. That one is on the
    // page now; later another one may be.
    const main = action !== "auto" ? "" : reader.own ? reader.chat : App.agentChat.openChat();
    const sign = hold.proof === true && action !== "deny";
    const tried = Boolean(reader.trouble);
    Object.assign(reader, { deciding: action, trouble: "" });
    reader.redraw();
    let ok = false, code = "";
    try {
      if (sign) {
        const ready = await App.connectAccess.ready(reader.device);
        if (!mine()) return false;
        if (!ready) {
          reader.deciding = "";
          reader.redraw();
          return false;
        }
      }
      if (action === "auto") {
        const wrong = await App.connectAccess.autoAt(reader.device, main, ...(reader.own ? [reader.own.plan] : []));
        if (!mine()) return wrong === "";
        reader.deciding = "";
        if (wrong === "") reader.decided(hold.id); else if (wrong) reader.trouble = wrong;
        reader.redraw();
        return wrong === "";
      }
      await App.withRequestDeadline(async signal => {
        const headers = await reader.headers();
        if (signal.aborted || !mine()) return;
        const response = await App.connect.fetch(`/agent/chats/${encodeURIComponent(reader.chat)}/requests/${encodeURIComponent(request)}/hold`,
          { method: "POST", headers, body: JSON.stringify({ ...seen, action, ...more }), sign, signal });
        ok = response.ok;
        if (!ok) code = (await response.json().catch(() => null))?.code || "";
      }, { timeoutMs: ANSWER_MS });
    } catch (_) { code = "device_offline"; }
    if (!mine()) return ok;
    reader.deciding = "";
    // Decided, here or somewhere else, or the answer it belonged to is over.
    if (ok || ["hold_over", "not_running"].includes(code)) {
      reader.decided(hold.id, ok ? { action, ...more } : null);
      if (!ok) App.holdGuard.late(tried);
    }
    else reader.trouble = App.connectAccess.refused(reader.device, code);
    reader.redraw();
    return ok;
  }

  App.connectHold = Object.freeze({ open, draw, decide, shell });
})();
