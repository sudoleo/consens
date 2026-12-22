// Runs where the switch stands, so the page never shows the wrong computer first.
(() => {
  "use strict";
  const system = navigator.userAgentData?.platform || navigator.platform || "";
  const windows = document.querySelector('.guide-system input[value="windows"]');
  if (windows && /^win/i.test(system)) windows.checked = true;

  document.addEventListener("DOMContentLoaded", () => {
    const send = document.querySelector(".guide-send");
    if (!send || !(navigator.share || navigator.clipboard)) return;
    const button = send.querySelector("button");
    const url = new URL("/help/connect", location.origin).href;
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
