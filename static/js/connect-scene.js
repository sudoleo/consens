// App.connectScene: what the set-up of the own plans draws (connect-setup.js):
// the laptop with something on its screen and the few line icons beside the
// words. Everything here is decoration, so it says nothing to a screen reader.
(function () {
  "use strict";
  const App = window.App = window.App || {};

  // Always from the fixed strings below, never from data.
  function drawn(className, markup) {
    const holder = document.createElement("span");
    holder.className = className;
    holder.setAttribute("aria-hidden", "true");
    holder.innerHTML = markup;
    return holder;
  }

  const line = (box, width, paths) => `<svg viewBox="0 0 ${box} ${box}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
  const ICONS = {
    download: line(20, 1.8, '<path d="M10 3.2v9.3M6.2 8.9l3.8 3.8 3.8-3.8M4 16.6h12"/>'),
    check: line(20, 2.4, '<path d="M4.5 10.6l3.7 3.7 7.3-8.2"/>'),
    ready: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="currentColor"/><path class="connect-ready-tick" d="M4.7 8.3l2.2 2.2 4.4-4.9" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    close: line(12, 1.7, '<path d="M1.5 1.5l9 9M10.5 1.5l-9 9"/>'),
    back: line(12, 1.7, '<path d="M7.6 1.5L3.1 6l4.5 4.5"/>'),
    folder: line(24, 1.6, '<path d="M3.5 7.2a2 2 0 0 1 2-2h3.7a2 2 0 0 1 1.5.7l1 1.2h6.8a2 2 0 0 1 2 2v7.7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>'),
    folders: line(24, 1.6, '<path d="M3.5 7.2a2 2 0 0 1 2-2h3.7a2 2 0 0 1 1.5.7l1 1.2h6.8a2 2 0 0 1 2 2v7.7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>'),
    devices: line(24, 1.6, '<path d="M4 16.5V7a1.5 1.5 0 0 1 1.5-1.5h11A1.5 1.5 0 0 1 18 7v1.5M2.5 19h9M14.5 11.5h5a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-6.500a1 1 0 0 1 1-1z"/>'),
    tools: line(24, 1.6, '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-8 8l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 8-8z"/>'),
    lock: line(24, 1.6, '<rect x="5" y="10.5" width="14" height="9.5" rx="2.4"/><path d="M8.2 10.5V8a3.8 3.8 0 0 1 7.6 0v2.5M12 14.2v2"/>'),
    light: line(24, 1.6, '<path d="M5 15.5a7.5 7.5 0 1 1 14 0M12 14l3.2-4.2"/><circle cx="12" cy="14.5" r="1.2"/>'),
    plus: line(20, 1.7, '<path d="M10 4v12M4 10h12"/>'),
    more: '<svg viewBox="0 0 20 20" fill="currentColor"><circle cx="4.5" cy="10" r="1.45"/><circle cx="10" cy="10" r="1.45"/><circle cx="15.5" cy="10" r="1.45"/></svg>',
    chevron: line(12, 1.6, '<path d="M4.4 2.2L8.2 6l-3.8 3.8"/>'),
    pencil: line(24, 1.6, '<path d="M4.5 19.5l.9-3.9L16 5a2 2 0 0 1 2.9 0l.1.1a2 2 0 0 1 0 2.9L8.4 18.6z"/>'),
    unlink: line(24, 1.6, '<path d="M9.5 14.5L7.7 16.3a3.4 3.4 0 0 1-4.8-4.8L6 8.4M14.5 9.5l1.8-1.8a3.4 3.4 0 0 1 4.8 4.8L18 15.6M4 4l16 16"/>'),
    computer: line(24, 1.6, '<path d="M20.5 10V6.5a2 2 0 0 0-2-2h-13a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2H11M8 20h3.5M14 11.5l2.2 8.5 1.6-3.2 3.2-1.6z"/>'),
    later: line(24, 1.6, '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.3V12l3.2 2"/>'),
    balance: line(24, 1.6, '<path d="M12 3c1 6 3 8 9 9-6 1-8 3-9 9-1-6-3-8-9-9 6-1 8-3 9-9Z"/>'),
    auto: line(24, 1.6, '<path d="M12 3v3m0 12v3M3 12h3m12 0h3"/><circle cx="12" cy="12" r="7"/><path d="m9 12 2 2 4-4"/>'),
    fast: line(24, 1.6, '<path d="M13 3.5L5.5 13.2h5.7L10.6 20.5 18.5 10.6h-5.8z"/>'),
    easy: line(24, 1.6, '<path d="M5.6 18.4C4 11 9 5 19.5 4.8c.3 10-5 15.6-12.2 14.4M4.5 20.5c1.6-4.8 4.6-8 9-9.8"/>'),
    pause: line(24, 1.6, '<circle cx="12" cy="12" r="8.5"/><path d="M10 9.2v5.6M14 9.2v5.6"/>'),
  };
  // The path of static/brand/mark.svg.
  const MARK = '<svg viewBox="0 0 279 200" fill="currentColor"><path d="M95.43 44.45A100 100 0 0 1 278.58 99.97C226.84 82.75 154.84 59.05 95.43 44.45ZM95.43 44.45C85.37 41.97 75.68 39.76 66.5 37.88C54.64 35.46 2.13 23.8 0 40.5C-1.46 51.97 27.18 76.29 36 83.5C50.54 95.39 65.26 106.58 80.13 117.52A100 100 0 0 1 95.43 44.45ZM80.13 117.52C98.07 130.73 116.22 143.58 134.5 156.88C156.88 173.18 162.12 175.98 186.34 199.7A100 100 0 0 1 80.13 117.52Z"/></svg>';
  const CURSOR = '<svg viewBox="0 0 24 24"><path d="M5 3.2v15.3l3.9-3.6 2.5 5.9 2.9-1.2-2.5-5.8 5.3-.3z" fill="#0b0b0c" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';
  // Its colours are set in connect.css. The notch belongs to a Mac alone.
  const laptop = notch => `<svg viewBox="0 0 252 158"><defs>
<linearGradient id="connectScreen" x1="0" y1="0" x2="0" y2="1"><stop class="connect-screen-top"/><stop class="connect-screen-foot" offset="1"/></linearGradient>
<linearGradient id="connectMetal" x1="0" y1="0" x2="0" y2="1"><stop class="connect-metal-top"/><stop class="connect-metal-foot" offset="1"/></linearGradient>
<radialGradient id="connectShade"><stop class="connect-shade-in"/><stop class="connect-shade-out" offset="1"/></radialGradient></defs>
<ellipse cx="126" cy="135" rx="124" ry="11" fill="url(#connectShade)"/>
<rect class="connect-metal-edge" x="35.5" y="4.5" width="181" height="120" rx="11"/><rect x="36.2" y="5.2" width="179.6" height="120" rx="10.4" fill="#0c0c0d"/>
<rect x="41" y="10" width="170" height="109" rx="6" fill="url(#connectScreen)"/>${notch ? '<path class="connect-notch" d="M111 10h30v3.4a3.2 3.2 0 0 1-3.2 3.2h-23.6a3.2 3.2 0 0 1-3.2-3.2z" fill="#0c0c0d"/>' : ""}
<path d="M12 122.5h228v4.2c0 4.6-5.6 7.3-13 7.3H25c-7.4 0-13-2.7-13-7.3z" fill="url(#connectMetal)"/><path class="connect-metal-light" d="M12 122.5h228v.9H12z"/>
<path d="M106 122.5h40c0 2.7-1.7 4-4.2 4h-31.6c-2.5 0-4.2-1.3-4.2-4z" fill="#000" opacity=".16"/></svg>`;

  // The logos stand on white tiles in both themes, as they do on a desktop. Their
  // address is the one the rest of the page uses, so nothing is fetched twice.
  function logo(plan) {
    const tile = drawn("connect-logo", "");
    const family = (window.MODEL_FAMILIES || []).find(item => item.provider === App.connect.PROVIDERS[plan].family);
    if (family) tile.append(Object.assign(document.createElement("img"), { src: family.icon, alt: "" }));
    return tile;
  }

  // `plans`: whose logos are on the screen; none: the consens app itself.
  function stage({ platform, plans = [], cursor = false, check = false, away = false, low = false }) {
    const holder = document.createElement("div");
    holder.className = "connect-stage";
    holder.classList.toggle("is-low", low);
    holder.setAttribute("aria-hidden", "true");
    const machine = drawn("connect-laptop", laptop(platform === "mac"));
    machine.classList.toggle("is-away", away);
    const screen = document.createElement("span");
    screen.className = "connect-screen";
    screen.classList.toggle("is-full", plans.length > 2);
    screen.append(...(plans.length ? plans.map(logo) : [drawn("connect-app", MARK)]));
    if (cursor) screen.append(drawn("connect-cursor", CURSOR));
    machine.append(screen);
    if (check) machine.append(drawn("connect-check", ICONS.check));
    holder.append(machine);
    return holder;
  }

  App.connectScene = Object.freeze({ stage, logo, icon: (name, className = "connect-icon") => drawn(className, ICONS[name]) });
})();
