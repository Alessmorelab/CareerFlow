#!/usr/bin/env node
// CareerFlow Browser Runtime standalone readiness check.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PROXY_SCRIPT = path.join(ROOT, 'cdp-proxy.mjs');
const TOKEN = process.env.CAREERFLOW_RUNTIME_TOKEN || randomBytes(32).toString('hex');
const PROXY_PORT = Number(process.env.CAREERFLOW_BROWSER_PROXY_PORT || process.env.BOSSHUNTER_BROWSER_PROXY_PORT || process.env.CDP_PROXY_PORT || 3456);
const COMMON_PORTS = String(process.env.CAREERFLOW_CHROME_PORTS || process.env.BOSSHUNTER_CHROME_PORTS || '9222,9229,9333')
  .split(',')
  .map((value) => parseInt(value.trim(), 10))
  .filter((value) => value > 0 && value < 65536);

function checkNode() {
  const major = Number(process.versions.node.split('.')[0]);
  const version = `v${process.versions.node}`;
  if (major >= 22) console.log(`node: ok (${version})`);
  else console.log(`node: warn (${version}, Node.js 22+ recommended)`);
}

function checkPort(port, host = '127.0.0.1', timeoutMs = 2000) {
  return new Promise((resolve) => {
    const socket = net.createConnection(port, host);
    const timer = setTimeout(() => { socket.destroy(); resolve(false); }, timeoutMs);
    socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve(true); });
    socket.once('error', () => { clearTimeout(timer); resolve(false); });
  });
}

function activePortFiles() {
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || '';
  if (os.platform() === 'darwin') {
    return [
      path.join(home, 'Library/Application Support/Google/Chrome/DevToolsActivePort'),
      path.join(home, 'Library/Application Support/Chromium/DevToolsActivePort'),
    ];
  }
  if (os.platform() === 'linux') {
    return [
      path.join(home, '.config/google-chrome/DevToolsActivePort'),
      path.join(home, '.config/chromium/DevToolsActivePort'),
    ];
  }
  if (os.platform() === 'win32') {
    return [
      path.join(localAppData, 'Google/Chrome/User Data/DevToolsActivePort'),
      path.join(localAppData, 'Chromium/User Data/DevToolsActivePort'),
    ];
  }
  return [];
}

async function isOpen(port) {
  // Chrome listens on ::1 when 127.0.0.1 is taken as it starts.
  return await checkPort(port) || checkPort(port, '::1');
}

async function detectChromePort() {
  for (const filePath of activePortFiles()) {
    try {
      const lines = fs.readFileSync(filePath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
      const port = parseInt(lines[0], 10);
      if (port > 0 && port < 65536 && await isOpen(port)) return port;
    } catch {}
  }
  for (const port of COMMON_PORTS) {
    if (await isOpen(port)) return port;
  }
  return null;
}

async function httpGetJson(url, timeoutMs = 3000) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Authorization: `Bearer ${TOKEN}` } });
    return JSON.parse(await response.text());
  } catch {
    return null;
  }
}

function startProxy() {
  return spawn(process.execPath, [PROXY_SCRIPT], {
    stdio: ['ignore', 'ignore', 'ignore'],
    env: { ...process.env, CAREERFLOW_RUNTIME_TOKEN: TOKEN, CAREERFLOW_BROWSER_PROXY_PORT: String(PROXY_PORT) },
    ...(os.platform() === 'win32' ? { windowsHide: true } : {}),
  });
}

async function isCareerFlowRuntime() {
  const health = await httpGetJson(`http://127.0.0.1:${PROXY_PORT}/health`);
  return health?.runtime === 'careerflow';
}

async function ensureProxy() {
  const targetsUrl = `http://127.0.0.1:${PROXY_PORT}/targets`;
  const existing = await httpGetJson(targetsUrl);
  if (Array.isArray(existing) && await isCareerFlowRuntime()) {
    console.log(`runtime: ready (http://127.0.0.1:${PROXY_PORT})`);
    return true;
  }

  console.log('runtime: starting...');
  const child = startProxy();
  try {
    await new Promise((resolve) => setTimeout(resolve, 1500));

    for (let i = 1; i <= 15; i++) {
      const result = await httpGetJson(targetsUrl, 8000);
      if (Array.isArray(result) && await isCareerFlowRuntime()) {
        console.log(`runtime: ready (http://127.0.0.1:${PROXY_PORT})`);
        return true;
      }
      if (i === 1) console.log('chrome: authorization may be pending; approve the Chrome prompt if shown');
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    console.log('runtime: failed');
    return false;
  } finally {
    child.kill();
  }
}

async function main() {
  checkNode();
  const chromePort = await detectChromePort();
  if (!chromePort) {
    console.log('chrome: not connected');
    console.log('Open Chrome remote debugging or start Chrome with --remote-debugging-port=9222');
    process.exit(1);
  }
  console.log(`chrome: ok (port ${chromePort})`);

  if (!await ensureProxy()) process.exit(1);
}

await main();
