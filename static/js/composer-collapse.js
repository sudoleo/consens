// =====================================================================
// composer-collapse.js
// Der Composer auf dem Handy verhaelt sich wie in einem Chat-Client: nach
// einer abgeschickten Frage ist er EINE Zeile, und er oeffnet sich erst
// wieder, wenn man ihn anfasst, um die naechste Frage zu tippen. Verlaesst
// der Fokus ein leeres Feld, faellt er von selbst wieder zusammen.
//
// Bewusst NICHT am Scrollen aufgehaengt: das Aufklappen beim Hochscrollen
// hat den Composer beim Zurueckblaettern in die Antwort geschoben. Nach
// unten scrollen klappt weiterhin zu — dort ist das Zuklappen genau das,
// was man will (mehr Antwort sehen), und es kostet keine Geste.
//
// Zustand ist eine einzige Klasse an <body>, die Optik liegt in composer.css.
// Das Tablet animiert die Hoehe des Blocks, das Handy die Eingabe am
// unteren Rand, damit die Leisten darueber unabhaengig aufgehen koennen.
//
// Der Desktop hat KEINEN Zustand: dort ist die eine Zeile ab der ersten Frage
// einfach die Form des Composers, aufklappen gibt es nicht (User-Vorgabe).
// Das ist reines CSS in composer.css — dieses Modul
// ruehrt oberhalb von COLLAPSE_QUERY nichts an ausser der Feldhoehe beim
// Verlassen des Hero-Zustands.
//
// Am Handy (bis 640px) hat der leere Startbildschirm dieselbe Form wie der
// Chat: das Feld steht unten als Pille und oeffnet sich beim Antippen
// (composer.css "Phones: the start screen docks the field"). Die Tastatur
// bewegt den Block im Browser per Transform, in der App mit Tabs per bottom.
// Die Begruessung ist unabhaengig von der Feldhoehe am Fenster verankert.
// app-bootstrap.js setzt die Pille schon vor dem ersten Bild.
// Exporte: window.App.composer.{collapse,expand,isCollapsed,isNarrow,isStartScreen}
// =====================================================================

(function () {
  "use strict";

  window.App = window.App || {};

  // Muss zur Breakpoint-Grenze der eingeklappten Optik in composer.css passen
  // (dieselbe, ab der der Composer fixiert am unteren Bildrand sitzt).
  const COLLAPSE_QUERY = "(max-width: 1099px)";
  // Die Handy-Grenze, ab der auch der Startbildschirm die Pille hat
  // (composer.css, app-bootstrap.js).
  const PHONE_QUERY = "(max-width: 640px)";
  const COLLAPSED_CLASS = "composer-collapsed";
  const ANIMATING_CLASS = "composer-animating";
  const COLLAPSING_CLASS = "composer-collapsing";
  // Kleine Scroll-Bewegungen (Momentum, Adressleiste, Layoutspruenge) duerfen
  // den Composer nicht flackern lassen.
  const SCROLL_THRESHOLD = 24;
  // Muss zur Transition-Dauer in shell.css passen (Notbremse, falls
  // transitionend ausbleibt, weil die Bewegung unterbrochen wurde).
  const ANIMATION_MS = 240;
  // So oft gleitet der Block hoechstens nach (settleAnimation).
  const SETTLE_LIMIT = 2;

  const mediaQuery = window.matchMedia(COLLAPSE_QUERY);
  const phoneQuery = window.matchMedia(PHONE_QUERY);
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let lastScrollY = window.scrollY;
  let animationTimer = null;
  let settles = 0;

  // Animiert wird der ganze Composer-Block, nicht nur das Eingabefeld: zum
  // eingeklappten Zustand gehoert auch der Disclaimer-Fuss, und der ist auf
  // einem 375er Schirm hoeher als das Feld selbst. Wuerde nur die Box
  // wachsen, klappte der Fuss trotzdem sprunghaft darunter auf.
  function composerBox() {
    return document.querySelector(".input-section");
  }

  // Was in der Hoehe gleitet: im Chat der ganze Block, auf dem Start am
  // Handy die Box (siehe oben).
  function movingBox() {
    return dockedStart() ? document.querySelector(".input-section .chat-input-container") : composerBox();
  }

  function questionField() {
    return document.getElementById("questionInput");
  }

  // Both starts keep the iPhone's tabs. Only the phone's hero starts with
  // the field at rest (layout: composer.css).
  function isStartScreen() {
    const classes = document.body.classList;
    return classes.contains("is-hero") || classes.contains("direct-comparison-preview");
  }

  // The phone's empty start screen, whose field docks at the bottom like a
  // chat's. Compare's start keeps its full composer under its cards.
  function dockedStart() {
    const classes = document.body.classList;
    return phoneQuery.matches && classes.contains("is-hero")
      && !classes.contains("direct-comparison-preview") && !classes.contains("direct-comparison-active");
  }

  function isCollapsible() {
    return mediaQuery.matches && (!isStartScreen() || dockedStart());
  }

  function isCollapsed() {
    return document.body.classList.contains(COLLAPSED_CLASS);
  }

  // Der Autosizer (composer-autosize.js) schreibt bei jedem Tastendruck eine
  // INLINE-Hoehe ins Feld — die schlaegt jede Regel aus shell.css. Nach jedem
  // Umschalten muss er deshalb neu rechnen: sonst behaelt das Feld die Hoehe
  // des anderen Zustands, der Text scrollt in einem 34-px-Kasten weg und der
  // Cursor steht sichtbar ausserhalb des Feldes, in das man gerade tippt.
  function syncFieldHeight() {
    window.App.resizeQuestionInput?.();
  }

  // Alles, was im eingeklappten Zustand unsichtbar waere und deshalb nicht
  // hinter dem Ruecken des Nutzers verschwinden darf.
  function hasUnfinishedBusiness() {
    const input = questionField();
    if (input && input.value.trim()) return true;

    const attachments = document.getElementById("attachmentBar");
    if (attachments && !attachments.hidden) return true;

    const quote = document.getElementById("composerQuote");
    if (quote && !quote.hidden || window.App.lineNotes?.has()) return true;

    // The row's way out when the chat models did not load stays in reach.
    const retry = document.getElementById("agentModelsRetry");
    if (retry && !retry.hidden) return true;

    const inputBox = document.querySelector(".input-section .chat-input-container");
    if (inputBox && (inputBox.classList.contains("attach-menu-open") ||
                     inputBox.querySelector(".model-picker-menu.is-open"))) {
      return true;
    }

    return false;
  }

  // ---- Die Bewegung -------------------------------------------------------
  // At the end of a chat, shrinking the column's reserve in one go clamps
  // scrollY by a whole row. Keep the underlying space until the fold ends
  // so reversing it cannot force an early scroll.
  let foldingRoom = null;
  function foldRoom(section, timing) {
    if (!window.scrollY || isStartScreen()) return;
    const column = section.closest(".container");
    const from = column?.style.getPropertyValue("--thread-composer-height");
    const height = Math.ceil(section.getBoundingClientRect().height);
    const root = document.documentElement;
    const left = root.scrollHeight - root.clientHeight - window.scrollY;
    if (!from || !column.animate || parseFloat(from) - height <= left) return;
    const motion = foldingRoom = column.animate([
      { paddingBottom: from }, { paddingBottom: height + "px" }
    ], { ...timing, fill: "forwards" });
    motion.onfinish = () => {
      if (foldingRoom !== motion) return;
      window.App.reserveForComposer?.(section.getBoundingClientRect().height);
      motion.cancel();
      foldingRoom = null;
    };
  }

  // Die beiden Richtungen verankern verschieden, damit in beiden Faellen das
  // Eingabefeld stillsteht und nur der Ueberschuss wandert: aufklappen von
  // oben (der Block ist unten fixiert, das Feld steigt aus seiner
  // eingeklappten Position auf), zuklappen von unten (die eine Zeile steht
  // schon dort, wo sie hingehoert, darueber faltet sich der Rest weg).
  function endAnimation() {
    window.clearTimeout(animationTimer);
    animationTimer = null;
    settles = 0;
    for (const box of [composerBox(), document.querySelector(".input-section .chat-input-container")]) {
      if (box) box.style.height = "";
    }
    document.body.classList.remove(ANIMATING_CLASS);
    document.body.classList.remove(COLLAPSING_CLASS);
  }

  // Was der Block haelt, kann sich waehrend der Bewegung aendern: ein Tipp
  // fokussiert das Feld zuerst und der Text kommt danach (Einfuegen, Diktat,
  // der Autosizer ein Bild spaeter), ein Hinweis kommt oder geht. Die am
  // Anfang gemessene Zielhoehe stimmt dann nicht mehr, und das Freigeben der
  // Inline-Hoehe liess den Block, und Senden mit ihm, in einem Bild auf die
  // neue Hoehe springen. Das letzte Stueck gleitet deshalb auch, hoechstens
  // SETTLE_LIMIT-mal; danach nimmt der Block seine Hoehe, wie sie ist.
  function settleAnimation() {
    const box = movingBox();
    if (!box || !box.style.height || settles >= SETTLE_LIMIT) {
      endAnimation();
      return;
    }
    const current = box.getBoundingClientRect().height;
    // Hoehe auto ist nicht animierbar: der Block steht fuer diese Messung
    // ohne Uebergang auf seiner natuerlichen Hoehe und gleich wieder auf
    // der aktuellen, gezeichnet wird keins von beiden.
    box.style.height = "";
    const natural = box.getBoundingClientRect().height;
    if (!natural || Math.abs(natural - current) < 1) {
      endAnimation();
      return;
    }
    settles += 1;
    box.style.height = `${current}px`;
    void box.offsetHeight;
    box.style.height = `${natural}px`;
    window.clearTimeout(animationTimer);
    animationTimer = window.setTimeout(settleAnimation, ANIMATION_MS + 80);
  }

  // In a chat the block's padding and the field's margin and padding change
  // with the state as well. Resolved by the measurement below (without the
  // animating class, so without their transitions) they jumped, and the
  // field dropped 16px before it rose. They glide from where they stood.
  const EDGES = [["", ["paddingTop", "paddingBottom"]], [".chat-input-container", ["marginTop", "marginBottom",
    "paddingTop", "paddingBottom", "paddingLeft", "paddingRight"]]];
  function edgesOf(box) {
    if (box !== composerBox()) return [];
    return EDGES.map(function ([selector, properties]) {
      const el = selector ? box.querySelector(selector) : box;
      const style = el && getComputedStyle(el);
      return el ? { el: el, values: properties.map(function (name) { return [name, style[name]]; }) } : null;
    }).filter(Boolean);
  }
  // Pinned without a transition: the measurement already resolved the new
  // values, and a transition back to the old ones would only turn round.
  function pinEdges(edges) {
    for (const edge of edges) {
      edge.el.style.transition = "none";
      for (const [name, value] of edge.values) edge.el.style[name] = value;
    }
  }
  function releaseEdges(edges) {
    for (const edge of edges) {
      for (const [name] of edge.values) edge.el.style[name] = "";
    }
  }

  function nativeDock() {
    return phoneQuery.matches && document.documentElement.classList.contains("native-tabs");
  }

  // The keyboard bridge without native tabs positions the whole web
  // header from the field's final height, including during a reversal.
  function fixedKeyboardLayout() {
    return !nativeDock() && window.App.native?.can("keyboard");
  }

  let fieldReveal = null;
  function endReveal() {
    fieldReveal = null;
    if (!animationTimer) document.body.classList.remove(ANIMATING_CLASS);
  }

  function reveal(...animations) {
    fieldReveal = animations;
    animations[0].onfinish = animations[0].oncancel = () => {
      if (fieldReveal === animations) endReveal();
    };
  }

  function cancelReveal() {
    if (!fieldReveal) return;
    for (const animation of fieldReveal) animation.cancel();
    endReveal();
  }

  // Measure relative to the bottom row: the entire dock can be on its way
  // to the keyboard at the same time. The caret and hint share one baseline.
  function fieldLayout(box, input) {
    const rect = box.getBoundingClientRect();
    const text = input.getBoundingClientRect();
    const style = getComputedStyle(box);
    // On a tablet the outer transition already carries these insets.
    const inset = value => phoneQuery.matches ? 0 : parseFloat(value);
    return {
      height: rect.height,
      lines: text.height,
      top: parseFloat(style.paddingTop),
      x: text.left + parseFloat(getComputedStyle(input).paddingLeft) - inset(style.paddingLeft),
      y: (input.value ? text.bottom : text.top + text.height / 2) - rect.bottom + inset(style.paddingBottom)
    };
  }

  function moveField(box, input, before, tablet) {
    const after = fieldLayout(box, input);
    if (!before.height || !after.height || Math.abs(before.height - after.height) < 1) return;
    // On dismissal focus can leave a frame before the keyboard starts.
    // Both edges should travel on the same curve as the dock beneath them.
    const keyboard = document.body.matches(".keyboard-open, .keyboard-moving") && document.body.style;
    const duration = keyboard && parseFloat(keyboard.getPropertyValue("--dur-keyboard"));
    const timing = tablet || (duration
      ? { duration, easing: keyboard.getPropertyValue("--ease-keyboard") || window.App.motion.ease("keyboard") }
      : { duration: window.App.motion.ms("state"), easing: window.App.motion.ease("standard") });
    const first = { translate: (before.x - after.x) + "px " + (before.y - after.y) + "px" };
    const last = { translate: "0px 0px" };
    const extra = input.value ? after.lines - before.lines : 0;
    if (extra) {
      first.height = before.lines + "px";
      last.height = after.lines + "px";
    }
    if (tablet || nativeDock()) {
      const size = layout => ({ height: layout.height + "px", alignContent: "flex-end" });
      reveal(box.animate([size(before), size(after)], timing),
        input.animate([first, last], timing));
    } else {
      // Move only the input row. Fixing the whole box's height would hold
      // back a plan that arrives or goes away while the field is opening.
      if (before.height > after.height) foldRoom(composerBox(), timing);
      document.body.classList.add(ANIMATING_CLASS);
      const room = before.height - after.height + after.top - before.top + extra;
      const edge = layout => ({ paddingTop: layout.top + "px", alignItems: room > 0 ? "flex-end" : "center" });
      reveal(box.animate([edge(before), edge(after)], timing),
        input.animate([{ marginTop: room + "px", ...first }, { marginTop: "0px", ...last }], timing));
    }
    const models = box.querySelector(".composer-models");
    if (models && !input.value && after.height > before.height) {
      // The hint must clear the lower row before the model name comes in.
      fieldReveal.push(models.animate([{ opacity: 0 }, { opacity: 0, offset: .6 }, { opacity: 1 }], timing));
    }
  }

  function animateToggle(applyState, collapsing, growing = false) {
    foldingRoom?.cancel();
    foldingRoom = null;
    if (document.documentElement.classList.contains("native-chat")) {
      applyState();
      return;
    }
    // The step out of (or back to) the start screen animates the box itself
    // (app-core.js glideComposer); a second height animation here would pull
    // against it.
    if (document.body.classList.contains("composer-gliding")) {
      // The glide measures the field itself, once, before its first frame.
      cancelReveal();
      applyState();
      return;
    }
    const box = movingBox();
    // An open list of helpers is anchored to the field. Its rows must
    // stay under the finger when a message opens or folds the input.
    const helpersOpen = phoneQuery.matches && document.querySelector('#helperBar:not([hidden]) [aria-expanded="true"]');
    if (!box || helpersOpen || document.hidden || (window.App.motion?.reduced?.() ?? reducedMotion.matches)) {
      cancelReveal();
      applyState();
      syncFieldHeight();
      return;
    }

    // The empty field moves in both directions. Its bottom row stays put
    // while the caret and the examples above the field follow the edge.
    // Keep an open field on its path if a paste adds lines mid-movement.
    const field = composerBox()?.querySelector(".chat-input-container");
    const input = questionField();
    const layout = field?.animate && input && (!input.value || growing) && !fixedKeyboardLayout()
      && window.App.motion && fieldLayout(field, input);
    if (phoneQuery.matches) {
      const before = !layout && !collapsing && field?.offsetHeight;
      cancelReveal();
      if (animationTimer) endAnimation();
      applyState();
      syncFieldHeight();
      if (layout) moveField(field, input, layout);
      else if (before && field.animate) {
        const extra = field.offsetHeight - before;
        if (extra > 1) {
          const clip = inset => ({ clipPath: "inset(" + inset + " round var(--composer-pill-radius))" });
          reveal(field.animate([
            clip(extra + "px 0 0"),
            clip("-4px")
          ], { duration: window.App.motion?.ms("state") ?? 200,
            easing: window.App.motion?.ease("out") || "ease-out" }));
          // What stands over the field rides on the edge that opens, not under it.
          for (const bar of field.querySelectorAll(".helper-bar:not([hidden])")) fieldReveal.push(bar.animate([{ translate: "0 " + extra + "px" }, { translate: "0 0" }], fieldReveal[0].effect.getTiming()));
        }
      }
      return;
    }

    // getBoundingClientRect liefert auch mitten in einer laufenden Transition
    // den aktuellen Wert — ein Umschalten waehrend der Bewegung setzt also
    // dort an, wo der Block gerade steht, statt zurueckzuspringen.
    const from = box.getBoundingClientRect().height;
    const edges = edgesOf(box);

    cancelReveal();
    applyState();
    // Erst ohne Inline-Hoehe, ohne die Animationsklassen und mit frisch
    // gerechnetem Feld steht die natuerliche Zielhoehe fest.
    box.style.height = "";
    document.body.classList.remove(ANIMATING_CLASS);
    document.body.classList.remove(COLLAPSING_CLASS);
    syncFieldHeight();
    const to = box.getBoundingClientRect().height;

    if (!from || !to || Math.abs(to - from) < 1) {
      endAnimation();
      return;
    }

    const timing = { duration: window.App.motion?.ms("state") ?? 200,
      easing: window.App.motion?.ease("out") || "ease-out" };
    if (collapsing) foldRoom(box, timing);
    if (layout) moveField(field, input, layout, timing);
    box.style.height = `${from}px`;
    document.body.classList.add(ANIMATING_CLASS);
    if (collapsing) document.body.classList.add(COLLAPSING_CLASS);
    pinEdges(edges);
    // Reflow, damit der Startwert zusammen mit der aktiven Transition als
    // "before-change style" feststeht — sonst springt der Block direkt aufs Ziel.
    void box.offsetHeight;
    // The destination style owns the transition. Restore it together
    // with its target edges, avoiding an intermediate layout on focus.
    for (const edge of edges) edge.el.style.transition = "";
    box.style.height = `${to}px`;
    releaseEdges(edges);

    settles = 0;
    window.clearTimeout(animationTimer);
    animationTimer = window.setTimeout(settleAnimation, ANIMATION_MS + 80);
  }

  function collapse(options) {
    const force = Boolean(options && options.force);
    if (!isCollapsible() || isCollapsed()) return;
    if (!force) {
      // Wer gerade tippt oder einen Entwurf stehen hat, bekommt sein Feld
      // nicht unter den Fingern auf eine Zeile zusammengeschoben.
      if (document.activeElement === questionField()) return;
      if (hasUnfinishedBusiness()) return;
    }
    animateToggle(function () {
      document.body.classList.add(COLLAPSED_CLASS);
    }, true);
  }

  function expand() {
    if (!isCollapsed()) return;
    animateToggle(function () {
      document.body.classList.remove(COLLAPSED_CLASS);
    }, false);
  }

  // ---- Der Tap auf den eingeklappten Composer ------------------------------
  // Aufgeklappt ist der Composer mehr als doppelt so hoch, und die Zeile mit
  // (+), Modellwahl und Senden liegt danach genau dort, wo der Finger
  // aufgesetzt hat: der Klick dieses Taps wuerde den Modellwaehler treffen
  // und wird deshalb verworfen. Aufgeklappt wird erst mit dem Fokus, den der
  // Tap dem Feld selbst gibt (focusin unten), oder, auf der Pille neben dem
  // Feld, mit dem Fokus, den sein Klick setzt. Bis der Finger oben ist,
  // aendert sich unter ihm nichts. Ein Fokus schon in pointerdown oeffnete
  // in der iPhone-App (WebKit, iOS 26/27) auf dem Startbildschirm das Feld
  // ohne Tastatur, und es kam kein Klick mehr: man musste ein zweites Mal
  // tippen.
  let clickGuard = null;
  // WebKit can focus the picker's wrapper between tapping a choice and
  // delivering its click. That focus belongs to the sheet too.
  const OWN_TAPS = ".composer-mode-bar, .chat-scroll-latest, #attachTrigger, #attachMenu, #demoAnswerButton, #postDemoLoginPrompt, .agent-composer-notice, "
    + ".agent-hold, .agent-queue, .helper-bar, .composer-quote, .composer-lines, #composerStarters, #planHint, .model-picker-menu, .custom-model-picker.is-open";

  function releaseClickGuard() {
    if (!clickGuard) return;
    document.removeEventListener("click", clickGuard.handler, true);
    window.clearTimeout(clickGuard.timer);
    clickGuard = null;
  }

  function swallowNextClick() {
    releaseClickGuard();
    const handler = function (event) {
      releaseClickGuard();
      event.preventDefault();
      event.stopPropagation();
      // Ein Tap auf die Pille neben dem Feld: der Klick ist eine Geste der
      // Person, die Tastatur kommt mit diesem Fokus.
      focusField();
    };
    clickGuard = {
      handler: handler,
      timer: window.setTimeout(releaseClickGuard, 400)
    };
    document.addEventListener("click", handler, true);
  }

  function focusField() {
    const input = questionField();
    if (!input || input.disabled || document.activeElement === input) return;
    if (!window.App.nativeChat?.focus()) input.focus({ preventScroll: true });
  }

  document.addEventListener("pointerdown", function (event) {
    const inComposer = event.target.closest?.(".input-section");
    if (!inComposer) {
      releaseClickGuard();
      return;
    }
    if (!isCollapsed()) return;

    // This persistent control must not move between pointerdown and click.
    // The Agent notices of the composer carry their own action ("Choose
    // models", "Review"); a tap there is that action, not a tap on the field.
    // So do a reviewer's pause and the waiting messages above the field
    // (a tap on "Write to the agent" went to the field instead), and on a
    // phone's start screen the examples over the pill.
    if (event.target.closest(OWN_TAPS)) return;

    // Waehrend eines Laufs ist der Senden-Knopf der Abbrechen-Knopf: der
    // einzige Griff, der eingeklappt sichtbar bleibt und seine eigene Wirkung
    // behalten muss.
    if (event.target.closest(".input-actions-container")) {
      if (event.target.closest("#sendButton.is-cancel-action")) return;
      expand();
      return;
    }

    const input = questionField();
    if (!input || input.disabled) {
      expand();
      return;
    }

    swallowNextClick();
  }, true);

  // WebKit can pause rendering between focus and the keyboard notification.
  // Keep the real focus from the tap, but unfold with the keyboard. Hardware
  // keyboards never send the notification; typing always wins immediately.
  let pendingFocus = 0;
  function finishFocus() {
    window.clearTimeout(pendingFocus);
    pendingFocus = 0;
    if (document.activeElement === questionField()) expand();
  }

  document.addEventListener("focusin", function (event) {
    if (event.target.closest?.("#sendButton.is-cancel-action")) return;
    if (event.target.closest?.(OWN_TAPS)) return;
    if (event.target === questionField() && isCollapsed() && nativeDock() && window.App.native?.can("keyboard")
        && !document.body.classList.contains("keyboard-open") && !event.target.value) {
      window.clearTimeout(pendingFocus);
      pendingFocus = window.setTimeout(finishFocus, window.App.motion?.ms("state") ?? 200);
      return;
    }
    if (event.target.closest?.(".input-section")) expand();
  });

  // An external keyboard can beat the system notification. Start from
  // the empty field while its resting geometry is still measurable.
  document.addEventListener("beforeinput", event => {
    if (pendingFocus && event.target === questionField()) finishFocus();
  }, true);

  // "Oeffnet sich, wenn man reintippt": auch dann, wenn der Fokus schon im
  // eingeklappten Feld sitzt (direkt nach dem Absenden bleibt er dort, wenn
  // die Tastatur offen bleibt). Capture-Phase, damit die Klasse weg ist,
  // bevor der Autosizer die neue Hoehe misst. An empty field the page only
  // announces (another chat's empty draft, a cleared or re-labelled field)
  // keeps the pill, on a phone's start unless the field has the focus.
  document.addEventListener("input", function (event) {
    const input = questionField();
    if (event.target !== input) return;
    // A paste before the field is open must grow the dock with the text,
    // otherwise its buttons slip below the viewport until the fold ends.
    if (fieldReveal && event.isTrusted && input.value) {
      if (fixedKeyboardLayout() || nativeDock()) {
        if (input.scrollHeight > input.clientHeight || fixedKeyboardLayout()) cancelReveal();
      } else if (input.style.overflowY !== "auto" && input.scrollHeight > (parseFloat(input.style.height) || input.clientHeight)) {
        animateToggle(() => {}, false, true);
      }
    }
    if (!event.isTrusted && !input.value && (!dockedStart() || document.activeElement !== input)) return;
    expand();
  }, true);

  // Fokus weg und nichts Angefangenes im Feld: zurueck auf eine Zeile. Ein
  // Tick warten, weil der Fokus beim Oeffnen eines Menues kurz nirgends liegt.
  // A dialog the field opened (the login a guest's chip asks for) is not
  // leaving it: closed, it hands the focus back into the field.
  document.addEventListener("focusout", function (event) {
    if (!event.target.closest?.(".input-section")) return;
    if (pendingFocus && event.target === questionField()) {
      window.clearTimeout(pendingFocus);
      pendingFocus = 0;
    }
    window.setTimeout(function () {
      const active = document.activeElement;
      if (active && active.closest?.(".input-section, dialog[open], [aria-modal='true']")) return;
      collapse();
    }, 0);
  });

  window.addEventListener("scroll", function () {
    const current = window.scrollY;
    const delta = current - lastScrollY;
    if (Math.abs(delta) < SCROLL_THRESHOLD) return;
    lastScrollY = current;
    // Nur nach unten. Hochscrollen ist Zurueckblaettern in der Antwort und
    // darf den Composer nicht wieder davorschieben.
    if (delta > 0) collapse();
  }, { passive: true });

  // Ueber der Breakpoint-Grenze gibt es keinen eingeklappten Zustand. Nicht nur
  // am change-Event haengen: bei einem Wechsel ohne Event (Emulation, manche
  // Orientierungswechsel) bliebe der Composer sonst als Klasse haengen und
  // waere beim Zurueckdrehen im falschen Zustand.
  function syncBreakpoint() {
    if (!mediaQuery.matches) cancelReveal();
    if (isCollapsible() || !isCollapsed()) return;
    endAnimation();
    document.body.classList.remove(COLLAPSED_CLASS);
    syncFieldHeight();
  }

  mediaQuery.addEventListener?.("change", syncBreakpoint);
  // Narrowed to a phone on the empty start screen: the field docks as the pill.
  phoneQuery.addEventListener?.("change", function () {
    cancelReveal();
    syncBreakpoint();
    if (dockedStart()) collapse();
  });
  window.addEventListener("resize", syncBreakpoint, { passive: true });

  // Ein geladenes Bookmark und der Demo-Lauf verlassen den Hero-Zustand, ohne
  // durch sendQuestion() zu gehen. Auch dann steht ab jetzt eine Antwort auf
  // dem Schirm, und der Composer ist die kleine Zeile darunter.
  let wasStart = isStartScreen();
  let wasDocked = dockedStart();
  // A pill that gave way to a start that does not dock (a moment of
  // Compare's look while the account was still unknown) rests as the pill
  // again when the start docks once more, unless something was begun in the
  // field. A field the person opened stays open.
  let restsOnReturn = !wasDocked && isCollapsed();
  // The keyboard changes what the block holds (composer.css: the
  // examples give way while typing). On a phone it comes a moment after the
  // tap's focus opened the block: the glide turns toward the new height from
  // where it is, instead of rising to the old one and sinking back.
  let typing = document.body.classList.contains("keyboard-open");
  new MutationObserver(function () {
    if (!window.document?.body) return;
    if (typing !== document.body.classList.contains("keyboard-open")) {
      typing = !typing;
      if (typing && pendingFocus) finishFocus();
      if (animationTimer) settleAnimation();
    }
    const pill = isCollapsed();
    // Compare's start (its cards) comes after the first paint's pill.
    if (pill && !isCollapsible()) syncBreakpoint();
    const nowStart = isStartScreen();
    const docked = dockedStart();
    if (wasDocked && !docked) restsOnReturn = pill;
    if (docked && !wasDocked && nowStart === wasStart) {
      // collapse() protects focus and pending input when returning to Chat.
      const resting = restsOnReturn && !questionField()?.value
        && !document.querySelector(".input-section")?.contains(document.activeElement);
      if (resting || document.documentElement.classList.contains("native-tabs-ready")) collapse();
    }
    if (docked) restsOnReturn = false;
    wasDocked = docked;
    if (nowStart === wasStart) return;
    wasStart = nowStart;
    if (nowStart && !dockedStart()) expand();
    else collapse();
    // The glide between both (app-core.js) sizes the field before its first
    // frame; measuring here as well forced the new layout twice.
    if (document.body.classList.contains("composer-gliding")) return;
    // Die Hero-Grenze ist zugleich eine Feldhoehen-Grenze: auf dem Desktop
    // faellt die min-height des Feldes hier von 52 auf 34 px, ohne dass eine
    // der beiden Bewegungen oben laeuft. Der Autosizer haelt sonst die
    // Inline-Hoehe des Hero-Zustands fest und das Feld bliebe zu hoch.
    // (Nach collapse()/expand(), damit deren Messung nicht schon die neue
    // Hoehe sieht und die Bewegung ins Leere laeuft.)
    syncFieldHeight();
  }).observe(document.body, { attributes: true, attributeFilter: ["class"] });

  document.addEventListener("transitionend", function (event) {
    if (event.propertyName !== "height") return;
    if (event.target !== movingBox()) return;
    settleAnimation();
  });

  // A fixed descendant would still move with the dock's keyboard transform.
  // On phones, keep the same headings beside it. Put them back for desktop.
  const YIELD_CLASS = "start-greeting-yields";
  const dock = composerBox();
  const greetings = Array.from(dock?.querySelectorAll(":scope > .hero-greeting") || []);
  const picker = document.getElementById("composerModelPicker");
  const models = dock?.querySelector(".composer-models");
  const refusal = document.getElementById("runBlocked");
  let roomFrame = 0;
  // Keep the actual button, its accessible name and its anchor through
  // typing, orientation changes and tab switches. Only give up the heading
  // when space runs out or the start belongs to a different mode.
  function placePicker() {
    if (!picker || !models) return;
    const show = dockedStart() && !document.body.matches(".temporary-chat, .project-armed, .start-greeting-yields");
    if (show && picker.parentElement !== greetings[0]) greetings[0].append(picker);
    if (!show && picker.parentElement !== models) models.prepend(picker);
    // Where the chat works stands beside it.
    window.App.connectAccess?.chip();
  }
  function placeGreetings() {
    if (phoneQuery.matches) dock.before(...greetings);
    else if (greetings[0].parentNode !== dock) dock.prepend(...greetings);
    placePicker();
    queueStartRoom();
  }

  // Measure the destination, never the keyboard or heading mid-transition.
  // Use the space above the greeting before handing the control back to
  // the editor on a short screen.
  function syncStartRoom() {
    roomFrame = 0;
    if (!window.document?.body) return;
    const greeting = dockedStart() && greetings.find(el => el.getClientRects().length);
    let yields = false;
    if (greeting) {
      const header = document.querySelector(".app-mobile-header");
      // The card of a refused question stands over the heading (usage-limit.js).
      const card = refusal?.getBoundingClientRect();
      const top = Math.max((header?.getBoundingClientRect().bottom || 0) + 8, card?.height ? card.bottom + 24 : 0);
      const open = document.body.classList.contains("keyboard-open");
      const lift = open ? parseFloat(dock.style.getPropertyValue("--keyboard-lift")) || 0 : 0;
      const style = getComputedStyle(dock);
      const inset = open ? lift - (parseFloat(style.getPropertyValue("--dock-safe")) || 0)
        : parseFloat(style.getPropertyValue("--dock-rest")) || 0;
      const first = open ? dock.querySelector(".chat-input-container") : document.getElementById("composerStarters");
      const edge = window.innerHeight - inset - dock.offsetHeight + (first?.offsetTop || 0);
      if (greeting === greetings[0]) {
        // offsetTop is independent of the animated translation. Leave room
        // for several lines so a wrap need not move the reviewers.
        const height = greeting.offsetHeight;
        const resting = greeting.offsetTop;
        const preferred = open ? Math.round(window.innerHeight * .35) - height : resting;
        const limit = edge - height - 8;
        yields = limit < top;
        const shift = yields ? 0 : Math.min(limit, Math.max(top, preferred)) - resting;
        const distance = shift + "px";
        if (greeting.style.getPropertyValue("--greeting-shift") !== distance) {
          greeting.style.setProperty("--greeting-shift", distance);
        }
      } else {
        const bounds = greeting.getBoundingClientRect();
        yields = bounds.top < top || bounds.bottom + 8 > edge;
      }
    }
    document.body.classList.toggle(YIELD_CLASS, Boolean(yields));
  }

  function queueStartRoom() {
    if (roomFrame || !window.document?.body) return;
    if (!dockedStart() && !document.body.classList.contains(YIELD_CLASS)) return;
    roomFrame = window.requestAnimationFrame(syncStartRoom);
  }

  if (greetings.length) {
    placeGreetings();
    phoneQuery.addEventListener?.("change", placeGreetings);
    new MutationObserver(() => {
      placePicker();
      queueStartRoom();
    }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    new MutationObserver(queueStartRoom).observe(dock, { attributes: true, attributeFilter: ["style"] });
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(queueStartRoom);
      observer.observe(dock);
      if (refusal) observer.observe(refusal);
      for (const heading of greetings) observer.observe(heading);
    }
    window.addEventListener("resize", queueStartRoom, { passive: true });
  }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      cancelReveal();
      if (animationTimer) endAnimation();
    } else queueStartRoom();
  });

  window.App.composer = {
    collapse: collapse,
    expand: expand,
    isCollapsed: isCollapsed,
    isNarrow: () => mediaQuery.matches,
    onNarrowChange: callback => mediaQuery.addEventListener?.("change", callback),
    isStartScreen: isStartScreen
  };

  // Der Hero-Zustand startet offen, am Handy als Pille. "New chat" kommt
  // ueber den Beobachter oben an (die Klasse is-hero), waehrend app-core.js
  // den Weg zurueck gleiten laesst; ein eigener Klick-Listener animierte die
  // Hoehe gegen dieses Gleiten.
  window.addEventListener("pageshow", function () {
    if (dock?.contains(document.activeElement)) return;
    if (dockedStart()) collapse();
    else if (isStartScreen()) expand();
  });
  // A stored Compare choice or a wider window than app-bootstrap.js saw.
  syncBreakpoint();
})();
