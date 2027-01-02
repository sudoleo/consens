// Runs where the switch stands, so the page never shows the wrong computer first.
(() => {
  "use strict";
  const system = navigator.userAgentData?.platform || navigator.platform || "";
  const windows = document.querySelector('.guide-system input[value="windows"]');
  // Linux shares the line with Windows where the Mac has an app. Firefox on
  // Android calls itself Linux too.
  const linux = windows?.hasAttribute("data-linux") && /^linux/i.test(system) && !/android/i.test(navigator.userAgent);
  if (windows && (linux || /^win/i.test(system))) windows.checked = true;

  // An address from the app opens its case and brings its line to the top.
  // Not every browser opens a closed <details> for an address within it.
  function show() {
    const line = location.hash && document.getElementById(location.hash.slice(1))?.closest("details");
    if (!line) return;
    for (let row = line; row; row = row.parentElement.closest("details")) row.open = true;
    line.scrollIntoView();
  }
  window.addEventListener("hashchange", show);
  // The browser goes to the address itself once more after loading, and then
  // hides the line under the bar: the last word is ours.
  window.addEventListener("load", () => requestAnimationFrame(() => requestAnimationFrame(show)));

  document.addEventListener("DOMContentLoaded", () => {
    show();
    // The pictures side by side on a phone, for the keyboard too.
    document.querySelectorAll(".guide-steps").forEach(row => {
      if (row.scrollWidth > row.clientWidth + 1) row.tabIndex = 0;
      // Scroll snap can leave a partly visible link on the neighbouring card.
      row.addEventListener("focusin", event => {
        if (event.target !== row && row.scrollWidth > row.clientWidth && event.target.matches(":focus-visible")) {
          event.target.closest("li")?.scrollIntoView({ block: "nearest", inline: "start", container: "nearest" });
          // A sliver of the link in view can be enough for the browser.
          // Keep the focus outline clear of both the sticky bar and the bottom.
          const link = event.target.getBoundingClientRect();
          const top = (document.querySelector(".site-nav")?.getBoundingClientRect().bottom || 0) + 10;
          const bottom = window.innerHeight - 10;
          if (link.top < top || link.bottom > bottom) {
            const delta = link.top < top || link.height > bottom - top ? link.top - top : link.bottom - bottom;
            window.scrollBy({ top: delta, behavior: "instant" });
          }
        }
      });
    });
    const send = document.querySelector(".guide-send");
    if (!send || !(navigator.share || navigator.clipboard)) return;
    const button = send.querySelector("button");
    const url = new URL(send.dataset.link, location.origin).href;
    send.hidden = false;
    button.addEventListener("click", async () => {
      try {
        if (navigator.share) return await navigator.share({ url });
        await navigator.clipboard.writeText(url);
        button.textContent = send.dataset.copied;
      } catch {
        // Closed without sending: the address stands below the button.
      }
    });
  });
})();
