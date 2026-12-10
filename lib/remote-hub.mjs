import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

const STATS_NUMERIC_KEYS = [
  'attention',
  'working',
  'done',
  'doneUnread',
  'doneRead',
  'unreadDone',
  'settled',
  'snoozed',
  'archived',
  'totalTopLevel',
  'totalSubagents',
  'activeSubagents',
  'enabledScheduledTasks',
  'totalScheduledTasks',
];

function createEmptyStats() {
  const stats = {};
  for (const key of STATS_NUMERIC_KEYS) {
    stats[key] = 0;
  }
  return stats;
}

function normalizeRemoteUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('Remote URL must not be empty');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid remote URL: "${trimmed}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported remote URL protocol "${parsed.protocol}" (expected http: or https:)`);
  }
  return {
    url: trimmed.replace(/\/+$/, ''),
    defaultName: parsed.host || parsed.hostname || 'Remote',
  };
}

function normalizeRemoteEntry(spec) {
  if (typeof spec === 'string') {
    const trimmed = spec.trim();
    if (!trimmed) return null;

    let name = '';
    let rawUrl = trimmed;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) {
        throw new Error(`Invalid remote spec "${trimmed}" (expected "Name=http://host:port" or "http://host:port")`);
      }
      name = trimmed.slice(0, eqIdx).trim();
      rawUrl = trimmed.slice(eqIdx + 1).trim();
      if (!name) {
        throw new Error(`Missing remote name in "${trimmed}"`);
      }
    }
    const normalized = normalizeRemoteUrl(rawUrl);
    return {
      name: name || normalized.defaultName,
      url: normalized.url,
      token: null,
    };
  }

  if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
    const normalized = normalizeRemoteUrl(spec.url);
    const name = typeof spec.name === 'string' && spec.name.trim() ? spec.name.trim() : normalized.defaultName;
    let token = typeof spec.token === 'string' && spec.token.length > 0 ? spec.token : null;
    if (!token && typeof spec.tokenEnv === 'string' && spec.tokenEnv.trim()) {
      const envVal = process.env[spec.tokenEnv.trim()];
      if (typeof envVal === 'string' && envVal.length > 0) {
        token = envVal;
      }
    }
    return {
      name,
      url: normalized.url,
      token,
    };
  }

  throw new Error('Invalid remote entry: expected string or { name?, url, token? } object');
}

/**
 * Parse remote specs from strings, JSON text, or arrays of objects/strings.
 * @param {string | Array<string | object> | null | undefined} input
 * @returns {Array<{ sourceId: string, name: string, url: string, token: string | null }>}
 */
export function parseRemoteSpecs(input) {
  if (input === undefined || input === null) return [];

  let rawItems;
  if (Array.isArray(input)) {
    rawItems = input;
  } else if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch (err) {
        throw new Error(`Invalid JSON remote specs: ${err?.message || err}`);
      }
      if (!Array.isArray(parsed)) {
        throw new Error('JSON remote specs must be an array');
      }
      rawItems = parsed;
    } else if (trimmed.startsWith('{')) {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch (err) {
        throw new Error(`Invalid JSON remote object: ${err?.message || err}`);
      }
      rawItems = Array.isArray(parsed?.remotes) ? parsed.remotes : [parsed];
    } else {
      rawItems = trimmed
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
    }
  } else {
    throw new Error('Remote specs must be a string or an array');
  }

  const seenUrls = new Set();
  const result = [];
  for (const item of rawItems) {
    const normalized = normalizeRemoteEntry(item);
    if (!normalized) continue;
    if (seenUrls.has(normalized.url)) continue;
    seenUrls.add(normalized.url);
    result.push({
      sourceId: `remote-${result.length + 1}`,
      ...normalized,
    });
  }
  return result;
}

/**
 * Load remote configurations from explicit entries, env string, and JSON file.
 * @param {{
 *   remotes?: string | Array<string | object> | null,
 *   remotesEnv?: string | null,
 *   remotesFile?: string | null,
 *   loadDefaultRemotesFile?: boolean,
 * }} [options]
 */
export function loadRemoteConfigs(options = {}) {
  const combined = [];

  let filePath = typeof options.remotesFile === 'string' && options.remotesFile.trim()
    ? options.remotesFile.trim()
    : null;
  let explicitFile = Boolean(filePath);

  if (!filePath && options.loadDefaultRemotesFile) {
    const defaultPath = path.join(os.homedir(), '.t3-deck', 'remotes.json');
    if (fs.existsSync(defaultPath)) {
      filePath = defaultPath;
    }
  }

  if (filePath) {
    if (!fs.existsSync(filePath)) {
      if (explicitFile) {
        throw new Error(`Remotes config file not found: ${filePath}`);
      }
    } else {
      const raw = fs.readFileSync(filePath, 'utf8').trim();
      if (raw) {
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          throw new Error(`Invalid JSON in remotes file ${filePath}: ${err?.message || err}`);
        }
        const entries = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.remotes) ? parsed.remotes : null;
        if (!entries) {
          throw new Error(`Remotes file ${filePath} must contain a JSON array or { "remotes": [...] }`);
        }
        combined.push(...parseRemoteSpecs(entries));
      }
    }
  }

  if (options.remotesEnv) {
    combined.push(...parseRemoteSpecs(options.remotesEnv));
  }
  if (options.remotes) {
    combined.push(...parseRemoteSpecs(options.remotes));
  }

  return parseRemoteSpecs(combined);
}

/**
 * Constant-time Bearer token check using SHA-256 digests.
 * @param {import('node:http').IncomingMessage} req
 * @param {string | null | undefined} expectedToken
 * @returns {boolean}
 */
export function verifyBearerToken(req, expectedToken) {
  if (!expectedToken) return true;
  const authHeader = req?.headers?.authorization;
  if (typeof authHeader !== 'string') return false;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) return false;

  const actualDigest = crypto.createHash('sha256').update(match[1]).digest();
  const expectedDigest = crypto.createHash('sha256').update(String(expectedToken)).digest();
  return crypto.timingSafeEqual(actualDigest, expectedDigest);
}

function buildRemoteCounts(snapshot) {
  const stats = snapshot?.stats || {};
  const doneUnread = stats.doneUnread ?? stats.unreadDone ?? 0;
  const doneRead = stats.doneRead ?? Math.max(0, (stats.done || 0) - doneUnread);
  return {
    attention: stats.attention || 0,
    working: stats.working || 0,
    doneUnread,
    doneRead,
    settled: stats.settled || 0,
    total: stats.totalTopLevel ?? (snapshot?.threads || []).filter((t) => !t.isSubagent && t.visualStatus !== 'archived').length,
  };
}

/**
 * Merge local snapshot with connected remote snapshots into one unified board payload.
 */
export function mergeBoardSnapshots({ localSnapshot = null, localError = null, localMeta = null, remotes = [] }) {
  const localEnvId = localSnapshot?.environmentId || localMeta?.environmentId || 'local';
  const localEnvName = localSnapshot?.environmentName || localMeta?.environmentName || 'Local';
  const hubLocalOrigin = localSnapshot?.localOrigin || localMeta?.localOrigin || 'http://127.0.0.1:3773';

  const stats = createEmptyStats();
  if (localSnapshot?.stats) {
    for (const key of STATS_NUMERIC_KEYS) {
      stats[key] = Number(localSnapshot.stats[key] || 0);
    }
  }

  const environments = [];
  if (localSnapshot) {
    environments.push(
      localSnapshot.environments?.[0] || {
        id: localEnvId,
        name: localEnvName,
        isLocal: true,
        status: 'online',
        error: null,
        counts: buildRemoteCounts(localSnapshot),
      }
    );
  } else {
    environments.push({
      id: localEnvId,
      name: localEnvName,
      isLocal: true,
      status: 'offline',
      error: localError ? String(localError.message || localError) : 'Database unavailable',
      counts: { attention: 0, working: 0, doneUnread: 0, doneRead: 0, settled: 0, total: 0 },
    });
  }

  const projects = [...(localSnapshot?.projects || [])];
  const threads = [...(localSnapshot?.threads || [])];
  const scheduledTasks = [...(localSnapshot?.scheduledTasks || [])];

  const seenRemoteEnvIds = new Set([localEnvId]);

  for (const remote of remotes) {
    const remoteSnap = remote.snapshot || null;
    const remoteEnvId = remoteSnap?.environmentId || remote.environmentId || remote.sourceId;
    const displayName = remote.name || remoteSnap?.environmentName || remoteEnvId;

    // Self-loop or duplicate environmentId guard
    if (remoteSnap?.environmentId && seenRemoteEnvIds.has(remoteSnap.environmentId)) {
      continue;
    }
    if (remoteSnap?.environmentId) {
      seenRemoteEnvIds.add(remoteSnap.environmentId);
    }

    const isOnline = remote.status === 'online' && Boolean(remoteSnap);
    const counts = isOnline
      ? buildRemoteCounts(remoteSnap)
      : { attention: 0, working: 0, doneUnread: 0, doneRead: 0, settled: 0, total: 0 };

    environments.push({
      id: remoteEnvId,
      sourceId: remote.sourceId,
      name: displayName,
      isLocal: false,
      status: remote.status || 'connecting',
      lastSyncAt: remote.lastSyncAt || null,
      error: remote.lastError || null,
      counts,
    });

    if (!isOnline) continue;

    const encRemoteEnv = encodeURIComponent(remoteEnvId);

    for (const p of remoteSnap.projects || []) {
      projects.push({
        ...p,
        id: `${remoteEnvId}::${p.id}`,
        rawId: p.id,
        environmentId: remoteEnvId,
        environmentName: displayName,
        isRemote: true,
      });
    }

    for (const t of remoteSnap.threads || []) {
      const encTid = encodeURIComponent(t.threadId);
      threads.push({
        ...t,
        environmentId: remoteEnvId,
        environmentName: displayName,
        isRemote: true,
        remoteId: remote.sourceId,
        projectId: t.projectId ? `${remoteEnvId}::${t.projectId}` : t.projectId,
        desktopUrl: `t3code://threads/${encRemoteEnv}/${encTid}`,
        webUrl: `https://app.t3.codes/threads/${encRemoteEnv}/${encTid}`,
        localUrl: `${hubLocalOrigin}/${encRemoteEnv}/${encTid}`,
      });
    }

    for (const st of remoteSnap.scheduledTasks || []) {
      scheduledTasks.push({
        ...st,
        environmentId: remoteEnvId,
        environmentName: displayName,
        isRemote: true,
        projectId: st.projectId ? `${remoteEnvId}::${st.projectId}` : st.projectId,
        desktopUrl: st.threadId ? `t3code://threads/${encRemoteEnv}/${encodeURIComponent(st.threadId)}` : null,
      });
    }

    if (remoteSnap.stats) {
      for (const key of STATS_NUMERIC_KEYS) {
        stats[key] += Number(remoteSnap.stats[key] || 0);
      }
    }
  }

  projects.sort((a, b) => {
    const aActive = (a.counts?.attention || 0) + (a.counts?.working || 0);
    const bActive = (b.counts?.attention || 0) + (b.counts?.working || 0);
    if (aActive !== bActive) return bActive - aActive;
    const aDone = a.counts?.done || 0;
    const bDone = b.counts?.done || 0;
    if (aDone !== bDone) return bDone - aDone;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });

  return {
    generatedAt: new Date().toISOString(),
    environmentId: localEnvId,
    environmentName: localEnvName,
    localOrigin: hubLocalOrigin,
    environments,
    stats,
    projects,
    threads,
    scheduledTasks,
  };
}

function requestJson(fullUrl, { headers = {}, timeoutMs = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const client = fullUrl.startsWith('https://') ? https : http;
    const req = client.request(
      fullUrl,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          ...headers,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ statusCode: res.statusCode || 500, text });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Create a multi-source aggregator that subscribes to remote T3 Deck SSE streams.
 */
export function createRemoteHub({
  localStore,
  remotes = [],
  onChange = () => {},
  reconnectBaseMs = 1500,
  reconnectMaxMs = 15000,
  requestTimeoutMs = 4000,
}) {
  const entries = remotes.map((r) => ({
    sourceId: r.sourceId,
    name: r.name,
    url: r.url,
    token: r.token || null,
    status: 'connecting',
    snapshot: null,
    environmentId: null,
    lastSyncAt: null,
    lastError: null,
    initialSynced: false,
    backoffMs: reconnectBaseMs,
    req: null,
    res: null,
    reconnectTimer: null,
  }));

  let started = false;
  let closed = false;
  let version = 0;
  let initialSyncPromise = null;

  function buildAuthHeaders(entry) {
    const headers = { 'X-T3-Deck-Local-Only': '1' };
    if (entry.token) {
      headers.Authorization = `Bearer ${entry.token}`;
    }
    return headers;
  }

  function getLocalEnvIdSafe() {
    try {
      return localStore.readRuntimeConfig().environmentId;
    } catch {
      return 'local';
    }
  }

  function applySnapshot(entry, parsed) {
    const localEnvId = getLocalEnvIdSafe();
    if (parsed?.environmentId && parsed.environmentId === localEnvId) {
      entry.snapshot = parsed;
      entry.environmentId = parsed.environmentId;
      entry.status = 'ignored';
      entry.lastError = 'Same environmentId as local';
      entry.lastSyncAt = new Date().toISOString();
      entry.backoffMs = reconnectBaseMs;
      version += 1;
      onChange();
      return;
    }

    entry.snapshot = parsed;
    entry.environmentId = parsed?.environmentId || entry.environmentId;
    entry.status = 'online';
    entry.lastError = null;
    entry.lastSyncAt = new Date().toISOString();
    entry.backoffMs = reconnectBaseMs;
    version += 1;
    onChange();
  }

  function markOffline(entry, errMsg) {
    const hadSnapshot = entry.snapshot !== null;
    const prevStatus = entry.status;
    entry.snapshot = null;
    entry.status = 'offline';
    entry.lastError = errMsg || 'Connection closed';
    if (hadSnapshot || prevStatus !== 'offline') {
      version += 1;
      onChange();
    }
  }

  function scheduleReconnect(entry) {
    if (closed || entry.reconnectTimer) return;
    const delay = entry.backoffMs;
    entry.backoffMs = Math.min(reconnectMaxMs, Math.max(reconnectBaseMs, delay * 2));
    entry.reconnectTimer = setTimeout(() => {
      entry.reconnectTimer = null;
      if (!closed) {
        connectSse(entry);
      }
    }, delay);
    entry.reconnectTimer.unref?.();
  }

  function connectSse(entry) {
    if (closed) return;
    if (entry.reconnectTimer) {
      clearTimeout(entry.reconnectTimer);
      entry.reconnectTimer = null;
    }

    const streamUrl = `${entry.url}/api/stream?localOnly=1`;
    const client = streamUrl.startsWith('https://') ? https : http;
    let settled = false;

    const handleDisconnect = (errMsg) => {
      if (settled || closed) return;
      settled = true;
      entry.req = null;
      entry.res = null;
      markOffline(entry, errMsg);
      scheduleReconnect(entry);
    };

    const req = client.request(
      streamUrl,
      {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          ...buildAuthHeaders(entry),
        },
      },
      (res) => {
        entry.res = res;
        if (res.statusCode !== 200) {
          res.resume();
          const msg = res.statusCode === 401 ? 'Authentication failed (HTTP 401)' : `HTTP ${res.statusCode}`;
          handleDisconnect(msg);
          return;
        }

        let buffer = '';
        let eventName = '';
        let dataLines = [];

        const dispatchEvent = () => {
          if (dataLines.length === 0) {
            eventName = '';
            return;
          }
          const rawData = dataLines.join('\n');
          const type = eventName || 'message';
          eventName = '';
          dataLines = [];

          if (type === 'snapshot') {
            try {
              const parsed = JSON.parse(rawData);
              applySnapshot(entry, parsed);
            } catch {
              // ignore malformed SSE frame
            }
          } else if (type === 'error') {
            try {
              const parsedErr = JSON.parse(rawData);
              markOffline(entry, parsedErr?.message || 'Remote stream error');
            } catch {
              markOffline(entry, 'Remote stream error');
            }
          }
        };

        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          let newlineIdx;
          while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
            let line = buffer.slice(0, newlineIdx);
            buffer = buffer.slice(newlineIdx + 1);
            if (line.endsWith('\r')) {
              line = line.slice(0, -1);
            }
            if (line === '') {
              dispatchEvent();
            } else if (line.startsWith(':')) {
              // SSE comment heartbeat
            } else if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
        });

        res.on('end', () => handleDisconnect('Stream ended'));
        res.on('close', () => handleDisconnect('Stream closed'));
        res.on('error', (err) => handleDisconnect(String(err?.message || err)));
      }
    );

    entry.req = req;
    req.on('error', (err) => handleDisconnect(String(err?.message || err)));
    req.end();
  }

  function start() {
    if (started || entries.length === 0 || closed) return;
    started = true;
    for (const entry of entries) {
      connectSse(entry);
    }
  }

  async function syncInitial() {
    if (entries.length === 0 || closed) return;
    if (entries.every((e) => e.initialSynced || e.snapshot !== null || e.status === 'offline')) {
      return;
    }
    if (initialSyncPromise) {
      await initialSyncPromise;
      return;
    }

    initialSyncPromise = (async () => {
      await Promise.all(
        entries.map(async (entry) => {
          if (entry.initialSynced || entry.snapshot !== null || entry.status === 'offline') return;
          entry.initialSynced = true;
          try {
            const res = await requestJson(`${entry.url}/api/board?localOnly=1`, {
              headers: buildAuthHeaders(entry),
              timeoutMs: requestTimeoutMs,
            });
            if (res.statusCode !== 200) {
              const msg = res.statusCode === 401 ? 'Authentication failed (HTTP 401)' : `HTTP ${res.statusCode}`;
              markOffline(entry, msg);
              return;
            }
            const parsed = JSON.parse(res.text);
            applySnapshot(entry, parsed);
          } catch (err) {
            markOffline(entry, String(err?.message || err));
          }
        })
      );
    })();

    try {
      await initialSyncPromise;
    } finally {
      initialSyncPromise = null;
    }
  }

  function getAggregatedSnapshot() {
    if (entries.length === 0) {
      return localStore.getBoardSnapshot();
    }

    let localSnapshot = null;
    let localError = null;
    try {
      localSnapshot = localStore.getBoardSnapshot();
    } catch (err) {
      localError = err;
    }

    let localMeta = null;
    try {
      localMeta = localStore.readRuntimeConfig();
    } catch {
      localMeta = null;
    }

    return mergeBoardSnapshots({
      localSnapshot,
      localError,
      localMeta,
      remotes: entries,
    });
  }

  function findRemoteForThread(threadId, environmentId = null) {
    if (typeof threadId !== 'string' || !threadId) return null;
    for (const entry of entries) {
      if (entry.status !== 'online' || !entry.snapshot) continue;
      const envId = entry.snapshot.environmentId || entry.environmentId || entry.sourceId;
      if (environmentId && envId !== environmentId && entry.sourceId !== environmentId) {
        continue;
      }
      if ((entry.snapshot.threads || []).some((t) => t.threadId === threadId)) {
        return entry;
      }
    }
    return null;
  }

  async function fetchRemoteThreadDetail(remote, threadId, hubLocalOrigin) {
    const res = await requestJson(
      `${remote.url}/api/thread/${encodeURIComponent(threadId)}?localOnly=1`,
      {
        headers: buildAuthHeaders(remote),
        timeoutMs: requestTimeoutMs,
      }
    );
    if (res.statusCode === 404) {
      return null;
    }
    if (res.statusCode !== 200) {
      throw Object.assign(
        new Error(`Remote ${remote.name} returned HTTP ${res.statusCode}`),
        { statusCode: 502 }
      );
    }

    const detail = JSON.parse(res.text);
    const remoteEnvId = remote.snapshot?.environmentId || detail?.thread?.environmentId || remote.environmentId || remote.sourceId;
    const displayName = remote.name || detail?.thread?.environmentName || remoteEnvId;
    const encRemoteEnv = encodeURIComponent(remoteEnvId);
    const encTid = encodeURIComponent(threadId);
    const baseLocalOrigin = hubLocalOrigin || 'http://127.0.0.1:3773';

    if (detail?.thread) {
      detail.thread = {
        ...detail.thread,
        environmentId: remoteEnvId,
        environmentName: displayName,
        isRemote: true,
        remoteId: remote.sourceId,
        projectId: detail.thread.projectId ? `${remoteEnvId}::${detail.thread.projectId}` : detail.thread.projectId,
        desktopUrl: `t3code://threads/${encRemoteEnv}/${encTid}`,
        webUrl: `https://app.t3.codes/threads/${encRemoteEnv}/${encTid}`,
        localUrl: `${baseLocalOrigin}/${encRemoteEnv}/${encTid}`,
      };
    }

    return detail;
  }

  function getHealthSummary() {
    return entries.map((e) => ({
      id: e.sourceId,
      name: e.name,
      status: e.status,
      environmentId: e.environmentId,
      lastSyncAt: e.lastSyncAt,
      error: e.lastError,
    }));
  }

  function close() {
    if (closed) return;
    closed = true;
    for (const entry of entries) {
      if (entry.reconnectTimer) {
        clearTimeout(entry.reconnectTimer);
        entry.reconnectTimer = null;
      }
      if (entry.res) {
        try {
          entry.res.destroy();
        } catch {
          // ignore
        }
        entry.res = null;
      }
      if (entry.req) {
        try {
          entry.req.destroy();
        } catch {
          // ignore
        }
        entry.req = null;
      }
    }
  }

  return {
    hasRemotes: () => entries.length > 0,
    getVersion: () => version,
    getHealthSummary,
    start,
    syncInitial,
    getAggregatedSnapshot,
    findRemoteForThread,
    fetchRemoteThreadDetail,
    close,
  };
}
