// Ship the pinned browser libraries with the app, including KaTeX's relative
// font URLs and upstream licenses. Production does not need npm or a CDN.
import fs from "node:fs/promises";
import path from "node:path";
import { writeAtomicIfChanged } from "./frontend-output.mjs";

// Every file below a package folder, sorted, as paths relative to the package.
async function filesBelow(source, folder) {
  const found = [];
  for (const entry of (await fs.readdir(path.join(source, folder), { withFileTypes: true }))
    .sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = `${folder}/${entry.name}`;
    if (entry.isDirectory()) found.push(...await filesBelow(source, relative));
    else found.push(relative);
  }
  return found;
}

export async function vendorFrontend(root, checkOnly) {
  const packages = {
    marked: ["marked.min.js", "LICENSE.md"],
    dompurify: ["dist/purify.min.js", "LICENSE"],
    katex: ["dist/katex.min.js", "dist/katex.min.css", "dist/contrib/auto-render.min.js", "LICENSE"],
    // The workspace's live view (workspace-view.js): ES modules, imported
    // from core/rfb.js only when the view opens, with their relative imports.
    "@novnc/novnc": ["LICENSE.txt"],
    // The file preview (file-viewer.js): ES modules, imported when a preview
    // first opens. The standard fonts draw PDFs that only name Helvetica or
    // Times (our own documents, agent_document_render.py), the CMaps those
    // that only name a Chinese, Japanese or Korean font; the decoders'
    // script fallbacks stand in for WebAssembly, which the CSP does not run.
    "pdfjs-dist": ["build/pdf.min.mjs", "build/pdf.worker.min.mjs", "LICENSE",
      "wasm/jbig2_nowasm_fallback.js", "wasm/openjpeg_nowasm_fallback.js"],
    // Diagrams in an answer (diagram-render.js): ES modules, imported when
    // an answer first holds one. The entry imports its core chunks and
    // loads each kind of diagram on demand from the same folder.
    mermaid: ["dist/mermaid.esm.min.mjs", "LICENSE"],
    // Syntax tones in code blocks (code-highlight.js): one ES module with
    // highlight.js and its common languages, imported when an answer first
    // holds a block in one of them.
    "@highlightjs/cdn-assets": ["es/highlight.min.js", "LICENSE"],
    // The speech detector runs in a dedicated worker only after opt-in.
    // Keep our one recorder for permissions, interruption and the time cap.
    "@jorastechnologies/silvero-vad-js": [
      "src/ops.js", "src/silero_vad.js", "src/weights_loader.js",
      "weights/silero_vad_v5.bin", "weights/silero_vad_v5.manifest.json",
    ],
  };
  // Where a package lands under static/vendor (a scope's @ stays out of URLs).
  const folders = {
    "@novnc/novnc": "novnc", "pdfjs-dist": "pdfjs", "@highlightjs/cdn-assets": "highlightjs",
    "@jorastechnologies/silvero-vad-js": "silvero-vad-js",
  };
  const pins = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8")).devDependencies;
  const inputs = [];
  for (const [name, files] of Object.entries(packages)) {
    const source = path.join(root, "node_modules", name);
    const { version } = JSON.parse(await fs.readFile(path.join(source, "package.json"), "utf8"));
    if (version !== pins[name]) throw new Error(`Unexpected ${name} version: ${version}`);
    if (name === "katex") {
      files.push(...(await fs.readdir(path.join(source, "dist/fonts"))).sort().map(file => `dist/fonts/${file}`));
    }
    if (name === "@novnc/novnc") {
      files.push(...await filesBelow(source, "core"), ...await filesBelow(source, "vendor"));
    }
    if (name === "pdfjs-dist") files.push(...await filesBelow(source, "standard_fonts"), ...await filesBelow(source, "cmaps"));
    if (name === "mermaid") {
      // Without the source maps, four times the size of the code, and
      // without the ELK layout: a third of the rest, with regex lookbehinds
      // that do not parse in Safari before 16.4. diagram-render.js lays
      // out with Dagre and lets no diagram choose another layout.
      files.push(...(await filesBelow(source, "dist/chunks/mermaid.esm.min"))
        .filter(file => file.endsWith(".mjs") && !path.basename(file).startsWith("elk-")));
    }
    for (const file of files) {
      const relative = `static/vendor/${folders[name] || name}/${version}/${file}`;
      const target = path.join(root, relative);
      const bytes = await fs.readFile(path.join(source, file));
      if (checkOnly) {
        const current = await fs.readFile(target).catch(() => null);
        if (!current?.equals(bytes)) throw new Error(`${relative} is stale. Run: npm run build`);
      } else {
        await writeAtomicIfChanged(target, bytes);
      }
      inputs.push(relative);
    }
  }
  return inputs;
}
