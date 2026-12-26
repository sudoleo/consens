import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const DIR = new URL("../../static/js/", import.meta.url);
const read = name => readFileSync(new URL(name, DIR), "utf8");

// A name without a picture writes the word "undefined" into the row.
it("has a picture for every name the rows of the connections ask for", () => {
  const drawn = new Set([...read("connect-scene.js").split("const ICONS = {")[1].split("\n  };")[0].matchAll(/^ {4}(\w+):/gm)].map(([, name]) => name));
  const asked = readdirSync(DIR).filter(name => name.endsWith(".js")).flatMap(name => {
    const source = read(name);
    return [/(?:scene|connectScene\??)\.icon\("(\w+)"/g, /openRow\(device, "(\w+)"/g]
      .flatMap(pattern => [...source.matchAll(pattern)].map(([, icon]) => icon));
  });
  expect(asked.length).toBeGreaterThan(10);
  expect([...new Set(asked)].filter(name => !drawn.has(name))).toEqual([]);
});
