/** Which folders a game engine or a toolchain fills by itself. */
import assert from "node:assert/strict";
import test from "node:test";

import { made } from "../../connect/engines.mjs";

test("a folder counts only beside the project it belongs to", () => {
  const unity = made(["Assets", "ProjectSettings", "Library", "Game.csproj"]);
  assert.ok(unity.again.has("Library") && unity.again.has("Temp") && unity.any("Builds"));
  assert.ok(!unity.again.has("Builds"), "a finished build is not made again by itself");
  for (const [marker, name] of [["Game.uproject", "Intermediate"], ["project.godot", ".godot"], ["App.xcodeproj", "DerivedData"], ["Package.swift", ".build"], ["build.gradle.kts", ".gradle"], ["pubspec.yaml", ".dart_tool"], ["Cargo.toml", "target"], ["a.csproj", "obj"]]) {
    assert.ok(made([marker]).again.has(name), marker);
    assert.ok(!made([name]).any(name), name);
  }
  assert.ok(!made(["Assets", "Library"]).any("Library"), "the folder of a person's own");
});
