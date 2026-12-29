// App.planBar: the plan of the run on the page (update_plan, or the list Claude
// Code and Codex keep), in one place for as long as it goes on: a line at the
// top of the message field with the step at work (field-bar.js), and over it all
// of them after a click. In the history the plan stands once, where it was made
// (agent-activity.js).
// A quiet button puts it into the panel beside the chat instead (connect-panel.js,
// on the servers' chats agent-delegation.js), another one there back over the
// field. The choice holds for this browser. Only a panel that stands beside the
// chat shows the plan: closed, or over the chat on a narrow window, it would
// hide it, and the plan is over the field.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const LIST = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.2l1.7 1.7L8.8 5.6M12.5 7.3H20M4 16.2l1.7 1.7 3.1-3.3M12.5 16.3H20"/></svg>';

  const KEPT = "consensio.planBeside";
  const frame = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.25"/>';
  const BESIDE = `${frame}<path d="M9.75 2.75v10.5"/></svg>`, OVER_FIELD = `${frame}<path d="M1.75 9.25h12.5"/></svg>`;
  const wideQuery = window.matchMedia?.("(min-width: 1200px)");

  let parts = null, side = null;
  // The run on the page: { key, shown }, `shown` its plan as it is drawn.
  let now = null;
  // How many steps the plan over the field has, 0 while it is not there.
  let stands = 0;
  let beside = false;
  try { beside = localStorage.getItem(KEPT) === "on"; } catch (_) { /* over the field then */ }

  function span(className, skip = false) {
    const node = document.createElement("span");
    node.className = className;
    if (skip) { node.translate = false; node.dataset.i18nSkip = ""; }
    return node;
  }
  function mover(glyph, label, value) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "plan-move";
    button.innerHTML = glyph;
    button.title = App.t(label);
    button.setAttribute("aria-label", App.t(label));
    button.addEventListener("click", () => move(value));
    return button;
  }

  function build() {
    const host = document.getElementById("planBar");
    if (!host || parts?.host === host) return parts;
    const plan = App.agentActivity.planList();
    const mark = span("plan-bar-mark"), words = span("helper-bar-words plan-bar-words", true), count = span("plan-bar-count", true);
    mark.innerHTML = LIST;
    mark.setAttribute("aria-hidden", "true");
    const bar = App.fieldBar.create(host, { id: "planBarList", kept: "consensio.planBar", label: "Plan", rows: plan.list, line: [mark, words, count] });
    const away = mover(BESIDE, "Show the plan beside the chat", true);
    host.append(away);
    return parts = { host, bar, plan, words, count, away };
  }
  function buildSide() {
    if (side) return side;
    const root = document.createElement("section"), head = document.createElement("div"), title = document.createElement("h3");
    const plan = App.agentActivity.planList(), count = span("plan-bar-count", true);
    const back = mover(OVER_FIELD, "Show the plan over the message field", false);
    root.className = "plan-side";
    head.className = "plan-side-head";
    title.id = "planSideTitle";
    title.textContent = App.t("Plan");
    root.setAttribute("aria-labelledby", title.id);
    head.append(title, count, back);
    root.append(head, plan.list);
    return side = { root, plan, count, back };
  }

  // --- Where it can stand ------------------------------------------------------------

  // The panel of the chat on the page that has room for the plan.
  function home() {
    if (wideQuery && !wideQuery.matches) return null;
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
    beside = value;
    try { localStorage.setItem(KEPT, value ? "on" : "off"); } catch (_) { /* for this page then */ }
    if (value && !slot()) home()?.open();
    put(true);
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
    const { root, plan, count } = buildSide();
    plan.update(items);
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

  // `same`: the run was on the page before, so the line may glide.
  function put(same) {
    const shown = now?.shown, place = shown && beside ? slot() : null;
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
  wideQuery?.addEventListener?.("change", settle);

  function visibleRows() {
    if (!stands || !parts || parts.host.hidden || parts.host.inert || !parts.away.hidden) return null;
    const { bar, words, count, plan } = parts;
    return { key: now.key, open: bar.open, toggle: bar.line, words, count, rows: plan.list.children };
  }

  App.planBar = Object.freeze({ follow, settle, visibleRows });
})();
