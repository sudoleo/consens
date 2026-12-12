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

  const films = Array.from(document.querySelectorAll(".lc-film"));
  if (!films.length) return;

  if (dock) {
    new IntersectionObserver(entries => {
      dock.classList.toggle("is-away", entries[entries.length - 1].isIntersecting);
    }, { rootMargin: "0px 0px -126px" }).observe(document.querySelector(".lc-films"));
  }

  const phone = window.matchMedia(films[0].querySelector("source").media);
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const visible = new Map();
  const stopped = new Set();
  let active = null;
  let timer;

  function selectFormat(figure) {
    const video = figure.querySelector("video");
    return phone.matches ? video.dataset.phone : video.dataset.desktop;
  }

  function pause(figure) {
    if (active === figure) active = null;
    figure.querySelector("video").pause();
  }

  function start(figure) {
    const video = figure.querySelector("video");
    if (active && active !== figure) pause(active);
    active = figure;
    stopped.delete(figure);
    if (!video.hasAttribute("src")) video.src = selectFormat(figure);
    video.muted = true;
    video.play().catch(error => {
      // Scrolling on or rotating the phone can cancel a pending play().
      if (error.name === "AbortError" || active !== figure) return;
      stopped.add(figure);
      active = null;
      figure.classList.remove("lc-playing");
    });
  }

  function autoplay() {
    clearTimeout(timer);
    if (document.hidden || document.fullscreenElement) return;
    if (active && !visible.has(active)) pause(active);
    if (active || motion.matches || navigator.connection?.saveData) return;
    // A jump to #watch passes other films. Wait for the view to settle
    // before assigning a source and paying for a video request.
    timer = setTimeout(() => {
      const current = [...visible].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (!active && current && !stopped.has(current)) start(current);
    }, 220);
  }

  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const figure = entry.target.closest(".lc-film");
      if (entry.isIntersecting && entry.intersectionRatio >= .45) visible.set(figure, entry.intersectionRatio);
      else visible.delete(figure);
    }
    autoplay();
  }, { rootMargin: "-54px 0px 0px", threshold: [0, .45, .75] });

  function clock(seconds) {
    return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
  }

  for (const figure of films) {
    const video = figure.querySelector("video");
    const slider = figure.querySelector("input");
    const output = figure.querySelector(".lc-clock");
    const device = figure.querySelector(".lc-device");
    const expand = figure.querySelector(".lc-expand");
    const fallback = figure.querySelector(".lc-fallback");
    const status = figure.querySelector(".lc-status span");
    function toggle() {
      if (video.paused) start(figure);
      else {
        stopped.add(figure);
        pause(figure);
      }
    }
    function progress() {
      if (!Number.isFinite(video.duration) || !video.duration) return;
      slider.max = String(video.duration);
      slider.disabled = false;
      slider.value = String(video.currentTime);
      slider.style.setProperty("--progress", (100 * video.currentTime / video.duration) + "%");
      output.textContent = clock(Math.ceil(video.duration - video.currentTime));
      if (figure.dataset.film === "watch") status.textContent = video.currentTime >= 21.1 ? "15:41" : "9:41";
    }
    video.addEventListener("loadedmetadata", progress);
    video.addEventListener("timeupdate", progress);
    video.addEventListener("playing", () => {
      figure.classList.add("lc-playing", "lc-ready");
    });
    video.addEventListener("pause", () => figure.classList.remove("lc-playing"));
    video.addEventListener("error", () => {
      pause(figure);
      stopped.add(figure);
      figure.classList.remove("lc-interactive", "lc-ready");
    });
    slider.addEventListener("input", () => {
      video.currentTime = Number(slider.value);
      progress();
    });
    figure.querySelector(".lc-toggle").addEventListener("click", toggle);
    video.addEventListener("click", toggle);
    if (!figure.requestFullscreen && !video.webkitEnterFullscreen) expand.hidden = true;
    expand.addEventListener("click", () => {
      if (document.fullscreenElement) {
        document.exitFullscreen();
      } else if (figure.requestFullscreen) {
        figure.requestFullscreen().catch(() => { expand.hidden = true; });
      } else {
        if (video.readyState) video.webkitEnterFullscreen();
        else {
          video.addEventListener("loadeddata", () => video.webkitEnterFullscreen(), { once: true });
          start(figure);
        }
      }
    });
    function resetFormat() {
      if (video.hasAttribute("src")) {
        pause(figure);
        video.removeAttribute("src");
        video.load();
      }
      figure.classList.remove("lc-ready", "lc-playing");
      figure.classList.add("lc-interactive");
      slider.disabled = true;
      output.textContent = "";
      fallback.href = selectFormat(figure);
    }
    resetFormat();
    phone.addEventListener("change", resetFormat);
    observer.observe(device);
  }
  phone.addEventListener("change", autoplay);
  motion.addEventListener("change", () => {
    if (motion.matches && active) pause(active);
    autoplay();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && active) pause(active);
    autoplay();
  });
  document.addEventListener("fullscreenchange", autoplay);
})();
