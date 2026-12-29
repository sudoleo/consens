// Owns the question field's height, its multiline layout and width changes,
// and keeps the page in place while it is typed in.
//
// Head bundle (render-blocking, no DOM work at load): app-bootstrap.js sizes
// a question that waits in the field before the first paint
// (App.sizeQuestionInput). Early input and the full app share a single
// set of listeners (App.initComposerAutosize) and an explicit trigger
// (App.resizeQuestionInput).
//
// Changes in height are measured in a hidden twin with the field's sizing
// styles. Measuring the field at height 0 made it, and the page
// with it, a moment shorter on every key press (a reader at the end of a long
// chat was pulled up by the scroll clamp), and it gave the height no start
// value to glide from: the start field grows downward in one soft step per
// line (composer.css).
(function () {
  window.App = window.App || {};
  const MULTILINE = "is-multiline";
  // Everything that decides how tall the same text sets.
  const SIZING = ["box-sizing", "padding-top", "padding-right", "padding-bottom", "padding-left",
    "border-top-width", "border-right-width", "border-bottom-width", "border-left-width", "border-top-style",
    "border-right-style", "border-bottom-style", "border-left-style", "font-family", "font-size", "font-weight",
    "font-style", "font-stretch", "font-variant", "font-feature-settings", "font-kerning", "letter-spacing",
    "word-spacing", "line-height", "text-indent", "text-transform", "text-rendering", "white-space",
    "word-break", "overflow-wrap", "tab-size", "direction"];
  let twin = null;

  function twinFor(input) {
    if (twin?.isConnected) return twin;
    twin = document.createElement("textarea");
    twin.className = "input-field-twin";
    twin.setAttribute("aria-hidden", "true");
    twin.tabIndex = -1;
    twin.readOnly = true;
    twin.rows = 1;
    Object.assign(twin.style, {
      position: "absolute", top: "0", left: "-10000px", height: "0", minHeight: "0", maxHeight: "none",
      overflow: "hidden", visibility: "hidden", pointerEvents: "none", resize: "none",
      // Its own layout stays apart from the page's (size containment would
      // hide the very height it measures).
      contain: "layout style",
    });
    (input.ownerDocument.body || input.ownerDocument.documentElement).append(twin);
    return twin;
  }

  // What the empty field shows of the next message (composer-next.js) counts
  // as if it were written: it is there to be read, and Tab then moves nothing.
  const TAKE_WIDTH = 56;
  const suggested = input => (!input.value && input.classList.contains("has-next-message") && window.App.nextMessage?.text()) || "";

  function measure(input, width, minimum) {
    const styles = window.getComputedStyle(input);
    const minHeight = minimum ?? (Number.parseFloat(styles.minHeight) || 52);
    const maxHeight = Number.parseFloat(styles.maxHeight) || 220;
    // The closed phone pill always holds one line. The hint is clipped
    // there, and expanding it measures the open field afresh.
    if (!input.value && minHeight === maxHeight) {
      return { minHeight, maxHeight, contentHeight: minHeight, nextHeight: minHeight };
    }
    // Reading the live style between writes to the twin forces the
    // browser to flush styles while the field grows.
    const next = suggested(input), written = input.value || next;
    const values = SIZING.map(name => styles.getPropertyValue(name));
    if (next) {
      // The empty field keeps its hint on one line; what takes the words stands at their end.
      values[SIZING.indexOf("white-space")] = "pre-wrap";
      values[SIZING.indexOf("padding-right")] = `${(parseFloat(styles.paddingRight) || 0) + TAKE_WIDTH}px`;
    }
    const mirror = twinFor(input);
    SIZING.forEach((name, i) => {
      if (mirror.style.getPropertyValue(name) !== values[i]) mirror.style.setProperty(name, values[i]);
    });
    const targetWidth = width + "px";
    if (mirror.style.width !== targetWidth) mirror.style.width = targetWidth;
    // An empty field is as tall as its hint (scrollHeight includes it).
    const hint = written ? "" : input.placeholder;
    if (mirror.placeholder !== hint) mirror.placeholder = hint;
    if (mirror.value !== written) mirror.value = written;
    // scrollHeight includes padding, but not the fixed top and bottom
    // insets. The live field is sized border-box.
    const inset = (parseFloat(mirror.style.borderTopWidth) || 0) + (parseFloat(mirror.style.borderBottomWidth) || 0);
    const contentHeight = mirror.scrollHeight + inset;
    return { minHeight, maxHeight, contentHeight, nextHeight: Math.max(minHeight, Math.min(contentHeight, maxHeight)) };
  }

  // instant: no glide (first paint, a width or state change); only typing
  // lets the field grow softly.
  function apply(input, instant, measured) {
    const height = `${Math.ceil(measured.nextHeight)}px`;
    const overflow = measured.contentHeight > measured.maxHeight + 1 ? "auto" : "hidden";
    if (input.style.overflowY !== overflow) input.style.overflowY = overflow;
    if (input.style.height !== height) {
      if (instant) {
        input.style.transition = "none";
        input.style.height = height;
        // The new height is the style the next transition starts from.
        void window.getComputedStyle(input).transitionDuration;
        input.style.transition = "";
      } else input.style.height = height;
    }
    return measured;
  }

  // Only the desktop thread trades a single row for the full text width.
  // Read the gap the narrow field would occupy between the two controls.
  // Measuring at the expanded width instead would flip the layout back
  // and forth. Leave a character or two of room before folding it back.
  function inlineThread() {
    return window.matchMedia?.("(min-width: 1100px)").matches
      && !document.body.matches(".is-hero:not(.is-project-field), .direct-comparison-preview");
  }

  function fitsBetweenControls(input, container) {
    const lead = container.querySelector(".composer-lead")?.getBoundingClientRect();
    const models = container.querySelector(".composer-models")?.getBoundingClientRect();
    const end = models?.width ? models : container.querySelector(".input-actions-container")?.getBoundingClientRect();
    if (!lead?.width || !end?.width) return false;
    const gap = parseFloat(getComputedStyle(container).columnGap) || 0;
    const spare = parseFloat(getComputedStyle(input).fontSize) || 16;
    const width = end.left - lead.right - gap * 2 - spare;
    if (width <= 0) return false;
    const narrow = measure(input, width);
    return narrow.contentHeight <= narrow.minHeight + 1;
  }

  // The tool row stays against the bottom edge while the text moves above
  // it. Keep the actual textarea and its selection at the new size.
  const reshaping = new WeakMap();
  function changeRow(input, container, multiline, instant) {
    const animate = !instant && container.animate && !document.hidden
      && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      && !document.body.classList.contains("composer-gliding");
    const from = animate ? container.getBoundingClientRect().height : 0;
    reshaping.get(container)?.cancel();
    container.classList.toggle(MULTILINE, multiline);
    const width = input.getBoundingClientRect().width;
    measuredWidths.set(input, width);
    const measured = apply(input, true, measure(input, width));
    if (from) {
      const to = container.getBoundingClientRect().height;
      const frame = height => ({ height: height + "px", alignContent: "flex-end" });
      reshaping.set(container, container.animate([frame(from), frame(to)], {
        duration: window.App.motion?.ms("press") ?? 120, easing: window.App.motion?.ease("out") || "ease-out",
      }));
    }
    return measured;
  }

  const measuredWidths = new WeakMap();
  // Fields that opened up for a suggested message. They stay so while somebody
  // writes something else instead: the first letter would jump into another row.
  const opened = new WeakSet();
  function sizeQuestionInput(input, options = {}) {
    if (!input || !input.isConnected || document.documentElement.classList.contains("native-chat")) return null;
    // Not shown (Watches hides the chat column): at width 0 the twin set
    // every word on its own line and the multiline form stayed after the
    // way back. The width observer measures again once the field returns.
    // Text entered in flight wraps at the destination, never against
    // the moving edge or the animated minimum height.
    const glide = window.App.glidingField;
    const width = glide?.width ?? input.getBoundingClientRect().width;
    measuredWidths.set(input, width);
    if (!width) return null;
    const instant = options.instant !== false;
    const measured = measure(input, width, glide?.minHeight);
    const container = input.closest(".chat-input-container");
    if (!container) return apply(input, instant, measured);

    const multiline = container.classList.contains(MULTILINE);
    const needsRoom = measured.nextHeight > measured.minHeight + 1;
    const next = suggested(input), written = !!input.value || (!!next && measured.minHeight !== measured.maxHeight);
    if (next && needsRoom) opened.add(input);
    else if (!written) opened.delete(input);
    if (!inlineThread()) {
      // The text already owns the full width. Keep its growth transition.
      container.classList.toggle(MULTILINE, written && (needsRoom || multiline));
      const height = Math.ceil(measured.nextHeight);
      if (glide && input.style.height !== height + "px") glide.resize(height);
      return apply(input, instant, measured);
    }
    const wide = written && (needsRoom || (multiline && (opened.has(input) || !fitsBetweenControls(input, container))));
    return wide === multiline ? apply(input, instant, measured) : changeRow(input, container, wide, instant);
  }
  window.App.sizeQuestionInput = sizeQuestionInput;

  // The whole composer inside the visible part of the page (a phone's
  // keyboard takes the bottom of it).
  function composerInView(input) {
    const box = (input.closest(".input-section") || input).getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = viewport ? viewport.offsetTop : 0;
    const bottom = top + (viewport ? viewport.height : window.innerHeight);
    return box.height > 0 && box.top >= top - 1 && box.bottom <= bottom + 1;
  }

  // At either limit the live field can tell us it still fits its box.
  // Copying a long draft into the twin lays out the whole text twice.
  function keepsHeight(field) {
    if (!field.value) return false;
    if (field.style.overflowY === "auto") {
      if (window.App.glidingField || !field.parentElement.classList.contains(MULTILINE)) return false;
      const maximum = parseFloat(window.getComputedStyle(field).maxHeight);
      const height = field.clientHeight;
      // Near the limit a scrollbar can itself wrap a line. Leave those
      // cases and a field still growing to the measurement without it.
      return height > 0 && field.offsetHeight === Math.round(maximum)
        && field.style.height === Math.ceil(maximum) + "px" && field.scrollHeight > 2 * height;
    }
    if (field.style.overflowY !== "hidden") return false;
    // A wide, one-line draft may now fit between the controls.
    if (field.parentElement.classList.contains(MULTILINE) && inlineThread()) return false;
    const minimum = parseFloat(window.getComputedStyle(field).minHeight);
    const height = field.clientHeight;
    return height > 0 && field.offsetHeight === Math.ceil(minimum)
      && field.style.height === Math.ceil(minimum) + "px" && field.scrollHeight <= height;
  }

  const installed = new WeakMap();
  window.App.initComposerAutosize = function (questionInput) {
    if (!questionInput) return () => {};
    if (installed.has(questionInput)) return installed.get(questionInput);
    let measureFrame = null, instant = false;
    const resizeQuestionInput = () => {
      if (measureFrame !== null) cancelAnimationFrame(measureFrame);
      measureFrame = null;
      instant = false;
      return sizeQuestionInput(questionInput);
    };
    installed.set(questionInput, resizeQuestionInput);

    // Typing measures once per frame, before it is painted and after every
    // other write of the task: sending clears the field in the same click
    // that builds the thread, and a measurement in between forced the whole
    // new layout once more.
    function schedule(immediateHeight) {
      if (document.documentElement.classList.contains("native-chat")) return;
      instant ||= immediateHeight;
      if (measureFrame !== null) return;
      measureFrame = requestAnimationFrame(() => {
        measureFrame = null;
        const now = instant;
        instant = false;
        if (now || !keepsHeight(questionInput)) sizeQuestionInput(questionInput, { instant: now });
      });
    }
    questionInput.addEventListener("input", () => schedule(false));

    // Typing never moves the conversation. Chrome brings the caret into view
    // as if the sticky composer stood at the page's end, so a reader further
    // up was pulled 42px down with every key. While the composer
    // is in view, the caret is too: the page keeps the place it had before
    // the key. A field under a phone's keyboard is left to the browser. The
    // browser's scroll arrives before the next frame, which ends the guard.
    // Keys that share a frame keep the place from before the first of them:
    // the browser moves the page at once and reports it only in the frame, so
    // a second key read the moved place as the one to keep, and the page
    // stayed 42px further down for every such pair (fast typing in a long
    // chat, word by word).
    let typingTop = null, typingFrame = null;
    questionInput.addEventListener("beforeinput", () => {
      if (typingFrame !== null) return;
      typingTop = composerInView(questionInput) ? window.scrollY : null;
      typingFrame = requestAnimationFrame(() => { typingFrame = null; typingTop = null; });
    });
    // A real scroll in the same frame takes precedence over caret repair.
    const release = () => { typingTop = null; };
    window.addEventListener("wheel", release, { passive: true, capture: true });
    window.addEventListener("touchmove", release, { passive: true, capture: true });
    window.addEventListener("scroll", () => {
      if (typingTop === null || Math.abs(window.scrollY - typingTop) <= .5) return;
      window.scrollTo({ top: typingTop, left: window.scrollX, behavior: "instant" });
    }, { passive: true });
    window.addEventListener("resize", resizeQuestionInput, { passive: true });
    // Only an empty textarea takes its height from the hint. A hint
    // updated behind a draft must not interrupt its growth.
    let placeholder = questionInput.placeholder;
    new MutationObserver(() => {
      if (questionInput.placeholder === (window.App.t?.(placeholder) ?? placeholder)) return;
      placeholder = questionInput.placeholder;
      if (!questionInput.value) resizeQuestionInput();
    }).observe(questionInput, { attributes: true, attributeFilter: ["placeholder"] });

    // A viewport or sidebar change can animate the available width after the
    // window resize event. Re-measure each actual width, including its final
    // value. Ignore height-only notifications from our own writes.
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(entries => {
        const width = entries?.[0]?.borderBoxSize?.[0]?.inlineSize ?? questionInput.getBoundingClientRect().width;
        // The glide measured the final width before it started. Wrapping
        // the draft at each intermediate width changes that target in flight.
        if (width !== measuredWidths.get(questionInput) && !document.body.classList.contains("composer-gliding")) schedule(true);
      }).observe(questionInput, { box: "border-box" });
    }
    schedule(true);
    return resizeQuestionInput;
  };
})();
