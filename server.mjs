import http from 'node:http';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createT3Store } from './lib/t3-store.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PUBLIC_DIR = path.join(__dirname, 'public');

const STATIC_FILES = new Map([
  ['/', { file: 'index.html', contentType: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', contentType: 'text/html; charset=utf-8' }],
  ['/app.css', { file: 'app.css', contentType: 'text/css; charset=utf-8' }],
  ['/app.js', { file: 'app.js', contentType: 'application/javascript; charset=utf-8' }],
]);

const MAX_OPEN_BODY_BYTES = 4096;

/**
 * Open a validated URL on desktop hosts without invoking a shell.
 * @param {string} url
 * @returns {Promise<void>}
 */
export function defaultOpenUrl(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'linux' ? 'xdg-open' : null;
  if (!cmd) {
    return Promise.reject(new Error(`Host open is not supported on ${process.platform}`));
  }
  return new Promise((resolve, reject) => {
    execFile(cmd, [url], { timeout: 5000 }, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = MAX_OPEN_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

/**
 * Create the T3 Deck HTTP + SSE server.
 * @param {object} [options]
 */
export function createBoardServer(options = {}) {
  const store = options.store || createT3Store();
  const host = options.host || process.env.HOST || '127.0.0.1';
  const port = options.port !== undefined ? Number(options.port) : Number(process.env.PORT || 3774);
  const pollMs = options.pollMs ?? 1000;
  const heartbeatMs = options.heartbeatMs ?? 20000;
  const publicDir = options.publicDir || DEFAULT_PUBLIC_DIR;
  const openUrl = options.openUrl || defaultOpenUrl;
  const defaultCanHostOpen =
    process.env.T3_DOCKER !== '1' &&
    (process.platform === 'darwin' ||
      (process.platform === 'linux' && Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)));
  const canHostOpen = options.canHostOpen ?? (Boolean(options.openUrl) || defaultCanHostOpen);

  const sseClients = new Set();
  let pollTimer = null;
  let heartbeatTimer = null;
  let lastFingerprint = null;
  let lastPayloadJson = null;

  function stopStreamsWatchers() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function broadcastSseSnapshot(jsonPayload) {
    const frame = `event: snapshot\ndata: ${jsonPayload}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
    if (sseClients.size === 0) {
      stopStreamsWatchers();
    }
  }

  function ensureStreamWatchers() {
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        if (sseClients.size === 0) {
          stopStreamsWatchers();
          return;
        }
        try {
          const fp = store.getFingerprint();
          if (fp !== lastFingerprint || !lastPayloadJson) {
            const snapshot = store.getBoardSnapshot();
            lastFingerprint = fp;
            lastPayloadJson = JSON.stringify(snapshot);
            broadcastSseSnapshot(lastPayloadJson);
          }
        } catch (err) {
          const errFrame = `event: error\ndata: ${JSON.stringify({ message: String(err?.message || err) })}\n\n`;
          for (const client of sseClients) {
            try {
              client.write(errFrame);
            } catch {
              sseClients.delete(client);
            }
          }
        }
      }, pollMs);
      pollTimer.unref?.();
    }

    if (!heartbeatTimer) {
      heartbeatTimer = setInterval(() => {
        if (sseClients.size === 0) {
          stopStreamsWatchers();
          return;
        }
        for (const client of sseClients) {
          try {
            client.write(': heartbeat\n\n');
          } catch {
            sseClients.delete(client);
          }
        }
      }, heartbeatMs);
      heartbeatTimer.unref?.();
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method || 'GET';
      const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = parsedUrl.pathname;

      // Health check
      if (method === 'GET' && pathname === '/api/health') {
        const { environmentId } = store.readRuntimeConfig();
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : port;
        sendJson(res, 200, {
          ok: true,
          pid: process.pid,
          port: actualPort,
          runtime: process.env.T3_DOCKER === '1' ? 'docker' : 'host',
          canHostOpen,
          dbPath: store.dbPath,
          dbExists: fsSync.existsSync(store.dbPath),
          environmentId,
        });
        return;
      }

      // Full board snapshot
      if (method === 'GET' && pathname === '/api/board') {
        const snapshot = store.getBoardSnapshot();
        lastFingerprint = store.getFingerprint();
        lastPayloadJson = JSON.stringify(snapshot);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(lastPayloadJson);
        return;
      }

      // Thread detail inspector
      if (method === 'GET' && pathname.startsWith('/api/thread/')) {
        const rawId = pathname.slice('/api/thread/'.length);
        let threadId;
        try {
          threadId = decodeURIComponent(rawId);
        } catch {
          sendJson(res, 400, { error: 'Invalid thread id encoding' });
          return;
        }
        if (!threadId) {
          sendJson(res, 400, { error: 'Thread id is required' });
          return;
        }
        const detail = store.getThreadDetail(threadId);
        if (!detail) {
          sendJson(res, 404, { error: 'Thread not found' });
          return;
        }
        sendJson(res, 200, detail);
        return;
      }

      // Server-Sent Events live stream
      if (method === 'GET' && pathname === '/api/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });

        const fp = store.getFingerprint();
        if (fp !== lastFingerprint || !lastPayloadJson) {
          const snapshot = store.getBoardSnapshot();
          lastFingerprint = fp;
          lastPayloadJson = JSON.stringify(snapshot);
        }

        res.write(`event: snapshot\ndata: ${lastPayloadJson}\n\n`);
        sseClients.add(res);
        ensureStreamWatchers();

        req.on('close', () => {
          sseClients.delete(res);
          if (sseClients.size === 0) {
            stopStreamsWatchers();
          }
        });
        return;
      }

      // Safe deep-link opener for T3 Desktop
      if (method === 'POST' && pathname === '/api/open') {
        const body = await readJsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          sendJson(res, 400, { error: 'Expected JSON object' });
          return;
        }

        let targetUrl = null;
        if (body.target === 'new') {
          targetUrl = 't3code://new';
        } else if (typeof body.threadId === 'string' && body.threadId.length > 0 && body.threadId.length <= 256) {
          if (!store.hasThread(body.threadId)) {
            sendJson(res, 404, { error: 'Unknown threadId' });
            return;
          }
          const { environmentId } = store.readRuntimeConfig();
          targetUrl = `t3code://threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(body.threadId)}`;
        } else {
          sendJson(res, 400, { error: 'Provide either { target: "new" } or a valid { threadId }' });
          return;
        }

        if (canHostOpen) {
          await openUrl(targetUrl);
          sendJson(res, 200, { ok: true, mode: 'host', url: targetUrl });
        } else {
          sendJson(res, 200, { ok: true, mode: 'client', url: targetUrl });
        }
        return;
      }

      // Static frontend assets (strict allowlist)
      if (method === 'GET' && STATIC_FILES.has(pathname)) {
        const entry = STATIC_FILES.get(pathname);
        const filePath = path.join(publicDir, entry.file);
        const content = await fs.readFile(filePath);
        res.writeHead(200, {
          'Content-Type': entry.contentType,
          'Cache-Control': 'no-cache',
        });
        res.end(content);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const statusCode = Number(err?.statusCode) || 500;
      if (!res.headersSent) {
        sendJson(res, statusCode, { error: String(err?.message || 'Internal server error') });
      } else {
        res.end();
      }
    }
  });

  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        resolve(server.address());
      });
    });
  }

  function shutdown() {
    stopStreamsWatchers();
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    return new Promise((resolve) => {
      server.close(() => {
        store.close();
        resolve();
      });
    });
  }

  return {
    server,
    store,
    start,
    shutdown,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const boardServer = createBoardServer();
  boardServer
    .start()
    .then((addr) => {
      const boundHost = typeof addr === 'object' && addr ? addr.address : '127.0.0.1';
      const boundPort = typeof addr === 'object' && addr ? addr.port : Number(process.env.PORT || 3774);
      console.log(`T3 Deck listening at http://${boundHost}:${boundPort}`);
    })
    .catch((err) => {
      console.error('Failed to start T3 Deck:', err);
      process.exitCode = 1;
    });

  let shuttingDown = false;
  const handleSignal = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    boardServer.shutdown().finally(() => process.exit(0));
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);
}
