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
  const given = { key: 'c:t', files: [file('src/a.js')], more: 0, undo: 'ready', lines: vi.fn(async () => ({ from: '7 9', cut: false, lines: [['-', 'old'], ['+', '<b>new</b>'], [' ', 'same'], ['@', '20 23'], [' ', 'later']] })),
    onUndo: vi.fn(), onRedo: vi.fn(), trouble: () => 'Trouble', ...view };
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

describe('undoing', () => {
  it('sends one request for two clicks and offers the way back', async () => {
    let done;
    const { box, given } = boot({ onUndo: vi.fn(() => new Promise(resolve => { done = resolve; })) });
    const undo = box().querySelector('.changed-files-undo');
    undo.click();
    undo.click();
    expect(given.onUndo).toHaveBeenCalledOnce();
    done({ files: [file('src/a.js'), file('b', { kept: 'newer' })], more: 0, undo: 'undone' });
    await settle();
    expect(box().querySelector('.changed-files-undo').textContent).toBe('Redo');
    expect(box().querySelector('button.changed-files-file .changed-files-kind').textContent).toBe('Kept');
    expect(box().querySelector('.changed-files-note').textContent).toMatch(/^One file stayed/);
  });

  it.each([['shared', 'Another chat worked'], ['large', 'The files are too large'], ['space', 'There is too little space']])(
    'is not offered after %s', (note, words) => {
      const { box } = boot({ undo: '', note });
      expect(box().querySelector('.changed-files-undo')).toBe(null);
      expect(box().querySelector('.changed-files-note').textContent).toContain(words);
    });
});
