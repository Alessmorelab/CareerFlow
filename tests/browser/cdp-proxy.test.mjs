import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';

const token = 'synthetic-cdp-test-token';
const host = '127.0.0.1:3456';

test('CDP runtime enforces the loopback trust boundary without reaching Chrome', { timeout: 5000 }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'careerflow-runtime-test-'));
  const previousDirectory = process.cwd();
  process.chdir(directory);
  t.after(async () => {
    process.chdir(previousDirectory);
    await rm(directory, { recursive: true, force: true });
  });
  t.mock.method(os, 'homedir', () => directory);
  const output = path.join(directory, 'output');
  const sibling = path.join(directory, 'output-backup');
  await mkdir(output);
  await mkdir(sibling);
  await symlink(sibling, path.join(output, 'linked-folder'), 'dir');
  process.env.CAREERFLOW_RUNTIME_TOKEN = token;
  process.env.CAREERFLOW_BROWSER_PROXY_PORT = '3456';
  process.env.CAREERFLOW_CHROME_PORTS = '0';
  process.env.CAREERFLOW_RUNTIME_OUTPUT_DIR = output;
  delete process.env.CAREERFLOW_RUNTIME_ORIGINS;

  let handler;
  let listenAddress;
  let signalReady;
  const ready = new Promise((resolve) => { signalReady = resolve; });
  const guardedHttp = t.mock.method(http, 'createServer', (callback) => {
    handler = callback;
    return Object.assign(new EventEmitter(), {
      listen(port, address, onListening) {
        listenAddress = { port, address };
        onListening?.();
        signalReady();
      },
    });
  });
  t.mock.method(net, 'createServer', () => Object.assign(new EventEmitter(), {
    listen() { queueMicrotask(() => this.emit('listening')); },
    close() {},
  }));
  const tcp = t.mock.method(net, 'createConnection', () => { throw new Error('unexpected TCP I/O'); });
  const httpGet = t.mock.method(http, 'get', () => { throw new Error('unexpected HTTP I/O'); });
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected fetch'); });
  const write = t.mock.method(fs, 'writeFileSync', () => { throw new Error('unexpected output write'); });
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('unexpected output rename'); });
  await import('../../src/careerflow/browser/runtime/cdp-proxy.mjs');
  await ready;

  async function request(url, headers = {}, method = 'GET') {
    const req = Readable.from([]);
    Object.assign(req, {
      url, method, headers: { host, ...headers },
      socket: { remoteAddress: '127.0.0.1', localPort: 3456 },
    });
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
      end(body) { this.body = body; },
    };
    await handler(req, res);
    return res;
  }

  await t.test('binds only IPv4 loopback and exposes a healthy diagnostic', async () => {
    assert.equal(guardedHttp.mock.callCount(), 1);
    assert.deepEqual(listenAddress, { port: 3456, address: '127.0.0.1' });
    const response = await request('/health');
    assert.equal(response.statusCode, 200);
    assert.equal(JSON.parse(response.body).status, 'ok');
    assert.ok(!response.body.includes(token));
    assert.notEqual(response.headers['access-control-allow-origin'], '*');
  });

  await t.test('keeps browser session details out of unauthenticated health', async () => {
    const response = await request('/health');
    const health = JSON.parse(response.body);
    for (const field of ['sessions', 'chromePort', 'browserProduct', 'browserName']) {
      assert.ok(!(field in health), `unauthenticated health exposes ${field}`);
    }
  });

  await t.test('rejects untrusted Host even on the diagnostic endpoint', async () => {
    const response = await request('/health', { host: 'localhost.example:3456' });
    assert.equal(response.statusCode, 403);
  });

  for (const route of ['/eval', '/navigate']) {
    await t.test(`${route} rejects an untrusted Origin with valid credentials`, async () => {
      const response = await request(route, {
        origin: 'https://untrusted.example', 'x-careerflow-runtime-token': token,
      }, 'POST');
      assert.equal(response.statusCode, 403);
    });

    await t.test(`${route} requires the runtime token for same-origin requests`, async () => {
      for (const headers of [{}, { 'x-careerflow-runtime-token': 'incorrect-fixture-token' }]) {
        const response = await request(route, { origin: `http://${host}`, ...headers }, 'POST');
        assert.ok([401, 403].includes(response.statusCode), `unexpected status ${response.statusCode}`);
      }
    });
  }

  const trusted = { origin: `http://${host}`, 'x-careerflow-runtime-token': token };
  for (const [route, filename] of [['/screenshot', 'fixture.png'], ['/pdf', 'fixture.pdf']]) {
    await t.test(`${route} rejects authenticated GET before writing a managed file`, async () => {
      const response = await request(`${route}?${new URLSearchParams({ file: filename })}`, trusted);
      assert.equal(response.statusCode, 405);
      assert.equal(response.headers.allow, 'POST');
    });

    await t.test(`${route} rejects POST output in an unmanaged sibling or symlinked parent`, async () => {
      const destinations = [path.join(sibling, filename), path.join('linked-folder', filename)];
      for (const file of destinations) {
        const response = await request(`${route}?${new URLSearchParams({ file })}`, trusted, 'POST');
        assert.ok([400, 403].includes(response.statusCode), `unexpected status ${response.statusCode}`);
      }
    });
  }

  assert.equal(write.mock.callCount(), 0);
  assert.equal(rename.mock.callCount(), 0);
  assert.deepEqual(await readdir(output), ['linked-folder']);
  assert.deepEqual(await readdir(sibling), []);
  assert.equal(tcp.mock.callCount(), 0);
  assert.equal(httpGet.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
});
