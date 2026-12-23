/* =====================================================================
   Behavior Tracker - Frontend Application (app.js)
   ===================================================================== */

// Existing deployed Google Apps Script Web App URL
const API_URL = 'https://script.google.com/macros/s/AKfycbxHJg2r1zkY5PgAYPYA-DiSHfgeu1A-nvkkDm5FXHoGCJRENx-f9kphPSEq300XqLk/exec';

// Authorized usernames (case-insensitive)
const ALLOWED_USERNAMES = ['towens@crec.org', 'towens', 'cglanovsky'];

// Generate 28 fifteen-minute school day intervals: 8:40-8:55 through 3:25-3:40
function buildTimeSlots() {
  const slots = [];
  const startMin = 8 * 60 + 40;  // 8:40 AM
  const endMin = 15 * 60 + 40;   // 3:40 PM

  const fmt = (totalMins) => {
    let h = Math.floor(totalMins / 60);
    const m = (totalMins % 60).toString().padStart(2, '0');
    if (h > 12) h -= 12;
    return `${h}:${m}`;
  };

  for (let t = startMin; t < endMin; t += 15) {
    slots.push(`${fmt(t)}-${fmt(t + 15)}`);
  }
  return slots;
}

const TIME_SLOTS = buildTimeSlots();
const TIME_SLOT_INDEX = Object.fromEntries(TIME_SLOTS.map((s, i) => [s, i]));

const MOBILE_TRACKING_MQ = window.matchMedia('(max-width: 768px)');
const MOBILE_VISIBLE_SLOTS = 3;

function buildMobileTimeWindows() {
  const maxStart = Math.max(0, TIME_SLOTS.length - MOBILE_VISIBLE_SLOTS);
  const starts = [];
  for (let i = 0; i < maxStart; i += MOBILE_VISIBLE_SLOTS) {
    starts.push(i);
  }
  if (starts.length === 0 || starts[starts.length - 1] !== maxStart) {
    starts.push(maxStart);
  }
  return starts;
}

const MOBILE_TIME_WINDOWS = buildMobileTimeWindows();

function isMobileTrackingLayout() {
  return MOBILE_TRACKING_MQ.matches;
}

function getCurrentSchoolSlotIndex() {
  const now = new Date();
  const mins = now.getHours() * 60 + now.getMinutes();
  const startMin = 8 * 60 + 40; // 8:40 AM
  const endMin = 15 * 60 + 40;  // 3:40 PM
  if (mins < startMin || mins >= endMin) return -1;
  return Math.floor((mins - startMin) / 15);
}

function getWindowIndexForSlot(slotIdx) {
  if (slotIdx < 0) return 0;
  for (let i = MOBILE_TIME_WINDOWS.length - 1; i >= 0; i--) {
    const start = MOBILE_TIME_WINDOWS[i];
    if (slotIdx >= start && slotIdx < start + MOBILE_VISIBLE_SLOTS) {
      return i;
    }
  }
  return 0;
}

function getVisibleMobileSlots() {
  const start = MOBILE_TIME_WINDOWS[state.mobileTimeWindowIdx] ?? 0;
  return TIME_SLOTS.slice(start, start + MOBILE_VISIBLE_SLOTS);
}

function formatWindowLabel(startIdx) {
  const first = TIME_SLOTS[startIdx] || '';
  const last = TIME_SLOTS[Math.min(TIME_SLOTS.length - 1, startIdx + MOBILE_VISIBLE_SLOTS - 1)] || first;
  const startStr = first.split('-')[0] || '';
  const endStr = last.split('-')[1] || '';
  return `${startStr} – ${endStr}`;
}

function getWindowIncidentTotal(startIdx) {
  const student = getSelectedStudent();
  if (!student) return 0;
  const slots = TIME_SLOTS.slice(startIdx, startIdx + MOBILE_VISIBLE_SLOTS);
  let total = 0;
  slots.forEach(slot => {
    student.behaviors.forEach(b => {
      total += Number((state.dayCounts[slot] && state.dayCounts[slot][b]) || 0);
    });
  });
  return total;
}

function setInitialMobileWindowForDate(dateStr) {
  if (dateStr === getTodayDateStr()) {
    const nowSlot = getCurrentSchoolSlotIndex();
    state.mobileTimeWindowIdx = nowSlot >= 0 ? getWindowIndexForSlot(nowSlot) : 0;
  } else {
    state.mobileTimeWindowIdx = 0;
  }
}

function stepMobileTimeWindow(delta) {
  const next = Math.max(0, Math.min(MOBILE_TIME_WINDOWS.length - 1, state.mobileTimeWindowIdx + delta));
  if (next === state.mobileTimeWindowIdx) return;
  state.mobileTimeWindowIdx = next;
  renderIntervalGrid();
}

function jumpToCurrentMobileTimeWindow() {
  const nowSlot = getCurrentSchoolSlotIndex();
  if (nowSlot >= 0) {
    state.mobileTimeWindowIdx = getWindowIndexForSlot(nowSlot);
  } else {
    const now = new Date();
    const mins = now.getHours() * 60 + now.getMinutes();
    state.mobileTimeWindowIdx = mins >= 15 * 60 + 40 ? MOBILE_TIME_WINDOWS.length - 1 : 0;
    showToast('Outside school hours (8:40 – 3:40).', 'info');
  }
  renderIntervalGrid();
}
const DAY_ORDER = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

// Warm, harmonious chart palette
const CHART_COLORS = [
  '#3d6b5d', '#c26d4a', '#d1973c', '#7b6888', '#528296',
  '#9c6b53', '#6b8e5b', '#c06c78', '#5b6c8f', '#b6895b'
];

// Apply subtle warm Chart.js global defaults
if (typeof Chart !== 'undefined') {
  Chart.defaults.font.family = "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif";
  Chart.defaults.color = '#6e655d';
  Chart.defaults.borderColor = '#ece6dc';
}

// ==================== APPLICATION STATE ====================
const state = {
  currentUser: null,
  currentView: 'start',
  previousViewBeforeReview: 'start',
  useLocalMode: false,

  behaviors: [],          // [{ name, definition }]
  students: [],           // [{ id, firstName, lastName, fullName, behaviors: [] }]
  archivedStudents: [],   // [{ id, firstName, lastName, fullName, behaviors: [], archivedAt, archivedBy, logCount, totalIncidents }]
  pendingRemoveStudentId: null,

  // Student tracking state
  selectedStudentId: null,
  selectedDate: getTodayWeekdayStr(),
  dayCounts: {},          // { [timeSlot]: { [behaviorName]: number } }
  originalDayCounts: {},  // Baseline snapshot of last loaded/submitted counts
  hasUnsavedTracking: false,
  mobileTimeWindowIdx: 0,
  expandedMobileDefs: new Set(),
  dirtyLibraryNames: new Set(),

  // Pending navigation callback when unsaved changes modal is open
  pendingNavigation: null,

  // Review data state
  reviewLogs: [],         // [{ date, studentId, studentName, timeSlot, behavior, count, updatedBy, updatedAt }]
  reviewSort: { col: 'date', dir: 'desc' },
  activeQuickRange: 'all',
  toggledBehaviors: {},   // { [behaviorName]: boolean }
  charts: {}
};

// ==================== DATE UTILITIES (LOCAL TIMEZONE SAFE) ====================
function getTodayDateStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseLocalDate(dateStr) {
  if (!dateStr) return new Date();
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function addDays(dateStr, delta) {
  const dt = parseLocalDate(dateStr);
  dt.setDate(dt.getDate() + delta);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isWeekend(dateStr) {
  if (!dateStr) return false;
  const day = parseLocalDate(dateStr).getDay();
  return day === 0 || day === 6;
}

function snapToWeekday(dateStr, direction = -1) {
  if (!dateStr) return '';
  let cur = dateStr;
  const step = direction >= 0 ? 1 : -1;
  let guard = 0;
  while (isWeekend(cur) && guard < 7) {
    cur = addDays(cur, step);
    guard++;
  }
  return cur;
}

function addWeekdays(dateStr, delta) {
  if (!dateStr) return getTodayWeekdayStr();
  if (delta === 0) return snapToWeekday(dateStr, -1);
  const step = delta > 0 ? 1 : -1;
  let remaining = Math.abs(delta);
  let cur = dateStr;
  while (remaining > 0) {
    cur = addDays(cur, step);
    if (!isWeekend(cur)) remaining--;
  }
  return cur;
}

function getTodayWeekdayStr() {
  return snapToWeekday(getTodayDateStr(), -1);
}

function formatReadableDate(dateStr) {
  const dt = parseLocalDate(dateStr);
  return dt.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

function getDayShort(dateStr) {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return days[parseLocalDate(dateStr).getDay()];
}

function getDateRangeArray(startStr, endStr, skipWeekends = true) {
  const dates = [];
  if (!startStr || !endStr || startStr > endStr) return dates;
  let cur = startStr;
  let guard = 0;
  while (cur <= endStr && guard < 2000) {
    if (!skipWeekends || !isWeekend(cur)) {
      dates.push(cur);
    }
    cur = addDays(cur, 1);
    guard++;
  }
  return dates;
}

function getInitials(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'ST';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function formatIsoShortDate(isoStr) {
  if (!isoStr) return 'Unknown';
  const dt = new Date(isoStr);
  if (isNaN(dt.getTime())) return String(isoStr);
  return dt.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function getArchiveExpirationInfo(archivedAtIso) {
  const archivedDt = new Date(archivedAtIso);
  if (isNaN(archivedDt.getTime())) {
    return { expiresLabel: '1 year after archiving', daysLeft: null };
  }
  const expDt = new Date(archivedDt.getTime());
  expDt.setFullYear(expDt.getFullYear() + 1);
  const diffMs = expDt.getTime() - Date.now();
  const daysLeft = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
  const expiresLabel = expDt.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  return { expiresLabel, daysLeft };
}

// ==================== API & LOCAL FALLBACK LAYER ====================
const LOCAL_KEY = 'behavior_tracker_local_db_v2';

function purgeExpiredLocalArchives(db) {
  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - 1);
  const cutoffMs = cutoff.getTime();

  const beforeStu = (db.archivedStudents || []).length;
  const beforeLogs = (db.archivedLogs || []).length;

  db.archivedStudents = (db.archivedStudents || []).filter(s => {
    const dt = new Date(s.archivedAt);
    return isNaN(dt.getTime()) || dt.getTime() > cutoffMs;
  });
  db.archivedLogs = (db.archivedLogs || []).filter(l => {
    const dt = new Date(l.archivedAt);
    return isNaN(dt.getTime()) || dt.getTime() > cutoffMs;
  });

  if (db.archivedStudents.length !== beforeStu || db.archivedLogs.length !== beforeLogs) {
    saveLocalDB(db);
  }
}

function enrichLocalArchivedStudents(db) {
  const logs = db.archivedLogs || [];
  return (db.archivedStudents || [])
    .map(s => {
      const stuLogs = logs.filter(l => l.studentId === s.id);
      return {
        ...s,
        logCount: stuLogs.length,
        totalIncidents: stuLogs.reduce((sum, l) => sum + (Number(l.count) || 0), 0)
      };
    })
    .sort((a, b) => String(b.archivedAt || '').localeCompare(String(a.archivedAt || '')));
}

function loadLocalDB() {
  let db = null;
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (raw) db = JSON.parse(raw);
  } catch (_) {}
  if (!db) {
    db = {
      behaviors: [
        { name: 'Off-Task', definition: 'Looking away from assigned materials or engaging in non-assigned activity for more than 10 seconds.' },
        { name: 'Verbal Outburst', definition: 'Speaking loudly, yelling, or making disruptive remarks without permission.' },
        { name: 'Out of Seat', definition: 'Leaving assigned seat or designated work area without staff permission.' }
      ],
      students: [],
      logs: [],
      archivedStudents: [],
      archivedLogs: []
    };
  }
  if (!Array.isArray(db.archivedStudents)) db.archivedStudents = [];
  if (!Array.isArray(db.archivedLogs)) db.archivedLogs = [];
  purgeExpiredLocalArchives(db);
  return db;
}

function saveLocalDB(db) {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(db));
}

async function apiGet(params) {
  if (state.useLocalMode) return localApiGet(params);
  const qs = new URLSearchParams(params).toString();
  const res = await fetch(`${API_URL}?${qs}`);
  if (!res.ok) throw new Error(`Server returned ${res.status}`);
  const data = await res.json();
  if (data && data.error) throw new Error(data.error);
  return data;
}

async function apiPost(payload) {
  if (state.useLocalMode) return localApiPost(payload);
  const res = await fetch(API_URL, {
    method: 'POST',
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error(`Server returned ${res.status}`);
  const data = await res.json();
  if (data && data.error) throw new Error(data.error);
  return data;
}

function localApiGet(params) {
  const db = loadLocalDB();
  if (params.action === 'getInitialData') {
    return {
      behaviors: db.behaviors,
      students: db.students,
      archivedStudents: enrichLocalArchivedStudents(db)
    };
  }
  if (params.action === 'getArchivedStudents') {
    return { archivedStudents: enrichLocalArchivedStudents(db) };
  }
  if (params.action === 'getStudentDayData') {
    const counts = {};
    db.logs
      .filter(l => l.studentId === params.studentId && l.date === params.date)
      .forEach(l => {
        if (!counts[l.timeSlot]) counts[l.timeSlot] = {};
        counts[l.timeSlot][l.behavior] = Number(l.count) || 0;
      });
    return { studentId: params.studentId, date: params.date, counts };
  }
  if (params.action === 'getReviewData') {
    const pool = params.source === 'archive' ? db.archivedLogs : db.logs;
    const logs = params.studentId && params.studentId !== 'ALL'
      ? pool.filter(l => l.studentId === params.studentId)
      : pool;
    return { logs };
  }
  return {};
}

function localApiPost(payload) {
  const db = loadLocalDB();
  switch (payload.action) {
    case 'addBehavior': {
      const exists = db.behaviors.some(b => b.name.toLowerCase() === payload.name.toLowerCase());
      if (!exists) {
        db.behaviors.push({ name: payload.name, definition: payload.definition || '' });
        saveLocalDB(db);
      }
      return { behaviors: db.behaviors };
    }
    case 'updateBehaviorDefinition': {
      const target = db.behaviors.find(b => b.name === payload.name);
      if (target) {
        target.definition = payload.definition || '';
        saveLocalDB(db);
      }
      return { behaviors: db.behaviors };
    }
    case 'addStudent': {
      const id = 'stu_' + Date.now();
      const student = {
        id,
        firstName: payload.firstName,
        lastName: payload.lastName,
        fullName: `${payload.firstName} ${payload.lastName}`.trim(),
        behaviors: payload.behaviors || []
      };
      db.students.push(student);
      saveLocalDB(db);
      return { students: db.students, student };
    }
    case 'updateStudent': {
      const idx = db.students.findIndex(s => s.id === payload.id);
      if (idx !== -1) {
        db.students[idx] = {
          ...db.students[idx],
          firstName: payload.firstName,
          lastName: payload.lastName,
          fullName: `${payload.firstName} ${payload.lastName}`.trim(),
          behaviors: payload.behaviors || []
        };
        saveLocalDB(db);
      }
      return { students: db.students };
    }
    case 'archiveStudent': {
      const idx = db.students.findIndex(s => s.id === payload.id);
      if (idx === -1) throw new Error('Student not found.');
      const [removed] = db.students.splice(idx, 1);
      const nowIso = new Date().toISOString();
      const movedLogs = db.logs.filter(l => l.studentId === payload.id);
      db.logs = db.logs.filter(l => l.studentId !== payload.id);

      db.archivedStudents.push({
        ...removed,
        archivedAt: nowIso,
        archivedBy: payload.username || ''
      });
      movedLogs.forEach(l => {
        db.archivedLogs.push({
          ...l,
          archivedAt: nowIso,
          archivedBy: payload.username || ''
        });
      });
      saveLocalDB(db);
      return {
        success: true,
        students: db.students,
        archivedStudents: enrichLocalArchivedStudents(db),
        movedLogCount: movedLogs.length
      };
    }
    case 'restoreStudent': {
      const idx = db.archivedStudents.findIndex(s => s.id === payload.id);
      if (idx === -1) throw new Error('Archived student not found.');
      const [archived] = db.archivedStudents.splice(idx, 1);
      const restoredLogs = db.archivedLogs.filter(l => l.studentId === payload.id);
      db.archivedLogs = db.archivedLogs.filter(l => l.studentId !== payload.id);

      if (!db.students.some(s => s.id === archived.id)) {
        db.students.push({
          id: archived.id,
          firstName: archived.firstName,
          lastName: archived.lastName,
          fullName: archived.fullName,
          behaviors: archived.behaviors || []
        });
      }
      restoredLogs.forEach(l => {
        const { archivedAt, archivedBy, ...cleanLog } = l;
        db.logs.push(cleanLog);
      });
      saveLocalDB(db);
      return {
        success: true,
        students: db.students,
        archivedStudents: enrichLocalArchivedStudents(db)
      };
    }
    case 'saveDayData': {
      db.logs = db.logs.filter(l => !(l.studentId === payload.studentId && l.date === payload.date));
      const nowIso = new Date().toISOString();
      Object.entries(payload.counts || {}).forEach(([timeSlot, behaviorMap]) => {
        Object.entries(behaviorMap || {}).forEach(([behavior, count]) => {
          if (Number(count) > 0) {
            db.logs.push({
              date: payload.date,
              studentId: payload.studentId,
              studentName: payload.studentName,
              timeSlot,
              behavior,
              count: Number(count),
              updatedBy: payload.username || '',
              updatedAt: nowIso
            });
          }
        });
      });
      saveLocalDB(db);
      return { success: true };
    }
    default:
      return { success: true };
  }
}

// Normalize data in case an older Apps Script schema is still deployed
function normalizeInitialData(data) {
  const rawBehaviors = data.behaviors || [];
  const behaviors = rawBehaviors.map(b => {
    if (typeof b === 'string') return { name: b, definition: '' };
    return { name: b.name || '', definition: b.definition || '' };
  }).filter(b => b.name);

  const normalizeStudent = (s, idx) => {
    if (typeof s === 'string') {
      const parts = s.trim().split(/\s+/);
      const firstName = parts[0] || s;
      const lastName = parts.slice(1).join(' ');
      return { id: `legacy_${idx}_${s}`, firstName, lastName, fullName: s, behaviors: [] };
    }
    const firstName = s.firstName || '';
    const lastName = s.lastName || '';
    return {
      id: s.id || `${firstName}_${lastName}`,
      firstName,
      lastName,
      fullName: s.fullName || `${firstName} ${lastName}`.trim(),
      behaviors: Array.isArray(s.behaviors) ? s.behaviors : [],
      ...(s.archivedAt !== undefined ? {
        archivedAt: s.archivedAt || '',
        archivedBy: s.archivedBy || '',
        logCount: Number(s.logCount) || 0,
        totalIncidents: Number(s.totalIncidents) || 0
      } : {})
    };
  };

  const students = (data.students || []).map(normalizeStudent);
  const archivedStudents = (data.archivedStudents || []).map(normalizeStudent);

  return { behaviors, students, archivedStudents };
}

// ==================== UI HELPERS ====================
let toastTimer = null;
function showToast(message, type = 'info') {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = `toast ${type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : ''}`;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function updateConnectionBadge() {
  const badge = document.getElementById('connection-badge');
  if (!badge) return;
  if (state.useLocalMode) {
    badge.textContent = 'Local Demo Mode';
    badge.className = 'status-pill status-local';
  } else {
    badge.textContent = 'Google Sheets';
    badge.className = 'status-pill status-live';
  }
}

function hasAnyUnsavedChanges() {
  if (state.currentView === 'student' && state.hasUnsavedTracking) return true;
  if (state.currentView === 'library' && state.dirtyLibraryNames.size > 0) return true;
  return false;
}

function guardNavigation(proceedFn) {
  if (!hasAnyUnsavedChanges()) {
    proceedFn();
    return;
  }
  state.pendingNavigation = proceedFn;
  const textEl = document.getElementById('unsaved-modal-text');
  if (state.currentView === 'library') {
    textEl.textContent = 'You have unsaved behavior definition edits. Would you like to save your changes before leaving?';
  } else {
    textEl.textContent = 'You have unsaved behavior data for this date. Would you like to submit your changes to the spreadsheet before leaving?';
  }
  document.getElementById('unsaved-modal').classList.remove('hidden');
}

function showView(viewName) {
  const map = {
    start: 'start-view',
    library: 'behavior-library-view',
    roster: 'roster-view',
    archive: 'archive-view',
    student: 'student-view',
    review: 'review-view'
  };
  Object.values(map).forEach(id => document.getElementById(id).classList.add('hidden'));
  document.getElementById(map[viewName]).classList.remove('hidden');
  state.currentView = viewName;
}

// ==================== INITIAL DATA LOAD ====================
async function fetchInitialData() {
  try {
    const raw = await apiGet({ action: 'getInitialData' });
    const normalized = normalizeInitialData(raw);
    state.behaviors = normalized.behaviors;
    state.students = normalized.students;
    state.archivedStudents = normalized.archivedStudents;
    updateArchiveCountBadge();
    document.getElementById('offline-banner').classList.add('hidden');
  } catch (err) {
    console.error('Failed to load initial data:', err);
    document.getElementById('offline-banner').classList.remove('hidden');
    showToast('Unable to reach Google Sheets backend.', 'error');
  }
}

// ==================== AUTH / START SCREEN ====================
function handleLogin(e) {
  e.preventDefault();
  const input = document.getElementById('username-input');
  const errorEl = document.getElementById('login-error');
  const entered = input.value.trim().toLowerCase();

  if (!ALLOWED_USERNAMES.includes(entered)) {
    errorEl.classList.remove('hidden');
    input.focus();
    return;
  }

  errorEl.classList.add('hidden');
  state.currentUser = entered;
  localStorage.setItem('bt_username', entered);
  enterStartMenu();
}

async function enterStartMenu() {
  document.getElementById('login-card').classList.add('hidden');
  document.getElementById('start-menu').classList.remove('hidden');
  document.getElementById('app-header').classList.remove('hidden');
  document.getElementById('current-user-label').textContent = state.currentUser;
  document.getElementById('welcome-username').textContent = state.currentUser;
  updateConnectionBadge();
  showView('start');
  await fetchInitialData();
}

function signOut() {
  guardNavigation(() => {
    state.currentUser = null;
    state.originalDayCounts = {};
    state.hasUnsavedTracking = false;
    state.dirtyLibraryNames.clear();
    localStorage.removeItem('bt_username');
    document.getElementById('app-header').classList.add('hidden');
    document.getElementById('start-menu').classList.add('hidden');
    document.getElementById('login-card').classList.remove('hidden');
    document.getElementById('username-input').value = '';
    showView('start');
  });
}

// ==================== BEHAVIOR LIBRARY VIEW ====================
async function openBehaviorLibrary() {
  showView('library');
  await fetchInitialData();
  renderBehaviorLibrary();
}

function renderBehaviorLibrary() {
  const filter = (document.getElementById('library-search-input').value || '').trim().toLowerCase();
  const listEl = document.getElementById('behavior-library-list');
  const filtered = state.behaviors.filter(b =>
    b.name.toLowerCase().includes(filter) || (b.definition || '').toLowerCase().includes(filter)
  );

  document.getElementById('library-count-badge').textContent =
    `${state.behaviors.length} behavior${state.behaviors.length === 1 ? '' : 's'}`;

  if (filtered.length === 0) {
    listEl.innerHTML = `<li class="empty-state">No target behaviors match your search.</li>`;
    return;
  }

  listEl.innerHTML = filtered.map(b => {
    const isDirty = state.dirtyLibraryNames.has(b.name);
    return `
      <li class="library-item" data-behavior-name="${escapeHtml(b.name)}">
        <div class="library-item-header">
          <span class="library-behavior-name">${escapeHtml(b.name)}</span>
          <span class="library-item-status ${isDirty ? '' : 'hidden'}">Unsaved edit</span>
        </div>
        <div class="library-def-row">
          <textarea
            class="input-field library-def-input"
            data-behavior="${escapeHtml(b.name)}"
            placeholder="Enter behavior definition..."
          >${escapeHtml(b.definition || '')}</textarea>
          <button
            type="button"
            class="btn ${isDirty ? 'primary' : ''} save-def-btn"
            data-behavior="${escapeHtml(b.name)}"
          >Save</button>
        </div>
      </li>
    `;
  }).join('');

  listEl.querySelectorAll('.library-def-input').forEach(textarea => {
    textarea.addEventListener('input', () => {
      const name = textarea.dataset.behavior;
      const orig = state.behaviors.find(b => b.name === name)?.definition || '';
      const item = textarea.closest('.library-item');
      const status = item.querySelector('.library-item-status');
      const btn = item.querySelector('.save-def-btn');

      if (textarea.value !== orig) {
        state.dirtyLibraryNames.add(name);
        status.classList.remove('hidden');
        btn.classList.add('primary');
      } else {
        state.dirtyLibraryNames.delete(name);
        status.classList.add('hidden');
        btn.classList.remove('primary');
      }
    });
  });

  listEl.querySelectorAll('.save-def-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const name = btn.dataset.behavior;
      const textarea = listEl.querySelector(`textarea[data-behavior="${CSS.escape(name)}"]`);
      await saveBehaviorDefinition(name, textarea.value.trim());
    });
  });
}

async function saveBehaviorDefinition(name, definition) {
  try {
    const res = await apiPost({ action: 'updateBehaviorDefinition', name, definition });
    if (res && res.behaviors) {
      state.behaviors = normalizeInitialData(res).behaviors;
    } else {
      const target = state.behaviors.find(b => b.name === name);
      if (target) target.definition = definition;
    }
    state.dirtyLibraryNames.delete(name);
    renderBehaviorLibrary();
    showToast(`Saved definition for "${name}".`, 'success');
    return true;
  } catch (err) {
    console.error(err);
    showToast('Failed to save behavior definition.', 'error');
    return false;
  }
}

async function saveAllDirtyLibraryDefinitions() {
  const listEl = document.getElementById('behavior-library-list');
  const names = Array.from(state.dirtyLibraryNames);
  for (const name of names) {
    const textarea = listEl.querySelector(`textarea[data-behavior="${CSS.escape(name)}"]`);
    if (textarea) {
      const ok = await saveBehaviorDefinition(name, textarea.value.trim());
      if (!ok) return false;
    }
  }
  return true;
}

async function handleAddBehaviorSubmit(e) {
  e.preventDefault();
  const nameInput = document.getElementById('new-behavior-name');
  const defInput = document.getElementById('new-behavior-definition');
  const name = nameInput.value.trim();
  const definition = defInput.value.trim();

  if (!name) return;
  if (state.behaviors.some(b => b.name.toLowerCase() === name.toLowerCase())) {
    showToast('A target behavior with that name already exists.', 'error');
    return;
  }

  try {
    const res = await apiPost({ action: 'addBehavior', name, definition });
    if (res && res.behaviors) {
      state.behaviors = normalizeInitialData(res).behaviors;
    } else {
      state.behaviors.push({ name, definition });
    }
    nameInput.value = '';
    defInput.value = '';
    closeModal('add-behavior-modal');
    renderBehaviorLibrary();
    showToast(`Added "${name}" to Behavior Library.`, 'success');
  } catch (err) {
    console.error(err);
    showToast('Failed to add target behavior.', 'error');
  }
}

// ==================== STUDENT ROSTER VIEW ====================
function updateArchiveCountBadge() {
  const badge = document.getElementById('archive-count-badge');
  if (!badge) return;
  const count = state.archivedStudents.length;
  badge.textContent = count;
  badge.classList.toggle('hidden', count === 0);
}

async function openStudentRoster() {
  showView('roster');
  await fetchInitialData();
  renderStudentRoster();
}

function renderStudentRoster() {
  updateArchiveCountBadge();
  const grid = document.getElementById('student-roster-grid');
  const empty = document.getElementById('roster-empty-state');

  if (state.students.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }

  empty.classList.add('hidden');
  const sorted = [...state.students].sort((a, b) => a.fullName.localeCompare(b.fullName));

  grid.innerHTML = sorted.map(s => `
    <div class="student-card">
      <button type="button" class="student-select-btn" data-student-id="${escapeHtml(s.id)}">
        <span class="student-avatar" aria-hidden="true">${escapeHtml(getInitials(s.fullName))}</span>
        <span class="student-card-info">
          <span class="student-card-name">${escapeHtml(s.fullName)}</span>
          <span class="student-card-meta">${s.behaviors.length} target behavior${s.behaviors.length === 1 ? '' : 's'}</span>
        </span>
      </button>
      <div class="student-card-footer">
        <div class="student-card-actions">
          <button type="button" class="btn btn-sm btn-ghost edit-student-btn" data-student-id="${escapeHtml(s.id)}">Edit</button>
          <button type="button" class="btn btn-sm btn-ghost-danger remove-student-btn" data-student-id="${escapeHtml(s.id)}">Remove</button>
        </div>
        <button type="button" class="btn btn-sm primary open-student-btn" data-student-id="${escapeHtml(s.id)}">Track →</button>
      </div>
    </div>
  `).join('');

  grid.querySelectorAll('.student-select-btn, .open-student-btn').forEach(btn => {
    btn.addEventListener('click', () => openStudentTracking(btn.dataset.studentId));
  });

  grid.querySelectorAll('.edit-student-btn').forEach(btn => {
    btn.addEventListener('click', () => openStudentModal(btn.dataset.studentId));
  });

  grid.querySelectorAll('.remove-student-btn').forEach(btn => {
    btn.addEventListener('click', () => openRemoveStudentModal(btn.dataset.studentId));
  });
}

// ==================== REMOVE / ARCHIVE STUDENT ====================
function openRemoveStudentModal(studentId) {
  const student = state.students.find(s => s.id === studentId);
  if (!student) return;

  state.pendingRemoveStudentId = student.id;
  document.getElementById('remove-student-name').textContent = student.fullName;
  document.getElementById('remove-student-modal').classList.remove('hidden');
}

async function confirmRemoveStudent() {
  const studentId = state.pendingRemoveStudentId;
  const student = state.students.find(s => s.id === studentId);
  if (!student) {
    closeModal('remove-student-modal');
    return;
  }

  const confirmBtn = document.getElementById('confirm-remove-student-btn');
  confirmBtn.disabled = true;
  confirmBtn.textContent = 'Removing...';

  try {
    const res = await apiPost({
      action: 'archiveStudent',
      id: student.id,
      username: state.currentUser || ''
    });

    if (res && res.students) {
      const normalized = normalizeInitialData(res);
      state.students = normalized.students;
      state.archivedStudents = normalized.archivedStudents;
    } else {
      state.students = state.students.filter(s => s.id !== student.id);
    }

    state.pendingRemoveStudentId = null;
    closeModal('remove-student-modal');
    updateArchiveCountBadge();
    showToast(`Removed ${student.fullName}. Data moved to Archive.`, 'success');

    if (state.currentView === 'student' && state.selectedStudentId === student.id) {
      state.selectedStudentId = null;
      state.dayCounts = {};
      state.originalDayCounts = {};
      state.hasUnsavedTracking = false;
      updateUnsavedUI();
      showView('roster');
      renderStudentRoster();
    } else if (state.currentView === 'roster') {
      renderStudentRoster();
    }
  } catch (err) {
    console.error('Failed to archive student:', err);
    showToast('Failed to remove student.', 'error');
  } finally {
    confirmBtn.disabled = false;
    confirmBtn.textContent = 'Yes, Remove Student';
  }
}

// ==================== ARCHIVED STUDENTS VIEW ====================
async function openArchiveView() {
  showView('archive');
  document.getElementById('archive-search-input').value = '';
  await fetchInitialData();
  renderArchiveView();
}

function renderArchiveView() {
  const filter = (document.getElementById('archive-search-input').value || '').trim().toLowerCase();
  const grid = document.getElementById('archived-student-grid');
  const empty = document.getElementById('archive-empty-state');

  const filtered = state.archivedStudents.filter(s =>
    s.fullName.toLowerCase().includes(filter) ||
    (s.behaviors || []).some(b => b.toLowerCase().includes(filter))
  );

  document.getElementById('archive-total-badge').textContent =
    `${state.archivedStudents.length} archived`;

  if (filtered.length === 0) {
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    empty.querySelector('p').textContent = state.archivedStudents.length === 0
      ? 'No archived students.'
      : 'No archived students match your search.';
    return;
  }

  empty.classList.add('hidden');

  grid.innerHTML = filtered.map(s => {
    const exp = getArchiveExpirationInfo(s.archivedAt);
    const daysText = exp.daysLeft !== null
      ? `Auto-deletes ${exp.expiresLabel} (${exp.daysLeft} day${exp.daysLeft === 1 ? '' : 's'} left)`
      : `Auto-deletes ${exp.expiresLabel}`;
    const isSoon = exp.daysLeft !== null && exp.daysLeft <= 30;
    const logSummary = `${s.logCount || 0} log record${s.logCount === 1 ? '' : 's'} · ${s.totalIncidents || 0} incident${s.totalIncidents === 1 ? '' : 's'}`;

    return `
      <div class="archive-card">
        <div class="archive-card-body">
          <div class="archive-card-top">
            <span class="student-avatar student-avatar-archived" aria-hidden="true">${escapeHtml(getInitials(s.fullName))}</span>
            <div class="student-card-info">
              <span class="student-card-name">${escapeHtml(s.fullName)}</span>
              <span class="student-card-meta">${s.behaviors.length} target behavior${s.behaviors.length === 1 ? '' : 's'}</span>
            </div>
          </div>
          <div class="archive-meta-list">
            <span>Archived ${escapeHtml(formatIsoShortDate(s.archivedAt))}${s.archivedBy ? ` by ${escapeHtml(s.archivedBy)}` : ''}</span>
            <span>${escapeHtml(logSummary)}</span>
            <span class="archive-expiry-pill ${isSoon ? 'is-soon' : ''}">${escapeHtml(daysText)}</span>
          </div>
        </div>
        <div class="student-card-footer">
          <button type="button" class="btn btn-sm btn-ghost restore-student-btn" data-student-id="${escapeHtml(s.id)}">Restore</button>
          <button type="button" class="btn btn-sm accent review-archived-btn" data-student-id="${escapeHtml(s.id)}">Review Data</button>
        </div>
      </div>
    `;
  }).join('');

  grid.querySelectorAll('.restore-student-btn').forEach(btn => {
    btn.addEventListener('click', () => handleRestoreStudent(btn.dataset.studentId, btn));
  });

  grid.querySelectorAll('.review-archived-btn').forEach(btn => {
    btn.addEventListener('click', () => openReviewData(btn.dataset.studentId, 'archive'));
  });
}

async function handleRestoreStudent(studentId, btnEl) {
  const student = state.archivedStudents.find(s => s.id === studentId);
  if (!student) return;

  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = 'Restoring...';
  }

  try {
    const res = await apiPost({ action: 'restoreStudent', id: studentId });
    if (res && res.students) {
      const normalized = normalizeInitialData(res);
      state.students = normalized.students;
      state.archivedStudents = normalized.archivedStudents;
    }
    updateArchiveCountBadge();
    renderArchiveView();
    showToast(`Restored ${student.fullName} to Student Roster.`, 'success');
  } catch (err) {
    console.error('Failed to restore student:', err);
    showToast('Failed to restore student.', 'error');
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = 'Restore';
    }
  }
}

// ==================== ADD / EDIT STUDENT MODAL ====================
function openStudentModal(studentId = null) {
  const isEdit = Boolean(studentId);
  const student = isEdit ? state.students.find(s => s.id === studentId) : null;

  document.getElementById('student-modal-title').textContent = isEdit ? 'Edit Student' : 'Add New Student';
  document.getElementById('student-form-submit-btn').textContent = isEdit ? 'Save Changes' : 'Add Student';
  document.getElementById('student-edit-id').value = student ? student.id : '';
  document.getElementById('student-first-name').value = student ? student.firstName : '';
  document.getElementById('student-last-name').value = student ? student.lastName : '';
  document.getElementById('custom-behavior-name').value = '';
  document.getElementById('custom-behavior-def').value = '';

  const removeBtn = document.getElementById('modal-remove-student-btn');
  if (removeBtn) {
    removeBtn.classList.toggle('hidden', !isEdit);
  }

  const selectedSet = new Set(student ? student.behaviors : []);
  renderStudentBehaviorChecklist(selectedSet);
  document.getElementById('student-modal').classList.remove('hidden');
}

function renderStudentBehaviorChecklist(selectedSet) {
  const container = document.getElementById('student-behavior-checklist');
  if (state.behaviors.length === 0) {
    container.innerHTML = `<p class="muted-text small">No behaviors in library yet. Create one below!</p>`;
    return;
  }

  container.innerHTML = state.behaviors.map(b => `
    <label class="checklist-item">
      <input type="checkbox" value="${escapeHtml(b.name)}" ${selectedSet.has(b.name) ? 'checked' : ''}>
      <span>${escapeHtml(b.name)}</span>
    </label>
  `).join('');
}

function getCheckedBehaviorsInModal() {
  return Array.from(document.querySelectorAll('#student-behavior-checklist input[type="checkbox"]:checked'))
    .map(cb => cb.value);
}

async function handleAddCustomBehaviorInModal() {
  const nameInput = document.getElementById('custom-behavior-name');
  const defInput = document.getElementById('custom-behavior-def');
  const name = nameInput.value.trim();
  const definition = defInput.value.trim();

  if (!name) {
    showToast('Enter a name for the custom behavior.', 'error');
    nameInput.focus();
    return;
  }

  const currentSelected = new Set(getCheckedBehaviorsInModal());
  const existing = state.behaviors.find(b => b.name.toLowerCase() === name.toLowerCase());

  if (existing) {
    currentSelected.add(existing.name);
    renderStudentBehaviorChecklist(currentSelected);
    nameInput.value = '';
    defInput.value = '';
    showToast(`"${existing.name}" already exists in the library and has been selected.`, 'info');
    return;
  }

  try {
    const res = await apiPost({ action: 'addBehavior', name, definition });
    if (res && res.behaviors) {
      state.behaviors = normalizeInitialData(res).behaviors;
    } else {
      state.behaviors.push({ name, definition });
    }
    currentSelected.add(name);
    renderStudentBehaviorChecklist(currentSelected);
    nameInput.value = '';
    defInput.value = '';
    showToast(`Added "${name}" to Behavior Library and selected it.`, 'success');
  } catch (err) {
    console.error(err);
    showToast('Failed to add custom behavior.', 'error');
  }
}

async function handleStudentFormSubmit(e) {
  e.preventDefault();
  const editId = document.getElementById('student-edit-id').value;
  const firstName = document.getElementById('student-first-name').value.trim();
  const lastName = document.getElementById('student-last-name').value.trim();
  const behaviors = getCheckedBehaviorsInModal();

  if (!firstName || !lastName) {
    showToast('Both first and last name are required.', 'error');
    return;
  }

  try {
    if (editId) {
      const res = await apiPost({ action: 'updateStudent', id: editId, firstName, lastName, behaviors });
      if (res && res.students) {
        state.students = normalizeInitialData({ students: res.students }).students;
      } else {
        const idx = state.students.findIndex(s => s.id === editId);
        if (idx !== -1) {
          state.students[idx] = { ...state.students[idx], firstName, lastName, fullName: `${firstName} ${lastName}`, behaviors };
        }
      }
      showToast(`Updated ${firstName} ${lastName}.`, 'success');
    } else {
      const res = await apiPost({ action: 'addStudent', firstName, lastName, behaviors });
      if (res && res.students) {
        state.students = normalizeInitialData({ students: res.students }).students;
      } else {
        state.students.push({
          id: 'stu_' + Date.now(),
          firstName,
          lastName,
          fullName: `${firstName} ${lastName}`,
          behaviors
        });
      }
      showToast(`Added ${firstName} ${lastName} to Student Roster.`, 'success');
    }

    closeModal('student-modal');

    if (state.currentView === 'roster') {
      renderStudentRoster();
    } else if (state.currentView === 'student' && state.selectedStudentId === editId) {
      renderStudentTrackingHeaderAndBehaviors();
      renderIntervalGrid();
    }
  } catch (err) {
    console.error(err);
    showToast('Failed to save student.', 'error');
  }
}

// ==================== STUDENT TRACKING VIEW (15-MIN GRID) ====================
function getSelectedStudent() {
  return state.students.find(s => s.id === state.selectedStudentId) || null;
}

function getBehaviorDefinition(name) {
  const match = state.behaviors.find(b => b.name === name);
  return match && match.definition ? match.definition : 'No definition recorded yet.';
}

async function openStudentTracking(studentId, dateStr = null) {
  state.selectedStudentId = studentId;
  state.selectedDate = snapToWeekday(dateStr || getTodayDateStr(), -1);
  state.dayCounts = {};
  state.originalDayCounts = {};
  state.hasUnsavedTracking = false;
  state.expandedMobileDefs = new Set();
  setInitialMobileWindowForDate(state.selectedDate);
  updateUnsavedUI();
  showView('student');
  renderStudentTrackingHeaderAndBehaviors();
  await loadStudentDayData();
}

function renderStudentTrackingHeaderAndBehaviors() {
  const student = getSelectedStudent();
  if (!student) return;

  document.getElementById('student-tracking-title').textContent = student.fullName;
  const avatarEl = document.getElementById('student-sidebar-avatar');
  if (avatarEl) avatarEl.textContent = getInitials(student.fullName);
  document.getElementById('tracking-date-input').value = state.selectedDate;
  document.getElementById('formatted-date-label').textContent = formatReadableDate(state.selectedDate);

  const bar = document.getElementById('student-behaviors-bar');
  if (student.behaviors.length === 0) {
    bar.innerHTML = `<span class="muted-text small">No target behaviors assigned yet. Click "Edit Target Behaviors" to assign some.</span>`;
    return;
  }

  bar.innerHTML = student.behaviors.map((bName, idx) => `
    <div class="behavior-chip-card">
      <div class="behavior-chip-top">
        <span class="behavior-chip-name">${escapeHtml(bName)}</span>
        <button
          type="button"
          class="def-toggle-btn"
          data-def-target="def-box-${idx}"
          aria-expanded="false"
        >Definition</button>
      </div>
      <div id="def-box-${idx}" class="behavior-def-box hidden">
        ${escapeHtml(getBehaviorDefinition(bName))}
      </div>
    </div>
  `).join('');

  bar.querySelectorAll('.def-toggle-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const box = document.getElementById(btn.dataset.defTarget);
      const isHidden = box.classList.toggle('hidden');
      btn.setAttribute('aria-expanded', String(!isHidden));
      btn.textContent = isHidden ? 'Definition' : 'Hide';
    });
  });
}

async function loadStudentDayData() {
  const student = getSelectedStudent();
  if (!student) return;

  const overlay = document.getElementById('tracking-loading');
  overlay.classList.remove('hidden');

  const freshCounts = {};
  TIME_SLOTS.forEach(slot => {
    freshCounts[slot] = {};
    student.behaviors.forEach(b => { freshCounts[slot][b] = 0; });
  });

  try {
    const res = await apiGet({
      action: 'getStudentDayData',
      studentId: student.id,
      date: state.selectedDate
    });
    const remoteCounts = (res && res.counts) || {};
    TIME_SLOTS.forEach(slot => {
      if (remoteCounts[slot]) {
        Object.entries(remoteCounts[slot]).forEach(([b, val]) => {
          freshCounts[slot][b] = Number(val) || 0;
        });
      }
    });
  } catch (err) {
    console.error('Error loading student day data:', err);
    showToast('Could not load saved counts for this date.', 'error');
  } finally {
    overlay.classList.add('hidden');
  }

  state.dayCounts = freshCounts;
  state.originalDayCounts = cloneDayCounts(freshCounts);
  state.hasUnsavedTracking = false;
  updateUnsavedUI();
  renderIntervalGrid();
}

function renderMobileTimeNav() {
  const nav = document.getElementById('mobile-time-nav');
  if (!nav) return;

  const student = getSelectedStudent();
  const shouldShow = isMobileTrackingLayout() && student && student.behaviors.length > 0;
  nav.classList.toggle('hidden', !shouldShow);
  if (!shouldShow) return;

  syncMobileTimeNavOptions();
  document.getElementById('mobile-time-prev').disabled = state.mobileTimeWindowIdx <= 0;
  document.getElementById('mobile-time-next').disabled = state.mobileTimeWindowIdx >= MOBILE_TIME_WINDOWS.length - 1;
}

function syncMobileTimeNavOptions() {
  const select = document.getElementById('mobile-time-select');
  if (!select) return;

  select.innerHTML = MOBILE_TIME_WINDOWS.map((startIdx, winIdx) => {
    const label = formatWindowLabel(startIdx);
    const total = getWindowIncidentTotal(startIdx);
    const suffix = total > 0 ? ` (${total})` : '';
    return `<option value="${winIdx}">${escapeHtml(label + suffix)}</option>`;
  }).join('');

  select.value = String(state.mobileTimeWindowIdx);
}

function renderIntervalGrid() {
  const student = getSelectedStudent();
  const table = document.getElementById('interval-table');
  const thead = document.getElementById('interval-thead');
  const tbody = document.getElementById('interval-tbody');
  const tfoot = document.getElementById('interval-tfoot');
  const isMobile = isMobileTrackingLayout();

  table.classList.toggle('interval-table-mobile', isMobile);
  renderMobileTimeNav();

  if (!student || student.behaviors.length === 0) {
    thead.innerHTML = '';
    tbody.innerHTML = `<tr><td class="empty-state">Assign at least one target behavior to start tracking 15-minute intervals.</td></tr>`;
    tfoot.innerHTML = '';
    document.getElementById('day-grand-total').textContent = '0';
    return;
  }

  const behaviors = student.behaviors;

  if (isMobile) {
    const visibleSlots = getVisibleMobileSlots();
    const currentSlotIdx = state.selectedDate === getTodayDateStr() ? getCurrentSchoolSlotIndex() : -1;

    thead.innerHTML = `
      <tr>
        <th class="behavior-col-header">Behavior</th>
        ${visibleSlots.map(slot => {
          const [startT, endT] = slot.split('-');
          const isNow = TIME_SLOT_INDEX[slot] === currentSlotIdx;
          return `
            <th class="time-slot-header ${isNow ? 'is-current-slot' : ''}">
              <span class="time-slot-start">${startT}</span>
              <span class="time-slot-end">– ${endT}</span>
            </th>
          `;
        }).join('')}
      </tr>
    `;

    tbody.innerHTML = behaviors.map(b => {
      const isExpanded = state.expandedMobileDefs.has(b);
      return `
        <tr class="mobile-behavior-row">
          <td class="behavior-row-cell">
            <div class="behavior-row-name">${escapeHtml(b)}</div>
            <div class="behavior-row-meta">
              <span class="row-total-pill" data-col-head-total="${escapeHtml(b)}" title="Full day total">0</span>
              <button
                type="button"
                class="mobile-def-btn ${isExpanded ? 'is-open' : ''}"
                data-def-behavior="${escapeHtml(b)}"
                aria-expanded="${isExpanded ? 'true' : 'false'}"
                title="Toggle behavior definition"
              >${isExpanded ? 'Hide' : 'Def'}</button>
            </div>
          </td>
          ${visibleSlots.map(slot => {
            const val = (state.dayCounts[slot] && state.dayCounts[slot][b]) || 0;
            const isNow = TIME_SLOT_INDEX[slot] === currentSlotIdx;
            return `
              <td class="counter-cell-wrap ${isNow ? 'is-current-slot-cell' : ''}">
                <div
                  class="counter-area ${val > 0 ? 'has-count' : ''}"
                  data-slot="${slot}"
                  data-behavior="${escapeHtml(b)}"
                  role="button"
                  tabindex="0"
                  aria-label="${escapeHtml(b)} at ${slot}, count ${val}"
                >
                  <span class="counter-value">${val}</span>
                  <button
                    type="button"
                    class="decrement-btn"
                    title="Decrease by 1"
                    aria-label="Decrease ${escapeHtml(b)} at ${slot}"
                  >−</button>
                </div>
              </td>
            `;
          }).join('')}
        </tr>
        ${isExpanded ? `
          <tr class="mobile-def-row">
            <td colspan="4">
              <div class="mobile-def-content">
                <strong>${escapeHtml(b)}:</strong> ${escapeHtml(getBehaviorDefinition(b))}
              </div>
            </td>
          </tr>
        ` : ''}
      `;
    }).join('');

    tfoot.innerHTML = `
      <tr>
        <td>Slot Total</td>
        ${visibleSlots.map(slot => `<td data-slot-total="${slot}">0</td>`).join('')}
      </tr>
    `;
  } else {
    thead.innerHTML = `
      <tr>
        <th class="time-col-header">Time</th>
        ${behaviors.map(b => `
          <th>
            <span>${escapeHtml(b)}</span>
            <span class="col-total-pill" data-col-head-total="${escapeHtml(b)}">0</span>
          </th>
        `).join('')}
      </tr>
    `;

    tbody.innerHTML = TIME_SLOTS.map(slot => `
      <tr>
        <td class="time-cell">${slot}</td>
        ${behaviors.map(b => {
          const val = (state.dayCounts[slot] && state.dayCounts[slot][b]) || 0;
          return `
            <td class="counter-cell-wrap">
              <div
                class="counter-area ${val > 0 ? 'has-count' : ''}"
                data-slot="${slot}"
                data-behavior="${escapeHtml(b)}"
                role="button"
                tabindex="0"
                aria-label="${escapeHtml(b)} at ${slot}, count ${val}"
              >
                <span class="counter-value">${val}</span>
                <button
                  type="button"
                  class="decrement-btn"
                  title="Decrease by 1"
                  aria-label="Decrease ${escapeHtml(b)} at ${slot}"
                >−</button>
              </div>
            </td>
          `;
        }).join('')}
      </tr>
    `).join('');

    tfoot.innerHTML = `
      <tr>
        <td>Daily Total</td>
        ${behaviors.map(b => `<td data-col-foot-total="${escapeHtml(b)}">0</td>`).join('')}
      </tr>
    `;
  }

  tbody.onclick = (e) => {
    const defBtn = e.target.closest('.mobile-def-btn');
    if (defBtn) {
      const behavior = defBtn.dataset.defBehavior;
      if (state.expandedMobileDefs.has(behavior)) {
        state.expandedMobileDefs.delete(behavior);
      } else {
        state.expandedMobileDefs.add(behavior);
      }
      renderIntervalGrid();
      return;
    }

    const minusBtn = e.target.closest('.decrement-btn');
    const area = e.target.closest('.counter-area');
    if (!area) return;

    const slot = area.dataset.slot;
    const behavior = area.dataset.behavior;
    const delta = minusBtn ? -1 : 1;
    adjustIntervalCount(slot, behavior, delta, area);
  };

  tbody.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const area = e.target.closest('.counter-area');
      if (!area) return;
      e.preventDefault();
      adjustIntervalCount(area.dataset.slot, area.dataset.behavior, 1, area);
    }
  };

  refreshGridTotals();
}

function cloneDayCounts(counts) {
  const copy = {};
  Object.entries(counts || {}).forEach(([slot, behaviorMap]) => {
    copy[slot] = {};
    Object.entries(behaviorMap || {}).forEach(([behavior, val]) => {
      copy[slot][behavior] = Number(val) || 0;
    });
  });
  return copy;
}

function checkTrackingHasUnsavedChanges() {
  const cur = state.dayCounts || {};
  const orig = state.originalDayCounts || {};
  const allSlots = new Set([...Object.keys(cur), ...Object.keys(orig)]);

  for (const slot of allSlots) {
    const curMap = cur[slot] || {};
    const origMap = orig[slot] || {};
    const allBehaviors = new Set([...Object.keys(curMap), ...Object.keys(origMap)]);

    for (const behavior of allBehaviors) {
      if ((Number(curMap[behavior]) || 0) !== (Number(origMap[behavior]) || 0)) {
        return true;
      }
    }
  }
  return false;
}

function adjustIntervalCount(slot, behavior, delta, areaEl) {
  if (!state.dayCounts[slot]) state.dayCounts[slot] = {};
  const current = Number(state.dayCounts[slot][behavior]) || 0;
  const next = Math.max(0, current + delta);
  if (next === current) return;

  state.dayCounts[slot][behavior] = next;
  state.hasUnsavedTracking = checkTrackingHasUnsavedChanges();
  updateUnsavedUI();

  const valSpan = areaEl.querySelector('.counter-value');
  valSpan.textContent = next;
  areaEl.classList.toggle('has-count', next > 0);
  areaEl.setAttribute('aria-label', `${behavior} at ${slot}, count ${next}`);

  refreshGridTotals();
}

function refreshGridTotals() {
  const student = getSelectedStudent();
  if (!student) return;

  let grandTotal = 0;
  student.behaviors.forEach(b => {
    let colSum = 0;
    TIME_SLOTS.forEach(slot => {
      colSum += Number((state.dayCounts[slot] && state.dayCounts[slot][b]) || 0);
    });
    grandTotal += colSum;
    const headPill = document.querySelector(`[data-col-head-total="${CSS.escape(b)}"]`);
    const footCell = document.querySelector(`[data-col-foot-total="${CSS.escape(b)}"]`);
    if (headPill) headPill.textContent = colSum;
    if (footCell) footCell.textContent = colSum;
  });

  if (isMobileTrackingLayout()) {
    getVisibleMobileSlots().forEach(slot => {
      let slotSum = 0;
      student.behaviors.forEach(b => {
        slotSum += Number((state.dayCounts[slot] && state.dayCounts[slot][b]) || 0);
      });
      const slotCell = document.querySelector(`[data-slot-total="${CSS.escape(slot)}"]`);
      if (slotCell) slotCell.textContent = slotSum;
    });
    syncMobileTimeNavOptions();
  }

  document.getElementById('day-grand-total').textContent = grandTotal;
}

function updateUnsavedUI() {
  const pill = document.getElementById('unsaved-indicator');
  const submitBtn = document.getElementById('submit-day-data-btn');
  if (state.hasUnsavedTracking) {
    pill.classList.remove('hidden');
    submitBtn.textContent = 'Submit Changes *';
  } else {
    pill.classList.add('hidden');
    submitBtn.textContent = 'Submit';
  }
}

async function submitDayData() {
  const student = getSelectedStudent();
  if (!student) return false;

  const btn = document.getElementById('submit-day-data-btn');
  btn.disabled = true;
  btn.textContent = 'Submitting...';

  const submittedCounts = cloneDayCounts(state.dayCounts);

  try {
    await apiPost({
      action: 'saveDayData',
      studentId: student.id,
      studentName: student.fullName,
      date: state.selectedDate,
      counts: submittedCounts,
      username: state.currentUser
    });
    state.originalDayCounts = submittedCounts;
    state.hasUnsavedTracking = checkTrackingHasUnsavedChanges();
    updateUnsavedUI();
    showToast(`Saved ${student.fullName}'s data for ${state.selectedDate}.`, 'success');
    return true;
  } catch (err) {
    console.error(err);
    showToast('Failed to submit data to spreadsheet.', 'error');
    return false;
  } finally {
    btn.disabled = false;
    updateUnsavedUI();
  }
}

function changeTrackingDate(newDateStr, directionHint = null) {
  const dateInput = document.getElementById('tracking-date-input');
  if (!newDateStr) {
    dateInput.value = state.selectedDate;
    return;
  }

  let targetDate = newDateStr;
  if (isWeekend(targetDate)) {
    const dir = directionHint !== null
      ? directionHint
      : (targetDate > state.selectedDate ? 1 : -1);
    targetDate = snapToWeekday(targetDate, dir);
    showToast(`Weekends are skipped — moved to ${formatReadableDate(targetDate)}.`, 'info');
  }

  if (targetDate === state.selectedDate) {
    dateInput.value = state.selectedDate;
    return;
  }

  guardNavigation(() => {
    state.selectedDate = targetDate;
    setInitialMobileWindowForDate(targetDate);
    dateInput.value = targetDate;
    document.getElementById('formatted-date-label').textContent = formatReadableDate(targetDate);
    loadStudentDayData();
  });

  if (state.hasUnsavedTracking) {
    dateInput.value = state.selectedDate;
  }
}

// ==================== REVIEW DATA VIEW ====================
function setActiveQuickRange(rangeValue) {
  state.activeQuickRange = rangeValue;
  document.querySelectorAll('.quick-range-group button').forEach(btn => {
    btn.classList.toggle('is-active', btn.dataset.range === rangeValue);
  });
}

function syncAllRangeDateInputs() {
  const startInput = document.getElementById('review-start-date');
  const endInput = document.getElementById('review-end-date');
  const today = getTodayWeekdayStr();
  const logDates = state.reviewLogs.map(l => l.date).filter(Boolean).sort();

  let startVal = '';
  if (logDates.length > 0) {
    const earliest = snapToWeekday(logDates[0], -1);
    startVal = earliest <= today ? earliest : today;
  }

  startInput.value = startVal;
  endInput.value = today;
  startInput.dataset.prevValue = startInput.value;
  endInput.dataset.prevValue = endInput.value;
}

function handleReviewDateInputChange(inputEl, defaultWeekendDir) {
  const raw = inputEl.value;
  const prev = inputEl.dataset.prevValue || '';

  if (raw && isWeekend(raw)) {
    let dir = defaultWeekendDir;
    if (prev && raw !== prev) {
      dir = raw > prev ? 1 : -1;
    }
    const snapped = snapToWeekday(raw, dir);
    inputEl.value = snapped;
    showToast(`Weekends are skipped — adjusted to ${formatReadableDate(snapped)}.`, 'info');
  }

  inputEl.dataset.prevValue = inputEl.value;
  setActiveQuickRange(null);
  renderReviewAll();
}

async function openReviewData(studentId = 'ALL', fromView = 'start') {
  state.previousViewBeforeReview = fromView;
  showView('review');

  await fetchInitialData();
  populateReviewStudentSelect(studentId);

  document.getElementById('raw-search-input').value = '';
  setActiveQuickRange('all');

  await loadReviewLogs();
}

function isArchivedStudentId(studentId) {
  return Boolean(studentId && state.archivedStudents.some(s => s.id === studentId));
}

function populateReviewStudentSelect(selectedId) {
  const select = document.getElementById('review-student-select');
  const sortedActive = [...state.students].sort((a, b) => a.fullName.localeCompare(b.fullName));
  const sortedArchived = [...state.archivedStudents].sort((a, b) => a.fullName.localeCompare(b.fullName));

  let html = `<option value="ALL">All Active Students</option>` +
    sortedActive.map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.fullName)}</option>`).join('');

  if (sortedArchived.length > 0) {
    html += `<optgroup label="Archived Students">` +
      sortedArchived.map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.fullName)} (Archived)</option>`).join('') +
      `</optgroup>`;
  }

  select.innerHTML = html;
  const exists = selectedId && (
    sortedActive.some(s => s.id === selectedId) ||
    sortedArchived.some(s => s.id === selectedId)
  );
  select.value = exists ? selectedId : 'ALL';
}

async function loadReviewLogs() {
  const studentId = document.getElementById('review-student-select').value;
  const source = isArchivedStudentId(studentId) ? 'archive' : 'active';
  try {
    const res = await apiGet({ action: 'getReviewData', studentId, source });
    state.reviewLogs = (res && Array.isArray(res.logs)) ? res.logs.map(l => ({
      date: l.date || '',
      day: getDayShort(l.date || getTodayDateStr()),
      timeSlot: l.timeSlot || '',
      studentId: l.studentId || '',
      studentName: l.studentName || '',
      behavior: l.behavior || '',
      count: Number(l.count) || 0,
      updatedBy: l.updatedBy || '',
      updatedAt: l.updatedAt || ''
    })) : [];
  } catch (err) {
    console.error('Failed to load review logs:', err);
    state.reviewLogs = [];
    showToast('Unable to load raw data logs.', 'error');
  }

  if (state.activeQuickRange === 'all') {
    syncAllRangeDateInputs();
  }

  const uniqueBehaviors = getReviewBehaviorList();
  const nextToggles = {};
  uniqueBehaviors.forEach(b => {
    nextToggles[b] = state.toggledBehaviors[b] !== undefined ? state.toggledBehaviors[b] : true;
  });
  state.toggledBehaviors = nextToggles;

  renderReviewAll();
}

function getReviewBehaviorList() {
  const set = new Set();
  state.reviewLogs.forEach(l => { if (l.behavior) set.add(l.behavior); });
  const studentId = document.getElementById('review-student-select').value;
  if (studentId !== 'ALL') {
    const stu = state.students.find(s => s.id === studentId) ||
      state.archivedStudents.find(s => s.id === studentId);
    if (stu) stu.behaviors.forEach(b => set.add(b));
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

function getFilteredReviewLogs() {
  const startDate = document.getElementById('review-start-date').value;
  const endDate = document.getElementById('review-end-date').value;
  const search = (document.getElementById('raw-search-input').value || '').trim().toLowerCase();

  return state.reviewLogs.filter(l => {
    if (startDate && l.date < startDate) return false;
    if (endDate && l.date > endDate) return false;
    if (search) {
      const hay = `${l.date} ${l.day} ${l.timeSlot} ${l.studentName} ${l.behavior} ${l.updatedBy}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
}

function sortReviewLogs(logs) {
  const { col, dir } = state.reviewSort;
  const mult = dir === 'asc' ? 1 : -1;

  return [...logs].sort((a, b) => {
    if (col === 'count') return (a.count - b.count) * mult;
    if (col === 'timeSlot') {
      const ia = TIME_SLOT_INDEX[a.timeSlot] ?? 999;
      const ib = TIME_SLOT_INDEX[b.timeSlot] ?? 999;
      return (ia - ib) * mult;
    }
    if (col === 'day') {
      return ((DAY_ORDER[a.day] || 99) - (DAY_ORDER[b.day] || 99)) * mult;
    }
    return String(a[col] || '').localeCompare(String(b[col] || '')) * mult;
  });
}

function renderReviewAll() {
  const filtered = getFilteredReviewLogs();
  const sorted = sortReviewLogs(filtered);

  const select = document.getElementById('review-student-select');
  const studentLabel = select.options[select.selectedIndex]?.text || 'All Students';
  document.getElementById('review-subtitle').textContent = `Showing data for ${studentLabel}`;

  renderRawDataTable(sorted);
  renderLineBehaviorToggles();
  renderReviewCharts(filtered);
}

function renderRawDataTable(rows) {
  const tbody = document.getElementById('raw-data-tbody');
  const totalIncidents = rows.reduce((sum, r) => sum + r.count, 0);
  document.getElementById('raw-data-summary').textContent =
    `${rows.length} record${rows.length === 1 ? '' : 's'} · ${totalIncidents} total incident${totalIncidents === 1 ? '' : 's'}`;

  document.querySelectorAll('#raw-data-table th.sortable').forEach(th => {
    const icon = th.querySelector('.sort-icon');
    if (th.dataset.sort === state.reviewSort.col) {
      icon.textContent = state.reviewSort.dir === 'asc' ? '▲' : '▼';
    } else {
      icon.textContent = '⇅';
    }
  });

  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-state">No behavior records found for the selected filters.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.map(r => `
    <tr>
      <td>${escapeHtml(r.date)}</td>
      <td>${escapeHtml(r.day)}</td>
      <td>${escapeHtml(r.timeSlot)}</td>
      <td>${escapeHtml(r.studentName)}</td>
      <td>${escapeHtml(r.behavior)}</td>
      <td class="num-col"><span class="count-pill">${r.count}</span></td>
      <td>${escapeHtml(r.updatedBy || '—')}</td>
    </tr>
  `).join('');
}

function renderLineBehaviorToggles() {
  const container = document.getElementById('line-behavior-toggles');
  const behaviors = Object.keys(state.toggledBehaviors);

  if (behaviors.length === 0) {
    container.innerHTML = `<span class="muted-text small">No behaviors available to toggle.</span>`;
    return;
  }

  container.innerHTML = behaviors.map((b, idx) => {
    const color = CHART_COLORS[idx % CHART_COLORS.length];
    const checked = state.toggledBehaviors[b] ? 'checked' : '';
    return `
      <label class="toggle-chip">
        <input type="checkbox" data-toggle-behavior="${escapeHtml(b)}" ${checked}>
        <span class="chip-swatch" style="background:${color}"></span>
        <span>${escapeHtml(b)}</span>
      </label>
    `;
  }).join('');

  container.querySelectorAll('input[type="checkbox"]').forEach(cb => {
    cb.addEventListener('change', () => {
      state.toggledBehaviors[cb.dataset.toggleBehavior] = cb.checked;
      renderTrendLineChart(getFilteredReviewLogs());
    });
  });
}

function destroyChart(id) {
  if (state.charts[id]) {
    state.charts[id].destroy();
    delete state.charts[id];
  }
}

function resizeReviewCharts() {
  if (state.currentView !== 'review') return;
  Object.values(state.charts).forEach(chart => {
    if (chart && typeof chart.resize === 'function') {
      chart.resize();
    }
  });
}

function renderReviewCharts(filteredLogs) {
  renderTrendLineChart(filteredLogs);
  renderPieChart(filteredLogs);
  renderTimeChart(filteredLogs);
  renderDayChart(filteredLogs);
}

function renderTrendLineChart(logs) {
  destroyChart('trendLineChart');

  const today = getTodayWeekdayStr();
  let startDate = document.getElementById('review-start-date').value;
  let endDate = document.getElementById('review-end-date').value;

  if (!endDate) {
    endDate = today;
  }
  if (!startDate) {
    const logDates = logs.map(l => l.date).filter(Boolean).sort();
    if (logDates.length > 0) {
      const earliest = snapToWeekday(logDates[0], -1);
      startDate = earliest <= endDate ? earliest : endDate;
    } else {
      startDate = addWeekdays(endDate, -9);
    }
  }

  const dates = getDateRangeArray(startDate, endDate, true);
  const allBehaviors = Object.keys(state.toggledBehaviors);

  const map = {};
  allBehaviors.forEach(b => { map[b] = {}; });
  logs.forEach(l => {
    if (!map[l.behavior]) map[l.behavior] = {};
    map[l.behavior][l.date] = (map[l.behavior][l.date] || 0) + l.count;
  });

  const datasets = allBehaviors
    .map((b, idx) => ({
      label: b,
      data: dates.map(d => (map[b] && map[b][d]) || 0),
      borderColor: CHART_COLORS[idx % CHART_COLORS.length],
      backgroundColor: CHART_COLORS[idx % CHART_COLORS.length],
      borderWidth: 2.2,
      tension: 0.3,
      fill: false,
      pointRadius: dates.length > 45 ? 1.5 : 3.5,
      pointHoverRadius: 5,
      hidden: !state.toggledBehaviors[b]
    }))
    .filter(ds => !ds.hidden);

  const ctx = document.getElementById('trendLineChart').getContext('2d');
  state.charts['trendLineChart'] = new Chart(ctx, {
    type: 'line',
    data: { labels: dates, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      resizeDelay: 50,
      layout: { padding: { top: 4, right: 6, bottom: 0, left: 0 } },
      interaction: { mode: 'index', intersect: false },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            autoSkip: true,
            autoSkipPadding: 10,
            maxRotation: 35,
            font: { size: 10 }
          }
        },
        y: {
          beginAtZero: true,
          ticks: { precision: 0, font: { size: 10 } },
          grid: { color: '#ece6dc' }
        }
      },
      plugins: {
        legend: {
          display: true,
          position: 'bottom',
          labels: { usePointStyle: true, boxWidth: 8, padding: 10, font: { size: 11 } }
        }
      }
    }
  });
}

function renderPieChart(logs) {
  destroyChart('pieChart');
  const totals = {};
  logs.forEach(l => {
    totals[l.behavior] = (totals[l.behavior] || 0) + l.count;
  });

  const labels = Object.keys(totals);
  const data = labels.map(k => totals[k]);

  const ctx = document.getElementById('pieChart').getContext('2d');
  state.charts['pieChart'] = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: labels.length ? labels : ['No Data'],
      datasets: [{
        data: data.length ? data : [1],
        backgroundColor: labels.length
          ? labels.map((_, i) => CHART_COLORS[i % CHART_COLORS.length])
          : ['#e2dbd1'],
        borderColor: '#faf8f4',
        borderWidth: 2
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      resizeDelay: 50,
      cutout: '58%',
      layout: { padding: { top: 4, right: 4, bottom: 2, left: 4 } },
      plugins: {
        legend: {
          position: 'bottom',
          labels: { usePointStyle: true, boxWidth: 8, padding: 10, font: { size: 11 } }
        }
      }
    }
  });
}

function renderTimeChart(logs) {
  destroyChart('timeChart');
  const bins = Array(TIME_SLOTS.length).fill(0);
  logs.forEach(l => {
    const idx = TIME_SLOT_INDEX[l.timeSlot];
    if (idx !== undefined) bins[idx] += l.count;
  });

  const ctx = document.getElementById('timeChart').getContext('2d');
  state.charts['timeChart'] = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: TIME_SLOTS,
      datasets: [{
        label: 'Incidents',
        data: bins,
        backgroundColor: '#3d6b5d',
        hoverBackgroundColor: '#2f564a',
        borderRadius: 5
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      resizeDelay: 50,
      scales: {
        y: {
          beginAtZero: true,
          ticks: { precision: 0, font: { size: 10 } },
          grid: { color: '#ece6dc' }
        },
        x: {
          grid: { display: false },
          ticks: {
            autoSkip: true,
            autoSkipPadding: 6,
            maxRotation: 50,
            minRotation: 35,
            font: { size: 10 }
          }
        }
      },
      plugins: { legend: { display: false } }
    }
  });
}

function renderDayChart(logs) {
  destroyChart('dayChart');
  const dayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  const dayBins = [0, 0, 0, 0, 0];

  logs.forEach(l => {
    const idx = dayLabels.indexOf(l.day);
    if (idx !== -1) dayBins[idx] += l.count;
  });

  const ctx = document.getElementById('dayChart').getContext('2d');
  state.charts['dayChart'] = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: dayLabels,
      datasets: [{
        label: 'Incidents by Day',
        data: dayBins,
        backgroundColor: '#c26d4a',
        hoverBackgroundColor: '#a85838',
        borderRadius: 6,
        maxBarThickness: 48
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      resizeDelay: 50,
      scales: {
        x: {
          grid: { display: false },
          ticks: { font: { size: 11 } }
        },
        y: {
          beginAtZero: true,
          ticks: { precision: 0, font: { size: 10 } },
          grid: { color: '#ece6dc' }
        }
      },
      plugins: { legend: { display: false } }
    }
  });
}

function exportRawDataToSpreadsheet() {
  const rows = sortReviewLogs(getFilteredReviewLogs());
  const select = document.getElementById('review-student-select');
  const studentLabel = select.options[select.selectedIndex]?.text || 'All Students';
  const startDate = document.getElementById('review-start-date').value || 'Beginning';
  const endDate = document.getElementById('review-end-date').value || 'Present';
  const totalIncidents = rows.reduce((sum, r) => sum + r.count, 0);
  const safeName = studentLabel.replace(/[^a-z0-9]+/gi, '_').toLowerCase();
  const baseFilename = `behavior_data_${safeName}_${getTodayDateStr()}`;

  const headers = ['Date', 'Day', 'Time Slot', 'Student', 'Behavior', 'Count', 'Logged By'];
  const rawSheetRows = [
    headers,
    ...rows.map(r => [r.date, r.day, r.timeSlot, r.studentName, r.behavior, r.count, r.updatedBy || ''])
  ];

  // Primary export: Excel workbook (.xlsx) via SheetJS
  if (typeof window.XLSX !== 'undefined') {
    const wb = window.XLSX.utils.book_new();

    const rawWs = window.XLSX.utils.aoa_to_sheet(rawSheetRows);
    rawWs['!cols'] = [
      { wch: 12 }, // Date
      { wch: 6 },  // Day
      { wch: 13 }, // Time Slot
      { wch: 22 }, // Student
      { wch: 24 }, // Behavior
      { wch: 8 },  // Count
      { wch: 20 }  // Logged By
    ];
    window.XLSX.utils.book_append_sheet(wb, rawWs, 'Raw Data');

    // Summary tab with report metadata and totals by behavior
    const behaviorTotals = {};
    rows.forEach(r => {
      behaviorTotals[r.behavior] = (behaviorTotals[r.behavior] || 0) + r.count;
    });
    const summaryRows = [
      ['Behavior Tracker — Export Summary', ''],
      ['Student', studentLabel],
      ['Date Range', `${startDate} to ${endDate}`],
      ['Total Records', rows.length],
      ['Total Incidents', totalIncidents],
      ['Generated', new Date().toLocaleString()],
      ['', ''],
      ['Behavior', 'Total Incidents'],
      ...Object.entries(behaviorTotals)
        .sort((a, b) => b[1] - a[1])
        .map(([behavior, count]) => [behavior, count])
    ];
    const summaryWs = window.XLSX.utils.aoa_to_sheet(summaryRows);
    summaryWs['!cols'] = [{ wch: 28 }, { wch: 26 }];
    window.XLSX.utils.book_append_sheet(wb, summaryWs, 'Summary');

    const filename = `${baseFilename}.xlsx`;
    window.XLSX.writeFile(wb, filename);
    showToast(`Exported ${filename}.`, 'success');
    return;
  }

  // Fallback export: RFC-4180 CSV if SheetJS is unavailable
  const escapeCsv = (val) => {
    const str = String(val ?? '');
    return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const csvContent = rawSheetRows.map(row => row.map(escapeCsv).join(',')).join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const filename = `${baseFilename}.csv`;
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  showToast(`Exported ${filename}.`, 'success');
}

function exportRawDataToPdf() {
  const rows = sortReviewLogs(getFilteredReviewLogs());
  const select = document.getElementById('review-student-select');
  const studentLabel = select.options[select.selectedIndex]?.text || 'All Students';
  const startDate = document.getElementById('review-start-date').value || 'Beginning';
  const endDate = document.getElementById('review-end-date').value || 'Present';
  const totalIncidents = rows.reduce((sum, r) => sum + r.count, 0);

  if (!window.jspdf || !window.jspdf.jsPDF) {
    window.print();
    return;
  }

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'letter' });

  doc.setFontSize(16);
  doc.setTextColor(42, 37, 34);
  doc.text(`Behavior Tracker — Raw Data Report`, 40, 42);
  doc.setFontSize(10);
  doc.setTextColor(110, 101, 93);
  doc.text(`Student: ${studentLabel}   |   Date Range: ${startDate} to ${endDate}`, 40, 60);
  doc.text(`Total Records: ${rows.length}   |   Total Incidents: ${totalIncidents}   |   Generated: ${new Date().toLocaleString()}`, 40, 75);

  doc.autoTable({
    startY: 90,
    head: [['Date', 'Day', 'Time Slot', 'Student', 'Behavior', 'Count', 'Logged By']],
    body: rows.map(r => [r.date, r.day, r.timeSlot, r.studentName, r.behavior, String(r.count), r.updatedBy || '—']),
    styles: { fontSize: 9, cellPadding: 5, textColor: [42, 37, 34] },
    headStyles: { fillColor: [61, 107, 93], textColor: 255 },
    alternateRowStyles: { fillColor: [250, 248, 244] },
    columnStyles: { 5: { halign: 'right', fontStyle: 'bold' } }
  });

  const safeName = studentLabel.replace(/[^a-z0-9]+/gi, '_').toLowerCase();
  doc.save(`behavior_data_${safeName}_${getTodayDateStr()}.pdf`);
}

// ==================== MODAL HELPERS ====================
function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

// ==================== WIRE UP EVENTS ====================
document.addEventListener('DOMContentLoaded', () => {
  // Login & session restore
  document.getElementById('login-form').addEventListener('submit', handleLogin);
  document.getElementById('sign-out-btn').addEventListener('click', signOut);
  document.getElementById('header-home-btn').addEventListener('click', () => {
    guardNavigation(() => showView('start'));
  });

  // Offline banner controls
  document.getElementById('retry-connect-btn').addEventListener('click', async () => {
    state.useLocalMode = false;
    updateConnectionBadge();
    await fetchInitialData();
  });
  document.getElementById('enable-local-btn').addEventListener('click', async () => {
    state.useLocalMode = true;
    updateConnectionBadge();
    document.getElementById('offline-banner').classList.add('hidden');
    await fetchInitialData();
    showToast('Switched to Local Browser Storage demo mode.', 'info');
  });

  // Start screen hub buttons
  document.getElementById('nav-behavior-library').addEventListener('click', openBehaviorLibrary);
  document.getElementById('nav-student-roster').addEventListener('click', openStudentRoster);
  document.getElementById('nav-review-data').addEventListener('click', () => openReviewData('ALL', 'start'));

  // Behavior Library view controls
  document.getElementById('library-back-btn').addEventListener('click', () => {
    guardNavigation(() => showView('start'));
  });
  document.getElementById('open-add-behavior-btn').addEventListener('click', () => {
    document.getElementById('add-behavior-modal').classList.remove('hidden');
    document.getElementById('new-behavior-name').focus();
  });
  document.getElementById('add-behavior-form').addEventListener('submit', handleAddBehaviorSubmit);
  document.getElementById('library-search-input').addEventListener('input', renderBehaviorLibrary);

  // Student Roster view controls
  document.getElementById('roster-back-btn').addEventListener('click', () => showView('start'));
  document.getElementById('open-add-student-btn').addEventListener('click', () => openStudentModal(null));
  document.getElementById('empty-add-student-btn').addEventListener('click', () => openStudentModal(null));
  document.getElementById('student-form').addEventListener('submit', handleStudentFormSubmit);
  document.getElementById('add-custom-behavior-btn').addEventListener('click', handleAddCustomBehaviorInModal);
  document.getElementById('open-archive-btn').addEventListener('click', openArchiveView);
  document.getElementById('archive-back-btn').addEventListener('click', openStudentRoster);
  document.getElementById('archive-search-input').addEventListener('input', renderArchiveView);
  document.getElementById('modal-remove-student-btn').addEventListener('click', () => {
    const editId = document.getElementById('student-edit-id').value;
    if (!editId) return;
    closeModal('student-modal');
    openRemoveStudentModal(editId);
  });
  document.getElementById('confirm-remove-student-btn').addEventListener('click', confirmRemoveStudent);

  // Student Tracking view controls
  document.getElementById('student-back-btn').addEventListener('click', () => {
    guardNavigation(() => openStudentRoster());
  });
  document.getElementById('edit-current-student-btn').addEventListener('click', () => {
    openStudentModal(state.selectedStudentId);
  });
  document.getElementById('student-review-data-btn').addEventListener('click', () => {
    guardNavigation(() => openReviewData(state.selectedStudentId, 'student'));
  });
  document.getElementById('submit-day-data-btn').addEventListener('click', submitDayData);

  // Date navigation (automatically skips Saturdays and Sundays)
  document.getElementById('prev-day-btn').addEventListener('click', () => {
    changeTrackingDate(addWeekdays(state.selectedDate, -1), -1);
  });
  document.getElementById('next-day-btn').addEventListener('click', () => {
    changeTrackingDate(addWeekdays(state.selectedDate, 1), 1);
  });
  document.getElementById('today-btn').addEventListener('click', () => {
    const rawToday = getTodayDateStr();
    const target = getTodayWeekdayStr();
    if (target !== rawToday) {
      showToast(`Weekends are skipped — moved to ${formatReadableDate(target)}.`, 'info');
    }
    changeTrackingDate(target, -1);
  });
  document.getElementById('tracking-date-input').addEventListener('change', (e) => {
    changeTrackingDate(e.target.value);
  });

  // Mobile 3-column time navigator controls
  document.getElementById('mobile-time-prev').addEventListener('click', () => stepMobileTimeWindow(-1));
  document.getElementById('mobile-time-next').addEventListener('click', () => stepMobileTimeWindow(1));
  document.getElementById('mobile-time-now').addEventListener('click', jumpToCurrentMobileTimeWindow);
  document.getElementById('mobile-time-select').addEventListener('change', (e) => {
    state.mobileTimeWindowIdx = Number(e.target.value) || 0;
    renderIntervalGrid();
  });

  // Swipe left/right on mobile tracking grid to shift 3-column time windows
  const gridScrollEl = document.querySelector('#student-view .grid-scroll-container');
  if (gridScrollEl) {
    let touchStartX = 0;
    let touchStartY = 0;
    gridScrollEl.addEventListener('touchstart', (e) => {
      if (!isMobileTrackingLayout() || e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    }, { passive: true });

    gridScrollEl.addEventListener('touchend', (e) => {
      if (!isMobileTrackingLayout() || state.currentView !== 'student' || e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        stepMobileTimeWindow(dx < 0 ? 1 : -1);
      }
    }, { passive: true });
  }

  // Re-render grid smoothly when crossing mobile/desktop breakpoint
  const onTrackingLayoutChange = () => {
    if (state.currentView === 'student') {
      renderIntervalGrid();
    }
  };
  if (typeof MOBILE_TRACKING_MQ.addEventListener === 'function') {
    MOBILE_TRACKING_MQ.addEventListener('change', onTrackingLayoutChange);
  } else if (typeof MOBILE_TRACKING_MQ.addListener === 'function') {
    MOBILE_TRACKING_MQ.addListener(onTrackingLayoutChange);
  }

  // Review Data view controls
  document.getElementById('review-back-btn').addEventListener('click', () => {
    if (state.previousViewBeforeReview === 'student' && state.selectedStudentId) {
      openStudentTracking(state.selectedStudentId, state.selectedDate);
    } else if (state.previousViewBeforeReview === 'archive') {
      openArchiveView();
    } else {
      showView('start');
    }
  });
  document.getElementById('review-student-select').addEventListener('change', loadReviewLogs);
  document.getElementById('review-start-date').addEventListener('change', (e) => {
    handleReviewDateInputChange(e.target, 1);
  });
  document.getElementById('review-end-date').addEventListener('change', (e) => {
    handleReviewDateInputChange(e.target, -1);
  });
  document.getElementById('raw-search-input').addEventListener('input', renderReviewAll);
  document.getElementById('export-spreadsheet-btn').addEventListener('click', exportRawDataToSpreadsheet);
  document.getElementById('print-pdf-btn').addEventListener('click', exportRawDataToPdf);

  document.querySelectorAll('.quick-range-group button').forEach(btn => {
    btn.addEventListener('click', () => {
      const range = btn.dataset.range;
      const startInput = document.getElementById('review-start-date');
      const endInput = document.getElementById('review-end-date');

      if (range === 'all') {
        syncAllRangeDateInputs();
      } else {
        const days = Number(range);
        const endVal = getTodayWeekdayStr();
        const startVal = snapToWeekday(addDays(endVal, -(days - 1)), 1);
        startInput.value = startVal;
        endInput.value = endVal;
        startInput.dataset.prevValue = startVal;
        endInput.dataset.prevValue = endVal;
      }
      setActiveQuickRange(range);
      renderReviewAll();
    });
  });

  // Keep 2x2 review charts crisp when resizing the window
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resizeReviewCharts, 100);
  });

  // Sortable raw data headers
  document.querySelectorAll('#raw-data-table th.sortable').forEach(th => {
    th.addEventListener('click', () => {
      const col = th.dataset.sort;
      if (state.reviewSort.col === col) {
        state.reviewSort.dir = state.reviewSort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.reviewSort.col = col;
        state.reviewSort.dir = col === 'date' || col === 'count' ? 'desc' : 'asc';
      }
      renderRawDataTable(sortReviewLogs(getFilteredReviewLogs()));
    });
  });

  // Generic modal close buttons
  document.querySelectorAll('[data-close-modal]').forEach(btn => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  // Click backdrop or press Escape to close standard modals
  ['add-behavior-modal', 'student-modal', 'remove-student-modal'].forEach(id => {
    const modal = document.getElementById(id);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal(id);
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    ['add-behavior-modal', 'student-modal', 'remove-student-modal', 'ios-install-modal'].forEach(id => {
      const modal = document.getElementById(id);
      if (modal && !modal.classList.contains('hidden')) closeModal(id);
    });
  });

  // Unsaved Changes Modal actions
  document.getElementById('unsaved-cancel-btn').addEventListener('click', () => {
    state.pendingNavigation = null;
    closeModal('unsaved-modal');
  });

  document.getElementById('unsaved-discard-btn').addEventListener('click', () => {
    state.hasUnsavedTracking = false;
    state.dirtyLibraryNames.clear();
    updateUnsavedUI();
    closeModal('unsaved-modal');
    const fn = state.pendingNavigation;
    state.pendingNavigation = null;
    if (fn) fn();
  });

  document.getElementById('unsaved-submit-btn').addEventListener('click', async () => {
    let saved = false;
    if (state.currentView === 'student') {
      saved = await submitDayData();
    } else if (state.currentView === 'library') {
      saved = await saveAllDirtyLibraryDefinitions();
    }
    if (saved) {
      closeModal('unsaved-modal');
      const fn = state.pendingNavigation;
      state.pendingNavigation = null;
      if (fn) fn();
    }
  });

  // Browser tab close / refresh guard
  window.addEventListener('beforeunload', (e) => {
    if (hasAnyUnsavedChanges()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // Restore active session if already signed in
  const savedUser = localStorage.getItem('bt_username');
  if (savedUser && ALLOWED_USERNAMES.includes(savedUser)) {
    state.currentUser = savedUser;
    enterStartMenu();
  }
});

// ==================== PWA SERVICE WORKER & INSTALL PROMPT ====================
let deferredInstallPrompt = null;

function isRunningStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}

function isIosSafari() {
  const ua = window.navigator.userAgent;
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua);
  return isIos && isSafari;
}

function initPwa() {
  // Register Service Worker
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('Service worker registration failed:', err);
      });
    });
  }

  const installBtn = document.getElementById('install-app-btn');
  const iosModal = document.getElementById('ios-install-modal');
  if (!installBtn) return;

  // Hide install prompt if already running as an installed app
  if (isRunningStandalone()) {
    installBtn.classList.add('hidden');
    return;
  }

  // Android / Chrome / Edge native install prompt
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    installBtn.classList.remove('hidden');
  });

  // iOS Safari has no beforeinstallprompt event; show manual instructions instead
  if (isIosSafari()) {
    installBtn.classList.remove('hidden');
  }

  installBtn.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      installBtn.classList.add('hidden');
    } else if (isIosSafari() && iosModal) {
      iosModal.classList.remove('hidden');
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    installBtn.classList.add('hidden');
    showToast('Behavior Tracker installed on your device.', 'success');
  });

  if (iosModal) {
    iosModal.addEventListener('click', (e) => {
      if (e.target === iosModal) closeModal('ios-install-modal');
    });
  }
}

document.addEventListener('DOMContentLoaded', initPwa);
