import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ACTIVE_RUN_STATUSES = new Set(['running', 'starting', 'preparing', 'queued', 'waiting']);
const WORKING_RUN_STATUSES = new Set(['running', 'starting', 'preparing', 'queued']);
const ACTIVE_SUBAGENT_STATUSES = new Set(['running', 'starting', 'preparing', 'queued', 'working']);
const ERROR_RUN_STATUSES = new Set(['failed', 'interrupted']);
const COMPLETED_STEP_STATUSES = new Set(['completed', 'done']);
const RUNNING_STEP_STATUSES = new Set(['running', 'in_progress']);

/**
 * Parse JSON safely without throwing on malformed payloads.
 * @param {string | null | undefined} raw
 * @param {any} fallback
 * @returns {any}
 */
export function safeJsonParse(raw, fallback = null) {
  if (typeof raw !== 'string' || raw.length === 0) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * Strip markdown image/link syntax in bounded linear time (avoids regex backtracking on unclosed links).
 * @param {string} str
 * @returns {string}
 */
function stripMarkdownLinks(str) {
  let out = '';
  const n = str.length;
  let i = 0;
  while (i < n) {
    const isImage = str[i] === '!' && str[i + 1] === '[';
    if (isImage || str[i] === '[') {
      const labelStart = isImage ? i + 2 : i + 1;
      const closeBracket = str.indexOf(']', labelStart);
      if (closeBracket !== -1 && str[closeBracket + 1] === '(') {
        const label = str.slice(labelStart, closeBracket);
        let depth = 1;
        let j = closeBracket + 2;
        const scanLimit = Math.min(n, closeBracket + 2050);
        while (j < scanLimit && depth > 0) {
          const ch = str[j];
          if (ch === '\n' || ch === '\r') break;
          if (ch === '(') depth += 1;
          else if (ch === ')') depth -= 1;
          j += 1;
        }
        if (depth === 0 && (isImage || label.length > 0)) {
          out += label;
          i = j;
          continue;
        }
      }
    }
    out += str[i];
    i += 1;
  }
  return out;
}

/**
 * Strip markdown syntax into a clean single/two-line preview.
 * @param {string | null | undefined} text
 * @param {number} maxLen
 * @returns {string}
 */
export function stripMarkdownPreview(text, maxLen = 220) {
  if (typeof text !== 'string' || !text.trim()) return '';
  let out = text
    // Replace fenced code blocks with a concise tag
    .replace(/```[\s\S]*?```/g, ' [code] ');
  out = stripMarkdownLinks(out)
    // Remove inline code backticks while keeping content
    .replace(/`([^`]*)`/g, '$1')
    // Remove headings, blockquotes, list markers, emphasis, and HTML tags
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/(\*\*|__|\*|_|~~)/g, '')
    .replace(/<[^>]+>/g, ' ')
    // Collapse whitespace
    .replace(/\s+/g, ' ')
    .trim();

  if (out.length > maxLen) {
    out = `${out.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
  }
  return out;
}

/**
 * Summarize a plan row into step counts and the current step text.
 * @param {object | null | undefined} planRow
 * @param {{ isWorking?: boolean }} [opts]
 * @returns {object | null}
 */
export function parsePlanSummary(planRow, opts = {}) {
  if (!planRow) return null;
  const payload = typeof planRow.payload === 'object' && planRow.payload !== null
    ? planRow.payload
    : safeJsonParse(planRow.payload_json, {});
  const rawSteps = Array.isArray(payload?.steps) ? payload.steps : [];
  if (rawSteps.length === 0) return null;

  let completed = 0;
  let inProgress = 0;
  let failed = 0;
  let runningStepText = null;
  let pendingStepText = null;

  const steps = rawSteps.map((s) => {
    const status = String(s?.status || 'pending').toLowerCase();
    const text = String(s?.text || '').trim();
    if (COMPLETED_STEP_STATUSES.has(status)) {
      completed += 1;
    } else if (RUNNING_STEP_STATUSES.has(status)) {
      inProgress += 1;
      if (!runningStepText && text) runningStepText = text;
    } else if (status === 'failed' || status === 'error') {
      failed += 1;
    } else if (!pendingStepText && text) {
      pendingStepText = text;
    }
    return {
      id: s?.id || null,
      text,
      status,
      durationMs: typeof s?.durationMs === 'number' ? s.durationMs : null,
    };
  });

  const total = steps.length;
  const planStatus = String(planRow.status || payload?.status || '').toLowerCase();
  const currentStepText = opts.isWorking
    ? (runningStepText || pendingStepText || null)
    : runningStepText;

  return {
    planId: planRow.plan_id || payload?.id || null,
    runId: planRow.run_id || payload?.runId || null,
    kind: planRow.kind || payload?.kind || 'todo_list',
    status: planStatus || (completed === total ? 'completed' : 'active'),
    completed,
    inProgress,
    failed,
    total,
    percent: total > 0 ? Math.round((completed / total) * 100) : 0,
    currentStepText,
    steps,
  };
}

/**
 * Produce a concise human-readable model label for compact cards.
 * @param {string | null | undefined} model
 * @returns {string}
 */
export function formatModelShort(model) {
  if (!model || typeof model !== 'string') return '';
  const cleaned = model
    .trim()
    .replace(/^[^/]+\//, '')
    .replace(/-(?:\d{8}|latest|preview)$/i, '');
  if (!cleaned) return '';

  const upperTokens = new Set(['gpt', 'ai', 'llm', 'oss', 'vl']);
  return cleaned
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase();
      if (lower === 'orchestrator') return 'Orch';
      if (upperTokens.has(lower)) return lower.toUpperCase();
      if (/^[a-z]\d[\da-z.]*$/i.test(part)) return part.toUpperCase();
      if (/^\d/.test(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');
}

/**
 * Format schedule JSON into a human-friendly short string.
 * @param {string | null | undefined} scheduleJson
 * @returns {string}
 */
export function formatScheduleLabel(scheduleJson) {
  const sched = safeJsonParse(scheduleJson, null);
  if (!sched || typeof sched !== 'object') return 'Scheduled';
  if (sched.type === 'interval' && typeof sched.everyMs === 'number') {
    const mins = Math.round(sched.everyMs / 60000);
    if (mins < 60) return `Every ${mins}m`;
    const hrs = Math.round((mins / 60) * 10) / 10;
    return `Every ${hrs}h`;
  }
  if (sched.type === 'fixed_time' && sched.timeOfDay) {
    const days = Array.isArray(sched.weekdays) ? sched.weekdays : [];
    const dayStr = days.length === 5 && days.join(',') === '1,2,3,4,5'
      ? 'Weekdays'
      : days.length === 7 || days.length === 0
        ? 'Daily'
        : `${days.length}d/wk`;
    return `${dayStr} @ ${sched.timeOfDay}`;
  }
  if (sched.cron) return String(sched.cron);
  return String(sched.type || 'Scheduled');
}

/**
 * Classify a thread into one of: 'archived' | 'attention' | 'working' | 'settled' | 'done'.
 * Pure function exported for deterministic unit testing.
 *
 * @param {object} input
 * @returns {object}
 */
export function classifyThread({
  archivedAt = null,
  settledAt = null,
  settledOverride = null,
  snoozedUntil = null,
  lastVisitedAt = null,
  lastSnoozeWakeAt = null,
  latestRun = null,
  runningRun = null,
  queuedCount = 0,
  pendingRequests = [],
  activeSubagentCount = 0,
  hasStreamingMessage = false,
  latestAssistantUpdatedAt = null,
  nowMs = Date.now(),
}) {
  const isArchived = Boolean(archivedAt);
  const isSettled = Boolean(settledAt) || settledOverride === 'settled';
  const snoozeMs = snoozedUntil ? Date.parse(snoozedUntil) : NaN;
  const isSnoozed = Number.isFinite(snoozeMs) && snoozeMs > nowMs;
  const hasPendingRequest = Array.isArray(pendingRequests) && pendingRequests.length > 0;
  const hasActiveSubagent = activeSubagentCount > 0;
  const isWaiting = runningRun?.status === 'waiting' || hasPendingRequest;
  const isWorkingRun = Boolean(runningRun && WORKING_RUN_STATUSES.has(runningRun.status));
  const latestStatus = latestRun?.status || null;
  const isError =
    !isSettled &&
    !isArchived &&
    !isSnoozed &&
    !isWorkingRun &&
    !isWaiting &&
    Boolean(latestStatus && ERROR_RUN_STATUSES.has(latestStatus));

  let bucket = 'done';
  let statusLabel = 'Idle';
  let attentionReason = null;

  if (isArchived) {
    bucket = 'archived';
    statusLabel = 'Archived';
  } else if (isWaiting) {
    bucket = 'attention';
    const firstKind = hasPendingRequest ? String(pendingRequests[0]?.kind || 'input') : 'waiting';
    attentionReason = firstKind;
    if (hasPendingRequest) {
      statusLabel = firstKind.includes('approval') || firstKind.includes('permission')
        ? 'Needs Approval'
        : 'Needs Input';
    } else {
      statusLabel = 'Waiting';
    }
  } else if (isWorkingRun || hasActiveSubagent || hasStreamingMessage) {
    bucket = 'working';
    if (runningRun?.status === 'running') {
      statusLabel = 'Running';
    } else if (runningRun?.status === 'starting' || runningRun?.status === 'preparing') {
      statusLabel = runningRun.status === 'starting' ? 'Starting' : 'Preparing';
    } else if (runningRun?.status === 'queued') {
      statusLabel = queuedCount > 1 ? `Queued (${queuedCount})` : 'Queued';
    } else if (hasActiveSubagent) {
      statusLabel = `Subagents (${activeSubagentCount})`;
    } else {
      statusLabel = 'Streaming';
    }
  } else if (isError) {
    bucket = 'attention';
    attentionReason = latestStatus;
    statusLabel = latestStatus === 'failed' ? 'Failed' : 'Interrupted';
  } else if (isSnoozed) {
    bucket = 'settled';
    statusLabel = 'Snoozed';
  } else if (isSettled) {
    bucket = 'settled';
    statusLabel = 'Settled';
  } else {
    bucket = 'done';
    if (latestStatus === 'cancelled') statusLabel = 'Cancelled';
    else if (latestStatus === 'rolled_back') statusLabel = 'Rolled Back';
    else if (latestStatus && latestStatus !== 'completed') {
      statusLabel = latestStatus.charAt(0).toUpperCase() + latestStatus.slice(1);
    }
  }

  const activityTimestamps = [latestRun?.completedAt, latestAssistantUpdatedAt, lastSnoozeWakeAt]
    .map((ts) => (ts ? Date.parse(ts) : NaN))
    .filter((ms) => Number.isFinite(ms));
  const latestActivityMs = activityTimestamps.length > 0 ? Math.max(...activityTimestamps) : NaN;
  const lastVisitedMs = lastVisitedAt ? Date.parse(lastVisitedAt) : NaN;

  const isUnread =
    !isArchived &&
    !isSettled &&
    bucket !== 'working' &&
    Number.isFinite(latestActivityMs) &&
    (!Number.isFinite(lastVisitedMs) || latestActivityMs > lastVisitedMs);

  if (bucket === 'done' && (latestStatus === 'completed' || !latestStatus)) {
    if (latestStatus === 'completed') {
      statusLabel = isUnread ? 'Done · Unread' : 'Done · Read';
    } else {
      statusLabel = 'Idle';
    }
  }

  let visualStatus = bucket;
  if (bucket === 'done') {
    visualStatus = isUnread ? 'done-unread' : 'done-read';
  }

  return {
    bucket,
    visualStatus,
    statusLabel,
    attentionReason,
    isArchived,
    isSettled,
    isSnoozed,
    isUnread,
    isError,
    isWaiting,
  };
}

function pickFirstIso(...vals) {
  for (const v of vals) {
    if (typeof v === 'string' && Number.isFinite(Date.parse(v))) return v;
  }
  return null;
}

function pickLatestIso(...vals) {
  let best = null;
  let bestMs = -Infinity;
  for (const v of vals) {
    const ms = typeof v === 'string' ? Date.parse(v) : NaN;
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      best = v;
    }
  }
  return best;
}

function pickEarliestIso(...vals) {
  let best = null;
  let bestMs = Infinity;
  for (const v of vals) {
    const ms = typeof v === 'string' ? Date.parse(v) : NaN;
    if (Number.isFinite(ms) && ms < bestMs) {
      bestMs = ms;
      best = v;
    }
  }
  return best;
}

/**
 * Derive a deterministic status-entry timestamp (never using thread updated_at)
 * so sticky note order stays stable across message/token updates.
 *
 * @param {object} input
 * @returns {string | null}
 */
export function computeStatusChangedAt({
  visualStatus = 'done-read',
  pendingRequests = [],
  runningRun = null,
  latestRun = null,
  activeSubagents = [],
  latestAssistantCreatedAt = null,
  lastSnoozeWakeAt = null,
  lastVisitedAt = null,
  settledAt = null,
  archivedAt = null,
  createdAt = null,
}) {
  if (visualStatus === 'attention') {
    return pickFirstIso(
      pendingRequests?.[0]?.createdAt,
      runningRun?.status === 'waiting' ? runningRun.startedAt : null,
      latestRun?.completedAt,
      runningRun?.startedAt,
      createdAt
    );
  }
  if (visualStatus === 'working') {
    const earliestSubagent = pickEarliestIso(...(activeSubagents || []).map((s) => s?.startedAt));
    return pickFirstIso(runningRun?.startedAt, earliestSubagent, latestAssistantCreatedAt, createdAt);
  }
  if (visualStatus === 'done-unread') {
    return pickFirstIso(pickLatestIso(latestRun?.completedAt, lastSnoozeWakeAt), latestAssistantCreatedAt, createdAt);
  }
  if (visualStatus === 'done-read') {
    return pickFirstIso(lastVisitedAt, latestRun?.completedAt, createdAt);
  }
  if (visualStatus === 'settled') {
    return pickFirstIso(settledAt, latestRun?.completedAt, createdAt);
  }
  if (visualStatus === 'archived') {
    return pickFirstIso(archivedAt, createdAt);
  }
  return pickFirstIso(createdAt);
}

function normalizePullRequests(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList.map((pr) => {
    const snap = pr?.snapshot && typeof pr.snapshot === 'object' ? pr.snapshot : {};
    const repo = String(pr?.repository || '');
    const shortRepo = repo.includes('/') ? repo.split('/').pop() : repo;
    return {
      host: pr?.host || '',
      repository: repo,
      shortRepo,
      number: pr?.number ?? null,
      url: pr?.url || '',
      source: pr?.source || '',
      state: snap.state || pr?.state || 'open',
      isDraft: Boolean(snap.isDraft),
      title: snap.title || '',
      headBranch: snap.headBranch || '',
      baseBranch: snap.baseBranch || '',
      checksState: snap.checksState || null,
      mergeability: snap.mergeability || null,
      additions: typeof snap.additions === 'number' ? snap.additions : null,
      deletions: typeof snap.deletions === 'number' ? snap.deletions : null,
      changedFiles: typeof snap.changedFiles === 'number' ? snap.changedFiles : null,
    };
  });
}

function normalizeIssues(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList.map((iss) => ({
    tracker: iss?.tracker || 'linear',
    key: iss?.displayKey || iss?.key || '',
    title: iss?.title || '',
    url: iss?.url || '',
  })).filter((i) => i.key || i.url);
}

function computeDurationMs(startedAt, completedAt) {
  if (!startedAt || !completedAt) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(completedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return end - start;
}

function normalizeRunRow(row) {
  const payload = safeJsonParse(row.payload_json, {});
  const startedAt = payload?.startedAt || row.requested_at || null;
  const completedAt = row.completed_at || payload?.completedAt || null;
  const model = payload?.modelSelection?.model || null;
  const error = payload?.error?.message || payload?.errorMessage || (typeof payload?.error === 'string' ? payload.error : null);
  return {
    runId: row.run_id,
    threadId: row.thread_id,
    ordinal: row.ordinal,
    provider: row.provider_instance_id || row.provider,
    status: row.status,
    requestedAt: row.requested_at,
    startedAt,
    completedAt,
    durationMs: computeDurationMs(startedAt, completedAt),
    model,
    error,
    userMessageId: payload?.userMessageId || null,
  };
}

/**
 * Create a strictly read-only T3 Code SQLite store.
 * @param {object} [options]
 */
export function createT3Store(options = {}) {
  const t3Home = options.t3Home || process.env.T3_HOME || path.join(os.homedir(), '.t3');
  const dbPath = options.dbPath || process.env.T3_DB_PATH || path.join(t3Home, 'userdata', 'statev2.sqlite');
  const envIdPath = options.envIdPath || path.join(t3Home, 'userdata', 'environment-id');
  const runtimeJsonPath = options.runtimeJsonPath || path.join(t3Home, 'userdata', 'server-runtime.json');
  const settingsJsonPath = options.settingsJsonPath || path.join(t3Home, 'userdata', 'settings.json');
  const explicitEnvName = options.environmentName || process.env.T3_ENV_NAME || null;
  const reopenOnWalChange = options.reopenOnWalChange ?? (process.env.T3_REOPEN_ON_WAL_CHANGE === '1');

  let db = null;
  let lastStatSig = null;

  function readDbStatSig() {
    try {
      const dbStat = fs.statSync(dbPath);
      let walPart = '';
      try {
        const walStat = fs.statSync(`${dbPath}-wal`);
        walPart = `${walStat.mtimeMs}:${walStat.size}`;
      } catch {
        // -wal file may be absent after a checkpoint
      }
      return `${dbStat.mtimeMs}:${dbStat.size}|${walPart}`;
    } catch {
      return null;
    }
  }

  function openDb() {
    if (db) return db;
    if (!fs.existsSync(dbPath)) {
      throw Object.assign(
        new Error(
          `T3 Code database not found at ${dbPath}. Set T3_HOME or T3_DB_PATH to your T3 Code userdata directory.`
        ),
        { statusCode: 503 }
      );
    }
    const instance = new DatabaseSync(dbPath, { readOnly: true });
    instance.exec('PRAGMA busy_timeout = 1500;');
    instance.exec('PRAGMA query_only = ON;');
    instance.exec('PRAGMA temp_store = MEMORY;');
    if (reopenOnWalChange) {
      lastStatSig = readDbStatSig();
    }
    db = instance;
    return db;
  }

  function close() {
    lastStatSig = null;
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close errors
      }
      db = null;
    }
  }

  function withRetry(fn) {
    if (reopenOnWalChange) {
      const sig = readDbStatSig();
      if (db && sig && sig !== lastStatSig) {
        close();
      }
    }
    try {
      return fn(openDb());
    } catch (err) {
      const msg = String(err?.message || err);
      if (
        msg.includes('SQLITE_BUSY') ||
        msg.includes('SQLITE_IOERR') ||
        msg.includes('SQLITE_LOCKED') ||
        msg.includes('SQLITE_PROTOCOL') ||
        msg.includes('SQLITE_CORRUPT') ||
        msg.includes('database') ||
        msg.includes('SQLITE_CANTOPEN') ||
        msg.includes('readonly')
      ) {
        close();
        return fn(openDb());
      }
      throw err;
    }
  }

  function readRuntimeConfig() {
    let environmentId = 'local';
    try {
      const raw = fs.readFileSync(envIdPath, 'utf8').trim();
      if (raw) environmentId = raw;
    } catch {
      // ignore missing file
    }

    let environmentName = typeof explicitEnvName === 'string' && explicitEnvName.trim() ? explicitEnvName.trim() : null;
    if (!environmentName) {
      try {
        const rawSettings = fs.readFileSync(settingsJsonPath, 'utf8');
        const parsedSettings = safeJsonParse(rawSettings, null);
        if (typeof parsedSettings?.environmentName === 'string' && parsedSettings.environmentName.trim()) {
          environmentName = parsedSettings.environmentName.trim();
        }
      } catch {
        // ignore missing file
      }
    }
    if (!environmentName) {
      environmentName = 'Local';
    }

    let localOrigin = 'http://127.0.0.1:3773';
    try {
      const raw = fs.readFileSync(runtimeJsonPath, 'utf8');
      const parsed = safeJsonParse(raw, null);
      if (parsed?.origin && typeof parsed.origin === 'string') {
        localOrigin = parsed.origin.replace(/\/+$/, '');
      }
    } catch {
      // ignore missing file
    }

    return { environmentId, environmentName, localOrigin };
  }

  function getFingerprint() {
    return withRetry((conn) => {
      const meta = conn
        .prepare(
          "SELECT last_sequence, updated_at FROM orchestration_v2_projection_metadata WHERE projection_name = 'thread-projections'"
        )
        .get();
      const sched = conn
        .prepare("SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS m FROM scheduled_tasks")
        .get();
      const proj = conn
        .prepare("SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS m FROM projection_projects")
        .get();
      return `${meta?.last_sequence ?? 0}|${meta?.updated_at ?? ''}|${sched?.c ?? 0}|${sched?.m ?? ''}|${proj?.c ?? 0}|${proj?.m ?? ''}`;
    });
  }

  function hasThread(threadId) {
    if (typeof threadId !== 'string' || threadId.length === 0) return false;
    return withRetry((conn) => {
      const row = conn
        .prepare('SELECT 1 AS ok FROM orchestration_v2_projection_threads WHERE thread_id = ? AND deleted_at IS NULL LIMIT 1')
        .get(threadId);
      return Boolean(row?.ok);
    });
  }

  function buildBoardData(conn) {
    const { environmentId, environmentName, localOrigin } = readRuntimeConfig();
    const nowMs = Date.now();

    const projectRows = conn
      .prepare(
        `SELECT project_id, title, workspace_root, pinned_at, archived_at, updated_at
         FROM projection_projects
         WHERE deleted_at IS NULL
         ORDER BY updated_at DESC`
      )
      .all();

    const projectsMap = new Map();
    for (const p of projectRows) {
      projectsMap.set(p.project_id, {
        id: p.project_id,
        title: p.title,
        workspaceRoot: p.workspace_root,
        pinnedAt: p.pinned_at || null,
        archivedAt: p.archived_at || null,
        updatedAt: p.updated_at,
        environmentId,
        environmentName,
        isRemote: false,
        counts: { attention: 0, working: 0, done: 0, doneUnread: 0, doneRead: 0, settled: 0, archived: 0, total: 0 },
      });
    }

    const threadRows = conn
      .prepare(
        `SELECT thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
                created_at, updated_at, archived_at, payload_json, provider_instance_id
         FROM orchestration_v2_projection_threads
         WHERE deleted_at IS NULL
         ORDER BY updated_at DESC`
      )
      .all();

    // Group runs by thread_id (ordered newest ordinal first)
    const runRows = conn
      .prepare(
        `SELECT run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json, provider_instance_id
         FROM orchestration_v2_projection_runs
         ORDER BY thread_id, ordinal DESC`
      )
      .all();

    const runsByThread = new Map();
    for (const r of runRows) {
      let list = runsByThread.get(r.thread_id);
      if (!list) {
        list = [];
        runsByThread.set(r.thread_id, list);
      }
      list.push(normalizeRunRow(r));
    }

    // Pending runtime requests
    const pendingReqRows = conn
      .prepare(
        `SELECT runtime_request_id, thread_id, kind, status, created_at, payload_json
         FROM orchestration_v2_projection_runtime_requests
         WHERE status = 'pending'
         ORDER BY created_at ASC`
      )
      .all();

    const pendingReqsByThread = new Map();
    for (const req of pendingReqRows) {
      const payload = safeJsonParse(req.payload_json, {});
      let list = pendingReqsByThread.get(req.thread_id);
      if (!list) {
        list = [];
        pendingReqsByThread.set(req.thread_id, list);
      }
      list.push({
        runtimeRequestId: req.runtime_request_id,
        kind: req.kind,
        status: req.status,
        createdAt: req.created_at,
        title: payload?.title || payload?.message || payload?.question || null,
      });
    }

    // Subagents grouped by parent thread_id
    const subagentRows = conn
      .prepare(
        `SELECT subagent_id, thread_id, run_id, child_thread_id, status, started_at, completed_at, updated_at, payload_json, driver, provider_instance_id
         FROM orchestration_v2_projection_subagents
         ORDER BY started_at DESC`
      )
      .all();

    const subagentsByThread = new Map();
    for (const s of subagentRows) {
      const payload = safeJsonParse(s.payload_json, {});
      const status = String(s.status || '').toLowerCase();
      const isActive = ACTIVE_SUBAGENT_STATUSES.has(status);
      const item = {
        subagentId: s.subagent_id,
        threadId: s.thread_id,
        runId: s.run_id || null,
        childThreadId: s.child_thread_id || null,
        title: payload?.title || 'Subagent',
        status,
        isActive,
        model: payload?.model || null,
        driver: s.driver || s.provider_instance_id || null,
        startedAt: s.started_at || null,
        completedAt: s.completed_at || null,
        updatedAt: s.updated_at || null,
        resultPreview: stripMarkdownPreview(payload?.result || '', 140),
      };
      let list = subagentsByThread.get(s.thread_id);
      if (!list) {
        list = [];
        subagentsByThread.set(s.thread_id, list);
      }
      list.push(item);
    }

    // Plans grouped by (thread_id + run_id) and latest per thread
    const planRows = conn
      .prepare(
        `SELECT plan_id, thread_id, run_id, kind, status, payload_json
         FROM orchestration_v2_projection_plans
         ORDER BY rowid DESC`
      )
      .all();

    const planByThreadRun = new Map();
    const latestPlanByThread = new Map();
    for (const p of planRows) {
      if (p.run_id && !planByThreadRun.has(`${p.thread_id}|${p.run_id}`)) {
        planByThreadRun.set(`${p.thread_id}|${p.run_id}`, p);
      }
      if (!latestPlanByThread.has(p.thread_id)) {
        latestPlanByThread.set(p.thread_id, p);
      }
    }

    // Latest assistant & user message per thread using window function
    const latestMsgRows = conn
      .prepare(
        `WITH ranked AS (
           SELECT thread_id, role, streaming, created_at, updated_at, payload_json,
                  ROW_NUMBER() OVER (PARTITION BY thread_id, role ORDER BY updated_at DESC, message_id DESC) AS rn
           FROM orchestration_v2_projection_messages
           WHERE role IN ('assistant', 'user')
         )
         SELECT thread_id, role, streaming, created_at, updated_at, payload_json
         FROM ranked
         WHERE rn = 1`
      )
      .all();

    const latestMsgByThread = new Map();
    for (const m of latestMsgRows) {
      const payload = safeJsonParse(m.payload_json, {});
      let entry = latestMsgByThread.get(m.thread_id);
      if (!entry) {
        entry = {};
        latestMsgByThread.set(m.thread_id, entry);
      }
      entry[m.role] = {
        text: typeof payload?.text === 'string' ? payload.text : '',
        streaming: m.streaming === 1 || payload?.streaming === true,
        createdAt: m.created_at,
        updatedAt: m.updated_at,
      };
    }

    // Pull requests fallback table (if any rows exist outside payload_json)
    const prTableRows = conn
      .prepare('SELECT thread_id, host, repository, number, url, source, snapshot_json FROM projection_thread_pull_requests')
      .all();
    const fallbackPrsByThread = new Map();
    for (const pr of prTableRows) {
      const snap = safeJsonParse(pr.snapshot_json, {});
      const list = fallbackPrsByThread.get(pr.thread_id) || [];
      list.push({ host: pr.host, repository: pr.repository, number: pr.number, url: pr.url, source: pr.source, snapshot: snap });
      fallbackPrsByThread.set(pr.thread_id, list);
    }

    // Scheduled tasks (never select webhook_token / webhook_secret)
    const scheduledRows = conn
      .prepare(
        `SELECT task_id, title, enabled, schedule_json, project_id, thread_id,
                next_run_at, last_run_at, last_run_status, last_run_error, run_count, updated_at
         FROM scheduled_tasks
         ORDER BY enabled DESC, next_run_at ASC, updated_at DESC`
      )
      .all();

    const scheduledThreadIds = new Set();
    const scheduledTasks = scheduledRows.map((st) => {
      if (st.thread_id) scheduledThreadIds.add(st.thread_id);
      const proj = projectsMap.get(st.project_id);
      return {
        taskId: st.task_id,
        title: st.title,
        enabled: st.enabled === 1,
        scheduleLabel: formatScheduleLabel(st.schedule_json),
        projectId: st.project_id,
        projectTitle: proj?.title || 'Unknown Project',
        threadId: st.thread_id || null,
        environmentId,
        environmentName,
        isRemote: false,
        nextRunAt: st.next_run_at || null,
        lastRunAt: st.last_run_at || null,
        lastRunStatus: st.last_run_status || 'never',
        lastRunError: st.last_run_error || null,
        runCount: st.run_count ?? 0,
        updatedAt: st.updated_at,
        desktopUrl: st.thread_id ? `t3code://threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(st.thread_id)}` : null,
      };
    });

    const threads = [];
    const stats = {
      attention: 0,
      working: 0,
      done: 0,
      doneUnread: 0,
      doneRead: 0,
      unreadDone: 0,
      settled: 0,
      snoozed: 0,
      archived: 0,
      totalTopLevel: 0,
      totalSubagents: 0,
      activeSubagents: 0,
      enabledScheduledTasks: scheduledTasks.filter((s) => s.enabled).length,
      totalScheduledTasks: scheduledTasks.length,
    };

    for (const row of threadRows) {
      const payload = safeJsonParse(row.payload_json, {});
      const lineage = payload?.lineage && typeof payload.lineage === 'object' ? payload.lineage : {};
      const parentThreadId = lineage?.parentThreadId || null;
      const relationshipToParent = lineage?.relationshipToParent || null;
      const isSubagent =
        Boolean(parentThreadId && relationshipToParent === 'subagent') ||
        row.thread_id.startsWith('thread:subagent:') ||
        row.thread_id.startsWith('thread:delegated-task:');

      const runs = runsByThread.get(row.thread_id) || [];
      const latestRun = runs[0] || null;
      const activeRuns = runs.filter((r) => ACTIVE_RUN_STATUSES.has(r.status));
      const runningRun =
        activeRuns.find((r) => r.status !== 'queued') ||
        activeRuns[0] ||
        null;
      const queuedCount = activeRuns.filter((r) => r.status === 'queued').length;

      const pendingRequests = pendingReqsByThread.get(row.thread_id) || [];
      const subagents = subagentsByThread.get(row.thread_id) || [];
      const activeSubagents = subagents.filter((s) => s.isActive);
      const activeSubagentCount = activeSubagents.length;
      const msgs = latestMsgByThread.get(row.thread_id) || {};
      const latestAssistant = msgs.assistant || null;
      const latestUser = msgs.user || null;
      const hasStreamingMessage = Boolean(latestAssistant?.streaming);

      const lastVisitedAt = payload?.lastVisitedAt || null;
      const settledAt = payload?.settledAt || null;
      const settledOverride = payload?.settledOverride || null;
      const snoozedUntil = payload?.snoozedUntil || null;
      const archivedAt = row.archived_at || payload?.archivedAt || null;

      const classification = classifyThread({
        archivedAt,
        settledAt,
        settledOverride,
        snoozedUntil,
        lastVisitedAt,
        lastSnoozeWakeAt: payload?.lastSnoozeWakeAt || null,
        latestRun,
        runningRun,
        queuedCount,
        pendingRequests,
        activeSubagentCount,
        hasStreamingMessage,
        latestAssistantUpdatedAt: latestAssistant?.updatedAt || null,
        nowMs,
      });

      const targetRunId = runningRun?.runId || latestRun?.runId || null;
      const matchedPlanRow =
        (targetRunId && planByThreadRun.get(`${row.thread_id}|${targetRunId}`)) ||
        (classification.bucket === 'working' ? latestPlanByThread.get(row.thread_id) : null) ||
        latestPlanByThread.get(row.thread_id) ||
        null;

      const plan = parsePlanSummary(matchedPlanRow, { isWorking: classification.bucket === 'working' });

      const rawPrs = Array.isArray(payload?.pullRequests) && payload.pullRequests.length > 0
        ? payload.pullRequests
        : (fallbackPrsByThread.get(row.thread_id) || []);
      const pullRequests = normalizePullRequests(rawPrs);
      const issues = normalizeIssues(payload?.issues);

      const proj = projectsMap.get(row.project_id);
      const model =
        runningRun?.model ||
        latestRun?.model ||
        payload?.modelSelection?.model ||
        null;
      const provider =
        runningRun?.provider ||
        latestRun?.provider ||
        row.provider_instance_id ||
        payload?.providerInstanceId ||
        row.default_provider ||
        null;

      const activeStartedAt =
        runningRun?.startedAt ||
        (activeSubagentCount > 0 ? activeSubagents[0]?.startedAt : null) ||
        null;

      const statusChangedAt = computeStatusChangedAt({
        visualStatus: classification.visualStatus,
        pendingRequests,
        runningRun,
        latestRun,
        activeSubagents,
        latestAssistantCreatedAt: latestAssistant?.createdAt || null,
        lastSnoozeWakeAt: payload?.lastSnoozeWakeAt || null,
        lastVisitedAt,
        settledAt,
        archivedAt,
        createdAt: row.created_at,
      });

      const encEnv = encodeURIComponent(environmentId);
      const encTid = encodeURIComponent(row.thread_id);

      const isScheduled =
        scheduledThreadIds.has(row.thread_id) ||
        Boolean(latestRun?.userMessageId && String(latestRun.userMessageId).startsWith('scheduled-task-message:'));

      const threadObj = {
        threadId: row.thread_id,
        environmentId,
        environmentName,
        isRemote: false,
        projectId: row.project_id,
        projectTitle: proj?.title || 'Unknown Project',
        title: row.title || payload?.title || 'Untitled Thread',
        bucket: classification.bucket,
        visualStatus: classification.visualStatus,
        statusLabel: classification.statusLabel,
        attentionReason: classification.attentionReason,
        runStatus: latestRun?.status || 'idle',
        activeRunStatus: runningRun?.status || null,
        queuedCount,
        runCount: latestRun?.ordinal || runs.length,
        isSubagent,
        parentThreadId,
        relationshipToParent,
        rootThreadId: lineage?.rootThreadId || row.thread_id,
        isPinned: Boolean(payload?.pinnedAt),
        pinnedAt: payload?.pinnedAt || null,
        pinOrderKey: payload?.pinOrderKey || null,
        isUnread: classification.isUnread,
        isSettled: classification.isSettled,
        isSnoozed: classification.isSnoozed,
        isArchived: classification.isArchived,
        isScheduled,
        settledAt,
        snoozedUntil,
        archivedAt,
        lastVisitedAt,
        statusChangedAt,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        activeStartedAt,
        lastCompletedAt: latestRun?.completedAt || null,
        lastDurationMs: latestRun?.durationMs ?? null,
        lastError: latestRun?.error || null,
        provider,
        model,
        modelShort: formatModelShort(model),
        runtimeMode: row.runtime_mode,
        interactionMode: row.interaction_mode,
        creationSource: payload?.creationSource || null,
        createdBy: payload?.createdBy || null,
        branch: payload?.branch || null,
        worktreePath: payload?.worktreePath || null,
        plan,
        pendingRequests,
        subagentsSummary: {
          total: subagents.length,
          active: activeSubagentCount,
          items: subagents.slice(0, 6).map((s) => ({
            subagentId: s.subagentId,
            childThreadId: s.childThreadId,
            title: s.title,
            status: s.status,
            isActive: s.isActive,
          })),
        },
        pullRequests,
        issues,
        latestAssistantPreview: stripMarkdownPreview(latestAssistant?.text || '', 220),
        latestUserPreview: stripMarkdownPreview(latestUser?.text || '', 140),
        latestAssistantAt: latestAssistant?.updatedAt || null,
        desktopUrl: `t3code://threads/${encEnv}/${encTid}`,
        webUrl: `https://app.t3.codes/threads/${encEnv}/${encTid}`,
        localUrl: `${localOrigin}/${encEnv}/${encTid}`,
      };

      threads.push(threadObj);

      if (isSubagent) {
        stats.totalSubagents += 1;
        if (classification.bucket === 'working' || classification.bucket === 'attention') {
          stats.activeSubagents += 1;
        }
      } else {
        if (classification.bucket === 'archived') {
          stats.archived += 1;
        } else {
          stats.totalTopLevel += 1;
          stats[classification.bucket] += 1;
          if (classification.visualStatus === 'done-unread') {
            stats.doneUnread += 1;
            stats.unreadDone += 1;
          } else if (classification.visualStatus === 'done-read') {
            stats.doneRead += 1;
          }
          if (classification.isSnoozed) {
            stats.snoozed += 1;
          }
        }
        if (proj) {
          proj.counts[classification.bucket] += 1;
          if (classification.visualStatus === 'done-unread') {
            proj.counts.doneUnread += 1;
          } else if (classification.visualStatus === 'done-read') {
            proj.counts.doneRead += 1;
          }
          if (classification.bucket !== 'archived') {
            proj.counts.total += 1;
          }
        }
      }
    }

    const projects = Array.from(projectsMap.values()).sort((a, b) => {
      const aActive = a.counts.attention + a.counts.working;
      const bActive = b.counts.attention + b.counts.working;
      if (aActive !== bActive) return bActive - aActive;
      if (a.counts.done !== b.counts.done) return b.counts.done - a.counts.done;
      return String(b.updatedAt).localeCompare(String(a.updatedAt));
    });

    return {
      generatedAt: new Date(nowMs).toISOString(),
      environmentId,
      environmentName,
      localOrigin,
      environments: [
        {
          id: environmentId,
          name: environmentName,
          isLocal: true,
          status: 'online',
          error: null,
          counts: {
            attention: stats.attention,
            working: stats.working,
            doneUnread: stats.doneUnread,
            doneRead: stats.doneRead,
            settled: stats.settled,
            total: stats.totalTopLevel,
          },
        },
      ],
      stats,
      projects,
      threads,
      scheduledTasks,
    };
  }

  function getBoardSnapshot() {
    return withRetry((conn) => buildBoardData(conn));
  }

  function getThreadDetail(threadId) {
    if (typeof threadId !== 'string' || threadId.length === 0) return null;
    return withRetry((conn) => {
      const board = buildBoardData(conn);
      const thread = board.threads.find((t) => t.threadId === threadId);
      if (!thread) return null;

      const msgRows = conn
        .prepare(
          `SELECT message_id, run_id, role, streaming, created_at, updated_at, payload_json
           FROM orchestration_v2_projection_messages
           WHERE thread_id = ?
           ORDER BY created_at DESC, message_id DESC
           LIMIT 24`
        )
        .all(threadId);

      const messages = msgRows
        .reverse()
        .map((m) => {
          const payload = safeJsonParse(m.payload_json, {});
          return {
            messageId: m.message_id,
            runId: m.run_id || null,
            role: m.role,
            streaming: m.streaming === 1 || payload?.streaming === true,
            text: typeof payload?.text === 'string' ? payload.text : '',
            createdAt: m.created_at,
            updatedAt: m.updated_at,
          };
        });

      const runRows = conn
        .prepare(
          `SELECT run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json, provider_instance_id
           FROM orchestration_v2_projection_runs
           WHERE thread_id = ?
           ORDER BY ordinal DESC
           LIMIT 10`
        )
        .all(threadId);
      const runs = runRows.map(normalizeRunRow);

      const subagentRows = conn
        .prepare(
          `SELECT subagent_id, thread_id, run_id, child_thread_id, status, started_at, completed_at, updated_at, payload_json, driver, provider_instance_id
           FROM orchestration_v2_projection_subagents
           WHERE thread_id = ?
           ORDER BY started_at DESC`
        )
        .all(threadId);
      const subagents = subagentRows.map((s) => {
        const payload = safeJsonParse(s.payload_json, {});
        const status = String(s.status || '').toLowerCase();
        return {
          subagentId: s.subagent_id,
          runId: s.run_id || null,
          childThreadId: s.child_thread_id || null,
          title: payload?.title || 'Subagent',
          status,
          isActive: ACTIVE_SUBAGENT_STATUSES.has(status),
          model: payload?.model || null,
          driver: s.driver || s.provider_instance_id || null,
          startedAt: s.started_at || null,
          completedAt: s.completed_at || null,
          durationMs: computeDurationMs(s.started_at, s.completed_at),
          result: typeof payload?.result === 'string' ? payload.result : '',
          resultPreview: stripMarkdownPreview(payload?.result || '', 180),
        };
      });

      const scheduledTasks = board.scheduledTasks.filter((st) => st.threadId === threadId);

      return {
        thread,
        messages,
        runs,
        subagents,
        scheduledTasks,
      };
    });
  }

  return {
    dbPath,
    readRuntimeConfig,
    getFingerprint,
    hasThread,
    getBoardSnapshot,
    getThreadDetail,
    close,
  };
}
