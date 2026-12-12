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
// Zustand ist eine einzige Klasse an <body>, die Optik liegt in shell.css
// (dort auch die Breakpoint-Grenze). Die Bewegung dazwischen misst dieses
// Modul: Start- und Zielhoehe der Box werden als Inline-Hoehe geschrieben,
// die Kurve steht in shell.css unter .composer-animating.
//
// Der Desktop hat KEINEN Zustand: dort ist die eine Zeile ab der ersten Frage
// einfach die Form des Composers, aufklappen gibt es nicht (User-Vorgabe).
// Das ist reines CSS in shell.css (Abschnitt A) — dieses Modul
// ruehrt oberhalb von COLLAPSE_QUERY nichts an ausser der Feldhoehe beim
// Verlassen des Hero-Zustands.
//
// Am Handy (bis 640px) hat der leere Startbildschirm dieselbe Form wie der
// Chat: das Feld steht unten als Pille und oeffnet sich beim Antippen
// (composer.css "Phones: the start screen docks the field"). Dort waechst
// und schrumpft die Box selbst, nicht der Block: ueber ihr stehen die
// Beispielfragen und der Hinweis, und die sollen mitgleiten statt zu springen.
// app-bootstrap.js setzt die Pille schon vor dem ersten Bild.
// Exporte: window.App.composer.{collapse,expand,isCollapsed,isStartScreen}
// =====================================================================

(function () {
  "use strict";

  window.App = window.App || {};

  // Muss zur Breakpoint-Grenze der eingeklappten Optik in shell.css passen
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

  // The start screen: the centred hero, or the Compare start with its empty
  // answer cards. The composer shows everything there, in every mode, and
  // never collapses (layout: composer.css).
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
    if (quote && !quote.hidden) return true;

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
  // Zwischen den beiden Zustaenden liegen ein display:none, ein Umbruch und
  // zwei Paddings — nichts davon ist fuer sich animierbar. Animierbar ist die
  // HOEHE des Blocks: Startwert messen, Zustand umschalten, Zielwert messen,
  // und die Strecke dazwischen als Transition laufen lassen. Der Block clippt
  // waehrenddessen (overflow: hidden), also faltet sich auf, was dazukommt,
  // statt aufzupoppen.
  //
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
  const EDGES = [["", ["paddingTop", "paddingBottom"]], [".chat-input-container", ["marginTop", "paddingTop", "paddingBottom"]]];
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

  function animateToggle(applyState, collapsing) {
    const box = movingBox();
    // The step out of (or back to) the start screen animates the box itself
    // (app-core.js glideComposer); a second height animation here would pull
    // against it.
    if (document.body.classList.contains("composer-gliding")) {
      // The glide measures the field itself, once, before its first frame.
      applyState();
      return;
    }
    if (!box || reducedMotion.matches) {
      applyState();
      syncFieldHeight();
      return;
    }

    // getBoundingClientRect liefert auch mitten in einer laufenden Transition
    // den aktuellen Wert — ein Umschalten waehrend der Bewegung setzt also
    // dort an, wo der Block gerade steht, statt zurueckzuspringen.
    const from = box.getBoundingClientRect().height;
    const edges = edgesOf(box);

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
  // Parts of the composer block whose tap is their own action.
  const OWN_TAPS = ".composer-mode-bar, .chat-scroll-latest, #attachTrigger, #attachMenu, .agent-composer-notice, "
    + ".agent-hold, .agent-queue, #composerStarters, .app-footer";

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
    input.focus({ preventScroll: true });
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
    // phone's start screen the examples and the note over the pill.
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

  // Hier oeffnet der Tap aufs Feld (siehe oben), ebenso ein Fokus ohne Tap
  // (Tastatur, Sprachassistent, ein Skript, das eine Frage vorbefuellt).
  document.addEventListener("focusin", function (event) {
    if (event.target.closest?.("#sendButton.is-cancel-action")) return;
    if (event.target.closest?.(OWN_TAPS)) return;
    if (event.target.closest?.(".input-section")) expand();
  });

  // "Oeffnet sich, wenn man reintippt": auch dann, wenn der Fokus schon im
  // eingeklappten Feld sitzt (direkt nach dem Absenden bleibt er dort, wenn
  // die Tastatur offen bleibt). Capture-Phase, damit die Klasse weg ist,
  // bevor der Autosizer die neue Hoehe misst. An empty field's input on a
  // phone's start (the page announcing a cleared or re-labelled field) keeps
  // the pill.
  document.addEventListener("input", function (event) {
    const input = questionField();
    if (event.target !== input) return;
    if (dockedStart() && !input.value && document.activeElement !== input) return;
    expand();
  }, true);

  // Fokus weg und nichts Angefangenes im Feld: zurueck auf eine Zeile. Ein
  // Tick warten, weil der Fokus beim Oeffnen eines Menues kurz nirgends liegt.
  // A dialog the field opened (the login a guest's chip asks for) is not
  // leaving it: closed, it hands the focus back into the field.
  document.addEventListener("focusout", function (event) {
    if (!event.target.closest?.(".input-section")) return;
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
    if (isCollapsible() || !isCollapsed()) return;
    endAnimation();
    document.body.classList.remove(COLLAPSED_CLASS);
    syncFieldHeight();
  }

  mediaQuery.addEventListener?.("change", syncBreakpoint);
  // Narrowed to a phone on the empty start screen: the field docks as the pill.
  phoneQuery.addEventListener?.("change", function () {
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
  // The keyboard changes what the block holds (shell.css: the note under
  // the field gives way while typing). On a phone it comes a moment after
  // the tap's focus opened the block: the glide turns toward the new height
  // from where it is, instead of rising by the note (54px) and sinking back.
  let typing = document.body.classList.contains("keyboard-open");
  new MutationObserver(function () {
    if (!window.document?.body) return;
    if (typing !== document.body.classList.contains("keyboard-open")) {
      typing = !typing;
      if (animationTimer) settleAnimation();
    }
    const pill = isCollapsed();
    // Compare's start (its cards) comes after the first paint's pill.
    if (pill && !isCollapsible()) syncBreakpoint();
    const nowStart = isStartScreen();
    const docked = dockedStart();
    if (wasDocked && !docked) restsOnReturn = pill;
    if (docked && !wasDocked && restsOnReturn && nowStart === wasStart && !questionField()?.value
      && !document.querySelector(".input-section")?.contains(document.activeElement)) collapse();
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

  // ---- Room on the phone's start screen --------------------------------------
  // The greeting stands in the docked block, over the examples and the note.
  // With the keyboard up those two give way (composer.css), and the greeting
  // stands over the field. Where a tall field would push it under the header,
  // it gives way too (body.start-greeting-yields). Measured for where the
  // block ends up: its bottom follows the keyboard on a transition
  // (--keyboard-lift from composer-keyboard.js), so the greeting's place
  // comes from the block's height.
  const YIELD_CLASS = "start-greeting-yields";
  let roomFrame = 0;
  // How far the greeting drops when the examples and the note give way:
  // measured while they stand, as they are gone once the keyboard is up.
  let yieldedRoom = 0;
  let keyboardWasOpen = document.body.classList.contains("keyboard-open");

  function startGreeting() {
    return Array.from(document.querySelectorAll(".hero-greeting"))
      .find(function (el) { return el.getClientRects().length; });
  }

  function outerHeight(el) {
    if (!el || !el.getClientRects().length) return 0;
    const style = getComputedStyle(el);
    return el.offsetHeight + (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0);
  }

  function syncStartRoom() {
    roomFrame = 0;
    const dock = dockedStart() ? composerBox() : null;
    const greeting = dock && startGreeting();
    let yields = false;
    if (greeting) {
      if (document.body.classList.contains("keyboard-open")) {
        const header = document.querySelector(".app-mobile-header");
        const lift = parseFloat(dock.style.getPropertyValue("--keyboard-lift")) || 0;
        const safe = parseFloat(getComputedStyle(dock).getPropertyValue("--dock-safe")) || 0;
        const top = window.innerHeight - lift + safe - dock.offsetHeight + greeting.offsetTop;
        yields = Boolean(header) && top < header.getBoundingClientRect().bottom + 8;
      } else {
        yieldedRoom = outerHeight(document.getElementById("composerStarters"))
          + outerHeight(dock.querySelector(":scope > .app-footer"));
      }
    }
    if (document.body.classList.contains(YIELD_CLASS) !== yields) {
      document.body.classList.toggle(YIELD_CLASS, yields);
    }
  }

  function queueStartRoom() {
    // No greeting is in the thread. Composer and body classes change
    // throughout an answer and should not schedule a layout to find it.
    if (roomFrame || !window.document?.body) return;
    if (!dockedStart() && !document.body.classList.contains(YIELD_CLASS)) return;
    roomFrame = window.requestAnimationFrame(syncStartRoom);
  }

  // The examples and the note leave or come back in one frame when the
  // keyboard does, while the block rides on the keyboard's curve. The
  // greeting takes that step on the same curve, so it moves once, with the
  // field. Only while the keyboard moves (keyboard-moving): where the block
  // itself jumps (no curve to ride), so does the greeting.
  function glideGreeting() {
    const open = document.body.classList.contains("keyboard-open");
    if (open === keyboardWasOpen) return;
    keyboardWasOpen = open;
    if (!yieldedRoom || !dockedStart() || reducedMotion.matches
      || !document.body.classList.contains("keyboard-moving")) return;
    const greeting = startGreeting();
    if (typeof greeting?.animate !== "function") return;
    const body = getComputedStyle(document.body);
    const raw = body.getPropertyValue("--dur-keyboard").trim();
    const ms = (parseFloat(raw) || 0) * (raw.endsWith("ms") ? 1 : 1000);
    if (!ms) return;
    const from = (open ? -1 : 1) * yieldedRoom;
    greeting.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], {
      duration: ms, easing: body.getPropertyValue("--ease-keyboard").trim() || "ease-out"
    });
    if (open) return;
    // Coming back, the examples and the note stand where the greeting still
    // passes on its way up: they show once it has gone by.
    const dock = composerBox();
    [document.getElementById("composerStarters"), dock && dock.querySelector(":scope > .app-footer")]
      .forEach(function (el) {
        if (el) el.animate([{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], { duration: ms });
      });
  }

  new MutationObserver(function () {
    if (!window.document?.body) return;
    glideGreeting();
    queueStartRoom();
  }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  if (composerBox()) {
    new MutationObserver(queueStartRoom).observe(composerBox(), { attributes: true, attributeFilter: ["style"] });
  }
  window.addEventListener("resize", queueStartRoom, { passive: true });

  window.App.composer = {
    collapse: collapse,
    expand: expand,
    isCollapsed: isCollapsed,
    isStartScreen: isStartScreen
  };

  // Der Hero-Zustand startet offen, am Handy als Pille. "New chat" kommt
  // ueber den Beobachter oben an (die Klasse is-hero), waehrend app-core.js
  // den Weg zurueck gleiten laesst; ein eigener Klick-Listener animierte die
  // Hoehe gegen dieses Gleiten.
  window.addEventListener("pageshow", function () {
    if (dockedStart()) collapse();
    else if (isStartScreen()) expand();
  });
  // A stored Compare choice or a wider window than app-bootstrap.js saw.
  syncBreakpoint();
})();
