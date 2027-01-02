// App.planCheckMenu: who checks this one answer (docs/connect.md
// "Prüfer am Knopf"). One press on a row starts that check; the account's
// choice for new answers stays as it is. plan-checker.js decides who can
// check now. The answer keeps its own choice of model or lineup.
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

  function disclosure(parent, control) {
    const hint = given(el("p", "reviewer-out", App.t(App.planReview.notice)));
    hint.id = `reviewTerms-${crypto.randomUUID()}`;
    control.setAttribute("aria-describedby", hint.id);
    parent.append(hint);
  }

  function disclosure(parent, control) {
    const hint = given(el("p", "reviewer-out", App.t(App.planReview.notice)));
    hint.id = `reviewTerms-${crypto.randomUUID()}`;
    control.setAttribute("aria-describedby", hint.id);
    parent.append(hint);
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

  function row(item, { run, device }) {
    const able = item.state === "on", consens = item.id === "consens";
    const node = el("button", "bookmark-menu-item reviewer-row");
    node.type = "button";
    node.tabIndex = -1;
    node.setAttribute("role", "menuitem");
    const mark = el("span", "reviewer-mark");
    mark.setAttribute("aria-hidden", "true");
    mark.append(item.plan ? App.createModelMark(item.family) : el("span", "model-picker-consens-mark"));
    const why = able ? "" : item.id === "consens" && item.state === "limited" ? App.t("Used up until {time}", { time: App.tokenBudget.resetInfo().clock })
      : item.state === "gone" ? item.title : item.hint;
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

  // consens stands apart from the user's own plans.
  function apart(item, asked) {
    const part = el("div", "reviewer-apart"), press = row(item, asked);
    part.append(press);
    if (item.state === "on") disclosure(part, press);
    if (item.state === "on" || item.state === "gone") {
      const more = el("button", "reviewer-set");
      more.type = "button";
      more.tabIndex = -1;
      more.setAttribute("role", "menuitem");
      more.title = App.t("Choose the AIs");
      more.setAttribute("aria-label", more.title);
      // A sheet has a row for it.
      more.append(el("span", "reviewer-set-name", "Choose the AIs"));
      const marks = press.querySelector(".model-picker-preset-marks");
      // Its room in the row stays, so a long name ends before it.
      if (marks) more.append(marks.cloneNode(true));
      more.append(el("span", "model-picker-option-chevron"));
      press.classList.add("has-set");
      more.addEventListener("click", () => turn(() => drawLineup(asked)));
      part.append(more);
    }
    return part;
  }

  // --- Who reads at consens ------------------------------------------------------

  function lineup(asked) {
    const { plan, check } = asked, wrote = App.connect.PROVIDERS[plan].family;
    const picked = check.pick?.lineup?.comparison_models;
    const on = picked ? Object.keys(picked) : App.planChecker.consensFamilies(null, plan);
    return (App.modelPrefs || []).map(pref => {
      const select = document.getElementById(pref.selectId), mine = pref.provider === wrote, chosen = !mine && on.includes(pref.provider);
      const model = picked?.[pref.provider] || select?.value;
      const option = Array.from(select?.options || []).find(item => item.value === model);
      return { family: pref.provider, label: pref.label, model: App.getModelOptionLabel?.(option) || "", id: model, on: chosen,
        why: mine ? App.t("Wrote this answer") : !model ? App.t("The model you chose is no longer there.")
          : !chosen && on.length >= (App.runFamilyCap?.() ?? Infinity) ? App.t("No more than {count} at once", { count: on.length }) : "" };
    });
  }

  function chooseFamily(asked, family) {
    const models = lineup(asked).filter(item => item.id && (item.family === family ? !item.on : item.on));
    asked.check.pick = { id: "consens", lineup: { comparison_models: Object.fromEntries(models.map(item => [item.family, item.id])) } };
  }

  function familyRow(item, asked) {
    const node = el("button", "bookmark-menu-item reviewer-row reviewer-family");
    node.type = "button";
    node.tabIndex = -1;
    node.dataset.family = item.family;
    node.setAttribute("role", "menuitemcheckbox");
    node.setAttribute("aria-checked", String(item.on));
    const mark = el("span", "reviewer-mark");
    mark.setAttribute("aria-hidden", "true");
    mark.append(App.createModelMark(item.family));
    const end = el("span", "reviewer-end"), check = el("span", "model-picker-row-check");
    check.setAttribute("aria-hidden", "true");
    if (item.why) end.append(given(el("span", "reviewer-value", item.why)));
    else {
      if (item.model) end.append(given(el("span", "reviewer-value", item.model)));
      end.append(check);
    }
    node.append(mark, given(el("span", "reviewer-name", item.label)), end);
    if (item.why) node.setAttribute("aria-disabled", "true");
    else {
      node.addEventListener("click", () => {
        chooseFamily(asked, item.family);
        drawLineup(asked);
        menu.querySelector(`[data-family="${item.family}"]`)?.focus({ preventScroll: true });
      });
    }
    return node;
  }

  function drawLineup(asked) {
    const back = el("button", "bookmark-menu-item reviewer-back", "consens checks with");
    back.type = "button";
    back.tabIndex = -1;
    back.setAttribute("role", "menuitem");
    back.setAttribute("aria-label", App.t("Back"));
    back.prepend(el("span", "model-picker-option-chevron is-back"));
    back.addEventListener("click", () => {
      turn(() => drawChoice(asked), { back: true });
      menu.querySelector(".reviewer-set")?.focus({ preventScroll: true });
    });
    const families = lineup(asked), count = families.filter(item => item.on).length;
    const foot = el("div", "reviewer-foot"), able = asked.current("consens") && count > 0;
    if (!count) foot.append(el("p", "reviewer-out", "Choose at least one AI to check the answer."));
    else if (!able) foot.append(el("p", "reviewer-out", "Choose another reviewer for this answer."));
    else {
      const go = given(el("button", "connect-btn is-small reviewer-go",
        App.t("Check with {model}", { model: count === 1 ? App.t("1 AI") : App.t("{count} AIs", { count }) })));
      go.type = "button";
      go.tabIndex = -1;
      go.setAttribute("role", "menuitem");
      disclosure(foot, go);
      go.addEventListener("click", () => {
        close({ focus: true });
        asked.run("consens");
      });
      foot.append(go);
    }
    if (asked.choose && !able) {
      for (const item of App.planChecker.byHand(asked.check)) {
        if (!item.plan || item.state !== "on") continue;
        const alternative = row(item, asked);
        alternative.classList.add("reviewer-alternative");
        alternative.querySelector(".reviewer-name").textContent = App.t("Have {provider} check this", { provider: item.name });
        foot.append(alternative);
      }
    }
    menu.removeAttribute("aria-labelledby");
    menu.setAttribute("aria-label", App.t("consens checks with"));
    const rows = el("div", "reviewer-families"), top = menu.querySelector(".reviewer-families")?.scrollTop || 0;
    rows.setAttribute("role", "none");
    rows.append(...families.map(item => familyRow(item, asked)));
    if (asked.choose) {
      menu.replaceChildren(el("p", "reviewer-head", "consens checks with"), rows, foot);
    } else menu.replaceChildren(back, rows, foot);
    place();
    rows.scrollTop = top;
  }

  function drawChoice(asked) {
    const head = el("p", "reviewer-head", "This time, check with");
    head.id = "reviewerHead";
    menu.setAttribute("aria-labelledby", head.id);
    menu.replaceChildren(head, ...App.planChecker.byHand(asked.check).map(item => (item.id === "consens" ? apart : row)(item, asked)));
    place();
  }

  // On a phone the other level slides in, as in every sheet.
  function turn(draw, options) {
    App.popover.turn(menu, draw, options);
    menu.focus({ preventScroll: true });
  }

  function place() {
    if (!menu.isConnected || menu.hasAttribute("data-sheet")) return;
    const from = button.getBoundingClientRect(), gap = 8;
    menu.style.maxHeight = "";
    const under = window.innerHeight - from.bottom - gap - 8, over = from.top - gap - 8;
    const up = under < menu.offsetHeight && over > under;
    menu.style.maxHeight = `${Math.max(up ? over : under, 200)}px`;
    // Its marks stand under the button's mark, unless the window ends before.
    const edge = button.parentElement.querySelector(".plan-check-mark")?.getBoundingClientRect().left ?? from.left;
    const inset = menu.querySelector(".reviewer-row > .reviewer-mark")?.offsetLeft || 0;
    const left = Math.round(Math.max(8, Math.min(edge - inset, window.innerWidth - menu.offsetWidth - 8)));
    menu.style.left = `${left}px`;
    menu.style.setProperty("--popover-origin-x", `${Math.round(from.left + from.width / 2 - left)}px`);
    menu.style.top = `${Math.round(up ? from.top - gap - menu.offsetHeight : from.bottom + gap)}px`;
  }

  // The composer may already belong to a different computer or writer.
  function drawModels(asked) {
    const { check, choose } = asked;
    const all = App.planChecker.byHand(check), source = all.find(item => item.id === choose);
    const head = el("p", "reviewer-head", App.t("Choose a reviewer"));
    const rows = source.models.map(model => {
      const node = el("button", "bookmark-menu-item reviewer-row");
      node.type = "button";
      node.tabIndex = -1;
      node.dataset.model = model.id;
      node.setAttribute("role", "menuitem");
      const mark = el("span", "reviewer-mark");
      mark.append(App.createModelMark(source.family));
      node.append(mark, given(el("span", "reviewer-name", model.label)));
      if (model.rejected) node.setAttribute("aria-disabled", "true");
      else node.addEventListener("click", () => {
        check.pick = { id: choose, model: model.id };
        close({ focus: true });
      });
      return node;
    });
    menu.replaceChildren(head, ...rows, ...all.filter(item => item.state === "on").map(item => item.plan ? row(item, asked) : apart(item, asked)));
    menu.setAttribute("aria-label", head.textContent);
  }

  function open(from, { choose, check, start }) {
    const device = App.connect.devices().find(item => item.id === check.device);
    const current = id => App.planChecker.byHand(check).find(item => item.id === id && item.state === "on");
    if (!device || !from.isConnected || (choose && !App.planChecker.byHand(check).some(item => item.id === choose))) return;
    const asked = { choose, check, plan: check.writer, device, current,
      run(id) {
        const picked = current(id);
        if (picked) start(picked);
      } };
    button = from;
    menu = el("div", "bookmark-menu reviewer-menu");
    menu.setAttribute("role", "menu");
    menu.tabIndex = -1;
    if (!choose) drawChoice(asked); else if (choose === "consens") drawLineup(asked); else drawModels(asked);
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
    const old = menu, row = button.closest(".plan-check");
    menu = null;
    button.setAttribute("aria-expanded", "false");
    App.planReview.refresh();
    App.popover.leave(old, () => { App.popover.unregister(old); old.remove(); });
    if (focus) (button.isConnected ? button : row?.querySelector(".plan-check-press, .plan-check-more"))?.focus({ preventScroll: true });
  }

  document.addEventListener("pointerdown", event => {
    if (menu && !menu.contains(event.target) && !button.contains(event.target)) close();
  }, { passive: true, capture: true });
  window.addEventListener("resize", () => { if (menu) place(); });
  // The answer it stands at can be drawn anew, or give way to another chat.
  App.connect.subscribe(() => { if (menu && !button.isConnected) close(); });

  App.planCheckMenu = Object.freeze({ toggle: (from, asked) => (menu ? close() : open(from, asked)) });
})();
