/** Run only on a verified release or a local test build, with a disposable home and no service. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { main } = await import(pathToFileURL(process.argv[2]));
const home = process.env.CONSENS_HOME, key = "ab".repeat(12);
const base = "http://127.0.0.1:1";
globalThis.fetch = async url => {
  if (url === base + "/connect/pair/inspect") return Response.json({ account: "test@example.com" });
  if (url === base + "/connect/pair") return Response.json({ device_id: "one", account_key: key, token: "cns_dev_" + "a".repeat(43) });
  throw new Error("unexpected request");
};
const input = ["yes", ""];
const result = await main(["pair", "K7QXM-3PRTA", "--base", base, "--home", home, "--no-service"], {
  print: () => {}, ask: async () => input.shift() ?? null,
});
assert.equal(result, 0, "could not pair in the release check");
assert.equal(input.length, 0, "missing access question");
const { most } = JSON.parse(fs.readFileSync(path.join(home, "accounts", key, "access.json")));
assert.equal(most, "own", "Enter must grant only New folder");
