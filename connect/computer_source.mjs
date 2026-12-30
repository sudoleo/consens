/**
 * The texts of the two small programs that see and use this computer
 * (computer.mjs). In the built program they stand inside, for that is one file
 * (scripts/build_connect.mjs).
 */
import fs from "node:fs";

export const MAC = fs.readFileSync(new URL("./computer_mac.js", import.meta.url), "utf8");
export const WINDOWS = fs.readFileSync(new URL("./computer_windows.cs", import.meta.url), "utf8");
