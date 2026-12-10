import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createT3Store } from '../lib/t3-store.mjs';
import {
  loadRemoteConfigs,
  mergeBoardSnapshots,
  parseRemoteSpecs,
  verifyBearerToken,
} from '../lib/remote-hub.mjs';
import { createBoardServer } from '../server.mjs';

function createFixtureDir({ envId, envName, projectId = 'proj-1', projectTitle = 'demo-app', threadId, threadTitle, runStatus, completedAt = null, lastVisitedAt = null, messageText = 'Hello' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3-deck-remote-'));
  const userdata = path.join(dir, 'userdata');
  fs.mkdirSync(userdata, { recursive: true });
  fs.writeFileSync(path.join(userdata, 'environment-id'), `${envId}\n`, 'utf8');
  if (envName) {
    fs.writeFileSync(path.join(userdata, 'settings.json'), JSON.stringify({ environmentName: envName }), 'utf8');
  }

  const dbPath = path.join(userdata, 'statev2.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE orchestration_v2_projection_metadata (
      projection_name TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL,
      last_sequence INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE projection_projects (
      project_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      workspace_root TEXT NOT NULL,
      scripts_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      pinned_at TEXT,
      archived_at TEXT
    );
    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      default_provider TEXT NOT NULL,
      runtime_mode TEXT NOT NULL,
      interaction_mode TEXT NOT NULL,
      active_provider_thread_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      deleted_at TEXT,
      payload_json TEXT NOT NULL,
      provider_instance_id TEXT
    );
    CREATE TABLE orchestration_v2_projection_runs (
      run_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      provider TEXT NOT NULL,
      provider_thread_id TEXT,
      status TEXT NOT NULL,
      requested_at TEXT NOT NULL,
      completed_at TEXT,
      payload_json TEXT NOT NULL,
      provider_instance_id TEXT
    );
    CREATE TABLE orchestration_v2_projection_runtime_requests (
      runtime_request_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      provider_turn_id TEXT,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_subagents (
      subagent_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      parent_node_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      provider_thread_id TEXT,
      child_thread_id TEXT,
      origin TEXT NOT NULL,
      status TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      driver TEXT,
      provider_instance_id TEXT
    );
    CREATE TABLE orchestration_v2_projection_plans (
      plan_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      node_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      node_id TEXT,
      role TEXT NOT NULL,
      streaming INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
    CREATE TABLE projection_thread_pull_requests (
      thread_id TEXT NOT NULL,
      host TEXT NOT NULL,
      repository TEXT NOT NULL,
      number INTEGER NOT NULL,
      url TEXT NOT NULL,
      source TEXT NOT NULL,
      linked_at TEXT NOT NULL,
      snapshot_json TEXT,
      PRIMARY KEY (thread_id, host, repository, number)
    );
    CREATE TABLE scheduled_tasks (
      task_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      prompt TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      schedule_json TEXT NOT NULL,
      project_id TEXT NOT NULL,
      thread_id TEXT,
      workspace_strategy_json TEXT NOT NULL,
      model_selection_json TEXT NOT NULL,
      runtime_mode TEXT NOT NULL,
      interaction_mode TEXT NOT NULL,
      created_by TEXT NOT NULL,
      creation_source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      next_run_at TEXT,
      last_run_at TEXT,
      last_run_status TEXT NOT NULL,
      last_run_error TEXT,
      run_count INTEGER NOT NULL,
      webhook_token TEXT,
      webhook_secret TEXT
    );
  `);

  db.prepare(`INSERT INTO orchestration_v2_projection_metadata VALUES ('thread-projections', 2, 10, '2026-12-10T10:00:00.000Z')`).run();
  db.prepare(`INSERT INTO projection_projects VALUES (?, ?, '/tmp/repo', '{}', '2026-12-10T09:00:00.000Z', '2026-12-10T10:00:00.000Z', NULL, NULL, NULL)`).run(
    projectId,
    projectTitle
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, 'antigravity', 'full-access', 'default', NULL, '2026-12-10T09:30:00.000Z', '2026-12-10T10:00:00.000Z', NULL, NULL, ?, 'antigravity')`).run(
    threadId,
    projectId,
    threadTitle,
    JSON.stringify({ lastVisitedAt })
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, 1, 'antigravity', NULL, ?, '2026-12-10T09:50:00.000Z', ?, ?, 'antigravity')`).run(
    `run-${threadId}`,
    threadId,
    runStatus,
    completedAt,
    JSON.stringify({ startedAt: '2026-12-10T09:50:00.000Z', completedAt, modelSelection: { model: 'gemini-pro-orchestrator-neon' } })
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, NULL, 'assistant', 0, '2026-12-10T09:55:00.000Z', '2026-12-10T09:55:00.000Z', ?)`).run(
    `msg-${threadId}`,
    threadId,
    `run-${threadId}`,
    JSON.stringify({ text: messageText })
  );
  db.close();
  return dir;
}

test('parseRemoteSpecs, loadRemoteConfigs, verifyBearerToken, and mergeBoardSnapshots behave deterministically', () => {
  const parsed = parseRemoteSpecs('studio-mac=http://10.0.0.2:3774/, http://10.0.0.3:3774, studio-mac=http://10.0.0.2:3774');
  assert.deepEqual(parsed, [
    { sourceId: 'remote-1', name: 'studio-mac', url: 'http://10.0.0.2:3774', token: null },
    { sourceId: 'remote-2', name: '10.0.0.3:3774', url: 'http://10.0.0.3:3774', token: null },
  ]);

  const jsonParsed = parseRemoteSpecs(JSON.stringify([
    { name: 'Mini', url: 'https://mini.ts.net:3774/', token: 'tok-1' },
  ]));
  assert.deepEqual(jsonParsed, [
    { sourceId: 'remote-1', name: 'Mini', url: 'https://mini.ts.net:3774', token: 'tok-1' },
  ]);

  assert.throws(() => parseRemoteSpecs('bad-spec-without-url'), /Invalid remote spec/);
  assert.throws(() => parseRemoteSpecs('ftp://example.com'), /Unsupported remote URL protocol/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3-remotes-file-'));
  try {
    const file = path.join(tmpDir, 'remotes.json');
    fs.writeFileSync(file, JSON.stringify([{ name: 'studio-mac', url: 'http://127.0.0.1:4100', token: 'file-tok' }]), 'utf8');
    const loaded = loadRemoteConfigs({ remotesFile: file, remotes: ['Extra=http://127.0.0.1:4200'] });
    assert.equal(loaded.length, 2);
    assert.equal(loaded[0].token, 'file-tok');
    assert.equal(loaded[1].name, 'Extra');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  assert.equal(verifyBearerToken({ headers: {} }, ''), true);
  assert.equal(verifyBearerToken({ headers: {} }, 'secret'), false);
  assert.equal(verifyBearerToken({ headers: { authorization: 'Bearer wrong' } }, 'secret'), false);
  assert.equal(verifyBearerToken({ headers: { authorization: 'bearer secret' } }, 'secret'), true);

  // Self-loop environmentId is ignored cleanly while distinct remote environment namespaces projectId
  const merged = mergeBoardSnapshots({
    localSnapshot: {
      environmentId: 'env-local',
      environmentName: 'primary-mac',
      localOrigin: 'http://127.0.0.1:3773',
      stats: { attention: 0, working: 1, done: 0, doneUnread: 0, doneRead: 0, unreadDone: 0, settled: 0, snoozed: 0, archived: 0, totalTopLevel: 1, totalSubagents: 0, activeSubagents: 0, enabledScheduledTasks: 0, totalScheduledTasks: 0 },
      projects: [{ id: 'proj-1', title: 'demo-app', counts: { attention: 0, working: 1, done: 0, doneUnread: 0, doneRead: 0, settled: 0, total: 1 } }],
      threads: [{ threadId: 'th-1', projectId: 'proj-1', projectTitle: 'demo-app', visualStatus: 'working', isSubagent: false }],
      scheduledTasks: [],
    },
    remotes: [
      {
        sourceId: 'remote-1',
        name: 'LoopbackSelf',
        status: 'online',
        snapshot: {
          environmentId: 'env-local',
          environmentName: 'primary-mac',
          threads: [{ threadId: 'th-1', projectId: 'proj-1' }],
        },
      },
      {
        sourceId: 'remote-2',
        name: 'studio-mac',
        status: 'online',
        snapshot: {
          environmentId: 'env-studio',
          environmentName: 'studio-mac',
          stats: { attention: 1, working: 0, done: 0, doneUnread: 0, doneRead: 0, unreadDone: 0, settled: 0, snoozed: 0, archived: 0, totalTopLevel: 1, totalSubagents: 0, activeSubagents: 0, enabledScheduledTasks: 0, totalScheduledTasks: 0 },
          projects: [{ id: 'proj-1', title: 'demo-app', counts: { attention: 1, working: 0, done: 0, doneUnread: 0, doneRead: 0, settled: 0, total: 1 } }],
          threads: [{ threadId: 'th-r1', projectId: 'proj-1', projectTitle: 'demo-app', visualStatus: 'attention', isSubagent: false }],
          scheduledTasks: [],
        },
      },
    ],
  });

  assert.equal(merged.environments.length, 2);
  assert.equal(merged.projects.length, 2);
  assert.equal(merged.threads.length, 2);
  assert.equal(merged.stats.totalTopLevel, 2);
  assert.equal(merged.stats.working, 1);
  assert.equal(merged.stats.attention, 1);
  const remoteThread = merged.threads.find((t) => t.threadId === 'th-r1');
  assert.equal(remoteThread.projectId, 'env-studio::proj-1');
  assert.equal(remoteThread.desktopUrl, 't3code://threads/env-studio/th-r1');
});

test('Hub aggregates authenticated remote T3 Deck over SSE, proxies details, generates T3 Connect links, and detects offline transition', async () => {
  const workDir = createFixtureDir({
    envId: 'env-primary',
    envName: 'primary-mac',
    threadId: 'th-work',
    threadTitle: 'Local primary-mac thread',
    runStatus: 'running',
    messageText: 'Working locally',
  });
  const studioDir = createFixtureDir({
    envId: 'env-studio',
    envName: 'studio-mac',
    threadId: 'th-studio',
    threadTitle: 'Remote studio-mac thread',
    runStatus: 'completed',
    completedAt: '2026-12-10T09:55:00.000Z',
    lastVisitedAt: null,
    messageText: 'Finished on studio-mac',
  });

  const spokeToken = 'super-secret-studio-token';
  const spokeServer = createBoardServer({
    store: createT3Store({ t3Home: studioDir }),
    host: '127.0.0.1',
    port: 0,
    pollMs: 100,
    heartbeatMs: 5000,
    authToken: spokeToken,
    remotes: [],
  });

  let hubServer = null;
  let sseReq = null;

  try {
    const spokeAddr = await spokeServer.start();
    const spokeUrl = `http://127.0.0.1:${spokeAddr.port}`;

    // Verify spoke auth protection
    const anonHealth = await (await fetch(`${spokeUrl}/api/health`)).json();
    assert.deepEqual(anonHealth, { ok: true, authRequired: true });
    assert.equal((await fetch(`${spokeUrl}/api/board`)).status, 401);
    assert.equal((await fetch(`${spokeUrl}/api/thread/th-studio`)).status, 401);
    assert.equal(
      (await fetch(`${spokeUrl}/api/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ threadId: 'th-studio' }),
      })).status,
      401
    );

    hubServer = createBoardServer({
      store: createT3Store({ t3Home: workDir }),
      host: '127.0.0.1',
      port: 0,
      pollMs: 100,
      heartbeatMs: 5000,
      canHostOpen: false,
      remoteReconnectMs: 5000,
      remoteTimeoutMs: 2000,
      remotes: [{ name: 'studio-mac', url: spokeUrl, token: spokeToken }],
    });

    const hubAddr = await hubServer.start();
    const hubUrl = `http://127.0.0.1:${hubAddr.port}`;

    const boardRes = await fetch(`${hubUrl}/api/board`);
    assert.equal(boardRes.status, 200);
    const boardText = await boardRes.text();
    assert.equal(boardText.includes(spokeToken), false, 'token must never appear in board JSON');

    const board = JSON.parse(boardText);
    assert.equal(board.environments.length, 2);
    assert.equal(board.environments[0].name, 'primary-mac');
    assert.equal(board.environments[1].name, 'studio-mac');
    assert.equal(board.environments[1].status, 'online');
    assert.equal(board.stats.working, 1);
    assert.equal(board.stats.doneUnread, 1);
    assert.equal(board.stats.totalTopLevel, 2);

    const remoteThread = board.threads.find((t) => t.threadId === 'th-studio');
    assert.equal(remoteThread.isRemote, true);
    assert.equal(remoteThread.environmentId, 'env-studio');
    assert.equal(remoteThread.environmentName, 'studio-mac');
    assert.equal(remoteThread.desktopUrl, 't3code://threads/env-studio/th-studio');

    // ?localOnly=1 excludes remote threads so two-way hubs cannot loop
    const localOnlyBoard = await (await fetch(`${hubUrl}/api/board?localOnly=1`)).json();
    assert.equal(localOnlyBoard.threads.length, 1);
    assert.equal(localOnlyBoard.threads[0].threadId, 'th-work');

    // Remote thread inspection proxy
    const detailRes = await fetch(`${hubUrl}/api/thread/th-studio?env=env-studio`);
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    assert.equal(detail.thread.environmentId, 'env-studio');
    assert.equal(detail.thread.isRemote, true);
    assert.equal(detail.messages[0].text, 'Finished on studio-mac');

    // Remote-aware /api/open deep link
    const openRes = await fetch(`${hubUrl}/api/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadId: 'th-studio', environmentId: 'env-studio' }),
    });
    assert.equal(openRes.status, 200);
    const openData = await openRes.json();
    assert.equal(openData.mode, 'client');
    assert.equal(openData.url, 't3code://threads/env-studio/th-studio');

    assert.equal(
      (await fetch(`${hubUrl}/api/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ threadId: 'missing-id', environmentId: 'env-studio' }),
      })).status,
      404
    );

    // Health omits secrets
    const hubHealthText = await (await fetch(`${hubUrl}/api/health`)).text();
    assert.equal(hubHealthText.includes(spokeToken), false);

    // Live SSE stream updates immediately when Spoke goes offline
    const snapshots = [];
    const offlineNotified = new Promise((resolve, reject) => {
      let buf = '';
      sseReq = http.get(`${hubUrl}/api/stream`, (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buf += chunk;
          let idx;
          while ((idx = buf.indexOf('\n\n')) !== -1) {
            const frame = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const dataLine = frame.split('\n').find((l) => l.startsWith('data: '));
            if (dataLine) {
              const snap = JSON.parse(dataLine.slice(6));
              snapshots.push(snap);
              const arc = snap.environments?.find((e) => e.id === 'env-studio');
              if (snapshots.length >= 2 && arc?.status === 'offline') {
                resolve(snap);
              }
            }
          }
        });
      });
      sseReq.on('error', (err) => {
        if (err.code !== 'ECONNRESET') reject(err);
      });
      setTimeout(() => reject(new Error('Timed out waiting for remote offline SSE event')), 4000);
    });

    // Wait briefly for initial SSE snapshot then shut down spoke
    await new Promise((r) => setTimeout(r, 150));
    await spokeServer.shutdown();

    const offlineSnap = await offlineNotified;
    const arcEnv = offlineSnap.environments.find((e) => e.id === 'env-studio');
    assert.equal(arcEnv.status, 'offline');
    assert.equal(offlineSnap.threads.length, 1);
    assert.equal(offlineSnap.threads[0].threadId, 'th-work');
  } finally {
    sseReq?.destroy();
    if (hubServer) await hubServer.shutdown();
    await spokeServer.shutdown();
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.rmSync(studioDir, { recursive: true, force: true });
  }
});

test('Hub still serves remote threads when local T3 SQLite database is absent', async () => {
  const emptyLocalDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3-empty-local-'));
  const remoteDir = createFixtureDir({
    envId: 'env-remote-only',
    envName: 'studio-mac',
    threadId: 'th-remote-only',
    threadTitle: 'Only on studio-mac',
    runStatus: 'running',
  });

  const spokeServer = createBoardServer({
    store: createT3Store({ t3Home: remoteDir }),
    host: '127.0.0.1',
    port: 0,
    pollMs: 100,
    heartbeatMs: 5000,
    remotes: [],
  });
  let hubServer = null;

  try {
    const spokeAddr = await spokeServer.start();
    hubServer = createBoardServer({
      store: createT3Store({ t3Home: emptyLocalDir, environmentName: 'primary-mac' }),
      host: '127.0.0.1',
      port: 0,
      pollMs: 100,
      heartbeatMs: 5000,
      remoteTimeoutMs: 2000,
      remotes: [{ name: 'studio-mac', url: `http://127.0.0.1:${spokeAddr.port}` }],
    });
    const hubAddr = await hubServer.start();
    const boardRes = await fetch(`http://127.0.0.1:${hubAddr.port}/api/board`);
    assert.equal(boardRes.status, 200);
    const board = await boardRes.json();
    assert.equal(board.environments[0].status, 'offline');
    assert.equal(board.environments[1].status, 'online');
    assert.equal(board.threads.length, 1);
    assert.equal(board.threads[0].threadId, 'th-remote-only');
  } finally {
    if (hubServer) await hubServer.shutdown();
    await spokeServer.shutdown();
    fs.rmSync(emptyLocalDir, { recursive: true, force: true });
    fs.rmSync(remoteDir, { recursive: true, force: true });
  }
});
