(function () {
  "use strict";

  // The two ways into the app from this page: with the mark set, the app
  // skips its redirect back to the landing page.
  ["landingField", "navCtaButton"].forEach(id => {
    const link = document.getElementById(id);
    if (!link) return;
    link.addEventListener("click", () => {
      sessionStorage.setItem("skipLandingRedirect", "1");
      if (id === "navCtaButton") window.umami?.track?.("landing_nav_open_app");
    });
  });

  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!("IntersectionObserver" in window)) return;

  // ---- the docked field ------------------------------------------------------
  // One row high while it rides along, as the composer of /app, and two rows
  // under the last line of the page (.is-end; landing-chat.css draws both).
  // A reader who asked for less motion gets the two forms without the glide.
  const dock = document.querySelector(".lc-dock");
  const field = document.getElementById("landingField");
  const rest = document.querySelector(".lc-dock-rest");
  const PARTS = ".lp-composer-text, .lp-icon-btn, .lp-composer-models, .lp-run-chip, .lp-send";
  // The room the two rows take beyond the one: the dock keeps it above the
  // one-row field (--lc-rise), so the change of form moves nothing else.
  function measureDock() {
    const end = dock.classList.contains("is-end");
    dock.classList.remove("is-end");
    dock.style.setProperty("--lc-rise", "0px");
    const low = field.getBoundingClientRect().height;
    dock.classList.add("is-end");
    const rise = Math.max(0, field.getBoundingClientRect().height - low);
    dock.classList.toggle("is-end", end);
    dock.style.setProperty("--lc-rise", `${rise.toFixed(2)}px`);
  }
  function setForm(end, glide) {
    if (dock.classList.contains("is-end") === end) return;
    const parts = glide ? [field, ...field.querySelectorAll(PARTS)] : [];
    const first = parts.map(el => el.getBoundingClientRect());
    dock.classList.toggle("is-end", end);
    if (!parts.length) return;
    // Every part is in its new place at once. It is put back where it
    // stood, without a transition, and let go in the next frame.
    field.classList.add("is-placing");
    parts.forEach((el, n) => {
      const last = el.getBoundingClientRect();
      if (el === field) field.style.setProperty("--lc-from", `${(first[n].top - last.top).toFixed(1)}px`);
      // A part one of the forms does not draw has no place to come from.
      else if (first[n].width && last.width) {
        el.style.translate = `${(first[n].left - last.left).toFixed(1)}px ${(first[n].top - last.top).toFixed(1)}px`;
      }
    });
    void field.offsetHeight;
    window.requestAnimationFrame(() => {
      field.classList.remove("is-placing");
      field.style.removeProperty("--lc-from");
      parts.forEach(el => { if (el !== field) el.style.translate = ""; });
    });
  }
  if (dock && field && rest) {
    measureDock();
    let placed = false;
    new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      // At rest also when the reader has gone on into the footer. The first
      // word says where the visit starts: there is no change to watch.
      setForm(entry.isIntersecting || entry.boundingClientRect.top < 0, placed && !reduced);
      placed = true;
    }).observe(rest);
    window.addEventListener("resize", measureDock);
    window.addEventListener("load", measureDock);
  }

  const figure = document.querySelector(".lc-film");
  if (!figure) return;
  const demo = figure.closest(".lc-films");
  const phone = window.matchMedia(figure.querySelector("source").media);
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const video = figure.querySelector("video");
  const slider = figure.querySelector("input");
  const output = figure.querySelector(".lc-clock");
  const expand = figure.querySelector(".lc-expand");
  const chapters = [...demo.querySelectorAll(".lc-chapters button")];
  const captions = [...demo.querySelectorAll(".lc-caption")];
  const explanations = [...figure.querySelectorAll(".lc-explainer p")];
  const watch = document.getElementById("watch");
  const variant = el => phone.matches ? el.dataset.phone : el.dataset.desktop;
  const at = el => Number(variant(el));
  let shown = 0;
  let visible = false;
  let stopped = false;
  let pending = 0;
  let timer;

  function showChapter(index) {
    if (index === shown) return;
    shown = index;
    chapters.forEach((button, n) => {
      button.setAttribute("aria-pressed", String(n === index));
      captions[n].setAttribute("aria-hidden", String(n !== index));
    });
    const label = captions[index].querySelector("h2").id;
    const summary = captions[index].querySelector("p").id;
    figure.setAttribute("aria-labelledby", label);
    video.setAttribute("aria-labelledby", label);
    video.setAttribute("aria-describedby", summary);
  }

  function clock(seconds) {
    return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
  }

  function explain(time) {
    for (const cue of explanations) {
      const end = Number(phone.matches ? cue.dataset.endPhone : cue.dataset.endDesktop);
      const active = time >= at(cue) && time < end;
      if (active !== (cue.getAttribute("aria-hidden") === "false")) {
        cue.setAttribute("aria-hidden", String(!active));
      }
    }
  }

  function progress() {
    if (!Number.isFinite(video.duration) || !video.duration) return;
    slider.max = String(video.duration);
    slider.disabled = false;
    slider.value = String(video.currentTime);
    slider.style.setProperty("--progress", (100 * video.currentTime / video.duration) + "%");
    output.textContent = clock(Math.ceil(video.duration - video.currentTime));
    explain(video.currentTime);
    const chapter = chapters.filter(button => at(button) <= video.currentTime).length - 1;
    // Both edits dissolve back to the opening shot during the final 1.5 s.
    // Switch at the midpoint so the native loop does not restart the fade.
    const returning = video.loop && video.duration - video.currentTime <= .75;
    showChapter(returning ? 0 : chapter);
    // The Watch is a cue within the first chapter. Its fragment stays in
    // the URL even after playback moves on to the sources.
    watch.toggleAttribute("data-current", chapter === 0 && video.currentTime >= at(watch));
  }

  function play() {
    stopped = false;
    if (!video.hasAttribute("src")) video.src = variant(video);
    video.muted = true;
    video.play().catch(error => {
      // Scrolling on or rotating the phone can cancel a pending play().
      if (error.name === "AbortError") return;
      stopped = true;
      figure.classList.remove("lc-playing");
    });
  }

  function toggle() {
    if (video.paused) play();
    else {
      stopped = true;
      video.pause();
    }
  }

  function seek(time) {
    if (video.readyState) {
      video.currentTime = time;
      progress();
    } else {
      // An anchor can arrive before the first byte of the movie.
      pending = time;
    }
  }

  function autoplay() {
    clearTimeout(timer);
    if (document.fullscreenElement) return;
    if (!visible || document.hidden) {
      video.pause();
      return;
    }
    if (motion.matches || navigator.connection?.saveData) return;
    timer = setTimeout(() => {
      if (!stopped && video.paused) play();
    }, 180);
  }

  function resetFormat() {
    // Desktop and phone are independent edits with different chapter times.
    const chapter = chapters[shown];
    const keepWatch = video.readyState ? watch.hasAttribute("data-current") : location.hash === "#watch";
    if (video.hasAttribute("src")) {
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
    pending = at(keepWatch ? watch : chapter);
    explain(pending);
    figure.classList.remove("lc-ready", "lc-playing");
    figure.classList.add("lc-interactive");
    demo.classList.add("lc-enabled");
    slider.disabled = true;
    slider.value = "0";
    slider.style.removeProperty("--progress");
    output.textContent = "";
    figure.querySelector(".lc-fallback").href = variant(video);
    autoplay();
  }

  video.addEventListener("loadedmetadata", () => {
    if (pending) video.currentTime = pending;
    pending = 0;
    progress();
  });
  video.addEventListener("timeupdate", progress);
  video.addEventListener("playing", () => figure.classList.add("lc-playing", "lc-ready"));
  video.addEventListener("pause", () => figure.classList.remove("lc-playing"));
  video.addEventListener("error", () => {
    stopped = true;
    figure.classList.remove("lc-interactive", "lc-ready", "lc-playing");
    demo.classList.remove("lc-enabled");
  });
  slider.addEventListener("input", () => seek(Number(slider.value)));
  figure.querySelector(".lc-toggle").addEventListener("click", toggle);
  video.addEventListener("click", toggle);

  chapters.forEach((button, index) => {
    button.addEventListener("click", () => {
      seek(at(button));
      showChapter(index);
      play();
    });
  });
  function followLink() {
    if (location.hash === "#watch") seek(at(watch));
    else if (location.hash === "#harness") seek(0);
    else return;
    autoplay();
  }
  window.addEventListener("hashchange", followLink);
  document.querySelectorAll('.site-nav a[href$="#watch"], a[href$="#harness"]').forEach(link => {
    link.addEventListener("click", () => {
      if (location.hash === link.hash) followLink();
    });
  });

  if (!figure.requestFullscreen && !video.webkitEnterFullscreen) expand.hidden = true;
  expand.addEventListener("click", () => {
    if (document.fullscreenElement) {
      document.exitFullscreen();
    } else if (figure.requestFullscreen) {
      figure.requestFullscreen().catch(() => { expand.hidden = true; });
    } else if (video.readyState) video.webkitEnterFullscreen();
    else {
      video.addEventListener("loadeddata", () => video.webkitEnterFullscreen(), { once: true });
      play();
    }
  });
  resetFormat();
  if (dock) {
    new IntersectionObserver(entries => {
      dock.classList.toggle("is-away", entries[entries.length - 1].isIntersecting);
    }, { rootMargin: "0px 0px -126px" }).observe(demo);
  }
  new IntersectionObserver(entries => {
    const entry = entries[entries.length - 1];
    visible = entry.isIntersecting && entry.intersectionRatio >= .45;
    autoplay();
  }, { rootMargin: "-54px 0px 0px", threshold: [0, .45] }).observe(figure.querySelector(".lc-device"));

  phone.addEventListener("change", resetFormat);
  motion.addEventListener("change", () => {
    if (motion.matches) video.pause();
    autoplay();
  });
  document.addEventListener("visibilitychange", autoplay);
  document.addEventListener("fullscreenchange", autoplay);
})();
