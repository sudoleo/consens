// App.chatOutline: the questions of a long chat as fine lines at the left edge
// of the chat, one each, for a pointer in a window with room for them
// (chat-outline in layout.css). Bright are those whose question or answer is on
// the screen. Under the pointer or the keyboard the lines become a list of the
// questions; a click goes to one. It names what stands on the page:
// earlier messages join as they are loaded (thread-history.js).
// Loaded after chat-scroll.js.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const LEAST = 4;
  // A question is the one being read from this share of the window upwards.
  const READING = .4;
  // Room above the question a click goes to: the bar with the chat's name.
  const ABOVE = 72;
  const wide = window.matchMedia?.("(min-width: 1200px)"), pointer = window.matchMedia?.("(hover: hover) and (pointer: fine)");
  const page = document.getElementById("appMain"), history = document.getElementById("threadHistory"), ask = document.getElementById("threadAsk");
  if (!wide || !pointer || !page || !history || !ask) return;

  let nav = null, list = null, frame = 0, ticking = 0;
  let stops = [];

  const clean = value => String(value || "").replace(/\s+/g, " ").trim();
  // Those whose turns are not built yet (thread-history.js) have no place of their own: `at` is null until they are reached.
  function questions() {
    const waiting = history.hidden ? [] : (App.followup?.waitingTurns?.() || []).map(({ id, question }) => ({ id, at: null, text: clean(question) }));
    const found = [...history.querySelectorAll(":scope > .thread-history-turn > .thread-history-question:not(.is-letter)")];
    if (!ask.hidden) found.push(ask);
    const built = found.filter(at => !at.closest("[hidden]"))
      .map(at => ({ id: at.parentNode.dataset?.turnId || "", at, text: clean(at.querySelector("[data-question]")?.dataset.question) }));
    return [...waiting, ...built].filter(({ text }) => text);
  }

  // As a search hit is reached (chat-search.js): the place is read anew while what stands above it is still being built.
  async function go({ id, at }) {
    const registry = App.runRegistry, intent = registry?.intent?.();
    if (!at) {
      await App.followup?.reach?.(id).catch(() => {});
      at = history.querySelector(`:scope > [data-turn-id="${CSS.escape(id)}"] > .thread-history-question`);
      if (!at || intent !== registry?.intent?.()) return;
    }
    const place = () => (at.isConnected ? Math.max(0, at.getBoundingClientRect().top + window.scrollY - ABOVE) : null);
    const chat = registry?.visible?.() ? "" : registry?.getSelectedConversationIdentity?.()?.bookmarkId;
    if (chat && App.chatScroll?.returnTo) {
      App.chatScroll.returnTo(place, chat);
      App.chatScroll.opened();
    } else window.scrollTo({ top: place(), behavior: "auto" });
  }

  function build() {
    nav = document.createElement("nav");
    nav.className = "chat-outline";
    nav.setAttribute("aria-label", App.t("Your messages in this chat"));
    list = document.createElement("div");
    list.className = "chat-outline-list";
    nav.append(list);
    list.addEventListener("click", event => {
      const button = event.target.closest("button"), stop = stops[[...list.children].indexOf(button)];
      // The list stands open around the focus: after a click it closes as the pointer leaves.
      if (event.detail) button?.blur();
      if (stop) go(stop);
    });
    list.addEventListener("pointerenter", enter);
    list.addEventListener("pointerleave", leave);
    list.addEventListener("pointercancel", leave);
    // Expanding on mouse focus would move the button between press and click.
    list.addEventListener("mousedown", event => {
      if (event.button === 0 && !list.matches(".is-open, :focus-within")) {
        clearTimeout(delay);
        event.preventDefault();
      }
    });
    list.addEventListener("focusin", event => { if (event.target.matches(":focus-visible")) reset(); });
    list.addEventListener("scroll", earlier, { passive: true });
    page.prepend(nav);
    if (!window.ResizeObserver) return;
    let width = 0;
    new ResizeObserver(() => {
      if (width === document.body.clientWidth) return;
      width = document.body.clientWidth;
      nav.style.setProperty("--outline-page", `${width}px`);
    }).observe(document.body);
  }

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let delay, motion;
  function reset() {
    clearTimeout(delay);
    motion?.cancel();
    motion = null;
    list.classList.remove("is-open");
  }
  function enter(event) {
    if (event.pointerType === "touch") return;
    if (motion) {
      // Return along the same curve if the pointer grazes the edge.
      if (motion.playbackRate < 0) motion.reverse();
      return;
    }
    clearTimeout(delay);
    delay = setTimeout(() => {
      if (nav.hidden || list.matches(":focus-within")) return;
      list.classList.add("is-open");
      const here = list.querySelector("[aria-current]");
      if (here) list.scrollTop = here.offsetTop - (list.clientHeight - here.offsetHeight) / 2;
      if (!reduced.matches && list.animate) {
        motion = list.animate({ opacity: [0, 1], scale: [".99", "1"] }, { duration: 140, easing: "ease-out" });
        motion.onfinish = () => { if (motion?.playbackRate < 0) reset(); };
      }
      earlier();
    }, 160);
  }
  function leave() {
    clearTimeout(delay);
    if (!motion || reduced.matches) reset();
    else if (motion.playbackRate > 0) motion.reverse();
  }

  // The page holds the newest messages; those before them come as the reader gets to the top of the list.
  let asking = false;
  async function earlier() {
    if (asking || list.scrollTop > 40 || !list.matches(":hover:is(.is-open, :focus-within)")) return;
    asking = true;
    const more = await App.followup?.further?.();
    asking = false;
    if (more && !frame) draw();
  }

  function mark() {
    ticking = 0;
    if (!nav || nav.hidden) return;
    const line = window.innerHeight * READING;
    const tops = stops.map(({ at }) => (at ? at.getBoundingClientRect().top : null)), first = tops.findIndex(top => top !== null);
    let here = Math.max(0, first - 1);
    tops.forEach((top, index) => { if (top !== null && top <= line) here = index; });
    [...list.children].forEach((button, index) => {
      // A turn reaches to where the next one begins.
      const seen = tops[index] !== null && tops[index] < window.innerHeight && (tops[index + 1] ?? Infinity) > ABOVE;
      if (button.classList.contains("is-seen") !== seen) button.classList.toggle("is-seen", seen);
      if (index === here) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    });
  }
  const markSoon = () => { if (!ticking && nav && !nav.hidden) ticking = requestAnimationFrame(mark); };

  function draw() {
    frame = 0;
    const next = wide.matches && pointer.matches && !document.body.matches(".is-hero, .direct-comparison-active") ? questions() : [];
    const same = next.length === stops.length && next.every((stop, index) => stop.id === stops[index].id && stop.text === stops[index].text);
    stops = next;
    const shown = stops.length >= LEAST;
    if (!nav && !shown) return;
    if (!nav) build();
    if (nav.hidden !== !shown) nav.hidden = !shown;
    if (!shown) { reset(); return; }
    if (!same || list.children.length !== stops.length) {
      const below = list.scrollHeight - list.scrollTop;
      list.replaceChildren(...stops.map(({ text }) => {
        const button = document.createElement("button");
        button.type = "button";
        const label = document.createElement("span");
        button.setAttribute("translate", "no");
        button.dataset.i18nSkip = "";
        label.textContent = text.slice(0, 160);
        // As a line it shows no words, but has a name all the same.
        button.setAttribute("aria-label", label.textContent);
        button.append(label);
        return button;
      }));
      if (list.classList.contains("is-open")) list.scrollTop = list.scrollHeight - below;
    }
    mark();
  }
  const drawSoon = () => { if (!frame) frame = requestAnimationFrame(draw); };

  const seen = new MutationObserver(drawSoon);
  seen.observe(history, { childList: true, attributes: true, attributeFilter: ["hidden"] });
  seen.observe(ask, { attributes: true, attributeFilter: ["hidden"] });
  const text = document.getElementById("threadAskText");
  if (text) seen.observe(text, { attributes: true, attributeFilter: ["data-question"] });
  seen.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  for (const query of [wide, pointer]) query.addEventListener?.("change", drawSoon);
  window.addEventListener("scroll", markSoon, { passive: true });
  drawSoon();

  App.chatOutline = Object.freeze({ draw });
})();
