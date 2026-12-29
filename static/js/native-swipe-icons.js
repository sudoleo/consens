// The iPhone app uses these for the next pull. Do not replace icons under
// a finger when this group arrives on a slow connection.
(function () {
  "use strict";
  // These have to read at a glance while moving. The menu's fine outlines
  // stay in the menu. Both strokes of Settle have the same unit of travel.
  const CHECK = "M14.4 22.3 19.6 27.5 30 16.3";
  const ICONS = {
    pin: `<svg class="swipe-symbol" viewBox="0 0 24 24" aria-hidden="true">
      <path transform="rotate(36 12 12)" d="M7.8 2.4h8.4a1.4 1.4 0 0 1 .5 2.7l-.8.3.4 5 2.1 2.5a1.3 1.3 0 0 1-1 2.1h-4.3l-.5 6.2a.6.6 0 0 1-1.2 0l-.5-6.2H6.6a1.3 1.3 0 0 1-1-2.1l2.1-2.5.4-5-.8-.3a1.4 1.4 0 0 1 .5-2.7Z"/>
    </svg>`,
    delete: `<svg class="swipe-symbol" viewBox="0 0 24 24" aria-hidden="true">
      <path fill-rule="evenodd" d="M9.6 2.6h4.8c1 0 1.3.7 1.7 1.7h3.2a1.1 1.1 0 1 1 0 2.2H4.7a1.1 1.1 0 1 1 0-2.2h3.2c.4-1 .7-1.7 1.7-1.7ZM5.5 8h13l-.9 11a2.6 2.6 0 0 1-2.6 2.4H9A2.6 2.6 0 0 1 6.4 19Zm3.7 3 .3 6.9a.75.75 0 0 0 1.5-.1l-.3-6.9a.75.75 0 0 0-1.5.1Zm5.6 0-.3 6.9a.75.75 0 0 1-1.5-.1l.3-6.9a.75.75 0 0 1 1.5.1Z"/>
    </svg>`,
    settle: `<svg class="swipe-dial" viewBox="0 0 44 44" aria-hidden="true">
      <circle class="swipe-track" cx="22" cy="22" r="19.75"/>
      <circle class="swipe-charge" cx="22" cy="22" r="19.75" pathLength="100" transform="rotate(-90 22 22)"/>
      <circle class="swipe-disc" cx="22" cy="22" r="20"/>
      <path class="swipe-guide" d="${CHECK}"/>
      <path class="swipe-check" d="${CHECK}" pathLength="100"/>
    </svg>`,
  };
  window.App.nativeSwipeIcons = Object.freeze({ get: action => ICONS[action] });
})();
