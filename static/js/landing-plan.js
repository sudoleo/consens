// The picture of the own ChatGPT plan plays once when it comes into view.
// Without this script, or with reduced motion, it simply stands there finished.
(() => {
  "use strict";
  const scene = document.querySelector(".pl-scene");
  if (!scene || !("IntersectionObserver" in window)) return;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  scene.classList.add("is-waiting");
  new IntersectionObserver((entries, observer) => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    scene.classList.add("is-played");
    scene.classList.remove("is-waiting");
  }, { threshold: 0.45 }).observe(scene);
})();
