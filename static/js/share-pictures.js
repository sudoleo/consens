// Only the answer's own rendered figures (agent-workspace.js) belong to
// this link. The viewer's gallery spans the whole chat, including uploads.
(function () {
  "use strict";
  const App = window.App;
  const MAX_PICTURES = 20, MAX_BYTES = 400 * 1024, EDGE = 1600;
  const JPEG = "data:image/jpeg;base64,";
  const bytes = url => Math.ceil((url.length - JPEG.length) * 3 / 4);

  // Freeze one frame, strip metadata and give transparent areas a white
  // background. Never follow a URL from Markdown or send the original file.
  function snapshot(img, budget) {
    if (!img?.naturalWidth || !img.naturalHeight || !/^(data:|blob:)/i.test(img.currentSrc || img.src)) return "";
    const canvas = document.createElement("canvas");
    try {
      const side = Math.max(img.naturalWidth, img.naturalHeight);
      for (let edge = Math.min(EDGE, side); edge > 0;) {
        canvas.width = Math.max(1, Math.round(img.naturalWidth * edge / side));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * edge / side));
        const context = canvas.getContext("2d");
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        const url = canvas.toDataURL("image/jpeg", .85);
        if (!url.startsWith(JPEG)) return "";
        if (bytes(url) <= budget) return url;
        edge = Math.floor(edge * .9 * Math.sqrt(budget / bytes(url)));
      }
    } catch { /* A missing or unreadable picture must not disappear silently. */ }
    finally { canvas.width = canvas.height = 0; }
    return "";
  }

  App.sharePictures = function ({ answerBody, expected, required, current, signal, before, confirm }) {
    const field = document.createElement("fieldset");
    field.id = "sharePictures";
    const legend = document.createElement("legend");
    legend.textContent = App.t("Pictures from this answer");
    const note = document.createElement("p");
    const grid = document.createElement("div");
    grid.className = "share-picture-grid";
    const warning = document.createElement("p");
    warning.className = "share-picture-warning";
    warning.setAttribute("role", "status");
    field.append(legend, note, grid, warning);
    before.before(field);
    const choices = new Map();
    const chosen = () => [...choices.values()].filter(item => item.input.checked);
    function limit() {
      const selected = chosen().length;
      for (const { input } of choices.values()) input.disabled = !input.checked && selected >= MAX_PICTURES;
      if (required) confirm.disabled = !selected;
      note.textContent = choices.size > MAX_PICTURES
        ? App.t("Choose up to 20 pictures to make public. Check them for private details.")
        : App.t("Only the pictures you select will be public. Check them for private details.");
    }
    field.addEventListener("change", limit);
    function add(id, url) {
      const label = document.createElement("label");
      label.className = "share-picture-option";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.setAttribute("aria-label", App.t("Include picture {number}", { number: choices.size + 1 }));
      const preview = document.createElement("img");
      preview.alt = "";
      preview.src = url;
      label.append(input, preview);
      grid.append(label);
      choices.set(id, { input, preview, url });
    }

    // The menu can open before the workspace has placed its pictures.
    // Once offered, a preview stays the same even if the answer redraws.
    function update() {
      if (!current() || field.disabled) return;
      const refs = new Set(), shown = new Set();
      let missing = false;
      for (const slot of [answerBody?._made?.slot, answerBody, answerBody?._pictures]) {
        if (!slot?.isConnected || slot.hidden) continue;
        for (const item of slot.querySelectorAll(".agent-vm-picture, img")) {
          if (item.closest("[hidden], .is-step, .agent-activity-content, .message-attachments, .md-diagram, .md-diagram-figure")) continue;
          const inline = item.tagName === "IMG";
          if (inline && (item.closest(".agent-vm-picture") || !/^data:image\//i.test(item.src))) continue;
          const id = inline ? item.src : item._picture?.fileId;
          if (!id) { missing = true; continue; }
          const ref = item.closest(".md-picture")?.dataset.picture;
          if (ref) refs.add(ref);
          shown.add(id);
          if (choices.has(id)) continue;
          const url = snapshot(inline ? item : item.querySelector(".agent-vm-picture-open img"), MAX_BYTES);
          if (url) add(id, url);
          else missing = true;
        }
      }
      missing ||= Boolean(answerBody?.querySelector(".blocked-remote-image.is-unresolved, .blocked-remote-image:not(.is-local-ref)"))
        || [...answerBody?.querySelectorAll(".md-picture") || []].some(place => !refs.has(place.dataset.picture))
        || shown.size < expected;
      field.hidden = !missing && !choices.size;
      grid.hidden = note.hidden = legend.hidden = !choices.size;
      warning.hidden = !missing;
      warning.textContent = missing ? App.t("Unavailable pictures won’t be shared.") : "";
      limit();
    }
    if (answerBody?.parentNode) {
      const parent = answerBody.parentNode;
      const watcher = new MutationObserver(records => {
        if (records.some(record => !field.contains(record.target))) update();
      });
      watcher.observe(parent, { childList: true, subtree: true });
      parent.addEventListener("load", update, { capture: true, signal });
      signal.addEventListener("abort", () => {
        watcher.disconnect();
        choices.clear();
        field.remove();
      }, { once: true });
    }
    update();

    return {
      field,
      async selected() {
        const picked = chosen();
        if (!picked.length && !required) return [];
        const budget = Math.floor(MAX_BYTES / picked.length);
        const urls = [];
        for (const { preview, url } of picked) {
          if (bytes(url) <= budget) urls.push(url);
          else {
            await preview.decode?.().catch(() => {});
            urls.push(snapshot(preview, budget));
          }
        }
        if (!urls.length || urls.some(url => !url)) throw new Error(App.t("A selected picture couldn’t be prepared. Try again or deselect it."));
        return urls;
      },
    };
  };
})();
