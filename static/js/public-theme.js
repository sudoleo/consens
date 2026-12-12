// A separate blocking script keeps the first paint in the right theme even
// on pages that disallow inline scripts.
(function () {
  "use strict";
  const system = window.matchMedia?.("(prefers-color-scheme: dark)");

  function applyTheme() {
    let choice;
    try {
      choice = window.localStorage.getItem("theme");
    } catch {
      // Storage may be disabled. The system preference still works.
    }
    const dark = choice === "dark" || (choice !== "light" && system?.matches);
    document.documentElement.classList.toggle("dark-mode", Boolean(dark));
  }

  applyTheme();
  system?.addEventListener?.("change", applyTheme);
  window.addEventListener("storage", event => {
    if (event.key === "theme" || event.key === null) applyTheme();
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) applyTheme();
  });
})();
