#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createT3Store } from '../lib/t3-store.mjs';
import { createBoardServer, defaultOpenUrl } from '../server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACKAGE_JSON_PATH = path.resolve(__dirname, '..', 'package.json');

/**
 * Read package version from package.json.
 * @returns {string}
 */
export function readPackageVersion() {
  const raw = fs.readFileSync(PACKAGE_JSON_PATH, 'utf8');
  const pkg = JSON.parse(raw);
  return String(pkg.version || '0.0.0');
}

/**
 * Return formatted CLI help text.
 * @returns {string}
 */
export function formatHelp() {
  return `T3 Deck — Obsidian Glass live sticky-note dashboard for T3 Code

Usage:
  t3-deck [options]

Options:
  -H, --host <addr>       Bind host address (default: 127.0.0.1, or HOST env)
  -p, --port <port>       Listen port, 0 for ephemeral (default: 3774, or PORT env)
      --t3-home <dir>     Base T3 directory containing userdata/statev2.sqlite (or T3_HOME env)
      --db <path>         Direct path to T3 SQLite database (or T3_DB_PATH env)
      --env-name <name>   Display name for this machine (or T3_ENV_NAME env)
      --remote <spec>     Remote T3 Deck URL or Name=URL (repeatable; or T3_REMOTES env)
      --remotes-file <p>  Path to remotes JSON config (default: ~/.t3-deck/remotes.json)
      --token <secret>    Optional Bearer token required on API routes (or T3_DECK_TOKEN env)
  -o, --open              Open the dashboard URL in your default browser after startup
  -v, --version           Print version and exit
  -h, --help              Print this help message and exit

Environment variables:
  HOST                    Default listen host if --host is not set
  PORT                    Default listen port if --port is not set
  T3_HOME                 Base T3 directory (defaults to ~/.t3)
  T3_DB_PATH              Direct path to statev2.sqlite
  T3_ENV_NAME             Display name for this machine
  T3_REMOTES              Comma-separated Name=URL list or JSON array of remote sources
  T3_REMOTES_FILE         Path to JSON file listing remote T3 Deck sources
  T3_DECK_TOKEN           Optional Bearer token protecting API endpoints`;
}

function validatePort(rawPort, sourceLabel) {
  const str = String(rawPort).trim();
  if (!/^\d+$/.test(str)) {
    throw new Error(`Invalid port from ${sourceLabel}: "${rawPort}" (expected integer 0-65535)`);
  }
  const port = Number(str);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port from ${sourceLabel}: "${rawPort}" (expected integer 0-65535)`);
  }
  return port;
}

/**
 * Parse CLI arguments and environment fallbacks.
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} [env]
 * @returns {{
 *   help: boolean,
 *   version: boolean,
 *   open: boolean,
 *   host: string,
 *   port: number,
 *   t3Home: string | undefined,
 *   dbPath: string | undefined,
 * }}
 */
export function parseCliArgs(argv, env = process.env) {
  let help = false;
  let version = false;
  let open = false;
  let host = env.HOST || '127.0.0.1';
  let portProvided = false;
  let rawPort = env.PORT !== undefined && env.PORT !== '' ? env.PORT : '3774';
  let t3Home = env.T3_HOME || undefined;
  let dbPath = env.T3_DB_PATH || undefined;
  let envName = env.T3_ENV_NAME || undefined;
  const remotes = [];
  let remotesFile = env.T3_REMOTES_FILE || undefined;
  let token = env.T3_DECK_TOKEN || undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }
    if (arg === '-v' || arg === '--version') {
      version = true;
      continue;
    }
    if (arg === '-o' || arg === '--open') {
      open = true;
      continue;
    }

    let flag = arg;
    let inlineVal;
    const eqIdx = arg.indexOf('=');
    if (arg.startsWith('--') && eqIdx !== -1) {
      flag = arg.slice(0, eqIdx);
      inlineVal = arg.slice(eqIdx + 1);
    }

    const consumeValue = (name) => {
      if (inlineVal !== undefined) {
        if (inlineVal.length === 0) {
          throw new Error(`Missing value for ${name}`);
        }
        return inlineVal;
      }
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${name}`);
      }
      i += 1;
      const next = argv[i];
      if (next.length === 0) {
        throw new Error(`Missing value for ${name}`);
      }
      return next;
    };

    if (flag === '-H' || flag === '--host') {
      host = consumeValue(flag);
      continue;
    }
    if (flag === '-p' || flag === '--port') {
      rawPort = consumeValue(flag);
      portProvided = true;
      continue;
    }
    if (flag === '--t3-home') {
      t3Home = consumeValue(flag);
      continue;
    }
    if (flag === '--db') {
      dbPath = consumeValue(flag);
      continue;
    }
    if (flag === '--env-name') {
      envName = consumeValue(flag);
      continue;
    }
    if (flag === '--remote') {
      remotes.push(consumeValue(flag));
      continue;
    }
    if (flag === '--remotes-file') {
      remotesFile = consumeValue(flag);
      continue;
    }
    if (flag === '--token') {
      token = consumeValue(flag);
      continue;
    }

    if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    }
    throw new Error(`Unexpected argument: ${arg}`);
  }

  const port = validatePort(rawPort, portProvided ? '--port' : 'PORT');

  return {
    help,
    version,
    open,
    host,
    port,
    t3Home,
    dbPath,
    envName,
    remotes,
    remotesFile,
    token,
  };
}

/**
 * Format a host and port into a browser-openable HTTP URL.
 * @param {string} host
 * @param {number} port
 * @returns {string}
 */
export function buildOpenUrl(host, port) {
  const normalized = host === '0.0.0.0' || host === '::' || host === '::0' ? '127.0.0.1' : host;
  const formattedHost = normalized.includes(':') && !normalized.startsWith('[') ? `[${normalized}]` : normalized;
  return `http://${formattedHost}:${port}`;
}

function formatListenHost(host) {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

function isEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === __filename;
  }
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2), process.env);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    console.error('Run "t3-deck --help" for usage.');
    process.exitCode = 2;
    return;
  }

  if (opts.help) {
    console.log(formatHelp());
    return;
  }

  if (opts.version) {
    console.log(`t3-deck ${readPackageVersion()}`);
    return;
  }

  const store = createT3Store({
    t3Home: opts.t3Home,
    dbPath: opts.dbPath,
    environmentName: opts.envName,
  });

  let boardServer;
  try {
    boardServer = createBoardServer({
      store,
      host: opts.host,
      port: opts.port,
      authToken: opts.token,
      remotes: opts.remotes,
      remotesFile: opts.remotesFile,
      mergeEnvRemotes: true,
      loadDefaultRemotesFile: true,
    });
  } catch (err) {
    store.close();
    console.error(`Error: ${err?.message || err}`);
    process.exitCode = 2;
    return;
  }

  let shuttingDown = false;
  const handleSignal = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    boardServer.shutdown().finally(() => process.exit(0));
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  try {
    const addr = await boardServer.start();
    const boundHost = typeof addr === 'object' && addr ? addr.address : opts.host;
    const boundPort = typeof addr === 'object' && addr ? addr.port : opts.port;
    console.log(`T3 Deck listening at http://${formatListenHost(boundHost)}:${boundPort}`);
    const remoteList = boardServer.remoteHub?.getHealthSummary?.() || [];
    if (remoteList.length > 0) {
      console.log(`Aggregating ${remoteList.length} remote environment(s): ${remoteList.map((r) => r.name).join(', ')}`);
    }

    if (opts.open) {
      const targetUrl = buildOpenUrl(boundHost, boundPort);
      try {
        await defaultOpenUrl(targetUrl);
      } catch (err) {
        console.error(`Warning: failed to open browser for ${targetUrl}: ${err?.message || err}`);
      }
    }
  } catch (err) {
    process.off('SIGINT', handleSignal);
    process.off('SIGTERM', handleSignal);
    store.close();
    console.error('Failed to start T3 Deck:', err);
    process.exitCode = 1;
  }
}

if (isEntrypoint()) {
  main();
}
