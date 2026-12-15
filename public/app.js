const STORAGE_KEY = 't3-deck:prefs:v3';
const LEGACY_STORAGE_KEY = 't3-task-board:prefs:v3';

const VISUAL_STATUS_RANK = {
  attention: 0,
  working: 1,
  'done-unread': 2,
  'done-read': 3,
  settled: 4,
  archived: 5,
};

const SHELF_DEFINITIONS = [
  {
    key: 'attention',
    swatchClass: 'swatch-attention',
    title: '🔔 Needs Attention',
    hint: 'Waiting for approval, input, or recovery',
  },
  {
    key: 'working',
    swatchClass: 'swatch-working',
    title: '⚡ Working Now',
    hint: 'Live runs, queued turns & active subagents',
  },
  {
    key: 'done-unread',
    swatchClass: 'swatch-done-unread',
    title: '✨ Done · Unread',
    hint: 'Finished with new output you have not opened yet',
  },
  {
    key: 'done-read',
    swatchClass: 'swatch-done-read',
    title: '✅ Done · Read',
    hint: 'Finished and already visited',
  },
  {
    key: 'settled',
    swatchClass: 'swatch-settled',
    title: '📦 Settled & Snoozed',
    hint: 'Wrapped up or snoozed for later',
  },
  {
    key: 'archived',
    swatchClass: 'swatch-settled',
    title: '🗄️ Archived',
    hint: 'Archived threads',
  },
];

const KPI_TITLES = {
  active: 'Active Notes',
  attention: 'Needs Attention',
  working: 'Working Now',
  'done-unread': 'Done · Unread',
  'done-read': 'Done · Read',
  settled: 'Settled & Snoozed',
};

const state = {
  snapshot: null,
  layout: 'wall', // 'wall' | 'status' | 'project'
  projectOrientation: 'horizontal', // 'horizontal' | 'vertical'
  projectWrap: true, // true = wrap, false = do not wrap
  compactNotes: false,
  openTarget: 'desktop', // 'desktop' | 'web' | 'local'
  theme: 'auto', // 'auto' | 'light' | 'dark'
  alertsEnabled: false,
  search: '',
  environmentId: 'all',
  projectId: 'all',
  kpiFilter: 'active', // 'active' | 'attention' | 'working' | 'done-unread' | 'done-read' | 'settled'
  showSubagents: false,
  showSettled: true,
  showArchived: false,
  settledExpanded: false,
  railCollapsed: false,
  mobileRailOpen: false,
  inspectedThreadId: null,
  inspectedEnvId: null,
  scheduledDrawerOpen: false,
};

// Exact damped harmonic spring easings (matched with app.css tokens)
const SPRING_SNAPPY = 'linear(0, 0.0655 4.5%, 0.2069 9.1%, 0.3731 13.6%, 0.5339 18.2%, 0.6734 22.7%, 0.7908 27.3%, 0.8743 31.8%, 0.9336 36.4%, 0.9731 40.9%, 0.9974 45.5%, 1.0108 50%, 1.0168 54.5%, 1.0181 59.1%, 1.0168 63.6%, 1.0142 68.2%, 1.0111 72.7%, 1.0081 77.3%, 1.0056 81.8%, 1.0037 86.4%, 1.0022 90.9%, 1.0011 95.5%, 1)';
const SPRING_SMOOTH = 'linear(0, 0.0568 4.5%, 0.1697 9.1%, 0.3059 13.6%, 0.4379 18.2%, 0.555 22.7%, 0.6499 27.3%, 0.7311 31.8%, 0.7957 36.4%, 0.8461 40.9%, 0.8835 45.5%, 0.9134 50%, 0.936 54.5%, 0.9523 59.1%, 0.9651 63.6%, 0.9745 68.2%, 0.9814 72.7%, 0.9863 77.3%, 0.9901 81.8%, 0.9929 86.4%, 0.9949 90.9%, 0.9962 95.5%, 1)';
const SPRING_ELEVATE = 'linear(0, 0.0723 4.5%, 0.2179 9.1%, 0.3922 13.6%, 0.5564 18.2%, 0.6899 22.7%, 0.7995 27.3%, 0.8772 31.8%, 0.9339 36.4%, 0.9708 40.9%, 0.9925 45.5%, 1.005 50%, 1.0107 54.5%, 1.0122 59.1%, 1.0115 63.6%, 1.0098 68.2%, 1.0077 72.7%, 1.0057 77.3%, 1.004 81.8%, 1.0026 86.4%, 1.0016 90.9%, 1.0009 95.5%, 1)';
const EASE_OPACITY = 'cubic-bezier(0.22, 1, 0.36, 1)';

// Keyed DOM node pool & state signature caches for FLIP and liquid color morphing
const cardNodePool = new Map();
const prevCardMeta = new Map();
const prevCounterValues = new Map();
let hasCompletedInitialRender = false;
let hasSyncedRailIndicator = false;
const syncedSegIndicators = new WeakSet();
let lastCanvasTitle = null;
let lastProjectRenderMode = null;
let justExpandedSettled = false;
let settledCollapsing = false;
let activePointerNote = null;

export function computeFlipDurationMs(distancePx, isStatusChange = false) {
  const d = Number.isFinite(distancePx) && distancePx > 0 ? distancePx : 0;
  const base = Math.round(Math.min(520, Math.max(240, 210 + d * 0.24)));
  return isStatusChange ? Math.min(560, base + 60) : base;
}

function prefersReducedMotion() {
  return Boolean(
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

const VALID_THEMES = ['auto', 'light', 'dark'];
const VALID_PROJECT_ORIENTATIONS = ['horizontal', 'vertical'];

export function normalizeProjectOrientation(value) {
  return value === 'vertical' ? 'vertical' : 'horizontal';
}

export function normalizeProjectWrap(value) {
  return typeof value === 'boolean' ? value : true;
}

export function getProjectLayoutClasses({ orientation = 'horizontal', wrap = true, compact = false } = {}) {
  const normOrientation = normalizeProjectOrientation(orientation);
  const normWrap = normalizeProjectWrap(wrap);
  const boardClasses = [
    'project-board',
    normOrientation === 'vertical' ? 'is-vertical' : 'is-horizontal',
    normWrap ? 'is-wrap' : 'is-nowrap',
  ];
  if (compact) boardClasses.push('is-compact');
  return {
    orientation: normOrientation,
    wrap: normWrap,
    boardClass: boardClasses.join(' '),
    shelfClass: 'note-shelf project-shelf',
  };
}

export function normalizeThemePreference(value) {
  return VALID_THEMES.includes(value) ? value : 'auto';
}

export function getSystemPrefersDark(
  matchMediaFn = typeof window !== 'undefined' ? window.matchMedia?.bind(window) : null
) {
  if (typeof matchMediaFn !== 'function') return true;
  const darkQuery = matchMediaFn('(prefers-color-scheme: dark)');
  if (darkQuery?.matches) return true;
  const lightQuery = matchMediaFn('(prefers-color-scheme: light)');
  if (lightQuery?.matches) return false;
  return true;
}

export function resolveTheme(themePref, systemPrefersDark = true) {
  const mode = normalizeThemePreference(themePref);
  if (mode === 'light') return 'light';
  if (mode === 'dark') return 'dark';
  return systemPrefersDark ? 'dark' : 'light';
}

function loadPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return;
    const p = JSON.parse(raw);
    if (['wall', 'status', 'project'].includes(p.layout)) state.layout = p.layout;
    if (VALID_PROJECT_ORIENTATIONS.includes(p.projectOrientation)) state.projectOrientation = p.projectOrientation;
    if (typeof p.projectWrap === 'boolean') state.projectWrap = p.projectWrap;
    if (typeof p.compactNotes === 'boolean') state.compactNotes = p.compactNotes;
    if (['desktop', 'web', 'local'].includes(p.openTarget)) state.openTarget = p.openTarget;
    if (VALID_THEMES.includes(p.theme)) state.theme = p.theme;
    if (typeof p.alertsEnabled === 'boolean') state.alertsEnabled = p.alertsEnabled;
    if (typeof p.showSubagents === 'boolean') state.showSubagents = p.showSubagents;
    if (typeof p.showSettled === 'boolean') state.showSettled = p.showSettled;
    if (typeof p.showArchived === 'boolean') state.showArchived = p.showArchived;
    if (typeof p.settledExpanded === 'boolean') state.settledExpanded = p.settledExpanded;
    if (typeof p.railCollapsed === 'boolean') state.railCollapsed = p.railCollapsed;
  } catch {
    // ignore storage errors
  }
}

function savePrefs() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        layout: state.layout,
        projectOrientation: state.projectOrientation,
        projectWrap: state.projectWrap,
        compactNotes: state.compactNotes,
        openTarget: state.openTarget,
        theme: state.theme,
        alertsEnabled: state.alertsEnabled,
        showSubagents: state.showSubagents,
        showSettled: state.showSettled,
        showArchived: state.showArchived,
        settledExpanded: state.settledExpanded,
        railCollapsed: state.railCollapsed,
      })
    );
  } catch {
    // ignore storage errors
  }
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHttpUrl(url) {
  if (typeof url !== 'string') return null;
  if (/^https?:\/\//i.test(url)) return url;
  return null;
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const totalSec = Math.floor(ms / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  if (mins > 0) return `${mins}:${String(secs).padStart(2, '0')}`;
  return `0:${String(secs).padStart(2, '0')}`;
}

function formatRelativeTime(iso) {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  const diffSec = Math.round((Date.now() - ts) / 1000);
  if (diffSec < 0) {
    const aheadMin = Math.round(Math.abs(diffSec) / 60);
    if (aheadMin < 60) return `in ${aheadMin}m`;
    const aheadHr = Math.round(aheadMin / 60);
    return `in ${aheadHr}h`;
  }
  if (diffSec < 45) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

function getVisualStatus(thread) {
  if (thread.visualStatus) return thread.visualStatus;
  if (thread.bucket === 'done') return thread.isUnread ? 'done-unread' : 'done-read';
  return thread.bucket || 'done-read';
}

function playAlertTone(kind) {
  if (!state.alertsEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(kind === 'attention' ? 523.25 : 659.25, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(kind === 'attention' ? 659.25 : 880, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.26);
  } catch {
    // ignore Web Audio block
  }
}

function dismissToast(el) {
  if (!el || el.dataset.leaving === '1') return;
  el.dataset.leaving = '1';
  if (el._toastTimer) {
    clearTimeout(el._toastTimer);
    el._toastTimer = null;
  }
  if (prefersReducedMotion()) {
    el.remove();
    return;
  }
  el.classList.add('toast-leaving');
  setTimeout(() => {
    el.remove();
  }, 220);
}

export function getNoteKey(thread) {
  if (!thread) return '';
  return thread.environmentId ? `${thread.environmentId}:${thread.threadId}` : String(thread.threadId || '');
}

function hasMultipleEnvironments() {
  return (state.snapshot?.environments?.length || 0) > 1;
}

function findThreadInSnapshot(threadId, envId = null) {
  const list = state.snapshot?.threads || [];
  if (envId) {
    const exact = list.find((t) => t.threadId === threadId && t.environmentId === envId);
    if (exact) return exact;
  }
  return list.find((t) => t.threadId === threadId) || null;
}

function showToast({ kind, title, subtitle, threadId, environmentId = null }) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${kind === 'attention' ? 'toast-attention' : ''}`;
  el.innerHTML = `
    <div class="toast-text">
      <div class="toast-title">${escapeHtml(title)}</div>
      <div class="toast-sub">${escapeHtml(subtitle)}</div>
    </div>
    <div class="note-actions">
      ${threadId ? `<button type="button" class="btn-sm btn-open" data-action="open" data-thread-id="${escapeHtml(threadId)}" data-env-id="${escapeHtml(environmentId || '')}">Open</button>` : ''}
      <button type="button" class="btn-sm" data-action="dismiss-toast">✕</button>
    </div>
    <span class="toast-progress" aria-hidden="true"></span>
  `;
  container.appendChild(el);

  const TOTAL_MS = 8500;
  let remainingMs = TOTAL_MS;
  let startedAt = Date.now();

  const arm = (ms) => {
    if (el._toastTimer) clearTimeout(el._toastTimer);
    startedAt = Date.now();
    el._toastTimer = setTimeout(() => dismissToast(el), Math.max(0, ms));
  };

  el.addEventListener('mouseenter', () => {
    if (el.dataset.leaving === '1') return;
    if (el._toastTimer) {
      clearTimeout(el._toastTimer);
      el._toastTimer = null;
    }
    remainingMs = Math.max(0, remainingMs - (Date.now() - startedAt));
  });
  el.addEventListener('mouseleave', () => {
    if (el.dataset.leaving === '1') return;
    arm(remainingMs);
  });

  arm(TOTAL_MS);
}

function notifyBrowser(title, body, threadId, environmentId = null) {
  if (!state.alertsEnabled || typeof Notification === 'undefined') return;
  if (Notification.permission === 'granted') {
    const n = new Notification(title, { body });
    if (threadId) {
      n.onclick = () => {
        window.focus();
        openThread(threadId, null, environmentId);
      };
    }
  }
}

function launchDesktopProtocol(url) {
  if (typeof url !== 'string' || !url.startsWith('t3code://')) return;
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

async function openThread(threadId, overrideTarget = null, envId = null) {
  const thread = findThreadInSnapshot(threadId, envId);
  const resolvedEnvId = envId || thread?.environmentId || null;
  const target = overrideTarget || state.openTarget;

  if (target === 'web' && thread?.webUrl) {
    window.open(thread.webUrl, '_blank', 'noopener,noreferrer');
    return;
  }
  if (target === 'local' && thread?.localUrl) {
    window.open(thread.localUrl, '_blank', 'noopener,noreferrer');
    return;
  }

  try {
    const res = await fetch('/api/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        threadId,
        ...(resolvedEnvId ? { environmentId: resolvedEnvId } : {}),
      }),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    if (data?.mode === 'client' && data?.url) {
      launchDesktopProtocol(data.url);
    }
  } catch (err) {
    showToast({
      kind: 'attention',
      title: 'Could not launch T3 Desktop',
      subtitle: thread?.webUrl ? 'Opening T3 Web fallback…' : String(err?.message || err),
    });
    if (thread?.webUrl) {
      window.open(thread.webUrl, '_blank', 'noopener,noreferrer');
    }
  }
}

function matchesSearch(thread, query) {
  if (!query) return true;
  const q = query.toLowerCase();
  const haystacks = [
    thread.title,
    thread.projectTitle,
    thread.environmentName,
    thread.statusLabel,
    thread.model,
    thread.modelShort,
    thread.branch,
    thread.latestAssistantPreview,
    thread.latestUserPreview,
    thread.plan?.currentStepText,
    ...(thread.issues || []).flatMap((i) => [i.key, i.title]),
    ...(thread.pullRequests || []).flatMap((p) => [p.shortRepo, p.repository, `#${p.number}`, `!${p.number}`, p.title]),
  ];
  return haystacks.some((val) => typeof val === 'string' && val.toLowerCase().includes(q));
}

function getBaseFilteredThreads() {
  const all = state.snapshot?.threads || [];
  return all.filter((t) => {
    const vs = getVisualStatus(t);
    if (!state.showSubagents && t.isSubagent) return false;
    if (!state.showArchived && vs === 'archived') return false;
    if (state.environmentId !== 'all' && t.environmentId !== state.environmentId) return false;
    if (state.projectId !== 'all' && t.projectId !== state.projectId) return false;
    if (!matchesSearch(t, state.search)) return false;
    return true;
  });
}

export function getThreadStatusOrderMs(thread) {
  if (!thread || typeof thread !== 'object') return 0;
  const directMs = thread.statusChangedAt ? Date.parse(thread.statusChangedAt) : NaN;
  if (Number.isFinite(directMs)) return directMs;

  const vs = getVisualStatus(thread);
  let candidates = [];
  if (vs === 'attention') {
    candidates = [
      thread.pendingRequests?.[0]?.createdAt,
      thread.activeRunStatus === 'waiting' ? thread.activeStartedAt : null,
      thread.lastCompletedAt,
      thread.activeStartedAt,
      thread.createdAt,
    ];
  } else if (vs === 'working') {
    candidates = [thread.activeStartedAt, thread.createdAt];
  } else if (vs === 'done-unread') {
    candidates = [thread.lastCompletedAt, thread.latestAssistantAt, thread.createdAt];
  } else if (vs === 'done-read') {
    candidates = [thread.lastVisitedAt, thread.lastCompletedAt, thread.createdAt];
  } else if (vs === 'settled') {
    candidates = [thread.settledAt, thread.lastCompletedAt, thread.createdAt];
  } else if (vs === 'archived') {
    candidates = [thread.archivedAt, thread.createdAt];
  } else {
    candidates = [thread.createdAt];
  }

  for (const ts of candidates) {
    const ms = typeof ts === 'string' ? Date.parse(ts) : NaN;
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}

export function createStatusOrderTracker() {
  const entries = new Map();
  let initialized = false;
  let lastTransitionMs = 0;

  return {
    sync(threads, nowMs = Date.now()) {
      const liveIds = new Set();
      for (const t of threads || []) {
        if (!t?.threadId) continue;
        const key = getNoteKey(t);
        liveIds.add(key);
        const vs = getVisualStatus(t);
        const baseMs = getThreadStatusOrderMs(t);
        const prev = entries.get(key);

        if (!prev) {
          if (!initialized) {
            if (baseMs > lastTransitionMs) lastTransitionMs = baseMs;
            entries.set(key, { visualStatus: vs, orderMs: baseMs });
          } else {
            const orderMs = Math.max(baseMs, nowMs, lastTransitionMs + 1);
            lastTransitionMs = orderMs;
            entries.set(key, { visualStatus: vs, orderMs });
          }
        } else if (prev.visualStatus !== vs) {
          const orderMs = Math.max(baseMs, nowMs, lastTransitionMs + 1);
          lastTransitionMs = orderMs;
          entries.set(key, { visualStatus: vs, orderMs });
        }
      }

      for (const id of entries.keys()) {
        if (!liveIds.has(id)) {
          entries.delete(id);
        }
      }
      initialized = true;
    },

    getOrderMs(thread) {
      if (!thread) return 0;
      const entry = entries.get(getNoteKey(thread));
      return entry ? entry.orderMs : getThreadStatusOrderMs(thread);
    },

    reset() {
      entries.clear();
      initialized = false;
      lastTransitionMs = 0;
    },
  };
}

const statusOrderTracker = createStatusOrderTracker();

export function compareStickyNotes(a, b, tracker = statusOrderTracker) {
  const rankA = VISUAL_STATUS_RANK[getVisualStatus(a)] ?? 9;
  const rankB = VISUAL_STATUS_RANK[getVisualStatus(b)] ?? 9;
  if (rankA !== rankB) return rankA - rankB;
  if (Boolean(a.isPinned) !== Boolean(b.isPinned)) return a.isPinned ? -1 : 1;
  const orderDiff = tracker.getOrderMs(b) - tracker.getOrderMs(a);
  if (orderDiff !== 0) return orderDiff;
  return String(a.threadId || '').localeCompare(String(b.threadId || ''));
}

export function sortStickyNotes(list, tracker = statusOrderTracker) {
  return [...list].sort((a, b) => compareStickyNotes(a, b, tracker));
}

function renderArtifactChips(thread) {
  const parts = [];
  for (const iss of thread.issues || []) {
    const href = safeHttpUrl(iss.url);
    const label = escapeHtml(iss.key || 'Issue');
    const title = escapeHtml(iss.title || iss.key || '');
    if (href) {
      parts.push(`<a class="artifact-chip issue-chip" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" title="${title}">◈ ${label}</a>`);
    } else {
      parts.push(`<span class="artifact-chip issue-chip" title="${title}">◈ ${label}</span>`);
    }
  }
  for (const pr of thread.pullRequests || []) {
    const href = safeHttpUrl(pr.url);
    const dotCls = pr.state === 'merged'
      ? 'merged'
      : pr.checksState === 'failing'
        ? 'failing'
        : pr.isDraft
          ? 'draft'
          : '';
    const prefix = pr.host?.includes('gitlab') ? '!' : '#';
    const label = `${escapeHtml(pr.shortRepo)} ${prefix}${escapeHtml(pr.number)}`;
    const title = escapeHtml(`${pr.title || ''}${pr.isDraft ? ' (Draft)' : ''}`);
    if (href) {
      parts.push(`<a class="artifact-chip" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" title="${title}"><span class="pr-dot ${dotCls}"></span>${label}</a>`);
    } else {
      parts.push(`<span class="artifact-chip" title="${title}"><span class="pr-dot ${dotCls}"></span>${label}</span>`);
    }
  }
  if (thread.subagentsSummary?.total > 0) {
    const active = thread.subagentsSummary.active;
    const total = thread.subagentsSummary.total;
    const label = active > 0 ? `🤖 ${active} active` : `🤖 ${total} subagent${total > 1 ? 's' : ''}`;
    parts.push(`<span class="artifact-chip subagent-chip" title="Subagents spawned in this thread">${label}</span>`);
  }
  return parts.length > 0 ? `<div class="chip-row">${parts.join('')}</div>` : '';
}

function renderStatusPill(thread, vs) {
  if (vs === 'working') {
    return `<span class="status-pill working"><span class="live-dot"></span>${escapeHtml(thread.statusLabel)}</span>`;
  }
  if (vs === 'done-unread') {
    return `<span class="status-pill done-unread" title="Finished with unread output">● UNREAD</span>`;
  }
  if (vs === 'done-read') {
    const label = thread.statusLabel === 'Done · Read' || thread.statusLabel === 'Done'
      ? '✓ Read'
      : `✓ ${thread.statusLabel}`;
    return `<span class="status-pill done-read" title="Already visited">${escapeHtml(label)}</span>`;
  }
  if (vs === 'attention') {
    return `<span class="status-pill attention">🔔 ${escapeHtml(thread.statusLabel)}</span>`;
  }
  if (vs === 'settled') {
    const icon = thread.isSnoozed ? '💤' : '📦';
    return `<span class="status-pill settled">${icon} ${escapeHtml(thread.statusLabel)}</span>`;
  }
  return `<span class="status-pill archived">🗄️ ${escapeHtml(thread.statusLabel)}</span>`;
}

function buildStickyNoteInnerHtml(thread) {
  const vs = getVisualStatus(thread);
  const isWorking = vs === 'working';
  const isAttention = vs === 'attention';
  const elapsedAttr = isWorking && thread.activeStartedAt
    ? `data-elapsed-since="${escapeHtml(thread.activeStartedAt)}"`
    : '';
  const initialElapsed = isWorking && thread.activeStartedAt
    ? formatDuration(Date.now() - Date.parse(thread.activeStartedAt))
    : '';

  const previewText = isWorking
    ? (thread.latestUserPreview || thread.latestAssistantPreview)
    : (thread.latestAssistantPreview || thread.latestUserPreview);

  const showEnv = hasMultipleEnvironments() && Boolean(thread.environmentName);
  const envBadgeHtml = showEnv
    ? `<span class="env-badge ${thread.isRemote ? 'is-remote' : 'is-local'}" title="${escapeHtml(thread.isRemote ? `Remote environment: ${thread.environmentName}` : `Local environment: ${thread.environmentName}`)}">${escapeHtml(thread.environmentName)}</span>`
    : '';
  const eyebrowParts = [escapeHtml(thread.projectTitle)];
  if (thread.isPinned) eyebrowParts.push('📌');
  if (thread.isScheduled) eyebrowParts.push('🕒');
  if (thread.isSubagent) eyebrowParts.push('subagent');
  const envAttr = `data-env-id="${escapeHtml(thread.environmentId || '')}"`;

  const metaBits = [];
  if (thread.modelShort) metaBits.push(`<span title="${escapeHtml(thread.model || '')}">${escapeHtml(thread.modelShort)}</span>`);
  if (!isWorking && thread.lastDurationMs) metaBits.push(`<span>⏱ ${escapeHtml(formatDuration(thread.lastDurationMs))}</span>`);
  metaBits.push(`<span>#${escapeHtml(thread.runCount || 0)}</span>`);

  return `
    <div class="note-fx-layer" aria-hidden="true">
      <span class="note-sheen"></span>
      <span class="note-edge-sweep"></span>
    </div>
    <div class="note-top-section">
      <div class="note-header-row">
        ${renderStatusPill(thread, vs)}
        ${isWorking && initialElapsed
          ? `<span class="timer-tag" ${elapsedAttr}>${escapeHtml(initialElapsed)}</span>`
          : `<span class="time-tag" data-rel-time="${escapeHtml(thread.updatedAt)}">${escapeHtml(formatRelativeTime(thread.updatedAt))}</span>`}
      </div>

      <div class="note-eyebrow" title="${escapeHtml(showEnv ? `${thread.environmentName} · ${thread.projectTitle}` : thread.projectTitle)}">${envBadgeHtml}<span>${eyebrowParts.join(' · ')}</span></div>

      <h3 class="note-title" data-action="open" data-thread-id="${escapeHtml(thread.threadId)}" ${envAttr} title="Click to open in T3">${escapeHtml(thread.title)}</h3>

      ${isAttention && thread.lastError ? `<div class="error-line" title="${escapeHtml(thread.lastError)}">⚠ ${escapeHtml(thread.lastError)}</div>` : ''}
      ${isAttention && thread.pendingRequests?.[0]?.title ? `<div class="error-line">${escapeHtml(thread.pendingRequests[0].title)}</div>` : ''}

      ${previewText ? `<p class="note-preview" data-action="inspect" data-thread-id="${escapeHtml(thread.threadId)}" ${envAttr} title="Click to inspect full thread">${escapeHtml(previewText)}</p>` : ''}
    </div>

    <div class="note-bottom-section">
      ${renderArtifactChips(thread)}

      <div class="note-footer">
        <div class="note-meta-left">
          ${metaBits.join('<span>·</span>')}
        </div>
        <div class="note-actions">
          <button type="button" class="btn-sm" data-action="inspect" data-thread-id="${escapeHtml(thread.threadId)}" ${envAttr}>Inspect</button>
          <button type="button" class="btn-sm btn-open" data-action="open" data-thread-id="${escapeHtml(thread.threadId)}" ${envAttr}>Open ↗</button>
        </div>
      </div>
    </div>
  `;
}

function computeCardSignature(thread) {
  const vs = getVisualStatus(thread);
  return JSON.stringify([
    vs,
    thread.statusLabel,
    thread.title,
    thread.projectTitle,
    hasMultipleEnvironments(),
    thread.environmentId || null,
    thread.environmentName || null,
    Boolean(thread.isRemote),
    thread.isPinned,
    thread.isScheduled,
    thread.isSubagent,
    thread.activeStartedAt,
    thread.lastError,
    thread.pendingRequests?.[0]?.title || null,
    thread.latestAssistantPreview,
    thread.latestUserPreview,
    thread.modelShort,
    thread.lastDurationMs,
    thread.runCount,
    (thread.issues || []).map((i) => `${i.key}:${i.url}`),
    (thread.pullRequests || []).map((p) => `${p.shortRepo}:${p.number}:${p.state}:${p.checksState}:${p.isDraft}`),
    thread.subagentsSummary ? [thread.subagentsSummary.active, thread.subagentsSummary.total] : null,
  ]);
}

const ALL_NOTE_STATUS_CLASSES = [
  'note-attention',
  'note-working',
  'note-done-unread',
  'note-done-read',
  'note-settled',
  'note-archived',
];

function getOrUpdateNoteElement(thread) {
  const vs = getVisualStatus(thread);
  const contentSig = computeCardSignature(thread);
  const noteKey = getNoteKey(thread);
  const prev = prevCardMeta.get(noteKey);

  let el = cardNodePool.get(noteKey);
  let statusChanged = false;
  let contentUpdated = false;

  if (!el) {
    el = document.createElement('article');
    el.className = `sticky-note note-${vs}`;
    el.dataset.threadId = thread.threadId;
    el.dataset.noteKey = noteKey;
    el.dataset.envId = thread.environmentId || '';
    el.innerHTML = buildStickyNoteInnerHtml(thread);
    cardNodePool.set(noteKey, el);
  } else {
    statusChanged = Boolean(prev && prev.visualStatus !== vs);
    contentUpdated = Boolean(prev && prev.contentSig !== contentSig);

    // Swap only status class so CSS @property transitions morph colors smoothly
    for (const cls of ALL_NOTE_STATUS_CLASSES) {
      el.classList.toggle(cls, cls === `note-${vs}`);
    }

    if (!prev || contentSig !== prev.contentSig) {
      el.innerHTML = buildStickyNoteInnerHtml(thread);
    } else {
      const relEl = el.querySelector('[data-rel-time]');
      if (relEl) {
        relEl.dataset.relTime = thread.updatedAt || '';
        relEl.textContent = formatRelativeTime(thread.updatedAt);
      }
    }
  }

  prevCardMeta.set(noteKey, { visualStatus: vs, contentSig });
  return { el, noteKey, threadId: thread.threadId, statusChanged, contentUpdated };
}

function pruneStaleCards(threads) {
  const liveIds = new Set((threads || []).map((t) => getNoteKey(t)));
  for (const id of cardNodePool.keys()) {
    if (!liveIds.has(id)) {
      const el = cardNodePool.get(id);
      if (el?._morphTimer) clearTimeout(el._morphTimer);
      if (el?._updateTimer) clearTimeout(el._updateTimer);
      el?._flipAnim?.cancel();
      el?._liftAnim?.cancel();
      if (activePointerNote === el) activePointerNote = null;
      cardNodePool.delete(id);
      prevCardMeta.delete(id);
    }
  }
}

function makeGridNode(threads, renderedEntries, forceCompact = false) {
  const grid = document.createElement('div');
  grid.className = `sticky-grid ${state.compactNotes || forceCompact ? 'is-compact' : ''}`;
  for (const t of threads) {
    const entry = getOrUpdateNoteElement(t);
    renderedEntries.push(entry);
    grid.appendChild(entry.el);
  }
  return grid;
}

function makeShelfHeaderNode({ swatchClass = null, title, titleText = null, count, hint }) {
  const header = document.createElement('div');
  header.className = 'shelf-header';
  header.innerHTML = `
    <div class="shelf-title-wrap">
      ${swatchClass ? `<span class="kpi-swatch ${escapeHtml(swatchClass)}"></span>` : ''}
      <h2${titleText ? ` title="${escapeHtml(titleText)}"` : ''}>${title}</h2>
      <span class="shelf-count">${count}</span>
    </div>
    <span class="shelf-hint">${escapeHtml(hint)}</span>
  `;
  return header;
}

function buildWallNodes(threads, renderedEntries) {
  const sorted = sortStickyNotes(threads);
  if (sorted.length === 0) return [];
  return [makeGridNode(sorted, renderedEntries)];
}

function buildByStatusNodes(threads, renderedEntries) {
  const byStatus = new Map();
  for (const t of sortStickyNotes(threads)) {
    const vs = getVisualStatus(t);
    const list = byStatus.get(vs) || [];
    list.push(t);
    byStatus.set(vs, list);
  }

  const shelves = [];
  for (const def of SHELF_DEFINITIONS) {
    const items = byStatus.get(def.key) || [];
    if (items.length === 0) continue;
    const shelf = document.createElement('section');
    shelf.className = 'note-shelf';
    shelf.appendChild(
      makeShelfHeaderNode({
        swatchClass: def.swatchClass,
        title: def.title,
        count: items.length,
        hint: def.hint,
      })
    );
    shelf.appendChild(makeGridNode(items, renderedEntries));
    shelves.push(shelf);
  }
  return shelves;
}

function buildByProjectNodes(threads, renderedEntries) {
  const sorted = sortStickyNotes(threads);
  if (sorted.length === 0) return [];

  const groups = new Map();
  const titleCounts = new Map();
  for (const t of sorted) {
    const groupKey = hasMultipleEnvironments() && t.projectId ? t.projectId : t.projectTitle;
    if (!groups.has(groupKey)) {
      groups.set(groupKey, []);
      titleCounts.set(t.projectTitle, (titleCounts.get(t.projectTitle) || 0) + 1);
    }
    groups.get(groupKey).push(t);
  }

  const ordered = Array.from(groups.entries()).sort((a, b) => compareStickyNotes(a[1][0], b[1][0]));
  const layoutClasses = getProjectLayoutClasses({
    orientation: state.projectOrientation,
    wrap: state.projectWrap,
    compact: state.compactNotes,
  });
  const board = document.createElement('div');
  board.className = layoutClasses.boardClass;

  for (const [groupKey, items] of ordered) {
    const first = items[0];
    const projTitle = first.projectTitle;
    const showEnvSuffix = hasMultipleEnvironments() && (titleCounts.get(projTitle) || 0) > 1 && first.environmentName;
    const workCnt = items.filter((i) => getVisualStatus(i) === 'working' || getVisualStatus(i) === 'attention').length;
    const unreadCnt = items.filter((i) => getVisualStatus(i) === 'done-unread').length;
    const hints = [];
    if (workCnt > 0) hints.push(`${workCnt} working`);
    if (unreadCnt > 0) hints.push(`${unreadCnt} unread`);

    const shelf = document.createElement('section');
    shelf.className = layoutClasses.shelfClass;
    shelf.dataset.projectKey = groupKey;
    shelf.appendChild(
      makeShelfHeaderNode({
        title: `📁 ${escapeHtml(projTitle)}${showEnvSuffix ? ` <span class="env-badge ${first.isRemote ? 'is-remote' : 'is-local'}">${escapeHtml(first.environmentName)}</span>` : ''}`,
        titleText: projTitle,
        count: items.length,
        hint: hints.join(' · ') || 'All caught up',
      })
    );
    shelf.appendChild(makeGridNode(items, renderedEntries));
    board.appendChild(shelf);
  }
  return [board];
}

function buildSettledTrayNode(settledThreads, renderedEntries) {
  if (!settledThreads || settledThreads.length === 0) return null;
  const sorted = sortStickyNotes(settledThreads);
  const label = state.showArchived
    ? `📦 Settled, Snoozed & Archived (${sorted.length})`
    : `📦 Settled & Snoozed (${sorted.length})`;

  const tray = document.createElement('section');
  tray.className = 'settled-tray';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'settled-tray-toggle';
  btn.dataset.action = 'toggle-settled-tray';
  btn.setAttribute('aria-expanded', String(state.settledExpanded));
  btn.innerHTML = `
    <span class="settled-tray-left">
      <span class="kpi-swatch swatch-settled"></span>
      <span>${escapeHtml(label)}</span>
    </span>
    <span>${state.settledExpanded ? 'Collapse' : 'Show'} <span class="tray-chevron">▸</span></span>
  `;
  tray.appendChild(btn);

  if (state.settledExpanded) {
    const body = document.createElement('div');
    body.className = 'settled-tray-body';
    body.appendChild(makeGridNode(sorted, renderedEntries, true));
    tray.appendChild(body);
  }
  return tray;
}

function setAnimatedCounter(id, value) {
  const el = document.getElementById(id);
  if (!el) return;
  const str = String(value);
  const prev = prevCounterValues.get(id);
  el.textContent = str;
  prevCounterValues.set(id, str);

  if (hasCompletedInitialRender && prev !== undefined && prev !== str && !prefersReducedMotion() && el.animate) {
    const numNext = Number(value);
    const numPrev = Number(prev);
    const dir = Number.isFinite(numNext) && Number.isFinite(numPrev) && numNext < numPrev ? -1 : 1;
    el._popAnim?.cancel();
    el._popAnim = el.animate(
      [
        { opacity: 0.28, transform: `translateY(${dir * 5}px)` },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 240, easing: SPRING_SNAPPY }
    );
  }
}

function syncRailIndicator(instant = false) {
  const indicator = document.getElementById('rail-active-indicator');
  const nav = indicator?.parentElement;
  if (!indicator || !nav) return;
  const activeBtn = nav.querySelector('.rail-item.active');
  if (!activeBtn || activeBtn.offsetHeight === 0) {
    indicator.style.opacity = '0';
    return;
  }
  const skipAnim = instant || !hasSyncedRailIndicator || prefersReducedMotion();
  if (skipAnim) indicator.classList.add('is-instant');
  const top = activeBtn.offsetTop + Math.round((activeBtn.offsetHeight - 18) / 2);
  indicator.style.transform = `translateY(${top}px)`;
  indicator.style.opacity = '1';
  indicator.dataset.accent = activeBtn.dataset.kpi || 'active';
  if (skipAnim) {
    void indicator.offsetWidth;
    indicator.classList.remove('is-instant');
  }
  hasSyncedRailIndicator = true;
}

function syncSegmentedIndicator(instant = false) {
  for (const id of ['seg-indicator', 'project-orient-seg-indicator', 'theme-seg-indicator']) {
    const indicator = document.getElementById(id);
    const seg = indicator?.parentElement;
    if (!indicator || !seg) continue;
    const activeBtn = seg.querySelector('.seg-btn.active');
    if (!activeBtn || activeBtn.offsetWidth === 0) {
      indicator.style.opacity = '0';
      syncedSegIndicators.delete(indicator);
      continue;
    }
    const skipAnim = instant || !syncedSegIndicators.has(indicator) || prefersReducedMotion();
    if (skipAnim) indicator.classList.add('is-instant');
    indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
    indicator.style.width = `${activeBtn.offsetWidth}px`;
    indicator.style.opacity = '1';
    if (skipAnim) {
      void indicator.offsetWidth;
      indicator.classList.remove('is-instant');
    }
    syncedSegIndicators.add(indicator);
  }
}

function renderHeaderStatsAndRail() {
  const snap = state.snapshot;
  if (!snap) return;

  const s = snap.stats;
  const doneUnread = s.doneUnread ?? s.unreadDone ?? 0;
  const doneRead = s.doneRead ?? Math.max(0, (s.done || 0) - doneUnread);
  const activeCount = (s.attention || 0) + (s.working || 0) + doneUnread + doneRead;

  setAnimatedCounter('kpi-active', activeCount);
  setAnimatedCounter('kpi-attention', s.attention);
  setAnimatedCounter('kpi-working', s.working);
  setAnimatedCounter('kpi-done-unread', doneUnread);
  setAnimatedCounter('kpi-done-read', doneRead);
  setAnimatedCounter('kpi-settled', s.settled);
  setAnimatedCounter('kpi-scheduled', s.enabledScheduledTasks);

  document.querySelector('[data-kpi="attention"]').classList.toggle('is-empty', s.attention === 0);
  document.querySelector('[data-kpi="working"]').classList.toggle('is-empty', s.working === 0);
  document.querySelector('[data-kpi="done-unread"]').classList.toggle('is-empty', doneUnread === 0);

  for (const btn of document.querySelectorAll('.rail-item[data-kpi]')) {
    btn.classList.toggle('active', state.kpiFilter === btn.dataset.kpi);
  }

  // Dynamic Canvas Heading
  const envs = snap.environments || [];
  const multiEnv = envs.length > 1;
  const selectedEnv = state.environmentId === 'all' ? null : envs.find((e) => e.id === state.environmentId) || null;
  const selectedProj = state.projectId === 'all'
    ? null
    : snap.projects.find((p) => p.id === state.projectId);
  const baseTitle = selectedProj
    ? (state.kpiFilter === 'active' ? selectedProj.title : `${selectedProj.title} · ${KPI_TITLES[state.kpiFilter] || ''}`)
    : (KPI_TITLES[state.kpiFilter] || 'Active Notes');
  const headingTitle = selectedEnv && !selectedProj
    ? `${selectedEnv.name} · ${baseTitle}`
    : baseTitle;
  const titleEl = document.getElementById('canvas-title');
  const subtitleEl = document.getElementById('canvas-subtitle');
  titleEl.textContent = headingTitle;

  const countsSource = selectedProj ? selectedProj.counts : (selectedEnv ? selectedEnv.counts : s);
  const subParts = [];
  if (countsSource.attention > 0) subParts.push(`${countsSource.attention} attention`);
  if (countsSource.working > 0) subParts.push(`${countsSource.working} working`);
  const srcUnread = (selectedProj || selectedEnv) ? (countsSource.doneUnread || 0) : doneUnread;
  const srcRead = (selectedProj || selectedEnv) ? (countsSource.doneRead || 0) : doneRead;
  if (srcUnread > 0) subParts.push(`${srcUnread} unread`);
  subParts.push(`${srcRead} read`);
  if (countsSource.settled > 0) subParts.push(`${countsSource.settled} settled`);
  subtitleEl.textContent = subParts.join(' · ');

  if (hasCompletedInitialRender && lastCanvasTitle !== null && lastCanvasTitle !== headingTitle && !prefersReducedMotion()) {
    for (const el of [titleEl, subtitleEl]) {
      if (el?.animate) {
        el._fadeAnim?.cancel();
        el._fadeAnim = el.animate(
          [
            { opacity: 0.35, translate: '0px 4px' },
            { opacity: 1, translate: '0px 0px' },
          ],
          { duration: 200, easing: EASE_OPACITY }
        );
      }
    }
  }
  lastCanvasTitle = headingTitle;
  syncRailIndicator();

  // Browser tab title
  const titleBadges = [];
  if (s.working > 0) titleBadges.push(`${s.working}⚡`);
  if (s.attention > 0) titleBadges.push(`${s.attention}🔔`);
  if (doneUnread > 0) titleBadges.push(`${doneUnread}✨`);
  document.title = titleBadges.length > 0 ? `(${titleBadges.join(' · ')}) T3 Deck` : 'T3 Deck';

  document.getElementById('last-updated').textContent = new Date(snap.generatedAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  // Left Rail Environments list (shown when multiple machines are configured)
  const envSectionEl = document.getElementById('rail-environments');
  const envPillsEl = document.getElementById('env-pills');
  if (envSectionEl && envPillsEl) {
    envSectionEl.classList.toggle('hidden', !multiEnv);
    if (multiEnv) {
      const allEnvBtn = `
        <button type="button" class="project-pill ${state.environmentId === 'all' ? 'active' : ''}" data-env-filter="all">
          <span class="project-name">All Machines</span>
          <span class="proj-badges">
            <span class="proj-badge proj-badge-done">${s.totalTopLevel}</span>
          </span>
        </button>
      `;
      const envBtns = envs
        .map((env) => {
          const workCount = (env.counts?.working || 0) + (env.counts?.attention || 0);
          const unreadCount = env.counts?.doneUnread || 0;
          const statusTitle = env.error
            ? `${env.name}: ${env.error}`
            : `${env.name} (${env.status || 'online'})`;
          return `
            <button type="button" class="project-pill ${state.environmentId === env.id ? 'active' : ''}" data-env-filter="${escapeHtml(env.id)}" title="${escapeHtml(statusTitle)}">
              <span class="rail-item-left">
                <span class="env-dot ${escapeHtml(env.status || 'online')}"></span>
                <span class="project-name">${escapeHtml(env.name)}</span>
              </span>
              <span class="proj-badges">
                ${workCount > 0 ? `<span class="proj-badge proj-badge-work">${workCount}⚡</span>` : ''}
                ${unreadCount > 0 ? `<span class="proj-badge proj-badge-unread">${unreadCount}✨</span>` : ''}
                <span class="proj-badge proj-badge-done">${env.counts?.total ?? 0}</span>
              </span>
            </button>
          `;
        })
        .join('');
      envPillsEl.innerHTML = allEnvBtn + envBtns;
    }
  }

  // Left Rail Project list
  const pillsEl = document.getElementById('project-pills');
  const visibleProjects = snap.projects.filter(
    (p) => (p.counts.total > 0 || p.id === state.projectId) &&
      (state.environmentId === 'all' || p.environmentId === state.environmentId)
  );
  const projTitleCounts = new Map();
  for (const p of visibleProjects) {
    projTitleCounts.set(p.title, (projTitleCounts.get(p.title) || 0) + 1);
  }
  const allProjectsCount = selectedEnv ? (selectedEnv.counts?.total ?? 0) : s.totalTopLevel;
  const allBtn = `
    <button type="button" class="project-pill ${state.projectId === 'all' ? 'active' : ''}" data-project-id="all">
      <span class="project-name">All Projects</span>
      <span class="proj-badges">
        <span class="proj-badge proj-badge-done">${allProjectsCount}</span>
      </span>
    </button>
  `;
  const projBtns = visibleProjects
    .map((p) => {
      const workCount = p.counts.working + p.counts.attention;
      const unreadCount = p.counts.doneUnread || 0;
      const dupTitle = multiEnv && (projTitleCounts.get(p.title) || 0) > 1 && p.environmentName;
      const labelTitle = dupTitle ? `${p.title} (${p.environmentName})` : p.title;
      return `
        <button type="button" class="project-pill ${state.projectId === p.id ? 'active' : ''}" data-project-id="${escapeHtml(p.id)}" title="${escapeHtml(labelTitle)}">
          <span class="project-name">${escapeHtml(p.title)}${dupTitle ? ` <span class="proj-env-tag">${escapeHtml(p.environmentName)}</span>` : ''}</span>
          <span class="proj-badges">
            ${workCount > 0 ? `<span class="proj-badge proj-badge-work">${workCount}⚡</span>` : ''}
            ${unreadCount > 0 ? `<span class="proj-badge proj-badge-unread">${unreadCount}✨</span>` : ''}
            <span class="proj-badge proj-badge-done">${p.counts.total}</span>
          </span>
        </button>
      `;
    })
    .join('');
  pillsEl.innerHTML = allBtn + projBtns;

  const syncToggle = (id, active) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle('active', active);
    el.setAttribute('aria-pressed', String(active));
  };
  syncToggle('toggle-compact', state.compactNotes);
  syncToggle('toggle-settled', state.showSettled);
  syncToggle('toggle-subagents', state.showSubagents);
  syncToggle('toggle-archived', state.showArchived);
  syncToggle('toggle-project-nowrap', !state.projectWrap);

  const hasFilters = Boolean(
    state.search ||
    state.environmentId !== 'all' ||
    state.projectId !== 'all' ||
    state.kpiFilter !== 'active'
  );
  document.getElementById('btn-reset-filters').classList.toggle('hidden', !hasFilters);
}

function triggerMorphEffects(entry) {
  const { el, statusChanged, contentUpdated } = entry;
  if (statusChanged) {
    if (el._morphTimer) clearTimeout(el._morphTimer);
    if (el._updateTimer) {
      clearTimeout(el._updateTimer);
      el._updateTimer = null;
    }
    el.classList.remove('note-just-morphed', 'note-just-updated');
    void el.offsetWidth;
    el.classList.add('note-just-morphed');
    el._morphTimer = setTimeout(() => {
      el.classList.remove('note-just-morphed');
      el._morphTimer = null;
    }, 780);
  } else if (contentUpdated) {
    if (el._updateTimer) clearTimeout(el._updateTimer);
    el.classList.remove('note-just-updated');
    void el.offsetWidth;
    el.classList.add('note-just-updated');
    el._updateTimer = setTimeout(() => {
      el.classList.remove('note-just-updated');
      el._updateTimer = null;
    }, 680);
  }
}

function renderBoard() {
  if (!state.snapshot) return;
  pruneStaleCards(state.snapshot.threads);
  renderHeaderStatsAndRail();

  const container = document.getElementById('view-container');

  // Step A (FLIP First): Capture bounding boxes of currently mounted notes
  const firstRects = new Map();
  if (!prefersReducedMotion()) {
    for (const node of container.querySelectorAll('.sticky-note[data-thread-id]')) {
      firstRects.set(node.dataset.noteKey || node.dataset.threadId, node.getBoundingClientRect());
    }
  }

  // Step B: Build updated DOM fragment using reused keyed note elements
  const base = getBaseFilteredThreads();
  const renderedEntries = [];
  let nodes = [];

  if (state.kpiFilter === 'active') {
    const activeNotes = base.filter((t) => {
      const vs = getVisualStatus(t);
      return vs !== 'settled' && vs !== 'archived';
    });
    const settledNotes = base.filter((t) => {
      const vs = getVisualStatus(t);
      return (state.showSettled && vs === 'settled') || (state.showArchived && vs === 'archived');
    });

    if (activeNotes.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'empty-state';
      emptyEl.textContent = settledNotes.length > 0
        ? `No active notes — ${settledNotes.length} settled below`
        : 'No notes match your current filters';
      nodes = [emptyEl];
    } else if (state.layout === 'wall') {
      nodes = buildWallNodes(activeNotes, renderedEntries);
    } else if (state.layout === 'status') {
      nodes = buildByStatusNodes(activeNotes, renderedEntries);
    } else {
      nodes = buildByProjectNodes(activeNotes, renderedEntries);
    }

    const trayNode = buildSettledTrayNode(settledNotes, renderedEntries);
    if (trayNode) nodes.push(trayNode);
  } else {
    const scoped = base.filter((t) => {
      const vs = getVisualStatus(t);
      if (state.kpiFilter === 'settled') {
        return vs === 'settled' || (state.showArchived && vs === 'archived');
      }
      return vs === state.kpiFilter;
    });

    if (scoped.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'empty-state';
      emptyEl.textContent = 'No notes match your current filters';
      nodes = [emptyEl];
    } else if (state.layout === 'wall') {
      nodes = buildWallNodes(scoped, renderedEntries);
    } else if (state.layout === 'status') {
      nodes = buildByStatusNodes(scoped, renderedEntries);
    } else {
      nodes = buildByProjectNodes(scoped, renderedEntries);
    }
  }

  const projectRenderMode = state.layout === 'project'
    ? `project:${state.projectOrientation}:${state.projectWrap}`
    : null;
  let savedBoardScrollLeft = 0;
  const savedGridScrolls = new Map();
  if (projectRenderMode && lastProjectRenderMode === projectRenderMode) {
    const prevBoard = container.querySelector('.project-board');
    if (prevBoard) {
      savedBoardScrollLeft = prevBoard.scrollLeft;
      for (const shelf of prevBoard.querySelectorAll('.project-shelf[data-project-key]')) {
        const grid = shelf.querySelector('.sticky-grid');
        if (grid && (grid.scrollLeft > 0 || grid.scrollTop > 0)) {
          savedGridScrolls.set(shelf.dataset.projectKey, {
            scrollLeft: grid.scrollLeft,
            scrollTop: grid.scrollTop,
          });
        }
      }
    }
  }

  container.replaceChildren(...nodes);

  if (projectRenderMode && lastProjectRenderMode === projectRenderMode) {
    const nextBoard = container.querySelector('.project-board');
    if (nextBoard) {
      if (savedBoardScrollLeft > 0) nextBoard.scrollLeft = savedBoardScrollLeft;
      for (const shelf of nextBoard.querySelectorAll('.project-shelf[data-project-key]')) {
        const saved = savedGridScrolls.get(shelf.dataset.projectKey);
        if (!saved) continue;
        const grid = shelf.querySelector('.sticky-grid');
        if (grid) {
          if (saved.scrollLeft > 0) grid.scrollLeft = saved.scrollLeft;
          if (saved.scrollTop > 0) grid.scrollTop = saved.scrollTop;
        }
      }
    }
  }
  lastProjectRenderMode = projectRenderMode;

  // Step C (Interruptible Two-Tier FLIP + Elevation + Spatial Entrance + Morph Sheen)
  if (!prefersReducedMotion()) {
    let enterIdx = 0;
    let moveIdx = 0;

    for (const entry of renderedEntries) {
      const { el, noteKey, threadId, statusChanged } = entry;
      const first = firstRects.get(noteKey || threadId);

      if (el._flipAnim) {
        el._flipAnim.cancel();
        el._flipAnim = null;
      }
      if (el._liftAnim) {
        el._liftAnim.cancel();
        el._liftAnim = null;
      }
      el.classList.remove('is-elevating');

      if (first) {
        const last = el.getBoundingClientRect();
        const dx = first.left - last.left;
        const dy = first.top - last.top;
        const dist = Math.hypot(dx, dy);

        if ((Math.abs(dx) > 1 || Math.abs(dy) > 1) && dist < 1600 && el.animate) {
          const duration = computeFlipDurationMs(dist, statusChanged);
          if (statusChanged) {
            el.classList.add('is-elevating');
            const flipAnim = el.animate(
              [
                { translate: `${dx}px ${dy}px` },
                { translate: '0px 0px' },
              ],
              { duration, easing: SPRING_ELEVATE }
            );
            const clearElevation = () => {
              el.classList.remove('is-elevating');
              if (el._flipAnim === flipAnim) el._flipAnim = null;
            };
            flipAnim.onfinish = clearElevation;
            flipAnim.oncancel = clearElevation;
            el._flipAnim = flipAnim;

            const liftAnim = el.animate(
              [
                { scale: '1' },
                { scale: '1.028', offset: 0.36 },
                { scale: '1' },
              ],
              { duration, easing: EASE_OPACITY }
            );
            liftAnim.onfinish = () => {
              if (el._liftAnim === liftAnim) el._liftAnim = null;
            };
            el._liftAnim = liftAnim;
          } else {
            const flipAnim = el.animate(
              [
                { translate: `${dx}px ${dy}px` },
                { translate: '0px 0px' },
              ],
              {
                duration,
                delay: Math.min(moveIdx * 16, 128),
                easing: SPRING_SMOOTH,
                fill: 'backwards',
              }
            );
            flipAnim.onfinish = () => {
              if (el._flipAnim === flipAnim) el._flipAnim = null;
            };
            el._flipAnim = flipAnim;
            moveIdx += 1;
          }
        } else if (statusChanged && el.animate) {
          const liftAnim = el.animate(
            [
              { scale: '1' },
              { scale: '1.024', offset: 0.38 },
              { scale: '1' },
            ],
            { duration: 420, easing: EASE_OPACITY }
          );
          liftAnim.onfinish = () => {
            if (el._liftAnim === liftAnim) el._liftAnim = null;
          };
          el._liftAnim = liftAnim;
        }
        triggerMorphEffects(entry);
      } else {
        el.classList.remove('note-just-morphed', 'note-just-updated');
        if (el.animate) {
          const enterAnim = el.animate(
            [
              { opacity: 0, translate: '0px 10px', scale: '0.96' },
              { opacity: 1, translate: '0px 0px', scale: '1' },
            ],
            {
              duration: 340,
              delay: Math.min(enterIdx * 16, 160),
              easing: SPRING_SMOOTH,
              fill: 'backwards',
            }
          );
          enterAnim.onfinish = () => {
            if (el._flipAnim === enterAnim) el._flipAnim = null;
          };
          el._flipAnim = enterAnim;
          enterIdx += 1;
        }
      }
    }
  }

  if (justExpandedSettled) {
    justExpandedSettled = false;
    if (!prefersReducedMotion()) {
      const body = container.querySelector('.settled-tray-body');
      if (body && body.animate) {
        const h = body.scrollHeight;
        const anim = body.animate(
          [
            { height: '0px', opacity: 0 },
            { height: `${h}px`, opacity: 1 },
          ],
          { duration: 360, easing: SPRING_SMOOTH }
        );
        anim.onfinish = () => {
          body.style.height = '';
          body.style.opacity = '';
        };
      }
    }
  }

  hasCompletedInitialRender = true;
}

function detectTransitions(prevSnap, nextSnap) {
  if (!prevSnap || !nextSnap) return;
  const prevMap = new Map(prevSnap.threads.map((t) => [getNoteKey(t), t]));
  for (const t of nextSnap.threads) {
    if (t.isSubagent) continue;
    const prev = prevMap.get(getNoteKey(t));
    if (!prev) continue;
    if (prev.bucket === 'working' && t.bucket === 'done') {
      showToast({
        kind: 'done',
        title: `✨ Finished: ${t.title}`,
        subtitle: `${t.projectTitle}${t.lastDurationMs ? ` · ${formatDuration(t.lastDurationMs)}` : ''}`,
        threadId: t.threadId,
        environmentId: t.environmentId || null,
      });
      playAlertTone('done');
      notifyBrowser('T3 Deck · Finished', `${t.title} (${t.projectTitle})`, t.threadId, t.environmentId || null);
    } else if (prev.bucket !== 'attention' && t.bucket === 'attention') {
      showToast({
        kind: 'attention',
        title: `🔔 ${t.statusLabel}: ${t.title}`,
        subtitle: t.projectTitle,
        threadId: t.threadId,
        environmentId: t.environmentId || null,
      });
      playAlertTone('attention');
      notifyBrowser(`T3 Deck · ${t.statusLabel}`, `${t.title} (${t.projectTitle})`, t.threadId, t.environmentId || null);
    }
  }
}

function animateDrawerSections(containerEl) {
  if (prefersReducedMotion() || !containerEl) return;
  const targets = containerEl.querySelectorAll('.drawer-body > .meta-kv, .drawer-body > .drawer-section, .drawer-body > .sticky-note, .drawer-body > .empty-state');
  let idx = 0;
  for (const sec of targets) {
    if (!sec.animate) continue;
    sec.animate(
      [
        { opacity: 0, translate: '0px 8px' },
        { opacity: 1, translate: '0px 0px' },
      ],
      {
        duration: 280,
        delay: 40 + Math.min(idx * 24, 144),
        easing: SPRING_SMOOTH,
        fill: 'backwards',
      }
    );
    idx += 1;
  }
}

async function openInspector(threadId, envId = null) {
  const thread = findThreadInSnapshot(threadId, envId);
  state.inspectedThreadId = threadId;
  state.inspectedEnvId = envId || thread?.environmentId || null;
  state.scheduledDrawerOpen = false;
  const schedDrawer = document.getElementById('scheduled-drawer');
  schedDrawer.classList.remove('is-open');
  schedDrawer.setAttribute('aria-hidden', 'true');

  const backdrop = document.getElementById('drawer-backdrop');
  const drawer = document.getElementById('inspector-drawer');
  const content = document.getElementById('drawer-content');
  backdrop.classList.add('is-open');
  backdrop.setAttribute('aria-hidden', 'false');
  drawer.classList.add('is-open');
  drawer.setAttribute('aria-hidden', 'false');
  content.innerHTML = '<div class="drawer-header"><h2 id="drawer-title">Loading thread…</h2><button type="button" class="drawer-close" data-action="close-drawer">✕</button></div>';

  await refreshInspector(true);
}

async function refreshInspector(animateEntrance = false) {
  if (!state.inspectedThreadId) return;
  const id = state.inspectedThreadId;
  const envId = state.inspectedEnvId;
  const qs = envId ? `?env=${encodeURIComponent(envId)}` : '';
  try {
    const res = await fetch(`/api/thread/${encodeURIComponent(id)}${qs}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const detail = await res.json();
    if (state.inspectedThreadId !== id || state.inspectedEnvId !== envId) return;
    renderInspectorContent(detail, animateEntrance);
  } catch (err) {
    document.getElementById('drawer-content').innerHTML = `
      <div class="drawer-header">
        <h2 id="drawer-title">Failed to load thread</h2>
        <button type="button" class="drawer-close" data-action="close-drawer">✕</button>
      </div>
      <div class="drawer-body"><p class="error-line">${escapeHtml(err?.message || err)}</p></div>
    `;
  }
}

function renderInspectorContent(detail, animateEntrance = false) {
  const { thread, messages, runs, subagents, scheduledTasks } = detail;
  const content = document.getElementById('drawer-content');
  const vs = getVisualStatus(thread);
  const showEnv = hasMultipleEnvironments() && Boolean(thread.environmentName);
  const envAttr = `data-env-id="${escapeHtml(thread.environmentId || '')}"`;

  const stepIcon = (st) => {
    if (st === 'completed' || st === 'done') return '<span class="step-icon step-completed">✓</span>';
    if (st === 'running' || st === 'in_progress') return '<span class="step-icon step-running">▸</span>';
    if (st === 'failed' || st === 'error') return '<span class="step-icon step-failed">✕</span>';
    return '<span class="step-icon step-pending">○</span>';
  };

  const webHref = safeHttpUrl(thread.webUrl);

  content.innerHTML = `
    <div class="drawer-header">
      <div>
        <div class="note-eyebrow" style="margin-bottom:4px;">
          ${renderStatusPill(thread, vs)}
          ${showEnv ? `<span class="env-badge ${thread.isRemote ? 'is-remote' : 'is-local'}">${escapeHtml(thread.environmentName)}</span>` : ''}
          <span>${escapeHtml(thread.projectTitle)}</span>
        </div>
        <h2 id="drawer-title">${escapeHtml(thread.title)}</h2>
      </div>
      <div class="note-actions">
        <button type="button" class="btn-sm btn-open" data-action="open" data-target="desktop" data-thread-id="${escapeHtml(thread.threadId)}" ${envAttr}>Desktop ↗</button>
        ${webHref ? `<a class="btn-sm" href="${escapeHtml(webHref)}" target="_blank" rel="noopener noreferrer">Web ↗</a>` : ''}
        <button type="button" class="drawer-close" data-action="close-drawer" aria-label="Close">✕</button>
      </div>
    </div>

    <div class="drawer-body">
      ${thread.lastError ? `<div class="error-line">⚠ ${escapeHtml(thread.lastError)}</div>` : ''}
      ${thread.pendingRequests?.length ? `
        <div class="drawer-section">
          <h3>Pending Requests</h3>
          ${thread.pendingRequests.map((r) => `<div class="error-line">🔔 ${escapeHtml(r.kind)}: ${escapeHtml(r.title || 'Waiting for response')}</div>`).join('')}
        </div>
      ` : ''}

      <div class="meta-kv">
        ${showEnv ? `<div class="meta-kv-item"><span>Environment</span><strong>${escapeHtml(thread.environmentName)}</strong></div>` : ''}
        <div class="meta-kv-item"><span>Model</span><strong>${escapeHtml(thread.model || '—')}</strong></div>
        <div class="meta-kv-item"><span>Updated</span><strong>${escapeHtml(formatRelativeTime(thread.updatedAt))}</strong></div>
        <div class="meta-kv-item"><span>Branch</span><strong>${escapeHtml(thread.branch || '—')}</strong></div>
        <div class="meta-kv-item"><span>Worktree</span><strong>${escapeHtml(thread.worktreePath || '—')}</strong></div>
        <div class="meta-kv-item"><span>Mode</span><strong>${escapeHtml(`${thread.runtimeMode} · ${thread.interactionMode}`)}</strong></div>
        <div class="meta-kv-item"><span>Thread ID</span><strong class="mono">${escapeHtml(thread.threadId)}</strong></div>
      </div>

      ${(thread.issues?.length || thread.pullRequests?.length) ? `
        <div class="drawer-section">
          <h3>Linked PRs & Issues</h3>
          ${renderArtifactChips(thread)}
          ${(thread.pullRequests || []).map((pr) => `
            <div class="msg-item">
              <div class="msg-head">
                <span class="mono">${escapeHtml(pr.repository)} #${escapeHtml(pr.number)}</span>
                <span>${escapeHtml(pr.state)}${pr.isDraft ? ' · Draft' : ''}${pr.checksState ? ` · CI: ${escapeHtml(pr.checksState)}` : ''}</span>
              </div>
              <div class="msg-body">${escapeHtml(pr.title || pr.url)}</div>
              ${pr.additions !== null ? `<div class="time-tag" style="margin-top:4px;">+${pr.additions} / -${pr.deletions} across ${pr.changedFiles ?? '?'} files</div>` : ''}
            </div>
          `).join('')}
        </div>
      ` : ''}

      ${scheduledTasks?.length ? `
        <div class="drawer-section">
          <h3>Linked Schedule</h3>
          ${scheduledTasks.map((st) => `
            <div class="msg-item">
              <strong>🕒 ${escapeHtml(st.title)}</strong>
              <div class="time-tag">${escapeHtml(st.scheduleLabel)} · ${st.enabled ? 'Enabled' : 'Paused'} · Next: ${escapeHtml(formatRelativeTime(st.nextRunAt))}</div>
            </div>
          `).join('')}
        </div>
      ` : ''}

      ${thread.plan?.steps?.length ? `
        <div class="drawer-section">
          <h3>Plan Progress (${thread.plan.completed}/${thread.plan.total})</h3>
          <ul class="plan-checklist">
            ${thread.plan.steps.map((s) => `
              <li>
                <div>${stepIcon(s.status)}<span>${escapeHtml(s.text)}</span></div>
                ${s.durationMs ? `<span class="time-tag mono">${escapeHtml(formatDuration(s.durationMs))}</span>` : ''}
              </li>
            `).join('')}
          </ul>
        </div>
      ` : ''}

      ${subagents?.length ? `
        <div class="drawer-section">
          <h3>Subagents (${subagents.length})</h3>
          ${subagents.map((sa) => `
            <div class="msg-item">
              <div class="msg-head">
                <strong>🤖 ${escapeHtml(sa.title)}</strong>
                <span>${escapeHtml(sa.status)}${sa.durationMs ? ` · ${escapeHtml(formatDuration(sa.durationMs))}` : ''}</span>
              </div>
              ${sa.resultPreview ? `<div class="msg-body">${escapeHtml(sa.resultPreview)}</div>` : ''}
              ${sa.childThreadId ? `<div style="margin-top:6px;"><button type="button" class="btn-sm" data-action="inspect" data-thread-id="${escapeHtml(sa.childThreadId)}" ${envAttr}>Inspect Subagent</button></div>` : ''}
            </div>
          `).join('')}
        </div>
      ` : ''}

      ${runs?.length ? `
        <div class="drawer-section">
          <h3>Recent Turns (${runs.length})</h3>
          <div class="chip-row">
            ${runs.slice(0, 6).map((r) => `
              <span class="artifact-chip" title="${escapeHtml(r.startedAt || '')}">
                #${r.ordinal} ${escapeHtml(r.status)}${r.durationMs ? ` (${escapeHtml(formatDuration(r.durationMs))})` : ''}
              </span>
            `).join('')}
          </div>
        </div>
      ` : ''}

      <div class="drawer-section">
        <h3>Recent Messages (${messages?.length || 0})</h3>
        <div class="msg-timeline">
          ${(messages || []).map((m) => {
            const text = m.text.length > 1600 ? `${m.text.slice(0, 1600)}\n…[truncated in preview — open thread in T3 for full output]` : m.text;
            return `
              <div class="msg-item role-${escapeHtml(m.role)}">
                <div class="msg-head">
                  <span class="msg-role">${escapeHtml(m.role)}${m.streaming ? ' · streaming' : ''}</span>
                  <span>${escapeHtml(formatRelativeTime(m.updatedAt))}</span>
                </div>
                <div class="msg-body">${escapeHtml(text || '(empty)')}</div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    </div>
  `;
  if (animateEntrance) animateDrawerSections(content);
}

function openScheduledDrawer() {
  state.scheduledDrawerOpen = true;
  state.inspectedThreadId = null;
  state.mobileRailOpen = false;
  applyRailState();

  const inspDrawer = document.getElementById('inspector-drawer');
  inspDrawer.classList.remove('is-open');
  inspDrawer.setAttribute('aria-hidden', 'true');

  const backdrop = document.getElementById('drawer-backdrop');
  const schedDrawer = document.getElementById('scheduled-drawer');
  backdrop.classList.add('is-open');
  backdrop.setAttribute('aria-hidden', 'false');
  schedDrawer.classList.add('is-open');
  schedDrawer.setAttribute('aria-hidden', 'false');
  renderScheduledDrawer(true);
}

function renderScheduledDrawer(animateEntrance = false) {
  if (!state.scheduledDrawerOpen || !state.snapshot) return;
  const tasks = state.snapshot.scheduledTasks || [];
  const container = document.getElementById('scheduled-drawer-content');
  container.innerHTML = `
    <div class="drawer-header">
      <div>
        <div class="time-tag">Automated Workflows</div>
        <h2 id="scheduled-drawer-title">🕒 Scheduled Tasks (${tasks.length})</h2>
      </div>
      <button type="button" class="drawer-close" data-action="close-drawer">✕</button>
    </div>
    <div class="drawer-body">
      ${tasks.length === 0 ? '<div class="empty-state">No scheduled tasks found</div>' : tasks.map((st) => `
        <div class="sticky-note ${st.enabled ? 'note-working' : 'note-settled'}" style="min-height:auto;">
          <div class="note-top-section">
            <div class="note-header-row">
              <span class="status-pill ${st.enabled ? 'working' : 'settled'}">${st.enabled ? 'Active' : 'Paused'}</span>
              <span class="time-tag">${escapeHtml(st.scheduleLabel)}</span>
            </div>
            <div class="note-eyebrow">${hasMultipleEnvironments() && st.environmentName ? `<span class="env-badge ${st.isRemote ? 'is-remote' : 'is-local'}">${escapeHtml(st.environmentName)}</span>` : ''}<span>${escapeHtml(st.projectTitle)}</span></div>
            <h3 class="note-title" style="cursor:default;">${escapeHtml(st.title)}</h3>
          </div>
          <div class="note-bottom-section">
            <div class="note-meta-left" style="flex-wrap:wrap;">
              <span>Runs: ${st.runCount}</span>
              <span>·</span>
              <span>Last: ${escapeHtml(st.lastRunStatus)}${st.lastRunAt ? ` (${escapeHtml(formatRelativeTime(st.lastRunAt))})` : ''}</span>
              ${st.nextRunAt ? `<span>·</span><span>Next: ${escapeHtml(formatRelativeTime(st.nextRunAt))}</span>` : ''}
            </div>
            ${st.lastRunError ? `<div class="error-line">${escapeHtml(st.lastRunError)}</div>` : ''}
            ${st.threadId ? `
              <div class="note-footer">
                <span class="time-tag">Linked thread</span>
                <div class="note-actions">
                  <button type="button" class="btn-sm" data-action="inspect" data-thread-id="${escapeHtml(st.threadId)}" data-env-id="${escapeHtml(st.environmentId || '')}">Inspect</button>
                  <button type="button" class="btn-sm btn-open" data-action="open" data-thread-id="${escapeHtml(st.threadId)}" data-env-id="${escapeHtml(st.environmentId || '')}">Open ↗</button>
                </div>
              </div>
            ` : ''}
          </div>
        </div>
      `).join('')}
    </div>
  `;
  if (animateEntrance) animateDrawerSections(container);
}

function closeDrawers() {
  state.inspectedThreadId = null;
  state.inspectedEnvId = null;
  state.scheduledDrawerOpen = false;
  const backdrop = document.getElementById('drawer-backdrop');
  const inspDrawer = document.getElementById('inspector-drawer');
  const schedDrawer = document.getElementById('scheduled-drawer');
  backdrop.classList.remove('is-open');
  backdrop.setAttribute('aria-hidden', 'true');
  inspDrawer.classList.remove('is-open');
  inspDrawer.setAttribute('aria-hidden', 'true');
  schedDrawer.classList.remove('is-open');
  schedDrawer.setAttribute('aria-hidden', 'true');
}

function applyRailState() {
  const shell = document.getElementById('app-shell');
  shell.classList.toggle('rail-collapsed', state.railCollapsed);
  shell.classList.toggle('rail-open', state.mobileRailOpen);
  document.getElementById('rail-backdrop').classList.toggle('hidden', !state.mobileRailOpen);
}

function applyThemeAndPrefsToControls() {
  const systemPrefersDark = getSystemPrefersDark();
  const resolvedTheme = resolveTheme(state.theme, systemPrefersDark);
  document.documentElement.setAttribute('data-theme', resolvedTheme);
  document.documentElement.setAttribute('data-theme-mode', state.theme);

  const systemLabel = systemPrefersDark ? 'Dark' : 'Light';
  for (const btn of document.querySelectorAll('.theme-seg-btn[data-theme-choice]')) {
    const choice = btn.dataset.themeChoice;
    const isActive = choice === state.theme;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-checked', String(isActive));
    if (choice === 'auto') {
      const autoLabel = `Auto (System · ${systemLabel})`;
      btn.title = autoLabel;
      btn.setAttribute('aria-label', autoLabel);
    }
  }

  document.getElementById('open-target-select').value = state.openTarget;

  const alertBtn = document.getElementById('btn-alerts');
  alertBtn.classList.toggle('active', state.alertsEnabled);
  alertBtn.setAttribute('aria-pressed', String(state.alertsEnabled));
  document.getElementById('alerts-icon').textContent = state.alertsEnabled ? '🔔' : '🔕';

  for (const btn of document.querySelectorAll('.seg-btn[data-layout]')) {
    btn.classList.toggle('active', btn.dataset.layout === state.layout);
  }

  const isProjectLayout = state.layout === 'project';
  document.getElementById('project-layout-controls')?.classList.toggle('hidden', !isProjectLayout);
  document.getElementById('rail-project-options')?.classList.toggle('hidden', !isProjectLayout);

  for (const btn of document.querySelectorAll('[data-project-orientation]')) {
    const isActive = btn.dataset.projectOrientation === state.projectOrientation;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-checked', String(isActive));
  }

  const noWrap = !state.projectWrap;
  const noWrapTitle = state.projectOrientation === 'vertical'
    ? 'Do not wrap — single horizontal Kanban strip of project columns'
    : 'Do not wrap — one row per project, scroll right for older threads';
  const topNoWrapBtn = document.getElementById('btn-project-nowrap');
  if (topNoWrapBtn) {
    topNoWrapBtn.classList.toggle('active', noWrap);
    topNoWrapBtn.setAttribute('aria-pressed', String(noWrap));
    topNoWrapBtn.title = noWrapTitle;
  }
  const railNoWrapBtn = document.getElementById('toggle-project-nowrap');
  if (railNoWrapBtn) {
    railNoWrapBtn.classList.toggle('active', noWrap);
    railNoWrapBtn.setAttribute('aria-pressed', String(noWrap));
    railNoWrapBtn.title = noWrapTitle;
  }
  const orientSelect = document.getElementById('project-orientation-select');
  if (orientSelect) {
    orientSelect.value = state.projectOrientation;
  }

  applyRailState();
  syncSegmentedIndicator();
}

function setConnStatus(mode, label, title = null) {
  const pill = document.getElementById('conn-pill');
  pill.className = `conn-pill ${mode}`;
  if (title) pill.title = title;
  document.getElementById('conn-label').textContent = label;
}

function updateLiveConnectionPill(snap) {
  const offlineRemotes = (snap?.environments || []).filter((e) => !e.isLocal && e.status === 'offline');
  if (offlineRemotes.length > 0) {
    const names = offlineRemotes.map((e) => `${e.name}${e.error ? ` (${e.error})` : ''}`).join(', ');
    setConnStatus('connecting', `Live · ${offlineRemotes.length} offline`, `Offline remote(s): ${names}`);
  } else {
    setConnStatus('live', 'Live', 'Live SQLite projection stream');
  }
}

function connectStream() {
  let es = null;
  let reconnectTimer = null;

  const start = () => {
    setConnStatus('connecting', 'Connecting…');
    es = new EventSource('/api/stream');

    es.addEventListener('open', () => {
      updateLiveConnectionPill(state.snapshot);
    });

    es.addEventListener('snapshot', (evt) => {
      try {
        const nextSnap = JSON.parse(evt.data);
        const prevSnap = state.snapshot;
        state.snapshot = nextSnap;
        statusOrderTracker.sync(nextSnap.threads || []);
        updateLiveConnectionPill(nextSnap);
        renderBoard();
        if (prevSnap) detectTransitions(prevSnap, nextSnap);
        if (state.inspectedThreadId) refreshInspector();
        if (state.scheduledDrawerOpen) renderScheduledDrawer();
      } catch {
        // ignore malformed frame
      }
    });

    es.addEventListener('error', () => {
      setConnStatus('offline', 'Reconnecting…');
      es.close();
      if (!reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          start();
        }, 2000);
      }
    });
  };

  start();
}

function closeMobileRailIfNeeded() {
  if (window.innerWidth <= 960 && state.mobileRailOpen) {
    state.mobileRailOpen = false;
    applyRailState();
  }
}

function toggleRail() {
  if (window.innerWidth <= 960) {
    state.mobileRailOpen = !state.mobileRailOpen;
  } else {
    state.railCollapsed = !state.railCollapsed;
    savePrefs();
  }
  applyRailState();
}

function bindEvents() {
  document.addEventListener('click', (e) => {
    const target = e.target.closest('[data-action], [data-kpi], [data-env-filter], [data-project-id], [data-layout], [data-project-orientation], [data-theme-choice]');
    if (!target) return;

    if (target.dataset.action === 'open') {
      e.preventDefault();
      openThread(target.dataset.threadId, target.dataset.target || null, target.dataset.envId || null);
      return;
    }
    if (target.dataset.action === 'inspect') {
      e.preventDefault();
      openInspector(target.dataset.threadId, target.dataset.envId || null);
      return;
    }
    if (target.dataset.action === 'close-drawer') {
      closeDrawers();
      return;
    }
    if (target.dataset.action === 'dismiss-toast') {
      dismissToast(target.closest('.toast'));
      return;
    }
    if (target.dataset.action === 'toggle-settled-tray') {
      if (state.settledExpanded && !prefersReducedMotion()) {
        if (settledCollapsing) return;
        const tray = target.closest('.settled-tray');
        const body = tray?.querySelector('.settled-tray-body');
        if (body && body.animate) {
          settledCollapsing = true;
          target.setAttribute('aria-expanded', 'false');
          const h = body.scrollHeight;
          const anim = body.animate(
            [
              { height: `${h}px`, opacity: 1 },
              { height: '0px', opacity: 0 },
            ],
            { duration: 220, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' }
          );
          const finalize = () => {
            settledCollapsing = false;
            state.settledExpanded = false;
            savePrefs();
            renderBoard();
          };
          anim.onfinish = finalize;
          anim.oncancel = finalize;
          return;
        }
      }
      state.settledExpanded = !state.settledExpanded;
      if (state.settledExpanded) justExpandedSettled = true;
      savePrefs();
      renderBoard();
      return;
    }

    if (target.dataset.kpi) {
      const k = target.dataset.kpi;
      state.kpiFilter = k === 'active' || state.kpiFilter === k ? 'active' : k;
      closeMobileRailIfNeeded();
      renderBoard();
      return;
    }

    if (target.dataset.envFilter) {
      const nextEnv = target.dataset.envFilter;
      state.environmentId = nextEnv === 'all' || state.environmentId === nextEnv ? 'all' : nextEnv;
      if (state.environmentId !== 'all' && state.projectId !== 'all') {
        const selectedProj = state.snapshot?.projects?.find((p) => p.id === state.projectId);
        if (selectedProj && selectedProj.environmentId !== state.environmentId) {
          state.projectId = 'all';
        }
      }
      closeMobileRailIfNeeded();
      renderBoard();
      return;
    }

    if (target.dataset.projectId) {
      state.projectId = target.dataset.projectId;
      closeMobileRailIfNeeded();
      renderBoard();
      return;
    }

    if (target.dataset.layout) {
      state.layout = target.dataset.layout;
      savePrefs();
      applyThemeAndPrefsToControls();
      renderBoard();
      return;
    }

    if (target.dataset.projectOrientation) {
      const nextOrientation = normalizeProjectOrientation(target.dataset.projectOrientation);
      if (state.projectOrientation !== nextOrientation) {
        state.projectOrientation = nextOrientation;
        savePrefs();
        applyThemeAndPrefsToControls();
        renderBoard();
      }
      return;
    }

    if (target.dataset.themeChoice) {
      const nextTheme = normalizeThemePreference(target.dataset.themeChoice);
      if (state.theme !== nextTheme) {
        state.theme = nextTheme;
        savePrefs();
        applyThemeAndPrefsToControls();
      }
    }
  });

  document.getElementById('btn-toggle-rail').addEventListener('click', toggleRail);
  document.getElementById('rail-backdrop').addEventListener('click', () => {
    state.mobileRailOpen = false;
    applyRailState();
  });
  document.getElementById('drawer-backdrop').addEventListener('click', closeDrawers);
  document.getElementById('btn-scheduled').addEventListener('click', openScheduledDrawer);

  const searchInput = document.getElementById('search-input');
  const searchClear = document.getElementById('search-clear');
  searchInput.addEventListener('input', () => {
    state.search = searchInput.value.trim();
    searchClear.classList.toggle('hidden', state.search.length === 0);
    renderBoard();
  });
  searchClear.addEventListener('click', () => {
    searchInput.value = '';
    state.search = '';
    searchClear.classList.add('hidden');
    renderBoard();
    searchInput.focus();
  });

  document.getElementById('open-target-select').addEventListener('change', (e) => {
    state.openTarget = e.target.value;
    savePrefs();
  });

  const toggleProjectWrap = () => {
    state.projectWrap = !state.projectWrap;
    savePrefs();
    applyThemeAndPrefsToControls();
    renderBoard();
  };
  document.getElementById('btn-project-nowrap')?.addEventListener('click', toggleProjectWrap);
  document.getElementById('toggle-project-nowrap')?.addEventListener('click', toggleProjectWrap);
  document.getElementById('project-orientation-select')?.addEventListener('change', (e) => {
    const nextOrientation = normalizeProjectOrientation(e.target.value);
    if (state.projectOrientation !== nextOrientation) {
      state.projectOrientation = nextOrientation;
      savePrefs();
      applyThemeAndPrefsToControls();
      renderBoard();
    }
  });

  const projectOrientSegmented = document.getElementById('project-orient-segmented');
  projectOrientSegmented?.addEventListener('keydown', (e) => {
    const focusedChoice = e.target.closest?.('[data-project-orientation]')?.dataset.projectOrientation;
    const idx = Math.max(0, VALID_PROJECT_ORIENTATIONS.indexOf(focusedChoice ?? state.projectOrientation));
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % VALID_PROJECT_ORIENTATIONS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + VALID_PROJECT_ORIENTATIONS.length) % VALID_PROJECT_ORIENTATIONS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = VALID_PROJECT_ORIENTATIONS.length - 1;
    if (nextIdx === -1) return;

    e.preventDefault();
    const nextOrientation = VALID_PROJECT_ORIENTATIONS[nextIdx];
    state.projectOrientation = nextOrientation;
    savePrefs();
    applyThemeAndPrefsToControls();
    renderBoard();
    projectOrientSegmented.querySelector(`[data-project-orientation="${nextOrientation}"]`)?.focus();
  });

  const themeSegmented = document.getElementById('theme-segmented');
  themeSegmented?.addEventListener('keydown', (e) => {
    const focusedChoice = e.target.closest?.('[data-theme-choice]')?.dataset.themeChoice;
    const idx = Math.max(0, VALID_THEMES.indexOf(focusedChoice ?? state.theme));
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % VALID_THEMES.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + VALID_THEMES.length) % VALID_THEMES.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = VALID_THEMES.length - 1;
    if (nextIdx === -1) return;

    e.preventDefault();
    const nextTheme = VALID_THEMES[nextIdx];
    state.theme = nextTheme;
    savePrefs();
    applyThemeAndPrefsToControls();
    themeSegmented.querySelector(`[data-theme-choice="${nextTheme}"]`)?.focus();
  });

  const colorSchemeMql = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : null;
  if (colorSchemeMql) {
    const handleSystemThemeChange = () => {
      applyThemeAndPrefsToControls();
    };
    if (typeof colorSchemeMql.addEventListener === 'function') {
      colorSchemeMql.addEventListener('change', handleSystemThemeChange);
    } else if (typeof colorSchemeMql.addListener === 'function') {
      colorSchemeMql.addListener(handleSystemThemeChange);
    }
  }

  document.getElementById('btn-alerts').addEventListener('click', async () => {
    state.alertsEnabled = !state.alertsEnabled;
    if (state.alertsEnabled && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      try {
        await Notification.requestPermission();
      } catch {
        // ignore
      }
    }
    savePrefs();
    applyThemeAndPrefsToControls();
  });

  const bindToggle = (id, field) => {
    document.getElementById(id).addEventListener('click', () => {
      state[field] = !state[field];
      savePrefs();
      renderBoard();
    });
  };
  bindToggle('toggle-compact', 'compactNotes');
  bindToggle('toggle-settled', 'showSettled');
  bindToggle('toggle-subagents', 'showSubagents');
  bindToggle('toggle-archived', 'showArchived');

  document.getElementById('btn-reset-filters').addEventListener('click', () => {
    state.search = '';
    state.environmentId = 'all';
    state.projectId = 'all';
    state.kpiFilter = 'active';
    searchInput.value = '';
    searchClear.classList.add('hidden');
    renderBoard();
  });

  document.addEventListener('keydown', (e) => {
    const activeTag = document.activeElement?.tagName;
    const isTyping = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT';

    if (e.key === 'Escape') {
      if (state.inspectedThreadId || state.scheduledDrawerOpen) {
        closeDrawers();
        return;
      }
      if (state.mobileRailOpen) {
        state.mobileRailOpen = false;
        applyRailState();
        return;
      }
      if (state.search) {
        searchInput.value = '';
        state.search = '';
        searchClear.classList.add('hidden');
        renderBoard();
      }
      return;
    }

    if (isTyping || e.metaKey || e.ctrlKey || e.altKey) return;

    if (e.key === '/') {
      e.preventDefault();
      searchInput.focus();
    } else if (e.key === '[') {
      e.preventDefault();
      toggleRail();
    } else if (e.key === '1') {
      state.layout = 'wall';
      savePrefs();
      applyThemeAndPrefsToControls();
      renderBoard();
    } else if (e.key === '2') {
      state.layout = 'status';
      savePrefs();
      applyThemeAndPrefsToControls();
      renderBoard();
    } else if (e.key === '3') {
      state.layout = 'project';
      savePrefs();
      applyThemeAndPrefsToControls();
      renderBoard();
    }
  });

  const viewContainer = document.getElementById('view-container');
  const supportsHover = typeof window !== 'undefined' && window.matchMedia?.('(hover: hover)').matches;
  if (viewContainer && supportsHover) {
    let pointerRafId = null;
    let lastPointerEvent = null;

    viewContainer.addEventListener('pointermove', (e) => {
      if (prefersReducedMotion()) return;
      lastPointerEvent = e;
      if (pointerRafId !== null) return;
      pointerRafId = requestAnimationFrame(() => {
        pointerRafId = null;
        const evt = lastPointerEvent;
        if (!evt) return;
        const note = evt.target?.closest?.('.sticky-note');
        if (activePointerNote && activePointerNote !== note) {
          activePointerNote.classList.remove('is-pointer-active');
        }
        activePointerNote = note || null;
        if (!note) return;
        const rect = note.getBoundingClientRect();
        note.style.setProperty('--mx', `${(evt.clientX - rect.left).toFixed(1)}px`);
        note.style.setProperty('--my', `${(evt.clientY - rect.top).toFixed(1)}px`);
        note.classList.add('is-pointer-active');
      });
    }, { passive: true });

    viewContainer.addEventListener('pointerleave', () => {
      if (activePointerNote) {
        activePointerNote.classList.remove('is-pointer-active');
        activePointerNote = null;
      }
      lastPointerEvent = null;
    });
  }

  let resizeRafId = null;
  window.addEventListener('resize', () => {
    if (resizeRafId !== null) return;
    resizeRafId = requestAnimationFrame(() => {
      resizeRafId = null;
      syncSegmentedIndicator(true);
      syncRailIndicator(true);
    });
  });

  if (document.fonts?.ready) {
    document.fonts.ready.then(() => {
      syncSegmentedIndicator(true);
      syncRailIndicator(true);
    });
  }
}

function startLiveTickers() {
  setInterval(() => {
    const now = Date.now();
    for (const el of document.querySelectorAll('[data-elapsed-since]')) {
      const startMs = Date.parse(el.dataset.elapsedSince);
      if (Number.isFinite(startMs)) {
        el.textContent = formatDuration(now - startMs);
      }
    }
  }, 1000);

  setInterval(() => {
    for (const el of document.querySelectorAll('[data-rel-time]')) {
      const iso = el.dataset.relTime;
      if (iso) {
        el.textContent = formatRelativeTime(iso);
      }
    }
  }, 30000);
}

if (typeof document !== 'undefined') {
  loadPrefs();
  applyThemeAndPrefsToControls();
  bindEvents();
  startLiveTickers();
  connectStream();
}
