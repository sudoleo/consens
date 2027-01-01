// =====================================================================
// later.js
// Surfaces that few visits open (Settings, Watches, the file preview …) are
// not part of the start: their scripts and styles are groups of their own in
// bundles.json ("later") and come when they are first wanted.
//
// What stands in the page until then is written next to the group's files:
//   opens     what a click has to wait for. The click is held, the group
//             loads, the click goes on. Pointing at it, touching it or
//             reaching it with the keyboard already starts loading.
//   paths     the addresses whose page it is: there the page itself asks for
//             its sheets and the group loads at once.
//   when      a selector: the group loads right after the first picture where
//             the page matches it.
//   wakes     what else shows that it will be wanted, as [event, selector].
//             The event goes its way; the group looks for itself, once it is
//             there, at what it missed.
//   rest      it runs by itself once the page has come to rest: for what
//             listens to the page and has no opener of its own.
//   provides  the group's App.* names, so no caller has to know whether it is
//             there: `waits` lists the functions that load it first and
//             answer with a promise, `until` what the others answer meanwhile.
// The group's own files replace these names when they run. They run after
// everything else, so they may use any other App.* name at once; no file of the
// start may use theirs while it is itself being run.
//
// Once the page has come to rest (and, with afterInput, the user has typed)
// it fetches the files of every group without
// running them. They never change under their URL, so the browser keeps them:
// the first click needs no network, also offline and after a deploy. The same
// goes for pictures the page marks as lazy.
//
// App.later:
//   load(name, { quiet, shown })
//                resolves to true once the group is there, or to false after
//                saying why it is not. It never rejects. `quiet` says nothing:
//                nobody asked for it. `shown`: its place already shows that it
//                is on its way.
//   before(element)
//                null, or while a click on it would be held: load() for all
//                it waits for. A script that clicks and goes on asks first,
//                or the click arrives after what the script did next.
//   ready(name)  whether it is there (also when the page has no such group)
//   pointer(name)  "touch", "pen" or "mouse" that woke it, else "": the group
//                came too late to hear it.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const WARM_AFTER_MS = 2500;
  const RETRY_MS = 600;
  const SLOW_MS = 700;

  function described() {
    try { return JSON.parse(document.getElementById("laterGroups")?.dataset.groups || "[]"); } catch (_) { return []; }
  }
  const groups = new Map(described().map(group => [group.name, { ...group, loading: null, ready: false }]));

  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  // Asking for files while the app starts costs the start more than the files
  // do: what nobody waits for asks after the first picture. A page opened in
  // the background has none.
  const painted = new Promise(resolve => {
    window.requestAnimationFrame?.(() => setTimeout(resolve));
    setTimeout(resolve, 1000);
  });
  function add(tag, attributes, place, timeout = 0) {
    return new Promise((resolve, reject) => {
      const node = Object.assign(document.createElement(tag), attributes);
      const timer = timeout && setTimeout(() => node.onerror(), timeout);
      node.onload = () => { clearTimeout(timer); resolve(); };
      node.onerror = () => { clearTimeout(timer); node.remove(); reject(new Error("not loaded")); };
      place(node);
    });
  }
  // After the app's own sheet, before what others add to the head, and among
  // the groups' sheets in the order of bundles.json: which rule has the last
  // word must not depend on what somebody opens first.
  const sheets = described().flatMap(group => group.styles);
  const rank = link => sheets.indexOf(link.getAttribute("href"));
  function placeSheet(node) {
    node.dataset.later = "";
    const before = [...document.querySelectorAll("link[data-later]")].filter(link => rank(link) < rank(node)).at(-1)
      || document.querySelector("link[rel='stylesheet']");
    if (before) before.after(node); else document.head.append(node);
  }
  // One after the other. What has arrived leaves the list: after a failure
  // nothing runs twice.
  async function fetchGroup(group) {
    const helper = group.name === "helper-window";
    const timeout = helper ? 7000 : 0;
    group.styles = group.styles.filter(href => !document.querySelector(`link[data-later][href="${href}"]`));
    while (group.styles.length) {
      await add("link", { rel: "stylesheet", href: group.styles[0] }, placeSheet, timeout);
      group.styles.shift();
    }
    while (group.scripts.length) {
      // A stalled ordered script would also block its replacement. This group
      // has a single, idempotent module and owns an inline retry action.
      await add("script", { src: group.scripts[0], async: helper }, node => document.head.append(node), timeout);
      group.scripts.shift();
    }
  }

  // The reason, asked only after a failure: a page from before a few deploys
  // asks for files the server no longer has.
  function connectionError() {
    App.toast?.({ message: "This part couldn’t be loaded. Check your connection and try again.", key: "later", tone: "error" });
  }
  function temporary() {
    if (!App.temporaryChat?.shown?.()) return false;
    App.toast?.({ message: "consens.io was updated. Reloading would end this temporary chat. Finish it first.", key: "later", tone: "error" });
    return true;
  }
  async function say(group) {
    const url = group.styles[0] || group.scripts[0];
    const generation = App.authState?.generation;
    const current = () => !group.ready && generation === App.authState?.generation;
    const response = await fetch(url, { method: "HEAD", cache: "no-store" }).catch(() => null);
    if (!current()) return;
    if (response?.status !== 404 || navigator.onLine === false) return connectionError();
    if (temporary()) return;
    async function reload(handle) {
      if (!current() || temporary()) return;
      if (navigator.onLine === false) return connectionError();
      const saved = await App.composerDrafts.saveForReload();
      if (handle?.ended || !current() || temporary()) return;
      if (navigator.onLine === false) return connectionError();
      if (!saved) {
        App.toast?.({ message: "Your draft may be lost if you reload. The page stayed open. Save your work and try again.", key: "later", tone: "error" });
        return;
      }
      window.location.reload();
    }
    App.toast?.({ message: "consens.io was updated. Reload the page to go on.", key: "later", tone: "error",
      action: { label: "Reload", onAction: reload } });
  }

  function start(group) {
    group.loading ||= fetchGroup(group)
      .catch(() => wait(RETRY_MS).then(() => fetchGroup(group)))
      .then(() => {
        group.ready = true;
        window.dispatchEvent(new CustomEvent("consensio:later-ready", { detail: { name: group.name } }));
        return true;
      }, () => { group.loading = null; return false; });
    return group.loading;
  }
  // One line for all that is being waited for, once it takes long.
  let waiting = 0, slow = null, line = null;
  function patiently(promise) {
    waiting += 1;
    slow ||= setTimeout(() => { line = App.toast?.({ message: "Loading…", duration: Infinity }); }, SLOW_MS);
    return promise.finally(() => {
      waiting -= 1;
      if (waiting) return;
      clearTimeout(slow);
      line?.cancel();
      slow = line = null;
    });
  }
  async function load(name, { quiet = false, shown = false } = {}) {
    const group = groups.get(name);
    if (!group || group.ready) return true;
    if (quiet) await painted;
    if (await (quiet || shown ? start(group) : patiently(start(group)))) return true;
    if (quiet) return false;
    // Several waiting for the same group say it once.
    group.said ||= say(group).finally(() => { group.said = null; });
    await group.said;
    return false;
  }

  for (const group of groups.values()) {
    for (const [name, { waits = [], until = {} }] of Object.entries(group.provides || {})) {
      const place = App[name] = {};
      for (const [method, answer] of Object.entries(until)) place[method] = () => answer;
      for (const method of waits) {
        place[method] = async (...given) => (await load(group.name) && App[name] !== place ? App[name][method](...given) : undefined);
      }
    }
  }

  // --- A click that has to wait ---------------------------------------------
  // { opener, names }: what a click on `target` is on and the groups it waits for.
  const wanted = target => {
    if (!(target instanceof Element)) return null;
    let opener = null;
    const names = [];
    for (const group of groups.values()) {
      const found = !group.ready && group.opens?.length && target.closest(group.opens.join(","));
      if (!found) continue;
      opener ||= found;
      names.push(group.name);
    }
    return opener && { opener, names };
  };
  const loadAll = names => Promise.all(names.map(name => load(name))).then(there => there.every(Boolean));
  const before = element => {
    const found = wanted(element);
    return found && loadAll(found.names);
  };
  const held = new Set();
  window.addEventListener("click", event => {
    const found = wanted(event.target);
    if (!found) return;
    const { names, opener } = found;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (held.has(opener)) return;
    held.add(opener);
    const target = event.target;
    const again = new MouseEvent("click", { bubbles: true, cancelable: true, view: window, detail: event.detail,
      clientX: event.clientX, clientY: event.clientY, metaKey: event.metaKey, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey });
    loadAll(names).then(there => {
      held.delete(opener);
      if (there && target.isConnected) target.dispatchEvent(again);
    });
  }, true);
  const ahead = event => {
    const found = wanted(event.target);
    if (found) for (const name of found.names) start(groups.get(name));
  };
  for (const type of ["pointerover", "pointerdown", "focusin"]) document.addEventListener(type, ahead, { capture: true, passive: true });
  for (const group of groups.values()) {
    for (const [type, selector] of group.wakes || []) {
      const wake = event => {
        const element = event.target instanceof Element ? event.target : event.target?.parentElement;
        if (!element?.closest(selector)) return;
        document.removeEventListener(type, wake, true);
        group.pointer = event.pointerType || "";
        start(group);
      };
      document.addEventListener(type, wake, { capture: true, passive: true });
    }
  }

  // --- Ahead of the first click -----------------------------------------------
  const idle = window.requestIdleCallback ? run => window.requestIdleCallback(run, { timeout: 5000 }) : run => setTimeout(run, 200);
  // An explicit open always wins. Only speculative transfers for closed
  // details wait until typing starts, even on a page left idle for minutes.
  const firstInput = new Promise(resolve => {
    function typed(event) {
      // Restoring drafts and setting the model dispatch plain Events too.
      if (!(event instanceof InputEvent) && !App.nativeChat?.isEdit?.(event)) return;
      document.removeEventListener("input", typed, true);
      resolve();
    }
    document.addEventListener("input", typed, true);
  });
  async function warm() {
    for (const group of groups.values()) {
      if (!group.rest || group.ready) continue;
      await new Promise(idle);
      await start(group);
    }
    if (navigator.connection?.saveData) return;
    for (const image of document.querySelectorAll("img[loading=lazy]")) image.setAttribute("loading", "eager");
    const all = [...groups.values()];
    await cache(all.filter(group => !group.afterInput));
    await firstInput;
    await cache(all.filter(group => group.afterInput));
  }
  async function cache(list) {
    for (const group of list) {
      // Files by their own names (no build) are asked for again each time.
      if (group.ready || group.loading || group.scripts.length !== 1) continue;
      await new Promise(idle);
      if (group.ready || group.loading) continue;
      await Promise.all([...group.styles, ...group.scripts].map(url =>
        fetch(url, { priority: "low" }).then(response => response.blob()).catch(() => {})));
    }
  }
  for (const group of groups.values()) {
    if (group.paths?.includes(window.location.pathname)) start(group);
    else if (group.when) painted.then(() => { if (document.querySelector(group.when)) start(group); });
  }
  if (groups.size) {
    const rest = () => setTimeout(warm, WARM_AFTER_MS);
    if (document.readyState === "complete") rest();
    else window.addEventListener("load", rest, { once: true });
  }

  App.later = Object.freeze({ load, before, ready: name => !groups.has(name) || groups.get(name).ready,
    pointer: name => groups.get(name)?.pointer || "" });
})();
