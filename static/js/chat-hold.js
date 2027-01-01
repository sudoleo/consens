// The text in view stays where it is, whatever happens above it.
//
// Most changes above the reader say so and move the page along themselves
// (chat-scroll.js preserveAbove, far-turns.js, thread-history.js). This one is
// for all that do not: a line over a question that names the next model, a
// picture or a formula that comes late, a card in an older answer. It knows the
// first thing in view and where that stands in the page, and when it stands
// elsewhere after a layout, the page moves by the difference before anything is
// painted.
//
// In the app's own chat, and in a browser while the page follows an answer. A
// browser may do this by itself (overflow-anchor), but older versions of iOS do
// not know it, and newer ones let go of the text while the page coasts; where
// this does it, that is switched off (chat-scroll.css), or both would move the
// page.
(function (window, document) {
  "use strict";
  const App = window.App = window.App || {};
  // What stands for turns that are not built has no text to keep, and the field
  // and the room above it belong to the window.
  const NOT_TEXT = ".thread-earlier, .input-section, .chat-scroll-reserve, .visually-hidden";
  // What stands below a picture that began above the window goes by its height.
  const DRAWN = "img, svg, canvas, video, iframe"; // i18n-ignore
  const DEPTH = 14;
  let held = null, chosen = null;

  const on = () => document.documentElement.classList.contains("native-chat")
    || document.body.classList.contains("chat-scroll-attached");

  // Where it is laid out, without what a glide draws elsewhere for a moment.
  function laidAt(node) {
    let top = 0;
    for (let at = node; at instanceof window.HTMLElement; at = at.offsetParent) top += at.offsetTop;
    return top;
  }
  // The first thing that begins in view. One that began before it only counts
  // with nothing in it to go by: what it holds above the window can grow.
  function firstIn(parent, edge, depth = 0) {
    const inView = [];
    for (const child of parent.children) {
      if (!(child instanceof window.HTMLElement)) continue;
      const box = child.getBoundingClientRect();
      if (box.height < 1 || box.bottom <= edge || box.top >= window.innerHeight || child.matches(NOT_TEXT)
          || (box.top < edge && child.matches(DRAWN))) continue;
      if (/^(static|relative|)$/.test(window.getComputedStyle(child).position)) inView.push({ node: child, top: box.top });
    }
    inView.sort((one, other) => one.top - other.top);
    for (const one of inView) {
      if (one.top >= edge || depth >= DEPTH || !one.node.firstElementChild) return one;
      const inside = firstIn(one.node, edge, depth + 1);
      if (inside) return inside;
    }
    return null;
  }
  function pick() {
    if (chosen && window.performance.now() < chosen.until && chosen.node.isConnected) {
      const box = chosen.node.getBoundingClientRect();
      if (box.height) return { node: chosen.node, top: box.top };
    }
    chosen = null;
    const column = document.querySelector(".container");
    if (!column?.getClientRects().length) return null;
    // Under the bar at the top, where the text begins.
    return firstIn(column, parseFloat(window.getComputedStyle(column).paddingTop) || 0);
  }
  const place = y => App.chatScroll.settled?.(y) ?? y;
  // From here on this is where everything belongs.
  function accept() {
    held = null;
    if (!on() || !App.chatScroll?.holds?.()) return;
    const found = pick(), y = window.scrollY;
    if (found) held = { node: found.node, at: found.top + y, laid: laidAt(found.node), y: place(y) };
  }
  function check() {
    const was = held;
    if (was && on() && App.chatScroll?.holds?.() && was.node.isConnected && was.node.getClientRects().length) {
      const y = window.scrollY, moved = place(y) - was.y;
      let shift = was.node.getBoundingClientRect().top + y - was.at;
      // To a part of a pixel where it stood still. A glide that went on since
      // then is no change above the text, and no part of one.
      const laid = laidAt(was.node) - was.laid;
      if (Math.abs(laid) < 1) shift = 0;
      else if (Math.abs(shift - laid) > 1) shift = laid;
      // Whoever made the change can have moved the page already.
      if (Math.abs(shift) > .5 && y > 0 && Math.abs(moved - shift) > 1) {
        // A page that got too short was taken back by the browser, a part of the way.
        const root = document.scrollingElement || document.documentElement;
        if (shift < 0 && moved < 0 && y >= root.scrollHeight - window.innerHeight - 1) shift -= Math.max(moved, shift);
        App.chatScroll.carry(shift);
      }
    }
    accept();
  }
  // For a while `node` is what stays, though more begins in view above it: the
  // button under the finger, while the text over it folds.
  function stay(node, ms) {
    check();
    chosen = { node, until: window.performance.now() + ms };
    accept();
  }
  // `change` puts something over `node`, which is in view. It opens its own
  // room: `node` and what follows stay, what stands above glides up.
  function keep(node, change) {
    const box = node?.isConnected && on() && App.chatScroll?.holds?.() ? node.getBoundingClientRect() : null;
    if (!box?.height || box.bottom <= 0 || box.top >= window.innerHeight || window.scrollY <= 0) { change(); return; }
    const held = () => {
      const top = node.getBoundingClientRect().top;
      change();
      const shift = node.isConnected ? node.getBoundingClientRect().top - top : 0;
      if (Math.abs(shift) > .5) App.chatScroll.carry(shift);
      accept();
    };
    if (App.threadGlide?.fits(node)) App.threadGlide.run(node.parentElement, held);
    else held();
  }
  window.addEventListener("scroll", check, { passive: true });
  App.chatHold = Object.freeze({ check, accept, keep, stay });
})(window, document);
