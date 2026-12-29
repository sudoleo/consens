// Decoding with <img> would need a blob: URL that the page's img-src forbids.
(function () {
  "use strict";
  // Gleiche Werte wie in app/services/llm/attachments.py.
  const IMAGE_MAX_EDGE = 1568;
  const IMAGE_TARGET_BYTES = 900000;
  const IMAGE_JPEG_QUALITY = 0.82;

  // null keeps the original, including the sharp edges of small screenshots.
  async function shrink(file, name) {
    const canvas = document.createElement("canvas");
    if (typeof canvas.toBlob !== "function") return null;
    try {
      const bitmap = await window.createImageBitmap(file);
      try {
        const longest = Math.max(bitmap.width, bitmap.height);
        if (!longest || (longest <= IMAGE_MAX_EDGE && file.size <= IMAGE_TARGET_BYTES)) return null;
        const ratio = Math.min(1, IMAGE_MAX_EDGE / longest);
        canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
        canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        // A transparent logo would otherwise turn black in JPEG.
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      } finally {
        // A decoded 24 MP photo can hold 100 MB while the JPEG is encoded.
        bitmap.close();
      }
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", IMAGE_JPEG_QUALITY));
      if (!blob || blob.size >= file.size || blob.type !== "image/jpeg") return null;
      return { blob, mime: blob.type, name: name.replace(/\.[^./]+$/, "") + ".jpg" };
    } catch {
      return null;
    }
  }

  // A single camera photo can occupy most of WebKit's decoding budget.
  // Keep the other originals compressed until its bitmap has been released.
  let reading = Promise.resolve();
  function shrinkOnPhone(file, name) {
    const next = reading.then(() => shrink(file, name));
    reading = next.then(() => {}, () => {});
    return next;
  }
  window.App.attachmentImage = Object.freeze({ shrink: window.App.native?.can?.("pick-files") ? shrinkOnPhone : shrink });
})();
