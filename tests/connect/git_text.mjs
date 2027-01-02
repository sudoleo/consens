import { execFileSync } from "node:child_process";

// These repositories have no attributes. Only a checkout (including a merge)
// goes through Git's conversion. A file written by the test must stay exact.
export function checkoutText(folder, text) {
  const convert = execFileSync("git", ["config", "--get", "--default", "false", "core.autocrlf"], { cwd: folder, encoding: "utf8" }).trim();
  return /^(true|yes|on|1)$/i.test(convert) ? text.replaceAll("\n", "\r\n") : text;
}
