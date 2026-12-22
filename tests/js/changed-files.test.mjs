// App.changedFiles: rows of the files an answer changed. It gets paths and
// lines of the user's own files, so all of it has to stay text.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

let ctx;
afterEach(() => { ctx?.window.close(); ctx = null; });

function boot(view = {}) {
  ctx = loadScripts(['static/js/changed-files.js'], { body: '<div id="answer"></div>', before(w) {
    const closed = new WeakMap();
    w.App = { modalDialog: { bind: (dialog, { onClose }) => closed.set(dialog, onClose), open: dialog => { dialog.open = true; }, close: dialog => { dialog.open = false; closed.get(dialog)(); } }, t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]) };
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

describe('new files the answer shows itself', () => {
  const made = (path, more) => file(path, { kind: 'added', removed: 0, ...more });
  const there = () => true;
  const title = () => ctx.document.querySelector('.changed-files-title')?.textContent;
  const rows = () => ctx.document.querySelectorAll('.changed-files-item').length;

  it('are one line with the way back', () => {
    const { box, draw } = boot({ files: [made('a.pdf'), made('b.pdf')], there });
    expect([title(), rows(), box().querySelector('.changed-files-stat')]).toEqual(['2 new files', 0, null]);
    expect(box().querySelector('.changed-files-undo')).not.toBe(null);
    draw({ files: [made('a.pdf')] });
    expect(title()).toBe('1 new file');
    draw({ undo: '' });
    expect(box()).toBe(null);
  });

  it.each([['another file', { there: ({ path }) => path === 'a.pdf' }], ['a changed one', { files: [made('a.pdf'), file('b.pdf')] }], ['more than the list holds', { more: 3 }]])(
    'are a list with %s', (_, more) => {
      boot({ files: [made('a.pdf'), made('b.pdf')], there, ...more });
      expect(rows()).toBe(2);
    });

  it('go back in one line, and one that stays is named', async () => {
    const { box, given } = boot({ files: [made('a.pdf'), made('b.pdf')], there });
    given.onUndo.mockResolvedValueOnce({ files: [made('a.pdf'), made('b.pdf')], more: 0, undo: 'undone' });
    box().querySelector('.changed-files-undo').click();
    await settle();
    expect([title(), rows()]).toEqual(['Changes undone', 0]);
    given.onRedo.mockResolvedValueOnce({ files: [made('a.pdf', { sure: false }), made('b.pdf')], more: 0, undo: 'ready' });
    box().querySelector('.changed-files-undo').click();
    await settle();
    // Not certain to be the AI's: asked about by name before anything goes back.
    given.onUndo.mockResolvedValueOnce({ files: [made('a.pdf', { kept: 'unsure' }), made('b.pdf')], more: 0, undo: 'undone' });
    box().querySelector('.changed-files-undo').click();
    await settle();
    expect(ctx.document.querySelector('.changed-files-pick .changed-files-base').textContent).toBe('a.pdf');
    ctx.document.querySelector('.changed-files-go').click();
    await settle();
    expect(given.onUndo).toHaveBeenLastCalledWith([]);
    expect(rows()).toBe(2);
  });
});

describe('a file that did not go back', () => {
  it.each([['linked', 'One file stayed as it is because it also exists under a second name.'], ['other', 'One file was not undone.']])(
    'says so and never looks undone (%s)', (kept, words) => {
      const { box } = boot({ files: [file('a.js'), file('b.js', { kept })], undo: 'undone' });
      const [gone, stayed] = box().querySelectorAll('.changed-files-item');
      expect([gone.querySelector('.changed-files-kind'), stayed.querySelector('.changed-files-kind').textContent]).toEqual([null, 'Kept']);
      expect(box().querySelector('.changed-files-note').textContent).toBe(words);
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

  describe('files the user may have changed', () => {
    const unsure = (path, more) => file(path, { sure: false, ...more });
    function asked(files, more = {}) {
      const ctx = boot({ files, onUndo: vi.fn(async () => ({ files, more: 0, undo: 'undone' })), ...more });
      const press = () => ctx.box().querySelector('.changed-files-undo').click();
      press();
      const dialog = ctx.d.querySelector('dialog');
      return { ...ctx, dialog, press, rows: [...dialog.querySelectorAll('.changed-files-pick')], go: dialog.querySelector('.changed-files-go') };
    }

    it('are asked about once, none picked, and named to the computer', async () => {
      const { given, rows, go } = asked([file('a'), unsure('src/b'), unsure('c'), unsure('huge', { kept: 'large' }), unsure('twin', { kept: 'linked' }), unsure('odd', { kept: 'other' })]);
      expect(given.onUndo).not.toHaveBeenCalled();
      expect(rows.map(row => [row.textContent, row.getAttribute('aria-checked')])).toEqual([['Select all', 'false'], ['bsrc', 'false'], ['c', 'false']]);
      expect(go.textContent).toBe('Undo 1 file');
      rows[1].click();
      expect([rows[0].getAttribute('aria-checked'), go.textContent]).toEqual(['mixed', 'Undo 2 files']);
      go.click();
      await settle();
      expect(given.onUndo.mock.calls).toEqual([[['src/b']]]);
    });

    it('picks all of 200 at once and lets them go again', () => {
      const { rows, go } = asked(Array.from({ length: 200 }, (_, n) => unsure(`${n}`)));
      expect(go.getAttribute('aria-disabled')).toBe('true');
      rows[0].click();
      expect(go.textContent).toBe('Undo 200 files');
      expect(rows.every(row => row.getAttribute('aria-checked') === 'true')).toBe(true);
      rows[0].click();
      expect(rows.some(row => row.getAttribute('aria-checked') !== 'false')).toBe(false);
    });

    it('leaves everything as it is when it is called off', async () => {
      const { given, dialog, press, d } = asked([unsure('a')]);
      dialog.querySelector('.connect-link').click();
      await settle();
      expect(given.onUndo).not.toHaveBeenCalled();
      press();
      expect(d.querySelector('dialog[open]')).not.toBe(null);
    });

    it('is not asked again when the computer could not write', async () => {
      const files = [unsure('a')];
      const { box, given, rows, go, press, d } = asked(files, { onUndo: vi.fn(async () => ({ files: [unsure('a', { kept: 'failed' })], more: 0, undo: 'ready', again: '' })) });
      rows[0].click();
      go.click();
      await settle();
      expect(box().querySelector('.changed-files-words').textContent).toMatch(/^One file couldn’t be written/);
      expect(box().querySelector('.changed-files-kind').textContent).toBe('Not written');
      press();
      await settle();
      expect(given.onUndo.mock.calls).toEqual([[['a']], [['a']]]);
      expect(d.querySelector('dialog[open]')).toBe(null);
    });
  });

  it.each([[['644', '755'], 'Can be run now'], [['755', '644'], 'Can’t be run anymore'], [['644', '600'], 'Permissions changed']])('says what new rights mean (%j)', (rights, words) => {
    const { box } = boot({ files: [file('run.sh', { added: 0, removed: 0, lines: false, rights })] });
    expect(box().querySelector('.changed-files-kind').textContent).toBe(words);
  });

  it.each([['shared', 'Another chat worked'], ['large', 'The files are too large'], ['space', 'There is too little space']])(
    'is not offered after %s', (note, words) => {
      const { box } = boot({ undo: '', note });
      expect(box().querySelector('.changed-files-undo')).toBe(null);
      expect(box().querySelector('.changed-files-note').textContent).toContain(words);
    });
});
