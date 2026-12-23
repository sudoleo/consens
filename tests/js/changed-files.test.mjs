// App.changedFiles: rows of the files an answer changed. It gets paths and
// lines of the user's own files, so all of it has to stay text.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

let ctx;
afterEach(() => { ctx?.window.close(); ctx = null; });

function boot(view = {}) {
  ctx = loadScripts(['static/js/changed-files.js'], { body: '<div id="answer"></div>', before(w) {
    w.App = { t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]) };
  } });
  const { document: d, window: w } = ctx;
  const answer = d.getElementById('answer');
  const given = { key: 'c:t', files: [file('src/a.js')], more: 0, lines: vi.fn(async () => ({ from: '7 9', cut: false, lines: [['-', 'old'], ['+', '<b>new</b>'], [' ', 'same'], ['@', '20 23'], [' ', 'later']] })),
    trouble: () => 'Trouble', ...view };
  const draw = next => w.App.changedFiles.draw(answer, next === null ? null : { ...given, ...next });
  draw({});
  return { d, answer, given, draw, box: () => d.querySelector('.changed-files') };
}
const file = (path, more = {}) => ({ path, kind: 'changed', added: 2, removed: 1, lines: true, ...more });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('the list', () => {
  it('shows a path as text, never as markup', () => {
    const { box } = boot({ files: [file('x/<img src=x onerror=alert(1)>.js')] });
    expect(box().querySelector('img')).toBe(null);
    expect(box().querySelector('.changed-files-base').textContent).toBe('<img src=x onerror=alert(1)>.js');
  });

  it('hides what is too much for one look, and one row more is not', () => {
    expect(boot({ files: Array.from({ length: 7 }, (_, n) => file(`${n}`)) }).box().querySelectorAll('.changed-files-item')).toHaveLength(7);
    ctx.window.close();
    const { box } = boot({ files: Array.from({ length: 200 }, (_, n) => file(`${n}`)), more: 5 });
    expect(box().querySelectorAll('.changed-files-item')).toHaveLength(6);
    expect(box().querySelector('.changed-files-title').textContent).toBe('205 files changed');
    // A sum over part of the files would be wrong.
    expect(box().querySelector('.changed-files-head .changed-files-stat')).toBe(null);
    box().querySelector('.changed-files-all').click();
    expect(box().querySelectorAll('.changed-files-item')).toHaveLength(200);
  });

  it('says why a file without lines stands there, and that not every file was looked at', () => {
    const plain = { added: 0, removed: 0, lines: false };
    const { box, draw } = boot({ files: [file('a.txt', { ...plain, ends: true }), file('b.sh', { ...plain, rights: ['644', '755'] }), file('c.bin', plain)] });
    expect([...box().querySelectorAll('.changed-files-item')].map(row => row.querySelector('.changed-files-kind')?.textContent)).toEqual(['Line endings changed', 'Can be run now', undefined]);
    expect(box().querySelector('.changed-files-note')).toBe(null);
    draw({ partial: true });
    expect(box().querySelector('.changed-files-note').textContent).toBe('This folder is too large to check every file.');
  });

  it('stays the same node while the answer is drawn again, and goes with it', () => {
    const { box, draw } = boot();
    const first = box(), row = first.querySelector('li');
    draw({});
    expect(box()).toBe(first);
    expect(first.querySelector('li')).toBe(row);
    draw(null);
    expect(box()).toBe(null);
  });
});

describe('new files the answer shows itself', () => {
  const made = (path, more) => file(path, { kind: 'added', removed: 0, ...more });
  const there = () => true;
  const rows = () => ctx.document.querySelectorAll('.changed-files-item').length;

  it('are not listed a second time', () => {
    const { box, draw } = boot({ files: [made('a.pdf'), made('b.pdf')], there });
    expect(box()).toBe(null);
    draw({ files: [made('a.pdf'), file('b.js')] });
    expect(rows()).toBe(2);
    draw({});
    expect(box()).toBe(null);
  });

  it.each([['another file', { there: ({ path }) => path === 'a.pdf' }], ['a changed one', { files: [made('a.pdf'), file('b.pdf')] }], ['more than the list holds', { more: 3 }]])(
    'are a list with %s', (_, more) => {
      boot({ files: [made('a.pdf'), made('b.pdf')], there, ...more });
      expect(rows()).toBe(2);
    });
});

describe('a difference', () => {
  it('is fetched once and numbered as the file is now', async () => {
    const { box, given } = boot();
    const row = box().querySelector('button.changed-files-file');
    row.click();
    await settle();
    expect([...box().querySelectorAll('.file-diff-number')].map(cell => cell.textContent)).toEqual(['', '9', '10', '23']);
    expect(box().querySelector('.file-diff b')).toBe(null);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    row.click();
    expect(box().querySelector('.file-diff')).toBe(null);
    row.click();
    await settle();
    expect(given.lines).toHaveBeenCalledOnce();
  });

  it('says why it does not come', async () => {
    const { box } = boot({ lines: vi.fn(async () => { throw new Error('x'); }) });
    box().querySelector('button.changed-files-file').click();
    await settle();
    expect(box().querySelector('.changed-files-words').textContent).toBe('Trouble');
  });
});

describe('a file without a view', () => {
  it('is its name and nothing to press', () => {
    const { box } = boot({ files: [file('film.mov', { added: 0, removed: 0, lines: false })] });
    expect(box().querySelector('.changed-files-item').textContent).toBe('film.mov');
    expect(box().querySelector('button')).toBe(null);
  });

  it('becomes that when the view is gone by the time it is asked for, and leaves the others open', async () => {
    const lines = vi.fn(async index => (index ? null : { from: '1 1', cut: false, lines: [['+', 'x']] }));
    const { box, d, draw } = boot({ files: [file('a.js'), file('b.js')], lines });
    const [first, second] = box().querySelectorAll('button.changed-files-file');
    first.click();
    await settle();
    second.focus();
    second.click();
    await settle();
    const plain = box().querySelectorAll('.changed-files-item')[1];
    expect([plain.querySelector('button'), plain.querySelector('.changed-files-words'), plain.querySelector('.changed-files-base').textContent]).toEqual([null, null, 'b.js']);
    expect(d.activeElement).toBe(plain);
    draw({});
    expect(box().querySelectorAll('button.changed-files-file')).toHaveLength(1);
    expect(box().querySelectorAll('.file-diff')).toHaveLength(1);
  });

  it.each([[['644', '755'], 'Can be run now'], [['755', '644'], 'Can’t be run anymore'], [['644', '600'], 'Permissions changed']])('says what new rights mean (%j)', (rights, words) => {
    const { box } = boot({ files: [file('run.sh', { added: 0, removed: 0, lines: false, rights })] });
    expect(box().querySelector('.changed-files-kind').textContent).toBe(words);
  });
});
