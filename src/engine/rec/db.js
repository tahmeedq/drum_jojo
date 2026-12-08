// Backing tracks, kept takes and notes live only in this browser (IndexedDB).
// Float32Arrays go in as-is: structured clone keeps them typed and compact.
const NAME = "drumdojo-rec", VERSION = 1;

const fail = (msg) => new Error(msg);
const NO_DB = "This browser can't save recordings here.";
const WRITE_FAILED = "Couldn't save to this browser's storage.";
const READ_FAILED = "Couldn't read from this browser's storage.";

// A fresh connection per call: cheap, and nothing holds the database open
// against a future version upgrade.
const open = () => new Promise((resolve, reject) => {
  const idb = globalThis.indexedDB;
  if (!idb) return reject(fail(NO_DB));
  let req;
  try { req = idb.open(NAME, VERSION); } catch { return reject(fail(NO_DB)); }
  req.onupgradeneeded = () => {
    const db = req.result;
    db.createObjectStore("backing");
    db.createObjectStore("kept").createIndex("songName", "songName");
    db.createObjectStore("notes");
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(fail(NO_DB));
});

// Runs fn(store) in one transaction; resolves with the request's result once
// the transaction has committed, so a write is durable when the promise settles.
const run = async (store, mode, fn) => {
  const db = await open();
  const msg = mode === "readwrite" ? WRITE_FAILED : READ_FAILED;
  return new Promise((resolve, reject) => {
    let req;
    try {
      const tx = db.transaction(store, mode);
      req = fn(tx.objectStore(store));
      tx.oncomplete = () => { db.close(); resolve(req.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(fail(msg)); };
    } catch {
      db.close();
      reject(fail(msg));
    }
  });
};

const orNull = (v) => (v === undefined ? null : v);

export const putBacking = (songName, { fileName, rate, chans, offsetMs }) =>
  run("backing", "readwrite", (s) => s.put({ fileName, rate, chans, offsetMs }, songName)).then(() => {});
export const getBacking = (songName) => run("backing", "readonly", (s) => s.get(songName)).then(orNull);
export const deleteBacking = (songName) => run("backing", "readwrite", (s) => s.delete(songName)).then(() => {});

export const putKept = (key, kept) => run("kept", "readwrite", (s) => s.put(kept, key)).then(() => {});
export const getKept = (key) => run("kept", "readonly", (s) => s.get(key)).then(orNull);
export const listKept = (songName) => run("kept", "readonly", (s) => s.index("songName").getAll(songName));
export const deleteKept = (key) => run("kept", "readwrite", (s) => s.delete(key)).then(() => {});
// Deletes `remove` and stores `kept` (and `also`, each under its own key) in
// one transaction: all of it happens or none.
export const replaceKept = (key, kept, remove, also = []) =>
  run("kept", "readwrite", (s) => {
    remove.forEach((k) => s.delete(k));
    also.forEach((k) => s.put(k, k.key));
    return s.put(kept, key);
  }).then(() => {});

export const putNotes = (songName, notes) => run("notes", "readwrite", (s) => s.put(notes, songName)).then(() => {});
export const getNotes = (songName) => run("notes", "readonly", (s) => s.get(songName)).then((v) => v || {});
