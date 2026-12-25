/**
 * Puts app/services/workspace_vm/changes/main.mjs and what it takes from
 * connect/ into the one file the server sends into the workspace
 * (app/services/agent_changes.py).
 *
 *   node scripts/build_workspace.mjs            build
 *   node scripts/build_workspace.mjs --check    fail when the file does not match its sources
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = path.join(ROOT, "app", "services", "workspace_vm", "changes");
const OUT = path.join(DIR, "bundle.mjs");

const { outputFiles } = await build({
  entryPoints: [path.join(DIR, "main.mjs")], bundle: true, write: false, platform: "node", format: "esm", target: "node22",
  legalComments: "none", charset: "ascii", minifySyntax: true, minifyWhitespace: true, treeShaking: true, absWorkingDir: ROOT, logLevel: "warning",
  // The worker that connect/ makes of its own file has no place in the workspace.
  define: { "import.meta.url": "undefined" },
});
const bytes = Buffer.from(outputFiles[0].contents);
if (process.argv.includes("--check")) {
  if (!fs.existsSync(OUT) || !fs.readFileSync(OUT).equals(bytes)) {
    console.error("app/services/workspace_vm/changes/bundle.mjs does not match its sources. Run: npm run build");
    process.exitCode = 1;
  }
} else {
  fs.writeFileSync(OUT, bytes);
  console.log(`workspace changes, ${Math.round(bytes.length / 1024)} kB`);
}
