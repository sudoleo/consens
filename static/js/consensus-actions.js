// =====================================================================
// consensus-actions.js
// The two buttons of a finished consensus: Share and "…" (Cite). What "…"
// opens is consensus-menu.js, which comes with the first click.
// Dependencies: window.App.askToLogIn, window.auth, window.openShareDialog.
// =====================================================================

(function () {
  function initConsensusCopyButtons() {
    const consensusBox = document.getElementById("consensusResponse");
    if (!consensusBox) return;

    const mainSection = consensusBox.querySelector(".consensus-main");
    if (!mainSection) return;

    // The footer owns actions for the completed answer. mobile-header.js moves
    // this same host into the mobile header and mirrors the footer's readiness.
    const host = document.getElementById("consensusFooterActions")
      || mainSection.querySelector("h2");
    if (!host) return;

    if (host.querySelector(".consensus-copy-inline")) return;

    const inlineBar = document.createElement("span");
    inlineBar.className = "consensus-copy-inline";

    const shareTopBtn = document.createElement("button");
    shareTopBtn.type = "button";
    shareTopBtn.id = "consensusShareButton";
    shareTopBtn.className = "consensus-share-pill";
    shareTopBtn.title = "Share this consensus as a public page";
    shareTopBtn.setAttribute("aria-label", "Share this answer publicly");
    shareTopBtn.innerHTML = `
      <svg class="share-pill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 15V4"></path>
        <path d="M8.5 7.5 12 4l3.5 3.5"></path>
        <path d="M5 12v7a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-7"></path>
      </svg>
      <span>Share</span>
    `;
    shareTopBtn.addEventListener("click", () => {
      if (!window.auth?.currentUser) {
        window.App.askToLogIn("Log in to share this answer.", { trigger: shareTopBtn, source: "share" });
        return;
      }
      window.openShareDialog("confirm");
    });

    const actionsWrapper = document.createElement("div");
    actionsWrapper.className = "consensus-actions-wrapper";

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "consensus-actions-toggle";
    toggleBtn.setAttribute("aria-label", "Citation and copy options");
    toggleBtn.title = "Citation and copy options";
    toggleBtn.setAttribute("aria-haspopup", "menu");
    toggleBtn.setAttribute("aria-expanded", "false");
    toggleBtn.innerHTML = `
      <svg class="quote-toggle-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M6 17h3l2-4V7H5v6h3zm8 0h3l2-4V7h-6v6h3z"></path>
      </svg>
      <svg class="more-toggle-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <circle cx="5.5" cy="12" r="1.6"></circle>
        <circle cx="12" cy="12" r="1.6"></circle>
        <circle cx="18.5" cy="12" r="1.6"></circle>
      </svg>
      <span>Cite</span>
    `;

    actionsWrapper.appendChild(toggleBtn);
    inlineBar.appendChild(shareTopBtn);
    inlineBar.appendChild(actionsWrapper);
    host.appendChild(inlineBar);
  }

  initConsensusCopyButtons();
})();
