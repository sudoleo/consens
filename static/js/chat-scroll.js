// Follow a new message to the end. Once the reader scrolls up, further
// chunks of that same answer must leave their reading position alone, until
// they are back at the end.
(function (window, document) {
  "use strict";
  const App = window.App = window.App || {};
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const desktop = window.matchMedia("(min-width: 641px) and (hover: hover) and (pointer: fine)");
  const NEAR_END = 80;
  let context = null, frame = 0, observer = null, button = null, reserve = null;
  let started = null, from = 0;
  let settleTimer = 0;
  const nativeChat = () => document.documentElement.classList.contains("native-chat");
  let travel = 420, previousProgress = 0;
  const NATIVE_TRAVEL_MS = 200;
  // Whoever sends wants to be at the new message. Within one screen the ride
  // shows the way there; from further up it would only rush past what was
  // read, so it sets off just short of the message.
  const SEND_MS = 240, RUN_UP = 120;
  // A ride that starts on the tap shares its first frame with whatever the
  // tap set off. However late that frame comes, it draws one frame's travel:
  // counted from the tap, 60ms of rendering were over half of the way.
  const FIRST_FRAME_MS = 16;
  // After a busy frame resume at the observed cadence. A fixed 16 ms
  // would double the step on a 120 Hz screen.
  let frameMs = 0;
  function frameStep(elapsed) {
    if (elapsed == null || elapsed > 34) return frameMs || FIRST_FRAME_MS;
    // One missed refresh looks like a switch from 60 to 30 Hz. Give
    // this frame the old pace and follow the new one if it persists.
    const step = frameMs && elapsed > frameMs * 1.5 ? frameMs : elapsed;
    if (elapsed >= 4) frameMs = elapsed;
    return step;
  }
  let onTap = false;
  // "head": the current question to the top; "end": the end of the thread;
  // "message": the end too, no further than a message sent into the running
  // answer stays in view; "latest": the end of the content as it was when
  // "Latest message" was pressed; "read": on to what was missed, no further
  // than the last line that was read (missed).
  let jump = null, destination = null, message = null, lastRead = null;
  // A place to return to instead of the newest question (a search hit, or
  // where the chat was read, reading-place.js): read again in each frame of
  // the settle.
  let pendingPlace = null, place = null;
  // The opening goes to the end of an answer that is still being written.
  let toEnd = false;
  // After a reload the chat stands there before its running answer is picked
  // up (agent-chat.js resume), which draws its end anew: { chat, place, run }, until
  // that run is on the page or the reader took over. Where nothing says yet
  // that an answer is being written, only `until` then: later it is a new one.
  let joins = null;
  const JOINS_MS = 15000;
  const chatOf = shown => shown?.bookmarkId || shown?.basis?.bookmarkId || shown?.bookmark?.id || "";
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
      && document.getElementById("watchDashboard")?.hidden !== false
      && !document.body.classList.contains("is-watch-view");
  }
  // Live collections pick up a newly mounted dialog synchronously without
  // searching the message history on each scroll or animation frame.
  const dialogs = document.getElementsByTagName("dialog");
  const headers = document.getElementsByClassName("app-mobile-header");
  // Words stay selected after they were copied. Whoever then scrolls down
  // is done with them.
  let leftSelection = false;
  function covered() {
    return Array.prototype.some.call(dialogs, dialog => dialog.open && !dialog.classList.contains("is-docked"));
  }
  function readingElsewhere() {
    return document.hidden || (!leftSelection && !window.getSelection()?.isCollapsed)
      || document.body.classList.contains("answer-reader-modal");
  }
  function occupied() { return readingElsewhere() || covered(); }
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
  function positionOf(element) {
    return Math.max(0, Math.round(element.getBoundingClientRect().top + window.scrollY - landing(element)));
  }
  function topOf(element) {
    return element?.getClientRects().length ? positionOf(element) : null;
  }
  function headTop() {
    const question = head();
    return question ? positionOf(question) : null;
  }
  // Keep a couple of live lines from pulling the page down when they fold
  // at the bottom. A closed tool output must never leave a screen of space.
  const MAX_RESERVE = 64;
  // A phone can wrap the first sentence below a generated picture across
  // three lines. Leave that space at the page end, not above the status.
  function pictureRoom() {
    const body = window.innerWidth <= 640 && document.getElementById("agentAnswerBody");
    return body && !body.firstChild && body.previousElementSibling?.matches(".agent-made-pictures:not([hidden])")
      ? Math.ceil(parseFloat(window.getComputedStyle(body).lineHeight) * 3) || 0 : 0;
  }
  // More of it for this turn: the place of something that went (letGo).
  let given = 0, pictureLines = 0;
  let floor = "", floorPeak = 0, peak = 0, tallest = 0;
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
      // The first step on a tap already measures the floor. If a
      // gesture cancelled the step, the queued measurement still runs.
      if (!onTap || !frame) changed();
    });
  }
  function updateReserve(hold = false, measuring = false) {
    const column = container();
    if (!column) return;
    // A folded plan or reasoning line holds the page still for the reader.
    // Reopening, even the same run, needs the real end throughout restoration.
    if (jump === "open") peak = given = pictureLines = 0;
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
    if (question && !document.body.classList.contains("is-hero") && !document.body.classList.contains("is-watch-view") && column.getClientRects().length) {
      const bounds = column.getBoundingClientRect();
      // The keyboard and the column change in one layout (setRoom).
      const laid = document.body.classList.contains("keyboard-room")
        ? parseFloat(document.body.style.getPropertyValue("--keyboard-room")) || 0 : 0;
      const room = App.composerKeyboard?.room?.() ?? laid;
      const after = Math.max(0, document.body.getBoundingClientRect().bottom - bounds.bottom - laid) + room
        + (parseFloat(window.getComputedStyle(document.body).marginBottom) || 0);
      target = Math.max(0, Math.round(question.getBoundingClientRect().top + window.scrollY - landing(question, column, bounds)));
      // The window at its tallest at this width: a phone's toolbars that
      // fold away while scrolling must not find the page end above them.
      tallest = Math.max(tallest, window.innerHeight);
      const live = working(), running = live || checking();
      if (peak || running) {
        const content = contentHeight(bounds);
        const lines = live ? pictureRoom() : 0;
        // Folding a live line or discarding a picture must not consume
        // the space already in view. Scrolling up still releases it.
        pictureLines = Math.max(pictureLines, lines);
        // Round down to a layout unit so fractional lines do not add a scroll pixel.
        if (!hold) {
          const visible = Math.floor((tallest - after - bounds.top) * 64) / 64;
          peak = Math.min(peak, content + MAX_RESERVE + given + pictureLines, Math.max(content, visible));
        }
        if (running) peak = Math.max(peak, content + lines);
        // What folds away in a glide (foldAbove) still has its full height in
        // the first frame: letting go there takes the page down with it.
        else if (peak <= content && !given) peak = 0;
        holdingSpace = peak > content;
      }
      // The column's own floor (shell.css) still holds on a short page,
      // the keyboard's room in it: a first question sent with the keyboard
      // up left a page the room taller than the screen, and "Latest
      // message" pointed at the blank under the keyboard.
      const screen = room ? `calc(100dvh - 10px - ${room}px)` : "calc(100dvh - 10px)";
      next = `max(${screen}, ${peak}px)`;
    }
    if (next !== floor) {
      // A new run can have reset peak while the old minimum still holds
      // both observed boxes. Defer a release past this resize delivery.
      // A growing floor must be in place before scroll clamping.
      if (measuring && peak < floorPeak) {
        releaseSoon();
        return target;
      }
      floor = next;
      floorPeak = next ? peak : 0;
      column.style.minHeight = next;
    }
    // A taller floor never changes the question's top. Use the same
    // geometry for the ride instead of reading layout after the write.
    return target;
  }
  function contentEnd() {
    return reserve?.isConnected ? reserve.getBoundingClientRect().bottom + window.scrollY : null;
  }
  // WebKit can deliver fewer page updates than the display supports,
  // especially while building the next answer. UIKit scrolls independently.
  // Nothing on the page can cancel it: a write only shifts what is left of
  // it, and a new ride takes its place. A ride to where the page already is
  // does not count as one, hence the pixel aside.
  // It may set off late; standing still for REST frames after that, it is over.
  const GLIDE_MAX_MS = 900, GLIDE_RIDES = 3, START_FRAMES = 18, REST_FRAMES = 6;
  let glide = null, abandoned = -Infinity, bound = null;
  function systemScroll(top) { window.scrollTo({ top, left: window.scrollX, behavior: App.scrollBehavior() }); }
  // Under the finger: the page's position is a frame old by now, so it
  // comes to rest where it is about to be instead of creeping back.
  function haltGlide() {
    if (!glide?.rides) return;
    const y = window.scrollY, ahead = y - glide.y || Math.sign(glide.to - y) || 1;
    systemScroll(Math.max(0, y + ahead));
    glide = null;
  }
  // False once the ride is over.
  function glideStep(target, y, now) {
    if (!glide) {
      glide = { rides: 0, y, still: 0 };
      // Many screens would rush past and wake every skipped turn on the way.
      if (Math.abs(target - y) > window.innerHeight) {
        write(target - Math.sign(target - y) * (jump === "latest" ? window.innerHeight : RUN_UP));
        glide.y = window.scrollY;
        return true;
      }
    }
    glide.still = Math.abs(y - glide.y) > .5 ? 0 : glide.still + 1;
    glide.y = y;
    if (glide.rides && Math.abs(y - glide.to) > 1 && glide.still < REST_FRAMES && now - glide.since < GLIDE_MAX_MS) return true;
    // What came into view on the way can have moved the end. Where that was
    // above the reader the page went along by itself: no way back up.
    if (glide.rides && (target - y) * glide.way < 0) return false;
    if (glide.rides === GLIDE_RIDES) { write(target); return false; }
    glide.way = target - y;
    glide.rides += 1; glide.to = target; glide.since = now; glide.still = -START_FRAMES;
    systemScroll(target);
    return true;
  }
  function cancelFrame() {
    if (glide?.rides) abandoned = window.performance.now();
    glide = null;
    trail = null;
    if (frame) window.cancelAnimationFrame(frame);
    if (settleTimer) window.clearTimeout(settleTimer);
    settleTimer = frame = 0; started = null;
  }
  // "Latest message" comes once the end stays out of reach a moment and by
  // more than the near-end band; it goes at once. Live lines that grow and
  // fold during a run made it flash on and off. Just out of
  // reach (up to SHOW_FAR) the wait ends; the next scroll or layout change
  // starts it again, instead of a check in every frame while idle.
  const SHOW_FAR = 160, SHOW_AFTER_MS = 500;
  let showTimer = 0;
  function distanceToEnd() {
    return jump || attached || !valid() || occupied() ? 0 : maxTop() - window.scrollY;
  }
  // A question of the agent can fill a small phone up to the header, and
  // the button above the field would stand on the chat's title.
  const BUTTON_ROOM = 50; // chat-scroll.css: 40px and its gap
  function crowded() {
    const header = headers[0];
    return Boolean(header?.getClientRects().length)
      && button.parentElement.getBoundingClientRect().top - BUTTON_ROOM < header.getBoundingClientRect().bottom;
  }
  // A question in the row of its task (order-asks.js) is read and answered right where the button would stand.
  function overAsk() {
    const { top } = button.parentElement.getBoundingClientRect();
    return [...document.querySelectorAll(".order-ask-now:not([hidden])")].some(ask => {
      const box = ask.getBoundingClientRect();
      return box.height > 0 && box.top < top && box.bottom > top - BUTTON_ROOM;
    });
  }
  // A comment on a changed line, an earlier question: with the keyboard up
  // the button would stand on the field or its actions.
  function writing() {
    const field = document.activeElement;
    return Boolean(field?.matches("textarea, input, [contenteditable='true']"))
      && Boolean(container()?.contains(field)) && !button.parentElement.contains(field);
  }
  // A message that failed says under it what can be done now. On a small phone
  // that stands under the field and still is not far enough away for the button.
  function coversStep() {
    for (const id of ["agentPlanCard", "agentReviewNotice"]) {
      const card = document.getElementById(id);
      if (!card || card.hidden) continue;
      const edge = button.parentElement.getBoundingClientRect().top;
      for (const step of card.querySelectorAll("button")) {
        if (step.getClientRects().length && step.getBoundingClientRect().bottom > edge) return true;
      }
    }
    return false;
  }
  function showFrom(distance) {
    return distance > 0 && distance <= SHOW_FAR && coversStep() ? 0 : SHOW_FAR;
  }
  function syncButton(scrolling = false) {
    if (button) {
      const distance = distanceToEnd();
      // The timer checks both edges before showing the button. A scroll
      // still far from the end cannot reveal it any sooner.
      // On the phone the header and field stay fixed while the page
      // coasts. Focus and resize still check their clearance.
      if (scrolling === true && distance > SHOW_FAR && (showTimer || (!button.hidden && nativeChat()))) return;
      const away = distance > NEAR_END && (crowded() || writing() || overAsk()), far = showFrom(distance);
      if (distance <= far || away) {
        if (showTimer) window.clearTimeout(showTimer);
        showTimer = 0;
        if (!button.hidden && (distance <= Math.min(far, NEAR_END) || away)) {
          App.motion?.hold?.(button);
          button.hidden = true;
          App.nativeChat?.sync();
        }
      } else if (button.hidden && !showTimer) {
        // Scroll and resize events cancel the wait. Only the deadline
        // needs a fresh measurement, not every frame of a half-second.
        showTimer = window.setTimeout(() => {
          showTimer = 0;
          const distance = distanceToEnd();
          if (distance > showFrom(distance) && !crowded() && !writing() && !overAsk()) {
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
    jump = message = lastRead = null;
    place = null; toEnd = false;
    cancelFrame();
    detach();
    syncButton();
    App.chatHold?.accept();
  }
  function write(top) {
    stopNative();
    // Each frame is immediate; a native smooth scroll must not outlive our cancellation.
    // A ride of ours that is still under way ends with one over the last pixel.
    const now = window.performance.now(), under = now - abandoned < GLIDE_MAX_MS;
    if (bound?.top === top && now < bound.until && Math.abs(window.scrollY - top) <= 1) return;
    bound = under ? { top, until: now + 300 } : null;
    window.scrollTo({ top: under ? Math.abs(top - 1) : top, left: window.scrollX, behavior: "instant" });
    if (under) { abandoned = -Infinity; systemScroll(top); }
    // Our own move, not the reader's (the scroll listener below).
    if (attached) attachY = window.scrollY;
  }
  // After a move of ours iOS can report the place before it for a frame or two
  // more, but takes the next difference from where it really is. Reckoned from
  // the reported place, a correction for something that folds over several
  // frames counted the one before it twice, and the text hopped up and down.
  const LATE_MS = 120;
  let moves = [];
  function remember(from, to) {
    const now = window.performance.now();
    moves = moves.filter(move => now - move.at < LATE_MS);
    moves.push({ from, to, at: now });
  }
  // Where the page is, once `y` as reported has caught up with our own moves.
  function settled(y = window.scrollY) {
    const now = window.performance.now(), recent = moves.filter(move => now - move.at < LATE_MS);
    const latest = recent.at(-1);
    if (!latest || Math.abs(latest.to - y) <= 1) return y;
    return recent.some(move => Math.abs(move.from - y) <= 1 || Math.abs(move.to - y) <= 1) ? latest.to : y;
  }
  // Text that changed above the reader moves the page by the difference.
  // iOS scrolls on by itself: while the page coasts scrollY is a frame old,
  // and set to a position made from it the text jerked back by that frame.
  function moveTo(top) {
    if (window.performance.now() - abandoned < GLIDE_MAX_MS) { write(top); return; }
    stopNative();
    const by = top - settled();
    if (Math.abs(by) <= .5) return;
    remember(window.scrollY, top);
    window.scrollBy({ top: by, behavior: "instant" });
    if (attached) attachY = window.scrollY;
    App.chatHold?.accept();
  }
  // Catch up over a few frames so new lines glide in. A row or card that
  // arrives just after the answer belongs to it too.
  const FOLLOW_MS = 48, ATTACH_TAIL_MS = 1500;
  let attached = null, attachFrame = 0, attachTimer = 0, attachY = 0;
  let trail = null;
  function working() {
    return Boolean(context?.runId && App.runRegistry?.isExecuting?.(context.runId));
  }
  // The line that says so under the answer goes when the reviewers are
  // through: like a live line that folds, it takes no text down with it.
  function checking() {
    return Boolean(document.querySelector('#agentAnswer .agent-review-status[data-state="running"]'));
  }
  // The phone consumes one destination per change of height. A newer
  // destination supersedes even a reply that is still crossing the bridge.
  let nativeTarget = null, usePage = false;
  function stopNative() {
    if (!nativeTarget) return;
    const { channel } = nativeTarget;
    nativeTarget = null;
    App.native.scrollChat(channel, "stop").catch(() => {});
  }
  function driveNative(top, action) {
    if (usePage || motion.matches || !nativeChat() || !App.native?.can?.("chat-scroll")
        || window.performance.now() - abandoned < GLIDE_MAX_MS) return false;
    const channel = App.nativeChat?.scrollChannel?.();
    if (!channel) return false;
    if (nativeTarget?.channel === channel && nativeTarget.top === top) return true;
    const request = nativeTarget = { channel, top };
    function fallback() {
      if (request !== nativeTarget) return;
      nativeTarget = null;
      usePage = true;
      follow();
    }
    App.native.scrollChat(channel, action, top).then(accepted => { if (!accepted) fallback(); }, fallback);
    return true;
  }
  function detach() {
    stopNative();
    usePage = false;
    if (!attached) return;
    attached = null;
    trail = null;
    if (attachFrame) window.cancelAnimationFrame(attachFrame);
    if (attachTimer) window.clearTimeout(attachTimer);
    attachFrame = attachTimer = 0;
    document.body.classList.remove("chat-scroll-attached");
  }
  function attach(kind) {
    draggedUp = false;
    attached = kind; attachY = window.scrollY;
    document.body.classList.add("chat-scroll-attached");
    App.chatHold?.accept();
    follow();
  }
  function follow() {
    if (attached && !attachFrame) attachFrame = window.requestAnimationFrame(followStep);
  }
  // Critical damping starts a new line from rest and carries velocity
  // across further lines. Integrate exactly in time, retaining subpixels
  // even where the browser rounds each scroll to a whole pixel.
  function catchUp(y, end, now) {
    if (!trail || Math.abs(trail.y - y) > 1) trail = { y, speed: 0, at: null };
    const elapsed = frameStep(trail.at === null ? null : now - trail.at);
    const gap = end - trail.y;
    const drift = gap / FOLLOW_MS - trail.speed;
    const decay = Math.exp(-elapsed / FOLLOW_MS);
    trail.speed = (trail.speed + drift * elapsed / FOLLOW_MS) * decay;
    trail.y = Math.min(end, end - (gap + drift * elapsed) * decay);
    trail.at = now;
    return trail.y;
  }
  // The same end in one step, for a line that glides in by itself
  // (thread-glide.js). Only for a page that is following already, or that
  // is being opened there. False where the reader stays where they are.
  function toEndNow() {
    if (jump === "open" && valid() && !occupied()) { alignOpening(updateReserve()); return true; }
    if (!attached || !valid() || occupied()) return false;
    updateReserve();
    const end = maxTop();
    if (end - window.scrollY > .5) write(end);
    trail = null;
    return true;
  }
  // While told work folds away over the answer (foldAbove), the end comes
  // closer in every frame. Going there meanwhile ends in the browser's clamp,
  // which takes the page back with a jerk.
  const FOLDS_MS = 340;
  let foldsUntil = 0;
  function followStep(now) {
    attachFrame = 0;
    if (!attached) return;
    // A picture or settings dialog only borrows the screen. Its close event
    // resumes the same live answer unless the reader already left the end.
    if (!valid()) { detach(); syncButton(); return; }
    if (covered()) { stopNative(); return; }
    if (readingElsewhere()) { detach(); syncButton(); return; }
    if (!working() && !attachTimer) {
      // Late content still asks follow() for a frame. While nothing
      // changes there is no need to measure the page to keep time.
      attachTimer = window.setTimeout(() => {
        attachTimer = 0;
        if (!working()) { detach(); syncButton(); }
      }, ATTACH_TAIL_MS);
    }
    if (now < foldsUntil) {
      stopNative();
      trail = null;
      attachFrame = window.requestAnimationFrame(followStep);
      return;
    }
    const end = maxTop(), y = window.scrollY;
    if (end - y <= .5) { stopNative(); trail = null; return; }
    if (driveNative(end, "follow")) { trail = null; return; }
    stopNative();
    const next = motion.matches ? end : catchUp(y, end, now);
    const scale = Math.max(1, window.devicePixelRatio || 1);
    const top = end - next <= .5 ? end : Math.round(next * scale) / scale;
    if (top > y) write(top);
    if (top < end) attachFrame = window.requestAnimationFrame(followStep);
    else trail = null;
  }
  // Moving the live turn into history can briefly shorten the page and
  // clamp its scroll position. This handover is synchronous and changes
  // the run itself, unlike a rewrite inside the same answer.
  function preserveTurn() {
    const top = window.scrollY, chat = chatOf(context);
    if (!top || !valid() || occupied()) return null;
    return () => {
      if (valid() && chatOf(context) === chat && !occupied() && window.scrollY < top) write(top);
    };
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
  function preserveAbove(element, anchor = null, { keepEnd = false } = {}) {
    if (!element?.isConnected || !valid() || occupied() || window.scrollY <= 0) return null;
    // The side chat scrolls on its own (side-chat.js), over a page that stays.
    if (element.closest(".side-chat")) return null;
    const bounds = element.getBoundingClientRect();
    if (bounds.bottom > 0) {
      // An older review can finish after the live tail has expired. Only
      // preserve the actual bottom, not the wider band for resuming a run.
      if (!keepEnd || jump || Math.abs(maxTop() - window.scrollY) > 1) return null;
      const owner = context;
      return () => {
        if (context !== owner || !valid() || occupied() || jump) return;
        if (maxTop() - window.scrollY > 1) write(maxTop());
        syncButton();
      };
    }
    // The next content edge includes collapsing margins outside the activity.
    const position = () => (anchor?.isConnected ? anchor.getBoundingClientRect().top : element.getBoundingClientRect().bottom) + window.scrollY;
    // What changed before this is not part of it.
    App.chatHold?.check();
    const y = window.scrollY, before = position(), owner = context;
    // A background redraw is not a reading gesture. Cancelling just the
    // pending frame here would strand the jump and hide Latest indefinitely.
    return () => {
      if (!element.isConnected || context !== owner || !valid()) return;
      // Use document coordinates so native scroll anchoring, if it already ran,
      // cannot double the correction. Preserve the same text in the viewport.
      carry(position() - before, y);
      App.chatHold?.accept();
    };
  }
  // The text above the reader became `shift` taller: the page goes along.
  function carry(shift, reported = window.scrollY) {
    const y = settled(reported);
    if (jump && destination !== null) destination += shift;
    if (jump && started !== null && !onTap) from += shift;
    // Growth above the reader that the run's floor took into the reserve
    // below: the floor grows with it, or the page could not follow and the
    // text in view would move down by that much.
    const missing = y + shift - maxTop();
    if (peak && missing > 0) {
      peak = Math.max(peak, contentHeight(container().getBoundingClientRect())) + missing;
      updateReserve(true);
    }
    const target = Math.max(0, Math.min(maxTop(), y + shift));
    if (Math.abs(target - window.scrollY) > .5) moveTo(target);
    syncButton();
  }
  // An opening places the page itself, and work that folds away over the
  // answer glides on purpose (foldAbove).
  function holds() { return Boolean(valid()) && jump !== "open" && window.performance.now() >= foldsUntil; }
  // `change` takes something large out of the running answer: a picture that is
  // not made after all. What the reader sees below stays where it is, over room
  // that the answer's next words fill. Out of view, it goes like any live line.
  // The helpers over the field (helper-bar.js) go the same way, and take that
  // room back when they come again: once they have glided to their height, or
  // the page would be too short in between and the text slip down.
  const TAKEN_BACK_MS = 500;
  function letGo(element, change) {
    const height = () => {
      if (!element?.isConnected || !element.getClientRects().length) return 0;
      // The last picture takes both of its margins with it. A status
      // line folding at the same time needs the full reserve of its own.
      const box = element.getBoundingClientRect(), style = window.getComputedStyle(element);
      return box.height + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
    };
    const restore = preserveAbove(element, element?.nextElementSibling), before = height();
    change();
    const left = before - height(), owner = context;
    if (valid() && left > 0) given += left;
    else if (given && left < 0) window.setTimeout(() => { if (context === owner) given = Math.max(0, given + left); }, TAKEN_BACK_MS);
    restore?.();
  }
  // The told work over a finished answer goes in `change`, many screens of it
  // at times (agent-activity.js closeTale). The answer stays where it is being
  // read and the page moves in its stead, no further than to its question.
  // Returns how far the answer still moved up in the window, which the page
  // keeps as room at its end. Undefined where the chat is not the page.
  // `replaced`: so much of it the answer's first line takes in place (the last
  // status line). For that part nothing has to move.
  function foldAbove(element, change, replaced = 0) {
    if (!valid() || !container()?.contains(element) || element.closest("dialog, .side-chat")) return undefined;
    const bottom = () => element.getBoundingClientRect().bottom + window.scrollY;
    const y = window.scrollY, before = bottom(), top = headTop() ?? 0;
    change();
    const gone = before - bottom();
    if (gone <= 0) return 0;
    given += gone;
    foldsUntil = window.performance.now() + FOLDS_MS;
    window.setTimeout(() => App.chatHold?.accept(), FOLDS_MS);
    const by = Math.max(0, Math.min(gone - replaced, y - top));
    if (jump && started !== null && !onTap) from -= by;
    if (by || window.scrollY !== y) moveTo(y - by);
    updateReserve();
    return gone - by;
  }
  // `left` pixels of live lines go above and below `message` as the answer takes
  // their place (agent-activity.js land). The page keeps them as room at its
  // end: a page that got shorter during the message's glide would be clamped
  // by the browser and take the message back down with everything over it.
  // Lines taller than the window would carry it out at the top: there the
  // chat goes along at once, only as far as it stays in view.
  function makeRoom(message, left) {
    if (left <= 0 || !valid() || !container()?.contains(message) || message.closest("dialog, .side-chat")) return;
    given += left;
    const top = topOf(message);
    if (top !== null && window.scrollY > top) moveTo(top);
  }
  // A panel comes beside the chat or goes, and the column glides to another
  // width. The browser's own scroll anchoring gives up when that changes, so
  // the line being read ran off as every paragraph above it broke anew. The
  // words at the upper third stay, or the end for whoever was there.
  const HOLD_MS = 600;
  let holdFrame = 0, holdUntil = 0;
  function readLine() {
    const column = container(), at = document.caretPositionFromPoint?.bind(document);
    const box = column?.getBoundingClientRect();
    if (!box?.width) return null;
    for (const part of [.3, .4, .2, .5, .1]) {
      const x = box.left + box.width / 2, y = window.innerHeight * part;
      const caret = at ? at(x, y) : document.caretRangeFromPoint?.(x, y);
      const node = caret?.offsetNode || caret?.startContainer, offset = caret?.offset ?? caret?.startOffset ?? 0;
      if (node?.nodeType !== 3 || !node.length || !column.contains(node) || node.parentElement.closest(".input-section")) continue;
      const range = document.createRange(), first = Math.min(offset, node.length - 1);
      range.setStart(node, first);
      range.setEnd(node, first + 1);
      return () => (node.isConnected ? range.getClientRects()[0]?.top ?? null : null);
    }
    return null;
  }
  function letLineGo() {
    if (holdFrame) window.cancelAnimationFrame(holdFrame);
    holdFrame = 0;
    document.body.classList.remove("chat-scroll-holding");
  }
  function holdLine(edge = null) {
    // Keep the original word through an entire drag or a quick reversal.
    if (holdFrame) { holdUntil = window.performance.now() + HOLD_MS; return; }
    if (!valid() || jump || attached || window.scrollY <= 0) return;
    // In the app one holds, or the two undo each other's moves.
    if (edge && nativeChat() && App.chatHold) { App.chatHold.stay(edge, HOLD_MS); return; }
    const end = !edge && maxTop() - window.scrollY <= NEAR_END ? maxTop() - window.scrollY : null;
    // During a fold the text at the upper third can itself disappear.
    const line = edge ? () => edge.isConnected ? edge.getBoundingClientRect().top : null
      : end === null ? readLine() : null;
    const stood = line?.();
    if (end === null && stood == null) return;
    holdUntil = window.performance.now() + HOLD_MS;
    const owner = context;
    let last = window.scrollY;
    document.body.classList.add("chat-scroll-holding");
    const hold = now => {
      const top = end === null ? line() : null;
      if (context !== owner || !valid() || jump || attached || (end === null && top === null)) { letLineGo(); return; }
      // Moved by somebody else: the reader, or a page that became too short.
      if (Math.abs(settled() - last) > 1 && last <= maxTop()) { letLineGo(); return; }
      const target = Math.max(0, Math.min(maxTop(), end === null ? window.scrollY + top - stood : maxTop() - end));
      if (Math.abs(target - window.scrollY) > .5) moveTo(target);
      last = settled();
      if (now < holdUntil) holdFrame = window.requestAnimationFrame(hold);
      else { letLineGo(); syncButton(); }
    };
    holdFrame = window.requestAnimationFrame(hold);
  }
  // A fast reply can finish during the ride, before its text and cards settle.
  // Latest on an already finished chat is only a one-off jump.
  function followKind(kind) {
    if (kind === "open" && toEnd && working()) return "end";
    return kind === "end" || kind === "message" || (kind === "latest" && working()) ? kind : null;
  }
  function finish() {
    const kind = followKind(jump);
    jump = message = lastRead = null; started = null; place = null; toEnd = false;
    if (kind) attach(kind);
    syncButton();
    App.chatHold?.accept();
  }
  // How long an opened conversation keeps its newest question in place while
  // late layout settles (fonts, marks, the activity line, file rows).
  const OPEN_SETTLE_MS = 600;
  function step(now) {
    frame = 0;
    if (!valid() || !jump) { pause(); return; }
    if (covered() && working() && followKind(jump)) { cancelFrame(); finish(); return; }
    if (occupied()) { pause(); return; }
    if (jump === "open") {
      alignOpening(updateReserve());
      if (settleTimer) return;
      if (started === null) started = now;
      if (now - started < OPEN_SETTLE_MS) frame = window.requestAnimationFrame(step);
      else finish();
      return;
    }
    // Between content resizes only a held floor changes on scroll.
    // Avoid measuring the body, column and reserve on every frame.
    const questionTop = !observer || holdingSpace || onTap ? updateReserve() : jump === "head" ? headTop() : null;
    const limit = maxTop();
    // Re-measured every frame: the question settles, history is appended and
    // the composer collapses while the jump runs.
    // "Latest message" keeps the content end it was pressed for in view: text
    // streaming in meanwhile must not stretch the jump into following, while
    // a composer that grows (focus on narrow screens) still moves the end.
    let goal = (jump === "head" ? questionTop : jump === "message" ? topOf(message)
      : jump === "read" ? Math.max(window.scrollY, lastRead?.() ?? 0) : null) ?? limit;
    if (jump === "latest") {
      const end = contentEnd();
      if (destination === null) destination = end;
      if (end !== null && destination !== null) goal = limit - (end - destination);
    }
    const native = nativeChat();
    if (jump !== "latest" && !onTap && started !== null) {
      const elapsed = now - started - previousProgress * travel;
      started += elapsed - frameStep(elapsed);
    }
    // A native send takes the same route as the lines that follow.
    // Attach now so even a change during the ride reaches the phone.
    // From more than a screen away the page itself goes most of it: moved by
    // the phone, the window stood empty until the page had drawn the new place.
    if (jump === "end" && native && !motion.matches && App.native?.can?.("chat-scroll")
        && goal - window.scrollY > window.innerHeight) {
      write(goal - RUN_UP);
      frame = window.requestAnimationFrame(step);
      return;
    }
    if (jump === "end" && goal > window.scrollY + 1 && driveNative(goal, "send")) {
      finish();
      return;
    }
    // Send has a deadline, streaming does not. Let its destination
    // follow new lines at the same pace as after landing, even when
    // a whole paragraph arrives in the very last frame.
    if (jump === "end" && !motion.matches) {
      if (destination !== null && goal > destination) goal = catchUp(destination, goal, now);
      else trail = null;
      destination = goal;
    }
    const target = Math.min(goal, limit);
    const y = window.scrollY;
    if (Math.abs(target - y) <= 1 || motion.matches) {
      glide = null;
      if (Math.abs(target - y) > .5) write(target);
      finish(); return;
    }
    if (native && (jump === "latest" || ((jump === "head" || jump === "message" || jump === "read")
        && App.native?.can?.("chat-scroll")))) {
      onTap = false;
      if (glideStep(target, y, now)) frame = window.requestAnimationFrame(step);
      else { glide = null; finish(); }
      return;
    }
    if (started === null || onTap) {
      started = onTap ? Math.max(started, now - FIRST_FRAME_MS) : now;
      previousProgress = 0;
      from = jump === "latest" || Math.abs(target - y) <= window.innerHeight ? y : target - Math.sign(target - y) * RUN_UP;
      onTap = false;
    }
    const progress = Math.min(1, Math.max(0, now - started) / travel);
    // Ease a moving destination from the position already on screen.
    const current = previousProgress ? y : from;
    const share = 1 - Math.pow((1 - progress) / (1 - previousProgress), native ? 2 : 3);
    previousProgress = progress;
    write(Math.round(current + (target - current) * share));
    if (progress < 1) frame = window.requestAnimationFrame(step);
    else finish();
  }
  // The floor alone, for a caller between its own reads and writes
  // (composer-keyboard.js): nothing here reads the layout after the write,
  // as syncButton in changed() would.
  function fitFloor(draftDelta = 0) {
    // The part of the floor that belonged to a taller editor is not a
    // folded reasoning line. Keeping it would leave space below the answer.
    if (draftDelta < 0) peak = Math.max(0, peak + draftDelta);
    updateReserve();
    // WebKit can deliver the clamp's scroll event after another line grew
    // the page. It still belongs to the field, not a drag up by the reader.
    if (draftDelta < 0 && attached) {
      attachY = Math.min(attachY, maxTop());
      follow();
    }
  }
  function changed(entries) {
    if (Array.isArray(entries)) App.chatHold?.check();
    // run-view still has to hand the draft back to the editor. Its first
    // layout would measure the old field, then Send would measure again.
    // Openings, an existing floor and the first word still settle now.
    if (entries?.rendered && observer && working() && !joins?.run && !settleTimer && !holdingSpace) {
      if (jump === "end" && onTap && frame) return;
      if (!peak && !jump && !attached && !awaitingReply) { releaseSoon(); return; }
    }
    const questionTop = updateReserve(false, Array.isArray(entries));
    if (!valid()) { pause(); return; }
    // A scroll while waiting for the reply pauses the activity. Its first
    // text is a new message, even if the whole answer arrived in one go.
    if (awaitingReply && hasReply()) {
      awaitingReply = false;
      if (!jump && !attached && !occupied() && !writing()) {
        if (touched?.owner === context) touched.reply = true;
        else start("end");
      }
    }
    // Before this layout is painted: the next frame would show it out of place first.
    if (settleTimer || jump === "open") {
      if (toEnd && working() && covered()) { cancelFrame(); finish(); return; }
      if (occupied()) { pause(); return; }
      alignOpening(questionTop);
    }
    follow();
    if (joins?.run && joins.run === context?.runId && working() && !occupied()) settleAt(joins.place);
    syncButton();
  }
  function ensure() {
    const column = container();
    const composer = column?.querySelector(".input-section");
    if (!button && composer) {
      button = document.createElement("button");
      button.type = "button"; button.className = "chat-scroll-latest";
      button.innerHTML = '<svg class="chat-scroll-latest-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M10 4v12m-4.5-4.5L10 16l4.5-4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Latest message</span>';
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
      // The fixed field can change only the column’s bottom padding after
      // the first frame, still moving the end of a short last answer.
      observer.observe(column, { box: "border-box" });
      if (reserve) observer.observe(reserve);
    }
  }
  function project(next, { rendering = false } = {}) {
    if (!next && !App.runRegistry?.visible()) {
      const basis = App.runRegistry?.getSelectedConversationIdentity?.();
      if (basis?.bookmarkId) next = {
        bookmarkId: basis.bookmarkId, turnId: basis.turnId,
        auth: { user: window.auth?.currentUser, uid: window.auth?.currentUser?.uid, generation: App.authState?.generation },
        config: { executionMode: basis.executionMode, agentMode: !document.body.classList.contains('direct-comparison-active') }
      };
    }
    const eligible = next && (next.config?.executionMode === "agent" || next.config?.agentMode !== false);
    if (context?.runId !== next?.runId || context?.bookmarkId !== next?.bookmarkId
        || context?.auth?.generation !== next?.auth?.generation || !eligible) {
      pause();
      awaitingReply = false;
      // Between the saved chat and its run nothing is on the page for a moment.
      // Without a chat before it: a first message, which nothing opened.
      if (next) {
        const chat = chatOf(next), waits = joins && joins.chat === chat && window.performance.now() < joins.until ? joins : null;
        const back = eligible && next.metadata?.resumed && (waits || (!context && !next.basis));
        joins = back ? { chat, place: waits?.place || null, run: next.runId } : null;
      }
      context = eligible ? next : null;
      peak = given = pictureLines = 0;
    } else if (button?.isConnected && reserve?.isConnected) {
      // A late transcript can move the cached question into history.
      // The correction for its layout must not chase a different question.
      if (next.bookmarkId && context.turnId !== next.turnId) {
        if (nativeChat() && jump === "open" && !place && !toEnd && context.turnId) pause();
        context = next;
      }
      // run-view calls changed() once the projection has actually written.
      return;
    }
    ensure();
    // Between project and changed, run-view replaces the old turn.
    // Measuring here would force layout of the very nodes it is removing.
    if (!rendering) {
      updateReserve();
      syncButton();
    }
  }
  // One cancellable jump. Layout changes adjust the destination in flight.
  function start(kind) {
    if (!valid()) return;
    cancelFrame();
    detach();
    App.composerKeyboard?.anchor?.();
    jump = kind;
    frameMs = 0;
    destination = null;
    onTap = false;
    const sending = kind !== "latest" && kind !== "read", layer = App.motion?.ms("layer") ?? 320;
    syncButton();
    if (desktop.matches || nativeChat()) {
      // Neither editor needs the mobile browser's keyboard layout pass.
      // Start on the tap. A desktop jump arrives with the composer's glide.
      travel = nativeChat() ? Math.min(layer, NATIVE_TRAVEL_MS) : sending ? Math.min(layer, SEND_MS) : layer;
      started = window.performance.now();
      onTap = true;
      frame = window.requestAnimationFrame(step);
    } else {
      travel = sending ? SEND_MS : 420;
      // Give the collapsing field and question a frame to settle first.
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(step);
      });
    }
  }
  let awaitingReply = false;
  function hasReply() { return Boolean(context?.consensus?.streamText || context?.consensus?.text); }
  // Where the page stood as the last message was sent.
  let sentFrom = null;
  function sent() {
    sentFrom = { context, top: window.scrollY };
    const live = valid() && working();
    awaitingReply = live && !hasReply();
    start(live ? "end" : "head");
  }
  // To a message just sent into the running answer. False where the chat
  // stays: the message then needs its line above the field (agent-chat.js).
  function reach(element) {
    if (!valid() || occupied() || !element?.getClientRects().length) return false;
    message = element;
    start("message");
    return true;
  }
  // The message left the thread again, it waits over the field for the network:
  // the ride to it was for nothing. Called before the saved chat is shown;
  // what it returns, once that stands. Whoever scrolled away from the message
  // meanwhile stays where they are.
  function unsent() {
    if (sentFrom?.context !== context) return null;
    const chat = chatOf(context), top = following() || jump ? sentFrom.top : window.scrollY;
    return () => { if (valid() && !occupied() && chatOf(context) === chat) settleAt(() => top, false); };
  }
  // Where the page stands with the last lines read so far under the header.
  // Counted from their block: what stands above the answer can change with
  // the same delivery, and its last block is drawn anew. An answer that has
  // not begun is read from its question on.
  const READ_LINES = 2;
  function readSoFar() {
    const body = document.getElementById("agentAnswerBody"), index = (body?.children.length || 0) - 1;
    if (index < 0) return headTop;
    const rest = body.getBoundingClientRect().bottom - body.children[index].getBoundingClientRect().top;
    return () => {
      const block = body.isConnected && body.children[index];
      if (!block?.getClientRects().length) return null;
      const lines = READ_LINES * (parseFloat(window.getComputedStyle(body).lineHeight) || 0);
      return Math.max(0, Math.round(block.getBoundingClientRect().top + window.scrollY + rest - lines - landing(body)));
    };
  }
  // A stretch of the answer comes in one go, for nobody could be reached while
  // it was written. To the end with it, the page would rush past lines nobody
  // has read. It goes on like a turned page instead, and "Latest message" leads
  // to the end. Called before the delivery; what it returns, after it. What
  // leaves the last lines in view is followed like any other.
  function missed() {
    if (!following() || !valid() || occupied()) return null;
    const owner = context, read = readSoFar();
    return () => {
      if (context !== owner || !following() || !valid() || occupied()) return;
      updateReserve();
      const top = read();
      if (top === null || maxTop() - top <= 1) return;
      start("read");
      lastRead = read;
    };
  }
  // The phone menu goes with the tap that chose a chat, not once it loaded.
  function closeMenu() {
    if (window.innerWidth < 1100 && document.querySelector('.sidebar.active')) {
      document.getElementById('sidebarToggleInner')?.click();
    }
  }
  function alignOpening(questionTop) {
    const wanted = placeTop() ?? (toEnd ? null : questionTop);
    const limit = maxTop();
    const target = Math.min(wanted ?? limit, limit);
    if (Math.abs(target - window.scrollY) > .5) write(target);
  }
  // An opened conversation stands where it was being read (reading-place.js),
  // else at the end of an answer that is still being written, which it then
  // follows, else at its newest question, before its first frame: no ride from the top through every answer,
  // and on a phone the question is never left under the floating header,
  // as it was at the absolute end. Only "Latest message" and Send move.
  // A chat opened in a hidden page (app-update.js reloads only then), or
  // behind Watches or Tasks, gets its opening once it is shown; until then
  // nothing measures. `unasked`: it came by itself and leaves the menu open.
  // `running`: its newest answer is being written, also where no run on this
  // page says so yet.
  let openWhenShown = false;
  function opened({ unasked = false, running = false } = {}) {
    awaitingReply = false;
    joins = null;
    // A second call while a returned-to place still settles keeps it.
    const held = jump === "open" ? place : null, heldEnd = jump === "open" && toEnd ? chatOf(context) : "";
    if (!unasked) closeMenu();
    project(App.runRegistry?.visible());
    openWhenShown = document.body.classList.contains("is-watch-view") || (document.hidden && valid());
    const chat = chatOf(context);
    if (openWhenShown) { if (running && !working()) joins = { chat, place: null, until: Infinity }; return; }
    // A place is for this opening only, never for the chat opened next.
    if (!valid() || occupied()) { pendingPlace = null; return; }
    // Runs from the registry skip the saved chat's pre-layout fold.
    if (nativeChat() && context.runId) {
      const ask = document.getElementById("threadAsk"), text = document.getElementById("threadAskText");
      if (ask && text && !ask.classList.contains("is-long")) App.syncQuestionFold?.(ask, text);
    }
    const live = running || working() || Boolean(App.readingPlace?.wasWriting?.()) || Boolean(heldEnd && heldEnd === chat);
    const read = App.readingPlace?.take({ running: live });
    const at = (!pendingPlace?.id || pendingPlace.id === chat ? pendingPlace?.where : null) || held || read;
    pendingPlace = null;
    settleAt(at, live);
    if (chat && !working()) joins = { chat, place: at, until: live ? Infinity : window.performance.now() + JOINS_MS };
  }
  // Puts the page there at once and keeps it there while late layout settles.
  function settleAt(at, live = true) {
    joins = null;
    cancelFrame();
    detach();
    App.composerKeyboard?.anchor?.();
    jump = "open";
    destination = null;
    place = at || null;
    toEnd = live && !place;
    alignOpening(updateReserve());
    // On the phone the viewport is fixed. Check once after the drawer
    // unlocks, then let actual layout changes drive the rest of the settle.
    if (nativeChat() && observer) {
      settleTimer = window.setTimeout(() => {
        settleTimer = 0;
        cancelFrame();
        finish();
      }, OPEN_SETTLE_MS);
    }
    started = window.performance.now();
    syncButton();
    frame = window.requestAnimationFrame(step);
  }
  // Following an answer, unlike opening a chat or a jump to a finished one,
  // goes on under a click and while the next message is typed.
  function following() {
    return Boolean(attached) || (working() && (jump === "end" || jump === "message" || jump === "latest"));
  }
  // Up to where "Latest message" would come: between the two the lines ran on
  // behind the field, and nothing said so. One line that arrives while the
  // reader gets there is already more than a few pixels.
  const BACK_AT_END = SHOW_FAR, GESTURE_MS = 1500;
  // When the reader last moved down by hand: a scroll that nobody asked for
  // (a restored place, a page that became shorter) is no wish to follow.
  let downAt = -Infinity;
  // The scrollbar's handle sends no event of its own, only the scroll.
  let draggedUp = false;
  function resume() {
    if (attached || jump || !working() || !valid() || occupied() || writing()) return;
    if (maxTop() - window.scrollY <= BACK_AT_END) { attach("end"); syncButton(); }
  }
  function goesDown() {
    downAt = window.performance.now();
    leftSelection = true;
    resume();
  }
  // The wheel over an output with its own scroll moves that one first.
  function scrollsInside(target) {
    for (let node = target; node instanceof Element && node !== document.body; node = node.parentElement) {
      if (node.scrollTop > 0) return true;
    }
    return false;
  }
  // What opens in the conversation is what the reader wants to see now, and
  // following would carry it off.
  function opens(target) {
    return Boolean(target?.closest?.("summary, [aria-expanded]")) && !target.closest(".input-section")
      && Boolean(container()?.contains(target));
  }
  const inField = target => target instanceof Element && Boolean(target.closest("textarea, input, select, [contenteditable='true']"));
  function takesOver(event) {
    const { type, target } = event;
    if (type === "wheel") return event.deltaY < 0 && !event.ctrlKey && !scrollsInside(target);
    if (type === "pointerdown" || type === "click") return event.pointerType !== "touch" && opens(target);
    if (inField(target)) return !target.closest(".input-section") && Boolean(container()?.contains(target));
    if (["ArrowUp", "PageUp", "Home"].includes(event.key) || (event.key === " " && event.shiftKey)) return true;
    return (event.key === "Enter" || event.key === " ") && opens(target);
  }
  // Under a finger the page is the reader's, even if the first
  // words arrive while it rests there. Only a tap gives it back.
  const TAP_SLACK = 8;
  let touched = null;
  function interrupt(event) {
    const { type, target } = event;
    // Assistive activation can come without a pointer or a key. The
    // history should open under the reader, even during the last follow.
    if (type === "click" && (event.detail || !opens(target))) return;
    if (target?.closest?.(".chat-scroll-latest, dialog[open]:not(.is-docked)")) return;
    if (holdFrame && type !== "keydown") letLineGo();
    if (type === "touchstart" || takesOver(event)) joins = null;
    if (type === "keydown" && ["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(event.key)) return;
    if (type === "touchstart") {
      const resume = following() && !opens(target);
      if (resume || awaitingReply) touched = { y: window.scrollY, owner: context, resume };
      haltGlide();
      if (attached || jump) pause();
      return;
    }
    if (following() ? takesOver(event) : jump) pause();
    if (type === "wheel" && event.deltaY > 0) goesDown();
    if (type === "keydown" && ["ArrowDown", "PageDown", "End", " "].includes(event.key) && !event.shiftKey
        && !inField(target)) goesDown();
  }
  ["wheel", "touchstart", "pointerdown", "keydown", "click"].forEach(name => {
    window.addEventListener(name, interrupt, { passive: true, capture: true });
  });
  window.addEventListener("touchmove", () => { downAt = window.performance.now(); }, { passive: true, capture: true });
  ["touchend", "touchcancel"].forEach(name => window.addEventListener(name, event => {
    if (event.touches?.length) return;
    const tap = touched;
    touched = null;
    if (!tap || tap.owner !== context || event.type === "touchcancel" || Math.abs(window.scrollY - tap.y) > TAP_SLACK) return;
    if (attached || jump || !valid() || occupied() || writing()) return;
    if (tap.reply) start("end");
    else if (tap.resume && working()) attach("end");
  }, { passive: true, capture: true }));
  // A reader who scrolls up leaves the room the floor held below the window:
  // it goes now, not with the turn's next change. After the run none comes,
  // and scrolling back down found the white under the turn again.
  // A move up that was not ours is the reader's (the scrollbar's handle,
  // which sends no pointer event): the following ends.
  const ATTACH_SLACK = 8;
  let lastY = window.scrollY;
  window.addEventListener("scroll", () => {
    const down = window.scrollY > lastY;
    lastY = window.scrollY;
    if (nativeTarget && attached && down) {
      attachY = window.scrollY;
      if (attachY >= nativeTarget.top - .5) nativeTarget = null;
    }
    // A collapsing tool or keyboard can clamp the page to a new end.
    if (attached && window.scrollY < attachY - ATTACH_SLACK) {
      if (window.scrollY < maxTop() - ATTACH_SLACK) { detach(); draggedUp = true; }
      else attachY = window.scrollY;
    }
    if (down && !attached && !jump && !touched && (draggedUp || window.performance.now() - downAt < GESTURE_MS)) resume();
    // A ride already hid the button and measures its own floor.
    if (jump && jump !== "open" && frame) return;
    if (holdingSpace && !frame) releaseSoon();
    syncButton(true);
  }, { passive: true });
  let width = window.innerWidth, height = window.innerHeight;
  function resized() {
    // WebKit can clamp the page and send a scroll between the visual and
    // window resize events. Pin the live end before that looks like a drag.
    const reflow = window.innerWidth !== width || window.innerHeight !== height;
    // Another width sets the turn anew; the phone's keyboard does not.
    if (window.innerWidth !== width) { width = window.innerWidth; peak = given = pictureLines = 0; tallest = 0; }
    height = window.innerHeight;
    changed();
    if (reflow && attached && working() && !occupied()) write(maxTop());
  }
  window.addEventListener("resize", resized, { passive: true });
  window.visualViewport?.addEventListener("resize", resized, { passive: true });
  document.addEventListener("focusin", syncButton);
  document.addEventListener("focusout", syncButton);
  document.addEventListener("close", event => {
    if (event.target?.localName === "dialog" && attached && !covered()) follow();
  }, true);
  document.addEventListener("selectionchange", () => {
    if (covered()) return;
    leftSelection = false;
    if (!window.getSelection()?.isCollapsed) pause();
    else if (button?.hidden) syncButton();
  });
  // A locked screen can miss an entire answer, including the end of the run.
  let followedRun = null;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      followedRun = followKind(jump || attached) ? context?.runId : null;
      pause();
      return;
    }
    const run = followedRun;
    followedRun = null;
    if (openWhenShown) { opened({ unasked: true }); return; }
    if (!run || run !== context?.runId || !valid()) return;
    if (covered()) { attach("end"); return; }
    if (occupied()) return;
    updateReserve();
    write(maxTop());
    attach("end");
  });
  // Without its own place given back, whoever closed the page opens a chat.
  window.addEventListener("consensio:view-changed", event => {
    if (event.detail?.page || !openWhenShown) return;
    if (event.detail?.restored) opened({ unasked: true });
    else openWhenShown = false;
  });
  // A registry event comes before the DOM update. Only a change of
  // ownership matters here; run-view and ResizeObserver see the new size.
  window.addEventListener("consensio:run-registry-change", () => { if (context && !valid()) project(null); });
  // An opening can lose to a different chat while its search hit loads.
  function returnTo(where, id) { pendingPlace = typeof where === "function" ? { where, id } : null; }
  // Whether the reader is at the end, or on the way there.
  function atEnd() { return following() || (valid() && maxTop() - window.scrollY <= BACK_AT_END); }
  App.chatScroll = { project, changed, sent, unsent, reach, missed, opened, closeMenu, latest: () => start("latest"), preserveTurn, preserveAbove, carry, settled, holds, preserveReadingPlace, letGo, makeRoom, foldAbove, toEndNow, holdLine, returnTo, atEnd, fitFloor, syncButton: () => syncButton(),
    stopNative, writing: () => { if (jump && !following()) pause(); } };
})(window, document);
