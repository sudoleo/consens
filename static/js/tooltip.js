// =====================================================================
// tooltip.js
// App.tooltip: one way the app explains a mark that has no words of its own.
// The browser's own title tooltips came late, looked
// different in every browser and never appeared under a finger or for the
// keyboard. This takes them over, for `title` and `data-tooltip` alike:
//
//   - pointer: after a short rest (500 ms; at once when moving on from one
//     mark to the next), in the app's material, beside the mark;
//     A mark that was pressed needs no explaining: its line stays away until
//     the pointer has left it once, also where the press turns it into
//     another mark (Send into Stop), or moves another one under the pointer
//     that has not stirred (the next of a list, where one was taken out);
//   - keyboard: the same line when a key brings the focus to the mark. A
//     focus the app moves after a tap or a click (the open drawer's first
//     control) is nobody reading by keys, and under a finger nothing would
//     take the line away again;
//   - touch: never. A finger has no rest to wait for, and a line that
//     appears under it covers what was just tapped; what a mark means is
//     written out where it leads (a sheet's rows, a menu's words). A
//     phone's on-screen keyboard sends keys too, for every letter typed
//     into a field: without a pointer that hovers, only Tab (which that
//     keyboard does not have) counts as reading by keys, so a focus the
//     app moves after Return (back to a dialog's opener) shows nothing.
//
// `title` stays the element's attribute (scripts and assistive technology
// keep reading it); only while a pointer rests on the element is it parked
// in data-tooltip-title, so the browser does not draw a second, grey one.
// A tooltip that repeats the element's own visible text is not shown;
// `data-tooltip-overflow` is the exception: the element's own text, shown
// only while the element cuts it off (a chat title in the sidebar).
//
// An open menu is never covered: a mark's tooltip does not reach into a
// menu the mark holds (the model menu inside its chip), a control whose
// menu is open has none, and a line that would lie over an open menu or
// card moves to the mark's other side or is not shown.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const REST_MS = 500;
  const NO_HOVER = window.matchMedia ? window.matchMedia("(hover: none)") : { matches: false };
  const CHAIN_MS = 800;   // moving on to the next mark within this: no wait
  const MARK = "[data-tooltip], [title], [data-tooltip-title], [data-tooltip-overflow], [data-answer-time]";
  const desktop = window.matchMedia?.("(hover: hover) and (pointer: fine)");
  const POPUP = "[data-popover], [role='menu'], [role='listbox'], [role='dialog'], dialog";
  // aria-expanded alone also marks an open disclosure (the sidebar, a
  // list), whose control keeps its line.
  const MENU_OPEN = "[aria-expanded='true'][aria-haspopup]:not([aria-haspopup='false'])";

  let tip = null;
  let target = null;
  let timer = 0;
  let lastHiddenAt = 0;
  let pressed = null;     // the mark under the pointer since it was pressed
  let pressedAt = null;
  let keys = false;       // the last input was a key, not a pointer

  function ensure() {
    if (tip?.isConnected) return tip;
    tip = document.querySelector(".global-tooltip");
    if (!tip) {
      tip = document.createElement("div");
      tip.className = "global-tooltip";
      // Its words come translated from the element, or are content (a cut
      // off chat title): i18n.js leaves them as they are.
      tip.setAttribute("data-i18n-skip", "");
      // Faded out it is still in the page: hidden from screen readers until
      // it shows (an empty, nameless tooltip).
      tip.setAttribute("aria-hidden", "true");
      document.body.appendChild(tip);
    }
    tip.id = tip.id || "appTooltip";
    tip.setAttribute("role", "tooltip");
    return tip;
  }

  // Keep the time out of Markdown, selections, search hits and copied answers.
  function answerTime(body, at) {
    if (!body) return;
    if (at && body.dataset.answerTime === at) return;
    if (at) body.dataset.answerTime = at;
    else if (body.hasAttribute("data-answer-time")) body.removeAttribute("data-answer-time");
  }

  function textOf(element) {
    if (element.hasAttribute("data-answer-time")) {
      return desktop?.matches ? App.format.time(element.dataset.answerTime) : "";
    }
    if (element.hasAttribute("data-tooltip-overflow")) {
      const cutOff = element.scrollWidth > element.clientWidth + 1;
      return cutOff ? (element.textContent || "").replace(/\s+/g, " ").trim() : "";
    }
    const text = element.getAttribute("data-tooltip") || element.getAttribute("data-tooltip-title")
      || element.getAttribute("title") || "";
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean) return "";
    const visible = (element.textContent || "").replace(/\s+/g, " ").trim();
    return clean === visible ? "" : clean;
  }

  function findTarget(node) {
    const element = node?.closest?.(MARK) || null;
    const popup = element && node.closest(POPUP);
    if (popup && popup !== element && element.contains(popup)) return null;
    return element;
  }

  function opensMenu(element) {
    if (element.matches(MENU_OPEN) || element.querySelector(MENU_OPEN)) return true;
    for (const popover of document.querySelectorAll("[data-popover]")) {
      if (!App.popover?.isOpen?.(popover)) continue;
      const trigger = App.popover.triggerOf(popover);
      if (trigger && element.contains(trigger)) return true;
    }
    return false;
  }

  function coversOpenPopover(element, rect) {
    for (const popover of document.querySelectorAll("[data-popover]")) {
      if (popover.contains(element) || !App.popover?.isOpen?.(popover)) continue;
      const box = popover.getBoundingClientRect();
      if (rect.left < box.right && rect.right > box.left && rect.top < box.bottom && rect.bottom > box.top) return true;
    }
    return false;
  }

  // A file, a second chat or the panel docked beside the chat takes the margin.
  function onPanel(element, x, y) {
    const there = document.elementFromPoint?.(x, y);
    const page = element.closest("#appMain");
    return Boolean(there && page && there !== document.documentElement && there !== document.body && !page.contains(there));
  }

  // The line, and the keys that do the same (commands.js).
  function write(node, element, text) {
    node.textContent = text;
    if (!element.dataset.shortcut) return;
    const keys = document.createElement("kbd");
    keys.textContent = element.dataset.shortcut;
    node.append(" ", keys);
  }

  function park(element) {
    if (!element.hasAttribute("title")) return;
    element.setAttribute("data-tooltip-title", element.getAttribute("title"));
    element.removeAttribute("title");
  }

  function unpark(element) {
    if (!element?.hasAttribute("data-tooltip-title")) return;
    if (!element.hasAttribute("title")) element.setAttribute("title", element.getAttribute("data-tooltip-title"));
    element.removeAttribute("data-tooltip-title");
  }

  function place(element) {
    // The question sits directly below attachments. Keep the hint outside
    // the whole chip, including the second line with the file size.
    const chip = element.closest(".attachment-chip");
    const box = (chip || element).getBoundingClientRect();
    const node = ensure();
    node.style.left = "0px";
    node.style.top = "0px";
    const size = node.getBoundingClientRect();
    const gap = 6;
    let left = box.left + box.width / 2 - size.width / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - size.width - 8));
    const below = box.bottom + gap;
    const above = Math.max(8, box.top - gap - size.height);
    const sides = below + size.height > window.innerHeight - 8 ? [above] : [below, above];
    if (chip && box.top - gap - size.height >= 8) sides.reverse();
    const positions = sides.map(top => ({ left, top }));
    if (element.hasAttribute("data-answer-time")) {
      // The first line can already be above the viewport in a long answer.
      // Prefer the margin beside it, keeping clear of the sidebar and panels.
      const top = Math.max(56, box.top + 2);
      const x = box.right + 12;
      const end = window.innerWidth - size.width - 8;
      const start = document.getElementById("appSidebar")?.getBoundingClientRect().right || 0;
      const y = Math.max(8, box.top - size.height - 2);
      positions.length = 0;
      // The reactions open at the end of the first line and stay there as a
      // mark (reactions.js): the time stands behind them.
      const mark = element.dataset.reaction ? box.left + parseFloat(element.style.getPropertyValue("--reaction-x")) + 28 : 0;
      const beside = Math.max(x, mark || 0, (App.reactionBar?.box?.(element)?.right || 0) + 8);
      if (beside <= end) positions.push({ left: beside, top });
      if (box.left - size.width - 12 >= start) positions.push({ left: box.left - size.width - 12, top });
      positions.push({ left: Math.min(end, box.right - size.width), top: y });
    }
    if (chip?.matches("#attachmentBar > :last-child") && size.height <= box.height + gap * 2) {
      const right = Math.min(chip.parentElement.getBoundingClientRect().right, window.innerWidth - 8);
      const top = box.top + (box.height - size.height) / 2;
      if (box.right + gap + size.width <= right && top >= 8 && top + size.height <= window.innerHeight - 8) {
        positions.unshift({ left: box.right + gap, top });
      }
    }
    const place = positions.find(({ left, top }) => !coversOpenPopover(element,
      { left, right: left + size.width, top, bottom: top + size.height })
      && !(element.hasAttribute("data-answer-time") && onPanel(element, left + size.width, top + size.height / 2)));
    if (!place) return false;
    node.style.left = `${Math.round(place.left)}px`;
    node.style.top = `${Math.round(place.top)}px`;
    return true;
  }

  // Inside an open modal dialog the tooltip lives in that dialog: the page
  // under it is painted below the top layer. The account menu is there too.
  function host(element) {
    return element.closest("dialog[open], #emailPopup") || document.body;
  }

  // The mark can get another name under a resting pointer: the send button
  // after a run ends. The line follows, and the browser's own stays away.
  const renamed = window.MutationObserver ? new MutationObserver(() => {
    const element = target;
    if (!element) return;
    park(element);
    renamed.takeRecords();
    if (!tip?.classList.contains("visible")) return;
    const text = textOf(element);
    if (!text) return hide();
    if (text === (tip.firstChild?.nodeValue || "")) return;
    write(tip, element, text);
    place(element);
  }) : null;

  function aim(element) {
    target = element;
    renamed?.observe(element, { attributes: true, attributeFilter: ["title", "data-tooltip", "data-answer-time"] });
  }

  // A finished step removes its controls under a stationary pointer. There
  // may be no pointerout. Only watch the path up from the visible mark.
  const detached = window.MutationObserver ? new MutationObserver(() => {
    if (target && (!target.isConnected || target.closest("[hidden]"))) hide();
  }) : null;

  function show(element) {
    const text = textOf(element);
    if (!text || !element.isConnected || element.closest("[hidden]")) return;
    if (opensMenu(element)) return;
    const node = ensure();
    const parent = host(element);
    if (node.parentElement !== parent) parent.append(node);
    node.classList.toggle("is-answer-time", element.hasAttribute("data-answer-time"));
    write(node, element, text);
    if (!place(element)) return;
    node.removeAttribute("aria-hidden");
    node.classList.add("visible");
    if (target !== element) aim(element);
    detached?.disconnect();
    for (let part = element; part && detached; part = part.parentElement) {
      detached.observe(part, { childList: part !== element, attributes: true, attributeFilter: ["hidden"] });
    }
    const described = (element.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
    if (!described.includes(node.id)) element.setAttribute("aria-describedby", [...described, node.id].join(" "));
  }

  function hide() {
    window.clearTimeout(timer);
    timer = 0;
    renamed?.disconnect();
    detached?.disconnect();
    if (!target && !tip?.classList.contains("visible")) return;
    if (target) {
      const described = (target.getAttribute("aria-describedby") || "").split(/\s+/)
        .filter(id => id && id !== tip?.id);
      if (described.length) target.setAttribute("aria-describedby", described.join(" "));
      else target.removeAttribute("aria-describedby");
      unpark(target);
    }
    target = null;
    tip?.classList.remove("visible");
    tip?.setAttribute("aria-hidden", "true");
    lastHiddenAt = Date.now();
  }

  function schedule(element, wait) {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => show(element), wait);
  }

  function onPointerOver(event) {
    if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
    const element = findTarget(event.target);
    if (!element || element === target) return;
    if (target) hide();
    park(element);
    aim(element);
    // A new icon under a resting pointer counts as coming to the mark.
    if (pressedAt?.x === event.clientX && pressedAt.y === event.clientY) pressed = element;
    if (element === pressed) return;
    pressed = pressedAt = null;
    schedule(element, Date.now() - lastHiddenAt < CHAIN_MS ? 0 : REST_MS);
  }

  function onPointerOut(event) {
    if (event.pointerType === "touch") return;
    if (pressed && !pressed.contains(event.relatedTarget)) pressed = null;
    if (!target || target.contains(event.relatedTarget)) return;
    hide();
  }

  function onFocusIn(event) {
    const element = findTarget(event.target);
    if (!element || element !== event.target || !keys) return;
    let keyboard = false;
    try { keyboard = element.matches(":focus-visible"); } catch (_) { keyboard = false; }
    if (!keyboard) return;
    hide();
    aim(element);
    schedule(element, REST_MS);
  }

  let bound = false;
  function init() {
    ensure();
    if (bound) return;
    bound = true;
    document.addEventListener("pointerover", onPointerOver);
    document.addEventListener("pointerout", onPointerOut);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", event => { if (event.target === target) hide(); });
    document.addEventListener("pointerdown", event => {
      keys = false;
      if (event.pointerType === "touch") return;
      hide();
      pressed = findTarget(event.target);
      pressedAt = { x: event.clientX, y: event.clientY };
      // Parked still, or the browser brings its own line.
      if (pressed) { park(pressed); aim(pressed); }
    }, true);
    document.addEventListener("keydown", event => {
      if (!NO_HOVER.matches || event.key === "Tab") keys = true;
      if (event.key === "Escape") hide();
    }, true);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
  }

  // Something came to stand where the line is.
  function settle(element) {
    if (element === target && tip?.classList.contains("visible") && !place(element)) hide();
  }

  App.tooltip = { init, show, hide, settle, answerTime };
})();
