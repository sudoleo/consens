import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { loadScripts, ROOT } from "./helpers/appWindow.mjs";

const source = readFileSync(path.join(ROOT, "static/firebase.js"), "utf8");
const code = "x".repeat(43);
const now = Math.floor(Date.now() / 1000);

function boot(suffix) {
  const { window: w } = loadScripts(["static/js/app-bootstrap.js"], { before(w) {
    w.history.replaceState(null, "", "/app?lang=de" + suffix);
  } });
  const replace = vi.fn();
  const fake = { App: w.App, history: w.history, location: { href: w.location.href, replace,
    reload: () => replace(w.location.href.slice(w.location.origin.length)) } };
  const resume = w.Function("window", "auth", source.slice(source.indexOf("async function continueSignedIn()"),
    source.indexOf("// --- Elements")) + ";return continueSignedIn;")(fake, {});
  return { w, replace, resume };
}

it.each(["#connect", "&connect=desktop", "#connect=" + now, "#signin=" + code + "&connect=" + now])(
  "continues only setup after login from %s", async suffix => {
    const { w, replace, resume } = boot(suffix);
    if (suffix.includes("signin")) {
      expect(w.location.hash).toBe("");
      expect(w.App.takeSignInCode()).toBe(code);
      expect(w.App.takeSignInCode()).toBe("");
    }
    await resume();
    expect(replace).toHaveBeenCalledWith("/app?lang=de#connect");
  });

it.each(["#connect=" + (now + 90), "#connect=" + (now - 601), "#connect=//example.test", "#q=private",
  "&connect=desktop&port=80", "&connect=desktop&connect=desktop", "#signin=" + code + "&connect=0"])(
  "discards unrelated, forged and stale goals %s", async suffix => {
    const { replace, resume } = boot(suffix);
    await resume();
    expect(replace).toHaveBeenCalledWith("/app?lang=de");
  });
