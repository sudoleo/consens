/**
 * What a public page keeps of an address (static/js/link-credentials.js), by the
 * same cases as the server (tests/test_link_credentials.py).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const { window } = loadScripts(["static/js/link-credentials.js"], { before(win) { win.App = {}; } });
const { strip, address } = window.App.linkCredentials;
const cases = JSON.parse(readFileSync("tests/fixtures/link_credentials.json", "utf8"));

describe("sign-in details in an address", () => {
  it.each(cases.texts)("in a text: %s", (given, kept) => {
    expect(strip(given)).toBe(kept);
    expect(strip(kept)).toBe(kept);
  });
  it.each(cases.addresses)("on its own: %s", (given, kept) => expect(address(given)).toBe(kept));
  it("leave the sign the caller asks for", () => {
    expect(strip("[Sign in](https://app.example/#token=abc123)", "|…")).toBe("Sign in |…");
  });
  it.each(["#", "[", "](", "a://", "%23", "#a=", "x@"])("a long run of %s is read at once", part => {
    const start = performance.now();
    strip(part.repeat(100000 / part.length));
    expect(performance.now() - start).toBeLessThan(1500);
  });
});
