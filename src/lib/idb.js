// Tiny IndexedDB key-value store shared by the extension's pages. Used to
// hand a (potentially large) book document from the builder to the print tab.
const DB = "web2book";
const STORE = "jobs";

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(req?.result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

export const putJob = (key, value) => tx("readwrite", (s) => s.put(value, key));
export const getJob = (key) => tx("readonly", (s) => s.get(key));
export const deleteJob = (key) => tx("readwrite", (s) => s.delete(key));
