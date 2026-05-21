// View glue. Hash-routed; each route renders into the matching <section>.
// Read state from IndexedDB on every route change — simple & correct.

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Animate a number from 0 (or its current value) up to `target` on the given element.
function animateNumber(el, target, duration = 700) {
  if (!el) return;
  const start = parseInt(el.dataset.last || '0', 10) || 0;
  el.dataset.last = String(target);
  if (target === start) { el.textContent = String(target); return; }
  const t0 = performance.now();
  const ease = (t) => 1 - Math.pow(1 - t, 3);
  function step(now) {
    const p = Math.min(1, (now - t0) / duration);
    const v = Math.round(start + (target - start) * ease(p));
    el.textContent = String(v);
    if (p < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

// Run progress-bar widths from 0 → target after a tick so the CSS transition fires.
function animateProgressBars(container) {
  if (!container) return;
  container.querySelectorAll('.progress > div, .bar-fill, .att-stack > div').forEach((bar) => {
    const target = bar.dataset.pct;
    if (target == null) return;  // .att-stack uses inline style.width set directly
    bar.style.width = '0%';
    requestAnimationFrame(() => {
      requestAnimationFrame(() => { bar.style.width = target + '%'; });
    });
  });
}

// Trigger the FAB scale-in spring whenever it appears.
function showFab(handler) {
  const fab = $('#fab');
  fab.style.display = '';
  fab.classList.remove('appear');
  void fab.offsetWidth; // force reflow so the animation re-runs
  fab.classList.add('appear');
  fab.onclick = handler;
}
function hideFab() {
  const fab = $('#fab');
  fab.style.display = 'none';
  fab.classList.remove('appear');
  fab.onclick = null;
}

// ── Theme (light / dark) ──────────────────────────────────────────────────
// The initial theme is applied by an inline <head> script before this file
// loads — to avoid a flash. Here we just sync the button icon and handle
// user toggles.
function currentTheme() {
  return document.documentElement.dataset.theme || 'light';
}
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('theme', theme); } catch (_) {}
  syncThemeIcon();
}
function syncThemeIcon() {
  const btn = $('#themeToggle');
  if (!btn) return;
  // Show the icon for the mode you'll get if you tap.
  btn.textContent = currentTheme() === 'dark' ? '☀️' : '🌙';
}
$('#themeToggle')?.addEventListener('click', () => {
  applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
  // Re-render the current view so chart colors match the new theme.
  if (currentRoute().view === 'dashboard') render();
});
// Follow OS-level changes only if the user hasn't explicitly chosen.
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', (e) => {
  if (!localStorage.getItem('theme')) applyTheme(e.matches ? 'dark' : 'light');
});
syncThemeIcon();

// ── Toast ─────────────────────────────────────────────────────────────────
let _toastTimer = null;
function toast(msg, kind = 'info') {
  const el = $('#toast');
  el.textContent = msg;
  // Kind colors are intentionally the same in both themes — they need to
  // stand out as alerts regardless of background.
  el.style.background = kind === 'danger'  ? '#B91C1C'
                       : kind === 'warning' ? '#B45309'
                       : kind === 'success' ? '#047857'
                       : (currentTheme() === 'dark' ? '#211F30' : '#1F2937');
  el.style.color = '#FFFFFF';
  el.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

// ── Sheet (mobile modal) ──────────────────────────────────────────────────
let _sheetOnSave = null;
function openSheet({ title, body, footer, onSave }) {
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = body;
  $('#sheetFooter').innerHTML = footer ?? '';
  _sheetOnSave = onSave ?? null;
  $('#sheetBackdrop').classList.add('open');
  $('#sheet').classList.add('open');
}
function closeSheet() {
  $('#sheet').classList.remove('open');
  $('#sheetBackdrop').classList.remove('open');
  _sheetOnSave = null;
}
$('#sheetClose').addEventListener('click', closeSheet);
$('#sheetBackdrop').addEventListener('click', closeSheet);

async function confirmDialog(message) {
  return new Promise((resolve) => {
    openSheet({
      title: 'Confirm',
      body: `<p>${esc(message)}</p>`,
      footer: `
        <button class="btn btn-secondary" id="cnfNo">Cancel</button>
        <button class="btn btn-danger" id="cnfYes">Confirm</button>`,
    });
    $('#cnfNo').addEventListener('click', () => { closeSheet(); resolve(false); });
    $('#cnfYes').addEventListener('click', () => { closeSheet(); resolve(true); });
  });
}

// ── Routing ───────────────────────────────────────────────────────────────
function currentRoute() {
  const h = location.hash || '#/';
  const m = h.match(/^#\/(interns(?:\/(\d+))?|departments|attendance)?$/);
  if (!m || !m[1]) return { view: 'dashboard' };
  if (m[1].startsWith('interns')) return { view: m[2] ? 'detail' : 'interns', internId: m[2] ? +m[2] : null };
  return { view: m[1] };
}

async function render() {
  const route = currentRoute();
  $$('.section').forEach((s) => s.classList.remove('active'));
  $$('.bottom-nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === route.view || (route.view === 'detail' && a.dataset.view === 'interns')));

  hideFab();

  if (route.view === 'dashboard') {
    $('#view-dashboard').classList.add('active');
    $('#pageTitle').textContent = 'Dashboard';
    await renderDashboard();
  } else if (route.view === 'interns') {
    $('#view-interns').classList.add('active');
    $('#pageTitle').textContent = 'FMGE Interns';
    await renderInternList();
    showFab(() => openInternForm());
  } else if (route.view === 'detail') {
    $('#view-detail').classList.add('active');
    await renderInternDetail(route.internId);
  } else if (route.view === 'departments') {
    $('#view-departments').classList.add('active');
    $('#pageTitle').textContent = 'Departments';
    await renderDepartments();
  } else if (route.view === 'attendance') {
    $('#view-attendance').classList.add('active');
    $('#pageTitle').textContent = 'Attendance';
    await renderAttendance();
  }
}
window.addEventListener('hashchange', render);

// ── App-bar menu ──────────────────────────────────────────────────────────
$('#abMenu').addEventListener('click', () => {
  openSheet({
    title: 'Options',
    body: `
      <button class="btn btn-secondary btn-full" id="mImport" style="margin-bottom:8px">📥 Import rotations from CSV</button>
      <button class="btn btn-secondary btn-full" id="mTemplate" style="margin-bottom:8px">⬇ Download CSV template</button>
      <button class="btn btn-secondary btn-full" id="mExport" style="margin-bottom:8px">⬆ Export all rotations to CSV</button>
      <button class="btn btn-secondary btn-full" id="mReset">↺ Reset all local data</button>`,
    footer: `<button class="btn btn-secondary btn-full" id="mClose">Close</button>`,
  });
  $('#mClose').onclick = closeSheet;
  $('#mImport').onclick = () => { closeSheet(); $('#csvFileInput').click(); };
  $('#mTemplate').onclick = downloadCsvTemplate;
  $('#mExport').onclick = exportAllCsv;
  $('#mReset').onclick = async () => {
    closeSheet();
    if (!(await confirmDialog('Erase all interns, rotations, and department settings? This cannot be undone.'))) return;
    await DB.clearAll();
    await DB.seedIfEmpty();
    toast('All local data erased.', 'success');
    render();
  };
});

// ── Chart instance store — destroy before recreate ────────────────────────
const _charts = {};
function destroyChart(key) {
  if (_charts[key]) { _charts[key].destroy(); delete _charts[key]; }
}

// Theme-aware Chart.js defaults (must be re-applied if theme changes).
function chartTextColor() {
  return currentTheme() === 'dark' ? '#D1D5DB' : '#374151';
}
function chartGridColor() {
  return currentTheme() === 'dark' ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.06)';
}

function makeVerticalGradient(ctx, top, bottom) {
  const g = ctx.createLinearGradient(0, 0, 0, ctx.canvas.height || 220);
  g.addColorStop(0, top);
  g.addColorStop(1, bottom);
  return g;
}

// ── Dashboard ─────────────────────────────────────────────────────────────
async function renderDashboard() {
  const [interns, rotations, departments, attendance] = await Promise.all([
    DB.getAll('interns'),
    DB.getAll('rotations'),
    DB.getAll('departments'),
    DB.getAll('attendance'),
  ]);
  const active = departments.filter((d) => d.is_active);
  animateNumber($('#sInterns'), interns.length);
  animateNumber($('#sRotations'), rotations.length);
  animateNumber($('#sCovered'), rotations.length);
  animateNumber($('#sActive'), active.length);

  renderRotationLine(rotations);
  renderTodayAttendanceDonut(attendance, interns);
  renderOverallCompletionDonut(interns, rotations, active);
  renderAttendanceTrendLine(attendance, interns);

  renderDashTimeline(interns, rotations, departments);

  if (!interns.length) {
    $('#dashProgress').innerHTML = `
      <div class="empty">
        <span class="ic">🎓</span>
        <div class="ttl">No interns yet</div>
        <div>Tap <a href="#/interns">Interns</a> below to add the first one.</div>
      </div>`;
    $('#dashDepts').innerHTML = '';
    return;
  }

  renderDashProgress(interns, rotations, active);
  renderDashDeptCoverage(active, interns, rotations);
}

// ── Rotation progress line chart ──────────────────────────────────────────
function renderRotationLine(rotations) {
  destroyChart('rot');
  const { labels, counts } = Core.dailyRotationCounts(rotations, 90, 'cumulative');
  const total = rotations.length;
  $('#chartRotKpi').textContent = total;

  const ctx = $('#chartRot').getContext('2d');
  const fill = makeVerticalGradient(ctx, 'rgba(124, 58, 237, .45)', 'rgba(124, 58, 237, 0)');
  const stroke = makeVerticalGradient(ctx, '#A78BFA', '#EC4899');

  _charts.rot = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: 'Rotations',
        data: counts,
        fill: true,
        backgroundColor: fill,
        borderColor: stroke,
        borderWidth: 2.5,
        tension: 0.4,
        pointRadius: 0,
        pointHoverRadius: 5,
        pointHoverBackgroundColor: '#EC4899',
        pointHoverBorderColor: '#FFFFFF',
        pointHoverBorderWidth: 2,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 800, easing: 'easeOutCubic' },
      interaction: { intersect: false, mode: 'index' },
      plugins: {
        legend: { display: false },
        tooltip: tooltipStyle(),
      },
      scales: {
        x: {
          ticks: { color: chartTextColor(), maxTicksLimit: 5, autoSkip: true, font: { size: 10 } },
          grid: { display: false, drawBorder: false },
        },
        y: {
          beginAtZero: true,
          ticks: { color: chartTextColor(), maxTicksLimit: 5, font: { size: 10 } },
          grid: { color: chartGridColor(), drawBorder: false },
        },
      },
    },
  });
}

// ── Today's attendance donut ──────────────────────────────────────────────
function renderTodayAttendanceDonut(attendance, interns) {
  destroyChart('att-today');
  const today = Core.toISODate(new Date());
  const sum = Core.attendanceSummary(attendance, null, today, today);
  const total = sum.total;

  if (!total) {
    $('#donutAttPct').textContent = '—';
    $('#donutAttLabel').textContent = 'not marked';
    $('#donutAttLegend').innerHTML = `
      <a href="#/attendance" style="font-size:13px">Mark attendance →</a>`;
    // Render a flat placeholder donut.
    const ctx = $('#chartAttToday').getContext('2d');
    _charts['att-today'] = new Chart(ctx, {
      type: 'doughnut',
      data: { labels: ['Unmarked'], datasets: [{ data: [interns.length || 1], backgroundColor: [chartGridColor()], borderWidth: 0 }] },
      options: donutOptions(true),
    });
    return;
  }
  $('#donutAttPct').textContent = sum.pct_present + '%';
  $('#donutAttLabel').textContent = 'present today';
  $('#donutAttLegend').innerHTML = `
    <span><span class="dot dot-p"></span> Present <strong>${sum.present}</strong></span>
    <span><span class="dot dot-a"></span> Absent <strong>${sum.absent}</strong></span>
    <span><span class="dot dot-l"></span> Leave <strong>${sum.leave}</strong></span>`;
  const ctx = $('#chartAttToday').getContext('2d');
  _charts['att-today'] = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: ['Present', 'Absent', 'Leave'],
      datasets: [{
        data: [sum.present, sum.absent, sum.leave],
        backgroundColor: ['#10B981', '#EF4444', '#F59E0B'],
        borderColor: currentTheme() === 'dark' ? '#1A1825' : '#FFFFFF',
        borderWidth: 3,
        hoverOffset: 8,
      }],
    },
    options: donutOptions(),
  });
}

// ── Overall completion donut ──────────────────────────────────────────────
function renderOverallCompletionDonut(interns, rotations, activeDepts) {
  destroyChart('overall');
  const c = Core.overallCompletion(interns, rotations, activeDepts);
  $('#donutOverallPct').textContent = c.pct + '%';
  $('#donutOverallLabel').textContent = `${c.done} / ${c.expected}`;
  $('#donutOverallLegend').innerHTML = `
    <span><span class="dot" style="background:var(--brand)"></span> Done <strong>${c.done}</strong></span>
    <span><span class="dot" style="background:var(--border)"></span> Remaining <strong>${Math.max(0, c.expected - c.done)}</strong></span>`;
  const ctx = $('#chartOverall').getContext('2d');
  const gradient = makeVerticalGradient(ctx, '#A78BFA', '#EC4899');
  _charts.overall = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: ['Done', 'Remaining'],
      datasets: [{
        data: [c.done, Math.max(0.001, c.expected - c.done)],
        backgroundColor: [gradient, chartGridColor()],
        borderColor: currentTheme() === 'dark' ? '#1A1825' : '#FFFFFF',
        borderWidth: 3,
        hoverOffset: 6,
      }],
    },
    options: donutOptions(),
  });
}

// ── Attendance trend line chart ───────────────────────────────────────────
function renderAttendanceTrendLine(attendance, interns) {
  destroyChart('att-trend');
  if (!attendance.length || !interns.length) {
    $('#attTrendWrap').style.display = 'none';
    return;
  }
  $('#attTrendWrap').style.display = '';
  const { labels, rates } = Core.dailyAttendanceRates(attendance, interns.length, 30);
  const nonNull = rates.filter((r) => r != null);
  const avg = nonNull.length ? Math.round(nonNull.reduce((s, x) => s + x, 0) / nonNull.length) : 0;
  $('#chartAttTrendKpi').textContent = avg + '%';

  const ctx = $('#chartAttTrend').getContext('2d');
  const fill = makeVerticalGradient(ctx, 'rgba(16, 185, 129, .35)', 'rgba(16, 185, 129, 0)');

  _charts['att-trend'] = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: '% Present',
        data: rates,
        fill: true,
        backgroundColor: fill,
        borderColor: '#10B981',
        borderWidth: 2.5,
        tension: 0.4,
        spanGaps: true,
        pointRadius: 0,
        pointHoverRadius: 5,
        pointHoverBackgroundColor: '#10B981',
        pointHoverBorderColor: '#FFFFFF',
        pointHoverBorderWidth: 2,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 800, easing: 'easeOutCubic' },
      interaction: { intersect: false, mode: 'index' },
      plugins: {
        legend: { display: false },
        tooltip: { ...tooltipStyle(), callbacks: { label: (ctx) => ctx.parsed.y == null ? 'No data' : ctx.parsed.y + '% present' } },
      },
      scales: {
        x: {
          ticks: { color: chartTextColor(), maxTicksLimit: 5, autoSkip: true, font: { size: 10 } },
          grid: { display: false, drawBorder: false },
        },
        y: {
          min: 0, max: 100,
          ticks: { color: chartTextColor(), maxTicksLimit: 5, font: { size: 10 }, callback: (v) => v + '%' },
          grid: { color: chartGridColor(), drawBorder: false },
        },
      },
    },
  });
}

// ── Chart.js shared options ───────────────────────────────────────────────
function donutOptions(emptyState = false) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    cutout: '72%',
    animation: { duration: 700, easing: 'easeOutCubic' },
    plugins: {
      legend: { display: false },
      tooltip: emptyState ? { enabled: false } : tooltipStyle(),
    },
  };
}

function tooltipStyle() {
  const dark = currentTheme() === 'dark';
  return {
    backgroundColor: dark ? '#211F30' : '#1F2937',
    titleColor: '#FFFFFF',
    bodyColor: '#FFFFFF',
    borderColor: dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.1)',
    borderWidth: 1,
    cornerRadius: 10,
    padding: 10,
    displayColors: true,
    boxPadding: 4,
  };
}

function renderDashProgress(interns, rotations, activeDepts) {
  const max = activeDepts.length || 1;
  $('#dashProgress').className = 'chart-list stagger';
  $('#dashProgress').innerHTML = interns
    .map((i) => {
      const c = Core.internCoverage(i, rotations, activeDepts);
      return `
        <div class="bar-row" onclick="location.hash='#/interns/${i.id}'">
          <div class="bar-label" title="${esc(i.name)}">${esc(i.name)}</div>
          <div class="bar-track"><div class="bar-fill" data-pct="${c.pct}" style="width:0%"></div></div>
          <div class="bar-value">${c.covered}<span class="of">/${max}</span></div>
        </div>`;
    }).join('');
  animateProgressBars($('#dashProgress'));
}

function renderDashDeptCoverage(activeDepts, interns, rotations) {
  if (!activeDepts.length) { $('#dashDepts').innerHTML = ''; return; }
  const totalInterns = interns.length || 1;
  // Build coverage objects, sorted by lowest coverage first (most urgent to fill).
  const rows = activeDepts.map((d) => {
    const cov = Core.deptCoverage(d, rotations, interns);
    const everCount = cov.ever_by.length;
    const need = d.concurrent_interns || 1;
    return { dept: d, cov, everCount, need, pct: Math.min(100, Math.round((everCount / totalInterns) * 100)) };
  }).sort((a, b) => a.everCount - b.everCount || b.dept.rotation_priority - a.dept.rotation_priority);

  $('#dashDepts').className = 'chart-list stagger';
  $('#dashDepts').innerHTML = rows.map((r) => {
    const needBadge = r.need > 1
      ? `<span class="badge" style="background:#FCE7F3;color:#9D174D;margin-left:4px">×${r.need}</span>` : '';
    const stalled = r.everCount < r.need;
    const fillColor = stalled ? 'linear-gradient(90deg,#F59E0B,#EF4444)' : '';
    return `
      <div class="bar-row" data-dept="${r.dept.id}">
        <div class="bar-label" title="${esc(r.dept.name)}">${esc(r.dept.name)}${needBadge}</div>
        <div class="bar-track"><div class="bar-fill" data-pct="${r.pct}" style="width:0%;${fillColor ? 'background:'+fillColor : ''}"></div></div>
        <div class="bar-value">${r.everCount}<span class="of">/${interns.length}</span></div>
      </div>`;
  }).join('');
  $('#dashDepts').querySelectorAll('[data-dept]').forEach((el) => {
    el.onclick = () => openDeptDrilldown(+el.dataset.dept);
  });
  animateProgressBars($('#dashDepts'));
}

function renderDashTimeline(interns, rotations, departments) {
  const wrap = $('#dashTimeline');
  const today = Core.toISODate(new Date());
  const in30 = Core.toISODate(Core.addDays(new Date(), 30));
  const upcoming = Core.rotationsInRange(rotations, today, in30)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))
    .slice(0, 6);
  if (!upcoming.length) { wrap.innerHTML = ''; return; }
  const internById = new Map(interns.map((i) => [i.id, i]));
  const deptById = new Map(departments.map((d) => [d.id, d]));
  wrap.className = 'card';
  wrap.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px">
      <strong style="font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)">Next 30 days</strong>
      <span style="font-size:13px;color:var(--muted)">${upcoming.length} rotation${upcoming.length !== 1 ? 's' : ''}</span>
    </div>
    <div class="timeline-list">
      ${upcoming.map((r) => {
        const i = internById.get(r.intern_id);
        const d = deptById.get(r.department_id);
        if (!i || !d) return '';
        return `
          <div class="timeline-row" onclick="location.hash='#/interns/${i.id}'">
            <div class="tl-dot" style="background:${deptColor(d.id)}"></div>
            <div class="grow" style="min-width:0">
              <div class="title" style="font-size:14px;font-weight:600">${esc(i.name)}</div>
              <div class="sub" style="font-size:12px;color:var(--muted)">${esc(d.name)}</div>
            </div>
            <div style="text-align:right;font-size:12px;color:var(--muted)">
              ${r.start_date}<br>→ ${r.end_date}
            </div>
          </div>`;
      }).join('')}
    </div>`;
}

// Deterministic color per department id — used for the timeline dot.
function deptColor(id) {
  const palette = ['#7C3AED', '#EC4899', '#F59E0B', '#10B981', '#3B82F6', '#EF4444', '#8B5CF6', '#14B8A6', '#F97316'];
  return palette[id % palette.length];
}

// ── Interns list ──────────────────────────────────────────────────────────
async function renderInternList() {
  const [interns, rotations] = await Promise.all([DB.getAll('interns'), DB.getAll('rotations')]);
  if (!interns.length) {
    $('#internList').className = '';
    $('#internList').innerHTML = `
      <div class="empty">
        <span class="ic">🎓</span>
        <div class="ttl">Add your first FMGE intern</div>
        <div>Tap the <strong>+</strong> button to get started.</div>
      </div>`;
    return;
  }
  $('#internList').className = 'stagger';
  $('#internList').innerHTML = interns
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((i) => {
      const count = rotations.filter((r) => r.intern_id === i.id).length;
      return `
        <div class="card-row" onclick="location.hash='#/interns/${i.id}'">
          <div class="grow">
            <div class="title">${esc(i.name)}</div>
            <div class="sub">${esc(i.email || '')}${i.intern_start_date ? ` · FMGE from ${i.intern_start_date}` : ''}</div>
          </div>
          <span class="badge-count">${count}</span>
          <span class="chev">›</span>
        </div>`;
    }).join('');
}

function openInternForm(existing = null) {
  const isEdit = !!existing;
  openSheet({
    title: isEdit ? 'Edit Intern' : 'New FMGE Intern',
    body: `
      <label class="field"><span class="lab">Full name *</span>
        <input type="text" id="fName" value="${esc(existing?.name ?? '')}" placeholder="Dr. Kiran Bose" /></label>
      <label class="field"><span class="lab">Email *</span>
        <input type="email" id="fEmail" value="${esc(existing?.email ?? '')}" placeholder="kiran@hospital.com" /></label>
      <label class="field"><span class="lab">FMGE start date *</span>
        <input type="date" id="fStart" value="${existing?.intern_start_date ?? ''}" />
        <span style="font-size:12px;color:var(--muted)">The 12-month no-repeat window starts here.</span></label>
      ${isEdit ? '<button class="btn btn-danger btn-full" id="fDelete" style="margin-top:14px">Delete intern</button>' : ''}
    `,
    footer: `
      <button class="btn btn-secondary" id="fCancel">Cancel</button>
      <button class="btn" id="fSave">${isEdit ? 'Save' : 'Add'}</button>`,
  });
  $('#fCancel').onclick = closeSheet;
  if (isEdit) {
    $('#fDelete').onclick = async () => {
      if (!(await confirmDialog(`Delete ${existing.name}? Their rotations will also be removed.`))) return;
      const allRots = await DB.getByIndex('rotations', 'intern_id', existing.id);
      for (const r of allRots) await DB.remove('rotations', r.id);
      await DB.remove('interns', existing.id);
      closeSheet();
      toast('Intern deleted.', 'success');
      location.hash = '#/interns';
    };
  }
  $('#fSave').onclick = async () => {
    const name = $('#fName').value.trim();
    const email = $('#fEmail').value.trim().toLowerCase();
    const start = $('#fStart').value;
    if (!name || !email || !start) { toast('Name, email, and start date are required.', 'warning'); return; }
    try {
      const saved = await DB.put('interns', {
        ...(existing ?? {}),
        name, email, intern_start_date: start,
      });
      closeSheet();
      toast(existing ? 'Intern updated.' : 'Intern added.', 'success');
      if (!existing) location.hash = `#/interns/${saved.id}`;
      else render();
    } catch (err) {
      const msg = String(err?.message || err);
      if (msg.includes('unique')) toast('An intern with that email already exists.', 'danger');
      else toast(msg, 'danger');
    }
  };
}

// ── Intern detail ─────────────────────────────────────────────────────────
async function renderInternDetail(internId) {
  const [intern, departments, rotations] = await Promise.all([
    DB.get('interns', internId),
    DB.getAll('departments'),
    DB.getByIndex('rotations', 'intern_id', internId),
  ]);
  if (!intern) {
    $('#pageTitle').textContent = 'Not found';
    $('#detailHeader').innerHTML = '<div class="empty">Intern not found.</div>';
    $('#detailActions').innerHTML = '';
    $('#rotationList').innerHTML = '';
    return;
  }
  $('#pageTitle').textContent = intern.name;

  const sorted = [...rotations].sort((a, b) => a.start_date.localeCompare(b.start_date));
  const covered = new Set(sorted.map((r) => r.department_id));
  const activeCount = departments.filter((d) => d.is_active).length;
  const remaining = activeCount - covered.size;
  const endDate = Core.internEndDate(intern);

  $('#detailHeader').innerHTML = `
    <div style="font-size:13px;color:var(--muted)">${esc(intern.email)}</div>
    <div style="font-size:13px;color:var(--muted);margin-top:4px">
      FMGE year · ${intern.intern_start_date} → ${endDate ? Core.toISODate(endDate) : '—'}
    </div>
    <div class="stat-grid" style="margin-top:14px">
      <div class="stat-tile"><div class="v" id="dCovered">0</div><div class="l">Covered</div></div>
      <div class="stat-tile"><div class="v" id="dRots">0</div><div class="l">Rotations</div></div>
      <div class="stat-tile"><div class="v" id="dActive">0</div><div class="l">Active</div></div>
      <div class="stat-tile"><div class="v" id="dRemain">0</div><div class="l">Remaining</div></div>
    </div>`;
  animateNumber($('#dCovered'), covered.size);
  animateNumber($('#dRots'), sorted.length);
  animateNumber($('#dActive'), activeCount);
  animateNumber($('#dRemain'), remaining);

  $('#detailActions').innerHTML = `
    <button class="btn btn-outline" id="aEdit">✎ Edit</button>
    <button class="btn btn-outline" id="aNext">⚡ Next block</button>
    <button class="btn" id="aYear">✨ Full year</button>`;
  $('#aEdit').onclick = () => openInternForm(intern);
  $('#aNext').onclick = () => doGenerate(intern, 'next');
  $('#aYear').onclick = () => doGenerate(intern, 'year');

  showFab(() => openRotationForm(intern));

  if (!sorted.length) {
    $('#rotationList').className = '';
    $('#rotationList').innerHTML = `
      <div class="empty">
        <span class="ic">📅</span>
        <div class="ttl">No rotations yet</div>
        <div>Tap <strong>+</strong> or <strong>✨ Full year</strong>.</div>
      </div>`;
    await renderInternAttendance(intern);
    return;
  }
  const deptById = new Map(departments.map((d) => [d.id, d]));
  $('#rotationList').className = 'stagger';
  $('#rotationList').innerHTML = sorted.map((r) => {
    const dept = deptById.get(r.department_id);
    const overrideTag = r.is_override ? '<span class="badge badge-override">override</span>' : '';
    const srcTag = `<span class="badge badge-${r.source}">${r.source}</span>`;
    const staffTag = dept && (dept.concurrent_interns || 1) > 1
      ? `<span class="badge" style="background:#FCE7F3;color:#9D174D">×${dept.concurrent_interns}</span>` : '';
    const lenTag = dept ? `<span class="badge badge-manual">${dept.block_days || 30}d</span>` : '';
    return `
      <div class="card-row" data-rot="${r.id}">
        <div class="grow" data-edit="${r.id}">
          <div class="title">${esc(dept?.name || '—')}</div>
          <div class="sub">${r.start_date} → ${r.end_date}  ${lenTag} ${staffTag} ${srcTag} ${overrideTag}</div>
          ${r.notes ? `<div class="sub" style="margin-top:4px">${esc(r.notes)}</div>` : ''}
        </div>
        <button class="btn btn-secondary" style="min-height:38px;padding:8px 10px;min-width:auto" data-edit-btn="${r.id}" aria-label="Edit">✎</button>
        <button class="btn btn-danger" style="min-height:38px;padding:8px 10px;min-width:auto" data-del="${r.id}" aria-label="Delete">✕</button>
      </div>`;
  }).join('');
  const openEdit = (id) => {
    const rot = sorted.find((r) => r.id === id);
    if (rot) openRotationForm(intern, rot);
  };
  $('#rotationList').querySelectorAll('[data-edit]').forEach((el) => {
    el.onclick = (e) => { e.stopPropagation(); openEdit(+el.dataset.edit); };
  });
  $('#rotationList').querySelectorAll('[data-edit-btn]').forEach((btn) => {
    btn.onclick = (e) => { e.stopPropagation(); openEdit(+btn.dataset.editBtn); };
  });
  $('#rotationList').querySelectorAll('[data-del]').forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      if (!(await confirmDialog('Delete this rotation?'))) return;
      await DB.remove('rotations', +btn.dataset.del);
      toast('Rotation deleted.', 'success');
      render();
    };
  });

  // Attendance section appended below the rotations list.
  await renderInternAttendance(intern);
}

// Build a department <option> label, including ×N staffing and 15/30d hints.
function deptOptionLabel(d) {
  const tags = [];
  if ((d.concurrent_interns || 1) > 1) tags.push(`×${d.concurrent_interns}`);
  tags.push(`${d.block_days || 30}d`);
  if (!d.is_active) tags.push('inactive');
  return `${d.name} — ${tags.join(' · ')}`;
}

async function openRotationForm(intern, existing = null) {
  const isEdit = !!existing;
  const [departments, rotations] = await Promise.all([
    DB.getAll('departments'),
    DB.getByIndex('rotations', 'intern_id', intern.id),
  ]);
  const depts = departments.sort((a, b) =>
    (b.rotation_priority || 0) - (a.rotation_priority || 0) || a.name.localeCompare(b.name));

  // Suggest end date when user picks dept / start (uses dept.block_days).
  const autoFillEndFromDept = () => {
    const dept = depts.find((d) => d.id === +$('#rDept').value);
    const startStr = $('#rStart').value;
    if (!dept || !startStr) return;
    const startD = Core.parseDate(startStr);
    if (!startD) return;
    const blockLen = dept.block_days || 30;
    const endD = Core.addDays(startD, blockLen - 1);
    // Only auto-fill if the field is empty or matches the previously-suggested value.
    const currentEnd = $('#rEnd').value;
    if (!currentEnd || currentEnd === $('#rEnd').dataset.suggested) {
      const iso = Core.toISODate(endD);
      $('#rEnd').value = iso;
      $('#rEnd').dataset.suggested = iso;
    }
  };

  openSheet({
    title: isEdit ? 'Edit Rotation' : 'Add Rotation',
    body: `
      <label class="field"><span class="lab">Department *</span>
        <select id="rDept">
          ${depts.map((d) => `<option value="${d.id}" ${existing?.department_id === d.id ? 'selected' : ''}>${esc(deptOptionLabel(d))}</option>`).join('')}
        </select>
        <div id="rDeptHint" style="font-size:12px;color:var(--muted);margin-top:6px"></div>
      </label>
      <div class="field-row">
        <label class="field"><span class="lab">Start *</span>
          <input type="date" id="rStart" value="${existing?.start_date ?? ''}" /></label>
        <label class="field"><span class="lab">End *</span>
          <input type="date" id="rEnd" value="${existing?.end_date ?? ''}" /></label>
      </div>
      <label class="field"><span class="lab">Notes</span>
        <textarea id="rNotes" rows="2" placeholder="Optional">${esc(existing?.notes ?? '')}</textarea></label>
      <div id="rConflict" class="alert alert-warning" style="display:none">
        <strong>Already done:</strong> <span id="rConflictMsg"></span>
        <label style="display:flex;gap:8px;align-items:center;margin-top:6px">
          <input type="checkbox" id="rOverride" /> Record anyway (override)
        </label>
      </div>
      ${isEdit ? `<button class="btn btn-danger btn-full" id="rDelete" style="margin-top:12px">Delete rotation</button>` : ''}
    `,
    footer: `
      <button class="btn btn-secondary" id="rCancel">Cancel</button>
      <button class="btn" id="rSave">${isEdit ? 'Save changes' : 'Add'}</button>`,
  });
  $('#rCancel').onclick = closeSheet;

  const updateDeptHint = () => {
    const dept = depts.find((d) => d.id === +$('#rDept').value);
    if (!dept) return;
    const bits = [`Block: ${dept.block_days || 30} days`];
    if ((dept.concurrent_interns || 1) > 1) {
      bits.push(`needs ${dept.concurrent_interns} interns concurrently`);
    }
    if (dept.coverage_note) bits.push(dept.coverage_note);
    $('#rDeptHint').textContent = bits.join(' · ');
  };
  const liveCheck = () => {
    const deptId = +$('#rDept').value;
    const conflict = Core.findConflict(intern, deptId, rotations, existing?.id ?? null);
    if (conflict) {
      const dn = depts.find((d) => d.id === deptId)?.name;
      $('#rConflictMsg').textContent =
        `${intern.name} already rotated in ${dn} (${conflict.start_date}..${conflict.end_date}).`;
      $('#rConflict').style.display = '';
    } else {
      $('#rConflict').style.display = 'none';
      $('#rOverride').checked = false;
    }
  };
  $('#rDept').onchange = () => { updateDeptHint(); liveCheck(); if (!isEdit) autoFillEndFromDept(); };
  $('#rStart').onchange = () => { if (!isEdit) autoFillEndFromDept(); };
  updateDeptHint();
  liveCheck();

  if (isEdit) {
    $('#rDelete').onclick = async () => {
      if (!(await confirmDialog('Delete this rotation?'))) return;
      await DB.remove('rotations', existing.id);
      closeSheet();
      toast('Rotation deleted.', 'success');
      render();
    };
  }

  $('#rSave').onclick = async () => {
    const deptId = +$('#rDept').value;
    const start = $('#rStart').value;
    const end = $('#rEnd').value;
    if (!deptId || !start || !end) { toast('Department, start, end are required.', 'warning'); return; }
    if (start > end) { toast('Start date is after end date.', 'warning'); return; }
    const conflict = Core.findConflict(intern, deptId, rotations, existing?.id ?? null);
    const override = $('#rOverride').checked;
    if (conflict && !override) { toast('Already done — tick override to save anyway.', 'warning'); return; }
    await DB.put('rotations', {
      ...(existing ?? {}),
      intern_id: intern.id,
      department_id: deptId,
      start_date: start,
      end_date: end,
      source: existing?.source ?? 'manual',
      is_override: !!conflict,
      notes: $('#rNotes').value.trim(),
    });
    closeSheet();
    toast(isEdit ? 'Rotation updated.' : 'Rotation added.', 'success');
    render();
  };
}

async function doGenerate(intern, mode) {
  if (!(await confirmDialog(mode === 'year'
    ? `Auto-fill every empty block in ${intern.name}'s FMGE year?`
    : `Auto-assign the next empty block for ${intern.name}?`))) return;
  const [departments, rotations] = await Promise.all([
    DB.getAll('departments'),
    DB.getByIndex('rotations', 'intern_id', intern.id),
  ]);
  let result;
  try {
    result = Core.generateRotations(intern, departments, rotations, mode);
  } catch (err) { toast(err.message, 'danger'); return; }
  for (const r of result.toCreate) await DB.put('rotations', r);
  const c = result.toCreate.length;
  const u = result.unfilled.length;
  if (c === 0 && u === 0) toast('No empty blocks to fill.', 'info');
  else if (u > 0) toast(`Created ${c}; ${u} block(s) unfilled (no eligible departments).`, 'warning');
  else toast(`Created ${c} rotation(s).`, 'success');
  render();
}

// ── Departments ───────────────────────────────────────────────────────────
async function renderDepartments() {
  const depts = await DB.getAll('departments');
  $('#deptList').className = 'dept-list stagger';
  $('#deptList').innerHTML = depts
    .sort((a, b) =>
      (b.rotation_priority || 0) - (a.rotation_priority || 0) || a.name.localeCompare(b.name))
    .map((d) => {
      const concurrent = d.concurrent_interns || 1;
      const blockLen = d.block_days || 30;
      const staffBadge = concurrent > 1
        ? `<span class="badge" style="background:#FCE7F3;color:#9D174D">×${concurrent} interns</span>` : '';
      const lenBadge = `<span class="badge badge-manual">${blockLen}d block</span>`;
      const noteLine = d.coverage_note
        ? `<div style="font-size:11px;color:var(--brand-dark);margin-top:4px">${esc(d.coverage_note)}</div>` : '';
      return `
      <label class="dept-row ${d.is_active ? '' : 'inactive'}">
        <input type="checkbox" data-id="${d.id}" ${d.is_active ? 'checked' : ''} />
        <div class="grow">
          <div style="font-weight:500">${esc(d.name)}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;align-items:center">
            ${lenBadge} ${staffBadge}
            <span style="font-size:11px;color:var(--muted)">Priority ${d.rotation_priority || 1}</span>
          </div>
          ${noteLine}
        </div>
      </label>`;
    }).join('');
  $('#deptList').querySelectorAll('input[type=checkbox]').forEach((cb) => {
    cb.onchange = async () => {
      const id = +cb.dataset.id;
      const dept = await DB.get('departments', id);
      dept.is_active = cb.checked;
      await DB.put('departments', dept);
      cb.closest('.dept-row').classList.toggle('inactive', !cb.checked);
    };
  });
}

// ── CSV import / export ───────────────────────────────────────────────────
function downloadBlob(name, content, type = 'text/csv') {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
}
function downloadCsvTemplate() {
  closeSheet();
  downloadBlob('intern_rotations_template.csv', Core.CSV_TEMPLATE);
}
async function exportAllCsv() {
  closeSheet();
  const [interns, departments, rotations] = await Promise.all([
    DB.getAll('interns'), DB.getAll('departments'), DB.getAll('rotations'),
  ]);
  const internById = new Map(interns.map((i) => [i.id, i]));
  const deptById = new Map(departments.map((d) => [d.id, d]));
  let csv = 'intern_email,department_name,start_date,end_date,notes,source,is_override\n';
  for (const r of rotations) {
    const i = internById.get(r.intern_id);
    const d = deptById.get(r.department_id);
    if (!i || !d) continue;
    const safe = (s) => (s ?? '').includes(',') || (s ?? '').includes('"')
      ? `"${String(s).replace(/"/g, '""')}"` : (s ?? '');
    csv += [i.email, d.name, r.start_date, r.end_date, safe(r.notes || ''), r.source, r.is_override].join(',') + '\n';
  }
  downloadBlob(`rotations_${Core.toISODate(new Date())}.csv`, csv);
  toast(`Exported ${rotations.length} rotations.`, 'success');
}

$('#csvFileInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const text = await file.text();
  const { headers, rows } = Core.parseCsv(text);
  const required = ['intern_email', 'department_name', 'start_date', 'end_date'];
  const missing = required.filter((c) => !headers.includes(c));
  if (missing.length) { toast(`CSV is missing columns: ${missing.join(', ')}`, 'danger'); return; }

  const [interns, departments] = await Promise.all([DB.getAll('interns'), DB.getAll('departments')]);
  const internsByEmail = new Map(interns.map((i) => [i.email.toLowerCase(), i]));
  const skipped = [];
  let imported = 0, overridden = 0;

  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const intern = internsByEmail.get((row.intern_email || '').toLowerCase());
    const existing = await DB.getAll('rotations');  // refresh to see prior inserts
    const validation = Core.validateImportRow(row, intern, departments, existing);
    if (!validation.ok) {
      skipped.push({ row: idx + 2, email: row.intern_email, dept: row.department_name, reason: validation.reason });
      continue;
    }
    await DB.put('rotations', validation.rotation);
    imported++;
    if (validation.rotation.is_override) overridden++;
  }

  openSheet({
    title: 'Import result',
    body: `
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        <span class="badge" style="background:var(--brand-soft);color:var(--brand-dark)">Imported: ${imported}</span>
        ${overridden ? `<span class="badge badge-override">Override: ${overridden}</span>` : ''}
        ${skipped.length ? `<span class="badge" style="background:#FEE2E2;color:#991B1B">Skipped: ${skipped.length}</span>` : ''}
      </div>
      ${skipped.length ? `
        <div style="font-weight:600;margin-bottom:6px;font-size:14px">Skipped rows</div>
        ${skipped.map((s) => `
          <div style="border:1px solid var(--border);border-radius:8px;padding:8px;margin-bottom:6px;font-size:13px">
            <div><strong>Row ${s.row}</strong> — ${esc(s.email)} → ${esc(s.dept)}</div>
            <div style="color:var(--danger);margin-top:2px">${esc(s.reason)}</div>
          </div>`).join('')}
      ` : '<p style="color:var(--muted);margin:0">All rows imported successfully.</p>'}`,
    footer: `<button class="btn btn-full" id="rDone">Done</button>`,
  });
  $('#rDone').onclick = () => { closeSheet(); render(); };
});

// ── Department drill-down sheet ───────────────────────────────────────────
async function openDeptDrilldown(deptId) {
  const [dept, interns, rotations] = await Promise.all([
    DB.get('departments', deptId),
    DB.getAll('interns'),
    DB.getAll('rotations'),
  ]);
  if (!dept) return;
  const cov = Core.deptCoverage(dept, rotations, interns);
  const need = dept.concurrent_interns || 1;
  const block = dept.block_days || 30;

  const renderGroup = (title, list, color, emptyMsg) => `
    <div style="margin-top:14px">
      <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:${color};margin-bottom:6px">
        ${title} <span style="color:var(--muted);font-weight:600">(${list.length})</span>
      </div>
      ${list.length
        ? `<div style="display:flex;flex-direction:column;gap:6px">${list.map((i) => `
            <div class="card-row" style="margin:0" onclick="closeSheet();location.hash='#/interns/${i.id}'">
              <div class="grow"><div class="title">${esc(i.name)}</div><div class="sub">${esc(i.email)}</div></div>
              <span class="chev">›</span>
            </div>`).join('')}</div>`
        : `<div style="font-size:13px;color:var(--muted);font-style:italic">${emptyMsg}</div>`}
    </div>`;

  openSheet({
    title: dept.name,
    body: `
      <div class="alert alert-info" style="margin-bottom:0">
        Block: <strong>${block} days</strong> · Needs <strong>${need} concurrent intern${need > 1 ? 's' : ''}</strong>
        ${dept.coverage_note ? ` · ${esc(dept.coverage_note)}` : ''}
      </div>
      ${renderGroup('In progress', cov.in_progress_by, '#7C3AED', 'No one assigned to this dept right now.')}
      ${renderGroup('Upcoming',    cov.upcoming_by,    '#3B82F6', 'No upcoming rotations scheduled.')}
      ${renderGroup('Already done',cov.done_by,        '#10B981', 'Nobody has completed this department yet.')}
      ${renderGroup('Yet to do',   cov.yet_to_do,      '#EF4444', 'All interns have covered this department.')}
    `,
    footer: `<button class="btn btn-full" id="ddClose">Close</button>`,
  });
  $('#ddClose').onclick = closeSheet;
}

// ── Attendance view ───────────────────────────────────────────────────────
let _attDate = Core.toISODate(new Date());

async function renderAttendance() {
  const input = $('#attDate');
  if (!input.value) input.value = _attDate;
  _attDate = input.value;
  input.onchange = () => { _attDate = input.value; renderAttendance(); };

  const [interns, attendance, rotations, departments] = await Promise.all([
    DB.getAll('interns'),
    DB.getAll('attendance'),
    DB.getAll('rotations'),
    DB.getAll('departments'),
  ]);
  const deptById = new Map(departments.map((d) => [d.id, d]));
  const byKey = new Map(
    attendance.filter((a) => a.date === _attDate).map((a) => [a.intern_id, a.status])
  );

  // Summary
  const sum = Core.attendanceSummary(attendance, null, _attDate, _attDate);
  $('#attSummary').innerHTML = sum.total
    ? `<span style="color:#10B981">P ${sum.present}</span> · <span style="color:#EF4444">A ${sum.absent}</span> · <span style="color:#F59E0B">L ${sum.leave}</span>`
    : `<span style="color:var(--muted)">${interns.length} unmarked</span>`;

  if (!interns.length) {
    $('#attList').className = '';
    $('#attList').innerHTML = `
      <div class="empty">
        <span class="ic">✅</span>
        <div class="ttl">No interns to mark</div>
        <div>Add interns first from the Interns tab.</div>
      </div>`;
    return;
  }
  $('#attList').className = 'stagger';
  $('#attList').innerHTML = interns
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((i) => {
      const status = byKey.get(i.id) || null;
      const rot = Core.rotationOnDate(rotations, i.id, _attDate);
      const dept = rot ? deptById.get(rot.department_id) : null;
      const subtitle = dept
        ? `Rotation: ${esc(dept.name)}`
        : '<span style="color:var(--muted)">No active rotation</span>';
      return `
        <div class="att-row" data-id="${i.id}">
          <div class="grow" style="min-width:0">
            <div class="title">${esc(i.name)}</div>
            <div class="sub">${subtitle}</div>
          </div>
          <div class="att-btns">
            <button class="att-btn att-p ${status === 'present' ? 'on' : ''}" data-st="present" aria-label="Present">P</button>
            <button class="att-btn att-a ${status === 'absent' ? 'on' : ''}" data-st="absent" aria-label="Absent">A</button>
            <button class="att-btn att-l ${status === 'leave' ? 'on' : ''}" data-st="leave" aria-label="Leave">L</button>
          </div>
        </div>`;
    }).join('');
  $('#attList').querySelectorAll('.att-row').forEach((row) => {
    const id = +row.dataset.id;
    row.querySelectorAll('.att-btn').forEach((btn) => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        const newStatus = btn.dataset.st;
        const wasOn = btn.classList.contains('on');
        if (wasOn) {
          await DB.removeAttendance(id, _attDate);
        } else {
          await DB.setAttendance(id, _attDate, newStatus);
        }
        renderAttendance();
      };
    });
  });
}

// ── Intern detail: attendance section ─────────────────────────────────────
async function renderInternAttendance(intern) {
  const wrap = $('#detailAttendance');
  if (!wrap) return;
  const all = await DB.getByIndex('attendance', 'intern_id', intern.id);
  const today = Core.toISODate(new Date());
  const start30 = Core.toISODate(Core.addDays(new Date(), -29));
  const sum = Core.attendanceSummary(all, intern.id, start30, today);
  const days = Core.attendanceLastN(all, intern.id, 30);
  const todayStatus = days[days.length - 1]?.status || null;

  const statusClass = (s) =>
    s === 'present' ? 'att-p' : s === 'absent' ? 'att-a' : s === 'leave' ? 'att-l' : 'att-none';
  const cells = days.map((d) => `
    <div class="hm-cell ${statusClass(d.status)}" title="${d.date}${d.status ? ': ' + d.status : ''}"></div>
  `).join('');

  wrap.innerHTML = `
    <h2 class="section-title">Attendance · last 30 days</h2>
    <div class="card">
      <div class="stat-grid" style="grid-template-columns:repeat(3,1fr);margin-bottom:10px">
        <div class="stat-tile"><div class="v" id="aP">0</div><div class="l">Present</div></div>
        <div class="stat-tile"><div class="v" id="aA">0</div><div class="l">Absent</div></div>
        <div class="stat-tile"><div class="v" id="aL">0</div><div class="l">Leave</div></div>
      </div>
      <div class="hm-grid">${cells}</div>
      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--muted);margin-top:6px">
        <span>30 days ago</span><span>today</span>
      </div>
      <div class="btn-row" style="margin-top:14px">
        <button class="btn btn-outline" id="aMark">Mark today</button>
        <button class="btn btn-secondary" id="aGo">Open Attendance tab</button>
      </div>
      <div style="font-size:12px;color:var(--muted);margin-top:8px">
        Today: <strong>${todayStatus ? todayStatus.toUpperCase() : 'not marked'}</strong>
        · Attendance rate: <strong>${sum.pct_present}%</strong>
      </div>
    </div>`;
  animateNumber($('#aP'), sum.present);
  animateNumber($('#aA'), sum.absent);
  animateNumber($('#aL'), sum.leave);
  $('#aMark').onclick = () => openMarkSheet(intern, today, todayStatus);
  $('#aGo').onclick = () => { location.hash = '#/attendance'; };
}

function openMarkSheet(intern, date, currentStatus) {
  openSheet({
    title: `Mark ${intern.name}`,
    body: `
      <div style="font-size:13px;color:var(--muted);margin-bottom:12px">For <strong>${date}</strong></div>
      <div class="btn-row" style="margin:0">
        <button class="btn att-mark att-p" data-st="present">Present</button>
        <button class="btn att-mark att-a" data-st="absent">Absent</button>
        <button class="btn att-mark att-l" data-st="leave">Leave</button>
      </div>
      ${currentStatus ? `<button class="btn btn-secondary btn-full" id="mClear" style="margin-top:12px">Clear (currently ${currentStatus})</button>` : ''}
    `,
    footer: `<button class="btn btn-full btn-secondary" id="mCancel">Cancel</button>`,
  });
  $('#mCancel').onclick = closeSheet;
  if (currentStatus) {
    $('#mClear').onclick = async () => {
      await DB.removeAttendance(intern.id, date);
      closeSheet();
      toast('Cleared.', 'success');
      render();
    };
  }
  document.querySelectorAll('.att-mark').forEach((btn) => {
    btn.onclick = async () => {
      await DB.setAttendance(intern.id, date, btn.dataset.st);
      closeSheet();
      toast('Saved.', 'success');
      render();
    };
  });
}

// ── Bootstrap ─────────────────────────────────────────────────────────────
(async function init() {
  try {
    await DB.open();
    await DB.seedIfEmpty();
    await DB.migrateDepartments();   // backfill new fields on existing DBs
  } catch (err) {
    toast('Storage init failed: ' + err.message, 'danger');
    console.error(err);
  }
  render();
})();
