// App.planBar: the plan of the run on the page (update_plan, or the list Claude
// Code and Codex keep), in one place for as long as it goes on: a line at the
// top of the message field with the step at work (field-bar.js), and over it all
// of them after a click. In the history the plan stands once, where it was made
// (agent-activity.js).
// A quiet button puts it into the panel beside the chat instead (connect-panel.js,
// on the servers' chats agent-delegation.js), another one there back over the
// field, and the helpers go along (helper-bar.js), which then have no button of
// their own. The choice holds for this browser. Only a panel that stands beside the
// chat shows the plan: closed, or over the chat on a narrow window, it would
// hide it, and the plan is over the field.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const LIST = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.2l1.7 1.7L8.8 5.6M12.5 7.3H20M4 16.2l1.7 1.7 3.1-3.3M12.5 16.3H20"/></svg>';

  const { choice } = App.fieldBar;
  let parts = null, side = null;
  // The run on the page: { key, shown }, `shown` its plan as it is drawn.
  let now = null;
  // How many steps the plan over the field has, 0 while it is not there.
  let stands = 0;

  function span(className, skip = false) {
    const node = document.createElement("span");
    node.className = className;
    if (skip) { node.translate = false; node.dataset.i18nSkip = ""; }
    return node;
  }

  function build() {
    const host = document.getElementById("planBar");
    if (!host || parts?.host === host) return parts;
    const plan = App.agentActivity.planList();
    const mark = span("plan-bar-mark"), words = span("helper-bar-words plan-bar-words", true), count = span("plan-bar-count", true);
    mark.innerHTML = LIST;
    mark.setAttribute("aria-hidden", "true");
    const bar = App.fieldBar.create(host, { id: "planBarList", kept: "consensio.planBar", label: "Plan", rows: plan.list, line: [mark, words, count] });
    const away = App.fieldBar.mover(true, "Show the plan beside the chat", move);
    host.append(away);
    return parts = { host, bar, plan, words, count, away };
  }
  function buildSide() {
    if (side) return side;
    const root = document.createElement("section"), head = document.createElement("div"), title = document.createElement("h3");
    const plan = App.agentActivity.planList(), count = span("plan-bar-count", true);
    const back = App.fieldBar.mover(false, "Show the plan over the message field", move);
    root.className = "plan-side";
    head.className = "plan-side-head";
    title.id = "planSideTitle";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "side-fold";
    toggle.append(App.t("Plan"), count, span("chevron"));
    const fold = closed => {
      root.classList.toggle("is-folded", closed);
      toggle.setAttribute("aria-expanded", String(!closed));
    };
    fold(true);
    toggle.addEventListener("click", () => fold(!root.classList.contains("is-folded")));
    title.append(toggle);
    root.setAttribute("aria-labelledby", title.id);
    head.append(title, back);
    root.append(head, plan.list);
    return side = { root, plan, count, back, fold };
  }

  // --- Where it can stand ------------------------------------------------------------

  // The panel of the chat on the page that has room for the plan.
  function home() {
    if (!App.fieldBar.wide()) return null;
    if (App.connectPanel?.chat?.()) return App.connectPanel;
    return App.agentDelegation?.canOpen?.() ? App.agentDelegation : null;
  }
  // Its place there while that panel stands beside the chat.
  function slot() {
    const who = App.sideLane?.docked?.();
    if (!who || (who === "connect" && App.connectPanel?.isAlone?.())) return null;
    return document.querySelector(who === "connect" ? "#connectPanel .plan-slot" : "#agentSidebar .plan-slot");
  }
  function move(value) {
    choice.beside = value;
    if (value && !slot()) home()?.open();
    put(true);
    App.helperBar?.settle?.();
    (value ? side?.back : parts?.away)?.focus({ preventScroll: true });
  }

  // --- What it says ------------------------------------------------------------------

  const total = items => `${items.filter(item => item.status === "completed").length} / ${items.length}`;
  function say(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }
  function draw({ items, working }) {
    const { bar, plan, words, count, host } = parts;
    const step = items.find(item => item.status === "in_progress") || items.find(item => item.status !== "completed");
    const done = items.filter(item => item.status === "completed").length;
    plan.update(items);
    const text = step ? String(step.content || "").slice(0, 200) : App.t("Every step is done");
    say(words, text);
    say(count, total(items));
    bar.line.setAttribute("aria-label", `${App.t("Plan · {done} of {total} done", { done, total: items.length })}. ${text}`);
    host.classList.toggle("is-working", working);
    bar.drawn();
  }
  function drawSide(place, { items, working }) {
    const { root, plan, count, fold } = buildSide();
    if (side.key !== now.key) {
      side.key = now.key;
      fold(true);
    }
    plan.update(items);
    const step = items.find(item => item.status === "in_progress") || items.find(item => item.status !== "completed");
    plan.list.classList.toggle("is-complete", !step);
    Array.from(plan.list.children).forEach((row, i) => row.classList.toggle("is-next", items[i] === step));
    say(count, total(items));
    root.classList.toggle("is-working", working);
    if (root.parentNode === place) return;
    clearSide();
    place.append(root);
    place.hidden = false;
  }
  function clearSide() {
    const place = side?.root.parentNode;
    if (!place) return;
    side.root.remove();
    place.hidden = true;
  }

  // Its button moves the helpers too, so it says so, and theirs gives way.
  let told = "";
  function tell() {
    const both = Boolean(App.helperBar?.stands?.());
    if (parts) App.fieldBar.named(parts.away, both ? "Show the plan and the helpers beside the chat" : "Show the plan beside the chat");
    if (side) App.fieldBar.named(side.back, both ? "Show the plan and the helpers over the message field" : "Show the plan over the message field");
    const state = `${leads()} ${beside()}`;
    if (state === told) return;
    told = state;
    App.helperBar?.settle?.();
  }
  const leads = () => Boolean(stands && parts && !parts.away.hidden);
  const beside = () => Boolean(side?.root.parentNode);

  // `same`: the run was on the page before, so the line may glide.
  function put(same) {
    set(same);
    tell();
  }
  function set(same) {
    const shown = now?.shown, place = shown && choice.beside ? slot() : null;
    if (place) drawSide(place, shown);
    else clearSide();
    if (!shown || place) {
      if (stands || !same) parts?.bar.leave(!same);
      stands = 0;
      return;
    }
    if (!build()) return;
    const stood = same && stands, movable = Boolean(home());
    stands = shown.items.length;
    parts.away.hidden = !movable;
    parts.host.classList.toggle("can-move", movable);
    if (stood && (!parts.bar.open || stood === stands)) draw(shown);
    else parts.bar.show(() => draw(shown), { still: !same });
  }

  // `spec`: { key, events, running, waiting } of the run on the page, null
  // without one. `key` names the run: only within one does the line glide in and
  // out, another chat's stands there as it is.
  function follow(spec) {
    const plan = spec?.running ? App.agentActivity.planOf(spec.events || []) : null;
    const same = Boolean(spec) && now?.key === spec.key;
    now = spec ? { key: spec.key, shown: plan && { items: plan.items.slice(0, 20), working: !spec.waiting } } : null;
    put(same);
  }

  // A panel came beside the chat or went. While another chat is being drawn the
  // plan here is still the last one's: follow() comes first.
  let asked = false;
  function settle() {
    if (asked || !now?.shown) return;
    asked = true;
    queueMicrotask(() => {
      asked = false;
      if (now?.shown) put(true);
    });
  }
  App.fieldBar.onWide(settle);

  function visibleRows() {
    if (!stands || !parts || parts.host.hidden || parts.host.inert || !parts.away.hidden) return null;
    const { bar, words, count, plan } = parts;
    return { key: now.key, open: bar.open, toggle: bar.line, words, count, rows: plan.list.children };
  }

  App.planBar = Object.freeze({ follow, settle, visibleRows, leads, beside });
})();
