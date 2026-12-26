// App.planHint: for an account that may use its own Claude or ChatGPT plan and
// has connected no computer (docs/connect.md, "Der Einstieg"): one line on the
// empty start screen, put away for good with its ×, and a row in the account
// menu that stays. plan-offer.js loads this file only then.
(function () {
  "use strict";
  const App = window.App;
  const { connect, userSettings } = App;
  const { PROVIDERS } = connect;
  let line = null, drawn = "";

  const open = opener => App.connectSetup?.open({ opener });
  // A computer that is only switched off is known, and none of this is for it.
  const nothingYet = () => connect.status() === "ready" && connect.allowed().length > 0 && !connect.devices().length && !connect.inUse();

  // Until the account's settings are here, "put away" is not known. The start
  // screen of the iPhone app is only its field; the model menu says it there.
  function due() {
    const { uid, loaded } = userSettings.status();
    return nothingYet() && loaded && uid === connect.user() && userSettings.get("plan_hint_hidden") !== true && !App.native;
  }

  function node(tag, className, ...children) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.append(...children);
    return element;
  }
  function button(className, label, run, ...children) {
    const element = node("button", className, ...children);
    element.type = "button";
    element.setAttribute("aria-label", label);
    element.addEventListener("click", run);
    return element;
  }
  function icon(path) {
    const holder = document.createElement("template");
    holder.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${path}"/></svg>`;
    return holder.content.firstChild;
  }

  function putAway(event) {
    userSettings.set("plan_hint_hidden", true);
    // With the keyboard the focus goes on to the field. After a tap it stays
    // away: on a phone it would open the keyboard.
    if (event.detail === 0) document.getElementById("questionInput")?.focus({ preventScroll: true });
  }

  function draw(plans) {
    const marks = node("span", "start-plans-marks", ...plans.map(plan => App.createModelMark(PROVIDERS[plan].family)));
    marks.setAttribute("aria-hidden", "true");
    const title = node("p", "start-plans-title", plans.length > 1 ? "Use your Claude and ChatGPT plans in consens"
      : plans[0] === "claude" ? "Use your Claude plan in consens" : "Use your ChatGPT plan in consens");
    title.id = "planHintTitle";
    const label = connect.connectLabel();
    const way = button("connect-btn is-small is-light start-plans-connect", label, () => open(way),
      node("span", "start-plans-word", "Connect"), node("span", "start-plans-label", label));
    way.setAttribute("aria-haspopup", "dialog");
    const close = button("start-plans-close", "Don’t show this again", putAway, icon("M6 6l12 12M18 6L6 18"));
    close.title = "Don’t show this again";
    const box = node("div", "start-plans-box", marks, node("div", "start-plans-words", title,
      node("p", "start-plans-why", "The AI can then work in folders on your computer and doesn’t use your consens allowance.")), way, close);
    const section = node("section", "start-plans", box);
    section.id = "planHint";
    section.hidden = true;
    section.setAttribute("aria-labelledby", title.id);
    return section;
  }

  function sync() {
    const show = due();
    const plans = connect.allowed();
    if (show && drawn !== plans.join()) {
      line?.remove();
      line = draw(plans);
      drawn = plans.join();
      document.getElementById("composerStarters")?.after(line);
    }
    if (line && line.hidden === show) line.hidden = !show;
  }

  // firebase.js, as the account menu opens.
  function menuRow(menu, opener, close) {
    menu.querySelector(".start-plans-row")?.remove();
    if (!nothingYet()) return;
    const label = connect.connectLabel();
    const row = button("bookmark-menu-item start-plans-row", label, event => {
      event.stopPropagation();
      close();
      open(opener);
    }, icon("M9 3v5M15 3v5M6 8h12v3.5a6 6 0 0 1-12 0zM12 17.5V21"), node("span", "", label));
    row.setAttribute("role", "menuitem");
    row.tabIndex = -1;
    menu.querySelector("#websiteLink")?.before(row);
  }

  // Not from inside the news itself: the other surfaces read it first.
  const later = () => setTimeout(sync, 0);
  connect.subscribe(later);
  userSettings.onChange(["plan_hint_hidden"], later);
  window.addEventListener("consensio:settings-loaded", later);
  sync();

  App.planHint = Object.freeze({ menuRow });
})();
