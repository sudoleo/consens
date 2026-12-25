import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ROOT } from "./helpers/appWindow.mjs";

describe("what a saved chat says of itself", () => {
  it("preserves server metadata and never invents a consensus from truthy strings", () => {
    const source = readFileSync(path.join(ROOT, "static/firebase.js"), "utf8");
    const helper = source.slice(source.indexOf("function bookmarkMeta("), source.indexOf("function upsertBookmarkMeta("));
    const meta = Function("window", "bookmarkDisplayQuestion", "bookmarkDisplayTitle", `${helper}; return bookmarkMeta;`)({}, b => b.query, b => b.title);
    expect(meta({ id: "saved", has_consensus: true }).has_consensus).toBe(true);
    expect(meta({ id: "compare", has_consensus: false }).has_consensus).toBe(false);
    expect(meta({ id: "bad", has_consensus: "true" }).has_consensus).toBe(false);
    expect(meta({ id: "full", responses: { consensus: "Saved answer" } }).has_consensus).toBe(true);
    expect(meta({ id: "empty", responses: {}, has_consensus: true }).has_consensus).toBe(false);
  });
});
