(function () {
  "use strict";

  const demo = document.querySelector(".lc-films");
  if (!demo) return;
  const figure = demo.querySelector(".lc-film");
  const video = figure.querySelector("video");
  const slider = figure.querySelector("input");
  const output = figure.querySelector(".lc-clock");
  const expand = figure.querySelector(".lc-expand");
  const chapters = [...demo.querySelectorAll(".lc-chapters button")];
  const captions = [...demo.querySelectorAll(".lc-caption")];
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const at = el => Number(el.dataset.at);
  const root = document.documentElement;
  const theme = document.querySelector(".film-theme");
  const language = document.querySelector(".film-lang");
  const sample = document.querySelector(".ride-link");
  const dark = () => root.classList.contains("dark-mode");
  // An upright phone gets its own cut, filmed in the app's phone layout.
  const upright = window.matchMedia("(max-width: 720px) and (orientation: portrait)");
  const source = ({ dataset: film }) => upright.matches
    ? (dark() ? film.tallDark : film.tallLight)
    : (dark() ? film.dark : film.light);
  let shown = -1;
  let visible = false;
  let stopped = false;
  let pending = 0;
  let failed = false;
  let timer;
  let playhead = null;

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

  function position() {
    const { currentTime, duration } = video;
    if (!Number.isFinite(duration) || !duration) return;
    // Keep the keyboard's tenth-second step. Only the painted track needs
    // a fractional position between two steps.
    if (Math.abs(slider.valueAsNumber - currentTime) >= .05) slider.value = String(currentTime);
    slider.style.setProperty("--progress", String(currentTime / duration));
  }

  // timeupdate arrives a few times a second. Follow presented frames for
  // the visible track only, leaving the clock and chapter labels on that event.
  function followFilm() {
    if (playhead !== null || !video.requestVideoFrameCallback || motion.matches
        || document.hidden || video.paused || failed || (upright.matches && document.fullscreenElement !== figure)) return;
    playhead = video.requestVideoFrameCallback(() => {
      playhead = null;
      if (!video.seeking) position();
      followFilm();
    });
  }

  function stopFollowing() {
    if (playhead === null) return;
    video.cancelVideoFrameCallback(playhead);
    playhead = null;
  }

  function progress() {
    const { currentTime, duration } = video;
    if (failed || !Number.isFinite(duration) || !duration || !video.readyState) return;
    slider.max = String(duration);
    slider.disabled = false;
    if (playhead === null || video.seeking || video.paused) position();
    slider.setAttribute("aria-valuetext", clock(currentTime));
    const remaining = clock(Math.ceil(duration - currentTime));
    if (remaining !== output.textContent) output.textContent = remaining;
    // Switch the heading halfway through the dissolve back to the opening shot.
    const returning = video.loop && duration - currentTime <= .75;
    const chapter = chapters.filter(button => at(button) <= currentTime).length - 1;
    showChapter(returning ? 0 : chapter);
  }

  function play() {
    stopped = false;
    if (!video.hasAttribute("src")) video.src = source(video);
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
    showChapter(index);
    const time = at(chapters[index]);
    if (video.readyState) {
      video.currentTime = time;
      progress();
    } else {
      pending = time;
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
    chapters.forEach(button => { button.dataset.clock = clock(at(button)); });
    pending = at(chapters[shown]);
    figure.classList.add("lc-interactive");
    demo.classList.add("lc-enabled");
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
    demo.classList.remove("lc-enabled");
    captions.forEach(caption => caption.removeAttribute("aria-hidden"));
  });
  slider.addEventListener("input", () => {
    video.currentTime = Number(slider.value);
    progress();
  });
  figure.querySelector(".lc-toggle").addEventListener("click", toggle);
  video.addEventListener("click", toggle);

  chapters.forEach((button, index) => {
    button.addEventListener("click", () => {
      cue(index);
      play();
    });
  });

  function linkedChapter() {
    return chapters.findIndex(button => location.hash === "#" + button.dataset.chapter);
  }

  function followLink() {
    const index = linkedChapter();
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
    stopFollowing();
    followFilm();
    autoplay();
  });

  // Every variant shares the same edit, including every cue time.
  function switchSource(media) {
    const path = source(media);
    media.closest("figure").querySelector(".lc-fallback").href = path;
    if (!media.hasAttribute("src") || media.getAttribute("src") === path) return;
    const time = media.currentTime;
    const playing = !media.paused && !media.ended;
    media.src = path;
    if (time > 0) {
      if (!playing) media.load();
      media.currentTime = time;
    }
    if (playing) media.play().catch(() => {});
  }

  let currentMode;
  function applyTheme() {
    const mode = dark();
    if (mode === currentMode) return;
    currentMode = mode;
    theme?.setAttribute("aria-pressed", String(mode));
    if (sample) sample.hash = mode ? "dark" : "light";
    for (const poster of figure.querySelectorAll("source")) {
      const fits = poster.dataset.scheme === (mode ? "dark" : "light");
      poster.media = !fits ? "not all" : poster.dataset.shape ? upright.media : "all"; // i18n-ignore: CSS media query
    }
    switchSource(video);
    if (failed) {
      stopped = false;
      shown = -1;
      showChapter(Math.max(0, linkedChapter()));
      enableFilm();
    }
  }

  if (theme) {
    theme.hidden = false;
    theme.addEventListener("click", () => {
      root.classList.toggle("dark-mode");
      try { sessionStorage.setItem("landing-theme", dark() ? "dark" : "light"); } catch {}
    });
  }
  language?.addEventListener("click", () => {
    const section = document.querySelector(".nav-links [aria-current]")?.hash;
    language.hash = section === "#harness" ? chapters[shown].dataset.chapter : section || "";
  });
  applyTheme();
  new MutationObserver(applyTheme).observe(root, { attributes: true, attributeFilter: ["class"] });

  showChapter(Math.max(0, linkedChapter()));
  enableFilm();
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      visible = entry.isIntersecting && entry.intersectionRatio >= .45;
      autoplay();
    }, { rootMargin: "-54px 0px 0px", threshold: [0, .45] }).observe(figure.querySelector(".lc-device"));
  }

  upright.addEventListener("change", () => switchSource(video));
  motion.addEventListener("change", () => {
    if (motion.matches) video.pause();
    autoplay();
  });
  document.addEventListener("visibilitychange", autoplay);
})();
