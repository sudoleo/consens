// The canvas is both the preview and the upload. A draft also keeps one
// unmarked source and the strokes in image pixels, independent of the zoom.
(() => {
  "use strict";
  const App = window.App = window.App || {};
  const red = "#d9213b";
  const clamp = (n, max) => Math.min(max, Math.max(0, n));

  function arrow(ctx, { x, y, toX, toY }, unit) {
    const angle = Math.atan2(toY - y, toX - x);
    const head = Math.min(unit * 0.9, Math.hypot(toX - x, toY - y) * 0.48);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(toX, toY);
    for (const delta of [-0.55, 0.55]) {
      ctx.moveTo(toX, toY);
      ctx.lineTo(toX - head * Math.cos(angle + delta), toY - head * Math.sin(angle + delta));
    }
    ctx.lineCap = "round";
    for (const [color, width] of [["#fff", 0.35], [red, 0.21]]) {
      ctx.lineWidth = unit * width;
      ctx.strokeStyle = color;
      ctx.stroke();
    }
  }

  function label(ctx, { x, y, text }, unit) {
    const { width, height } = ctx.canvas;
    const pad = unit * 0.3;
    ctx.font = "600 " + unit + "px system-ui, sans-serif"; // i18n-ignore
    ctx.textBaseline = "middle";
    const lines = [];
    let line = "";
    for (const char of text) {
      if (line && ctx.measureText(line + char).width > width - 2 * pad) {
        lines.push(line);
        line = "";
      }
      line += char;
    }
    lines.push(line);
    const w = Math.min(width, Math.max(...lines.map(part => ctx.measureText(part).width)) + 2 * pad);
    const h = lines.length * unit * 1.25 + 2 * pad;
    const left = clamp(x - w / 2, width - w), top = clamp(y - h / 2, height - h);
    ctx.fillStyle = red;
    ctx.beginPath();
    ctx.roundRect(left, top, w, h, pad);
    ctx.fill();
    ctx.fillStyle = "#fff";
    lines.forEach((part, i) => ctx.fillText(part, left + pad, top + pad + (i + 0.5) * 1.25 * unit));
  }

  function encode(canvas, original) {
    // Keep fine screenshot text lossless. An incompressible photo can
    // exceed the upload limit as PNG, so use a white-backed JPEG for it.
    let url = canvas.toDataURL("image/png");
    if (url.length > 1200000) {
      const ctx = canvas.getContext("2d");
      ctx.save();
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.restore();
      url = canvas.toDataURL("image/jpeg", 0.9);
    }
    const [header, data] = url.split(",");
    if (!data) throw new Error();
    const jpeg = header.startsWith("data:image/jpeg");
    const name = original.name.replace(/\.[^./]+$/, "") + (jpeg ? ".jpg" : ".png");
    const size = data.length * 3 / 4 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
    return { name, mime: jpeg ? "image/jpeg" : "image/png", data, size };
  }

  function create(att, source, saveOriginal) {
    const { name, mime, size, data } = att;
    const original = att.markup?.original || { name, mime, size, data };
    let marks = att.markup?.marks || [];
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1568 / Math.max(source.naturalWidth, source.naturalHeight));
    canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
    const { width, height } = canvas;
    const unit = Math.min(Math.max(width, height) / 23, Math.min(width, height) / 10);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    canvas.className = "attachment-viewer-image";
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", name);
    const panel = document.createElement("div");
    panel.className = "picture-markup";
    const hint = document.createElement("div");
    hint.className = "picture-markup-hint";
    hint.setAttribute("role", "status");
    const controls = document.createElement("div");
    controls.className = "picture-markup-controls";
    panel.append(hint, controls);

    function button(row, title, action, path) {
      const node = document.createElement("button");
      node.type = "button";
      node.className = "attachment-viewer-action";
      if (path) {
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("aria-hidden", "true");
        const line = document.createElementNS(svg.namespaceURI, "path");
        line.setAttribute("d", path);
        svg.append(line);
        node.append(svg);
      }
      node.append(title);
      node.addEventListener("click", action);
      row.append(node);
      return node;
    }

    let tool, start, anchor;
    const pan = button(controls, "Zoom", () => select(pan), "M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M7 10.5h7m-3.5-3.5v7");
    const point = button(controls, "Arrow", () => select(point), "M4 20 20 4M7 4h13v13");
    const text = button(controls, "Text", () => select(text), "M4 8V4h16v4m-8-4v16m-4 0h8");
    const undo = button(controls, "Undo", () => commit(marks.slice(0, -1)), "M9 4 3 10l6 6M4 10h10a6 6 0 0 1 6 6v3");
    undo.setAttribute("data-i18n-context", "markup");
    const download = button(controls, "Original", () => saveOriginal(original), "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4");
    download.setAttribute("aria-label", "Save unmarked image");
    download.title = "Save unmarked image";
    const entry = document.createElement("div");
    entry.className = "picture-markup-entry";
    entry.hidden = true;
    const input = document.createElement("input");
    input.placeholder = "Label";
    input.setAttribute("aria-label", "Label");
    input.maxLength = 60;
    input.enterKeyHint = "done";
    entry.append(input);
    panel.append(entry);
    button(entry, "Cancel", () => finish(false));
    const done = button(entry, "Done", () => finish(true));
    input.addEventListener("keydown", event => {
      if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
      event.preventDefault();
      finish(event.key === "Enter");
    });
    input.addEventListener("input", () => {
      done.disabled = !input.value.trim();
      paint({ ...anchor, text: input.value || "…" });
    });

    function select(next) {
      tool = next;
      for (const item of [pan, point, text]) item.setAttribute("aria-pressed", String(item === tool));
      canvas.classList.toggle("picture-markup-pan", tool === pan && !anchor);
      canvas.classList.toggle("picture-markup-draw", tool !== pan);
      hint.textContent = tool === pan ? "Double-tap or pinch to zoom."
        : tool === point ? "Drag towards the spot or tap to point." : "Tap where you want the label.";
      undo.disabled = !marks.length;
    }
    function finish(accept) {
      const value = input.value.trim();
      if (accept && !value) return;
      const at = anchor;
      anchor = null;
      controls.hidden = hint.hidden = false;
      entry.hidden = true;
      if (accept) commit([...marks, { ...at, text: value }]);
      else paint();
      text.focus({ preventScroll: true });
    }
    function paint(extra) {
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(source, 0, 0, width, height);
      for (const mark of extra ? [...marks, extra] : marks) {
        if (mark.text) label(ctx, mark, unit);
        else arrow(ctx, mark, unit);
      }
    }
    function commit(next) {
      const previous = marks;
      try {
        marks = next;
        paint();
        const picture = marks.length ? { ...encode(canvas, original), markup: { original, marks } } : original;
        if (!att.replacePicture(picture)) throw new Error();
        document.getElementById("attachmentViewerTitle").textContent = picture.name;
        select(tool);
      } catch {
        marks = previous;
        paint();
        hint.textContent = "Couldn’t apply the change. Reopen the picture and try again.";
      }
    }
    function position(event) {
      const box = canvas.getBoundingClientRect();
      return { x: clamp((event.clientX - box.left) * width / box.width, width),
        y: clamp((event.clientY - box.top) * height / box.height, height) };
    }
    function stroke({ x, y }) {
      if (Math.hypot(x - start.x, y - start.y) > unit * 0.6) return { ...start, toX: x, toY: y };
      return { x: x + (x < width / 2 ? 3 : -3) * unit, y: y + (y < height / 2 ? 2 : -2) * unit, toX: x, toY: y };
    }
    select(pan);
    paint();
    return {
      canvas, panel,
      restoreFocus() { att.trigger?.focus({ preventScroll: true }); },
      entering: () => Boolean(anchor),
      enabled: () => !anchor && tool !== pan,
      start(event) { start = position(event); },
      move(event) { if (tool === point) paint(stroke(position(event))); },
      cancel() { paint(); },
      end(event) {
        const at = position(event);
        if (tool === point) commit([...marks, stroke(at)]);
        else if (tool === text) {
          anchor = at;
          controls.hidden = hint.hidden = true;
          entry.hidden = false;
          done.disabled = true;
          input.value = "";
          paint({ ...at, text: "…" });
          input.focus();
        }
      },
    };
  }
  // The viewer may finish loading after a chat change. Neither that delay nor
  // a redraw of the tray can transfer an edit to another copy of the picture.
  function editor(item) {
    if (!item.draftPicture || !/^image\/(jpeg|png|webp)$/.test(item.mime)) return;
    const { file, key, here, limit } = item.draftPicture;
    let current = file;
    function slot() {
      if (!here() || App.composerDrafts?.current() !== key ||
          App.agentChat?.reservedFiles?.(key, { waiting: true }).includes(current)) return -1;
      return window.pendingAttachments.indexOf(current);
    }
    if (slot() < 0) return;
    return function replacePicture(picture) {
      const index = slot();
      if (index < 0 || !picture.data || picture.size > limit) return false;
      current = { ...picture };
      if (file.origin) current.origin = file.origin;
      if (file.from) current.from = file.from;
      if (file.passage) current.passage = file.passage;
      window.pendingAttachments[index] = current;
      window.renderAttachmentChips();
      item.trigger = document.getElementById("attachmentBar")?.children[index]?.querySelector(".attachment-chip-preview");
      return true;
    };
  }

  App.imageMarkup = { create, editor };
})();
