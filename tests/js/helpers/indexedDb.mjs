// The few calls of IndexedDB that static/js/device-store.js makes, over a Map
// that outlives the page: `records` holds JSON keys and copies of the values.
// `refuses: "put"`: a browser that will not write, as a throw inside the callback.
// A transaction begins when the one before it is over, across pages too.
export function database({ refuses = "" } = {}) {
  const records = new Map();
  let line = Promise.resolve();

  function transaction() {
    const waiting = [];
    let begun = false, over = false, end = null;
    const run = work => { if (begun) work(); else waiting.push(work); };
    const ask = read => {
      const asked = {};
      run(() => queueMicrotask(() => { asked.result = read(); asked.onsuccess?.(); }));
      return asked;
    };
    const all = {
      getAllKeys: () => ask(() => [...records.keys()].map(key => JSON.parse(key))),
      get: key => ask(() => structuredClone(records.get(JSON.stringify(key)))),
      put: (value, key) => {
        if (refuses === "put") throw new DOMException("refused", "DataCloneError");
        const copy = structuredClone(value); run(() => records.set(JSON.stringify(key), copy));
      },
      delete: key => run(() => records.delete(JSON.stringify(key))),
      clear: () => run(() => records.clear()),
    };
    const deal = { objectStore: () => all, abort: () => { over = true; queueMicrotask(() => { deal.onabort?.(); end(); }); } };
    all.transaction = deal;
    const before = line;
    line = new Promise(resolve => { end = resolve; });
    before.then(() => {
      begun = true;
      waiting.splice(0).forEach(work => work());
      setTimeout(() => { if (!over) { deal.oncomplete?.(); end(); } }, 1);
    });
    return deal;
  }

  const open = () => {
    const opening = { result: { createObjectStore() {}, close() {}, transaction } };
    queueMicrotask(() => opening.onsuccess());
    return opening;
  };
  return { records, open };
}
