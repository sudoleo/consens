import { readFileSync } from "node:fs";
import path from "node:path";

import { expect, it } from "vitest";

import { ROOT } from "./helpers/appWindow.mjs";

// Where the browser blocks storage, touching localStorage throws. firebase.js
// (an ES module with Firebase imports, so cut out here) does that while it
// loads: uncaught, "Log in" did nothing and said nothing.
const FIREBASE = readFileSync(path.join(ROOT, "static/firebase.js"), "utf8");

it("firebase.js forgets old provider keys without a storage to forget them from", () => {
  const start = FIREBASE.indexOf("const LEGACY_PROVIDER_KEY_STORAGE");
  const end = FIREBASE.indexOf("function clearAuthenticatedUiState");
  const blocked = { removeItem() { throw new Error("SecurityError"); } };
  const field = { value: "sk-old" };
  const run = Function("localStorage", "document", `${FIREBASE.slice(start, end)}; return clearLocalProviderKeys;`);
  const clear = run(blocked, { getElementById: () => field });
  clear();
  // The key typed on this page still goes.
  expect(field.value).toBe("");
});
