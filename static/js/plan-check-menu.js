// App.planCheckMenu: who checks this one answer (docs/connect.md
// "Prüfer am Knopf"). One press on a row starts that check; the account's
// choice for new answers stays as it is. plan-review.js has the button, knows
// who can check now and starts it; plan-checker.js has the names and reasons.
(function () {
  "use strict";
  const App = window.App;
  // More marks than this take the row's name its room; the sentence below has the number.
  const MARKS = 4;
  let menu = null, button = null;

  function el(tag, className, words = "") {
    const node = document.createElement(tag);
    node.className = className;
    if (words) node.textContent = words;
    return node;
  }
  // Names, and sentences with a name in them, are no texts of the page.
  function given(node) {
    node.translate = false;
    node.dataset.i18nSkip = "";
    return node;
  }

  // What stands at the right of a plan: how much is left, as far as it is
  // known. ChatGPT tells only with an answer: after a while that number is wrong.
  function leftOf(item, device) {
    return item.plan === "chatgpt" && App.limits.ring(item.plan, device.id).state === "old" ? "" : item.left?.words || "";
  }

  // consens' allowance is worth a word only when it runs low.
  function allowance() {
    const view = App.tokenBudget?.view?.();
    return view?.state === "low" && !view.stale ? App.t("{share} left", { share: view.percent }) : "";
  }

  // What consens does differently, as it is with this account's reviewers.
  function factOf({ families = [] }) {
    if (!families.length) return App.t("AIs from other providers");
    return families.length === 1 ? App.t("An AI from another provider")
      : App.t("{count} independent AIs from different providers", { count: families.length });
  }

  function whyNot(item, device) {
    if (item.id === "consens" && item.state === "limited") return App.t("Used up until {time}", { time: App.tokenBudget.resetInfo().clock });
    if (item.state !== "on") return item.state === "gone" ? item.title : item.hint;
    return item.why?.words || App.t("The consens app on {computer} is out of date.", { computer: device.name });
  }

  function marksOf(families) {
    const marks = el("span", "model-picker-preset-marks");
    marks.setAttribute("aria-hidden", "true");
    marks.title = families.map(family => App.modelPrefs.find(pref => pref.provider === family)?.label || family).join(" · ");
    for (const family of families.slice(0, MARKS)) {
      const mark = el("span", "model-picker-preset-mark");
      mark.append(App.createModelMark(family));
      marks.append(mark);
    }
    return marks;
  }

  function row(item, { can, run, device }) {
    const able = can(item.id), consens = item.id === "consens";
    const node = el("button", "bookmark-menu-item reviewer-row");
    node.type = "button";
    node.tabIndex = -1;
    node.setAttribute("role", "menuitem");
    const mark = el("span", "reviewer-mark");
    mark.setAttribute("aria-hidden", "true");
    mark.append(item.plan ? App.createModelMark(item.family) : el("span", "model-picker-consens-mark"));
    const why = able ? "" : whyNot(item, device);
    // A time is short enough for the column of the values.
    const brief = item.state === "limited";
    const value = brief ? why : able ? (consens ? allowance() : leftOf(item, device)) : "";
    const note = able && consens ? factOf(item) : brief ? "" : why;
    const end = el("span", "reviewer-end");
    if (able && item.families?.length) end.append(marksOf(item.families));
    if (value) end.append(given(el("span", "reviewer-value", value)));
    node.append(mark, given(el("span", "reviewer-name", item.name)), end);
    if (note) node.append(given(el("span", "reviewer-note", note)));
    // Not `disabled`: the keyboard and a screen reader would miss the reason.
    if (!able) node.setAttribute("aria-disabled", "true");
    else {
      node.addEventListener("click", () => {
        close({ focus: true });
        run(item.id);
      });
    }
    return node;
  }

  // consens stands apart from the user's own plans, with what goes out below it.
  function apart(item, asked) {
    const part = el("div", "reviewer-apart"), press = row(item, asked);
    part.append(press);
    if (asked.unread && asked.can(item.id)) {
      const out = el("p", "reviewer-out", "The chat up to here goes to consens.");
      out.id = "reviewerOut";
      press.setAttribute("aria-describedby", out.id);
      part.append(out);
    }
    return part;
  }

  function place() {
    if (menu.hasAttribute("data-sheet")) return;
    const from = button.getBoundingClientRect(), gap = 8;
    const up = window.innerHeight - from.bottom < menu.offsetHeight + gap + 8 && from.top > menu.offsetHeight + gap + 8;
    // Its marks stand under the button's mark, unless the window ends before.
    const edge = button.parentElement.querySelector(".plan-check-mark").getBoundingClientRect().left;
    const inset = menu.querySelector(".reviewer-mark").offsetLeft;
    const left = Math.round(Math.max(8, Math.min(edge - inset, window.innerWidth - menu.offsetWidth - 8)));
    menu.style.left = `${left}px`;
    menu.style.setProperty("--popover-origin-x", `${Math.round(from.left + from.width / 2 - left)}px`);
    menu.style.top = `${Math.round(up ? from.top - gap - menu.offsetHeight : from.bottom + gap)}px`;
  }

  function open(from, asked) {
    button = from;
    menu = el("div", "bookmark-menu reviewer-menu");
    menu.setAttribute("role", "menu");
    const head = el("p", "reviewer-head", "This time, check with");
    head.id = "reviewerHead";
    menu.setAttribute("aria-labelledby", head.id);
    menu.tabIndex = -1;
    menu.append(head, ...App.planChecker.byHand(asked).map(item => (item.id === "consens" ? apart : row)(item, asked)));
    App.popover.register(menu, { close });
    App.popover.opened(menu, { trigger: button });
    App.popover.menuKeys(menu, { close, opener: () => button });
    document.body.append(menu);
    button.setAttribute("aria-expanded", "true");
    place();
    menu.focus({ preventScroll: true });
  }

  function close({ focus = false } = {}) {
    if (!menu) return;
    const old = menu;
    menu = null;
    button.setAttribute("aria-expanded", "false");
    App.popover.leave(old, () => { App.popover.unregister(old); old.remove(); });
    if (focus && button.isConnected) button.focus({ preventScroll: true });
  }

  document.addEventListener("pointerdown", event => {
    if (menu && !menu.contains(event.target) && !button.contains(event.target)) close();
  }, { passive: true, capture: true });
  window.addEventListener("resize", () => { if (menu) place(); });
  // The answer it stands at can be drawn anew, or give way to another chat.
  App.connect.subscribe(() => { if (menu && !button.isConnected) close(); });

  App.planCheckMenu = Object.freeze({ toggle: (from, asked) => (menu ? close() : open(from, asked)) });
})();
