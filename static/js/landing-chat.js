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
  const explanations = [...figure.querySelectorAll(".lc-explainer p")];
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const at = el => Number(el.dataset.at);
  const root = document.documentElement;
  const theme = document.querySelector(".film-theme");
  const language = document.querySelector(".film-lang");
  const sample = document.querySelector(".ride-link");
  const dark = () => root.classList.contains("dark-mode");
  const source = el => dark() ? el.dataset.dark : el.dataset.light;
  const clips = [...document.querySelectorAll(".reel")].map(setupClip);
  let shown = -1;
  let visible = false;
  let stopped = false;
  let pending = 0;
  let failed = false;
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
      const end = Number(cue.dataset.end);
      const active = time >= at(cue) && time < end;
      if (active !== (cue.getAttribute("aria-hidden") === "false")) {
        cue.setAttribute("aria-hidden", String(!active));
      }
    }
  }

  function progress() {
    const { currentTime, duration } = video;
    if (failed || !Number.isFinite(duration) || !duration || !video.readyState) return;
    slider.max = String(duration);
    slider.disabled = false;
    slider.value = String(currentTime);
    slider.setAttribute("aria-valuetext", clock(currentTime));
    slider.style.setProperty("--progress", (100 * currentTime / duration) + "%");
    const remaining = clock(Math.ceil(duration - currentTime));
    if (remaining !== output.textContent) output.textContent = remaining;
    explain(currentTime);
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
    explain(time);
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
    explain(pending);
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
    for (const clip of clips) clip.media.pause();
  });
  video.addEventListener("pause", scheduleClips);
  video.addEventListener("pause", () => figure.classList.remove("lc-playing"));
  video.addEventListener("error", () => {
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
    autoplay();
  });

  function setupClip(container) {
    const media = container.querySelector("video");
    const toggle = container.querySelector(".play-clip");
    const expandClip = container.querySelector(".expand");
    const bar = container.querySelector("input");
    const remaining = container.querySelector(".reel-clock");
    const captions = [...container.querySelectorAll("[data-at]")];
    const clip = { container, media, ratio: 0, stopped: false, poster: media.getAttribute("poster") };
    const sync = () => {
      const time = media.currentTime;
      const active = captions.filter(line => at(line) <= time).pop();
      captions.forEach(line => line.setAttribute("aria-hidden", String(line !== active)));
      bar.value = time;
      bar.style.setProperty("--progress", Math.min(100, 100 * time / bar.max) + "%");
      remaining.textContent = clock(Math.ceil(Math.max(0, bar.max - time - .015)));
      toggle.setAttribute("aria-label", media.ended ? toggle.dataset.label :
        media.paused ? toggle.dataset.show : toggle.dataset.hide);
      container.classList.toggle("playing", !media.paused && !media.ended);
      container.classList.toggle("ended", media.ended);
    };
    function start() {
      clip.stopped = false;
      for (const other of clips) if (other !== clip) other.media.pause();
      video.pause();
      if (!media.hasAttribute("src")) media.src = source(media);
      if (media.ended) media.currentTime = 0;
      media.muted = true;
      media.play().catch(sync);
    }
    function flip() {
      if (media.paused) start();
      else {
        clip.stopped = true;
        media.pause();
      }
    }
    clip.start = start;
    for (const event of ["play", "pause", "timeupdate", "seeked", "ended", "loadedmetadata"]) {
      media.addEventListener(event, sync);
    }
    media.addEventListener("ended", scheduleClips);
    media.addEventListener("error", () => {
      clip.stopped = true;
      container.classList.remove("is-ready");
    });
    toggle.addEventListener("click", flip);
    media.addEventListener("click", flip);
    bar.addEventListener("input", () => {
      if (media.paused) clip.stopped = true;
      if (!media.hasAttribute("src")) media.src = source(media);
      if (!media.readyState) media.load();
      media.currentTime = Number(bar.value);
    });
    expandClip.hidden = !container.requestFullscreen && !media.webkitEnterFullscreen;
    expandClip.addEventListener("click", () => {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (container.requestFullscreen) container.requestFullscreen().catch(() => { expandClip.hidden = true; });
      else if (media.readyState) media.webkitEnterFullscreen();
      else {
        media.addEventListener("loadeddata", () => media.webkitEnterFullscreen(), { once: true });
        start();
      }
    });
    document.addEventListener("fullscreenchange", () => {
      expandClip.setAttribute("aria-pressed", String(document.fullscreenElement === container));
    });
    container.classList.add("is-ready");
    sync();
    return clip;
  }

  let clipTimer;
  function scheduleClips() {
    if (!clips.length) return;
    clearTimeout(clipTimer);
    for (const clip of clips) {
      if (document.hidden || (clip.ratio < .35 && !document.fullscreenElement && !clip.media.webkitDisplayingFullscreen)) {
        clip.media.pause();
      }
    }
    if (motion.matches || navigator.connection?.saveData || document.hidden || document.fullscreenElement) return;
    clipTimer = setTimeout(() => {
      if (!video.paused || clips.some(clip => !clip.media.paused)) return;
      const candidates = clips.filter(clip => clip.ratio >= .75 && !clip.stopped && !clip.media.ended);
      candidates.sort((a, b) => b.ratio - a.ratio)[0]?.start();
    }, 180);
  }

  // The two colour variants share the same edit, including every cue time.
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
    figure.querySelector("source").media = mode ? "all" : "not all"; // i18n-ignore: CSS media query
    switchSource(video);
    if (failed) {
      stopped = false;
      shown = -1;
      showChapter(Math.max(0, linkedChapter()));
      enableFilm();
    }
    for (const clip of clips) {
      clip.media.poster = mode ? clip.media.dataset.darkPoster : clip.poster;
      switchSource(clip.media);
      clip.container.classList.add("is-ready");
    }
  }

  if (theme) {
    theme.hidden = false;
    theme.addEventListener("click", () => {
      root.classList.toggle("dark-mode");
      try { sessionStorage.setItem("landing-theme", dark() ? "dark" : "light"); } catch {}
    });
    try {
      const selected = sessionStorage.getItem("landing-theme");
      if (selected) root.classList.toggle("dark-mode", selected === "dark");
    } catch {}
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


  if (clips.length && "IntersectionObserver" in window) {
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) clips.find(clip => clip.media === entry.target).ratio = entry.intersectionRatio;
      scheduleClips();
    }, { threshold: [0, .35, .5, .75, .95, 1], rootMargin: "-54px 0px 0px 0px" });
    clips.forEach(clip => observer.observe(clip.media));
    document.addEventListener("visibilitychange", scheduleClips);
    document.addEventListener("fullscreenchange", scheduleClips);
  }
  motion.addEventListener("change", () => {
    if (motion.matches) clips.forEach(clip => clip.media.pause());
    scheduleClips();
    if (motion.matches) video.pause();
    autoplay();
  });
  document.addEventListener("visibilitychange", autoplay);
})();
