// App.planCheckMenu: who checks this one answer (docs/connect.md
// "Prüfer am Knopf"). One press on a row starts that check; the account's
// choice for new answers stays as it is. plan-review.js has the button, knows
// who can check now and starts it; plan-checker.js has the names and reasons.
(function () {
  "use strict";
  const App = window.App;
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

  function noteOf(item, able, unread) {
    if (!able) return item.state === "gone" ? item.title : item.hint;
    if (item.id !== "consens") return item.hint;
    // How many read it is known only once the server named them.
    return unread ? App.t(unread) : [item.hint, item.model?.label].filter(Boolean).join(", ");
  }

  function row(item, { can, unread, run }) {
    const able = can(item.id);
    const node = el("button", "bookmark-menu-item reviewer-row");
    node.type = "button";
    node.tabIndex = -1;
    node.setAttribute("role", "menuitem");
    const mark = el("span", "reviewer-mark");
    mark.setAttribute("aria-hidden", "true");
    mark.append(item.plan ? App.createModelMark(item.family) : el("span", "model-picker-consens-mark"));
    const words = el("span", "reviewer-words");
    words.append(given(el("span", "reviewer-name", item.name)), given(el("small", "reviewer-note", noteOf(item, able, unread))));
    node.append(mark, words);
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

  function place() {
    if (menu.hasAttribute("data-sheet")) return;
    const from = button.getBoundingClientRect(), gap = 6;
    const up = window.innerHeight - from.bottom < menu.offsetHeight + gap + 8 && from.top > menu.offsetHeight + gap + 8;
    // It begins where the whole button begins, and stays in a narrow window.
    const { left } = button.parentElement.getBoundingClientRect();
    menu.style.left = `${Math.round(Math.max(8, Math.min(left, window.innerWidth - menu.offsetWidth - 8)))}px`;
    menu.style.top = `${Math.round(up ? from.top - gap - menu.offsetHeight : from.bottom + gap)}px`;
  }

  function open(from, asked) {
    button = from;
    menu = el("div", "bookmark-menu reviewer-menu");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", App.t("Choose a reviewer"));
    menu.tabIndex = -1;
    menu.append(...App.planChecker.byHand(asked).map(item => row(item, asked)));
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
