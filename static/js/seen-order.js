// App.seenOrder: a row that stands in another order on a narrow screen changes
// it in the page as well. A screen reader and the Tab key follow the page, never
// the CSS (`order`, `column-reverse`), and would hear "Don't allow" first where
// the eye sees "Allow".
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // Rows of answers that are gone must not stay in memory for a turn of the phone.
  const watched = new Map();
  const orders = new WeakMap();

  function arrange(row, narrow) {
    const { wide, slim } = orders.get(row);
    const wanted = narrow ? slim : wide;
    if (wanted.every((child, at) => row.children[at] === child)) return;
    const held = row.contains(document.activeElement) ? document.activeElement : null;
    row.append(...wanted);
    held?.focus({ preventScroll: true });
  }

  /** `row`, its children as `slim` has them where `media` matches: reversed, unless told otherwise. */
  App.seenOrder = function (row, media, slim = [...row.children].reverse()) {
    orders.set(row, { wide: [...row.children], slim });
    if (!watched.has(media)) {
      const list = window.matchMedia?.(media) || { matches: false };
      const rows = new Set();
      watched.set(media, { list, rows });
      list.addEventListener?.("change", () => rows.forEach(ref => {
        const found = ref.deref();
        if (found) arrange(found, list.matches); else rows.delete(ref);
      }));
    }
    const { list, rows } = watched.get(media);
    rows.add(new WeakRef(row));
    arrange(row, list.matches);
    return row;
  };
})();
