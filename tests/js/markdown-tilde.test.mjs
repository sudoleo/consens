import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

// A tilde models write for "about" (markdown-stream.js
// ensureDoubleTildeStrike), with the real marked: only "~~words~~" strikes
// text through.
const VENDOR = ["static/vendor/marked/12.0.2/marked.min.js", "static/vendor/dompurify/3.4.17/dist/purify.min.js"];

function render(markdown) {
  const { window, document } = loadScripts([...VENDOR, "static/js/answer-shapes.js", "static/js/markdown-stream.js"]);
  const output = document.createElement("div");
  document.body.append(output);
  window.injectMarkdown(output, markdown, []);
  return output;
}

describe("A tilde in an answer", () => {
  // Max' answer from 2026-12-09: from "~80 Mrd." to "~2,09" all was struck
  // through, and the bold around the second figure stood as stars.
  it("says about and strikes nothing through", () => {
    const output = render("Bei 35 Mrd. Umsatz heißt das: ~80 Mrd. $ Bruttokosten. "
      + "Für jeden Dollar Umsatz geben sie also **~2,09 $** aus. Linear: 130 ÷ 40 = ~3 Jahre.");
    expect(output.querySelector("del, s")).toBeNull();
    expect(output.querySelector("strong").textContent).toBe("~2,09 $");
    expect(output.textContent.trim()).toBe("Bei 35 Mrd. Umsatz heißt das: ~80 Mrd. $ Bruttokosten. "
      + "Für jeden Dollar Umsatz geben sie also ~2,09 $ aus. Linear: 130 ÷ 40 = ~3 Jahre.");
  });

  it("strikes through between two tildes on each side, with the marks inside", () => {
    const output = render("Das ist ~~**falsch**, ~3 Jahre~~ richtig, ~~~ keine Linie.");
    const struck = output.querySelectorAll("del");
    expect(struck).toHaveLength(1);
    expect(struck[0].innerHTML).toBe("<strong>falsch</strong>, ~3 Jahre");
    expect(output.textContent.trim()).toBe("Das ist falsch, ~3 Jahre richtig, ~~~ keine Linie.");
  });
});
