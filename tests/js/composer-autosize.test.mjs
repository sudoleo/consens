import { describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// The field is measured in a hidden twin (composer-autosize.js): `measure`
// answers the twin's scrollHeight from its width and its text or hint.
function boot({ width = 350, measure = () => 52 } = {}) {
  const frames = new Map();
  let sequence = 0, onResize;
  const app = loadScripts(["static/js/composer-autosize.js"], {
    body: '<div class="chat-input-container"><textarea style="border:0;min-height:52px;max-height:180px" placeholder="Enter your question"></textarea></div>',
    before(window) {
      window.requestAnimationFrame = callback => {
        const id = ++sequence; frames.set(id, callback); return id;
      };
      window.cancelAnimationFrame = id => frames.delete(id);
      window.ResizeObserver = class {
        constructor(callback) { onResize = callback; }
        observe() {}
      };
      Object.defineProperty(window.HTMLTextAreaElement.prototype, 'scrollHeight', {
        configurable: true,
        get() { return this.classList.contains('input-field-twin') ? measure(Number.parseFloat(this.style.width), this) : 0; },
      });
    },
  });
  const field = app.document.querySelector('textarea');
  field.getBoundingClientRect = () => ({ width });
  // Every style the field went through, in order (inline style attribute).
  const styles = new app.window.MutationObserver(() => {});
  styles.observe(field, { attributes: true, attributeFilter: ['style'], attributeOldValue: true });
  const history = () => [...styles.takeRecords().map(record => record.oldValue || ''), field.getAttribute('style') || ''];
  const resize = app.window.App.initComposerAutosize(field);
  return { ...app, field, resize, frames, history,
    tick() { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback()); },
    geometry(nextWidth = width) { width = nextWidth; onResize(); },
    // Typing is measured in the frame (the next tick), once per frame.
    input(text) { field.value = text; field.dispatchEvent(new app.window.Event('input')); this.tick(); },
    type(text) { field.value = text; field.dispatchEvent(new app.window.Event('input')); },
  };
}

describe('composer autosize', () => {
  it('shrinks a wrapped placeholder when the actual width finishes changing without another viewport event', () => {
    const app = boot({ width: 90, measure: width => width < 300 ? 190 : 52 });
    app.tick();
    expect(app.field.style.height).toBe('180px');
    expect(app.field.style.overflowY).toBe('auto');
    app.geometry(350);
    expect(app.field.style.height).toBe('180px');
    app.tick();
    expect(app.field.style.height).toBe('52px');
    expect(app.field.style.overflowY).toBe('hidden');
    app.dom.window.close();
  });

  it('coalesces width observations and ignores height-only notifications from its own writes', () => {
    const app = boot(); app.tick();
    app.geometry(250); app.geometry(300); app.geometry(320);
    expect(app.frames.size).toBe(1);
    app.tick();
    app.geometry();
    expect(app.frames.size).toBe(0);
    app.field.style.height = '120px';
    app.geometry();
    expect(app.frames.size).toBe(0);
    app.dom.window.close();
  });

  it('adds the fixed insets to the scrolling text exactly once', () => {
    const app = boot({ measure: () => 44 });
    app.field.style.minHeight = '34px';
    app.field.style.borderTop = app.field.style.borderBottom = '6px solid transparent';
    app.input('One\nTwo');
    expect(app.field.style.height).toBe('56px');
    app.dom.window.close();
  });

  it('folds a desktop follow-up only when it fits between the tools with room to spare', () => {
    const app = boot({ width: 172, measure: (width, twin) => twin.value.length * 10 > width ? 74 : 52 });
    app.window.matchMedia = query => ({ matches: query.includes('min-width') });
    const row = app.field.parentElement;
    row.style.columnGap = '6px';
    app.field.style.fontSize = '16px';
    row.insertAdjacentHTML('beforeend', '<div class="composer-lead"></div><div class="composer-models"></div>');
    row.querySelector('.composer-lead').getBoundingClientRect = () => ({ right: 36, width: 36 });
    row.querySelector('.composer-models').getBoundingClientRect = () => ({ left: 220, width: 100 });
    app.input('x'.repeat(19));
    expect(row.classList.contains('is-multiline')).toBe(true);
    app.geometry(350);
    app.input('x'.repeat(16));
    expect(row.classList.contains('is-multiline')).toBe(true);
    app.input('x'.repeat(15));
    expect(row.classList.contains('is-multiline')).toBe(false);
    app.dom.window.close();
  });

  it('keeps a stacked composer in its multiline form until empty', () => {
    let height = 52;
    const app = boot({ measure: () => height }); app.tick();
    height = 440; app.input('Several lines');
    expect(app.field.style.height).toBe('180px');
    expect(app.field.style.overflowY).toBe('auto');
    expect(app.field.parentElement.classList.contains('is-multiline')).toBe(true);
    height = 52; app.input('Shorter');
    expect(app.field.parentElement.classList.contains('is-multiline')).toBe(true);
    app.input('');
    expect(app.field.parentElement.classList.contains('is-multiline')).toBe(false);
    expect(app.field.style.height).toBe('52px');
    expect(app.field.style.overflowY).toBe('hidden');
    app.dom.window.close();
  });

  it('opens for a suggested message and stays open while something else is written', () => {
    const app = boot({ measure: (_width, twin) => twin.value.length > 20 ? 78 : 52 });
    app.window.App.nextMessage = { text: () => 'A message of more than twenty letters' };
    const open = () => app.field.parentElement.classList.contains('is-multiline');
    app.resize();
    expect(open()).toBe(false);
    app.field.classList.add('has-next-message');
    app.resize();
    expect([open(), app.field.style.height, app.field.value]).toEqual([true, '78px', '']);
    app.field.classList.remove('has-next-message');
    app.input('No');
    expect(open()).toBe(true);
    app.input('');
    expect([open(), app.field.style.height]).toEqual([false, '52px']);
  });

  it('measures the text, not the field: the field never shrinks for a moment (Apple audit A12, B5)', () => {
    const seen = [];
    const app = boot({ measure: (_, twin) => { seen.push(twin.value || twin.placeholder); return twin.value.length > 20 ? 76 : 52; } });
    app.tick();
    app.history();
    app.input('A first letter');
    app.input('A question that runs onto a second line');
    // Only the heights it settles on, never 0 px or another stand-in.
    const heights = app.history().map(style => /(?:^|;\s*)height: ([^;]+)/.exec(style)?.[1]).filter(Boolean);
    expect([...new Set(heights)]).toEqual(['52px', '76px']);
    expect(seen.at(-1)).toBe('A question that runs onto a second line');
    // An empty field is as tall as its hint.
    app.input('');
    expect(seen.at(-1)).toBe('Enter your question');
    app.dom.window.close();
  });

  it('measures typing once per frame, after the rest of the task wrote (Apple audit D3)', () => {
    let measured = 0;
    const app = boot({ measure: () => { measured += 1; return 52; } });
    app.tick();
    measured = 0;
    app.type('A'); app.type('An'); app.type('');
    expect(measured).toBe(0);
    app.tick();
    expect(measured).toBe(1);
    app.dom.window.close();
  });

  it('keeps the draft at its measured width while the field glides out of a narrower chat', () => {
    const widths = [];
    const app = boot({ measure: width => { widths.push(width); return width < 345 ? 96 : 74; } });
    app.type('A saved draft');
    app.tick();
    app.document.body.classList.add('composer-gliding');
    for (const width of [310, 329, 344, 350]) {
      app.geometry(width);
      app.tick();
      expect(app.field.style.height).toBe('74px');
    }
    expect(widths).toEqual([350]);
    app.document.body.classList.remove('composer-gliding');
    app.geometry(320);
    app.tick();
    expect(app.field.style.height).toBe('96px');
    app.dom.window.close();
  });

  it('shares one measurement across early startup, app init, typing and a width change', () => {
    let measured = 0;
    const app = boot({ measure: () => { measured++; return 52; } });
    expect(app.window.App.initComposerAutosize(app.field)).toBe(app.resize);
    app.type("x"); app.geometry(320); app.tick();
    expect(measured).toBe(1);
    app.type("xy"); app.geometry(300); app.tick();
    expect(measured).toBe(2);
    app.type("xyz"); app.resize(); app.tick();
    expect(measured).toBe(3);
    app.dom.window.close();
  });

  it('opens the fixed height phone pill without creating a measurement field before focus', () => {
    const app = boot({ measure: () => 76 });
    app.field.style.minHeight = app.field.style.maxHeight = '38px';
    app.tick();
    expect(app.document.querySelector('.input-field-twin')).toBeNull();
    expect(app.field.style.height).toBe('38px');
    app.field.style.maxHeight = '180px';
    app.resize();
    expect(app.field.style.height).toBe('76px');
    app.dom.window.close();
  });

  it('keeps single line edits out of the twin and measures the first wrap', async () => {
    let measured = 0, content = 52;
    const app = boot({ measure: () => { measured++; return content; } });
    app.tick();
    Object.defineProperty(app.field, "clientHeight", { value: 52 });
    Object.defineProperty(app.field, "offsetHeight", { value: 52 });
    Object.defineProperty(app.field, "scrollHeight", { get: () => content });
    for (let i = 1; i <= 20; i++) app.input("w".repeat(i));
    app.field.placeholder = "Send a follow-up";
    await Promise.resolve();
    expect(measured).toBe(1);
    content = 76;
    app.input("w".repeat(21));
    expect(app.field.style.height).toBe("76px");
    app.dom.window.close();
  });

  it('does not lay out a long draft twice at maximum height, but still shrinks and rewraps it', () => {
    let reads = 0, content = 52;
    const app = boot({ measure: () => { reads++; return content; } });
    app.tick();
    content = 1500;
    app.input("A long draft ".repeat(450));
    expect(app.field.style.height).toBe("180px");
    Object.defineProperties(app.field, {
      clientHeight: { value: 180 }, offsetHeight: { value: 180 }, scrollHeight: { get: () => content },
    });
    reads = 0;
    app.input(app.field.value + "more");
    expect(reads).toBe(0);
    app.geometry(410);
    app.tick();
    expect(reads).toBe(1);
    content = 78;
    app.input("Two lines.");
    expect(app.field.style.height).toBe("78px");
    expect(app.field.style.overflowY).toBe("hidden");
    app.dom.window.close();
  });

  it('grows softly only while typing; a width or state change is instant', () => {
    let height = 52;
    const app = boot({ measure: () => height });
    const instant = () => app.history().some(style => /transition: none/.test(style));
    app.tick();
    expect(instant()).toBe(true);
    height = 76; app.input('Two lines of text in the start field');
    expect(app.field.style.height).toBe('76px');
    expect(instant()).toBe(false);
    height = 100; app.window.dispatchEvent(new app.window.Event('resize'));
    expect(app.field.style.height).toBe('100px');
    expect(instant()).toBe(true);
    // The transition is handed back to the stylesheet each time.
    expect(app.field.style.transition).toBe('');
    app.dom.window.close();
  });

  it('sizes a field before anything is installed (app-bootstrap.js, first frame)', () => {
    const app = loadScripts(["static/js/composer-autosize.js"], {
      body: '<div class="chat-input-container"><textarea style="border:0;min-height:52px;max-height:180px"></textarea></div>',
      before(window) {
        Object.defineProperty(window.HTMLTextAreaElement.prototype, 'scrollHeight', {
          configurable: true, get() { return this.classList.contains('input-field-twin') ? 120 : 0; } });
      },
    });
    const field = app.document.querySelector('textarea');
    field.getBoundingClientRect = () => ({ width: 300 });
    field.value = 'A question waiting for the sign-in';
    app.window.App.sizeQuestionInput(field);
    expect(field.style.height).toBe('120px');
    expect(field.parentElement.classList.contains('is-multiline')).toBe(true);
    // The twin is not part of the page for anyone else.
    const twin = app.document.querySelector('.input-field-twin');
    expect(twin.getAttribute('aria-hidden')).toBe('true');
    expect(twin.tabIndex).toBe(-1);
    expect(twin.id).toBe('');
    app.dom.window.close();
  });

  it('ignores the same hint written again while the field grows', async () => {
    let measured = 0;
    const app = boot({ measure: () => { measured += 1; return 52; } });
    app.tick();
    measured = 0;
    app.field.placeholder = 'Enter your question';
    await Promise.resolve();
    expect(measured).toBe(0);
    app.dom.window.close();
  });

  it('still responds to placeholder changes and explicit viewport changes', async () => {
    const app = boot({ measure: (_, twin) => twin.placeholder.length > 30 ? 190 : 52 });
    app.tick();
    app.field.placeholder = 'A long authentication instruction for an empty input';
    await Promise.resolve();
    expect(app.field.style.height).toBe('180px');
    app.field.placeholder = 'Question';
    await Promise.resolve();
    expect(app.field.style.height).toBe('52px');
    app.field.style.maxHeight = '40px'; app.field.style.minHeight = '20px';
    app.window.dispatchEvent(new app.window.Event('resize'));
    expect(app.field.style.height).toBe('40px');
    expect(app.field.style.overflowY).toBe('auto');
    app.dom.window.close();
  });

  it('measures nothing while the field is not shown (Watches hides the chat column)', () => {
    // At width 0 every word of the twin breaks onto its own line.
    const app = boot({ measure: width => width > 0 ? 52 : 900 });
    app.tick();
    app.input('Is that right?');
    expect(app.field.parentElement.classList.contains('is-multiline')).toBe(false);
    app.geometry(0); app.tick();
    app.window.dispatchEvent(new app.window.Event('resize'));
    // Back in the chat the one-line question keeps its one-line form.
    app.geometry(350); app.tick();
    expect(app.field.parentElement.classList.contains('is-multiline')).toBe(false);
    expect(app.field.style.height).toBe('52px');
    app.dom.window.close();
  });

  // Chrome brings the caret of the sticky composer into view as if it stood
  // at the page's end: 42px further down with every key.
  it('keeps the page where it was while the composer in view is typed in', () => {
    const app = boot(); app.tick();
    const { window } = app;
    let y = 400, bottom = 752;
    const writes = [];
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => y });
    Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => 800 });
    window.scrollTo = options => { writes.push(options.top); y = options.top; };
    app.field.getBoundingClientRect = () => ({ width: 350, top: bottom - 52, bottom, height: 52 });
    const key = () => app.field.dispatchEvent(new window.InputEvent('beforeinput', { inputType: 'insertText', data: 'a' }));
    const browserScroll = to => { y = to; window.dispatchEvent(new window.Event('scroll')); };

    key(); browserScroll(442);
    expect(writes).toEqual([400]);
    expect(y).toBe(400);
    // The frame after the key ends the guard: the reader's own scroll stays.
    app.tick(); browserScroll(520);
    expect(writes).toEqual([400]);
    for (const type of ["wheel", "touchmove"]) {
      key();
      window.dispatchEvent(new window.Event(type));
      browserScroll(y - 20);
      app.tick();
    }
    expect(y).toBe(480);
    expect(writes).toEqual([400]);
    // A field under a phone's keyboard is the browser's to bring into view.
    bottom = 900;
    key(); browserScroll(600);
    expect(writes).toEqual([400]);
    app.dom.window.close();
  });

  // Chrome moves the page at once and reports it only in the frame: a second
  // key in the same frame finds the page already moved by the first.
  it('keeps the place from before the first of several keys in one frame', () => {
    const app = boot(); app.tick();
    const { window } = app;
    let y = 400;
    const writes = [];
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => y });
    Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => 800 });
    window.scrollTo = options => { writes.push(options.top); y = options.top; };
    app.field.getBoundingClientRect = () => ({ width: 350, top: 700, bottom: 752, height: 52 });
    const key = () => {
      app.field.dispatchEvent(new window.InputEvent('beforeinput', { inputType: 'insertText', data: 'a' }));
      y += 42;
    };

    key(); key(); key();
    window.dispatchEvent(new window.Event('scroll'));
    expect(writes).toEqual([400]);
    expect(y).toBe(400);
    // The next frame's keys start from where the page is then.
    app.tick();
    key(); key();
    window.dispatchEvent(new window.Event('scroll'));
    expect(writes).toEqual([400, 400]);
    app.dom.window.close();
  });
});
