import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadScripts, ROOT } from './helpers/appWindow.mjs';

// docs/analytics.md: the core events and the tracker guards around them.
const optOut = readFileSync(path.join(ROOT, 'static/js/analytics-opt-out.js'), 'utf8');

// jsdom reports a 0x0 screen, which the tracker guard reads as "no display".
function page(url, { stored = {}, webdriver = false, screen = [1920, 1080], agent = null } = {}) {
  const dom = new JSDOM('<!doctype html><body></body>', { url, runScripts: 'outside-only' });
  const w = dom.window;
  Object.entries(stored).forEach(([key, value]) => w.localStorage.setItem(key, value));
  if (webdriver) Object.defineProperty(w.navigator, 'webdriver', { value: true });
  Object.defineProperty(w, 'screen', { value: { width: screen[0], height: screen[1] } });
  if (agent) Object.defineProperty(w.navigator, 'userAgent', { value: agent });
  const tracked = [];
  w.umami = { track: (name, data) => tracked.push([name, data]) };
  w.eval(optOut);
  return { w, tracked };
}

describe('Operator exclusion', () => {
  it('switches the operator off unless they opted in with ?notrack=0', () => {
    const plain = page('https://consens.io/app');
    plain.w.consensioAnalytics.excludeOperator();
    expect(plain.w.localStorage.getItem('umami.disabled')).toBe('1');

    const optedIn = page('https://consens.io/app?notrack=0', { stored: { 'umami.disabled': '1' } });
    expect(optedIn.w.localStorage.getItem('umami.keep')).toBe('1');
    optedIn.w.consensioAnalytics.excludeOperator();
    expect(optedIn.w.localStorage.getItem('umami.disabled')).toBe(null);
  });

  it('?notrack=1 drops an earlier opt-in', () => {
    const { w } = page('https://consens.io/?notrack=1', { stored: { 'umami.keep': '1' } });
    expect(w.localStorage.getItem('umami.keep')).toBe(null);
    expect(w.localStorage.getItem('umami.disabled')).toBe('1');
  });
});

describe('consensioBeforeSend', () => {
  it('drops automated browsers', () => {
    const { w } = page('https://consens.io/', { webdriver: true });
    expect(w.consensioBeforeSend('event', { url: 'https://consens.io/' })).toBe(false);
  });

  const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
  const send = options => page('https://consens.io/s/x', options).w.consensioBeforeSend('event', { url: 'https://consens.io/s/x' });

  it.each([
    [[1280, 1200]], [[800, 600]], [[1280, 1280]], [[1366, 1366]], [[0, 0]],
  ])('drops a crawler that reports the screen %j', screen => {
    expect(send({ screen })).toBe(false);
  });

  it('drops an Android phone that reports a desktop monitor', () => {
    expect(send({ screen: [1600, 1200], agent: ANDROID })).toBe(false);
  });

  it.each([
    [[1920, 1080], null], [[1600, 1200], null], [[1280, 800], null], [[1280, 1024], null], [[393, 852], ANDROID],
  ])('counts a visitor with the screen %j', (screen, agent) => {
    expect(send({ screen, agent }).url).toBe('https://consens.io/s/x');
  });

  it('puts back campaign tags and nothing else', () => {
    const { w } = page('https://consens.io/s/x?utm_source=linkedin&token=secret&ref=hn&focus=1');
    const payload = w.consensioBeforeSend('event', { url: 'https://consens.io/s/x' });
    expect(payload.url).toBe('https://consens.io/s/x?utm_source=linkedin&ref=hn');
  });

  it('never keeps an address that a forwarded link carries in a campaign tag', () => {
    const { w } = page('https://consens.io/?ref=someone%40example.com&utm_source=newsletter');
    expect(w.consensioBeforeSend('event', { url: 'https://consens.io/' }).url)
      .toBe('https://consens.io/?utm_source=newsletter');
  });

  it('never sends the question that titles the app tab', () => {
    const app = page('https://consens.io/app');
    expect(app.w.consensioBeforeSend('event', { url: 'https://consens.io/app', title: 'Is my rash serious? | consens.io' }).title)
      .toBe('consens.io app');
    const landing = page('https://consens.io/');
    expect(landing.w.consensioBeforeSend('event', { url: 'https://consens.io/', title: 'consens.io' }).title).toBe('consens.io');
  });

  // /app#q= carries a question (app-bootstrap.js). Should Umami's own
  // script ever keep the fragment, it still stops here.
  it('never sends a fragment, where a question link carries its text', () => {
    const { w } = page('https://consens.io/app?utm_source=shortcut');
    const payload = w.consensioBeforeSend('event', {
      url: 'https://consens.io/app#q=Is+my+rash+serious%3F', referrer: 'https://consens.io/app#?q=rash' });
    expect(payload.url).toBe('https://consens.io/app?utm_source=shortcut');
    expect(payload.referrer).toBe('https://consens.io/app');
  });

  it('leaves a URL without campaign tags alone', () => {
    const { w } = page('https://consens.io/topic-follow/confirm?token=secret');
    expect(w.consensioBeforeSend('event', { url: 'https://consens.io/topic-follow/confirm' }).url)
      .toBe('https://consens.io/topic-follow/confirm');
  });
});

describe('open_app', () => {
  function click(w, href, attrs = '') {
    w.document.body.innerHTML = `<a href="${href}" ${attrs}>go</a>`;
    const link = w.document.querySelector('a');
    link.addEventListener('click', event => event.preventDefault());
    link.click();
  }

  it('names the page and the button a visitor entered the app from', () => {
    const { w, tracked } = page('https://consens.io/');
    click(w, '/app?focus=1', 'id="landingField" data-umami-event="landing_hero_open_app"');
    expect(tracked).toEqual([['open_app', { from: 'landing', demo: false, place: 'landingField' }]]);
  });

  it('reports share pages as one source', () => {
    const { w, tracked } = page('https://consens.io/s/some-question-abc');
    click(w, '/app?focus=1');
    expect(tracked).toEqual([['open_app', { from: 'share', demo: false }]]);
  });

  it('ignores links inside the app and links elsewhere', () => {
    const inApp = page('https://consens.io/app');
    click(inApp.w, '/app/watches');
    const external = page('https://consens.io/');
    click(external.w, 'https://example.com/app');
    expect(inApp.tracked).toEqual([]);
    expect(external.tracked).toEqual([]);
  });
});

// Umami loads beside /app and does not hold its start (partials/analytics.html).
describe('an event before the tracker is there', () => {
  function app() {
    const { window: w, document: d } = loadScripts(['static/js/app-bootstrap.js'], {
      body: '<script type="text/plain" data-before-send="consensioBeforeSend"></script>',
    });
    const tracked = [];
    return { w, tracked, arrive() {
      w.umami = { track: (name, data) => tracked.push([name, data]) };
      d.querySelector('script[data-before-send]').dispatchEvent(new w.Event('load'));
    } };
  }

  it('waits for it, and is sent once', () => {
    const { w, tracked, arrive } = app();
    w.trackUmamiEvent('login', { method: 'google', email: 'someone@example.com' });
    arrive();
    w.trackUmamiEvent('ask', { mode: 'agent' });
    expect(tracked).toEqual([['login', { method: 'google' }], ['ask', { mode: 'agent' }]]);
  });

  it('does not pile up behind a blocked tracker', () => {
    const { w, tracked, arrive } = app();
    for (let i = 0; i < 50; i++) w.trackUmamiEvent('ask', { i });
    arrive();
    expect(tracked).toHaveLength(20);
  });
});

describe('ask and answer', () => {
  function harness() {
    const events = [];
    const { window } = loadScripts(['static/js/app-core.js'], {
      before: w => { w.trackUmamiEvent = (name, data) => events.push([name, data]); },
    });
    return { App: window.App, events };
  }

  it('describe an agent follow-up and a compare run in the same shape', () => {
    const { App, events } = harness();
    App.trackAsk({ config: { executionMode: 'agent', agentSettings: { reasoning_effort: 'high' } },
      conversationLockKey: 'chat-1', attachments: [], attachmentMeta: [{ name: 'a.pdf' }] });
    App.trackAsk({ config: { autoConsensus: false, deepSearch: false }, conversationLockKey: '', attachments: [] });
    expect(events).toEqual([
      ['ask', { mode: 'agent', follow_up: true, files: true, reasoning: true, source: 'typed' }],
      ['ask', { mode: 'compare', follow_up: false, files: false, reasoning: false, source: 'typed' }],
    ]);
  });

  it('name where the question came from, read once per question', () => {
    const { App, events } = harness();
    const taken = [{ source: 'example', after_login: true }];
    App.composerInvite = { takeAskContext: () => taken.shift() || { source: 'typed' } };
    const context = { config: { executionMode: 'agent' }, conversationLockKey: '', attachments: [] };
    App.trackAsk(context);
    App.trackAsk(context);
    expect(events.map(([, data]) => [data.source, data.after_login])).toEqual([['example', true], ['typed', undefined]]);
  });

  it('count only the first terminal state of a run', () => {
    const { App, events } = harness();
    const context = { config: { autoConsensus: false }, metadata: {} };
    App.trackAnswer(context, 'ok');
    App.trackAnswer(context, 'failed');
    expect(events).toEqual([['answer', { mode: 'compare', status: 'ok' }]]);
  });
});
