/**
 * What a site's icon says of itself (static/js/site-icons.js, source-pill.css):
 * only a mark that would vanish on the page's surface is named.
 */
import { describe, expect, it, vi } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

const SIDE = 24, ALL = SIDE * SIDE;
// `parts`: how many pixels of which colour; the rest is empty.
function pixels(...parts) {
  const data = new Uint8ClampedArray(ALL * 4);
  let at = 0;
  for (const [count, ...rgb] of parts) for (let one = 0; one < count; one += 1, at += 4) data.set([...rgb, 255], at);
  return data;
}
function boot(data, src = "/api/topics/favicon?d=a.test") {
  const drawn = vi.fn();
  const { document, window } = loadScripts(["static/js/site-icons.js"], {
    body: "<main></main>",
    before(win) {
      win.HTMLCanvasElement.prototype.getContext = () => ({ drawImage: drawn, getImageData: () => ({ data }) });
    },
  });
  const show = (path = src) => {
    const img = document.createElement("img");
    img.setAttribute("src", path);
    document.querySelector("main").append(img);
    img.dispatchEvent(new window.Event("load"));
    return img;
  };
  return { show, drawn };
}

describe("site icons", () => {
  it("names a black mark and a white one without a ground of their own", () => {
    expect(boot(pixels([200, 10, 10, 10])).show().dataset.mark).toBe("dark");
    expect(boot(pixels([200, 255, 255, 255])).show().dataset.mark).toBe("light");
  });

  it("leaves everything else as the site drew it", () => {
    const left = { "a tile with a white mark": pixels([ALL - 80, 10, 10, 10], [80, 245, 245, 245]), "a black tile": pixels([ALL, 10, 10, 10]),
      "a black disc with a white letter": pixels([350, 0, 0, 0], [60, 255, 255, 255]), "a coloured mark": pixels([200, 40, 90, 200]), nothing: pixels() };
    for (const [name, data] of Object.entries(left)) expect(boot(data).show().dataset.mark, name).toBe(undefined);
  });

  it("reads an icon once, and no other picture of the page", () => {
    const { show, drawn } = boot(pixels([200, 10, 10, 10]));
    show();
    expect(show().dataset.mark).toBe("dark");
    expect(drawn).toHaveBeenCalledTimes(1);
    expect(show("/static/a.png").dataset.mark).toBe(undefined);
    expect(drawn).toHaveBeenCalledTimes(1);
  });
});
