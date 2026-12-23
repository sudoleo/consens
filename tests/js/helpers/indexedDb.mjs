// The few calls of IndexedDB that static/js/device-store.js makes, over a Map
// that outlives the page: `records` holds JSON keys and copies of the values.
// A transaction begins when the one before it is over, across pages too.
export function database() {
  const records = new Map();
  let line = Promise.resolve();

  function transaction() {
    const waiting = [];
    let begun = false, end = null;
    const run = work => { if (begun) work(); else waiting.push(work); };
    const ask = read => {
      const asked = {};
      run(() => queueMicrotask(() => { asked.result = read(); asked.onsuccess?.(); }));
      return asked;
    };
    const all = {
      getAllKeys: () => ask(() => [...records.keys()].map(key => JSON.parse(key))),
      get: key => ask(() => structuredClone(records.get(JSON.stringify(key)))),
      put: (value, key) => { const copy = structuredClone(value); run(() => records.set(JSON.stringify(key), copy)); },
      delete: key => run(() => records.delete(JSON.stringify(key))),
      clear: () => run(() => records.clear()),
    };
    const deal = { objectStore: () => all };
    const before = line;
    line = new Promise(resolve => { end = resolve; });
    before.then(() => {
      begun = true;
      waiting.splice(0).forEach(work => work());
      setTimeout(() => { deal.oncomplete?.(); end(); }, 1);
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
