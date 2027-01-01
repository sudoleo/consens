// The home page: the film with its three steps, the pictures in the colours
// of the page, and the way into the app. Without this file the pictures
// stand, every step is readable and the film has a direct link.
(function () {
  "use strict";

  const root = document.documentElement;
  const dark = () => root.classList.contains("dark-mode");
  // An upright phone gets its own cut, filmed in the app's phone layout.
  const upright = window.matchMedia("(max-width: 720px) and (orientation: portrait)");
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const themes = [...document.querySelectorAll(".film-theme")];
  const languages = [...document.querySelectorAll(".film-lang")];
  const sample = document.querySelector(".ride-link");
  const pictures = [...document.querySelectorAll("[data-shot]")];

  const demo = document.querySelector(".lc-films");
  const figure = demo?.querySelector(".lc-film");
  const video = figure?.querySelector("video");
  const steps = demo ? [...demo.querySelectorAll(".lc-chapters button")] : [];
  const at = el => Number(el.dataset.at);
  let currentMode;
  let onTheme = () => {};

  // The sources of a picture follow the system. The colours chosen in consens
  // decide here, before a picture in the other ones was ever seen.
  function applyTheme() {
    const mode = dark();
    if (mode === currentMode) return;
    currentMode = mode;
    for (const button of themes) button.setAttribute("aria-pressed", String(mode));
    if (sample) sample.hash = mode ? "dark" : "light";
    const scheme = mode ? "dark" : "light";
    for (const picture of pictures) {
      for (const source of picture.querySelectorAll("source")) {
        const fits = source.dataset.scheme === scheme;
        source.media = !fits ? "not all" : source.dataset.shape ? upright.media : "all"; // i18n-ignore: CSS media query
      }
      picture.classList.add("is-set");
    }
    onTheme();
  }

  for (const button of themes) {
    button.hidden = false;
    button.addEventListener("click", () => {
      root.classList.toggle("dark-mode");
      try { sessionStorage.setItem("landing-theme", dark() ? "dark" : "light"); } catch {}
    });
  }

  // Whoever switched the page to dark does not step into a light app. A
  // choice made in the app itself stays.
  document.addEventListener("click", event => {
    const link = event.target.closest?.('a[href^="/app"]');
    if (!link) return;
    try {
      const chosen = sessionStorage.getItem("landing-theme");
      if (chosen && !localStorage.getItem("theme")) localStorage.setItem("theme", chosen);
    } catch {}
  }, true);

  applyTheme();
  new MutationObserver(applyTheme).observe(root, { attributes: true, attributeFilter: ["class"] });
  if (!video) return;

  const expand = figure.querySelector(".lc-expand");
  let shown = -1;
  let visible = false;
  let stopped = false;
  let pending = 0;
  let failed = false;
  let timer;
  let playhead = null;

  function source() {
    const film = video.dataset;
    return upright.matches ? (dark() ? film.tallDark : film.tallLight) : (dark() ? film.dark : film.light);
  }

  // Steps that are over stay full, the current one fills with the film.
  function paint(time, end) {
    let index = 0;
    steps.forEach((step, n) => { if (at(step) <= time + .01) index = n; });
    steps.forEach((step, n) => {
      const next = n + 1 < steps.length ? at(steps[n + 1]) : end;
      const done = n < index ? 1 : n > index ? 0 : Math.min(1, Math.max(0, (time - at(step)) / (next - at(step) || 1)));
      step.style.setProperty("--progress", done.toFixed(4));
      if (index !== shown) {
        if (n === index) step.setAttribute("aria-current", "step");
        else step.removeAttribute("aria-current");
      }
    });
    shown = index;
  }

  function progress() {
    const { currentTime, duration } = video;
    if (failed || !Number.isFinite(duration) || !duration || !video.readyState) return;
    paint(currentTime, duration);
  }

  // timeupdate arrives a few times a second. The line follows the frames the
  // browser really shows, and only while it shows some.
  function followFilm() {
    if (playhead !== null || !video.requestVideoFrameCallback || motion.matches
        || document.hidden || video.paused || failed) return;
    playhead = video.requestVideoFrameCallback(() => {
      playhead = null;
      if (!video.seeking) progress();
      followFilm();
    });
  }

  function stopFollowing() {
    if (playhead === null) return;
    video.cancelVideoFrameCallback(playhead);
    playhead = null;
  }

  function play() {
    stopped = false;
    if (!video.hasAttribute("src")) video.src = source();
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

  function cue(index) {
    // A fragment can arrive before the first byte, even on a connection
    // where the video will only be loaded after an explicit play.
    const time = at(steps[index]);
    if (video.readyState) {
      video.currentTime = time;
      progress();
    } else {
      pending = time;
      paint(time, Infinity);
    }
  }

  function autoplay() {
    clearTimeout(timer);
    if (failed) return;
    const fullscreen = document.fullscreenElement === figure || video.webkitDisplayingFullscreen;
    if ((!visible && !fullscreen) || document.hidden) {
      video.pause();
      return;
    }
    if (motion.matches || navigator.connection?.saveData) return;
    timer = setTimeout(() => {
      if (!stopped && video.paused) play();
    }, 180);
  }

  function enableFilm() {
    failed = false;
    figure.classList.add("lc-interactive");
    for (const step of steps) step.disabled = false;
    autoplay();
  }

  video.addEventListener("loadedmetadata", () => {
    if (pending) video.currentTime = pending;
    pending = 0;
    progress();
  });
  video.addEventListener("timeupdate", progress);
  video.addEventListener("playing", () => {
    figure.classList.add("lc-playing", "lc-ready");
    followFilm();
  });
  video.addEventListener("pause", () => {
    stopFollowing();
    figure.classList.remove("lc-playing");
  });
  video.addEventListener("emptied", stopFollowing);
  video.addEventListener("error", () => {
    stopFollowing();
    clearTimeout(timer);
    failed = true;
    stopped = true;
    figure.classList.remove("lc-interactive", "lc-ready", "lc-playing");
    for (const step of steps) step.disabled = true;
  });
  figure.querySelector(".lc-toggle").addEventListener("click", toggle);
  video.addEventListener("click", toggle);
  steps.forEach((step, index) => {
    step.addEventListener("click", () => {
      cue(index);
      play();
    });
  });

  function linkedStep() {
    return steps.findIndex(step => location.hash === "#" + step.dataset.chapter);
  }

  function followLink() {
    const index = linkedStep();
    if (failed || index < 0) return;
    cue(index);
    autoplay();
  }
  window.addEventListener("hashchange", followLink);
  // A second visit to the current fragment does not fire hashchange.
  document.querySelectorAll('a[href*="#"]').forEach(link => {
    link.addEventListener("click", event => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (location.hash === link.hash && link.pathname === location.pathname) followLink();
    });
  });

  if (!figure.requestFullscreen && !video.webkitEnterFullscreen) expand.hidden = true;
  expand.addEventListener("click", () => {
    if (document.fullscreenElement === figure) {
      document.exitFullscreen();
    } else if (figure.requestFullscreen) {
      figure.requestFullscreen().catch(() => { expand.hidden = true; });
    } else if (video.readyState) video.webkitEnterFullscreen();
    else {
      video.addEventListener("loadeddata", () => video.webkitEnterFullscreen(), { once: true });
      play();
    }
  });
  document.addEventListener("fullscreenchange", () => {
    expand.setAttribute("aria-pressed", String(document.fullscreenElement === figure));
    autoplay();
  });

  // Every variant shares the same edit, including every cue time.
  function switchSource() {
    const path = source();
    figure.querySelector(".lc-fallback").href = path;
    if (failed) {
      stopped = false;
      shown = -1;
      enableFilm();
    }
    if (!video.hasAttribute("src") || video.getAttribute("src") === path) return;
    const time = video.currentTime;
    const playing = !video.paused && !video.ended;
    video.src = path;
    if (time > 0) {
      if (!playing) video.load();
      video.currentTime = time;
    }
    if (playing) video.play().catch(() => {});
  }

  for (const language of languages) {
    language.addEventListener("click", () => {
      const section = document.querySelector(".site-nav")?.dataset.currentSection;
      language.hash = section === "harness" && shown >= 0 ? steps[shown].dataset.chapter : section || "";
    });
  }

  onTheme = switchSource;
  switchSource();
  enableFilm();
  if (linkedStep() >= 0) cue(linkedStep());
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      visible = entry.isIntersecting && entry.intersectionRatio >= .45;
      autoplay();
    }, { rootMargin: "-54px 0px 0px", threshold: [0, .45] }).observe(figure.querySelector(".lc-device"));
  }

  upright.addEventListener("change", switchSource);
  motion.addEventListener("change", () => {
    if (motion.matches) video.pause();
    autoplay();
  });
  document.addEventListener("visibilitychange", autoplay);
})();
