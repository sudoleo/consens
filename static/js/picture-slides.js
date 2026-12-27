// App.pictureSlides: the pictures of a chat one beside the other in the
// viewer, as in a slideshow (attachment-viewer.js). The picture on show lies
// in the body, its neighbours wait beside it out of sight. A finger moves them
// along with it, two fingers on a trackpad too, and letting go turns the page
// or lets it slide back; at the ends the pictures give a little and return.
// The arrows keep their place whatever the picture's size, so one can click on
// without looking, and the small pictures below lead to any of them.
//
// create({ body, prev, next, strip, open, zoomed, paint, small, go }) ->
// { page, turnTo, hold, take, side, show, opened, settled, clear }. The host paints the
// picture on show itself; `paint(item)` gives the <img> of a neighbour or null
// while there is nothing of it yet, `small(item, ask)` the address of its
// small picture (see agentWorkspace.pictureOnPage) and `go(index)` opens one.
(() => {
  'use strict';
  const App = window.App = window.App || {};
  // Between two pictures that fill the width.
  const GAP = 24;
  // So far a finger may tremble before it is a direction.
  const SLOP = 8;
  // Letting go turns the page past this share of the width, or with this
  // speed in px/ms however short the way was.
  const TURN_SHARE = 0.3;
  const TURN_SPEED = 0.35;
  // A trackpad needs less: its way is not seen as the finger's.
  const WHEEL_TURN = 70;
  // The wheel events of one gesture come closer together than this, its
  // momentum included, and that only gets slower: one that grows again by so
  // much is a new gesture.
  const WHEEL_QUIET = 130;
  const WHEEL_FRESH = 12;
  const WHEEL_LEAST = 220;
  const NUDGE = 22;
  // So many small pictures on each side of the one shown load; the others
  // show what the chat has of them already.
  const NEAR = 6;

  const SMALL = 'attachment-viewer-small';
  const reduced = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

  // -1, 0 or 1: where a swipe leads that left the picture at `x`. The finger's
  // own way counts for its speed: a picture caught on its way in is not in
  // its place yet, and a second quick swipe still turns one page more.
  function turn(x, speed, width, way = x) {
    if (Math.abs(speed) > TURN_SPEED && Math.sign(speed) === Math.sign(way)) return -Math.sign(way);
    return Math.abs(x) > width * TURN_SHARE ? -Math.sign(x) : 0;
  }
  // Where nothing comes any more the picture follows less and less.
  const rubber = (x, width) => Math.sign(x) * (1 - 1 / (Math.abs(x) * 0.55 / (width || 1) + 1)) * (width || 1) * 0.5;

  function create({ body, prev, next, strip, open, zoomed, paint, small, go }) {
    const layer = document.createElement('div');
    layer.className = 'attachment-viewer-sides';
    layer.setAttribute('aria-hidden', 'true');
    // Beside the picture shown: its place counted from there (1 is the next), and which one it is.
    let sides = [];
    let items = null, index = 0;
    let drag = null, wheel = null;
    let gliding = 0;

    const current = () => body.querySelector(':scope > .attachment-viewer-image');
    const width = () => body.clientWidth || 0;
    const step = () => width() + GAP;
    const has = way => Boolean(items?.[index + way]);

    // ---- Where everything stands ----------------------------------------------
    function put(x) {
      const now = current();
      if (now) now.style.translate = x ? `${x}px` : '';
      for (const one of sides) one.img.style.translate = `${x + one.place * step()}px`;
    }
    // Where the picture is on screen right now, also on its way; it stops there.
    function halt() {
      const now = current();
      const x = now ? parseFloat(getComputedStyle(now).translate) || 0 : 0;
      clearTimeout(gliding);
      gliding = 0;
      body.classList.remove('is-sliding');
      put(x);
      return x;
    }
    function glide(x = 0, then) {
      const ms = App.motion?.ms?.('layer') ?? 320;
      if (reduced()) { put(0); arrived(); return; }
      void body.offsetWidth;
      body.classList.add('is-sliding');
      put(x);
      clearTimeout(gliding);
      gliding = setTimeout(then || arrived, then ? ms / 3 : ms + 40);
    }
    function arrived() {
      clearTimeout(gliding);
      gliding = 0;
      body.classList.remove('is-sliding');
      for (const one of sides.filter(one => Math.abs(one.place) > 1)) drop(one);
      if (!drag) settled();
    }
    function drop(one) {
      one.img.remove();
      sides = sides.filter(other => other !== one);
    }
    // The neighbours of the picture shown, as far as there is something of them.
    // While pictures move none is exchanged under the eye.
    function settled() {
      if (!items || !open() || gliding || drag?.moved) return;
      for (const place of [1, -1]) {
        const item = items[index + place];
        const there = sides.find(one => one.place === place);
        if (there && there.id === item?.fileId) continue;
        if (there) drop(there);
        const img = item && paint(item);
        if (img) add(img, item.fileId, place);
      }
    }
    function add(img, id, place) {
      if (!layer.isConnected) body.prepend(layer);
      img.classList.remove('attachment-viewer-image');
      img.classList.add('attachment-viewer-side');
      img.alt = '';
      img.style.translate = `${place * step()}px`;
      layer.append(img);
      sides.push({ img, id, place });
    }

    // ---- One picture on ---------------------------------------------------------
    // `swap` has the host show the picture at `at`; the one before stays in
    // sight and leaves to the other side.
    function page(at, swap) {
      const way = Math.sign(at - index);
      const x = halt();
      // Further than the next one: what waits there is another picture.
      if (Math.abs(at - index) > 1) for (const one of sides) drop(one);
      swap();
      for (const one of sides) one.place -= way;
      if (reduced() || !current()) { put(0); arrived(); return; }
      put(x + way * step());
      glide();
    }
    function hold(img, id) {
      for (const one of sides.filter(one => one.id === id)) drop(one);
      img.style.transform = '';
      add(img, id, 0);
      img.style.translate = '';
    }
    function take(id) {
      const one = sides.find(other => other.id === id);
      if (!one) return null;
      drop(one);
      one.img.classList.remove('attachment-viewer-side');
      one.img.style.translate = '';
      return one.img;
    }
    // Nothing comes there any more: the picture gives a little and returns.
    function nudge(way) {
      if (reduced() || !current()) return;
      halt();
      glide(-way * NUDGE, () => glide());
    }
    function turnTo(way) {
      if (has(way)) go(index + way);
      else nudge(way);
    }
    const follow = x => put(x && !has(-Math.sign(x)) ? rubber(x, width()) : x);

    // ---- A finger -----------------------------------------------------------------
    const still = () => Boolean(body.closest('[data-sheet-dragging]'));
    function onDown(event) {
      if (event.isPrimary === false) { letGo(); return; }
      if (!items || event.pointerType === 'mouse' || zoomed()) { drag = null; return; }
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, from: 0, moved: false, way: [] };
      // A finger on a picture still on its way catches it.
      if (gliding) { drag.from = halt(); drag.moved = Boolean(drag.from); }
    }
    function onMove(event) {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < SLOP) return;
        // Up or down belongs to the page (a phone closes it with a pull).
        if (Math.abs(dx) <= Math.abs(dy) || still()) { drag = null; return; }
        drag.moved = true;
        // From here on, so the picture does not jump by what the finger trembled.
        drag.x += Math.sign(dx) * SLOP;
      }
      drag.way.push({ x: event.clientX, t: event.timeStamp });
      if (drag.way.length > 5) drag.way.shift();
      follow(drag.from + event.clientX - drag.x);
    }
    function onUp(event) {
      if (!drag || event.pointerId !== drag.id) return;
      onMove(event);
      const done = drag;
      drag = null;
      if (!done?.moved) { settled(); return; }
      const [first, last] = [done.way[0], done.way.at(-1)];
      const speed = first && last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0;
      const own = event.clientX - done.x;
      // A tap on a picture on its way in lets it go on.
      const way = Math.abs(own) < SLOP ? 0 : turn(done.from + own, speed, width(), own);
      if (way && has(way)) go(index + way);
      else glide();
    }
    // A second finger pinches: the picture stands where it belongs before it is measured.
    function letGo() {
      if (drag?.moved || gliding) { halt(); put(0); }
      drag = null;
    }

    // ---- A trackpad ------------------------------------------------------------------
    function onWheel(event) {
      if (!items || event.ctrlKey || zoomed() || strip?.contains(event.target)) return;
      const across = event.deltaX, size = Math.abs(across);
      const now = event.timeStamp;
      const mine = size > Math.abs(event.deltaY);
      if (!mine && !wheel) return;
      // Otherwise the browser goes back a page.
      event.preventDefault();
      if (wheel?.done && now - wheel.at > WHEEL_LEAST && size > wheel.least * 2 + WHEEL_FRESH) end();
      wheel ||= { sum: 0, done: false, at: 0, least: Infinity, timer: 0 };
      clearTimeout(wheel.timer);
      wheel.timer = setTimeout(() => { const waiting = wheel && !wheel.done; end(); if (waiting) glide(); }, WHEEL_QUIET);
      if (wheel.done) { wheel.least = Math.min(wheel.least, size); return; }
      if (!wheel.sum && gliding) halt();
      wheel.sum -= across * (event.deltaMode === 1 ? 16 : 1);
      const way = -Math.sign(wheel.sum);
      if (Math.abs(wheel.sum) <= WHEEL_TURN) { follow(wheel.sum); return; }
      wheel.done = true;
      wheel.at = now;
      wheel.least = size;
      if (has(way)) go(index + way);
      else glide();
    }
    function end() {
      clearTimeout(wheel?.timer);
      wheel = null;
    }

    // ---- The small pictures -------------------------------------------------------------
    function buildStrip() {
      if (!strip) return;
      strip.hidden = !items;
      strip.replaceChildren(...(items || []).map((item, at) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = SMALL;
        button.setAttribute('data-i18n-skip', '');
        button.setAttribute('aria-label', App.t?.('Picture {number} of {all}', { number: at + 1, all: items.length }) ?? `${at + 1} / ${items.length}`);
        button.addEventListener('click', () => go(at));
        return button;
      }));
    }
    function markStrip(jump) {
      if (!strip || !items) return;
      const focused = strip.contains(document.activeElement);
      [...strip.children].forEach((button, at) => {
        const here = at === index;
        if (here) button.setAttribute('aria-current', 'true'); else button.removeAttribute('aria-current');
        // One stop for Tab: the arrow keys turn the pages.
        button.tabIndex = here ? 0 : -1;
        if (!button.firstChild) fill(button, items[at], Math.abs(at - index) <= NEAR);
      });
      const here = strip.children[index];
      if (!here) return;
      if (focused) here.focus({ preventScroll: true });
      strip.scrollTo?.({ left: here.offsetLeft - (strip.clientWidth - here.offsetWidth) / 2,
        behavior: jump || reduced() ? 'auto' : 'smooth' });
    }
    function fill(button, item, ask) {
      const found = small(item, ask);
      if (!found || button._asked) return;
      if (typeof found !== 'string') button._asked = true;
      Promise.resolve(found).then(src => {
        button._asked = false;
        if (!src || button.firstChild) return;
        const img = document.createElement('img');
        img.alt = '';
        img.decoding = 'async';
        img.src = src;
        button.append(img);
        if (open() && items) settled();
      });
    }

    // ---- The gallery ----------------------------------------------------------------------
    // The pictures there are and the one the host is showing now.
    function show(list, at) {
      const fresh = list !== items;
      items = list;
      index = at;
      for (const [button, way] of [[prev, -1], [next, 1]]) {
        if (!button) continue;
        button.hidden = !items;
        // Not `disabled`: it would lose the focus under a hand that clicks on.
        button.setAttribute('aria-disabled', String(!has(way)));
      }
      if (fresh) buildStrip();
      markStrip(fresh);
    }
    function fitted() {
      // Neighbours can already be in place at the loading card's width.
      if (!gliding && !drag?.moved) put(0);
      markStrip(true);
    }
    function opened() {
      markStrip(true);
      settled();
    }
    function clear() {
      clearTimeout(gliding);
      gliding = 0;
      drag = null;
      end();
      body.classList.remove('is-sliding');
      for (const one of sides) one.img.remove();
      sides = [];
      layer.remove();
    }

    prev?.addEventListener('click', () => turnTo(-1));
    next?.addEventListener('click', () => turnTo(1));
    // Before the picture's own (image-zoom.js), which measures it on a pinch.
    body.addEventListener('pointerdown', onDown, true);
    body.addEventListener('pointermove', onMove);
    body.addEventListener('pointerup', onUp);
    body.addEventListener('pointercancel', event => { if (drag?.id === event.pointerId) { const { moved } = drag; drag = null; if (moved) glide(); } });
    body.parentElement?.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('resize', () => {
      if (!items || !open()) return;
      clearTimeout(gliding);
      gliding = 0;
      body.classList.remove('is-sliding');
      for (const one of [...sides]) drop(one);
      put(0);
      requestAnimationFrame(settled);
    });
    return { page, hold, take, fitted, turnTo, show, opened, settled, clear, side: id => sides.find(one => one.id === id)?.img || null, layer };
  }

  App.pictureSlides = { create, turn, rubber };
})();
