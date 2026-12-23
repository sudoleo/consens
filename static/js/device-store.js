// =====================================================================
// device-store.js
// App.deviceStore: what an account keeps in this browser and is too large for
// local or session storage (IndexedDB). Every record belongs to the account
// that is signed in when it is written; nobody else reads it. It has an end
// date, and its area a number of records at most, the oldest go first.
//
// There is one way everything of an account goes: forget(). It runs by itself
// on sign-out, and another account's records go when somebody signs in.
// A new area needs neither a listener nor a clean-up of its own.
//
// Nothing here throws: with storage blocked or full put() answers false and
// get() null.
//
// Exports: window.App.deviceStore
//   area(name, { most, days }) -> { get(key), put(key, value), remove(key) }
//   forget()
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const DB = "consens-device";
  const STORE = "records";
  const DAY_MS = 24 * 60 * 60 * 1000;

  // Before Firebase has answered, the account this browser remembers.
  function account() {
    if (App.authState?.known) return App.authState.uid || "";
    const session = App.expectedSession?.();
    return session?.verified && session.uid || "";
  }

  function open(mode, work) {
    return new Promise((resolve, reject) => {
      const opening = window.indexedDB.open(DB, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
      opening.onerror = opening.onblocked = () => reject(opening.error || new Error("No storage"));
      opening.onsuccess = () => {
        const db = opening.result;
        const deal = db.transaction(STORE, mode);
        let result;
        work(deal.objectStore(STORE), value => { result = value; });
        deal.oncomplete = () => { db.close(); resolve(result); };
        deal.onerror = deal.onabort = () => { db.close(); reject(deal.error || new Error("No storage")); };
      };
    });
  }
  // One after the other: the last call is the last write.
  let line = Promise.resolve();
  function next(work, failed) {
    const done = line.then(work).catch(() => failed);
    line = done;
    return done;
  }

  // A record's key is [account, area, key, end]: what has to go shows without
  // reading a record. Deletes that and calls back with the keys that stay.
  function sweep(all, uid, then) {
    const asked = all.getAllKeys();
    asked.onsuccess = () => then(asked.result.filter(key => {
      const stays = key[0] === uid && key[3] > Date.now();
      if (!stays) all.delete(key);
      return stays;
    }));
  }

  function area(name, { most, days }) {
    const mine = (keys, key) => keys.filter(found => found[1] === name && (key === undefined || found[2] === key));
    return Object.freeze({
      get(key) {
        const uid = account();
        if (!uid) return Promise.resolve(null);
        return next(() => open("readonly", (all, give) => {
          const asked = all.getAllKeys();
          asked.onsuccess = () => {
            const [found] = mine(asked.result, key).filter(item => item[0] === uid && item[3] > Date.now());
            if (!found) return;
            const record = all.get(found);
            record.onsuccess = () => give(record.result);
          };
        }), null).then(value => (account() === uid ? value ?? null : null));
      },
      put(key, value) {
        const uid = account();
        if (!uid) return Promise.resolve(false);
        return next(async () => {
          // Signed out while it waited in line.
          if (account() !== uid) return false;
          await open("readwrite", all => sweep(all, uid, keys => {
            mine(keys, key).forEach(old => all.delete(old));
            mine(keys).filter(found => found[2] !== key).sort((a, b) => b[3] - a[3]).slice(most - 1).forEach(old => all.delete(old));
            all.put(value, [uid, name, key, Date.now() + days * DAY_MS]);
          }));
          return true;
        }, false);
      },
      remove(key) {
        const uid = account();
        if (!uid) return Promise.resolve(false);
        return next(async () => {
          await open("readwrite", all => sweep(all, uid, keys => mine(keys, key).forEach(old => all.delete(old))));
          return true;
        }, false);
      },
    });
  }

  function forget() {
    return next(() => open("readwrite", all => { all.clear(); }));
  }

  window.addEventListener("consensio:auth-state", () => {
    const uid = account();
    if (uid) next(() => open("readwrite", all => sweep(all, uid, () => {})));
    else forget();
  });

  App.deviceStore = Object.freeze({ area, forget });
})();
