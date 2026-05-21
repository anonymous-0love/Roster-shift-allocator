// Minimal IndexedDB wrapper. Three stores: departments, interns, rotations.
// Auto-incrementing integer keys; objects stored as-is.

const DB_NAME = 'fmge-rotations';
const DB_VERSION = 1;

let _dbPromise = null;

function openDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('departments')) {
        db.createObjectStore('departments', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('interns')) {
        const s = db.createObjectStore('interns', { keyPath: 'id', autoIncrement: true });
        s.createIndex('email', 'email', { unique: true });
      }
      if (!db.objectStoreNames.contains('rotations')) {
        const s = db.createObjectStore('rotations', { keyPath: 'id', autoIncrement: true });
        s.createIndex('intern_id', 'intern_id', { unique: false });
        s.createIndex('intern_dept', ['intern_id', 'department_id'], { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return _dbPromise;
}

function tx(stores, mode = 'readonly') {
  return openDB().then((db) => {
    const t = db.transaction(stores, mode);
    const result = { tx: t };
    (Array.isArray(stores) ? stores : [stores]).forEach((s) => { result[s] = t.objectStore(s); });
    return result;
  });
}

function reqAsPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getAll(storeName) {
  const { [storeName]: s } = await tx(storeName);
  return reqAsPromise(s.getAll());
}

async function get(storeName, id) {
  const { [storeName]: s } = await tx(storeName);
  return reqAsPromise(s.get(id));
}

async function put(storeName, value) {
  const { [storeName]: s } = await tx(storeName, 'readwrite');
  const id = await reqAsPromise(s.put(value));
  return { ...value, id: value.id ?? id };
}

async function remove(storeName, id) {
  const { [storeName]: s } = await tx(storeName, 'readwrite');
  return reqAsPromise(s.delete(id));
}

async function getByIndex(storeName, indexName, key) {
  const { [storeName]: s } = await tx(storeName);
  return reqAsPromise(s.index(indexName).getAll(key));
}

async function clearAll() {
  const { departments, interns, rotations } = await tx(['departments', 'interns', 'rotations'], 'readwrite');
  await Promise.all([
    reqAsPromise(departments.clear()),
    reqAsPromise(interns.clear()),
    reqAsPromise(rotations.clear()),
  ]);
}

// First-run seed: populate departments from data/departments.json. Idempotent.
async function seedIfEmpty() {
  const existing = await getAll('departments');
  if (existing.length) return;
  const res = await fetch('data/departments.json');
  if (!res.ok) throw new Error(`Failed to load department seed (${res.status}).`);
  const list = await res.json();
  const { departments } = await tx('departments', 'readwrite');
  for (const d of list) {
    departments.add({ ...d });
  }
}

window.DB = {
  open: openDB,
  getAll, get, put, remove, getByIndex, clearAll, seedIfEmpty,
};
