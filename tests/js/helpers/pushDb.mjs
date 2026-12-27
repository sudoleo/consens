/** As much of IndexedDB as push.js and push-worker.js use: one store, `get`, `put` and `clear`. `data` is what is kept. */
export function indexedDb(data = new Map()) {
  let made = false;
  const store = {
    get: key => ({ result: structuredClone(data.get(key)) }),
    put: (value, key) => { data.set(key, structuredClone(value)); return {}; },
    clear: () => { data.clear(); return {}; },
  };
  return {
    data,
    open() {
      const opening = {};
      // Stay asynchronous without racing the page’s next timer under load.
      queueMicrotask(() => {
        opening.result = {
          createObjectStore: () => store,
          close() {},
          transaction() {
            const change = { objectStore: () => store };
            queueMicrotask(() => change.oncomplete?.());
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
