// The few calls of IndexedDB that static/js/device-store.js makes, over a Map
// that outlives the page: `records` holds JSON keys and copies of the values.
export function database() {
  const records = new Map();
  const later = value => { const asked = { result: value }; queueMicrotask(() => asked.onsuccess?.()); return asked; };
  const all = {
    getAllKeys: () => later([...records.keys()].map(key => JSON.parse(key))),
    get: key => later(structuredClone(records.get(JSON.stringify(key)))),
    put: (value, key) => { records.set(JSON.stringify(key), structuredClone(value)); },
    delete: key => { records.delete(JSON.stringify(key)); },
    clear: () => records.clear(),
  };
  const open = () => {
    const opening = { result: { createObjectStore() {}, close() {}, transaction() {
      const deal = { objectStore: () => all };
      setTimeout(() => deal.oncomplete?.(), 1);
      return deal;
    } } };
    queueMicrotask(() => opening.onsuccess());
    return opening;
  };
  return { records, open };
}
