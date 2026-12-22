// Conversation scrolling like ChatGPT/Claude: Send moves the new question to
// the top once, the answer grows into reserved space below it, and nothing
// scrolls on its own while text streams, checks arrive or a run ends.
// Following is the reader's choice: "Latest message" pressed while the run
// still writes keeps the window at the end of the answer (attach) until the
// reader scrolls, types, selects or touches the page, or the run is over.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const desktop = window.matchMedia("(min-width: 641px) and (hover: hover) and (pointer: fine)");
  const NEAR_END = 80;
  let context = null, frame = 0, observer = null, button = null, reserve = null;
  let started = null, from = 0;
  let travel = 420;
  // A ride that starts on the tap shares its first frame with whatever the
  // tap set off. However late that frame comes, it draws one frame's travel:
  // counted from the tap, 60ms of rendering were over half of the way.
  const FIRST_FRAME_MS = 16;
  let onTap = false;
  // "head": the current question to the top; "end": the end of the thread;
  // "latest": the end of the content as it was when "Latest message" was pressed.
  let jump = null, destination = null;
  // A place to return to instead of the newest question (app-update.js,
  // after loading a new build): read again in each frame of the settle.
  let pendingPlace = null, place = null;
  function placeTop() {
    const top = place?.();
    return Number.isFinite(top) ? Math.max(0, Math.round(top)) : null;
  }

  function container() { return document.querySelector(".container"); }
  function maxTop() {
    const root = document.scrollingElement || document.documentElement;
    return Math.max(0, root.scrollHeight - window.innerHeight);
  }
  function valid() {
    const selected = context?.bookmarkId
      ? !App.runRegistry?.visible() && App.runRegistry?.getSelectedConversationIdentity?.()?.bookmarkId === context.bookmarkId
      : context && App.runRegistry?.visible()?.runId === context.runId;
    return selected
      && App.runRegistry.isAuthCurrent(context) && !document.body.classList.contains("is-hero")
      && document.getElementById("watchDashboard")?.hidden !== false;
  }
  function occupied() {
    return document.hidden || !window.getSelection()?.isCollapsed
      || !!document.querySelector('dialog[open]:not(.is-docked)')
      || window.getComputedStyle(document.body).overflowY === "hidden";
  }
  // The question that heads the newest turn (the pending bubble while a
  // follow-up has not been promoted yet).
  function head() {
    for (const id of ["threadPendingAsk", "threadAsk"]) {
      const element = document.getElementById(id);
      if (element && !element.hidden && element.getClientRects().length) return element;
    }
    return null;
  }
  // The question lands where a first question sits on an unscrolled page:
  // below the column's top padding and its own top margin.
  function landing(question, column = container(), bounds = column?.getBoundingClientRect()) {
    if (!column) return 0;
    return bounds.top + window.scrollY
      + (parseFloat(window.getComputedStyle(column).paddingTop) || 0)
      + (parseFloat(window.getComputedStyle(question).marginTop) || 0);
  }
  function headTop() {
    const element = head();
    return element ? Math.max(0, Math.round(element.getBoundingClientRect().top + window.scrollY - landing(element))) : null;
  }
  // Space below the newest turn, so its question can reach the top while the
  // answer is still short. The answer, its evidence row and late files fill
  // this space instead of lengthening the page: nothing above or on screen
  // moves, and the page only grows once the turn is taller than the viewport.
  //
  // The layout keeps that space, not a measurement after the fact: the
  // column holds a minimum height that ends the page one viewport below the
  // scroll offset that puts the question at the top, and the reserve
  // (flex-grow, chat-scroll.css) takes whatever the turn leaves of it, in the
  // same layout. A reserve whose own height followed the turn from a
  // ResizeObserver let a turn that got shorter at the end of the page, where
  // Send leaves every later question, first shorten the page for one layout;
  // the browser clamped the scroll offset, and the whole chat jumped by that
  // much and back (a live line going from two lines to one, 21px; the phone's
  // composer folding after Send, 151px).
  // A turn taller than the window still never gets shorter while its run
  // works: the reviewers finish while the reader types the next question,
  // and their row (or the live lines leaving) took a line from the end of the
  // page, which pulled the chat down under the reader's eyes. The tallest
  // column of the run holds until the next run, chat or window size, but
  // only as far down as the reader's window: below it, nobody sees the page
  // get shorter. Held whole, every taller moment of a long run (an answer
  // taken back for a tool call, a command's open output, the steps before
  // they fold, the activity opened once) left a screen of white under the
  // turn to scroll into.
  let floor = "", peak = 0, tallest = 0;
  // Only a peak holding space under the reader can shrink on scroll.
  // Normal streaming growth is observed on the column and the reserve.
  let holdingSpace = false;
  // The turn's own height: the column without the room the reserve fills.
  // The column alone holds its floor, and a floor measured into the next
  // floor would never let go.
  function contentHeight(bounds) {
    const room = reserve?.isConnected ? reserve.getBoundingClientRect() : null;
    return bounds.bottom - bounds.top - (room ? room.bottom - room.top : 0);
  }
  // hold: the floor just grew for a reader who scrolls down next
  // (preserveAbove); the window is not there yet.
  let releaseFrame = 0;
  // The room is let go once in a frame, however many events ask for it.
  function releaseSoon() {
    if (!releaseFrame) releaseFrame = window.requestAnimationFrame(() => {
      releaseFrame = 0;
      changed();
    });
  }
  function updateReserve(hold = false, measuring = false) {
    const column = container();
    if (!column) return;
    const previousPeak = peak;
    if (!reserve) {
      reserve = document.createElement("div");
      reserve.className = "chat-scroll-reserve";
      reserve.setAttribute("aria-hidden", "true");
      // A turn above that changes moves the question without changing the
      // column's height (the reserve gives way): the reserve's own size says so.
      observer?.observe(reserve);
    }
    if (reserve.parentNode !== column) column.append(reserve);
    const question = head();
    holdingSpace = false;
    let target = null;
    let next = "";
    if (question && !document.body.classList.contains("is-hero") && column.getClientRects().length) {
      // What follows the column in the body, measured in layout pixels. Not
      // via scrollHeight: that is rounded, so a fractional layout (a question
      // at 292.625px) swapped the page height by 1px every frame.
      const bounds = column.getBoundingClientRect();
      // The room the app's keyboard adds under itself (composer-keyboard.js)
      // counts as it will be, not as it is laid out: when it goes, the floor
      // takes its place first, so the page is never a frame shorter (the
      // browser clamped the offset, and the question Send had put at the
      // top fell by the keyboard's height).
      const laid = document.body.classList.contains("keyboard-room")
        ? parseFloat(document.body.style.getPropertyValue("--keyboard-room")) || 0 : 0;
      const room = App.composerKeyboard?.room?.() ?? laid;
      const after = Math.max(0, document.body.getBoundingClientRect().bottom - bounds.bottom - laid) + room
        + (parseFloat(window.getComputedStyle(document.body).marginBottom) || 0);
      const head = question.getBoundingClientRect().top + window.scrollY - landing(question, column, bounds);
      target = Math.max(0, Math.round(head));
      // The page ends one viewport below headTop (a whole pixel), whatever the
      // turn's height and fraction (20.8px lines), down to the layout's own
      // unit (1/64px): a floor a fraction too tall would scroll by that fraction.
      const height = Math.floor((Math.round(head) + window.innerHeight - after - (bounds.top + window.scrollY)) * 64) / 64;
      // The window at its tallest at this width: a phone's toolbars that
      // fold away while scrolling must not find the page end above them.
      tallest = Math.max(tallest, window.innerHeight);
      const working = context?.runId && App.runRegistry?.isExecuting?.(context.runId);
      if (peak || working) {
        const content = contentHeight(bounds);
        // Down to the layout's unit, like the end above.
        if (!hold) peak = Math.min(peak, Math.max(content, Math.floor((tallest - after - bounds.top) * 64) / 64));
        if (working) peak = Math.max(peak, content);
        else if (peak <= content) peak = 0;
        holdingSpace = peak > content;
      }
      // The column's own floor (shell.css) still holds on a short page,
      // the keyboard's room in it: a first question sent with the keyboard
      // up left a page the room taller than the screen, and "Latest
      // message" pointed at the blank under the keyboard.
      const screen = room ? `calc(100dvh - 10px - ${room}px)` : "calc(100dvh - 10px)";
      next = `max(${screen}, ${Math.max(0, height, peak)}px)`;
    }
    if (next !== floor) {
      // When a streamed table replaces its provisional text, releasing
      // the old peak can resize both observed boxes during delivery.
      // Only a release can wait. A growing floor prevents scroll clamping.
      if (measuring && peak < previousPeak) {
        releaseSoon();
        return target;
      }
      floor = next;
      column.style.minHeight = next;
    }
    // A taller floor never changes the question's top. Use the same
    // geometry for the ride instead of reading layout after the write.
    return target;
  }
  function contentEnd() {
    return reserve?.isConnected ? reserve.getBoundingClientRect().bottom + window.scrollY : null;
  }
  function cancelFrame() {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0; started = null;
  }
  // "Latest message" comes once the end stays out of reach a moment and by
  // more than the near-end band; it goes at once. Live lines that grow and
  // fold during a run made it flash on and off. Just out of
  // reach (up to SHOW_FAR) the wait ends; the next scroll or layout change
  // starts it again, instead of a check in every frame while idle.
  const SHOW_FAR = 160, SHOW_AFTER_MS = 500;
  let showTimer = 0;
  function distanceToEnd() {
    return !valid() || jump || attached || occupied() ? 0 : maxTop() - window.scrollY;
  }
  function syncButton() {
    if (button) {
      const distance = distanceToEnd();
      if (distance <= SHOW_FAR) {
        if (showTimer) window.clearTimeout(showTimer);
        showTimer = 0;
        if (!button.hidden && distance <= NEAR_END) {
          App.motion?.hold?.(button);
          button.hidden = true;
          App.nativeChat?.sync();
        }
      } else if (button.hidden && !showTimer) {
        // Scroll and resize events cancel the wait. Only the deadline
        // needs a fresh measurement, not every frame of a half-second.
        showTimer = window.setTimeout(() => {
          showTimer = 0;
          if (distanceToEnd() > SHOW_FAR) {
            App.motion?.resume?.(button);
            button.hidden = false;
            App.nativeChat?.sync();
          }
        }, SHOW_AFTER_MS);
      }
    }
    document.body.classList.toggle("chat-scroll-following", !!jump && !!valid());
  }
  function pause() {
    jump = null;
    place = null;
    cancelFrame();
    detach();
    syncButton();
  }
  function write(top) {
    // Each frame is immediate; a native smooth scroll must not outlive our cancellation.
    window.scrollTo({ top, left: window.scrollX, behavior: "instant" });
    // Our own move, not the reader's (the scroll listener below).
    if (attached) attachY = window.scrollY;
  }
  // The window stays at the end of an answer that is still written, because
  // the reader asked for it ("Latest message" during the run, finish()). The
  // end is caught up over a few frames, so a new line glides in instead of
  // moving the text a line at a stroke. What comes under the answer a moment
  // after the run (its row, a card) still belongs to it: the following ends
  // ATTACH_TAIL_MS later.
  const ATTACH_EASE_MS = 90, ATTACH_TAIL_MS = 1500;
  let attached = false, attachFrame = 0, attachLast = 0, attachTimer = 0, attachY = 0;
  function working() {
    return Boolean(context?.runId && App.runRegistry?.isExecuting?.(context.runId));
  }
  function detach() {
    if (!attached) return;
    attached = false;
    if (attachFrame) window.cancelAnimationFrame(attachFrame);
    if (attachTimer) window.clearTimeout(attachTimer);
    attachFrame = attachTimer = 0;
    document.body.classList.remove("chat-scroll-attached");
  }
  function attach() {
    attached = true; attachLast = 0; attachY = window.scrollY;
    document.body.classList.add("chat-scroll-attached");
    follow();
  }
  function follow() {
    if (attached && !attachFrame) attachFrame = window.requestAnimationFrame(followStep);
  }
  function followStep(now) {
    attachFrame = 0;
    if (!attached) return;
    if (!valid() || occupied()) { detach(); syncButton(); return; }
    if (!working() && !attachTimer) {
      // Late content still asks follow() for a frame. While nothing
      // changes there is no need to measure the page to keep time.
      attachTimer = window.setTimeout(() => {
        attachTimer = 0;
        if (!working()) { detach(); syncButton(); }
      }, ATTACH_TAIL_MS);
    }
    const end = maxTop(), y = window.scrollY, gap = end - y;
    if (gap > .5) {
      const elapsed = attachLast ? Math.min(50, now - attachLast) : 16;
      const step = motion.matches ? gap : Math.max(1, gap * (1 - Math.exp(-elapsed / ATTACH_EASE_MS)));
      write(Math.min(end, Math.ceil(y + step)));
    }
    attachLast = gap > .5 ? now : 0;
    if (gap > .5) attachFrame = window.requestAnimationFrame(followStep);
  }
  // A rewrite can change the number of lines above the reader. Pin the
  // first block they can still see, even when the answer spans many screens.
  function preserveReadingPlace(body) {
    if (window.scrollY <= 0 || !body?.isConnected || body.getBoundingClientRect().top >= 0) return null;
    let above = null;
    for (const block of body.children) {
      if (block.getBoundingClientRect().bottom > 0) return preserveAbove(above, block);
      above = block;
    }
    return preserveAbove(body, body.nextElementSibling);
  }
  function preserveAbove(element, anchor = null) {
    if (!element?.isConnected || !valid() || occupied() || window.scrollY <= 0) return null;
    const bounds = element.getBoundingClientRect();
    if (bounds.bottom > 0) return null;
    // The next content edge includes collapsing margins outside the activity.
    const position = () => (anchor?.isConnected ? anchor.getBoundingClientRect().top : element.getBoundingClientRect().bottom) + window.scrollY;
    const y = window.scrollY, before = position(), owner = context;
    cancelFrame();
    return () => {
      if (!element.isConnected || context !== owner || !valid()) return;
      // Use document coordinates so native scroll anchoring, if it already ran,
      // cannot double the correction. Preserve the same text in the viewport.
      const shift = position() - before;
      // Growth above the reader that the run's floor took into the reserve
      // below: the floor grows with it, or the page could not follow and the
      // text in view would move down by that much.
      const missing = y + shift - maxTop();
      if (peak && missing > 0) {
        peak = Math.max(peak, contentHeight(container().getBoundingClientRect())) + missing;
        updateReserve(true);
      }
      const target = Math.max(0, Math.min(maxTop(), y + shift));
      if (Math.abs(target - window.scrollY) > .5) write(target);
      syncButton();
    };
  }
  function finish() {
    // At the end because the reader asked, while the answer is still written.
    const stay = jump === "latest" && working();
    jump = null; started = null; place = null;
    if (stay) attach();
    syncButton();
  }
  // How long an opened conversation keeps its newest question in place while
  // late layout settles (fonts, marks, the activity line, file rows).
  const OPEN_SETTLE_MS = 600;
  function step(now) {
    frame = 0;
    if (!valid() || !jump || occupied()) { pause(); return; }
    const questionTop = updateReserve();
    const limit = maxTop();
    if (jump === "open") {
      // No ride: the position is written as it is, in every frame of the
      // short settle, and only when the question actually moved.
      const target = Math.min(placeTop() ?? questionTop ?? limit, limit);
      if (Math.abs(target - window.scrollY) > .5) write(target);
      if (started === null) started = now;
      if (now - started < OPEN_SETTLE_MS) frame = window.requestAnimationFrame(step);
      else finish();
      return;
    }
    // Re-measured every frame: the question settles, history is appended and
    // the composer collapses while the jump runs.
    // "Latest message" keeps the content end it was pressed for in view: text
    // streaming in meanwhile must not stretch the jump into following, while
    // a composer that grows (focus on narrow screens) still moves the end.
    let goal = jump === "head" ? questionTop ?? limit : limit;
    if (jump === "latest") {
      const end = contentEnd();
      if (destination === null) destination = end;
      if (end !== null && destination !== null) goal = limit - (end - destination);
    }
    const target = Math.min(goal, limit);
    const y = window.scrollY;
    if (Math.abs(target - y) <= 1 || motion.matches) {
      if (Math.abs(target - y) > .5) write(target);
      finish(); return;
    }
    if (started === null) { started = now; from = y; }
    if (onTap) { onTap = false; started = Math.max(started, now - FIRST_FRAME_MS); }
    const progress = Math.min(1, Math.max(0, now - started) / travel);
    const eased = 1 - Math.pow(1 - progress, 3);
    write(Math.round(from + (target - from) * eased));
    if (progress < 1) frame = window.requestAnimationFrame(step);
    else finish();
  }
  // The offset the floor keeps in reach with or without the keyboard's
  // room: the newest question at the top.
  function floorTop() { return floor ? headTop() : null; }
  // The floor alone, for a caller between its own reads and writes
  // (composer-keyboard.js): nothing here reads the layout after the write,
  // as syncButton in changed() would.
  function fitFloor() { updateReserve(); }
  function changed(entries) {
    updateReserve(false, Array.isArray(entries));
    if (!valid()) { pause(); return; }
    follow();
    syncButton();
  }
  function ensure() {
    const column = container();
    const composer = column?.querySelector(".input-section");
    if (!button && composer) {
      button = document.createElement("button");
      button.type = "button"; button.className = "chat-scroll-latest";
      button.innerHTML = '<svg class="chat-scroll-latest-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 4v12m-4.5-4.5L10 16l4.5-4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Latest message</span>';
      button.setAttribute("aria-label", "Scroll to the latest message");
      button.hidden = true;
      button.addEventListener("click", event => {
        start("latest");
        // Keep keyboard focus usable without opening the mobile keyboard on a tap.
        if (event.detail === 0) document.getElementById("questionInput")?.focus({ preventScroll: true });
        else button.blur();
      });
      composer.append(button);
    }
    if (!observer && column && typeof ResizeObserver === "function") {
      observer = new ResizeObserver(changed);
      observer.observe(column);
      if (reserve) observer.observe(reserve);
    }
    updateReserve();
  }
  function project(next) {
    if (!next && !App.runRegistry?.visible()) {
      const basis = App.runRegistry?.getSelectedConversationIdentity?.();
      if (basis?.bookmarkId) next = {
        bookmarkId: basis.bookmarkId,
        auth: { user: window.auth?.currentUser, uid: window.auth?.currentUser?.uid, generation: App.authState?.generation },
        config: { executionMode: basis.executionMode, agentMode: !document.body.classList.contains('direct-comparison-active') }
      };
    }
    const eligible = next && (next.config?.executionMode === "agent" || next.config?.agentMode !== false);
    if (context?.runId !== next?.runId || context?.bookmarkId !== next?.bookmarkId
        || context?.auth?.generation !== next?.auth?.generation || !eligible) {
      pause();
      context = eligible ? next : null;
      peak = 0;
    } else if (button?.isConnected && reserve?.isConnected) {
      // run-view calls changed() once the projection has actually written.
      return;
    }
    ensure();
    syncButton();
  }
  // One explicit, cancellable jump. Streaming, review and completion never
  // start one; only Send, "Latest message" and opening a conversation do.
  function start(kind) {
    if (!valid()) return;
    cancelFrame();
    detach();
    App.composerKeyboard?.anchor?.();
    jump = kind;
    destination = null;
    onTap = false;
    syncButton();
    if (desktop.matches || document.documentElement.classList.contains("native-chat")) {
      // Neither editor needs the mobile browser's keyboard layout pass.
      // Start on the tap and arrive with the composer's own glide.
      travel = App.motion?.ms("layer") ?? 320;
      started = window.performance.now();
      from = window.scrollY;
      onTap = true;
      frame = window.requestAnimationFrame(step);
    } else {
      travel = 420;
      // Give the collapsing field and question a frame to settle first.
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(step);
      });
    }
  }
  function sent() { start("head"); }
  // The phone menu goes with the tap that chose a chat, not once it loaded.
  function closeMenu() {
    if (window.innerWidth < 1100 && document.querySelector('.sidebar.active')) {
      document.getElementById('sidebarToggleInner')?.click();
    }
  }
  // An opened conversation stands at its newest question before its first
  // frame: no ride from the top through every answer,
  // and on a phone the question is never left under the floating header,
  // as it was at the absolute end. Only "Latest message" and Send move.
  // A chat opened in a hidden page (app-update.js reloads only then) gets
  // its opening once the page is shown; until then nothing measures.
  let openWhenShown = false;
  function opened() {
    // A second call while a returned-to place still settles keeps it.
    const held = jump === "open" ? place : null;
    closeMenu();
    project(App.runRegistry?.visible());
    openWhenShown = document.hidden && valid();
    if (openWhenShown) return;
    // A place is for this opening only, never for the chat opened next.
    if (!valid() || occupied()) { pendingPlace = null; return; }
    cancelFrame();
    detach();
    App.composerKeyboard?.anchor?.();
    jump = "open";
    destination = null;
    place = pendingPlace || held;
    pendingPlace = null;
    const questionTop = updateReserve();
    const limit = maxTop();
    const target = Math.min(placeTop() ?? questionTop ?? limit, limit);
    if (Math.abs(target - window.scrollY) > .5) write(target);
    started = window.performance.now();
    syncButton();
    frame = window.requestAnimationFrame(step);
  }
  function interrupt(event) {
    if (event.target?.closest?.(".chat-scroll-latest")) return;
    // The following ends with any sign of the reader, also a typed letter
    // (not a modifier held alone); only a wheel towards the end goes with it.
    const along = event.type === "wheel" && event.deltaY > 0;
    const modifier = event.type === "keydown" && ["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(event.key);
    if (attached && !along && !modifier) { detach(); syncButton(); }
    if (event.type === "keydown" && !["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " ", "Tab", "Escape"].includes(event.key)) return;
    if (jump) pause();
  }
  ["wheel", "touchstart", "pointerdown", "keydown"].forEach(name => {
    window.addEventListener(name, interrupt, { passive: true, capture: true });
  });
  // A reader who scrolls up leaves the room the floor held below the window:
  // it goes now, not with the turn's next change. After the run none comes,
  // and scrolling back down found the white under the turn again.
  // A move up that was not ours is the reader's (the scrollbar's handle,
  // which sends no pointer event): the following ends.
  const ATTACH_SLACK = 8;
  window.addEventListener("scroll", () => {
    if (attached && window.scrollY < attachY - ATTACH_SLACK) detach();
    // A ride measures in each of its frames anyway.
    if (holdingSpace && !frame) releaseSoon();
    syncButton();
  }, { passive: true });
  let width = window.innerWidth;
  window.addEventListener("resize", () => {
    // Another width sets the turn anew; the phone's keyboard does not.
    if (window.innerWidth !== width) { width = window.innerWidth; peak = 0; tallest = 0; }
    changed();
  }, { passive: true });
  window.visualViewport?.addEventListener("resize", changed, { passive: true });
  document.addEventListener("selectionchange", () => { if (!window.getSelection()?.isCollapsed) pause(); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause();
    else if (openWhenShown) opened();
  });
  // A registry event comes before the DOM update. Only a change of
  // ownership matters here; run-view and ResizeObserver see the new size.
  window.addEventListener("consensio:run-registry-change", () => { if (context && !valid()) project(null); });
  // The next opened() returns to this place (a function giving the scroll
  // offset) instead of the newest question; once, then as usual.
  function returnTo(where) { pendingPlace = typeof where === "function" ? where : null; }
  App.chatScroll = { project, changed, sent, opened, closeMenu, latest: () => start("latest"), preserveAbove, preserveReadingPlace, returnTo, floorTop, fitFloor,
    writing: () => { if (attached || jump === "latest" || jump === "open") pause(); } };
})();
