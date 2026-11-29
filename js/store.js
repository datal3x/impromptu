/* Impromptu — saved takes.
   Recordings and their measurements for the most recent reps, in this browser's
   IndexedDB. Nothing leaves the device. Every call resolves, never rejects: when
   storage is unavailable (private mode, quota, old browser) a rep simply isn't kept. */
(function(root) {
  'use strict';

  var DB_NAME = 'impromptu';
  var STORE = 'takes';
  var opening = null;
  var supported = Boolean(root.indexedDB);

  /** The database, or null when it can't be opened. A failed open is retried on the next call. */
  function open() {
    if (opening) return opening;
    opening = new Promise(function(resolve) {
      if (!supported) { resolve(null); return; }
      var req;
      try { req = root.indexedDB.open(DB_NAME, 1); } catch (_) { resolve(null); return; }
      req.onupgradeneeded = function() {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = function() { resolve(req.result); };
      req.onerror = function() { resolve(null); };
      req.onblocked = function() { resolve(null); };
    }).then(function(db) {
      if (!db) opening = null;
      return db;
    });
    return opening;
  }

  /** Run `work(store)` in one transaction; resolves with `work`'s value once the transaction commits. */
  function run(mode, work) {
    return open().then(function(db) {
      if (!db) return { ok: false, value: null };
      return new Promise(function(resolve) {
        var tx;
        try { tx = db.transaction(STORE, mode); } catch (_) { resolve({ ok: false, value: null }); return; }
        var holder = { value: null };
        tx.oncomplete = function() { resolve({ ok: true, value: holder.value }); };
        tx.onerror = function(e) { e.preventDefault(); resolve({ ok: false, value: null }); };
        tx.onabort = function() { resolve({ ok: false, value: null }); };
        try { work(tx.objectStore(STORE), holder); } catch (_) { try { tx.abort(); } catch (__) { /* already done */ } }
      });
    });
  }

  // Writes run one after another, so a prune or clear never races a save.
  var queue = Promise.resolve();
  function serial(fn) {
    var next = queue.then(fn);
    queue = next.catch(function() {});
    return next;
  }

  /** Save a take: {id, blob, mime, result}. Resolves true when it committed. */
  function put(take) {
    return serial(function() {
      return run('readwrite', function(store) { store.put(take); }).then(function(r) { return r.ok; });
    });
  }

  /** The saved take for a rep id, or null. */
  function get(id) {
    return run('readonly', function(store, holder) {
      var req = store.get(id);
      req.onsuccess = function() { holder.value = req.result || null; };
    }).then(function(r) { return r.value; });
  }

  /** Ids of every saved take. */
  function keys() {
    return run('readonly', function(store, holder) {
      var req = store.getAllKeys();
      req.onsuccess = function() { holder.value = req.result || []; };
    }).then(function(r) { return r.value || []; });
  }

  /** Delete every take whose id isn't in `keepIds`. */
  function retain(keepIds) {
    var keep = Object.create(null);
    keepIds.forEach(function(id) { keep[id] = true; });
    return serial(function() {
      return run('readwrite', function(store) {
        var req = store.getAllKeys();
        req.onsuccess = function() {
          (req.result || []).forEach(function(id) { if (!keep[id]) store.delete(id); });
        };
      }).then(function(r) { return r.ok; });
    });
  }

  /** Delete every take. True only after the clear commits, or when this browser has no IndexedDB at all. */
  function clear() {
    return serial(function() {
      if (!supported) return true;
      return run('readwrite', function(store) { store.clear(); }).then(function(r) { return r.ok; });
    });
  }

  root.ImpromptuStore = { put: put, get: get, keys: keys, retain: retain, clear: clear };
})(window);
