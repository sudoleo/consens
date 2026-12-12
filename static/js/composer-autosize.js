// Owns the question field's height, its multiline layout and width changes,
// and keeps the page in place while it is typed in.
//
// Head bundle (render-blocking, no DOM work at load): app-bootstrap.js sizes
// a question that waits in the field before the first paint
// (App.sizeQuestionInput). app-init installs the listeners once
// (App.initComposerAutosize); App.resizeQuestionInput remains the public
// trigger.
//
// The text is measured in a hidden twin with the field's sizing styles, not
// in the field itself. Measuring the field at height 0 made it, and the page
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

  function measure(input, width) {
    const styles = window.getComputedStyle(input);
    const mirror = twinFor(input);
    // Reading the live style between writes to the twin forces the
    // browser to flush styles while the field grows.
    const values = SIZING.map(name => styles.getPropertyValue(name));
    const minHeight = Number.parseFloat(styles.minHeight) || 52;
    const maxHeight = Number.parseFloat(styles.maxHeight) || 220;
    SIZING.forEach((name, i) => {
      if (mirror.style.getPropertyValue(name) !== values[i]) mirror.style.setProperty(name, values[i]);
    });
    const targetWidth = width + "px";
    if (mirror.style.width !== targetWidth) mirror.style.width = targetWidth;
    // An empty field is as tall as its hint (scrollHeight includes it).
    const hint = input.value ? "" : input.placeholder;
    if (mirror.placeholder !== hint) mirror.placeholder = hint;
    if (mirror.value !== input.value) mirror.value = input.value;
    const contentHeight = mirror.scrollHeight;
    return { minHeight, maxHeight, contentHeight, nextHeight: Math.max(minHeight, Math.min(contentHeight, maxHeight)) };
  }

  // instant: no glide (first paint, a width or state change); only typing
  // lets the field grow softly.
  function apply(input, instant, width) {
    const measured = measure(input, width);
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

  function sizeQuestionInput(input, options = {}) {
    if (!input || !input.isConnected) return null;
    // Not shown (Watches hides the chat column): at width 0 the twin set
    // every word on its own line and the multiline form stayed after the
    // way back. The width observer measures again once the field returns.
    const width = input.getBoundingClientRect().width;
    if (!width) return null;
    const instant = options.instant !== false;
    const measured = apply(input, instant, width);
    const container = input.closest(".chat-input-container");
    if (!container) return measured;

    // Ab der zweiten Zeile bekommt der Text die ganze Breite und die
    // Knopfzeile rutscht darunter (Optik in composer.css, nur Desktop —
    // Mobile ist aufgeklappt ohnehin schon so gebaut).
    //
    // Zurueck geht es NUR beim leeren Feld, und das ist Absicht: das
    // Umschalten aendert die Breite des Feldes, und derselbe Text
    // braucht breit oft eine Zeile weniger als schmal. Eine Bedingung,
    // die selbst von dieser Breite abhaengt, wuerde in diesem
    // Zwischenbereich bei jedem Tastendruck zwischen beiden Formen
    // hin- und herspringen. Leer/nicht leer ist in beiden Breiten
    // dasselbe und damit der einzige stabile Ausstieg.
    const isMultiline = container.classList.contains(MULTILINE);
    const wantsMultiline = input.value.length > 0 &&
      (isMultiline || measured.nextHeight > measured.minHeight + 1);
    if (wantsMultiline !== isMultiline) {
      container.classList.toggle(MULTILINE, wantsMultiline);
      // Die neue Breite ergibt eine andere Zeilenzahl — ohne zweite
      // Messung bliebe die Hoehe der alten Form bis zum naechsten
      // Tastendruck stehen.
      return apply(input, true, input.getBoundingClientRect().width);
    }
    return measured;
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

  window.App.initComposerAutosize = function (questionInput) {
    if (!questionInput) return () => {};
    const resizeQuestionInput = () => sizeQuestionInput(questionInput);

    // Typing measures once per frame, before it is painted and after every
    // other write of the task: sending clears the field in the same click
    // that builds the thread, and a measurement in between forced the whole
    // new layout once more.
    let inputFrame = null;
    questionInput.addEventListener("input", () => {
      if (inputFrame !== null) return;
      inputFrame = requestAnimationFrame(() => {
        inputFrame = null;
        sizeQuestionInput(questionInput, { instant: false });
      });
    });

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
    window.addEventListener("scroll", () => {
      if (typingTop === null || Math.abs(window.scrollY - typingTop) <= .5) return;
      window.scrollTo({ top: typingTop, left: window.scrollX, behavior: "instant" });
    }, { passive: true });
    window.addEventListener("resize", resizeQuestionInput, { passive: true });
    // Empty textarea scrollHeight includes its placeholder. Only a new hint
    // counts: the same words written again (the Agent's composer does it on
    // every key press) re-measured at once and cut the soft growth short.
    let placeholder = questionInput.placeholder;
    new MutationObserver(() => {
      if (questionInput.placeholder === window.App.t(placeholder)) return;
      placeholder = questionInput.placeholder;
      resizeQuestionInput();
    }).observe(questionInput, { attributes: true, attributeFilter: ["placeholder"] });

    // A viewport or sidebar change can animate the available width after the
    // window resize event. Re-measure each actual width, including its final
    // value. Ignore height-only notifications from our own writes.
    let previousWidth = questionInput.getBoundingClientRect().width;
    let widthFrame = null;
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(() => {
        const width = questionInput.getBoundingClientRect().width;
        if (width === previousWidth) return;
        previousWidth = width;
        if (widthFrame !== null) return;
        widthFrame = requestAnimationFrame(() => {
          widthFrame = null;
          resizeQuestionInput();
        });
      }).observe(questionInput);
    }
    requestAnimationFrame(resizeQuestionInput);
    return resizeQuestionInput;
  };
})();
