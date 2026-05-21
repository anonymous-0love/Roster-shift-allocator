// Minimal IndexedDB wrapper. Three stores: departments, interns, rotations.
// Auto-incrementing integer keys; objects stored as-is.

const DB_NAME = 'fmge-rotations';
const DB_VERSION = 2;

let _dbPromise = null;

function openDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      // Each block is idempotent — new stores get created on fresh installs
      // AND when upgrading older versions, without disturbing existing data.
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
      if (!db.objectStoreNames.contains('attendance')) {
        const s = db.createObjectStore('attendance', { keyPath: 'id', autoIncrement: true });
        s.createIndex('intern_id', 'intern_id', { unique: false });
        s.createIndex('date', 'date', { unique: false });
        // One status per intern per date; upsert via setAttendance().
        s.createIndex('intern_date', ['intern_id', 'date'], { unique: true });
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
  const { departments, interns, rotations, attendance } =
    await tx(['departments', 'interns', 'rotations', 'attendance'], 'readwrite');
  await Promise.all([
    reqAsPromise(departments.clear()),
    reqAsPromise(interns.clear()),
    reqAsPromise(rotations.clear()),
    reqAsPromise(attendance.clear()),
  ]);
}

// Upsert one attendance record. status is 'present' | 'absent' | 'leave'.
async function setAttendance(intern_id, date, status, notes = '') {
  const existing = await getByIndex('attendance', 'intern_date', [intern_id, date]);
  const row = {
    intern_id,
    date,
    status,
    notes,
    updated_at: new Date().toISOString(),
  };
  if (existing.length) row.id = existing[0].id;
  return put('attendance', row);
}

// Remove an attendance record (when toggling off a marked status).
async function removeAttendance(intern_id, date) {
  const existing = await getByIndex('attendance', 'intern_date', [intern_id, date]);
  if (existing.length) await remove('attendance', existing[0].id);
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

// Backfill new department fields on databases created before block_days /
// concurrent_interns existed, and add any departments newly added to seed.json.
// Matches by case-insensitive name so user-renamed depts stay independent.
async function migrateDepartments() {
  let existing = await getAll('departments');
  const res = await fetch('data/departments.json');
  if (!res.ok) return;
  const seed = await res.json();
  const seedByName = new Map(seed.map((d) => [d.name.toLowerCase(), d]));
  const existingNames = new Set(existing.map((d) => d.name.toLowerCase()));

  // 1) Backfill missing fields on existing rows.
  for (const dept of existing) {
    const s = seedByName.get(dept.name.toLowerCase());
    let changed = false;
    if (dept.block_days == null) {
      dept.block_days = s?.block_days ?? 30;
      changed = true;
    }
    if (dept.concurrent_interns == null) {
      dept.concurrent_interns = s?.concurrent_interns ?? 1;
      changed = true;
    }
    if (dept.coverage_note == null) {
      dept.coverage_note = s?.coverage_note ?? '';
      changed = true;
    }
    if (changed) await put('departments', dept);
  }

  // 2) Add departments present in seed but not in the DB yet.
  for (const s of seed) {
    if (!existingNames.has(s.name.toLowerCase())) {
      await put('departments', { ...s });
    }
  }
}

window.DB = {
  open: openDB,
  getAll, get, put, remove, getByIndex, clearAll, seedIfEmpty, migrateDepartments,
  setAttendance, removeAttendance,
};
