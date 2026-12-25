// The icon of a site (source-pill.css) stands on the page's own surface, with
// no plate behind it: a plate shows around a dark icon as a ring. What would
// vanish there, a mark all in black or all in white without a ground of its
// own, says so here and takes the page's ink instead: img[data-mark].
// In the app and on public pages; one listener, whoever creates the image.
(function () {
  "use strict";
  const SIZE = 24;
  const known = new Map();

  function markOf(img) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return "";
    context.drawImage(img, 0, 0, SIZE, SIZE);
    const { data } = context.getImageData(0, 0, SIZE, SIZE);
    let seen = 0, dark = 0, light = 0;
    for (let at = 0; at < data.length; at += 4) {
      if (data[at + 3] < 128) continue;
      const luma = 0.2126 * data[at] + 0.7152 * data[at + 1] + 0.0722 * data[at + 2];
      seen += 1;
      if (luma < 64) dark += 1;
      else if (luma > 224) light += 1;
    }
    // Filled to the edge it is a tile, and a tile of one tone has nothing to lose.
    if (!seen || seen > SIZE * SIZE * 0.97) return "";
    return dark > seen * 0.97 ? "dark" : light > seen * 0.97 ? "light" : "";
  }

  function read(img) {
    const src = img.getAttribute("src") || "";
    if (!src.startsWith("/api/topics/favicon")) { delete img.dataset.mark; return; }
    if (!known.has(src)) {
      try { known.set(src, markOf(img)); } catch (_) { return; }
    }
    const mark = known.get(src);
    if (mark) img.dataset.mark = mark;
    else delete img.dataset.mark;
  }

  // A load event does not bubble; on its way down it passes here.
  document.addEventListener("load", event => { if (event.target instanceof HTMLImageElement) read(event.target); }, true);
  for (const img of document.images) if (img.complete && img.naturalWidth) read(img);
})();
