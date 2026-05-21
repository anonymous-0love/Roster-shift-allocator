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

// Generate rotations using each department's own `block_days` (15 or 30).
// Walks chronologically through the FMGE year, finding empty windows between
// existing rotations and filling them with the highest-priority department
// the intern hasn't done yet — whose block fits in the remaining window.
//
//   mode='next' fills only the first block placed; mode='year' fills as many
//   blocks as possible across the whole FMGE year. Never violates the
//   constraint; reports anything it couldn't fill in `unfilled`.
function generateRotations(intern, departments, existing, mode) {
  if (!['next', 'year'].includes(mode)) throw new Error("mode must be 'next' or 'year'");
  const start = parseDate(intern.intern_start_date);
  const end = internEndDate(intern);                // start + 365 days (exclusive)
  if (!start || !end) throw new Error('Intern is missing intern_start_date.');

  // Sort this intern's existing rotations chronologically so we can detect gaps.
  const myRotations = existing
    .filter((r) => r.intern_id === intern.id)
    .map((r) => ({
      start: parseDate(r.start_date),
      end: parseDate(r.end_date),
      dept_id: r.department_id,
    }))
    .filter((r) => r.start && r.end)
    .sort((a, b) => a.start - b.start);

  const coveredDeptIds = new Set(myRotations.map((r) => r.dept_id));

  // Find empty windows in [start, end). lastDay is end-1 (inclusive).
  const lastDay = addDays(end, -1);
  const emptyWindows = [];
  let cursor = start;
  for (const r of myRotations) {
    if (cursor < r.start) {
      emptyWindows.push({ start: cursor, end: addDays(r.start, -1) });
    }
    const next = addDays(r.end, 1);
    if (next > cursor) cursor = next;
  }
  if (cursor <= lastDay) emptyWindows.push({ start: cursor, end: lastDay });

  // Candidate pool: active depts the intern hasn't covered. Sort by priority
  // first, then longer blocks first (so big 30d depts get placed before tight
  // remainders are left over).
  let candidates = departments
    .filter((d) => d.is_active && !coveredDeptIds.has(d.id))
    .sort((a, b) =>
      (b.rotation_priority || 0) - (a.rotation_priority || 0) ||
      (b.block_days || 30) - (a.block_days || 30) ||
      a.name.localeCompare(b.name)
    );

  const toCreate = [];
  const unfilled = [];

  for (const w of emptyWindows) {
    let wStart = w.start;
    while (wStart <= w.end) {
      const remaining = diffDays(w.end, wStart) + 1;
      // Find first candidate whose block fits; prefer largest fit by relying on
      // the pre-sort order (priority then block_days desc).
      const idx = candidates.findIndex((c) => (c.block_days || 30) <= remaining);
      if (idx === -1) {
        unfilled.push({
          start_date: toISODate(wStart),
          end_date: toISODate(w.end),
          reason: candidates.length
            ? 'No remaining eligible department fits this window.'
            : 'No eligible departments remain in the FMGE year.',
        });
        break;
      }
      const dept = candidates.splice(idx, 1)[0];
      const blockLen = dept.block_days || 30;
      const bEnd = addDays(wStart, blockLen - 1);
      toCreate.push({
        intern_id: intern.id,
        department_id: dept.id,
        start_date: toISODate(wStart),
        end_date: toISODate(bEnd),
        source: 'generated',
        is_override: false,
        notes: `Auto-generated (${mode}).`,
      });
      if (mode === 'next') return { toCreate, unfilled };
      wStart = addDays(bEnd, 1);
    }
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

// ── Aggregations for charts ───────────────────────────────────────────────

// Per-intern coverage as a percentage of currently-active departments.
function internCoverage(intern, rotations, departments) {
  const active = departments.filter((d) => d.is_active).length || 1;
  const covered = new Set(
    rotations.filter((r) => r.intern_id === intern.id).map((r) => r.department_id)
  ).size;
  return { covered, active, pct: Math.min(100, Math.round((covered / active) * 100)) };
}

// Per-department coverage: how many interns have done it / are scheduled to.
function deptCoverage(department, rotations, interns) {
  const today = toISODate(new Date());
  const myRots = rotations.filter((r) => r.department_id === department.id);
  const doneByIds = new Set(myRots.filter((r) => r.end_date < today).map((r) => r.intern_id));
  const scheduledByIds = new Set(
    myRots.filter((r) => r.start_date <= today && r.end_date >= today).map((r) => r.intern_id)
  );
  const upcomingByIds = new Set(myRots.filter((r) => r.start_date > today).map((r) => r.intern_id));
  const everIds = new Set(myRots.map((r) => r.intern_id));
  const internsBy = (ids) => interns.filter((i) => ids.has(i.id));
  return {
    department,
    done_by: internsBy(doneByIds),
    in_progress_by: internsBy(scheduledByIds),
    upcoming_by: internsBy(upcomingByIds),
    ever_by: internsBy(everIds),
    yet_to_do: interns.filter((i) => !everIds.has(i.id)),
  };
}

// Attendance counts over a date range (inclusive of start_iso, end_iso).
function attendanceSummary(rows, intern_id, start_iso, end_iso) {
  let p = 0, a = 0, l = 0;
  for (const r of rows) {
    if (intern_id != null && r.intern_id !== intern_id) continue;
    if (r.date < start_iso || r.date > end_iso) continue;
    if (r.status === 'present') p++;
    else if (r.status === 'absent') a++;
    else if (r.status === 'leave')  l++;
  }
  const total = p + a + l;
  return {
    present: p, absent: a, leave: l, total,
    pct_present: total ? Math.round((p / total) * 100) : 0,
  };
}

// Last-N-day per-day status array for one intern. Element shape:
// { date: 'YYYY-MM-DD', status: 'present'|'absent'|'leave'|null }
function attendanceLastN(rows, intern_id, days = 30) {
  const today = new Date();
  const byDate = new Map();
  for (const r of rows) {
    if (r.intern_id === intern_id) byDate.set(r.date, r.status);
  }
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = toISODate(addDays(today, -i));
    out.push({ date: d, status: byDate.get(d) || null });
  }
  return out;
}

// Rotations overlapping any day in [start_iso, end_iso].
function rotationsInRange(rotations, start_iso, end_iso) {
  return rotations.filter((r) => !(r.end_date < start_iso || r.start_date > end_iso));
}

// Find the active rotation (if any) for an intern on a given date.
function rotationOnDate(rotations, intern_id, iso_date) {
  return rotations.find((r) =>
    r.intern_id === intern_id && r.start_date <= iso_date && r.end_date >= iso_date
  ) || null;
}

// ── Time-series helpers for charts ────────────────────────────────────────

// Build labels + counts: how many rotations are active on each of the last N days.
// `mode='active'` counts rotations whose [start..end] covers that day.
// `mode='cumulative'` counts rotations whose start_date <= that day.
function dailyRotationCounts(rotations, days = 90, mode = 'cumulative') {
  const today = new Date();
  const labels = [];
  const counts = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = addDays(today, -i);
    const iso = toISODate(d);
    labels.push(iso);
    if (mode === 'active') {
      counts.push(rotations.filter((r) => r.start_date <= iso && r.end_date >= iso).length);
    } else {
      counts.push(rotations.filter((r) => r.start_date <= iso).length);
    }
  }
  return { labels, counts };
}

// Daily attendance rate (% present) over last N days. Returns null entries on days
// with zero records so Chart.js skips that point.
function dailyAttendanceRates(attendance, internCount, days = 30) {
  const today = new Date();
  const byDate = new Map();   // date -> {p,a,l}
  for (const a of attendance) {
    const cur = byDate.get(a.date) || { p: 0, a: 0, l: 0 };
    if (a.status === 'present') cur.p++;
    else if (a.status === 'absent') cur.a++;
    else if (a.status === 'leave') cur.l++;
    byDate.set(a.date, cur);
  }
  const labels = [];
  const rates = [];
  for (let i = days - 1; i >= 0; i--) {
    const iso = toISODate(addDays(today, -i));
    labels.push(iso);
    const c = byDate.get(iso);
    if (!c) { rates.push(null); continue; }
    const total = c.p + c.a + c.l;
    rates.push(total ? Math.round((c.p / total) * 100) : null);
  }
  return { labels, rates };
}

// Overall completion across all interns: rotations recorded vs. expected (interns × active depts).
function overallCompletion(interns, rotations, activeDepts) {
  const expected = interns.length * activeDepts.length;
  // Count unique (intern, dept) pairs to avoid double-counting overrides.
  const seen = new Set();
  for (const r of rotations) {
    const dept = activeDepts.find((d) => d.id === r.department_id);
    if (!dept) continue;
    seen.add(r.intern_id + ':' + r.department_id);
  }
  return { done: seen.size, expected, pct: expected ? Math.round((seen.size / expected) * 100) : 0 };
}

window.Core = {
  parseDate, toISODate, addDays, diffDays, internEndDate,
  findConflict, generateRotations,
  CSV_TEMPLATE, parseCsv, validateImportRow, parseBool,
  internCoverage, deptCoverage, attendanceSummary, attendanceLastN,
  rotationsInRange, rotationOnDate,
  dailyRotationCounts, dailyAttendanceRates, overallCompletion,
};
