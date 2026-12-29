// <details> and the fragment links remain usable without scripting.
// The same file runs under the topic pages' strict script policy.
(function () {
  "use strict";

  const root = document.documentElement;
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");

  function setupMenu(menu) {
    const summary = menu.querySelector("summary");
    const panel = menu.querySelector(".nav-menu-panel");
    if (!summary || !panel) return;
    let closing = 0;
    let openedAtScroll = 0;

    function cancelClose() {
      window.clearTimeout(closing);
      closing = 0;
      menu.classList.remove("is-closing");
    }

    function finish() {
      cancelClose();
      menu.open = false;
    }

    function close(returnFocus) {
      if (!menu.open || closing) return;
      if (returnFocus) summary.focus();
      if (reducedMotion?.matches) {
        finish();
        return;
      }
      menu.classList.add("is-closing");
      // transitionend is the signal; the timer is the net for a panel whose
      // transition never ran (display changes, a backgrounded tab).
      closing = window.setTimeout(finish, 260);
    }

    panel.addEventListener("transitionend", function (event) {
      if (closing && event.target === panel && event.propertyName === "clip-path") finish();
    });

    summary.addEventListener("click", function (event) {
      if (!menu.open) {
        openedAtScroll = window.scrollY || 0;
        return;
      }
      // Closing through the mark gets the exit movement too.
      event.preventDefault();
      if (closing) {
        cancelClose();
        openedAtScroll = window.scrollY || 0;
      } else close(false);
    });

    document.addEventListener("click", function (event) {
      if (!menu.open) return;
      if (!menu.contains(event.target)) close(false);
      else if (event.target.closest && event.target.closest(".nav-menu-panel a")) close(false);
    });

    document.addEventListener("focusin", function (event) {
      if (menu.open && !menu.contains(event.target)) close(false);
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && menu.open) close(true);
    });

    // A menu that rides along over the text is in the way: a real scroll
    // (not the few pixels a tap can nudge) closes it.
    window.addEventListener("scroll", function () {
      if (menu.open && Math.abs((window.scrollY || 0) - openedAtScroll) > 24) close(false);
    }, { passive: true });

    // Grown past the phone layout, the menu mark is gone: so is the menu.
    if (window.matchMedia) {
      const wide = window.matchMedia("(min-width: 701px)");
      const onWide = function () { if (wide.matches && menu.open) finish(); };
      if (wide.addEventListener) wide.addEventListener("change", onWide);
    }
  }

  function enableSmoothScroll() {
    // Two frames after load: the browser's own jump to the #fragment (and its
    // re-check once layout has settled) is done by then.
    window.requestAnimationFrame(function () {
      window.requestAnimationFrame(function () {
        root.classList.add("is-scroll-smooth");
      });
    });
  }

  // Late layout (a picture without a size, the scenes measuring themselves)
  // can push the section after the browser has jumped to it. As long as the
  // reader has not scrolled yet, put the section back under the bar.
  function keepFragmentInPlace() {
    let id = "";
    try { id = decodeURIComponent((window.location.hash || "").slice(1)); } catch (_) { return; }
    if (!id) return;
    // Back, forward and reload restore the reader's own position; only a
    // fresh visit to a #fragment is the browser's jump to keep.
    const entry = window.performance && performance.getEntriesByType
      ? performance.getEntriesByType("navigation")[0] : null;
    if (entry && entry.type && entry.type !== "navigate") return;
    let touched = false;
    const mark = function () { touched = true; };
    ["wheel", "touchstart", "keydown", "pointerdown"].forEach(function (type) {
      window.addEventListener(type, mark, { passive: true, once: true });
    });
    function realign() {
      if (touched) return;
      const target = document.getElementById(id);
      if (!target) return;
      const bar = document.querySelector(".site-nav");
      const expected = bar ? bar.getBoundingClientRect().height : 0;
      const top = target.getBoundingClientRect().top;
      if (Math.abs(top - expected) > 2 && Math.abs(top - expected) < window.innerHeight * 3) {
        window.scrollBy(0, top - expected);
      }
    }
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(realign).catch(function () {});
    window.addEventListener("load", realign);
  }

  function trackSections() {
    const bar = document.querySelector(".site-nav");
    if (!bar) return;
    const demo = document.getElementById("harness");
    const scenes = [...document.querySelectorAll(".scene[id]")];
    const links = [...bar.querySelectorAll('a[href*="#"]')].filter(link =>
      link.pathname.replace(/\/$/, "") === location.pathname.replace(/\/$/, "")
    );
    let current = "";
    let scheduled = false;

    function update() {
      scheduled = false;
      bar.classList.toggle("is-scrolled", window.scrollY > 0);
      if (!links.length) return;
      const edge = bar.getBoundingClientRect().height;
      // A linked film can be shorter than half the viewport on tall screens.
      const marker = edge + Math.min((window.innerHeight - edge) / 2, 300);
      const inView = section => {
        if (!section) return false;
        const box = section.getBoundingClientRect();
        return box.top <= marker && box.bottom > marker;
      };
      const inDemo = inView(demo);
      const scene = scenes.find(inView);
      const section = scene?.dataset.example || scene?.id || (inDemo ? "harness" : "product");
      if (section === current) return;
      current = section;
      // The language switch also follows examples without a menu link.
      bar.dataset.currentSection = section;
      for (const link of links) {
        if (link.hash === "#" + section) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      }
    }

    function schedule() {
      if (scheduled) return;
      scheduled = true;
      window.requestAnimationFrame(update);
    }

    for (const scene of scenes) {
      new MutationObserver(schedule).observe(scene, { attributeFilter: ["data-example"] });
    }
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    window.addEventListener("pageshow", update);
    window.addEventListener("hashchange", update);
    update();
  }

  function start() {
    Array.prototype.forEach.call(document.querySelectorAll(".site-nav .nav-menu"), setupMenu);
    trackSections();
  }

  keepFragmentInPlace();
  if (document.readyState === "complete") enableSmoothScroll();
  else window.addEventListener("load", enableSmoothScroll);

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
