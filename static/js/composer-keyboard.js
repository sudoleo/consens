// =====================================================================
// composer-keyboard.js
// Haelt den Thread-Composer auf dem Handy an der Tastaturkante.
//
// Chrome auf Android verkleinert fuer die Tastatur das Layout-Viewport
// (interactive-widget=resizes-content in index.html), der unten fixierte
// Composer (shell.css) faehrt dann von selbst mit. Safari auf iOS ignoriert
// diesen Hinweis: dort behaelt das Layout-Viewport seine Hoehe, nur das
// sichtbare (visual) Viewport schrumpft und verschiebt sich. Ein am
// Layout-Rand fixierter Composer stand so hinter der Tastatur oder, nach
// Safaris eigenem Scroll zum Feld, mitten im Bild — mit dem Thread, der
// zwischen ihm und der Tastatur durchschien.
//
// Solange eine Tastatur offen ist, setzt dieses Modul body.keyboard-open
// und schreibt, wie weit die Unterkante des sichtbaren Viewports ueber der
// eines unten fixierten Kastens liegt, als --keyboard-lift an den Composer selbst
// (nicht an <html>: eine Variable am Wurzelelement liess bei jedem Scroll
// die Styles der ganzen Seite neu rechnen). Die iPhone-Tabs verwenden
// bottom fuer unverzerrte Bedienungshilfen-Rahmen, der Browser transform.
// Jede offene Ebene mit Feldern (jeder modale Dialog, das Memory-
// und das Gmail-&-Calendar-Sheet) bekommt den sichtbaren Bereich als
// --keyboard-top/--keyboard-height und endet damit an der Tastatur
// (overlays.css): was man tippt und die Knoepfe darunter
// bleiben erreichbar. Ohne Tastatur bleibt es bei bottom: 0, das der Browser
// beim Scrollen ohne Verzug nachfuehrt.
//
// iOS meldet die neue Groesse erst, wenn die Tastatur schon steht; der
// Composer sprang ihr hinterher und liess beim Schliessen kurz eine Luecke.
// Hat dieses Geraet die Tastatur schon einmal gemeldet, faehrt der Composer
// beim Fokus deshalb sofort mit ihr hoch (gemerkte Hoehe, iOS-Kurve,
// body.keyboard-moving) und beim Verlassen des Feldes mit ihr
// herunter; die gemeldete Groesse korrigiert danach nur noch. Android meldet
// nie eine verdeckende Tastatur (resizes-content) und bleibt unberuehrt.
//
// Ohne Tastatur kann Safari den sichtbaren Bereich gegen das Layout-Viewport
// verschoben stehen lassen, an dem fixierte Kaesten haengen: nach der
// Tastatur einer anderen App ueber der Seite (Screenshot an WhatsApp teilen,
// Max 2026-11-01: der Composer stand rund 170px zu hoch und wanderte beim
// Scrollen mit dem Text). Wahrscheinlich zieht WebKit dann eine alte
// Tastaturhoehe weiter ab (visualViewport.height um sie kuerzer) und schiebt
// das sichtbare Stueck darin wie beim Tippen; so oder so steht der Composer
// genau um offsetTop zu hoch. Haelt das ohne Tastatur und ohne Zoom laenger
// als PANNED_HOLD_MS an (kein Nachfedern am Seitenende), folgt der Composer
// der Bildschirmkante (body.viewport-panned, --viewport-drop = offsetTop),
// und einmal je Seite geht der Zustand mit offsetTop und der fehlenden Hoehe
// als app_viewport_panned in die Analyse.
//
// In the iPhone app (`keyboard` in the bridge, docs/ios-app.md) the app says
// where the keyboard goes before it moves, with the keyboard's duration and
// curve (the `consens-native:keyboard` event), and keeps WebKit out of it:
// the visible viewport stays the layout viewport and nothing pans or
// scrolls to the field. The composer then rides on that word in the
// keyboard's own time, and the keyboard-open state lasts exactly as long as
// the keyboard. Should WebKit report a keyboard all the same, its report
// wins, as in Safari.
//
// For every layout: body.keyboard-open while a keyboard covers the page,
// and --keyboard-inset on <body>, how far the keyboard reaches up from the
// layout viewport's bottom (0px without one).
// Exporte: window.App.composerKeyboard.sync, .anchor, .room, .resizeTarget
// =====================================================================

(function (window, document) {
  "use strict";

  window.App = window.App || {};

  const viewport = window.visualViewport;
  if (!viewport) return;

  // Muss zur Breite passen, ab der shell.css den Composer fixiert.
  const media = window.matchMedia("(max-width: 1099px)");
  const root = document.documentElement;
  const OPEN_CLASS = "keyboard-open";
  const MOVING_CLASS = "keyboard-moving";
  // Weniger Verdeckung ist Browser-Chrome (Werkzeugleiste, Formularleiste),
  // keine Tastatur.
  const KEYBOARD_MIN_PX = 120;
  // So lange faehrt die Tastatur auf iOS (shell.css: .keyboard-moving).
  const MOVE_MS = 300;
  const LIFT_KEY = "consensio.keyboardLift.v1";
  const NOT_TYPED = /^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/i;
  // Until then a rise made ahead of the keyboard stands, even though the
  // viewport has not reported it yet; without a keyboard it ends then.
  const PREDICTION_MS = 1000;
  // The visible bottom below the layout viewport's without a keyboard, by
  // more than this: Safari left the page panned (see above). Less is
  // rounding between the two viewports.
  const PANNED_MIN_PX = 4;
  // How long the state must last before the composer moves: a bounce at the
  // page's end is over by then.
  const PANNED_HOLD_MS = 700;
  const PANNED_CLASS = "viewport-panned";
  const APP_EVENT = "consens-native:keyboard";
  const HERO_RISE_CLASS = "keyboard-hero-rise";
  const ROOM_CLASS = "keyboard-room";
  // --ease-keyboard (foundation.css), for an app that sends none.
  const KEYBOARD_CURVE = "cubic-bezier(0.38, 0.7, 0.125, 1)";
  // Between a field the keyboard would cover and the keyboard's edge.
  const FIELD_GAP_PX = 12;
  const appKeyboard = Boolean(window.App.native && window.App.native.can("keyboard"));
  // What the app last said the keyboard covers of the page's bottom.
  let appCover = 0;
  let sleepingEdge = null;
  // --keyboard-inset as last written; null before the first.
  let insetWritten = null;
  let pannedTracked = false;
  let pannedSince = 0;
  let holdTimer = 0;
  let frame = 0;
  let moveTimer = 0;
  let predictedUntil = 0;

  function composer() { return document.querySelector(".input-section"); }
  // The layers that cover the page and hold fields; the open ones follow the
  // keyboard. Variables on the layer itself, never on <html>.
  const LAYERS = "dialog[open], .memory-edit-backdrop:not([hidden]), .agent-google-overlay:not([hidden])";
  let layers = [];

  function typing() {
    const el = document.activeElement;
    if (!el || el === document.body) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === "TEXTAREA") return !el.readOnly && !el.disabled;
    if (el.tagName !== "INPUT" || el.readOnly || el.disabled) return false;
    return !NOT_TYPED.test(el.type || "");
  }

  function orientation() {
    return window.innerWidth > window.innerHeight ? "landscape" : "portrait";
  }
  function rememberedLift() {
    try {
      const value = Number(JSON.parse(window.localStorage.getItem(LIFT_KEY) || "{}")[orientation()]);
      return Number.isFinite(value) && value >= KEYBOARD_MIN_PX ? value : 0;
    } catch (_) { return 0; }
  }
  function rememberLift(lift) {
    try {
      const stored = JSON.parse(window.localStorage.getItem(LIFT_KEY) || "{}");
      if (Math.abs((stored[orientation()] || 0) - lift) < 1) return;
      stored[orientation()] = Math.round(lift);
      window.localStorage.setItem(LIFT_KEY, JSON.stringify(stored));
    } catch (_) { /* private mode: the next opening is measured again */ }
  }

  // ``cover``: how tall the keyboard is over the page, for --keyboard-inset.
  function write(open, lift, edge, top = 0, cover = lift) {
    document.body.classList.toggle(OPEN_CLASS, open);
    // On <body> for every layout; written only when it changes, as it is
    // inherited by the whole page.
    const reach = open ? Math.max(0, Math.round(cover)) : 0;
    if (reach !== insetWritten) {
      insetWritten = reach;
      document.body.style.setProperty("--keyboard-inset", `${reach}px`);
    }
    const section = composer();
    const next = open ? Array.from(document.querySelectorAll(LAYERS)) : [];
    for (const layer of layers) {
      if (next.includes(layer)) continue;
      layer.style.removeProperty("--keyboard-top");
      layer.style.removeProperty("--keyboard-height");
    }
    layers = next;
    if (open) {
      section?.style.setProperty("--keyboard-lift", `${Math.round(lift)}px`);
      for (const layer of layers) {
        layer.style.setProperty("--keyboard-top", `${Math.round(top)}px`);
        layer.style.setProperty("--keyboard-height", `${Math.round(edge - top)}px`);
      }
    } else {
      section?.style.removeProperty("--keyboard-lift");
    }
  }

  // The composer down to the screen's edge, while Safari leaves the page
  // panned without a keyboard (above). ``drop``: viewport.offsetTop, or 0.
  function pan(drop) {
    const on = drop > 0;
    document.body.classList.toggle(PANNED_CLASS, on);
    const section = composer();
    if (!on) { section?.style.removeProperty("--viewport-drop"); return; }
    section?.style.setProperty("--viewport-drop", `${Math.round(drop)}px`);
  }

  // Without a keyboard the visible part should be the layout viewport. When
  // it is shifted (offsetTop) or shortened (innerHeight - height) for longer
  // than PANNED_HOLD_MS, the composer follows by offsetTop and the state is
  // reported once, with both, so the analysis tells which one it was.
  function panned(candidate) {
    // Reading the viewport after the app has lifted the dock would flush
    // layout. Only a browser with no keyboard needs this Safari check.
    const top = candidate ? viewport.offsetTop : 0;
    const inset = candidate ? window.innerHeight - viewport.height : 0;
    if (top <= PANNED_MIN_PX && inset <= PANNED_MIN_PX) {
      pannedSince = 0;
      clearTimeout(holdTimer);
      pan(0);
      return;
    }
    const now = performance.now();
    if (!pannedSince) pannedSince = now;
    // Once applied it follows at once; the first time only after the hold.
    if (!document.body.classList.contains(PANNED_CLASS) && now - pannedSince < PANNED_HOLD_MS) {
      clearTimeout(holdTimer);
      holdTimer = setTimeout(schedule, PANNED_HOLD_MS - (now - pannedSince) + 20);
      return;
    }
    pan(top > PANNED_MIN_PX ? top : 0);
    if (pannedTracked) return;
    pannedTracked = true;
    window.App.trackAppEvent?.("app_viewport_panned", {
      top: Math.round(top), inset: Math.round(inset),
      visible: Math.round(viewport.height), layout: Math.round(window.innerHeight),
    });
  }

  // Removing the transition class alone can leave a running transition
  // alive when the destination did not change (lock and unlock at the same
  // keyboard height). Stop just the keyboard movement, never the chat glide.
  function stopGlide() {
    clearTimeout(moveTimer);
    const moving = document.body.classList.contains(MOVING_CLASS);
    document.body.classList.remove(MOVING_CLASS);
    if (!moving) return;
    for (const animation of composer()?.getAnimations?.() || []) {
      if (animation.transitionProperty === "transform" || animation.transitionProperty === "bottom") animation.cancel();
    }
  }

  // The keyboard's own move, ahead of its report: Safari reports the size
  // once the keyboard stands. Only for a size this device reported before.
  function glide(ms = MOVE_MS) {
    document.body.classList.add(MOVING_CLASS);
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => document.body.classList.remove(MOVING_CLASS), ms);
  }

  // The start screen's field stands in the page, not on its foot, and in
  // the app nothing scrolls it into sight. While the keyboard would cover
  // it, the block may stand down only so far that the field clears the
  // keyboard (shell.css: body.keyboard-hero-rise, --keyboard-hero-room).
  // Where the composer is fixed to the foot, --keyboard-lift does it already.
  function heroRise(open, edge) {
    const section = composer();
    const field = section?.querySelector(".chat-input-container");
    const on = Boolean(open && field && document.body.classList.contains("is-hero")
      && getComputedStyle(section).position !== "fixed");
    document.body.classList.toggle(HERO_RISE_CLASS, on);
    watchField(on ? field : null);
    if (!on) { section?.style.removeProperty("--keyboard-hero-room"); return; }
    // The field's bottom without the block's own shift, wherever a glide
    // has it now (the computed transform is the one on screen).
    const transform = getComputedStyle(section).transform;
    const shift = transform && transform !== "none" ? new DOMMatrixReadOnly(transform).m42 : 0;
    const bottom = field.getBoundingClientRect().bottom - shift;
    section.style.setProperty("--keyboard-hero-room", `${Math.round(edge - FIELD_GAP_PX - bottom)}px`);
  }

  // The field grows with its text, also when a starter or a draft fills it
  // without an input event; the start screen's block then rises again.
  const fieldSize = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
  let watched = null;
  function watchField(field) {
    if (!fieldSize || field === watched) return;
    if (watched) fieldSize.unobserve(watched);
    watched = field;
    if (field) fieldSize.observe(field);
  }

  // The app's word: the composer takes the keyboard's own duration and
  // curve (on <body>, so the composer and the thread move in one time) and
  // moves now.
  function onAppKeyboard(event) {
    const detail = event.detail || {};
    const height = Number(detail.height);
    if (!Number.isFinite(height)) return;
    // A native notification may outlive the frame that sent it. While the
    // page is suspended, remember only the last position, never a curve.
    if (document.hidden) {
      sleepingEdge = height;
      return;
    }
    sleepingEdge = null;
    // Everything the old layout can answer is read before the first keyboard
    // style is written, and what needs the new one after the last: each read
    // in between would lay the whole chat out again before the ride starts.
    // The pending focus frame is superseded by this synchronous message.
    const offset = stopRide();
    // A keyboard requested inside a sheet belongs to the sheet. Leave
    // the reader in place underneath it. An already lifted thread still
    // needs to finish the return trip on dismissal.
    const thread = !appCover && document.querySelector("dialog[open], .memory-edit-backdrop:not([hidden])")
      ? null : threadGeometry();
    const view = readViewport();
    const was = appCover;
    appCover = Math.max(0, height);
    if (was !== appCover) window.App.chatScroll?.stopNative?.();
    // UIKit receives this tap instead of the document. Stop the chat's
    // opening scroll before it can restore the previous offset over the lift.
    if (thread && !was && appCover > KEYBOARD_MIN_PX && root.classList.contains("native-chat")) {
      window.App.chatScroll?.writing?.();
    }
    let ms = Number(detail.duration);
    ms = Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0;
    const easing = typeof detail.easing === "string" && window.CSS?.supports("animation-timing-function", detail.easing)
      ? detail.easing : KEYBOARD_CURVE;
    if (window.App.motion?.reduced?.()) ms = 0;
    // Interactive corrections already follow the finger, even mid-glide.
    if (!ms) stopGlide();
    const top = window.scrollY;
    // Down, the thread goes back while the page still has the keyboard's
    // room; up, it needs that room first.
    // The dock already reserves the home indicator. Counting it twice
    // would send live follow after a second, lower end during the ride.
    const extra = Math.max(0, Math.round(appCover - (thread?.safe || 0)));
    const back = thread && was !== appCover ? returnTop(was, thread, top, extra) : null;
    if (back !== null && back !== top) window.scrollTo(0, back);
    const resized = room !== extra;
    setRoom(extra);
    if (ms) {
      const body = document.body.style;
      body.setProperty("--dur-keyboard", `${ms}ms`);
      body.setProperty("--ease-keyboard", easing);
      glide(ms + 20);
    }
    syncViewport(view, thread);
    if (thread && was !== appCover) {
      if (back === null) carryUp(was, thread, top);
      carriedTo = window.scrollY;
      const moved = carriedTo - top;
      carried = appCover ? Math.max(0, carried + moved) : 0;
      if (resized) window.App.chatScroll?.changed?.();
      // CSS shortens a reversing transition. UIKit and the chat still
      // take the full reported time, so keep the dock on their clock.
      if (ms && offset) {
        const travel = composer()?.getAnimations?.().find(a =>
          a.transitionProperty === "bottom" || a.transitionProperty === "transform");
        const effect = travel?.effect;
        if (effect && effect.getTiming().duration !== ms) effect.updateTiming({ duration: ms });
      }
      startRide(moved + offset, ms, easing);
    } else {
      if (resized) window.App.chatScroll?.changed?.();
      if (!appCover) carried = 0;
    }
    if (appCover > KEYBOARD_MIN_PX) reveal(view.layoutHeight - appCover);
  }

  // Safari lets the visible part pan over the page down to what the keyboard
  // covers; the app's web view keeps it the size of the screen. So the
  // thread gets that much room at its end while the keyboard is up
  // (shell.css: body.keyboard-room, --keyboard-room), and what stood just
  // above the composer rides up with it and down again, as in Messages: the
  // keyboard never takes the end of the thread out of sight, and a short
  // thread moves only as far as its end needs.
  let room = 0;
  let carried = 0, carriedTo = 0;
  let ride = null;

  // Count keyboard room towards the minimum viewport height in the same
  // layout, so a short chat never scrolls an extra keyboard height.
  function setRoom(next) {
    if (next === room) return;
    room = next;
    window.App.chatScroll?.fitFloor?.();
    document.body.classList.toggle(ROOM_CLASS, room > 0);
    document.body.style.setProperty("--keyboard-room", `${room}px`);
  }

  // Where the thread's content ends now (it ends where its reserved space
  // starts, chat-scroll.js; without one, where the column ends); null where
  // nothing rides (the start screen, a composer not on the foot).
  function threadGeometry() {
    const section = composer();
    if (!media.matches || !section || document.body.matches(".is-hero, .is-watch-view")) return null;
    const style = getComputedStyle(section);
    if (style.position !== "fixed") return null;
    const safe = parseFloat(style.getPropertyValue("--dock-safe")) || 0;
    const reserve = document.querySelector(".container > .chat-scroll-reserve");
    const column = document.querySelector(".container");
    const end = reserve?.getClientRects().length ? reserve.getBoundingClientRect().top
      : column?.getBoundingClientRect().bottom;
    return Number.isFinite(end) ? { end, safe } : null;
  }

  // Measure relative to the dock while its position is still changing.
  // Its home indicator padding extends under the keyboard on phones.
  function fieldTopOnKeyboard(safe) {
    const section = composer();
    const field = section?.querySelector(".chat-input-container") || section;
    if (!field) return null;
    return root.clientHeight - appCover + safe - (section.getBoundingClientRect().bottom - field.getBoundingClientRect().top);
  }

  // A line typed at the end of a conversation moves the glass, not the
  // keyboard. Give it only the room it needs, and leave the reader alone
  // once they have scrolled away. Measure before the column changes size.
  function resizeTarget(delta) {
    if (!delta || ride || appCover <= KEYBOARD_MIN_PX || !root.classList.contains("native-chat")) return null;
    const thread = threadGeometry();
    if (!thread) return null;
    const { end, safe } = thread;
    const edge = fieldTopOnKeyboard(safe);
    if (edge === null || end > edge + delta + 1) return null;
    if (delta > 0) return end > edge ? window.scrollY + Math.min(delta, end - edge) : null;
    if (end < edge + delta - 1) return null;
    return Math.max(0, window.scrollY + delta);
  }

  // At rest the field already clears the home indicator.
  const travel = (was, safe) => Math.max(appCover, safe) - Math.max(was, safe);

  function selecting() {
    const selection = document.getSelection();
    return Boolean(selection && !selection.isCollapsed);
  }

  // Where the thread goes as the keyboard sinks; null while it rises.
  function returnTop(was, { safe }, top, extra) {
    // A downward swipe scrolls the page before UIKit reports dismissal.
    // Only the part the finger hasn't already returned can ride back.
    carried = Math.max(0, carried - Math.max(0, carriedTo - top));
    const delta = travel(was, safe);
    if (delta > 0) return null;
    // A follow-up near the bottom can only stay as high as the content allows.
    const last = root.scrollHeight - window.innerHeight - (room - extra);
    // Selecting text takes the keyboard away while the finger still holds the
    // word. The text stays under it: gone back, the selection grew over
    // everything that passed.
    const back = selecting() ? 0 : Math.min(carried, -delta);
    return Math.max(0, Math.min(top - back, last));
  }

  // The end of the thread up with the field, only as far as it needs.
  function carryUp(was, { end, safe }, top) {
    const edge = fieldTopOnKeyboard(safe);
    const amount = edge === null ? 0 : Math.min(travel(was, safe), Math.max(0, end - edge));
    if (amount) window.scrollTo(0, top + amount);
  }

  // UIKit settles an expanded draft in one spring. Its height arrives once.
  // Commit the reserve with it, before the next observer delivery can clamp
  // a whole paragraph off the screen. A reader up-thread stays there.
  function moveDraft(apply) {
    const field = composer();
    if (!field || !window.App.reserveForComposer || !root.classList.contains("native-chat")
        || document.body.matches(".is-hero, .is-watch-view, .chat-opening") || selecting()) {
      apply();
      return;
    }
    const before = field.getBoundingClientRect().height;
    const top = window.scrollY, offset = stopRide();
    const limit = () => Math.max(0, (document.scrollingElement || root).scrollHeight - window.innerHeight);
    const atEnd = Math.abs(limit() - top) <= 1;
    window.App.chatScroll?.stopNative?.();
    apply();
    const height = field.getBoundingClientRect().height;
    window.App.reserveForComposer(height);
    window.App.chatScroll?.fitFloor?.(height - before);
    // Shrinking already clamps the document. Only growth needs a scroll.
    if (atEnd && height > before) window.scrollTo({ top: limit(), behavior: "instant" });
    // Match the 320 ms draft spring (ChatComposer.settle) with its short
    // acceleration phase. An ease-out alone runs ahead of the plan.
    if (!window.App.motion?.reduced?.()) startRide(window.scrollY - top + offset, 320, "cubic-bezier(.286,.28,.195,1.05)");
  }

  // The scroll is committed once; the ride undoes it visually until the
  // keyboard arrives. Per-frame scrolls cross WebKit's process boundary and
  // run the page's scroll handlers on a different clock from the dock.
  function startRide(shift, ms, easing) {
    if (!ms || Math.abs(shift) < 1 || !root.animate) return;

    // The column contains the fixed dock. Keep it, the reserve and the
    // question's layout box (chat-scroll.js measures it) stationary.
    const parts = Array.from(document.querySelectorAll(
      ".container > :is(.thread-history, .agent-answer, .consensus-section, .response-section, .run-blocked, .verify-banner, .passage-pins),"
      + " .container > .thread-ask > *"
    )).filter(el => el.getClientRects().length);
    if (!parts.length) return;
    const frames = [{ translate: `0 ${shift}px` }, { translate: "0 0" }];
    const animations = parts.map(el => el.animate(frames, { duration: ms, easing }));
    ride = { shift, animations };
    animations[0].onfinish = () => {
      if (ride?.animations === animations) ride = null;
    };
  }

  // A reversal starts at the text's visible position, even before its
  // first frame. The scroll offset itself is already at the destination.
  function stopRide() {
    if (!ride) return 0;
    const { shift, animations } = ride;
    ride = null;
    const progress = animations[0].effect.getComputedTiming().progress ?? 1;
    for (const animation of animations) animation.cancel();
    return shift * (1 - progress);
  }

  // A field in the page itself (not the composer, not a layer, which end at
  // the keyboard) that the keyboard would cover scrolls up just above it,
  // as WebKit does it in Safari.
  function reveal(edge) {
    const el = document.activeElement;
    if (!typing() || composer()?.contains(el) || el.closest(LAYERS)) return;
    const below = el.getBoundingClientRect().bottom + FIELD_GAP_PX - edge;
    if (below > 0) scrollerOf(el).scrollBy({ top: below, behavior: window.App?.scrollBehavior?.() || "auto" });
  }

  // The drawer scrolls by itself, and the page behind it must not.
  function scrollerOf(el) {
    for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
      if (/^(auto|scroll)$/.test(window.getComputedStyle(box).overflowY)) return box;
    }
    return window;
  }

  // Where a box fixed to the bottom ends. With its address bar slid away
  // Safari fixes boxes to a taller viewport than the root's height and
  // reports a third height as innerHeight, so only a box itself knows.
  let foot = null;
  function footEdge() {
    if (!foot) {
      foot = document.createElement("div");
      foot.className = "keyboard-foot";
      foot.setAttribute("aria-hidden", "true");
      foot.style.cssText = "position:fixed;bottom:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none";
    }
    if (!foot.isConnected) document.body.append(foot);
    return foot.getBoundingClientRect().bottom;
  }

  // Opening the keyboard, Safari pans until the composer stands on the layout
  // viewport's bottom, and below that it paints nothing that is fixed: the
  // composer's own ground (shell.css) ends there, and the thread ran on in
  // the gaps around the keyboard's bar. So a piece of ground lies on the page
  // itself there. It never reaches past the page's end, or the page would
  // grow with it.
  let ground = null;
  const GROUND_UNDER_PX = 40;   // behind the composer, for a scroll that is ahead of us
  function layGround(open) {
    const section = open && !document.body.classList.contains("is-hero") ? composer() : null;
    if (!section || getComputedStyle(section).position !== "fixed") { if (ground) ground.hidden = true; return; }
    if (!ground) {
      ground = document.createElement("div");
      ground.className = "keyboard-ground";
      ground.setAttribute("aria-hidden", "true");
    }
    // Beside the composer: over the thread, under the field.
    const column = section.parentElement;
    if (ground.parentElement !== column) column.append(ground);
    const top = Math.round(viewport.pageTop + viewport.height) - GROUND_UNDER_PX;
    const end = Math.floor(document.body.getBoundingClientRect().bottom + window.scrollY);
    ground.hidden = false;
    ground.style.top = `${Math.round(top - window.scrollY - column.getBoundingClientRect().top)}px`;
    ground.style.height = `${Math.max(0, Math.min(window.innerHeight, end - top))}px`;
  }

  // Hineingezoomt schrumpft das sichtbare Viewport auch ohne Tastatur.
  const atNormalScale = () => Math.abs((viewport.scale || 1) - 1) < 0.01;
  function readViewport() {
    const layoutHeight = root.clientHeight;
    return { layoutHeight, covered: layoutHeight - viewport.height, unzoomed: atNormalScale() };
  }

  // ``thread``: its geometry where the caller has read it already.
  function syncViewport({ layoutHeight, covered, unzoomed }, thread) {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    if (appKeyboard && !(unzoomed && covered > KEYBOARD_MIN_PX)) {
      // The app's word alone: nothing pans, the keyboard covers appCover of
      // the layout viewport's bottom for as long as it is up.
      // While dismissing an open native editor, small remaining overlaps
      // still move the field. The minimum only distinguishes a fresh keyboard
      // from browser chrome or a hardware keyboard's accessory bar.
      const following = appCover > 0 && appCover <= KEYBOARD_MIN_PX && root.classList.contains("native-chat")
        && document.body.classList.contains(OPEN_CLASS) && appCover > (thread === undefined ? threadGeometry() : thread)?.safe;
      const open = media.matches && (appCover > KEYBOARD_MIN_PX || following);
      write(open, appCover, layoutHeight - appCover, 0);
      heroRise(open, layoutHeight - appCover);
      panned(false);
      return;
    }
    heroRise(false, 0);
    const open = media.matches && unzoomed && covered > KEYBOARD_MIN_PX && typing();
    // The keyboard is still on its way up: the rise made ahead of it stays.
    if (!unzoomed && predictedUntil) stopGlide();
    else if (!open && typing() && media.matches && performance.now() < predictedUntil) return;
    predictedUntil = 0;
    const edge = viewport.offsetTop + viewport.height;
    if (open) rememberLift(layoutHeight - viewport.height);
    // Both in the coordinates boxes are measured in: panned, Safari moves
    // these along with the visible part.
    const lift = open ? footEdge() - (viewport.pageTop - window.scrollY + viewport.height) : 0;
    write(open, Math.max(0, lift), edge, viewport.offsetTop, covered);
    if (!appKeyboard) layGround(open);
    // innerHeight, not the root's height: Safari's toolbars sliding away
    // change the visible part and innerHeight alike, the root's height not.
    panned(media.matches && unzoomed && !open && !typing());
  }

  function sync() { syncViewport(readViewport()); }

  function schedule() {
    if (document.hidden) return;
    if (!frame) frame = window.requestAnimationFrame(() => { frame = 0; sync(); });
  }

  // A tap into a field: if this device's keyboard is known, the composer
  // rises with it now instead of after it.
  function onFocusIn() {
    // WKWebView centres the caret even in a fixed field focused with
    // preventScroll. Give it one paint without a visible caret while the
    // dock lifts. Undoing its scroll afterwards interrupts a finger drag.
    const field = document.activeElement;
    if (appKeyboard && !appCover && field?.id === "questionInput" && document.body.classList.contains("is-project-view")) {
      field.classList.add("project-field-lifting");
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => field.classList.remove("project-field-lifting")));
    }
    // The app says it before the keyboard moves: nothing to guess.
    if (appKeyboard || !media.matches || !typing() || !composer()?.contains(document.activeElement)) {
      schedule();
      return;
    }
    const lift = rememberedLift();
    if (lift && atNormalScale() && !document.body.classList.contains(OPEN_CLASS)
      && root.clientHeight - viewport.height <= KEYBOARD_MIN_PX) {
      glide();
      predictedUntil = performance.now() + PREDICTION_MS;
      write(true, footEdge() - root.clientHeight + lift, root.clientHeight - lift, 0, lift);
      // No keyboard came (a hardware keyboard): the composer goes back down.
      window.setTimeout(schedule, PREDICTION_MS + 20);
    }
    schedule();
  }
  // Leaving the field closes the keyboard: the composer goes down with it.
  // Another field taking the focus keeps it (checked once focus has moved).
  function onFocusOut() {
    window.setTimeout(() => {
      // In the app the keyboard's own going moves the composer (above).
      if (!appKeyboard && document.body.classList.contains(OPEN_CLASS) && !typing()) {
        glide();
        write(false, 0, 0);
        layGround(false);
      }
      schedule();
    }, 0);
  }

  // Die Tastatur meldet sich ueber resize, Safaris Verschieben des sichtbaren
  // Viewports ueber scroll; der Fokuswechsel entscheidet, ob getippt wird.
  viewport.addEventListener("resize", schedule);
  viewport.addEventListener("scroll", schedule);
  // The ground lies on the page, so it follows every scroll and an answer
  // that grows while somebody types.
  if (!appKeyboard) {
    const follow = () => { if (ground && !ground.hidden) schedule(); };
    window.addEventListener("scroll", follow, { passive: true });
    if (typeof ResizeObserver === "function") new ResizeObserver(follow).observe(document.body);
  }
  if (appKeyboard) window.addEventListener(APP_EVENT, onAppKeyboard);
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("focusout", onFocusOut);
  media.addEventListener?.("change", schedule);
  // Back from another app (a share sheet with its keyboard): Safari may
  // report nothing new for the visible part; its panning later does
  // (the viewport's scroll above).
  function suspend() {
    if (frame) window.cancelAnimationFrame(frame);
    stopRide();
    frame = predictedUntil = pannedSince = 0;
    clearTimeout(holdTimer);
    stopGlide();
  }
  function resume() {
    if (document.hidden) return;
    if (sleepingEdge !== null) onAppKeyboard({ detail: { height: sleepingEdge, duration: 0 } });
    else schedule();
  }
  document.addEventListener("visibilitychange", () => document.hidden ? suspend() : resume());
  window.addEventListener("pagehide", suspend);
  window.addEventListener("pageshow", resume);
  sync();

  // A jump of the thread (Send, "Latest message", an opened chat;
  // chat-scroll.js) sets the page's place anew: what rode up before it is
  // not given back when the keyboard goes. The question Send had put at
  // the top fell by the keyboard's height.
  function anchor() {
    // Start the chat jump where the text actually is on screen.
    const offset = stopRide();
    if (offset) window.scrollTo(0, window.scrollY - offset);
    carried = 0;
  }

  window.App.composerKeyboard = { sync, anchor, room: () => room, resizeTarget, moveDraft };
})(window, document);
