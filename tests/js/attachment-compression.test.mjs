/**
 * Ein Anhang geht an bis zu sechs Familien GLEICHZEITIG raus, base64 legt ein
 * Drittel obendrauf: ein 4-MB-Foto ist ein 32-MB-Ausgang plus Bildtokens in
 * jedem der sechs Prompts. Deshalb verkleinert der Client jedes grosse Bild,
 * BEVOR es kodiert wird -- und nur was der Composer wirklich verschickt, steht
 * anschliessend im Chip.
 *
 * Getestet wird der echte Weg (Dateifeld -> addFiles -> pendingAttachments)
 * gegen gestellte Browser-Bausteine: jsdom hat weder Bilddekoder noch Canvas.
 *
 * Dekodiert wird mit createImageBitmap. Ein <img> laedt die Datei ueber eine
 * blob:-URL, die die CSP (img-src) blockt: jede Verkleinerung scheiterte
 * still. jsdom kennt keine CSP, deshalb darf der Test hier gar keine
 * Objekt-URL sehen.
 */

import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const BODY = `
<div class="chat-input-container">
  <div id="attachmentBar" data-max-files="5" class="attachment-bar" hidden></div>
  <textarea id="questionInput"></textarea>
  <button id="attachTrigger"></button>
  <div id="attachMenu" hidden><button id="attachUploadOption"></button></div>
  <input id="attachFileInput" type="file">
</div>
<label class="switch attach-menu-switch"><input type="checkbox" id="reasoningToggle"></label>
`;

// Groesse der Blobs, die das gestellte Canvas ausspuckt: ein verkleinertes
// Bild ist immer ein Bruchteil des Originals.
const ENCODED_BYTES = 140 * 1024;

function boot({ withCanvas = true, withBitmap = true, decodes = true, native = false } = {}) {
  const alerts = [];
  const drawn = [];
  const objectUrls = [];
  const closed = [];

  const harness = loadScripts(
    ["static/js/app-state.js", "static/js/app-core.js", "static/js/attachments.js", "static/js/attachment-image.js"],
    {
      body: BODY,
      before(window) {
        window.matchMedia = () => ({
          matches: false,
          addEventListener() {}, removeEventListener() {},
          addListener() {}, removeListener() {}
        });
        // A refused file is said at the composer (App.composerNotice), never
        // in a browser window: alert() would fail this test.
        window.alert = () => { throw new Error("alert() is not used for attachments"); };
        window.App = { composerNotice: { show: (message) => alerts.push(String(message)), clear() {} } };
        if (native) window.App.native = { can: key => key === "pick-files" };
        window.URL.createObjectURL = (blob) => {
          objectUrls.push(blob);
          return "blob:image";
        };
        window.URL.revokeObjectURL = () => {};

        // Ein Bild, dessen Masse der Test vorgibt. jsdom dekodiert nichts,
        // also liefert der Stub die Bitmap selbst.
        if (withBitmap) {
          window.createImageBitmap = (source) => {
            if (!decodes) return Promise.reject(new window.DOMException("The source image could not be decoded.", "InvalidStateError"));
            return Promise.resolve({
              width: window.__imageSize[0],
              height: window.__imageSize[1],
              source,
              close() { closed.push(source.name); }
            });
          };
        } else {
          delete window.createImageBitmap;
        }
        window.__imageSize = [0, 0];

        const createElement = window.document.createElement.bind(window.document);
        window.document.createElement = (tag) => {
          if (String(tag).toLowerCase() !== "canvas") return createElement(tag);
          const canvas = { width: 0, height: 0 };
          canvas.getContext = () => ({
            fillStyle: "",
            fillRect() {},
            drawImage(image) { drawn.push([canvas.width, canvas.height, image.source && image.source.name]); }
          });
          if (withCanvas) {
            canvas.toBlob = (callback, type) => {
              callback(new window.Blob([new Uint8Array(ENCODED_BYTES)], { type }));
            };
          }
          return canvas;
        };
      }
    }
  );

  // Files need an account (every tier).
  harness.window.auth = { currentUser: { uid: "u1" } };
  harness.alerts = alerts;
  harness.drawn = drawn;
  harness.objectUrls = objectUrls;
  harness.closed = closed;
  return harness;
}

// Eine Datei mit vorgegebener Groesse, ohne sie wirklich zu belegen: geprueft
// wird `size`, gelesen werden nur die paar echten Bytes.
function fakeFile(window, name, type, size) {
  const file = new window.File([new Uint8Array(8)], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

async function pick(harness, file, imageSize) {
  const { window, document } = harness;
  window.__imageSize = imageSize || [0, 0];
  const input = document.getElementById("attachFileInput");
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new window.Event("change"));
  await vi.waitFor(() => expect(window.App.attachments.isImporting()).toBe(false));
  return window.pendingAttachments;
}

describe("client-side image compression", () => {
  it("uses the picker bytes only for the unmodified file", async () => {
    const harness = boot({ native: true });
    const { window } = harness;
    const file = fakeFile(window, "probe.txt", "text/plain", 8);
    window.App.native.pickedData = input => input === file ? "YWJjZA==" : undefined;
    const read = vi.spyOn(window.FileReader.prototype, "readAsDataURL");
    const attachments = await pick(harness, file);
    expect(attachments[0].data).toBe("YWJjZA==");
    expect(read).not.toHaveBeenCalled();
    const photo = fakeFile(window, "photo.png", "image/png", 4000000);
    window.App.native.pickedData = input => input === photo ? "original" : undefined;
    const next = await pick(harness, photo, [4032, 3024]);
    expect(next.at(-1).data).not.toBe("original");
    expect(read).toHaveBeenCalledOnce();
  });

  it.each([true, false])("releases the previous camera bitmap before decoding the next (native %s)", async native => {
    const { window, closed } = boot({ native });
    const decode = window.createImageBitmap;
    window.__imageSize = [4032, 3024];
    const at = [];
    window.createImageBitmap = file => { at.push(closed.length); return decode(file); };
    const files = ["a.png", "b.png", "c.png", "d.png", "e.png"].map(name => fakeFile(window, name, "image/png", 4000000));
    await Promise.all(files.map(file => window.App.attachmentImage.shrink(file, file.name)));
    expect(at).toEqual([0, 1, 2, 3, 4]);
    expect(closed).toEqual(files.map(file => file.name));
  });

  it("keeps the existing thumbnail and focused button while another file loads and indexes removal after a deletion", async () => {
    const harness = boot();
    const { window, document } = harness;
    await pick(harness, fakeFile(window, "first.png", "image/png", 100), [64, 64]);
    const image = document.querySelector("#attachmentBar img");
    const remove = document.querySelector("#attachmentBar .attachment-chip-remove");
    remove.focus();
    const pending = Promise.withResolvers();
    window.App.attachmentImage = { shrink: () => pending.promise };
    const loaded = pick(harness, fakeFile(window, "second.png", "image/png", 100));
    expect(document.querySelector("#attachmentBar .is-loading .attachment-chip-preview")).not.toBeNull();
    expect(document.querySelector("#attachmentBar img")).toBe(image);
    pending.resolve(null);
    await loaded;
    expect(document.querySelector("#attachmentBar img")).toBe(image);
    expect(image).not.toBeNull();
    expect(document.activeElement).toBe(remove);
    const second = document.querySelectorAll("#attachmentBar .attachment-chip-remove")[1];
    remove.click();
    expect(document.activeElement).toBe(second);
    second.click();
    expect(window.pendingAttachments).toHaveLength(0);
  });

  it("keeps the import with its draft while the image module loads", async () => {
    const harness = boot();
    const { App } = harness.window;
    const pending = Promise.withResolvers();
    App.attachmentImage = { shrink: () => pending.promise };
    const picked = pick(harness, fakeFile(harness.window, "first.png", "image/png", 100));
    expect(App.attachments.isImporting()).toBe(true);
    const original = App.attachments.exchange(null);
    expect(App.attachments.isImporting()).toBe(false);
    expect(original.files).toMatchObject([{ name: "Image 1 - first.png", loading: true }]);
    pending.resolve(null);
    // The slot already exists. Only the bytes prove the old draft finished reading.
    await vi.waitFor(() => expect(original.files[0]?.data).toBe("AAAAAAAAAAA="));
    expect(await picked).toHaveLength(0);
    App.attachments.exchange(original);
    expect(harness.window.pendingAttachments[0].name).toBe("Image 1 - first.png");
    expect(App.attachments.isImporting()).toBe(false);
  });

  it("releases a slot on loader failure without attaching the original, then accepts a retry", async () => {
    const harness = boot();
    const { App } = harness.window;
    const image = App.attachmentImage;
    App.attachmentImage = { shrink: async () => undefined };
    const file = fakeFile(harness.window, "photo.png", "image/png", 4 * 1024 * 1024);
    expect(await pick(harness, file)).toEqual([]);
    expect(App.attachments.isImporting()).toBe(false);
    App.attachmentImage = image;
    expect((await pick(harness, file, [3000, 2000]))[0].name).toBe("Image 1.jpg");
  });

  it("reads a document without loading the image module", async () => {
    const harness = boot();
    const shrink = vi.fn();
    harness.window.App.attachmentImage = { shrink };
    const attachments = await pick(harness, fakeFile(harness.window, "readme.txt", "text/plain", 10));
    expect(attachments[0].name).toBe("readme.txt");
    expect(shrink).not.toHaveBeenCalled();
  });

  it("shrinks an oversized photo before it is encoded", async () => {
    const harness = boot();
    const attachments = await pick(
      harness,
      fakeFile(harness.window, "photo.png", "image/png", 15 * 1024 * 1024),
      [3000, 2000]
    );

    expect(attachments).toHaveLength(1);
    expect(attachments[0].mime).toBe("image/jpeg");
    // Der Name darf keinen Typ mehr behaupten, den die Datei nicht mehr hat.
    expect(attachments[0].name).toBe("Image 1.jpg");
    expect(attachments[0].size).toBe(ENCODED_BYTES);
    // Laengste Kante auf 1568, Seitenverhaeltnis erhalten; gemalt wird die
    // Bitmap der gewaehlten Datei.
    expect(harness.drawn).toEqual([[1568, 1045, "photo.png"]]);
  });

  it("decodes without a blob: URL, which the app's CSP blocks for images", async () => {
    const harness = boot();
    await pick(harness, fakeFile(harness.window, "photo.jpg", "image/jpeg", 4 * 1024 * 1024), [4000, 3000]);

    expect(harness.drawn).toHaveLength(1);
    expect(harness.objectUrls).toEqual([]);
    // Die dekodierte Bitmap wird freigegeben, sobald sie gemalt ist.
    expect(harness.closed).toEqual(["photo.jpg"]);
  });

  it("attaches the original when the browser cannot decode the image", async () => {
    const harness = boot({ decodes: false });
    const attachments = await pick(
      harness,
      fakeFile(harness.window, "photo.webp", "image/webp", 4 * 1024 * 1024),
      [3000, 2000]
    );

    expect(attachments).toHaveLength(1);
    expect(attachments[0].mime).toBe("image/webp");
    expect(attachments[0].name).toBe("Image 1.webp");
    expect(harness.alerts).toEqual([]);
  });

  it("attaches the original in a browser without createImageBitmap", async () => {
    const harness = boot({ withBitmap: false });
    const attachments = await pick(
      harness,
      fakeFile(harness.window, "photo.png", "image/png", 4 * 1024 * 1024),
      [3000, 2000]
    );

    expect(attachments).toHaveLength(1);
    expect(attachments[0].mime).toBe("image/png");
    expect(harness.drawn).toEqual([]);
    expect(harness.alerts).toEqual([]);
  });

  it("leaves a small screenshot untouched", async () => {
    const harness = boot();
    const attachments = await pick(
      harness,
      fakeFile(harness.window, "screenshot.png", "image/png", 20 * 1024),
      [400, 300]
    );

    expect(attachments).toHaveLength(1);
    expect(attachments[0].mime).toBe("image/png");
    expect(attachments[0].name).toBe("Image 1 - screenshot.png");
    expect(harness.drawn).toEqual([]);
    expect(harness.closed).toEqual(["screenshot.png"]);
  });

  it("still attaches the file when the browser has no canvas", async () => {
    const harness = boot({ withCanvas: false });
    const attachments = await pick(
      harness,
      fakeFile(harness.window, "photo.png", "image/png", 4 * 1024 * 1024),
      [3000, 2000]
    );

    expect(attachments).toHaveLength(1);
    expect(attachments[0].mime).toBe("image/png");
    expect(harness.alerts).toEqual([]);
  });

  it.each([{ decodes: false }, { withBitmap: false }, { withCanvas: false }])(
    "frees the slot when the original exceeds the upload limit and compression fails (%o)", async options => {
      const harness = boot(options);
      const file = size => fakeFile(harness.window, "photo.png", "image/png", size);
      const limit = 5 * 1024 * 1024;
      expect(await pick(harness, file(limit + 1), [4000, 3000])).toEqual([]);
      expect(harness.alerts.at(-1)).toContain("photo.png");
      expect(harness.alerts.at(-1)).toContain("5 MB per file");
      expect(await pick(harness, file(limit), [4000, 3000])).toHaveLength(1);
    });

  it("refuses an image far above the input limit", async () => {
    const harness = boot();
    const attachments = await pick(
      harness,
      fakeFile(harness.window, "raw.png", "image/png", 16 * 1024 * 1024),
      [6000, 4000]
    );

    expect(attachments).toHaveLength(0);
    expect(harness.alerts.join(" ")).toContain("15 MB per file");
  });

  it("keeps the tighter limit for files that cannot be shrunk", async () => {
    const harness = boot();
    const attachments = await pick(
      harness,
      fakeFile(harness.window, "report.pdf", "application/pdf", 6 * 1024 * 1024)
    );

    expect(attachments).toHaveLength(0);
    expect(harness.alerts.join(" ")).toContain("5 MB per file");
  });
});
