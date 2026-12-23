/** As much of IndexedDB as push.js and push-worker.js use: one store, `get`, `put` and `clear`. `data` is what is kept. */
export function indexedDb(data = new Map()) {
  let made = false;
  const later = work => setTimeout(work, 0);
  const store = {
    get: key => ({ result: structuredClone(data.get(key)) }),
    put: (value, key) => { data.set(key, structuredClone(value)); return {}; },
    clear: () => { data.clear(); return {}; },
  };
  return {
    data,
    open() {
      const opening = {};
      later(() => {
        opening.result = {
          createObjectStore: () => store,
          close() {},
          transaction() {
            const change = { objectStore: () => store };
            later(() => change.oncomplete?.());
            return change;
          },
        };
        if (!made) opening.onupgradeneeded?.();
        made = true;
        opening.onsuccess?.();
      });
      return opening;
    },
  };
}
