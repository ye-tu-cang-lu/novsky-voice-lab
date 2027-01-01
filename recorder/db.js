'use strict';
// Shared IndexedDB implementation: used by recorder.js and by dataset/test7.js (real code under test).
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.NovskyDb = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DB_NAME = 'novsky-voice-lab', STORE = 'recordings';
  function createDb(indexedDB, onBlocked, timeoutMs) {
    timeoutMs = timeoutMs || 8000;
    function openDb() {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return; settled = true;
          reject(new Error('IndexedDB 打开超时'));
        }, timeoutMs);
        req.onsuccess = () => {
          if (settled) { try { req.result.close(); } catch (e) {} return; }
          settled = true; clearTimeout(timer); resolve(req.result);
        };
        req.onerror = () => {
          if (settled) return; settled = true; clearTimeout(timer); reject(req.error);
        };
        req.onblocked = () => { if (onBlocked) onBlocked(); };
      });
    }
    async function dbOp(mode, fn) {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        let result;
        req.onsuccess = () => { result = req.result; };
        req.onerror = () => { db.close(); reject(req.error); };
        tx.oncomplete = () => { db.close(); resolve(result); };
        tx.onerror = () => { db.close(); reject(tx.error); };
        tx.onabort = () => { db.close(); reject(tx.error || new Error('transaction aborted')); };
      });
    }
    return {
      openDb,
      dbAll: () => dbOp('readonly', (s) => s.getAll()),
      dbPut: (rec) => dbOp('readwrite', (s) => s.put(rec)),
      dbDelete: (id) => dbOp('readwrite', (s) => s.delete(id))
    };
  }
  return { createDb, DB_NAME, STORE };
});
