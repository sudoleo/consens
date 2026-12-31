// =====================================================================
// native-pull.js
// The iPhone app's lists, pulled down past their top, ask for what is new:
// History, Tasks, Projects and All chats compare with the server
// (App.accountLine.refresh), Scheduled loads its Watches again. They stay
// current by themselves; the pull is for whoever wants to be sure.
//
// iOS moves the list and shows how far through its scroll position, which is
// negative past the top. Nothing here holds a touch or draws a frame: the
// ring follows that position, and once the finger is gone a strip keeps its
// place until the answer is there.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const root = document.documentElement;
  // As far as iOS lets its own lists be pulled before they load.
  const FAR = 84;
  // A ring that is gone at once looks like nothing was asked.
  const LEAST_MS = 600;
  const LISTS = ["tasksPage", "projectsPage", "chatsPage"];
  let pull = null;
  let touching = false;

  function place(target) {
    if (!root.classList.contains("native-tabs-ready") || !window.auth?.currentUser) return null;
    const compare = () => App.accountLine?.refresh?.();
    const history = target.closest?.("#appSidebar .sidebar-content");
    if (history) return { host: history, top: () => history.scrollTop, run: compare };
    const page = target.closest?.("main.watch-page");
    const host = page?.querySelector(":scope > .watch-page-inner");
    if (!host || document.querySelector("#appSidebar.active")) return null;
    if (page.id === "watchDashboard") return { host, top: () => window.scrollY, run: () => App.watchDashboard?.renew?.() };
    return LISTS.includes(page.id) ? { host, top: () => window.scrollY, run: compare } : null;
  }

  function remove() {
    pull?.box?.remove();
    pull = null;
  }

  function draw() {
    const past = -pull.top();
    if (!pull.box) {
      if (past < 4) return;
      pull.box = document.createElement("div");
      pull.box.className = "native-pull";
      pull.box.setAttribute("aria-hidden", "true");
      pull.box.append(Object.assign(document.createElement("span"), { className: "spinner" }));
      pull.host.prepend(pull.box);
    }
    if (pull.busy) return;
    pull.box.style.setProperty("--pull", Math.max(0, Math.min(1, past / FAR)).toFixed(3));
    if (touching && past >= FAR) load(pull);
    else if (!touching && past <= 0) remove();
  }

  async function load(one) {
    one.busy = true;
    one.box.classList.add("is-busy");
    App.haptic?.("light");
    const [done] = await Promise.all([Promise.resolve().then(one.run).catch(() => false),
      new Promise(resolve => setTimeout(resolve, LEAST_MS))]);
    if (done === false) App.showPopup?.("This list couldn’t be refreshed. Try again.");
    one.box.classList.add("is-over");
    one.box.classList.remove("is-held");
    setTimeout(() => { one.box.remove(); if (pull === one) pull = null; }, App.motion?.reduced?.() ? 0 : 260);
  }

  document.addEventListener("touchstart", event => {
    touching = true;
    if (pull?.busy || event.touches.length !== 1) return;
    remove();
    const found = place(event.target);
    if (found && found.top() <= 0) pull = found;
  }, { passive: true, capture: true });
  // A list and the page both: neither lets its scroll events bubble that far.
  window.addEventListener("scroll", () => { if (pull) draw(); }, { passive: true, capture: true });
  for (const type of ["touchend", "touchcancel"]) document.addEventListener(type, event => {
    if (event.touches.length) return;
    touching = false;
    if (!pull) return;
    if (pull.busy) pull.box.classList.toggle("is-held", !pull.box.classList.contains("is-over"));
    else if (!pull.box || pull.top() >= 0) remove();
  }, { passive: true, capture: true });
})();
