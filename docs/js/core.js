// Pure business logic: dates, eligibility, generation, CSV.
// Stateless — pass the data in.

const MS_PER_DAY = 86_400_000;

function parseDate(s) {
  if (!s) return null;
  // Expect YYYY-MM-DD; Date(s) interprets that as UTC midnight which is fine
  // since we only compare YYYY-MM-DD strings or day-aligned Date objects.
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return isNaN(d) ? null : d;
}

function toISODate(d) {
  return d.toISOString().slice(0, 10);
}

function addDays(d, n) {
  return new Date(d.getTime() + n * MS_PER_DAY);
}

function diffDays(a, b) {
  return Math.round((a - b) / MS_PER_DAY);
}

function internEndDate(intern) {
  const s = parseDate(intern.intern_start_date);
  return s ? addDays(s, 365) : null;
}

// Returns the rotation that conflicts with (intern, department) within the
// intern's FMGE year, or null. Caller filters out `exclude_id` if updating.
function findConflict(intern, departmentId, allRotations, excludeId = null) {
  const start = parseDate(intern.intern_start_date);
  const end = internEndDate(intern);
  if (!start || !end) return null;
  for (const r of allRotations) {
    if (r.intern_id !== intern.id) continue;
    if (r.department_id !== departmentId) continue;
    if (excludeId != null && r.id === excludeId) continue;
    const rs = parseDate(r.start_date);
    if (!rs) continue;
    if (rs >= start && rs < end) return r;
  }
  return null;
}

// Generate rotations. mode='next' fills the first empty block; mode='year'
// fills every empty block in the FMGE year. Never violates the constraint;
// returns blocks it couldn't fill in `unfilled`.
function generateRotations(intern, departments, existing, mode, blockDays = 30) {
  if (!['next', 'year'].includes(mode)) throw new Error("mode must be 'next' or 'year'");
  const start = parseDate(intern.intern_start_date);
  const end = internEndDate(intern);
  if (!start || !end) throw new Error('Intern is missing intern_start_date.');

  // Build the block calendar.
  const blocks = [];
  let cursor = start;
  while (cursor < end) {
    const bEnd = new Date(Math.min(addDays(cursor, blockDays - 1).getTime(), addDays(end, -1).getTime()));
    blocks.push({ start: cursor, end: bEnd });
    cursor = addDays(cursor, blockDays);
  }

  const myRotations = existing.filter((r) => r.intern_id === intern.id);
  const coveredDeptIds = new Set(myRotations.map((r) => r.department_id));

  const overlapsExisting = (b) =>
    myRotations.some((r) => {
      const rs = parseDate(r.start_date), re = parseDate(r.end_date);
      return rs && re && rs <= b.end && re >= b.start;
    });

  let emptyBlocks = blocks.filter((b) => !overlapsExisting(b));
  if (mode === 'next') emptyBlocks = emptyBlocks.slice(0, 1);

  const candidates = departments
    .filter((d) => d.is_active && !coveredDeptIds.has(d.id))
    .sort((a, b) => (b.rotation_priority || 0) - (a.rotation_priority || 0) || a.name.localeCompare(b.name));

  const toCreate = [];
  const unfilled = [];
  for (const b of emptyBlocks) {
    if (!candidates.length) {
      unfilled.push({
        start_date: toISODate(b.start),
        end_date: toISODate(b.end),
        reason: 'No eligible departments remain in the FMGE year.',
      });
      continue;
    }
    const dept = candidates.shift();
    toCreate.push({
      intern_id: intern.id,
      department_id: dept.id,
      start_date: toISODate(b.start),
      end_date: toISODate(b.end),
      source: 'generated',
      is_override: false,
      notes: `Auto-generated (${mode}).`,
    });
  }
  return { toCreate, unfilled };
}

// CSV utilities ────────────────────────────────────────────────────────────

const CSV_TEMPLATE =
  'intern_email,department_name,start_date,end_date,notes,allow_override\n' +
  'kiran@hospital.com,Cardiology,2026-04-01,2026-04-30,FMGE block 4,false\n' +
  'kiran@hospital.com,Neurology,2026-05-01,2026-05-31,,false\n';

// Minimal RFC-4180-ish parser: handles quoted fields with commas and "" escapes.
function parseCsv(text) {
  // Strip BOM if present
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = [];
  let field = '';
  let row = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') { inQuotes = false; }
      else { field += c; }
    } else if (c === '"') { inQuotes = true; }
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c === '\r') { /* ignore */ }
    else { field += c; }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return { headers: [], rows: [] };
  const headers = rows.shift().map((h) => h.trim());
  return {
    headers,
    rows: rows
      .filter((r) => r.length && r.some((c) => c.trim() !== ''))
      .map((r) => {
        const obj = {};
        headers.forEach((h, i) => { obj[h] = (r[i] ?? '').trim(); });
        return obj;
      }),
  };
}

function parseBool(v) {
  return ['1', 'true', 'yes', 'y', 't'].includes(String(v ?? '').trim().toLowerCase());
}

// Validate & flatten a single CSV row against current DB state.
// Returns { ok: true, rotation } | { ok: false, reason }.
function validateImportRow(row, intern, departments, existingRotations) {
  if (!intern) return { ok: false, reason: 'Unknown intern email.' };
  if (!intern.intern_start_date) return { ok: false, reason: 'Intern has no FMGE start date.' };

  const deptName = (row.department_name || '').trim().toLowerCase();
  const dept = departments.find((d) => d.name.toLowerCase() === deptName);
  if (!dept) return { ok: false, reason: `No department named "${row.department_name}".` };

  const start = parseDate(row.start_date);
  const end = parseDate(row.end_date);
  if (!start) return { ok: false, reason: 'Invalid start_date (expected YYYY-MM-DD).' };
  if (!end) return { ok: false, reason: 'Invalid end_date (expected YYYY-MM-DD).' };
  if (start > end) return { ok: false, reason: 'start_date is after end_date.' };

  const allowOverride = parseBool(row.allow_override);
  const conflict = findConflict(intern, dept.id, existingRotations);
  if (conflict && !allowOverride) {
    return {
      ok: false,
      reason: `Conflict — already in this department (${conflict.start_date}..${conflict.end_date}). Set allow_override=true to import.`,
    };
  }
  return {
    ok: true,
    rotation: {
      intern_id: intern.id,
      department_id: dept.id,
      start_date: row.start_date.trim(),
      end_date: row.end_date.trim(),
      source: 'csv',
      is_override: !!conflict,
      notes: (row.notes || '').trim(),
    },
  };
}

window.Core = {
  parseDate, toISODate, addDays, diffDays, internEndDate,
  findConflict, generateRotations,
  CSV_TEMPLATE, parseCsv, validateImportRow, parseBool,
};
