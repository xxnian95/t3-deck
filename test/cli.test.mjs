import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  buildOpenUrl,
  formatHelp,
  parseCliArgs,
  readPackageVersion,
} from '../bin/t3-deck.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLI_PATH = path.resolve(__dirname, '..', 'bin', 't3-deck.mjs');

function execCli(args, env = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--no-warnings=ExperimentalWarning', CLI_PATH, ...args],
      { env: { ...process.env, ...env }, timeout: 5000 },
      (error, stdout, stderr) => {
        resolve({
          code: error ? error.code : 0,
          stdout,
          stderr,
        });
      },
    );
  });
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        try {
          resolve({
            statusCode: res.statusCode,
            body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
          });
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
  });
}

test('parseCliArgs handles defaults, env fallbacks, CLI flags, and validation errors', () => {
  const defaults = parseCliArgs([], {});
  assert.deepEqual(defaults, {
    help: false,
    version: false,
    open: false,
    host: '127.0.0.1',
    port: 3774,
    t3Home: undefined,
    dbPath: undefined,
    envName: undefined,
    remotes: [],
    remotesFile: undefined,
    token: undefined,
  });

  const fromEnv = parseCliArgs([], {
    HOST: '0.0.0.0',
    PORT: '0',
    T3_HOME: '/tmp/t3-home',
    T3_DB_PATH: '/tmp/custom.sqlite',
    T3_ENV_NAME: 'primary-mac',
    T3_REMOTES_FILE: '/tmp/remotes.json',
    T3_DECK_TOKEN: 'env-secret',
  });
  assert.deepEqual(fromEnv, {
    help: false,
    version: false,
    open: false,
    host: '0.0.0.0',
    port: 0,
    t3Home: '/tmp/t3-home',
    dbPath: '/tmp/custom.sqlite',
    envName: 'primary-mac',
    remotes: [],
    remotesFile: '/tmp/remotes.json',
    token: 'env-secret',
  });

  const spaceFlags = parseCliArgs([
    '-H', '127.0.0.2',
    '-p', '4123',
    '--t3-home', '/tmp/override-home',
    '--db', '/tmp/override.sqlite',
    '--env-name', 'studio-mac',
    '--remote', 'primary-mac=http://10.0.0.1:3774',
    '--remote', 'http://10.0.0.3:3774',
    '--remotes-file', '/tmp/override-remotes.json',
    '--token', 'cli-secret',
    '-o',
  ], { HOST: '0.0.0.0', PORT: '9999', T3_ENV_NAME: 'old', T3_DECK_TOKEN: 'old-tok' });
  assert.deepEqual(spaceFlags, {
    help: false,
    version: false,
    open: true,
    host: '127.0.0.2',
    port: 4123,
    t3Home: '/tmp/override-home',
    dbPath: '/tmp/override.sqlite',
    envName: 'studio-mac',
    remotes: ['primary-mac=http://10.0.0.1:3774', 'http://10.0.0.3:3774'],
    remotesFile: '/tmp/override-remotes.json',
    token: 'cli-secret',
  });

  const equalsFlags = parseCliArgs([
    '--host=::1',
    '--port=0',
    '--t3-home=/tmp/eq-home',
    '--db=/tmp/eq.sqlite',
    '--env-name=eq-mac',
    '--remote=Box=http://127.0.0.1:3880',
    '--remotes-file=/tmp/eq-remotes.json',
    '--token=eq-tok',
    '--open',
    '--help',
    '--version',
  ], {});
  assert.deepEqual(equalsFlags, {
    help: true,
    version: true,
    open: true,
    host: '::1',
    port: 0,
    t3Home: '/tmp/eq-home',
    dbPath: '/tmp/eq.sqlite',
    envName: 'eq-mac',
    remotes: ['Box=http://127.0.0.1:3880'],
    remotesFile: '/tmp/eq-remotes.json',
    token: 'eq-tok',
  });

  assert.throws(() => parseCliArgs(['--unknown'], {}), /Unknown option: --unknown/);
  assert.throws(() => parseCliArgs(['positional'], {}), /Unexpected argument: positional/);
  assert.throws(() => parseCliArgs(['--port'], {}), /Missing value for --port/);
  assert.throws(() => parseCliArgs(['--host='], {}), /Missing value for --host/);
  assert.throws(() => parseCliArgs(['--remote='], {}), /Missing value for --remote/);
  assert.throws(() => parseCliArgs(['--token'], {}), /Missing value for --token/);

  for (const badPort of ['abc', '-1', '70000', '1.5']) {
    assert.throws(() => parseCliArgs(['--port', badPort], {}), /Invalid port/);
  }
});

test('buildOpenUrl normalizes wildcard and IPv6 hosts', () => {
  assert.equal(buildOpenUrl('127.0.0.1', 3774), 'http://127.0.0.1:3774');
  assert.equal(buildOpenUrl('0.0.0.0', 3774), 'http://127.0.0.1:3774');
  assert.equal(buildOpenUrl('::', 3774), 'http://127.0.0.1:3774');
  assert.equal(buildOpenUrl('::1', 3880), 'http://[::1]:3880');
});

test('t3-deck CLI handles --version, --help, and invalid flags', async () => {
  const versionRes = await execCli(['--version']);
  assert.equal(versionRes.code, 0);
  assert.equal(versionRes.stdout.trim(), `t3-deck ${readPackageVersion()}`);

  const helpRes = await execCli(['--help']);
  assert.equal(helpRes.code, 0);
  assert.match(helpRes.stdout, /Usage:\s+t3-deck \[options\]/);
  assert.equal(helpRes.stdout.trim(), formatHelp().trim());

  const badRes = await execCli(['--bad-flag']);
  assert.equal(badRes.code, 2);
  assert.match(badRes.stderr, /Error: Unknown option: --bad-flag/);
  assert.match(badRes.stderr, /Run "t3-deck --help" for usage\./);
});

test('t3-deck CLI serves /api/health on ephemeral port and exits cleanly on SIGTERM', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't3-deck-cli-'));
  let child = null;

  t.after(() => {
    if (child && child.exitCode === null) {
      child.kill('SIGKILL');
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  child = spawn(
    process.execPath,
    ['--no-warnings=ExperimentalWarning', CLI_PATH, '--host', '127.0.0.1', '--port', '0', '--t3-home', tmpDir],
    {
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  const listenMatch = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`Timed out waiting for startup. stdout=${stdout} stderr=${stderr}`));
    }, 5000);

    const checkOutput = () => {
      const match = stdout.match(/T3 Deck listening at http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve(match);
      }
    };

    child.stdout.on('data', checkOutput);
    child.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`CLI exited early with code ${code}. stdout=${stdout} stderr=${stderr}`));
    });
    checkOutput();
  });

  const boundPort = Number(listenMatch[1]);
  assert.ok(boundPort > 0);

  const healthRes = await getJson(`http://127.0.0.1:${boundPort}/api/health`);
  assert.equal(healthRes.statusCode, 200);
  assert.equal(healthRes.body.ok, true);
  assert.equal(healthRes.body.port, boundPort);
  assert.equal(healthRes.body.dbPath, path.join(tmpDir, 'userdata', 'statev2.sqlite'));

  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  child.kill('SIGTERM');
  const exitResult = await exitPromise;
  assert.equal(exitResult.code, 0);
  assert.equal(exitResult.signal, null);
});
