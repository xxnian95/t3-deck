import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import {
  classifyThread,
  computeStatusChangedAt,
  formatModelShort,
  parsePlanSummary,
  stripMarkdownPreview,
  createT3Store,
} from '../lib/t3-store.mjs';
import { createBoardServer } from '../server.mjs';
import {
  escapeHtml,
  computeFlipDurationMs,
  createStatusOrderTracker,
  sortStickyNotes,
  normalizeProjectOrientation,
  normalizeProjectWrap,
  getProjectLayoutClasses,
  normalizeThemePreference,
  getSystemPrefersDark,
  resolveTheme,
} from '../public/app.js';

const REAL_DB = path.join(os.homedir(), '.t3', 'userdata', 'statev2.sqlite');
const VALID_VISUAL_STATUSES = new Set([
  'attention',
  'working',
  'done-unread',
  'done-read',
  'settled',
  'archived',
]);

test('classifyThread assigns visualStatus across all 6 sticky note states and unread edge cases', () => {
  const nowMs = Date.parse('2026-12-10T03:00:00.000Z');

  // Pending approval request -> attention
  let c = classifyThread({
    pendingRequests: [{ kind: 'approval', title: 'Run git push?' }],
    runningRun: { status: 'running' },
    nowMs,
  });
  assert.equal(c.bucket, 'attention');
  assert.equal(c.visualStatus, 'attention');
  assert.equal(c.statusLabel, 'Needs Approval');

  // Pending user_input -> attention
  c = classifyThread({
    pendingRequests: [{ kind: 'user_input' }],
    nowMs,
  });
  assert.equal(c.bucket, 'attention');
  assert.equal(c.visualStatus, 'attention');
  assert.equal(c.statusLabel, 'Needs Input');

  // Waiting run -> attention
  c = classifyThread({
    runningRun: { status: 'waiting' },
    nowMs,
  });
  assert.equal(c.bucket, 'attention');
  assert.equal(c.visualStatus, 'attention');
  assert.equal(c.statusLabel, 'Waiting');

  // Failed / Interrupted unsettled run -> attention
  c = classifyThread({ latestRun: { status: 'failed' }, nowMs });
  assert.equal(c.visualStatus, 'attention');
  assert.equal(c.statusLabel, 'Failed');

  c = classifyThread({ latestRun: { status: 'interrupted' }, nowMs });
  assert.equal(c.visualStatus, 'attention');
  assert.equal(c.statusLabel, 'Interrupted');

  // Running / Queued / Active Subagent / Streaming -> working
  c = classifyThread({ runningRun: { status: 'running' }, nowMs });
  assert.equal(c.bucket, 'working');
  assert.equal(c.visualStatus, 'working');
  assert.equal(c.statusLabel, 'Running');

  c = classifyThread({ runningRun: { status: 'queued' }, queuedCount: 2, nowMs });
  assert.equal(c.visualStatus, 'working');
  assert.equal(c.statusLabel, 'Queued (2)');

  c = classifyThread({ activeSubagentCount: 2, nowMs });
  assert.equal(c.visualStatus, 'working');
  assert.equal(c.statusLabel, 'Subagents (2)');

  c = classifyThread({ hasStreamingMessage: true, nowMs });
  assert.equal(c.visualStatus, 'working');
  assert.equal(c.statusLabel, 'Streaming');

  // Done · Unread via latestAssistantUpdatedAt > lastVisitedAt
  c = classifyThread({
    latestRun: { status: 'completed', completedAt: '2026-12-10T02:55:00.000Z' },
    latestAssistantUpdatedAt: '2026-12-10T02:55:00.000Z',
    lastVisitedAt: '2026-12-10T02:50:00.000Z',
    nowMs,
  });
  assert.equal(c.bucket, 'done');
  assert.equal(c.visualStatus, 'done-unread');
  assert.equal(c.statusLabel, 'Done · Unread');
  assert.equal(c.isUnread, true);

  // Done · Unread via latestRun.completedAt > lastVisitedAt (even if assistant timestamp wasn't later)
  c = classifyThread({
    latestRun: { status: 'completed', completedAt: '2026-12-10T02:57:00.000Z' },
    latestAssistantUpdatedAt: '2026-12-10T02:49:00.000Z',
    lastVisitedAt: '2026-12-10T02:52:00.000Z',
    nowMs,
  });
  assert.equal(c.visualStatus, 'done-unread');
  assert.equal(c.isUnread, true);

  // Done · Unread via lastSnoozeWakeAt > lastVisitedAt
  c = classifyThread({
    latestRun: { status: 'completed', completedAt: '2026-12-10T02:40:00.000Z' },
    lastSnoozeWakeAt: '2026-12-10T02:59:00.000Z',
    lastVisitedAt: '2026-12-10T02:55:00.000Z',
    nowMs,
  });
  assert.equal(c.visualStatus, 'done-unread');
  assert.equal(c.isUnread, true);

  // Done · Unread via lastVisitedAt === null (e.g. thread.mark-unread)
  c = classifyThread({
    latestRun: { status: 'completed', completedAt: '2026-12-10T02:50:00.000Z' },
    lastVisitedAt: null,
    nowMs,
  });
  assert.equal(c.visualStatus, 'done-unread');
  assert.equal(c.isUnread, true);

  // Done · Read when lastVisitedAt >= latestActivityAt (handles millisecond/timezone differences via Date.parse)
  c = classifyThread({
    latestRun: { status: 'completed', completedAt: '2026-12-10T02:50:00.000Z' },
    latestAssistantUpdatedAt: '2026-12-10T02:50:00.000Z',
    lastVisitedAt: '2026-12-10T10:50:00.000+08:00',
    nowMs,
  });
  assert.equal(c.bucket, 'done');
  assert.equal(c.visualStatus, 'done-read');
  assert.equal(c.statusLabel, 'Done · Read');
  assert.equal(c.isUnread, false);

  // Settled never leaks into done-unread even if lastVisitedAt is null
  c = classifyThread({
    latestRun: { status: 'completed', completedAt: '2026-12-10T02:55:00.000Z' },
    settledAt: '2026-12-10T02:58:00.000Z',
    lastVisitedAt: null,
    nowMs,
  });
  assert.equal(c.bucket, 'settled');
  assert.equal(c.visualStatus, 'settled');
  assert.equal(c.isSettled, true);
  assert.equal(c.isUnread, false);

  // Snoozed -> settled
  c = classifyThread({
    latestRun: { status: 'completed', completedAt: '2026-12-10T02:55:00.000Z' },
    snoozedUntil: '2026-12-10T04:00:00.000Z',
    nowMs,
  });
  assert.equal(c.visualStatus, 'settled');
  assert.equal(c.statusLabel, 'Snoozed');
  assert.equal(c.isSnoozed, true);

  // Expired snooze returns to done-unread / done-read
  c = classifyThread({
    latestRun: { status: 'completed', completedAt: '2026-12-10T01:55:00.000Z' },
    snoozedUntil: '2026-12-10T02:00:00.000Z',
    lastVisitedAt: '2026-12-10T01:56:00.000Z',
    nowMs,
  });
  assert.equal(c.visualStatus, 'done-read');
  assert.equal(c.isSnoozed, false);

  // Archived takes top precedence and never leaks into done-unread
  c = classifyThread({
    archivedAt: '2026-12-10T02:00:00.000Z',
    runningRun: { status: 'running' },
    latestRun: { status: 'completed', completedAt: '2026-12-10T01:55:00.000Z' },
    lastVisitedAt: null,
    nowMs,
  });
  assert.equal(c.bucket, 'archived');
  assert.equal(c.visualStatus, 'archived');
  assert.equal(c.isUnread, false);
});

test('computeStatusChangedAt & statusOrderTracker keep card order stable until visualStatus changes', () => {
  // 1. computeStatusChangedAt uses status-entry timestamps rather than updatedAt
  assert.equal(
    computeStatusChangedAt({
      visualStatus: 'working',
      runningRun: { status: 'running', startedAt: '2026-12-10T04:10:00.000Z' },
      activeSubagents: [{ startedAt: '2026-12-10T04:11:00.000Z' }],
      latestAssistantCreatedAt: '2026-12-10T04:12:00.000Z',
      createdAt: '2026-12-10T04:00:00.000Z',
    }),
    '2026-12-10T04:10:00.000Z'
  );
  assert.equal(
    computeStatusChangedAt({
      visualStatus: 'working',
      runningRun: null,
      activeSubagents: [
        { startedAt: '2026-12-10T04:15:00.000Z' },
        { startedAt: '2026-12-10T04:12:00.000Z' },
      ],
      createdAt: '2026-12-10T04:00:00.000Z',
    }),
    '2026-12-10T04:12:00.000Z'
  );
  assert.equal(
    computeStatusChangedAt({
      visualStatus: 'attention',
      pendingRequests: [{ createdAt: '2026-12-10T04:20:00.000Z' }],
      runningRun: { status: 'running', startedAt: '2026-12-10T04:10:00.000Z' },
      createdAt: '2026-12-10T04:00:00.000Z',
    }),
    '2026-12-10T04:20:00.000Z'
  );
  assert.equal(
    computeStatusChangedAt({
      visualStatus: 'done-unread',
      latestRun: { status: 'completed', completedAt: '2026-12-10T04:25:00.000Z' },
      lastSnoozeWakeAt: '2026-12-10T04:26:00.000Z',
      createdAt: '2026-12-10T04:00:00.000Z',
    }),
    '2026-12-10T04:26:00.000Z'
  );
  assert.equal(
    computeStatusChangedAt({
      visualStatus: 'done-read',
      lastVisitedAt: '2026-12-10T04:30:00.000Z',
      latestRun: { status: 'completed', completedAt: '2026-12-10T04:25:00.000Z' },
      createdAt: '2026-12-10T04:00:00.000Z',
    }),
    '2026-12-10T04:30:00.000Z'
  );
  assert.equal(
    computeStatusChangedAt({
      visualStatus: 'settled',
      settledAt: '2026-12-10T04:35:00.000Z',
      createdAt: '2026-12-10T04:00:00.000Z',
    }),
    '2026-12-10T04:35:00.000Z'
  );
  assert.equal(
    computeStatusChangedAt({
      visualStatus: 'archived',
      archivedAt: '2026-12-10T04:40:00.000Z',
      createdAt: '2026-12-10T04:00:00.000Z',
    }),
    '2026-12-10T04:40:00.000Z'
  );

  // 2. Order stays frozen across message/preview/activeStartedAt updates while status is unchanged
  const tracker = createStatusOrderTracker();
  const baseThreads = [
    {
      threadId: 't1',
      visualStatus: 'working',
      isPinned: false,
      statusChangedAt: '2026-12-10T04:00:00.000Z',
      updatedAt: '2026-12-10T04:01:00.000Z',
    },
    {
      threadId: 't2',
      visualStatus: 'working',
      isPinned: false,
      statusChangedAt: '2026-12-10T04:05:00.000Z',
      updatedAt: '2026-12-10T04:05:00.000Z',
    },
    {
      threadId: 't3',
      visualStatus: 'done-read',
      isPinned: false,
      statusChangedAt: '2026-12-10T04:03:00.000Z',
      lastVisitedAt: '2026-12-10T04:03:00.000Z',
      updatedAt: '2026-12-10T04:03:00.000Z',
    },
    {
      threadId: 't4',
      visualStatus: 'done-read',
      isPinned: false,
      statusChangedAt: '2026-12-10T04:06:00.000Z',
      lastVisitedAt: '2026-12-10T04:06:00.000Z',
      updatedAt: '2026-12-10T04:06:00.000Z',
    },
  ];

  tracker.sync(baseThreads, Date.parse('2026-12-10T04:06:30.000Z'));
  assert.deepEqual(
    sortStickyNotes(baseThreads, tracker).map((t) => t.threadId),
    ['t2', 't1', 't4', 't3']
  );

  // Parallel message / chained-turn / preview updates on t1 + revisiting t3 do NOT change order
  const msgUpdatedThreads = [
    {
      ...baseThreads[0],
      statusChangedAt: '2026-12-10T04:09:00.000Z',
      activeStartedAt: '2026-12-10T04:09:00.000Z',
      updatedAt: '2026-12-10T04:09:00.000Z',
      latestAssistantPreview: 'Streaming step 12...',
    },
    baseThreads[1],
    {
      ...baseThreads[2],
      statusChangedAt: '2026-12-10T04:09:30.000Z',
      lastVisitedAt: '2026-12-10T04:09:30.000Z',
      updatedAt: '2026-12-10T04:09:30.000Z',
    },
    baseThreads[3],
  ];
  tracker.sync(msgUpdatedThreads, Date.parse('2026-12-10T04:09:35.000Z'));
  assert.deepEqual(
    sortStickyNotes(msgUpdatedThreads, tracker).map((t) => t.threadId),
    ['t2', 't1', 't4', 't3']
  );

  // 3. Status transitions immediately reorder cards into front of target status group
  const t1FinishedThreads = [
    {
      ...msgUpdatedThreads[0],
      visualStatus: 'done-unread',
      statusChangedAt: '2026-12-10T04:10:00.000Z',
    },
    msgUpdatedThreads[1],
    msgUpdatedThreads[2],
    msgUpdatedThreads[3],
  ];
  tracker.sync(t1FinishedThreads, Date.parse('2026-12-10T04:10:01.000Z'));
  assert.deepEqual(
    sortStickyNotes(t1FinishedThreads, tracker).map((t) => t.threadId),
    ['t2', 't1', 't4', 't3']
  );

  // t1 visited -> moves from done-unread to front of done-read (ahead of t4)
  const t1ReadThreads = [
    {
      ...t1FinishedThreads[0],
      visualStatus: 'done-read',
      statusChangedAt: '2026-12-10T04:11:00.000Z',
    },
    t1FinishedThreads[1],
    t1FinishedThreads[2],
    t1FinishedThreads[3],
  ];
  tracker.sync(t1ReadThreads, Date.parse('2026-12-10T04:11:01.000Z'));
  assert.deepEqual(
    sortStickyNotes(t1ReadThreads, tracker).map((t) => t.threadId),
    ['t2', 't1', 't4', 't3']
  );

  // t3 starts working again -> moves from done-read to front of working (ahead of t2)
  const t3RestartedThreads = [
    t1ReadThreads[0],
    t1ReadThreads[1],
    {
      ...t1ReadThreads[2],
      visualStatus: 'working',
      statusChangedAt: '2026-12-10T04:12:00.000Z',
    },
    t1ReadThreads[3],
  ];
  tracker.sync(t3RestartedThreads, Date.parse('2026-12-10T04:12:01.000Z'));
  assert.deepEqual(
    sortStickyNotes(t3RestartedThreads, tracker).map((t) => t.threadId),
    ['t3', 't2', 't1', 't4']
  );
});

test('computeFlipDurationMs scales monotonically with distance, clamps bounds, and boosts status elevation', () => {
  assert.equal(computeFlipDurationMs(0), 240);
  assert.equal(computeFlipDurationMs(-50), 240);
  assert.equal(computeFlipDurationMs(Number.NaN), 240);
  assert.equal(computeFlipDurationMs(2000), 520);

  const shortDist = computeFlipDurationMs(150);
  const midDist = computeFlipDurationMs(500);
  const longDist = computeFlipDurationMs(1000);
  assert.ok(shortDist < midDist && midDist < longDist);
  assert.equal(shortDist, 246);
  assert.equal(midDist, 330);

  assert.equal(computeFlipDurationMs(300, false), 282);
  assert.equal(computeFlipDurationMs(300, true), 342);
  assert.equal(computeFlipDurationMs(2000, true), 560);
});

test('parsePlanSummary computes step counts, percentages, and current step text', () => {
  const plan = parsePlanSummary(
    {
      plan_id: 'plan-1',
      run_id: 'run-1',
      kind: 'todo_list',
      status: 'active',
      payload: {
        steps: [
          { id: '1', text: 'Inspect DB', status: 'completed', durationMs: 1200 },
          { id: '2', text: 'Write API', status: 'in_progress' },
          { id: '3', text: 'Run tests', status: 'pending' },
          { id: '4', text: 'Verify UI', status: 'done' },
        ],
      },
    },
    { isWorking: true }
  );

  assert.equal(plan.completed, 2);
  assert.equal(plan.inProgress, 1);
  assert.equal(plan.total, 4);
  assert.equal(plan.percent, 50);
  assert.equal(plan.currentStepText, 'Write API');

  const idlePlan = parsePlanSummary(
    {
      status: 'completed',
      payload: {
        steps: [
          { id: '1', text: 'Step 1', status: 'completed' },
          { id: '2', text: 'Step 2', status: 'pending' },
        ],
      },
    },
    { isWorking: false }
  );
  assert.equal(idlePlan.currentStepText, null);
});

test('stripMarkdownPreview & escapeHtml sanitize and truncate cleanly', () => {
  const md = '## ✅ **Summary**\nSee [MR !12](https://example.com/mr/12) and `code()`.\n```js\nconst x = 1;\n```\nDone!';
  const stripped = stripMarkdownPreview(md, 90);
  assert.ok(!stripped.includes('**'));
  assert.ok(!stripped.includes('```'));
  assert.ok(stripped.includes('MR !12'));
  assert.ok(stripped.includes('[code]'));

  const truncated = stripMarkdownPreview('word '.repeat(60), 40);
  assert.ok(truncated.length <= 40);
  assert.ok(truncated.endsWith('…'));

  assert.equal(stripMarkdownPreview('See [wiki](https://en.wikipedia.org/wiki/Foo_(bar)) ok'), 'See wiki ok');
  assert.equal(stripMarkdownPreview('Img: ![alt](https://example.com/a.png)!'), 'Img: alt!');

  const unclosedLink = `[link](https://example.com/${'a'.repeat(500)}`;
  const repeatedUnclosed = `${'[x]('.repeat(200)}${'a'.repeat(200)}`;
  const t0 = performance.now();
  const unclosedOut = stripMarkdownPreview(unclosedLink, 80);
  const repeatedOut = stripMarkdownPreview(repeatedUnclosed, 80);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 50, `Expected linear-time link stripping < 50ms, got ${elapsedMs.toFixed(2)}ms`);
  assert.ok(unclosedOut.length > 0 && unclosedOut.length <= 80);
  assert.ok(repeatedOut.length > 0 && repeatedOut.length <= 80);

  assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
});

test('real read-only SQLite snapshot is fast, valid, and exposes visualStatus counts', { skip: !fs.existsSync(REAL_DB) }, () => {
  const store = createT3Store();
  try {
    const fp = store.getFingerprint();
    assert.ok(typeof fp === 'string' && fp.length > 0);

    const t0 = performance.now();
    const snap = store.getBoardSnapshot();
    const elapsedMs = performance.now() - t0;

    assert.ok(elapsedMs < 100, `Expected getBoardSnapshot() < 100ms, got ${elapsedMs.toFixed(2)}ms`);
    assert.ok(snap.environmentId.length > 0);
    assert.ok(Array.isArray(snap.projects) && snap.projects.length > 0);
    assert.ok(Array.isArray(snap.threads) && snap.threads.length > 0);
    assert.equal(typeof snap.stats.working, 'number');
    assert.equal(typeof snap.stats.done, 'number');
    assert.equal(typeof snap.stats.doneUnread, 'number');
    assert.equal(typeof snap.stats.doneRead, 'number');
    assert.equal(snap.stats.done, snap.stats.doneUnread + snap.stats.doneRead);
    assert.equal(typeof snap.stats.settled, 'number');

    for (const th of snap.threads) {
      assert.ok(VALID_VISUAL_STATUSES.has(th.visualStatus), `Unexpected visualStatus: ${th.visualStatus}`);
      assert.ok(th.statusChangedAt === null || typeof th.statusChangedAt === 'string');
    }

    for (const st of snap.scheduledTasks) {
      assert.equal('webhookToken' in st, false);
      assert.equal('webhookSecret' in st, false);
      assert.equal('webhook_token' in st, false);
      assert.equal('webhook_secret' in st, false);
    }

    const firstThread = snap.threads[0];
    assert.ok(store.hasThread(firstThread.threadId));
    assert.ok(firstThread.desktopUrl.startsWith('t3code://threads/'));
    assert.ok(firstThread.webUrl.startsWith('https://app.t3.codes/threads/'));

    const detail = store.getThreadDetail(firstThread.threadId);
    assert.equal(detail.thread.threadId, firstThread.threadId);
    assert.ok(Array.isArray(detail.messages));
    assert.ok(Array.isArray(detail.runs));
  } finally {
    store.close();
  }
});

test('HTTP & SSE server integration test on ephemeral port serves T3 Deck UI', { skip: !fs.existsSync(REAL_DB) }, async () => {
  const openedUrls = [];
  const store = createT3Store();
  const boardServer = createBoardServer({
    store,
    host: '127.0.0.1',
    port: 0,
    pollMs: 5000,
    heartbeatMs: 5000,
    openUrl: async (url) => {
      openedUrls.push(url);
    },
  });

  const addr = await boardServer.start();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const indexRes = await fetch(`${baseUrl}/`);
    assert.equal(indexRes.status, 200);
    assert.match(indexRes.headers.get('content-type') || '', /text\/html/);
    const indexHtml = await indexRes.text();
    assert.ok(indexHtml.includes('T3 Deck'));
    assert.ok(indexHtml.includes('kpi-done-unread'));
    assert.ok(indexHtml.includes('kpi-done-read'));
    assert.ok(indexHtml.includes('All Notes'));
    assert.ok(indexHtml.includes('By Status'));
    assert.ok(indexHtml.includes('By Project'));

    const cssRes = await fetch(`${baseUrl}/app.css`);
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get('content-type') || '', /text\/css/);

    const jsRes = await fetch(`${baseUrl}/app.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get('content-type') || '', /javascript/);

    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.port, addr.port);

    const boardRes = await fetch(`${baseUrl}/api/board`);
    assert.equal(boardRes.status, 200);
    const board = await boardRes.json();
    assert.ok(board.threads.length > 0);
    const realThreadId = board.threads[0].threadId;

    const detailRes = await fetch(`${baseUrl}/api/thread/${encodeURIComponent(realThreadId)}`);
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    assert.equal(detail.thread.threadId, realThreadId);

    const missingRes = await fetch(`${baseUrl}/api/thread/nonexistent-thread-xyz`);
    assert.equal(missingRes.status, 404);

    const sseFrame = await new Promise((resolve, reject) => {
      const req = http.get(`${baseUrl}/api/stream`, (res) => {
        assert.equal(res.statusCode, 200);
        assert.match(res.headers['content-type'] || '', /text\/event-stream/);
        let buf = '';
        res.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          if (buf.includes('\n\n')) {
            req.destroy();
            resolve(buf);
          }
        });
      });
      req.on('error', (err) => {
        if (err.code !== 'ECONNRESET') reject(err);
      });
      setTimeout(() => {
        req.destroy();
        reject(new Error('Timed out waiting for SSE snapshot'));
      }, 3000);
    });
    assert.ok(sseFrame.startsWith('event: snapshot\ndata: '));

    const openValidRes = await fetch(`${baseUrl}/api/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadId: realThreadId }),
    });
    assert.equal(openValidRes.status, 200);
    const openValidData = await openValidRes.json();
    assert.equal(openValidData.ok, true);
    assert.equal(openedUrls.length, 1);
    assert.ok(openedUrls[0].startsWith('t3code://threads/'));

    const openNewRes = await fetch(`${baseUrl}/api/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'new' }),
    });
    assert.equal(openNewRes.status, 200);
    assert.equal(openedUrls[1], 't3code://new');

    const openUnknownRes = await fetch(`${baseUrl}/api/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadId: 'not-a-real-thread-id' }),
    });
    assert.equal(openUnknownRes.status, 404);

    const openInjectionRes = await fetch(`${baseUrl}/api/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'file:///System/Applications/Calculator.app' }),
    });
    assert.equal(openInjectionRes.status, 400);
    assert.equal(openedUrls.length, 2);
  } finally {
    await boardServer.shutdown();
  }
});

test('server client deep-link mode (Docker) returns t3code:// URL without invoking host open', { skip: !fs.existsSync(REAL_DB) }, async () => {
  let hostOpenCalled = false;
  const store = createT3Store();
  const boardServer = createBoardServer({
    store,
    host: '127.0.0.1',
    port: 0,
    pollMs: 5000,
    heartbeatMs: 5000,
    canHostOpen: false,
    openUrl: async () => {
      hostOpenCalled = true;
    },
  });

  const addr = await boardServer.start();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.canHostOpen, false);

    const openNewRes = await fetch(`${baseUrl}/api/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'new' }),
    });
    assert.equal(openNewRes.status, 200);
    const data = await openNewRes.json();
    assert.equal(data.ok, true);
    assert.equal(data.mode, 'client');
    assert.equal(data.url, 't3code://new');
    assert.equal(hostOpenCalled, false);

    const unknownRes = await fetch(`${baseUrl}/api/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadId: 'nonexistent-thread-xyz' }),
    });
    assert.equal(unknownRes.status, 404);

    const badRes = await fetch(`${baseUrl}/api/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'invalid' }),
    });
    assert.equal(badRes.status, 400);
  } finally {
    await boardServer.shutdown();
  }
});

test('formatModelShort formats public provider/model identifiers generically', () => {
  assert.equal(formatModelShort('openai/gpt-4o-latest'), 'GPT 4o');
  assert.equal(formatModelShort('o3-mini'), 'O3 Mini');
  assert.equal(formatModelShort('claude-3-7-sonnet-20250219'), 'Claude 3 7 Sonnet');
  assert.equal(formatModelShort('gemini-2.5-pro-preview'), 'Gemini 2.5 Pro');
  assert.equal(formatModelShort('custom-orchestrator'), 'Custom Orch');
  assert.equal(formatModelShort(''), '');
  assert.equal(formatModelShort(null), '');
});

function seedSyntheticT3Home(rootDir) {
  const userdataDir = path.join(rootDir, 'userdata');
  fs.mkdirSync(userdataDir, { recursive: true });
  fs.writeFileSync(path.join(userdataDir, 'environment-id'), 'env-synthetic-01\n', 'utf8');
  fs.writeFileSync(
    path.join(userdataDir, 'server-runtime.json'),
    JSON.stringify({ origin: 'http://127.0.0.1:3773' }),
    'utf8'
  );

  const dbPath = path.join(userdataDir, 'statev2.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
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

  db.prepare(`INSERT INTO orchestration_v2_projection_metadata VALUES ('thread-projections', 2, 42, '2026-12-10T05:00:00.000Z')`).run();
  db.prepare(`INSERT INTO projection_projects VALUES ('proj-1', 'demo-app', '/tmp/demo-app', '{}', '2026-12-10T01:00:00.000Z', '2026-12-10T05:00:00.000Z', NULL, NULL, NULL)`).run();

  const insertThread = db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, 'openai', 'full-access', 'default', NULL, ?, ?, ?, NULL, ?, 'openai')`);
  const insertRun = db.prepare(`INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, 'openai', NULL, ?, ?, ?, ?, 'openai')`);
  const insertMsg = db.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?)`);

  // 1. Attention thread (pending request)
  insertThread.run('th-attention', 'proj-1', 'Approve deployment PR', '2026-12-10T04:00:00.000Z', '2026-12-10T04:50:00.000Z', null, JSON.stringify({ lastVisitedAt: '2026-12-10T04:40:00.000Z', branch: 'feat/ci' }));
  insertRun.run('run-att', 'th-attention', 1, 'waiting', '2026-12-10T04:45:00.000Z', null, JSON.stringify({ startedAt: '2026-12-10T04:45:00.000Z', modelSelection: { model: 'gpt-4o' } }));
  db.prepare(`INSERT INTO orchestration_v2_projection_runtime_requests VALUES ('req-1', 'th-attention', 'n1', NULL, 'approval', 'pending', '2026-12-10T04:50:00.000Z', NULL, ?)`).run(
    JSON.stringify({ title: 'Run integration tests?' })
  );

  // 2. Working thread with subagent, plan, and PR
  insertThread.run('th-working', 'proj-1', 'Implement dashboard tests', '2026-12-10T04:10:00.000Z', '2026-12-10T04:58:00.000Z', null, JSON.stringify({
    lastVisitedAt: '2026-12-10T04:55:00.000Z',
    issues: [{ tracker: 'github', key: 'ISSUE-42', title: 'Add CI tests', url: 'https://github.com/example/repo/issues/42' }],
  }));
  insertRun.run('run-work', 'th-working', 2, 'running', '2026-12-10T04:56:00.000Z', null, JSON.stringify({ startedAt: '2026-12-10T04:56:00.000Z', modelSelection: { model: 'claude-sonnet-4' } }));
  insertMsg.run('msg-w1', 'th-working', 'run-work', 'user', 0, '2026-12-10T04:56:00.000Z', '2026-12-10T04:56:00.000Z', JSON.stringify({ text: 'Add self-contained SQLite tests' }));
  insertMsg.run('msg-w2', 'th-working', 'run-work', 'assistant', 1, '2026-12-10T04:57:00.000Z', '2026-12-10T04:58:00.000Z', JSON.stringify({ text: 'Writing fixture schema...', streaming: true }));
  db.prepare(`INSERT INTO orchestration_v2_projection_plans VALUES ('plan-w', 'th-working', 'run-work', 'n2', 'todo_list', 'active', ?)`).run(
    JSON.stringify({ steps: [{ id: '1', text: 'Create schema', status: 'completed' }, { id: '2', text: 'Run tests', status: 'in_progress' }] })
  );
  db.prepare(`INSERT INTO projection_thread_pull_requests VALUES ('th-working', 'github.com', 'example/demo-app', 19, 'https://github.com/example/demo-app/pull/19', 'branch', '2026-12-10T04:50:00.000Z', ?)`).run(
    JSON.stringify({ state: 'open', isDraft: false, title: 'Add synthetic CI suite', checksState: 'passing', additions: 120, deletions: 4, changedFiles: 2 })
  );
  db.prepare(`INSERT INTO orchestration_v2_projection_subagents VALUES ('sa-1', 'th-working', 'run-work', 'n2', 'openai', NULL, 'thread:subagent:sa1', 'tool', 'running', '2026-12-10T04:57:00.000Z', NULL, '2026-12-10T04:57:30.000Z', ?, 'openai', 'openai')`).run(
    JSON.stringify({ title: 'Schema Checker', model: 'gpt-4o-mini' })
  );
  insertThread.run('thread:subagent:sa1', 'proj-1', 'Schema Checker', '2026-12-10T04:57:00.000Z', '2026-12-10T04:57:30.000Z', null, JSON.stringify({
    lineage: { parentThreadId: 'th-working', relationshipToParent: 'subagent', rootThreadId: 'th-working' },
  }));

  // 3. Done · Unread
  insertThread.run('th-unread', 'proj-1', 'Refactor CSS grid', '2026-12-10T03:00:00.000Z', '2026-12-10T04:30:00.000Z', null, JSON.stringify({ lastVisitedAt: '2026-12-10T04:00:00.000Z' }));
  insertRun.run('run-unr', 'th-unread', 1, 'completed', '2026-12-10T04:20:00.000Z', '2026-12-10T04:30:00.000Z', JSON.stringify({ startedAt: '2026-12-10T04:20:00.000Z', completedAt: '2026-12-10T04:30:00.000Z', modelSelection: { model: 'gemini-2.5-pro' } }));
  insertMsg.run('msg-u1', 'th-unread', 'run-unr', 'assistant', 0, '2026-12-10T04:30:00.000Z', '2026-12-10T04:30:00.000Z', JSON.stringify({ text: 'Completed responsive grid cleanup.' }));

  // 4. Done · Read
  insertThread.run('th-read', 'proj-1', 'Audit build scripts', '2026-12-10T02:00:00.000Z', '2026-12-10T03:15:00.000Z', null, JSON.stringify({ lastVisitedAt: '2026-12-10T03:15:00.000Z' }));
  insertRun.run('run-rd', 'th-read', 1, 'completed', '2026-12-10T03:00:00.000Z', '2026-12-10T03:10:00.000Z', JSON.stringify({ startedAt: '2026-12-10T03:00:00.000Z', completedAt: '2026-12-10T03:10:00.000Z' }));

  // 5. Settled
  insertThread.run('th-settled', 'proj-1', 'Old cleanup', '2026-12-10T01:00:00.000Z', '2026-12-10T02:00:00.000Z', null, JSON.stringify({ settledAt: '2026-12-10T02:00:00.000Z', lastVisitedAt: '2026-12-10T02:00:00.000Z' }));
  insertRun.run('run-set', 'th-settled', 1, 'completed', '2026-12-10T01:30:00.000Z', '2026-12-10T01:55:00.000Z', JSON.stringify({ startedAt: '2026-12-10T01:30:00.000Z', completedAt: '2026-12-10T01:55:00.000Z' }));

  // 6. Archived
  insertThread.run('th-archived', 'proj-1', 'Archived scratch', '2026-12-10T00:10:00.000Z', '2026-12-10T00:20:00.000Z', '2026-12-10T00:20:00.000Z', JSON.stringify({}));

  // 7. Scheduled task with sensitive fields that must never be leaked
  db.prepare(`
    INSERT INTO scheduled_tasks VALUES (
      'sched-1', 'Daily Health Check', 'Check CI', 1, '{"type":"interval","everyMs":3600000}', 'proj-1', 'th-read',
      '{}', '{}', 'full-access', 'default', 'user', 'ui', '2026-12-10T01:00:00.000Z', '2026-12-10T04:00:00.000Z',
      '2026-12-10T06:00:00.000Z', '2026-12-10T04:00:00.000Z', 'completed', NULL, 5,
      'secret-token-value', 'secret-hmac-value'
    )
  `).run();

  db.close();
}

test('synthetic SQLite fixture works end-to-end across store, HTTP/SSE server, client open mode, and missing DB 503', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3-deck-ci-'));
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3-deck-missing-'));
  seedSyntheticT3Home(tmpDir);

  const openedUrls = [];
  const store = createT3Store({ t3Home: tmpDir, reopenOnWalChange: true });
  const boardServer = createBoardServer({
    store,
    host: '127.0.0.1',
    port: 0,
    pollMs: 5000,
    heartbeatMs: 5000,
    openUrl: async (url) => {
      openedUrls.push(url);
    },
  });

  const dockerStore = createT3Store({ t3Home: tmpDir, reopenOnWalChange: true });
  const dockerServer = createBoardServer({
    store: dockerStore,
    host: '127.0.0.1',
    port: 0,
    pollMs: 5000,
    heartbeatMs: 5000,
    canHostOpen: false,
  });

  const missingStore = createT3Store({ t3Home: emptyDir });
  const missingServer = createBoardServer({
    store: missingStore,
    host: '127.0.0.1',
    port: 0,
    pollMs: 5000,
    heartbeatMs: 5000,
  });

  try {
    const addr = await boardServer.start();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.dbExists, true);
    assert.equal(health.environmentId, 'env-synthetic-01');

    const board = await (await fetch(`${baseUrl}/api/board`)).json();
    assert.equal(board.stats.attention, 1);
    assert.equal(board.stats.working, 1);
    assert.equal(board.stats.doneUnread, 1);
    assert.equal(board.stats.doneRead, 1);
    assert.equal(board.stats.settled, 1);
    assert.equal(board.stats.archived, 1);
    assert.equal(board.stats.totalSubagents, 1);
    assert.equal(board.scheduledTasks.length, 1);
    assert.equal('webhookToken' in board.scheduledTasks[0], false);
    assert.equal('webhookSecret' in board.scheduledTasks[0], false);

    const working = board.threads.find((t) => t.threadId === 'th-working');
    assert.equal(working.visualStatus, 'working');
    assert.equal(working.modelShort, 'Claude Sonnet 4');
    assert.equal(working.statusChangedAt, '2026-12-10T04:56:00.000Z');
    assert.equal(working.pullRequests.length, 1);

    const detailRes = await fetch(`${baseUrl}/api/thread/th-working`);
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    assert.equal(detail.messages.length, 2);
    assert.equal(detail.subagents.length, 1);

    const indexHtml = await (await fetch(`${baseUrl}/`)).text();
    assert.ok(indexHtml.includes('Search notes, PRs, issues'));
    assert.equal(indexHtml.includes('btn-new-thread'), false);

    const sseFrame = await new Promise((resolve, reject) => {
      const req = http.get(`${baseUrl}/api/stream`, (res) => {
        let buf = '';
        res.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          if (buf.includes('\n\n')) {
            req.destroy();
            resolve(buf);
          }
        });
      });
      req.on('error', (err) => {
        if (err.code !== 'ECONNRESET') reject(err);
      });
      setTimeout(() => {
        req.destroy();
        reject(new Error('SSE timeout'));
      }, 3000);
    });
    assert.ok(sseFrame.startsWith('event: snapshot\ndata: '));

    const openRes = await fetch(`${baseUrl}/api/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadId: 'th-working' }),
    });
    assert.equal(openRes.status, 200);
    assert.equal(openedUrls[0], 't3code://threads/env-synthetic-01/th-working');

    // Verify Docker client mode without host open
    const dockerAddr = await dockerServer.start();
    const dockerOpen = await (
      await fetch(`http://127.0.0.1:${dockerAddr.port}/api/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'new' }),
      })
    ).json();
    assert.equal(dockerOpen.ok, true);
    assert.equal(dockerOpen.mode, 'client');
    assert.equal(dockerOpen.url, 't3code://new');

    // Verify missing database reports dbExists: false on /api/health and 503 on /api/board
    const missingAddr = await missingServer.start();
    const missingHealth = await (await fetch(`http://127.0.0.1:${missingAddr.port}/api/health`)).json();
    assert.equal(missingHealth.ok, true);
    assert.equal(missingHealth.dbExists, false);
    const missingBoardRes = await fetch(`http://127.0.0.1:${missingAddr.port}/api/board`);
    assert.equal(missingBoardRes.status, 503);
  } finally {
    await boardServer.shutdown();
    await dockerServer.shutdown();
    await missingServer.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('theme helpers resolve auto, manual overrides, and system preferences safely', () => {
  assert.equal(normalizeThemePreference('auto'), 'auto');
  assert.equal(normalizeThemePreference('light'), 'light');
  assert.equal(normalizeThemePreference('dark'), 'dark');
  for (const invalid of [undefined, null, 'system', '', 123]) {
    assert.equal(normalizeThemePreference(invalid), 'auto');
  }

  assert.equal(resolveTheme('auto', true), 'dark');
  assert.equal(resolveTheme('auto', false), 'light');
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('light', false), 'light');
  assert.equal(resolveTheme('dark', true), 'dark');
  assert.equal(resolveTheme('dark', false), 'dark');
  assert.equal(resolveTheme('unknown', false), 'light');

  assert.equal(
    getSystemPrefersDark((q) => ({ matches: q === '(prefers-color-scheme: dark)' })),
    true
  );
  assert.equal(
    getSystemPrefersDark((q) => ({ matches: q === '(prefers-color-scheme: light)' })),
    false
  );
  assert.equal(getSystemPrefersDark(() => ({ matches: false })), true);
  assert.equal(getSystemPrefersDark(null), true);
});

test('public and demo HTML pages expose 3-way Auto/Light/Dark segmented theme control', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  for (const relPath of ['public/index.html', 'docs/index.html']) {
    const html = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
    assert.ok(html.includes('id="theme-segmented"'), `${relPath} missing #theme-segmented`);
    assert.ok(html.includes('id="theme-seg-indicator"'), `${relPath} missing #theme-seg-indicator`);
    assert.ok(html.includes('data-theme-choice="auto"'), `${relPath} missing auto choice`);
    assert.ok(html.includes('data-theme-choice="light"'), `${relPath} missing light choice`);
    assert.ok(html.includes('data-theme-choice="dark"'), `${relPath} missing dark choice`);
    assert.equal(html.includes('id="btn-theme"'), false, `${relPath} still contains #btn-theme`);
    assert.equal(html.includes('id="theme-icon"'), false, `${relPath} still contains #theme-icon`);
  }
});

test('By Project layout helpers normalize orientation/wrap and map all 2x2 combinations', () => {
  assert.equal(normalizeProjectOrientation('horizontal'), 'horizontal');
  assert.equal(normalizeProjectOrientation('vertical'), 'vertical');
  for (const invalid of [undefined, null, 'diagonal', '', 123]) {
    assert.equal(normalizeProjectOrientation(invalid), 'horizontal');
  }

  assert.equal(normalizeProjectWrap(true), true);
  assert.equal(normalizeProjectWrap(false), false);
  for (const invalid of [undefined, null, 'false', 0, 1]) {
    assert.equal(normalizeProjectWrap(invalid), true);
  }

  assert.deepEqual(
    getProjectLayoutClasses({ orientation: 'horizontal', wrap: true, compact: false }),
    {
      orientation: 'horizontal',
      wrap: true,
      boardClass: 'project-board is-horizontal is-wrap',
      shelfClass: 'note-shelf project-shelf',
    }
  );
  assert.deepEqual(
    getProjectLayoutClasses({ orientation: 'horizontal', wrap: false, compact: false }),
    {
      orientation: 'horizontal',
      wrap: false,
      boardClass: 'project-board is-horizontal is-nowrap',
      shelfClass: 'note-shelf project-shelf',
    }
  );
  assert.deepEqual(
    getProjectLayoutClasses({ orientation: 'vertical', wrap: true, compact: true }),
    {
      orientation: 'vertical',
      wrap: true,
      boardClass: 'project-board is-vertical is-wrap is-compact',
      shelfClass: 'note-shelf project-shelf',
    }
  );
  assert.deepEqual(
    getProjectLayoutClasses({ orientation: 'vertical', wrap: false, compact: true }),
    {
      orientation: 'vertical',
      wrap: false,
      boardClass: 'project-board is-vertical is-nowrap is-compact',
      shelfClass: 'note-shelf project-shelf',
    }
  );
  assert.deepEqual(getProjectLayoutClasses(), {
    orientation: 'horizontal',
    wrap: true,
    boardClass: 'project-board is-horizontal is-wrap',
    shelfClass: 'note-shelf project-shelf',
  });
});

test('public and demo HTML/CSS expose By Project orientation and no-wrap controls & rules', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  for (const relPath of ['public/index.html', 'docs/index.html']) {
    const html = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
    for (const token of [
      'id="project-layout-controls"',
      'id="project-orient-segmented"',
      'id="project-orient-seg-indicator"',
      'data-project-orientation="horizontal"',
      'data-project-orientation="vertical"',
      'id="btn-project-nowrap"',
      'id="rail-project-options"',
      'id="toggle-project-nowrap"',
      'id="project-orientation-select"',
    ]) {
      assert.ok(html.includes(token), `${relPath} missing ${token}`);
    }
  }
  for (const relPath of ['public/app.css', 'docs/app.css']) {
    const css = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
    assert.ok(css.includes('.project-board.is-horizontal.is-nowrap'), `${relPath} missing .project-board.is-horizontal.is-nowrap`);
    assert.ok(css.includes('.project-board.is-horizontal.is-nowrap .sticky-grid > .sticky-note'), `${relPath} missing horizontal no-wrap flex card rule`);
    assert.ok(css.includes('.project-board.is-vertical'), `${relPath} missing .project-board.is-vertical`);
    assert.ok(css.includes('.project-board.is-vertical .sticky-grid > .sticky-note'), `${relPath} missing vertical flex card rule`);
    assert.ok(css.includes('flex: 0 0 auto;'), `${relPath} missing flex: 0 0 auto; non-shrinking vertical card rule`);
  }
});
