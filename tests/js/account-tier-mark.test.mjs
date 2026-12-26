/**
 * Die Kontostufe am Konto-Kuerzel.
 *
 * Pro und Plus tragen keine eigene Flaeche im Shell: der Kreis mit dem
 * Kuerzel wechselt die Farbe, ausgeschrieben steht die Stufe im Konto-Menue. Zwei
 * Dinge muessen dabei stimmen, und beide sind schon einmal schiefgegangen:
 *
 *   1. Plus darf nicht als Free erscheinen. "is_pro" ist fuer Plus false, ein
 *      Aufrufer, der nur das Flag durchreicht, stuft Plus herunter.
 *   2. Die Marke gehoert dem KONTO, nicht dem sichtbaren Lauf. run-view.js
 *      ruft updateUserTierUI mit der Stufe des geoeffneten Laufs auf -- ein
 *      alter Free-Lauf darf dem Pro-Konto seine Marke nicht abnehmen.
 */

import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const BODY = `
<div id="loginContainer">
  <span id="emailIcon" class="email-icon">M</span>
  <div id="emailPopup" hidden>
    <div class="account-card">
      <span id="accountCardMark" class="email-icon"></span>
      <span id="accountTierLabel" class="account-card-plan"></span>
    </div>
  </div>
</div>
<a id="upgradeLink"></a>
<label class="switch attach-menu-switch"><input type="checkbox" id="reasoningToggle"></label>
`;

function boot() {
  return loadScripts(["static/js/app-state.js", "static/js/user-tier.js"], {
    body: BODY
  });
}

function mark({ document }) {
  const icon = document.getElementById("emailIcon");
  const label = document.getElementById("accountTierLabel");
  // The head of the menu shows the same monogram, larger.
  const card = document.getElementById("accountCardMark");
  if (card) expect(card.className).toBe(icon.className);
  return {
    pro: icon.classList.contains("is-pro"),
    plus: icon.classList.contains("is-plus"),
    labelGold: label.classList.contains("pro-badge"),
    labelText: label.textContent
  };
}

describe("account tier mark", () => {
  it("marks Pro on the monogram and names it in the popup", () => {
    const harness = boot();
    harness.window.App.accountTier.set("pro");
    expect(mark(harness)).toEqual({
      pro: true,
      plus: false,
      labelGold: true,
      labelText: "Pro"
    });
  });

  it("marks Plus separately and names it too", () => {
    const harness = boot();
    harness.window.App.accountTier.set("plus");
    const state = mark(harness);
    expect(state.pro).toBe(false);
    expect(state.plus).toBe(true);
    expect(state.labelGold).toBe(false);
    expect(state.labelText).toBe("Plus");
  });

  it("leaves Free's monogram unmarked and names the plan in plain text", () => {
    const harness = boot();
    harness.window.App.accountTier.set("free");
    expect(mark(harness)).toEqual({
      pro: false,
      plus: false,
      labelGold: false,
      labelText: "Free"
    });
  });

  it("keeps the mark when a Free run is opened", () => {
    const harness = boot();
    harness.window.App.accountTier.set("pro");
    // Das macht run-view.js beim Projizieren eines gespeicherten Laufs.
    harness.window.updateUserTierUI("free", true);
    expect(harness.window.userTier).toBe("free");
    expect(harness.window.accountTier).toBe("pro");
    expect(mark(harness).pro).toBe(true);
  });

  it("re-applies the mark after the account footer is re-rendered", () => {
    const harness = boot();
    harness.window.App.accountTier.set("pro");
    // firebase.js schreibt #loginContainer bei jedem Login neu.
    harness.document.getElementById("loginContainer").innerHTML =
      '<span id="emailIcon" class="email-icon">M</span>';
    expect(harness.document.getElementById("emailIcon").classList.contains("is-pro")).toBe(false);
    harness.window.App.accountTier.render();
    expect(harness.document.getElementById("emailIcon").classList.contains("is-pro")).toBe(true);
  });
});
