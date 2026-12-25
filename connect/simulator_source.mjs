/**
 * The text of simulator.swift, which each Mac compiles with its own Xcode
 * (xcode.mjs). In the built program it stands inside, for that is one file
 * (scripts/build_connect.mjs).
 */
import fs from "node:fs";

export const SOURCE = fs.readFileSync(new URL("./simulator.swift", import.meta.url), "utf8");
