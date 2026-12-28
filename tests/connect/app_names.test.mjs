import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { appName, namesTold } from "../../connect/app_names.mjs";
import { instructions } from "../../connect/instructions.mjs";

test("the names a model hears are those on the person's screen", () => {
  const files = fs.readdirSync("app/i18n/de").filter((name) => name.startsWith("app-"));
  const shown = Object.assign({}, ...files.map((name) => JSON.parse(fs.readFileSync(`app/i18n/de/${name}`, "utf8"))));
  const pairs = namesTold("de").split("called there: ")[1].slice(0, -1).split(", ").map((pair) => pair.split(" = "));
  assert.ok(pairs.length > 3);
  for (const [name, there] of pairs) {
    assert.equal(shown[name.replace("@", "")], there.replace("@", ""));
    assert.equal(appName(name, "de"), there);
    assert.equal(appName(name, "en"), name);
  }
  assert.equal(appName("@Image", undefined), "@Image");
});

test("a chat in another language than the app keeps the names of the app", () => {
  assert.match(instructions({ profile: { language: "en" } }), /set to English: .*@Image.* also when you answer in another language/);
  assert.match(instructions({ profile: { language: "de" } }), /@Image = @Bild/);
});
