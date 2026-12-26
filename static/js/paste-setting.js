(function () {
  "use strict";
  const { pasteGuard, nativeChat } = window.App;
  // UIKit sends ordinary pasted text as an edit without a paste event.
  if (nativeChat) return;
  const row = document.createElement("div");
  row.className = "settings-section";
  row.innerHTML = `<label class="custom-checkbox-label settings-switch-row" for="warnOnPaste">
    <span><strong>Warn when pasting API keys</strong>
    <small data-settings-group-note>This browser checks individual lines before saving a draft. Examples can trigger a warning. Keys in sentences can be missed.</small></span>
    <input type="checkbox" id="warnOnPaste"></label>`;
  document.getElementById("suggestNextSwitch").closest(".settings-section").after(row);
  const toggle = row.querySelector("input");
  const sync = () => { toggle.checked = pasteGuard.enabled(); };
  sync();
  window.addEventListener("storage", sync);
  window.addEventListener("pageshow", sync);
  toggle.addEventListener("change", () => {
    try { localStorage.setItem(pasteGuard.key, toggle.checked ? "1" : "0"); }
    catch (_) { sync(); window.App.showPopup("Couldn’t save this setting in your browser."); }
  });
})();
