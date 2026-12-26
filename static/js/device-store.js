// =====================================================================
// device-store.js
// App.deviceStore: what an account keeps in this browser and is too large for
// local or session storage (IndexedDB). Every record belongs to the account
// that is signed in when it is written; nobody else reads it. It has an end
// date, and its area a number of records at most and, where it says so, of
// characters. The oldest go first; in a `strict` area nothing goes for
// something new, which put() then refuses.
//
// There is one way everything of an account goes: forget(). It runs by itself
// on sign-out, and another account's records go when somebody signs in.
// A new area needs neither a listener nor a clean-up of its own.
//
// A session that ended without a logout in this browser empties the store as
// well, for the next person at a shared computer. What an area marks as
// `aside` then waits in this page's memory, for a day at most, and lies here
// again once the same account is back.
//
// Nothing here throws: with storage blocked or full put() answers false and
// get() null.
//
// Exports: window.App.deviceStore
//   area(name, { most, days, chars, strict, aside }) -> {
//     get(key), put(key, value, active?), // active keys are evicted last
//     remove(key),        a key, or what says of a key whether it goes
//     all(),              [[key, value]], the oldest first
//     change(key, next),  next(value or null) gives the new value, null to
//                         delete it, undefined to leave it; one step for every
//                         tab. Resolves to {before, after}, null if nothing changed.
//   }
//   forget()
//   setAside(uid)  this account's session ended by itself (composer-drafts.js)
//   holding()      something waits in memory that a reload would lose
//   account()      whose records these are right now, "" for nobody
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const DB = "consens-device";
  const STORE = "records";
  const DAY_MS = 24 * 60 * 60 * 1000;

  // Firebase names the account a moment before the page announces it (`known`),
  // and what is shown first already asks then. Before that it is the account
  // this browser remembers.
  function account() {
    if (App.authState?.known || App.authState?.uid) return App.authState.uid || "";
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

  // A record's key is [account, area, key, end, size]: what has to go shows
  // without reading a record. Deletes that and calls back with the keys that stay.
  function sweep(all, uid, then) {
    const asked = all.getAllKeys();
    asked.onsuccess = () => then(asked.result.filter(key => {
      const stays = key[0] === uid && key[3] > Date.now();
      if (!stays) all.delete(key);
      return stays;
    }));
  }

  const sizeOf = value => (typeof value === "string" ? value : JSON.stringify(value)).length;

  const asides = new Set();
  function area(name, { most, days, chars = 0, strict = false, aside = false }) {
    if (aside) asides.add(name);
    const mine = (keys, key) => keys.filter(found => found[1] === name
      && (key === undefined || (typeof key === "function" ? key(found[2]) : found[2] === key)));
    const alive = (keys, uid, key) => mine(keys, key).filter(item => item[0] === uid && item[3] > Date.now());

    // What has to go so that a record of this size fits; null if it cannot.
    function room(others, size, active) {
      if (chars && size > chars) return null;
      const gone = [];
      let count = others.length + 1, sum = size + others.reduce((all, key) => all + (key[4] || 0), 0);
      const rank = key => active?.has(key[2]) ? 1 : 0;
      for (const old of [...others].sort((a, b) => rank(a) - rank(b) || a[3] - b[3])) {
        if (count <= most && (!chars || sum <= chars)) break;
        gone.push(old);
        count -= 1;
        sum -= old[4] || 0;
      }
      return strict && gone.length ? null : gone;
    }

    return Object.freeze({
      get(key) {
        const uid = account();
        if (!uid) return Promise.resolve(null);
        return next(() => open("readonly", (all, give) => {
          const asked = all.getAllKeys();
          asked.onsuccess = () => {
            const [found] = alive(asked.result, uid, key);
            if (!found) return;
            const record = all.get(found);
            record.onsuccess = () => give(record.result);
          };
        }), null).then(value => (account() === uid ? value ?? null : null));
      },
      all() {
        const uid = account();
        if (!uid) return Promise.resolve([]);
        return next(() => open("readonly", (all, give) => {
          const asked = all.getAllKeys();
          asked.onsuccess = () => {
            const rows = alive(asked.result, uid).sort((a, b) => a[3] - b[3]).map(key => [key[2], null, key]);
            give(rows);
            for (const row of rows) { const record = all.get(row[2]); record.onsuccess = () => { row[1] = record.result; }; }
          };
        }), []).then(rows => (account() === uid ? (rows || []).map(([key, value]) => [key, value]) : []));
      },
      put(key, value, active) {
        const uid = account();
        if (!uid) return Promise.resolve(false);
        return next(async () => {
          const protectedKeys = active ? await active : null;
          // Signed out while it waited in line.
          if (account() !== uid) return false;
          const size = chars ? sizeOf(value) : 0;
          return Boolean(await open("readwrite", (all, give) => sweep(all, uid, keys => {
            const gone = room(mine(keys).filter(found => found[2] !== key), size, protectedKeys);
            // Too large: what is there under this key is older than what was to
            // replace it. A strict area leaves it, as its caller still has the new one.
            if (gone || !strict) mine(keys, key).forEach(old => all.delete(old));
            if (!gone) return;
            gone.forEach(old => all.delete(old));
            all.put(value, [uid, name, key, Date.now() + days * DAY_MS, size]);
            give(true);
          })));
        }, false);
      },
      change(key, work) {
        const uid = account();
        if (!uid) return Promise.resolve(null);
        return next(async () => {
          if (account() !== uid) return null;
          return await open("readwrite", (all, give) => sweep(all, uid, keys => {
            const [found] = mine(keys, key);
            const take = before => {
              const after = work(before);
              if (after === undefined || (after === null && !found)) return;
              if (after !== null) {
                const size = chars ? sizeOf(after) : 0;
                const gone = room(mine(keys).filter(other => other !== found), size);
                if (!gone) return;
                gone.forEach(old => all.delete(old));
                // Its end stays: a change makes nothing younger.
                all.put(after, [uid, name, key, found ? found[3] : Date.now() + days * DAY_MS, size]);
                if (found && found[4] !== size) all.delete(found);
              } else all.delete(found);
              give({ before, after });
            };
            if (!found) { take(null); return; }
            const record = all.get(found);
            record.onsuccess = () => take(record.result);
          })) ?? null;
        }, null).then(done => (account() === uid ? done : null));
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

  let held = null;
  function setAside(uid) {
    const kept = held = { uid, at: Date.now(), records: [] };
    setTimeout(() => { if (held === kept) held = null; }, DAY_MS);
    // In line before the forget() that the end of the session brings.
    return next(() => open("readonly", all => {
      const asked = all.getAllKeys();
      asked.onsuccess = () => {
        for (const key of asked.result.filter(item => item[0] === uid && asides.has(item[1]) && item[3] > Date.now())) {
          const record = all.get(key);
          record.onsuccess = () => kept.records.push([key, record.result]);
        }
      };
    }));
  }
  // Every open tab may hold the same record: the first one brings it back and
  // says so, or one that wakes later would bring back what was sent meanwhile.
  function takeBack(uid) {
    const kept = held;
    held = null;
    if (kept?.uid !== uid || Date.now() - kept.at >= DAY_MS) return;
    next(() => open("readwrite", all => sweep(all, uid, keys => {
      const there = new Set(keys.map(key => `${key[1]}/${key[2]}`));
      for (const [key, value] of kept.records) {
        const back = `${key[1]}/${key[2]}/${key[3]}`;
        if (there.has(`back/${back}`)) continue;
        all.put(1, [uid, "back", back, Date.now() + DAY_MS, 0]);
        if (!there.has(`${key[1]}/${key[2]}`)) all.put(value, key);
      }
    })));
  }

  window.addEventListener("consensio:auth-state", () => {
    const uid = account();
    if (uid) takeBack(uid);
    if (uid) next(() => open("readwrite", all => sweep(all, uid, () => {})));
    else forget();
  });

  App.deviceStore = Object.freeze({ area, forget, setAside, holding: () => Boolean(held?.records.length), account });
})();
