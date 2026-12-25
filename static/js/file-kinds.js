// What a file is to the app: how the preview shows it, what its pages are
// called and the name of its type. The cards under an answer need this at
// once; the preview itself (file-viewer.js) loads when a file is opened.
//
// App.fileKinds: describe(file) -> { view, family, label }, previews(file),
// isOffice(name), countText(family, count), pageName(family, number).
(() => {
  'use strict';
  const App = window.App = window.App || {};
  const OFFICE = {
    pptx: ['presentation', 'PowerPoint'], ppt: ['presentation', 'PowerPoint'], ppsx: ['presentation', 'PowerPoint'],
    pps: ['presentation', 'PowerPoint'], odp: ['presentation', 'Presentation'],
    docx: ['document', 'Word'], doc: ['document', 'Word'], odt: ['document', 'Document'], rtf: ['document', 'Document'],
    xlsx: ['spreadsheet', 'Excel'], xls: ['spreadsheet', 'Excel'], ods: ['spreadsheet', 'Spreadsheet'],
  };
  const CODE = {
    py: 'Python', js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript',
    tsx: 'TypeScript', json: 'JSON', jsonc: 'JSON', jsonl: 'JSON', ipynb: 'Notebook', html: 'HTML', htm: 'HTML', css: 'CSS', scss: 'CSS', less: 'CSS',
    sh: 'Shell', bash: 'Shell', zsh: 'Shell', ps1: 'PowerShell', sql: 'SQL', yml: 'YAML', yaml: 'YAML',
    toml: 'TOML', ini: 'INI', cfg: 'INI', conf: 'INI', xml: 'XML', svg: 'SVG', java: 'Java', kt: 'Kotlin', kts: 'Kotlin', go: 'Go',
    rs: 'Rust', c: 'C', h: 'C', cpp: 'C++', cc: 'C++', hpp: 'C++', hh: 'C++', cs: 'C#', rb: 'Ruby', php: 'PHP',
    swift: 'Swift', r: 'R', lua: 'Lua', pl: 'Perl', dart: 'Dart', scala: 'Scala', vue: 'Vue', svelte: 'Svelte',
    tex: 'LaTeX', dockerfile: 'Dockerfile', makefile: 'Makefile', graphql: 'GraphQL', diff: 'Diff', patch: 'Diff',
  };
  const PLAIN = { txt: 'Text', log: 'Log', text: 'Text' };
  // What a page is called: a slide in a presentation, a sheet in a spreadsheet.
  const UNITS = {
    presentation: ['1 slide', '{n} slides', 'Slide {n}'],
    spreadsheet: ['1 sheet', '{n} sheets', 'Sheet {n}'],
    page: ['1 page', '{n} pages', 'Page {n}'],
  };

  function extensionOf(name) {
    const base = String(name || '').toLowerCase().split('/').pop();
    if (base === 'dockerfile' || base === 'makefile') return base;
    const match = /\.([a-z0-9]{1,10})$/.exec(base);
    return match ? match[1] : '';
  }
  // How a file is shown (view), what kind of pages it has (family) and its
  // type's name for a card ("PowerPoint", "PDF", "Python").
  function describe(file) {
    const ext = extensionOf(file?.name);
    const mime = String(file?.mime || '').toLowerCase().split(';')[0];
    if (file?.family === 'document') return { view: 'pdf', family: 'document', label: 'Document' };
    if (OFFICE[ext]) return { view: 'pdf', family: OFFICE[ext][0], label: OFFICE[ext][1] };
    if (mime === 'application/pdf' || ext === 'pdf') return { view: 'pdf', family: 'pdf', label: 'PDF' };
    if (ext === 'md' || ext === 'markdown' || mime === 'text/markdown') return { view: 'markdown', family: 'text', label: 'Markdown' };
    if (ext === 'csv' || ext === 'tsv' || mime === 'text/csv' || mime === 'text/tab-separated-values') {
      return { view: 'table', family: 'text', label: ext === 'tsv' ? 'TSV' : 'CSV' };
    }
    if (CODE[ext]) return { view: 'code', family: 'code', label: CODE[ext] };
    if (PLAIN[ext] || mime.startsWith('text/')) return { view: 'text', family: 'text', label: PLAIN[ext] || 'Text' };
    if (mime.startsWith('image/')) return { view: 'image', family: 'image', label: 'Image' };
    return { view: 'none', family: 'other', label: ext ? ext.toUpperCase() : 'File' };
  }
  // Whether the viewer can show it: an Office file only with the PDF made of
  // it, or as the text of a Word file the user sent.
  function previews(file) {
    const described = describe(file);
    if (described.view === 'none' || described.view === 'image') return false;
    if (OFFICE[extensionOf(file?.name)] && file?.family !== 'document') {
      return Boolean(file?.preview) || extensionOf(file?.name) === 'docx' && file?.kind !== 'vm_file';
    }
    return true;
  }
  function units(family) {
    return UNITS[family === 'presentation' || family === 'spreadsheet' ? family : 'page'];
  }
  // In the page's language: the number goes in after the words are translated.
  function countText(family, count) {
    const [one, many] = units(family);
    const text = count === 1 ? one : many;
    return App.t ? App.t(text, { n: count }) : text.replace('{n}', String(count));
  }
  function pageName(family, number) {
    return units(family)[2].replace('{n}', String(number));
  }

  App.fileKinds = { describe, previews, countText, pageName, isOffice: name => Boolean(OFFICE[extensionOf(name)]) };
})();
