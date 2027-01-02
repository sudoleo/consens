// App.connectPlace: the menu with the places a chat can work in. What holds
// and what the computer is asked belongs to connect-access.js.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadScripts } from './helpers/appWindow.mjs';

const DEVICE = 'a1b2c3d4e5f60718';
const FOLDER = { id: 'a00000000001', name: 'website', place: 'Projekte', gone: false };
const GONE = { id: 'a00000000002', name: 'old', place: 'Projekte', gone: true };
const contexts = [];
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

function boot({ own = {}, platform = 'macos', handheld = false, ...more } = {}) {
  const at = { device: DEVICE, chat: '', has: null, granted: 1, copy: null, auto: null, now: { access: 'folder', id: FOLDER.id, name: FOLDER.name },
    own: { folders: [FOLDER, GONE], asking: '', command: '', trouble: '', wanted: '', status: 'ready', most: 'folder', ...own }, ...more };
  let heard;
  const access = { here: () => at, choose: vi.fn(), setCopy: vi.fn(), setWork: vi.fn(), setBase: vi.fn(), setAuto: vi.fn(), askThere: vi.fn(), undecided: () => 'undecided', waiting: (_, what) => (at.own.asking === what ? 'Confirm it on Mac.' : ''), line: (_, what) => `the-line ${what}`, placeOf: () => '' };
  const ctx = loadScripts(['static/js/connect-place.js'], {
    before(w) {
      w.Element.prototype.scrollIntoView = () => {};
      w.App = { chatProjects: { leads: () => at.fixed && at.project !== false, handsOut: chat => chat === at.chat && at.leading === true }, connectAccess: access, copyText: vi.fn(), t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]),
        connect: { handheld: () => handheld, deviceName: () => 'Mac', devices: () => [{ id: DEVICE, platform }], systemOf: value => ({ macos: 'mac' })[value] || value, subscribe: listener => { heard = listener; } },
        popover: { register() {}, unregister() {}, opened() {}, menuKeys() {}, leave: (_, done) => done() } };
    },
  });
  contexts.push(ctx);
  const { document, App } = ctx.window;
  const button = document.body.appendChild(document.createElement('button'));
  App.connectPlace.open(button);
  const menu = () => document.getElementById('connectPlaceMenu');
  return { App, at, access, button, menu, row: key => menu().querySelector(`[data-key="${key}"]`), heard: () => heard() };
}

describe('the menu of places', () => {
  it('offers the local choice and a separate signed project choice before the first message', async () => {
    const { App, access, row } = boot({ fixed: true, auto: false, plan: 'chatgpt', own: { fullAuto: false, accessWindow: true, originals: [] } });
    expect(row('auto').textContent).toContain('ChatGPT can read known text files');
    expect(row('all')).toBeNull();
    row('setup').click();
    expect(access.askThere).toHaveBeenCalledWith(DEVICE, 'access');
    access.ready = access.refresh = vi.fn(async () => true);
    App.confirm = vi.fn(async () => true);
    App.connect.ask = vi.fn();
    row('original').click();
    await vi.waitFor(() => expect(App.connect.ask).toHaveBeenCalledWith(DEVICE, 'POST', '/access/folders/' + FOLDER.id + '/original', { on: true, consent: 2 }, { sign: true }));
    expect(App.confirm.mock.calls[0][0].body).toContain('Without Git');
    expect(App.confirm.mock.calls[0][0].body).toContain('existing chats');
    expect(row('auto').textContent).toContain('cached');
  });

  it('offers to set up Full Auto with a new folder for each chat as well, in the menu and in those of the iPhone app', () => {
    const { App, access, row } = boot({ granted: 0, own: { most: 'own', folders: [], fullAuto: false, accessWindow: 'ready', originals: [] }, now: { access: 'own', id: '', name: '' } });
    expect(row('setup').textContent).toContain('Confirm once on this computer');
    row('setup').click();
    expect(access.askThere).toHaveBeenCalledWith(DEVICE, 'access');
    const titles = rows => rows.flatMap(one => [one.title, ...titles(one.children || [])]);
    access.shown = () => null;
    expect(titles([App.connectPlace.nativeRow()])).toContain('Set up Full Auto');
    expect(row('own').textContent).toContain('Each chat gets its own folder. Full Auto is off here.');
  });

  it('describes a regular chat with a prepared folder as a regular chat', () => {
    const { row } = boot({ fixed: true, auto: false, autoNote: 'Ordinary', plan: 'claude', own: { fullAuto: true, originals: [] }, project: false });
    expect(row('auto').textContent).toContain('Ordinary');
    expect(row('original')).toBeNull();
  });

  const BEGUN = { chat: 'abc', leading: true }, NEW = { fixed: true }, both = [true, false];
  describe.each([
    ['Claude in a sandbox', 'claude', { claude: { folder: 'contained' } }, 'Claude can run commands here in a sandbox.'],
    ['ChatGPT', 'chatgpt', {}, 'ChatGPT can read known text files here. Web search uses cached results. Commands, folder searches and Git history are unavailable.'],
    ['Claude without one', 'claude', {}, 'This project chat can read known files. It cannot run commands here.'],
  ])('beside Full Auto of a project chat (%s)', (_, plan, commands, reads) => {
    const cases = [['before', NEW], ['after', BEGUN]].flatMap(([when, at]) => both.flatMap(auto => both.map(direct => [when, auto, direct, at])));
    it.each(cases)('says how far the commands of its tasks reach, %s the first message, Full Auto %s, direct changes %s', (_when, auto, direct, at) => {
      const { row } = boot({ ...at, auto, plan, autoNote: 'Ordinary', own: { fullAuto: true, commands, originals: direct ? [FOLDER.id] : [] } });
      expect(row('auto').querySelector('.place-note').textContent).toBe(`${reads} With Full Auto, tasks run commands without asking. These can delete files even outside a task’s own copy, including the originals, and send data over the internet. The project chat can send data over the internet without asking too.`);
      expect([row('auto'), row('original')].map(line => line.getAttribute('aria-checked'))).toEqual([String(auto), String(direct)]);
    });
  });

  it('lets the person stop a service that is still in the chat', async () => {
    const { App, row, heard } = boot({ chat: 'abc', auto: false, own: { fullAuto: false, originals: [] } });
    App.connectProjects = { of: () => [{ id: 'one', title: 'Preview', state: 'running' }], stop: vi.fn() };
    heard();
    row('stop:one').click();
    expect(App.connectProjects.stop).toHaveBeenCalledWith('abc', 'one');
  });
  it.each(['macos', 'windows', 'linux'])('explains node only for a connected Mac (%s)', platform => {
    const { menu } = boot({ platform });
    expect(menu().textContent.includes('Other apps use node too.')).toBe(platform === 'macos');
  });

  it('explains New folder in the mobile picker', () => {
    const { App, access } = boot({ handheld: true, own: { fullAuto: true } });
    access.shown = () => null;
    const row = App.connectPlace.nativeRow().children.flatMap(item => item.children || [item]).find(item => item.identity?.[1] === "own");
    expect(row.detail).toContain("Full Auto is off here");
  });

  it('shows every choice at once and marks the one that holds', () => {
    const { menu, row, access, button } = boot();
    expect([...menu().querySelectorAll('.place-row')].map(node => node.dataset.key)).toEqual([`folder:${FOLDER.id}`, `folder:${GONE.id}`, 'choose', 'own', 'all']);
    // Hints and a line to copy stand between the rows, which no menu may hold.
    expect([menu().getAttribute('role'), menu().querySelectorAll('[role^="menuitem"]').length]).toEqual(['dialog', 0]);
    expect([...menu().querySelectorAll('[aria-current="true"]')].map(node => node.dataset.key)).toEqual([`folder:${FOLDER.id}`]);
    expect(row(`folder:${GONE.id}`).disabled).toBe(true);
    row(`folder:${FOLDER.id}`).click();
    expect(access.choose).toHaveBeenCalledWith('folder', FOLDER);
    expect([menu(), button.getAttribute('aria-expanded')]).toEqual([null, 'false']);
  });

  it('asks at the computer for what is not allowed yet, and for a folder together with the access', () => {
    const first = boot({ granted: -1, own: { most: '', folders: [] }, now: { access: 'own', id: '', name: '' } });
    first.row('choose').click();
    expect(first.access.askThere).toHaveBeenLastCalledWith(DEVICE, 'access', 'folder');
    first.row('all').click();
    expect(first.access.askThere).toHaveBeenLastCalledWith(DEVICE, 'access', 'all');
    expect(first.access.choose).not.toHaveBeenCalled();
    const later = boot();
    later.row('choose').click();
    expect(later.access.askThere).toHaveBeenLastCalledWith(DEVICE, 'folder', 'folder');
  });

  it('says only that a window waits there, or what to type where none can open', () => {
    const { at, menu, heard, App } = boot({ own: { asking: 'access', wanted: 'all' } });
    expect(menu().querySelector('.place-todo').textContent).toBe('Confirm it on Mac.');
    expect(menu().querySelector('code')).toBe(null);
    at.own = { ...at.own, command: 'anything the computer says' };
    heard();
    expect(menu().querySelector('.place-todo p').textContent).toBe('Open the Terminal app on Mac, paste this and press Return:');
    expect(menu().querySelector('code').textContent).toBe('the-line access');
    menu().querySelector('.place-copy').click();
    expect(App.copyText.mock.calls[0][0]).toBe('the-line access');
    expect(boot({ platform: 'windows', own: { asking: 'access', wanted: 'all', command: 'x' } }).menu().textContent).toContain('Open PowerShell on Mac');
  });

  it('has Full Auto as a switch with one sentence, only where it means something', () => {
    expect(boot().row('auto')).toBe(null);
    const { at, access, row, heard, menu } = boot({ auto: false, autoNote: 'Claude runs commands without asking.' });
    expect([row('auto').getAttribute('role'), row('auto').getAttribute('aria-checked'), row('auto').textContent]).toEqual(['switch', 'false', 'Full AutoClaude runs commands without asking.']);
    row('auto').click();
    expect(access.setAuto).toHaveBeenLastCalledWith(true);
    expect(menu()).not.toBe(null);
    at.auto = true;
    heard();
    expect(row('auto').getAttribute('aria-checked')).toBe('true');
    row('auto').click();
    expect(access.setAuto).toHaveBeenLastCalledWith(false);
  });

  it('exchanges no row while nothing in it is new', () => {
    const { row, heard, at } = boot();
    const before = row('own');
    heard();
    expect(row('own')).toBe(before);
    at.now = { access: 'own', id: '', name: '' };
    heard();
    expect(row('own')).not.toBe(before);
    expect(row('own').getAttribute('aria-current')).toBe('true');
  });

  it('has a switch for a copy only where that is to be chosen', () => {
    expect(boot().row('copy')).toBe(null);
    const { row, access } = boot({ copy: false });
    expect([row('copy').getAttribute('role'), row('copy').getAttribute('aria-checked')]).toEqual(['switch', 'false']);
    row('copy').click();
    expect(access.setCopy).toHaveBeenCalledWith(true);
  });

  it('lets a new chat in Git choose where it works, and the branch only for a worktree of its own', () => {
    const { at, menu, row, access, heard } = boot({ work: { mode: 'auto', branches: { current: 'dev', first: 'main', names: ['side'] }, base: '' } });
    expect([row('work:auto').getAttribute('aria-current'), row('work:apart').getAttribute('aria-current'), menu().querySelector('select')]).toEqual(['true', null, null]);
    row('work:apart').click();
    expect(access.setWork).toHaveBeenCalledWith('apart');
    at.work = { ...at.work, mode: 'apart' };
    heard();
    const select = menu().querySelector('select');
    expect([select.closest('label').textContent.startsWith('Begins with'), [...select.options].map(one => one.value), select.value]).toEqual([true, ['main', 'dev', 'side'], 'main']);
    for (const name of ['dev', 'main']) { select.value = name; select.dispatchEvent(new select.ownerDocument.defaultView.Event('change')); }
    expect(access.setBase.mock.calls).toEqual([['dev'], ['main']]);
    at.work = { mode: 'apart', branches: null, base: '' };
    heard();
    expect(menu().querySelector('select')).toBe(null);
    at.work = { mode: 'apart', branches: undefined, base: '', failed: true };
    heard();
    expect(menu().textContent).toContain('The branches could not be loaded.');
  });

  it('offers no window for a new folder on a phone, which nobody could see there', () => {
    const { row, menu } = boot({ handheld: true });
    expect(row('choose')).toBe(null);
    expect(menu().textContent).toContain('You choose new folders on Mac.');
  });
});

it("reports an unattended Windows folder picker and shows a command only on failure", () => {
  const { at, menu, heard } = boot({ platform: "windows", own: { asking: "", local: { folder: "away" } } });
  expect(menu().textContent).toContain("Open consens directly on this computer");
  expect(menu().querySelector("code")).toBeNull();
  Object.assign(at.own, { asking: "folder", local: { folder: "terminal" } });
  heard();
  expect(menu().textContent).toContain("PowerShell");
});
