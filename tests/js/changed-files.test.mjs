// App.changedFiles: rows of the files an answer changed. It gets paths and
// lines of the user's own files, so all of it has to stay text.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

let ctx;
afterEach(() => { ctx?.window.close(); ctx = null; });

function boot(view = {}) {
  ctx = loadScripts(['static/js/file-diff.js', 'static/js/changed-files-gate.js', 'static/js/changed-files.js'], { body: '<div id="answer"></div>', before(w) {
    w.App = { t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]) };
  } });
  const { document: d, window: w } = ctx;
  const answer = d.getElementById('answer');
  const given = { key: 'c:t', files: [file('src/a.js')], more: 0, lines: vi.fn(async () => ({ from: '7 9', cut: false, lines: [['-', 'old'], ['+', '<b>new</b>'], [' ', 'same'], ['@', '20 23'], [' ', 'later']] })),
    trouble: () => 'Trouble', ...view };
  const draw = next => w.App.changedFiles.draw(answer, next === null ? null : { ...given, ...next });
  draw({});
  const box = () => d.querySelector('.changed-files');
  // What stands there to be seen: a closed list keeps the rows it once had.
  const rows = () => [...box().querySelectorAll('.changed-files-item')].filter(row => !row.closest('[hidden]'));
  return { d, w, answer, given, draw, box, rows, line: () => box().querySelector('.file-fold') };
}
const file = (path, more = {}) => ({ path, kind: 'changed', added: 2, removed: 1, lines: true, ...more });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('what reviewers say about a file', () => {
  const says = (key, text) => ({ key, has: path => path === 'src/a.js', under: (box, path) => {
    box.querySelector('.file-diff-line').after(Object.assign(ctx.document.createElement('div'), { className: 'line-mark', textContent: `${path}: ${text}` }));
  } });

  it('stands at the file and under its line, also when it comes while the file is open', async () => {
    const { box, draw, line } = boot({ files: [file('src/a.js'), file('b.js', { kind: 'added' })] });
    line().click();
    const kinds = () => [...box().querySelectorAll('.changed-files-item')].map(row => row.querySelector('.changed-files-kind')?.textContent);
    const row = box().querySelector('button.changed-files-file');
    row.click();
    await settle();
    const diff = box().querySelector('.file-diff');
    expect(kinds()).toEqual([undefined, 'New']);
    draw({ notes: says('1', 'Doubtful') });
    expect(kinds()).toEqual(['Note', 'New']);
    expect(box().querySelector('.line-mark').textContent).toBe('src/a.js: Doubtful');
    expect(box().querySelector('.changed-files-standing').textContent).toBe('Note');
    // The open difference stays the same one, and a drawing that says the same changes nothing in it.
    const mark = box().querySelector('.line-mark');
    draw({ notes: says('1', 'Doubtful') });
    expect([box().querySelector('button.changed-files-file'), box().querySelector('.file-diff'), box().querySelector('.line-mark')]).toEqual([row, diff, mark]);
    draw({ notes: null });
    expect([kinds()[0], box().querySelector('.line-mark')]).toEqual([undefined, null]);
  });

  it('stands at the file when the list is opened only after the review ended', () => {
    const { box, draw, line } = boot({ files: [file('src/a.js'), file('b.js')] });
    draw({ notes: says('1', 'Doubtful') });
    line().click();
    expect([...box().querySelectorAll('.changed-files-item')].map(row => row.querySelector('.changed-files-kind')?.textContent)).toEqual(['Note', undefined]);
  });

  it('is there as soon as such a file opens', async () => {
    const { box } = boot({ notes: says('1', 'Wrong') });
    box().querySelector('.file-fold').click();
    box().querySelector('button.changed-files-file').click();
    await settle();
    expect(box().querySelectorAll('.line-mark')).toHaveLength(1);
  });
});

describe('the list', () => {
  it('summarizes an uncertain file while folded and opens it first, with the original diff index and no undo of its own', async () => {
    const shared = file('shared.js', { unsure: true, kind: 'added' });
    const { given, rows, draw, box } = boot({ files: [file('mine.js', { undo: true }), shared], undo: vi.fn() });
    expect(rows()).toHaveLength(0);
    expect(box().querySelector('.changed-files-standing').textContent).toBe('Authorship unclear');
    box().querySelector('.file-fold').click();
    expect(rows()).toHaveLength(2);
    expect(rows()[0].querySelector('.changed-files-kind').textContent).toBe('Authorship unclear');
    rows()[0].querySelector('button').click();
    await settle();
    expect(given.lines).toHaveBeenCalledWith(1);
    expect(rows()[0].querySelector('.changed-files-one')).toBeNull();
    draw({ files: [shared], there: () => true });
    expect(box().textContent).toContain('Authorship unclear');
    expect(box().querySelector('.changed-files-turn')).toBeNull();
  });

  it('shows a path as text, never as markup', () => {
    const { box } = boot({ files: [file('x/<img src=x onerror=alert(1)>.js')] });
    box().querySelector('.file-fold').click();
    expect(box().querySelector('img')).toBe(null);
    expect(box().querySelector('.changed-files-base').textContent).toBe('<img src=x onerror=alert(1)>.js');
  });

  it('hides what is too much for one look, and one row more is not', () => {
    const few = boot({ files: Array.from({ length: 13 }, (_, n) => file(`${n}`)) });
    few.line().click();
    expect(few.rows()).toHaveLength(13);
    ctx.window.close();
    const { box, line, rows } = boot({ files: Array.from({ length: 200 }, (_, n) => file(`${n}`)), more: 5 });
    line().click();
    expect(rows()).toHaveLength(12);
    expect(box().querySelector('.changed-files-title').textContent).toBe('205 files changed');
    // A sum over part of the files would be wrong.
    expect(box().querySelector('.changed-files-head .file-diff-stat')).toBe(null);
    box().querySelector('.changed-files-all').click();
    expect([rows().length, rows().indexOf(ctx.document.activeElement.closest('li'))]).toEqual([200, 12]);
    line().click();
    line().click();
    expect(rows()).toHaveLength(200);
  });

  it('says why a file without lines stands there, and that not every file was looked at', () => {
    const plain = { added: 0, removed: 0, lines: false };
    const { box, draw, line } = boot({ files: [file('a.txt', { ...plain, ends: true }), file('b.sh', { ...plain, rights: ['644', '755'] }), file('c.bin', plain)] });
    line().click();
    expect([...box().querySelectorAll('.changed-files-item')].map(row => row.querySelector('.changed-files-kind')?.textContent)).toEqual(['Line endings changed', 'Can be run now', undefined]);
    expect(box().querySelector('.changed-files-note')).toBe(null);
    draw({ partial: true });
    expect(box().querySelector('.changed-files-note').textContent).toBe('This folder is too large to check every file.');
  });

  it('stays the same node while the answer is drawn again, and goes with it', () => {
    const { box, draw } = boot();
    box().querySelector('.file-fold').click();
    const first = box(), row = first.querySelector('.changed-files-item');
    draw({});
    expect(box()).toBe(first);
    expect(first.querySelector('.changed-files-item')).toBe(row);
    draw(null);
    expect(box()).toBe(null);
  });
});

describe('a file in which something of the user is gone', () => {
  const own = 'f'.repeat(32);
  const words = row => row.querySelector('.changed-files-kind')?.textContent;

  it('comes first with its own lines, also from behind the button', async () => {
    const files = [...Array.from({ length: 30 }, (_, n) => file(`${n}`)), file('mine.js', { replaced: true, own })];
    const { box, given, rows, line } = boot({ files });
    expect(line().textContent).toContain('Another change was replaced');
    expect([rows().map(row => row.querySelector('.changed-files-base').textContent), line().getAttribute('aria-expanded')]).toEqual([[], 'false']);
    line().click();
    expect(rows()).toHaveLength(12);
    expect(rows().slice(0, 2).map(row => [row.querySelector('.changed-files-base').textContent, words(row)])).toEqual([['mine.js', 'Another change was replaced'], ['0', undefined]]);
    rows()[0].querySelector('button').click();
    await settle();
    expect(given.lines).toHaveBeenCalledWith(30);
    expect([...rows()[0].children].map(part => part.className)).toEqual(['changed-files-file is-told', 'changed-files-own', 'file-diff']);
    box().querySelector('.changed-files-all').click();
    expect(rows().map(row => row.querySelector('.changed-files-base').textContent)).toEqual(['mine.js', ...Array.from({ length: 30 }, (_, n) => `${n}`)]);
    expect(rows()[0].classList.contains('is-open')).toBe(true);
  });

  it('gives the version back whole, also where there are no lines, and says when that fails', async () => {
    const give = vi.fn().mockResolvedValueOnce().mockRejectedValue(new Error('x'));
    const { box, given } = boot({ files: [file('bild.png', { added: 0, removed: 0, lines: false, replaced: true, own })], own: give });
    box().querySelector('.file-fold').click();
    const row = box().querySelector('button.changed-files-file');
    row.click();
    await settle();
    expect(given.lines).not.toHaveBeenCalled();
    const line = box().querySelector('.changed-files-own'), get = line.querySelector('button');
    expect(line.textContent).toBe('What had been changed there meanwhile is no longer in the file like that.Download the earlier version');
    get.click();
    await settle();
    expect(give).toHaveBeenCalledWith(given.files[0]);
    expect(box().querySelector('.changed-files-words')).toBe(null);
    for (let i = 0; i < 2; i += 1) { get.click(); await settle(); }
    expect(box().querySelectorAll('.changed-files-words')).toHaveLength(1);
    row.click();
    expect(box().querySelector('.changed-files-item').children).toHaveLength(1);
  });

  it('still says so once the computer has no lines of it anymore', async () => {
    const { box } = boot({ files: [file('a.js', { replaced: true, own }), file('b.js', { replaced: true })], lines: vi.fn(async () => null) });
    box().querySelector('.file-fold').click();
    for (const row of box().querySelectorAll('button.changed-files-file')) { row.click(); await settle(); }
    const [a, b] = box().querySelectorAll('.changed-files-item');
    expect([words(a), Boolean(a.querySelector('.changed-files-own button')), a.classList.contains('is-open')]).toEqual(['Another change was replaced', true, true]);
    expect([words(b), b.querySelector('button')]).toEqual(['Another change was replaced', null]);
  });
});

describe('the way back', () => {
  it('stays the way it was when the computer could not be asked', async () => {
    const undo = vi.fn();
    const { box, given } = boot({ files: [file('a.js', { undo: true }), file('b.js', { undo: true })], undo });
    const button = () => box().querySelector('.changed-files-turn');
    box().querySelector('.file-fold').click();
    undo.mockImplementationOnce(async () => { given.files[0].back = true; return { stays: { 'b.js': 'Why' }, said: '' }; }).mockImplementationOnce(async () => ({ said: 'Not reachable' }));
    button().click();
    await settle();
    expect(button().textContent).toBe('Bring back');
    button().click();
    await settle();
    expect([button().textContent, box().textContent.includes('Not reachable')]).toEqual(['Bring back', true]);
  });
});

describe('the line', () => {
  const two = [file('a.js', { undo: true }), file('b.js', { kind: 'added', undo: true })];

  it('says how many files and lines there are, and opens the rows under itself', () => {
    const { box, line, rows } = boot({ files: two, undo: vi.fn() });
    const under = () => ctx.document.getElementById(line().getAttribute('aria-controls'));
    expect([line().textContent, rows().length, line().getAttribute('aria-expanded'), under().hidden]).toEqual(['2 files changed+4−2', 0, 'false', true]);
    expect(box().querySelector('.changed-files-turn').hidden).toBe(true);
    line().click();
    expect([rows().length, line().getAttribute('aria-expanded'), under().contains(rows()[0]), under().hidden]).toEqual([2, 'true', true, false]);
    line().click();
    expect([rows().length, line().getAttribute('aria-expanded'), under().hidden]).toEqual([0, 'false', true]);
  });

  it('stays as somebody left it when the answer is drawn elsewhere on the page', () => {
    const { d, w, given, line, rows } = boot({ key: 'kept', files: two });
    line().click();
    d.getElementById('answer').remove();
    d.querySelector('.changed-files').remove();
    const again = d.body.appendChild(d.createElement('div'));
    w.App.changedFiles.draw(again, { ...given });
    expect([rows().length, line().getAttribute('aria-expanded')]).toEqual([2, 'true']);
    w.App.changedFiles.draw(again, { ...given, key: 'another' });
    expect(rows()).toHaveLength(0);
  });

  it('keeps even a single filename and the undo button folded until requested', async () => {
    const { box, line, rows } = boot({ files: [file('src/a.js', { undo: true })], undo: vi.fn() });
    expect(line().getAttribute('aria-expanded')).toBe('false');
    expect(rows()).toHaveLength(0);
    const back = box().querySelector('.changed-files-turn');
    expect(back.hidden).toBe(true);
    line().click();
    expect(back.hidden).toBe(false);
    const row = rows()[0].querySelector('button');
    expect(row.querySelector('.changed-files-base').textContent).toBe('a.js');
    row.click();
    await settle();
    expect(row.getAttribute('aria-expanded')).toBe('true');
    row.click();
    expect(box().querySelector('.changed-files-turn')).toBe(back);
  });

  it('summarizes undo while folded and keeps the reason in the details', async () => {
    const files = two.map(one => ({ ...one }));
    const { box, line, rows } = boot({ files, undo: async () => { files[0].back = true; return { stays: { 'b.js': 'Why' } }; } });
    line().click();
    box().querySelector('.changed-files-turn').click();
    await settle();
    line().click();
    expect([line().getAttribute('aria-expanded'), box().querySelector('.changed-files-standing').textContent]).toEqual(['false', '1 taken back']);
    expect(rows()).toHaveLength(0);
    expect(box().querySelector('.changed-files-stays').textContent).toBe('Why');
    line().click();
    expect(rows().map(row => row.querySelector('.changed-files-base').textContent)).toEqual(['a.js', 'b.js']);
  });
});

describe('files nobody asked for', () => {
  it('are one line that opens the list, and stay as the user left them', () => {
    const { d, box, draw, rows, line: toggle } = boot({ files: [file('a.py', { undo: true }), file('b.py', { undo: true })], undo: vi.fn(), quiet: true });
    const back = () => box().querySelector('.changed-files-turn');
    expect([toggle().textContent, toggle().getAttribute('aria-expanded'), rows().length, back().hidden]).toEqual(['2 files changed', 'false', 0, true]);
    toggle().focus();
    toggle().click();
    expect([rows().length, toggle().getAttribute('aria-expanded'), d.activeElement === toggle(), back().hidden]).toEqual([2, 'true', true, false]);
    draw({ files: [file('a.py')] });
    expect([toggle().textContent, rows().length]).toEqual(['1 file changed', 1]);
    toggle().click();
    expect(rows()).toHaveLength(0);
    draw({ files: [] });
    expect(box()).toBe(null);
  });
});

describe('what the click had to say', () => {
  async function said(bottom, field = null) {
    const { d, box } = boot({ files: [file('a.js', { undo: true })], undo: async () => ({ said: 'Not reachable' }) });
    const w = ctx.window, toast = w.App.toast = vi.fn();
    if (field) d.body.insertAdjacentHTML('beforeend', '<div class="input-section"></div>');
    box().querySelector('.file-fold').click();
    w.Element.prototype.getBoundingClientRect = function () { return this.matches('.input-section') ? { top: field, height: 90 } : { bottom, height: 20 }; };
    box().querySelector('.changed-files-turn').click();
    await settle();
    return { toast, note: box().querySelector('.changed-files-said') };
  }

  it('stands at the end of the list where it can be read', async () => {
    const { toast, note } = await said(300, 400);
    expect([toast.mock.calls.length, note.textContent, note.getAttribute('role')]).toEqual([0, 'Not reachable', 'status']);
  });

  it.each([['behind the field', 420, 400], ['below the edge', 5000, null]])('is said above the field when the end is %s', async (_, bottom, field) => {
    const { toast, note } = await said(bottom, field);
    expect(toast).toHaveBeenCalledWith({ message: 'Not reachable', key: 'changed-files' });
    expect([note.textContent, note.getAttribute('role')]).toEqual(['Not reachable', null]);
  });
});

describe('new files the answer shows itself', () => {
  const made = (path, more) => file(path, { kind: 'added', removed: 0, ...more });
  const there = () => true;
  const words = () => ctx.document.querySelector('.changed-files-title')?.textContent;

  it('are not listed a second time', () => {
    const { box, draw } = boot({ files: [made('a.pdf'), made('b.pdf')], there });
    expect(box()).toBe(null);
    draw({ files: [made('a.pdf'), file('b.js')] });
    expect(words()).toBe('2 files changed');
    draw({});
    expect(box()).toBe(null);
  });

  it.each([['another file', { there: ({ path }) => path === 'a.pdf' }], ['a changed one', { files: [made('a.pdf'), file('b.pdf')] }], ['more than the list holds', { more: 3 }, 5]])(
    'are a list with %s', (_, more, count = 2) => {
      boot({ files: [made('a.pdf'), made('b.pdf')], there, ...more });
      expect(words()).toBe(more.there ? '2 new files' : `${count} files changed`);
    });
});

describe('a summary of files', () => {
  it('only names a single kind when the complete list agrees', () => {
    const files = ['a.jpg', 'b.jpg'].map(path => file(path, { kind: 'added', added: 0, removed: 0, lines: false }));
    const { box, draw } = boot({ files });
    const text = () => box().querySelector('.changed-files-title').textContent;
    expect(text()).toBe('2 new files');
    draw({ files: files.slice(0, 1) });
    expect(text()).toBe('1 new file');
    draw({ files: files.map(f => ({ ...f, kind: 'deleted' })) });
    expect(text()).toBe('2 files deleted');
    draw({ files: [files[0], file('a.md')] });
    expect(text()).toBe('2 files changed');
    draw({ more: 3 });
    expect(text()).toBe('5 files changed');
  });
});

describe('a difference', () => {
  it('is fetched once and numbered as the file is now', async () => {
    const { box, given } = boot();
    box().querySelector('.file-fold').click();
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
    box().querySelector('.file-fold').click();
    box().querySelector('button.changed-files-file').click();
    await settle();
    expect(box().querySelector('.changed-files-words').textContent).toBe('Trouble');
  });
});

describe('a file without a view', () => {
  it('is its name and nothing to press', () => {
    const { box } = boot({ files: [file('film.mov', { added: 0, removed: 0, lines: false })] });
    box().querySelector('.file-fold').click();
    expect(box().querySelector('.changed-files-item').textContent).toBe('film.movChanged');
    expect(box().querySelector('.changed-files-item button')).toBe(null);
  });

  it('becomes that when the view is gone by the time it is asked for, and leaves the others open', async () => {
    const lines = vi.fn(async index => (index ? null : { from: '1 1', cut: false, lines: [['+', 'x']] }));
    const { box, d, draw, line } = boot({ files: [file('a.js'), file('b.js')], lines });
    line().click();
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
    box().querySelector('.file-fold').click();
    expect(box().querySelector('.changed-files-kind').textContent).toBe(words);
  });
});

describe('what somebody else changed meanwhile', () => {
  const others = { files: [{ path: 'lib/a.js', kind: 'changed', added: 3, removed: 1, lines: true }, { path: 'b.js', kind: 'deleted', added: 0, removed: 4, lines: false }], lines: vi.fn(async () => ({ lines: [['+', 'theirs']], from: '1 1', cut: false })) };

  it('stands apart, counts with nothing and has no way back', async () => {
    const { d, draw } = boot();
    draw({ files: [{ path: 'study.svg', kind: 'added', added: 2, removed: 0, lines: true, undo: true }], undo: vi.fn(async () => ({ stays: {}, said: '' })), others });
    const box = d.querySelector('.changed-files'), beside = box.querySelector('.is-beside');
    expect(box.querySelectorAll('.is-beside')).toHaveLength(1);
    expect(beside.textContent).toBe('2 other files changed in the folder meanwhile');
    expect(box.querySelectorAll('.changed-files-turn')).toHaveLength(1);
    expect(beside.querySelector('.changed-files-turn')).toBeNull();
    beside.querySelector('[data-focus="fold"]').click();
    expect([...beside.querySelectorAll('.changed-files-base')].map(node => node.textContent)).toEqual(['a.js', 'b.js']);
    beside.querySelector('button.changed-files-file').click();
    await vi.waitFor(() => expect(beside.textContent).toContain('theirs'));
    expect(others.lines).toHaveBeenCalledWith(0);
  });

  it('offers the earlier version of a replaced file beside the answer without offering undo', async () => {
    const changed = file('a.js', { replaced: true, own: 'saved', undo: true });
    const own = vi.fn();
    const { d } = boot({ files: [], own, undo: vi.fn(), others: { ...others, files: [changed] } });
    const beside = d.querySelector('.is-beside');
    beside.querySelector('[data-focus="fold"]').click();
    beside.querySelector('button.changed-files-file').click();
    await settle();
    beside.querySelector('.changed-files-own button').click();
    expect(own).toHaveBeenCalledWith(changed);
    expect(beside.querySelector('.changed-files-turn')).toBeNull();
  });

  it('is all there is under an answer that changed nothing', () => {
    const { d, draw } = boot();
    draw({ files: [], others: { ...others, files: others.files.slice(0, 1) } });
    expect(d.querySelector('.changed-files').textContent).toBe('1 other file changed in the folder meanwhile');
    draw({ files: [], others: { files: [], lines: others.lines } });
    expect(d.querySelector('.changed-files')).toBeNull();
  });
});
