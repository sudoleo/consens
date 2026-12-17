import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { vendorFrontend } from '../../scripts/vendor_frontend.mjs';

const dirs = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true }); });
const files = {
  marked: ['marked.min.js', 'LICENSE.md'], dompurify: ['dist/purify.min.js', 'LICENSE'],
  katex: ['dist/katex.min.js', 'dist/katex.min.css', 'dist/contrib/auto-render.min.js', 'LICENSE', 'dist/fonts/Z.woff2', 'dist/fonts/A.ttf'],
  // ES modules with relative imports: every file below core/ and vendor/.
  '@novnc/novnc': ['LICENSE.txt', 'core/rfb.js', 'core/util/b.js', 'vendor/pako/a.js'],
  // The file preview: its module, its worker, its fonts and the decoders' script fallbacks.
  'pdfjs-dist': ['build/pdf.min.mjs', 'build/pdf.worker.min.mjs', 'LICENSE', 'wasm/jbig2_nowasm_fallback.js',
    'wasm/openjpeg_nowasm_fallback.js', 'standard_fonts/FoxitSans.pfb', 'standard_fonts/LiberationSans-Regular.ttf',
    'cmaps/UniJIS-UCS2-H.bcmap'],
  // Diagrams: the entry and every chunk it may import.
  mermaid: ['dist/mermaid.esm.min.mjs', 'LICENSE', 'dist/chunks/mermaid.esm.min/chunk-A.mjs'],
  // Syntax tones: one module with the common languages.
  '@highlightjs/cdn-assets': ['es/highlight.min.js', 'LICENSE'],
  '@jorastechnologies/silvero-vad-js': ['src/ops.js', 'src/silero_vad.js', 'src/weights_loader.js',
    'weights/silero_vad_v5.bin', 'weights/silero_vad_v5.manifest.json'],
};
// In the package, never copied: the chunks' source maps and the ELK layout.
const left = { mermaid: ['dist/chunks/mermaid.esm.min/chunk-A.mjs.map', 'dist/chunks/mermaid.esm.min/elk-B.mjs'] };
// Where a package lands under static/vendor (a scope's @ stays out of URLs).
const folder = name => ({
  '@novnc/novnc': 'novnc', 'pdfjs-dist': 'pdfjs', '@highlightjs/cdn-assets': 'highlightjs',
  '@jorastechnologies/silvero-vad-js': 'silvero-vad-js',
}[name] || name);
async function put(root, relative, content) { const full = path.join(root, relative); await fs.mkdir(path.dirname(full), { recursive: true }); await fs.writeFile(full, content); }
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'consensio-vendor-')); dirs.push(root);
  const devDependencies = Object.fromEntries(Object.keys(files).map(name => [name, '1.0.0']));
  await put(root, 'package.json', JSON.stringify({ devDependencies }));
  for (const [name, paths] of Object.entries(files)) {
    await put(root, `node_modules/${name}/package.json`, '{"version":"1.0.0"}');
    for (const file of [...paths, ...(left[name] || [])]) await put(root, `node_modules/${name}/${file}`, Buffer.from(`${name}/${file}\0binary`));
  }
  return root;
}

describe('Vendoring pinned frontend libraries on disk', () => {
  it('copies every pinned library, license and font byte and retains unrelated old versions', async () => {
    const root = await fixture();
    await put(root, 'static/vendor/marked/0.9.0/keep.js', 'old');
    const inputs = await vendorFrontend(root, false);
    expect(inputs).toHaveLength(32);
    expect(inputs.slice(8, 10)).toEqual(['static/vendor/katex/1.0.0/dist/fonts/A.ttf', 'static/vendor/katex/1.0.0/dist/fonts/Z.woff2']);
    expect(inputs.slice(10, 14)).toEqual(['static/vendor/novnc/1.0.0/LICENSE.txt', 'static/vendor/novnc/1.0.0/core/rfb.js',
      'static/vendor/novnc/1.0.0/core/util/b.js', 'static/vendor/novnc/1.0.0/vendor/pako/a.js']);
    expect(inputs.slice(19, 22)).toEqual(['static/vendor/pdfjs/1.0.0/standard_fonts/FoxitSans.pfb',
      'static/vendor/pdfjs/1.0.0/standard_fonts/LiberationSans-Regular.ttf', 'static/vendor/pdfjs/1.0.0/cmaps/UniJIS-UCS2-H.bcmap']);
    expect(inputs.slice(22, 25)).toEqual(['static/vendor/mermaid/1.0.0/dist/mermaid.esm.min.mjs', 'static/vendor/mermaid/1.0.0/LICENSE',
      'static/vendor/mermaid/1.0.0/dist/chunks/mermaid.esm.min/chunk-A.mjs']);
    expect(inputs.slice(25, 27)).toEqual(['static/vendor/highlightjs/1.0.0/es/highlight.min.js', 'static/vendor/highlightjs/1.0.0/LICENSE']);
    expect(inputs.slice(27)).toEqual(files['@jorastechnologies/silvero-vad-js'].map(file => 'static/vendor/silvero-vad-js/1.0.0/' + file));
    for (const file of left.mermaid) await expect(fs.access(path.join(root, `static/vendor/mermaid/1.0.0/${file}`))).rejects.toThrow();
    for (const [name, paths] of Object.entries(files)) for (const file of paths) {
      expect(await fs.readFile(path.join(root, `static/vendor/${folder(name)}/1.0.0/${file}`))).toEqual(await fs.readFile(path.join(root, `node_modules/${name}/${file}`)));
    }
    expect(await fs.readFile(path.join(root, 'static/vendor/marked/0.9.0/keep.js'), 'utf8')).toBe('old');
    const old = new Date('2020-01-01Z');
    for (const relative of inputs) await fs.utimes(path.join(root, relative), old, old);
    await vendorFrontend(root, true); await vendorFrontend(root, false);
    for (const relative of inputs) expect((await fs.stat(path.join(root, relative))).mtimeMs).toBe(old.getTime());
  });

  it.each(['stale', 'missing'])('rejects %s target bytes without writing in check-only mode', async kind => {
    const root = await fixture(); await vendorFrontend(root, false);
    const relative = 'static/vendor/katex/1.0.0/dist/fonts/Z.woff2';
    if (kind === 'missing') await fs.unlink(path.join(root, relative)); else await put(root, relative, 'wrong');
    await expect(vendorFrontend(root, true)).rejects.toThrow(`${relative} is stale`);
    if (kind === 'missing') await expect(fs.access(path.join(root, relative))).rejects.toThrow();
    else expect(await fs.readFile(path.join(root, relative), 'utf8')).toBe('wrong');
  });

  it('rejects version drift before creating any output', async () => {
    const root = await fixture(); await put(root, 'node_modules/marked/package.json', '{"version":"2.0.0"}');
    await expect(vendorFrontend(root, false)).rejects.toThrow('Unexpected marked version: 2.0.0');
    await expect(fs.access(path.join(root, 'static'))).rejects.toThrow();
  });
});
