import { webcrypto } from "node:crypto";
import { expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";
import { database } from "./helpers/indexedDb.mjs";

function page(indexedDB) {
  return loadScripts(["static/js/connect-key.js"], {
    before: window => {
      Object.defineProperty(window, "crypto", { configurable: true, value: webcrypto });
      Object.defineProperty(window, "indexedDB", { configurable: true, value: indexedDB });
    },
  }).window.App.connectKey;
}

it("makes one key per account and finds it again on the next page", async () => {
  const kept = database();
  const first = await page(kept).of("owner");
  const again = await page(kept).of("owner");
  expect(first.lasting).toBe(true);
  expect(again.id).toBe(first.id);
  expect((await page(kept).of("other")).id).not.toBe(first.id);
});

it("works with a key for this page alone when the browser refuses to keep one", async () => {
  const kept = database({ refuses: "put" });
  const key = await page(kept).of("owner");
  expect(key.privateKey).toBeTruthy();
  expect(key.lasting).toBe(false);
  expect(kept.records.size).toBe(0);
});
