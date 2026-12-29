#!/usr/bin/env node
/**
 * Frontend build for the classic-script app in static/.
 *
 * Reads the load order from static/js/bundles.json, concatenates each group,
 * minifies it, and writes content-hashed files to static/dist/ plus a manifest
 * that app/core/assets.py renders the tags from.
 *
 * Concatenation -- not module bundling -- is deliberate. These files share one
 * global scope and talk to each other through ~85 window.* contracts; wrapping
 * them in module scopes would silently break every implicit global. Joining
 * them in the documented order reproduces exactly what the browser does today
 * with separate <script> tags.
 *
 * Usage:
 *   node scripts/build_frontend.mjs           build into static/dist
 *   node scripts/build_frontend.mjs --check   verify dist matches the sources
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as esbuild from "esbuild";
import { vendorFrontend } from "./vendor_frontend.mjs";
import { previousAssets, publishBuild } from "./frontend-output.mjs";
import { splitStyles } from "./frontend-styles.mjs";
import {
  concatenationLayout,
  normalizeBundleMap,
  remapConcatenated,
  serializeMap,
} from "./frontend-sourcemaps.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "static", "dist");
const BUNDLES = path.join(ROOT, "static", "js", "bundles.json");
const MANIFEST = path.join(DIST, "manifest.json");
const BUILD_SCRIPT = "scripts/build_frontend.mjs";

const CHECK_ONLY = process.argv.includes("--check");

const TARGET = "es2020";

function hash(content) {
  return createHash("sha256").update(content).digest("hex").slice(0, 12);
}

function entryPath(entry) {
  return typeof entry === "string" ? entry : entry.file;
}

async function read(relative) {
  const absolute = path.join(ROOT, relative);
  if (!existsSync(absolute)) {
    throw new Error(`bundles.json lists a file that does not exist: ${relative}`);
  }
  return fs.readFile(absolute, "utf8");
}

async function readBytes(relative) {
  const absolute = path.join(ROOT, relative);
  if (!existsSync(absolute)) {
    throw new Error(`build input does not exist: ${relative}`);
  }
  return fs.readFile(absolute);
}

/**
 * Concatenate classic scripts.
 *
 * The `;` between files is an ASI guard: a file ending without a semicolon
 * followed by one starting with `(` or `[` would otherwise be parsed as a call
 * or index expression across the seam.
 */
async function buildClassicGroup(group) {
  const parts = [];
  const files = [];
  for (const entry of group.files) {
    const relative = entryPath(entry);
    const content = await read(relative);
    files.push({ file: relative, content });
    parts.push(`/* ${relative} */\n${content}\n;`);
  }
  const source = parts.join("\n");

  // No `format` and no `bundle`: esbuild then treats the input as a classic
  // script and leaves top-level names alone, which is what keeps the window.*
  // contracts working. The app uses those names and explicit properties.
  // Restoring each local callback's Function.name would run defineProperty
  // even for callbacks created on each turn or animation frame.
  const result = await esbuild.transform(source, {
    minify: true,
    keepNames: group.name !== "app",
    charset: "utf8",
    target: TARGET,
    legalComments: "none",
    // External map without a sourceMappingURL comment (see
    // frontend-sourcemaps.mjs); rewritten from the concatenation onto the
    // real files, so an alert can name static/js/<file>.js:<line>.
    sourcemap: "external",
    sourcefile: `${group.name}.concat.js`,
    sourcesContent: false,
  });
  return {
    code: result.code,
    map: (file) => remapConcatenated(JSON.parse(result.map), concatenationLayout(files), file),
    inputs: group.files.map(entryPath),
  };
}

/**
 * Bundle an ES module entry (firebase.js, demo.js).
 *
 * CDN imports stay external -- the Firebase SDK must keep coming from gstatic.
 * Root-absolute /static/... specifiers are resolved against the project root,
 * which is how the browser reads them but not how node/esbuild would.
 */
const staticResolver = {
  name: "static-root",
  setup(build) {
    build.onResolve({ filter: /^https?:\/\// }, (args) => ({
      path: args.path,
      external: true,
    }));
    build.onResolve({ filter: /^\/static\// }, (args) => ({
      path: path.join(ROOT, args.path.split("?")[0]),
    }));
  },
};

async function buildModuleGroup(group) {
  const result = await esbuild.build({
    absWorkingDir: ROOT,
    entryPoints: [group.entry],
    bundle: true,
    write: false,
    // Only anchors the map's relative source paths; nothing is written and
    // the published name carries the content hash.
    outfile: path.join(DIST, `${group.name}.js`),
    sourcemap: "external",
    sourcesContent: false,
    format: "esm",
    minify: true,
    // The ES modules expose explicit window properties. No caller relies on
    // their internal function names, and the external SDK is not transformed.
    charset: "utf8",
    target: TARGET,
    legalComments: "none",
    metafile: true,
    plugins: [staticResolver],
  });
  const code = result.outputFiles.find((file) => file.path.endsWith(".js"));
  const map = result.outputFiles.find((file) => file.path.endsWith(".js.map"));
  return {
    code: code.text,
    map: (file) => normalizeBundleMap(JSON.parse(map.text), "static/dist", file),
    // External CDN modules are absent from the metafile. Normalize the local
    // paths so Python can recompute this exact input set on every platform.
    inputs: Object.keys(result.metafile.inputs).map((input) =>
      path.relative(ROOT, path.resolve(ROOT, input)).replace(/\\/g, "/")
    ),
  };
}

/**
 * Inline the @import chain of style.css in cascade order.
 *
 * esbuild's own CSS bundler would rewrite url() references and copy the
 * referenced assets; inlining by hand keeps the emitted file a sibling of
 * static/css/, so every ../fonts and ../icons path still resolves untouched.
 */
const IMPORT_RE = /@import\s+url\(\s*['"]([^'"]+)['"]\s*\)\s*;/g;

async function inlineCss(relative, seen = new Set()) {
  const normalized = path.normalize(relative).replace(/\\/g, "/");
  if (seen.has(normalized)) return "";
  seen.add(normalized);

  const source = await read(normalized);
  const dir = path.posix.dirname(normalized);

  let out = "";
  let cursor = 0;
  for (const match of source.matchAll(IMPORT_RE)) {
    out += source.slice(cursor, match.index);
    const target = path.posix.normalize(path.posix.join(dir, match[1].split("?")[0]));
    out += await inlineCss(target, seen);
    cursor = match.index + match[0].length;
  }
  out += source.slice(cursor);
  return out;
}

async function minifyCss(source) {
  const result = await esbuild.transform(source, {
    loader: "css",
    minify: true,
    target: TARGET,
    legalComments: "none",
  });
  return result.code;
}

/** What the rules of the later groups are told apart by (frontend-styles.mjs). */
async function surfaces(config, style) {
  const files = (group) => (group.files ? group.files.map(entryPath) : [group.entry]);
  const pages = await Promise.all(style.pages.map(read));
  const groups = [];
  for (const group of config.later || []) {
    const texts = await Promise.all(files(group).map(read));
    if (group.markup) {
      const start = pages[0].search(new RegExp(`<dialog[^>]*id="${group.markup}"`));
      const end = pages[0].indexOf("</dialog>", start) + "</dialog>".length;
      if (start < 0 || end < start) throw new Error(`no <dialog id="${group.markup}"> in ${style.pages[0]}`);
      texts.push(pages[0].slice(start, end));
      pages[0] = pages[0].slice(0, start) + pages[0].slice(end);
    }
    groups.push({ name: group.name, texts });
  }
  return { groups, outside: [...pages, ...await Promise.all(config.groups.flatMap(files).map(read))] };
}

async function buildStyle(style, config) {
  const seen = new Set();
  const source = await inlineCss(style.entry, seen);
  if (IMPORT_RE.test(source)) {
    throw new Error(`unresolved @import left in ${style.entry}`);
  }
  const { groups, outside } = style.pages ? await surfaces(config, style) : { groups: [], outside: [] };
  const split = groups.length ? splitStyles(source, groups, outside) : { start: source, later: {} };
  const code = await minifyCss(split.start);
  const later = {};
  for (const [name, css] of Object.entries(split.later)) if (css.trim()) later[name] = await minifyCss(css);
  // The sheets folded into this file. app/core/assets.py re-hashes exactly
  // these to tell whether the bundle still matches its sources; when it does
  // not (an edit without a rebuild), a public page falls back to the source
  // sheet instead of serving stale CSS.
  return { code, later, inputs: [...seen].sort() };
}

/**
 * Digest of a list of files, the way sourceFingerprint and
 * app/core/assets.py:_inputs_digest compute it (LF-normalized text).
 */
async function inputsDigest(relatives) {
  const digest = createHash("sha256");
  for (const relative of relatives) {
    digest.update(relative);
    digest.update("\0");
    const bytes = await readBytes(relative);
    digest.update(relative.startsWith("static/vendor/") ? bytes : bytes.toString("utf8").replace(/\r\n/g, "\n"));
    digest.update("\0");
  }
  return digest.digest("hex").slice(0, 12);
}

/**
 * Fingerprint of every file that feeds the build.
 *
 * Stored in the manifest so the Python suite can tell -- without node -- that
 * someone edited a source file and forgot to rebuild. That is the same failure
 * the manual ?v= marks had; it must not come back through the back door.
 */
async function sourceFingerprint(inputFiles) {
  // bundles.json is itself executable configuration: changing defer/module
  // metadata can alter the rendered page without changing any source file.
  // The build script is included too, so a build-behaviour fix cannot leave a
  // previous artifact looking current to the Python-only deployment check.
  const files = [...new Set([
    "static/js/bundles.json",
    BUILD_SCRIPT,
    "scripts/vendor_frontend.mjs",
    "scripts/frontend-output.mjs",
    "scripts/frontend-sourcemaps.mjs",
    "scripts/frontend-styles.mjs",
    "package.json",
    "package-lock.json",
    ...inputFiles,
  ])].sort();
  const digest = createHash("sha256");
  for (const relative of files) {
    digest.update(relative);
    digest.update("\0");
    const bytes = await readBytes(relative);
    // Git may check text out as CRLF on Windows and LF on Render/Linux.
    // Vendored binaries and upstream assets keep their exact pinned bytes.
    digest.update(relative.startsWith("static/vendor/") ? bytes : bytes.toString("utf8").replace(/\r\n/g, "\n"));
    digest.update("\0");
  }
  return {
    hash: digest.digest("hex").slice(0, 12),
    inputs: files,
  };
}

async function build() {
  const config = JSON.parse(await fs.readFile(BUNDLES, "utf8"));
  const outputs = new Map(); // filename -> content
  const manifest = {
    sources: "",
    inputs: [],
    scripts: [],
    later: [],
    styles: {},
    style_sources: {},
  };
  const sourceInputs = await vendorFrontend(ROOT, CHECK_ONLY);
  const publishScript = (name, built) => {
    sourceInputs.push(...built.inputs);
    const filename = `${name}.${hash(built.code)}.js`;
    outputs.set(filename, built.code);
    outputs.set(`${filename}.map`, serializeMap(built.map(filename)));
    return `/static/dist/${filename}`;
  };

  for (const group of config.groups) {
    const built =
      group.kind === "module"
        ? await buildModuleGroup(group)
        : await buildClassicGroup(group);
    manifest.scripts.push({
      name: group.name,
      src: publishScript(group.name, built),
      module: group.kind === "module",
      defer: group.kind === "module" ? false : Boolean(group.defer),
    });
  }

  // Groups the page loads when they are first wanted (static/js/later.js).
  for (const group of config.later || []) {
    manifest.later.push({ name: group.name, src: publishScript(`later-${group.name}`, await buildClassicGroup(group)) });
  }

  manifest.style_sources = {};
  for (const style of config.styles) {
    const { code, later, inputs } = await buildStyle(style, config);
    sourceInputs.push(style.entry, ...(style.pages || []));
    for (const [name, css] of Object.entries(later)) {
      const filename = `later-${name}.${hash(css)}.css`;
      outputs.set(filename, css);
      manifest.later.find((group) => group.name === name).style = `/static/dist/${filename}`;
    }
    const filename = `${style.name}.${hash(code)}.css`;
    outputs.set(filename, code);
    manifest.styles[style.name] = `/static/dist/${filename}`;
    manifest.style_sources[style.name] = {
      entry: style.entry,
      hash: await inputsDigest(inputs),
      inputs,
    };
  }

  // Source mode hashes the complete CSS directory because style.css is an
  // @import aggregator. Keep the committed-build guard equally conservative.
  for (const sheet of (await fs.readdir(path.join(ROOT, "static", "css"))).sort()) {
    if (sheet.endsWith(".css")) sourceInputs.push(`static/css/${sheet}`);
  }
  const fingerprint = await sourceFingerprint(sourceInputs);
  manifest.sources = fingerprint.hash;
  manifest.inputs = fingerprint.inputs;
  manifest.previous_assets = await previousAssets(DIST, outputs);

  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;

  if (CHECK_ONLY) {
    return verify(outputs, manifestJson);
  }

  await publishBuild(DIST, outputs, manifest);

  report(outputs);
  return 0;
}

async function verify(outputs, manifestJson) {
  const current = await fs.readFile(MANIFEST, "utf8").catch(() => null);
  if (current !== manifestJson) {
    console.error("static/dist is stale. Run: npm run build");
    return 1;
  }
  for (const [filename, content] of outputs) {
    const onDisk = await fs.readFile(path.join(DIST, filename), "utf8").catch(() => null);
    if (onDisk !== content) {
      console.error(`static/dist/${filename} is stale. Run: npm run build`);
      return 1;
    }
  }
  console.log("static/dist is up to date.");
  return 0;
}

function report(outputs) {
  let total = 0;
  for (const [filename, content] of outputs) {
    // Maps are never sent to browsers; keep the total a bundle-size figure.
    if (filename.endsWith(".map")) continue;
    const size = Buffer.byteLength(content);
    total += size;
    console.log(`  ${filename.padEnd(28)} ${(size / 1024).toFixed(1)} KB`);
  }
  console.log(`  ${"total".padEnd(28)} ${(total / 1024).toFixed(1)} KB`);
}

process.exit(await build());
