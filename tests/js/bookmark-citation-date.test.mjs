import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { loadScripts, ROOT } from "./helpers/appWindow.mjs";

// Copy citation of a reopened Consensus chat (consensus-actions.js) names the
// day of the answer. The bookmark carries only its `timestamp`: the citation
// read fields it never has and always named today.
const FIREBASE = readFileSync(path.join(ROOT, "static/firebase.js"), "utf8");

function citationDate() {
  const { window } = loadScripts(["static/js/chat-list.js"]);
  const from = FIREBASE.indexOf("function bookmarkCitationDate(");
  const source = FIREBASE.slice(from, FIREBASE.indexOf("function bookmarkMeta(", from));
  return Function("window", `${source}; return bookmarkCitationDate;`)(window);
}

describe("the citation date of a saved chat", () => {
  it("is the day the chat was saved, as the server sends its timestamp", () => {
    const date = citationDate();
    expect(date({ timestamp: "2026-03-14T09:30:00+00:00" })).toBe("2026-03-14T09:30:00.000Z");
    expect(date({ timestamp: { seconds: 1773480600, nanoseconds: 0 } })).toBe("2026-03-14T09:30:00.000Z");
  });

  it("is today without a timestamp", () => {
    const date = citationDate();
    const before = Date.now();
    const dates = [date({}), date({ timestamp: "not a date" })].map(Date.parse);
    const after = Date.now();
    for (const value of dates) {
      expect(value).toBeGreaterThanOrEqual(before);
      expect(value).toBeLessThanOrEqual(after);
    }
  });
});
