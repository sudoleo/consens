import v8 from "node:v8";
import vm from "node:vm";

import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

function collectGarbage() {
  v8.setFlagsFromString("--expose-gc");
  const collect = vm.runInNewContext("gc");
  v8.setFlagsFromString("--no-expose-gc");
  collect();
}

describe("loadScripts", () => {
  // A helper that kept nothing of what it compiled would not fail this test:
  // Node before 18.20 reads freed memory at the import and ends the worker
  // there most times ("Worker exited unexpectedly").
  it("has a script's import() refused whenever it is asked, also after a garbage collection", async () => {
    const { window } = loadScripts(["static/js/diagram-render.js"]);
    collectGarbage();
    const drawing = window.ConsensusDiagram.request("flowchart LR\n  A --> B");
    await drawing.done;
    expect(drawing.outcome).toBe("load");
  });
});
