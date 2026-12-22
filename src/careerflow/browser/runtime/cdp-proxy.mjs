#!/usr/bin/env node
// CareerFlow Browser Runtime - local HTTP-to-CDP bridge for the user's Chrome session.
// Requires Chrome remote debugging and Node.js 22+ (or the ws module fallback).

import http from 'node:http';
import { URL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const PORT = parseInt(process.env.CAREERFLOW_BROWSER_PROXY_PORT || process.env.BOSSHUNTER_BROWSER_PROXY_PORT || process.env.CDP_PROXY_PORT || '3456', 10);
const ENABLE_PORT_GUARD = !['0', 'false', 'no'].includes(String(process.env.CAREERFLOW_ENABLE_PORT_GUARD ?? process.env.BOSSHUNTER_ENABLE_PORT_GUARD ?? 'true').toLowerCase());
const COMMON_PORTS = String(process.env.CAREERFLOW_CHROME_PORTS || process.env.BOSSHUNTER_CHROME_PORTS || '9222,9229,9333')
  .split(',')
  .map((value) => parseInt(value.trim(), 10))
  .filter((value) => value > 0 && value < 65536);
const RUNTIME_NAME = 'careerflow';
const RUNTIME_TOKEN = process.env.CAREERFLOW_RUNTIME_TOKEN || randomBytes(32).toString('hex');
const OUTPUT_DIR = path.resolve(process.env.CAREERFLOW_RUNTIME_OUTPUT_DIR || path.join(process.cwd(), 'data', 'resumes'));
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const LOCAL_AUTHORITY = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?$/i;
const GET_ENDPOINTS = new Set(['/health', '/targets', '/info']);
const POST_ENDPOINTS = new Set(['/new', '/close', '/navigate', '/back', '/eval', '/click', '/clickAt', '/type', '/key', '/setFiles', '/scroll', '/screenshot', '/pdf']);

function authorized(req) {
  const expected = Buffer.from(RUNTIME_TOKEN);
  const valid = (value) => {
    const supplied = Buffer.from(typeof value === 'string' ? value : '');
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  };
  const bearer = req.headers.authorization;
  return valid(req.headers['x-careerflow-runtime-token']) ||
    (typeof bearer === 'string' && bearer.startsWith('Bearer ') && valid(bearer.slice(7)));
}

function permittedSource(req) {
  const host = req.headers.host;
  if (typeof host !== 'string' || !LOCAL_AUTHORITY.test(host)) return false;
  try {
    const allowed = new URL(`http://${host}`).origin;
    return req.headers.origin === undefined || req.headers.origin === allowed;
  } catch {
    return false;
  }
}

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function safeOutputPath(file, allowedExtensions) {
  if (typeof file !== 'string' || !allowedExtensions.includes(path.extname(file).toLowerCase())) {
    throw new RequestError(400, 'Invalid output filename');
  }
  fs.mkdirSync(OUTPUT_DIR, { recursive: true, mode: 0o700 });
  const root = fs.realpathSync(OUTPUT_DIR);
  const target = path.resolve(OUTPUT_DIR, file);
  const relative = path.relative(OUTPUT_DIR, target);
  if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) {
    throw new RequestError(403, 'Output must stay inside the runtime output directory');
  }
  let parent;
  try {
    parent = fs.realpathSync(path.dirname(target));
  } catch {
    throw new RequestError(400, 'Output directory does not exist');
  }
  const parentRelative = path.relative(root, parent);
  if (path.isAbsolute(parentRelative) || parentRelative === '..' || parentRelative.startsWith(`..${path.sep}`)) {
    throw new RequestError(403, 'Output must stay inside the runtime output directory');
  }
  return path.join(parent, path.basename(target));
}

function writeOutput(file, data) {
  // A temporary sibling and rename never follow a symlink at the destination.
  const temporary = path.join(path.dirname(file), `.careerflow-${randomBytes(16).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(temporary, data, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

let ws = null;
let cmdId = 0;
const pending = new Map();
const sessions = new Map();
const attaching = new Map();
const portGuardedSessions = new Set();
// Chrome listens on ::1 instead when 127.0.0.1 is taken as it starts, for
// example by the debug Chrome it is replacing.
const LOOPBACK_HOSTS = ['127.0.0.1', '::1'];
let chromeHost = LOOPBACK_HOSTS[0];
let chromePort = null;
let chromeWsPath = null;
let chromeWsUrl = null;
let chromeProduct = null;
let chromeName = null;
let connectingPromise = null;

let WS;
if (typeof globalThis.WebSocket !== 'undefined') {
  WS = globalThis.WebSocket;
} else {
  try {
    WS = (await import('ws')).default;
  } catch {
    console.error('[CareerFlow Browser Runtime] Node.js < 22 requires ws. Upgrade Node.js or install ws.');
    process.exit(1);
  }
}

function activePortFiles() {
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || '';
  if (os.platform() === 'darwin') {
    return [
      path.join(home, 'Library/Application Support/Google/Chrome/DevToolsActivePort'),
      path.join(home, 'Library/Application Support/Google/Chrome Canary/DevToolsActivePort'),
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

function checkPort(port, host = '127.0.0.1', timeoutMs = 2000) {
  return new Promise((resolve) => {
    const socket = net.createConnection(port, host);
    const timer = setTimeout(() => { socket.destroy(); resolve(false); }, timeoutMs);
    socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve(true); });
    socket.once('error', () => { clearTimeout(timer); resolve(false); });
  });
}

function hostPort(host, port) {
  return host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
}

async function getChromeVersion(port, host) {
  try {
    const response = await fetch(`http://${hostPort(host, port)}/json/version`, { signal: AbortSignal.timeout(2000), redirect: 'error' });
    if (!response.ok) return null;
    const data = await response.json();
    if (!data.webSocketDebuggerUrl) return null;
    return data;
  } catch {
    return null;
  }
}

function browserNameFromProduct(product) {
  if (!product) return null;
  if (product.startsWith('Edg/')) return 'Microsoft Edge';
  if (product.startsWith('Chrome/')) return 'Google Chrome';
  return product;
}

function normalizeDevtoolsWsPath(wsPath) {
  if (typeof wsPath !== 'string') return null;
  // Only accept a plain absolute DevTools path; this also keeps stray CR/LF from
  // a corrupted DevToolsActivePort file out of the handshake request below.
  if (!wsPath.startsWith('/') || /[\r\n]/.test(wsPath)) return null;
  return wsPath;
}

function probeDevtoolsWsPath(port, host, wsPath, timeoutMs = 5000) {
  // Chrome's default-profile "Allow remote debugging" toggle
  // (chrome://inspect/#remote-debugging) serves the browser DevTools endpoint
  // over WebSocket only: every /json/* request answers 404 while the path
  // recorded in DevToolsActivePort still speaks CDP. Prove that path really
  // upgrades before trusting it, so a stale file whose port got recycled by an
  // unrelated process is still skipped instead of connected to.
  // Real Chrome took ~1.5s to answer the upgrade on a busy profile, so the
  // budget is deliberately well above the 2s used for the HTTP probe.
  return new Promise((resolve) => {
    const socket = net.createConnection(port, host);
    let head = '';
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once('error', () => finish(false));
    socket.once('close', () => finish(false));
    socket.once('connect', () => {
      socket.write(
        `GET ${wsPath} HTTP/1.1\r\n`
          + `Host: ${hostPort(host, port)}\r\n`
          + 'Upgrade: websocket\r\n'
          + 'Connection: Upgrade\r\n'
          + `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n`
          + 'Sec-WebSocket-Version: 13\r\n\r\n'
      );
    });
    socket.on('data', (chunk) => {
      head += chunk.toString('latin1');
      const status = /^HTTP\/1\.[01] (\d{3})/.exec(head);
      if (status) finish(status[1] === '101');
      else if (head.length > 4096) finish(false);
    });
  });
}

async function discoverChromePort() {
  for (const filePath of activePortFiles()) {
    try {
      const lines = fs.readFileSync(filePath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
      const port = parseInt(lines[0], 10);
      if (!(port > 0 && port < 65536)) continue;
      for (const host of LOOPBACK_HOSTS) {
        if (!await checkPort(port, host)) continue;
        const wsPath = normalizeDevtoolsWsPath(lines[1] || null);
        const version = await getChromeVersion(port, host);
        // A stale DevToolsActivePort can leave a port that accepts TCP but no
        // longer speaks CDP; require real CDP proof before trusting it,
        // otherwise fall through to the COMMON_PORTS probe below. Chrome does not
        // always expose /json/version, so a recorded path that actually upgrades
        // to a DevTools socket counts as proof too.
        const wsUrl = version?.webSocketDebuggerUrl
          || (wsPath && await probeDevtoolsWsPath(port, host, wsPath) ? `ws://${hostPort(host, port)}${wsPath}` : null);
        if (!wsUrl) {
          continue;
        }
        const browserName = filePath.includes('Chromium')
          ? 'Chromium'
          : filePath.includes('Chrome Canary')
            ? 'Google Chrome Canary'
            : 'Google Chrome';
        console.log(`[CareerFlow Browser Runtime] DevToolsActivePort: ${hostPort(host, port)}${wsPath ? ' with wsPath' : ''}`);
        return { host, port, wsPath, wsUrl, product: version?.Browser || null, browserName };
      }
    } catch {}
  }

  for (const port of COMMON_PORTS) {
    for (const host of LOOPBACK_HOSTS) {
      if (!await checkPort(port, host)) continue;
      const version = await getChromeVersion(port, host);
      if (version?.webSocketDebuggerUrl) {
        const product = version.Browser || null;
        const browserName = browserNameFromProduct(product) || '未知浏览器';
        console.log(`[CareerFlow Browser Runtime] Found Chrome debug port: ${hostPort(host, port)}`);
        return { host, port, wsUrl: version.webSocketDebuggerUrl, product, browserName };
      }
    }
  }
  return null;
}

function getWebSocketUrl(host, port, wsPath, wsUrl) {
  try {
    const url = new URL(wsUrl || wsPath || '', `ws://${hostPort(host, port)}`);
    if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        Number(url.port || 80) !== port || url.username || url.password || url.search || url.hash ||
        !url.pathname.startsWith('/devtools/browser/')) return null;
    return `ws://${hostPort(host, port)}${url.pathname}`;
  } catch {
    return null;
  }
}

function clearSession(sessionId) {
  portGuardedSessions.delete(sessionId);
  for (const [targetId, activeSession] of sessions) {
    if (activeSession === sessionId) sessions.delete(targetId);
  }
  for (const [id, command] of pending) {
    if (command.sessionId !== sessionId) continue;
    clearTimeout(command.timer);
    pending.delete(id);
    command.reject(new Error('Chrome session detached'));
  }
}

function clearConnection(socket) {
  if (ws !== socket) return;
  ws = null;
  chromePort = chromeWsPath = chromeWsUrl = chromeProduct = chromeName = null;
  sessions.clear();
  attaching.clear();
  portGuardedSessions.clear();
  for (const command of pending.values()) {
    clearTimeout(command.timer);
    command.reject(new Error('Chrome connection closed'));
  }
  pending.clear();
}

async function connect() {
  if (ws && (ws.readyState === WS.OPEN || ws.readyState === 1)) return;
  if (!connectingPromise) {
    connectingPromise = openConnection().finally(() => { connectingPromise = null; });
  }
  return connectingPromise;
}

async function openConnection() {
  const discovered = await discoverChromePort();
  if (!discovered) throw new Error('Chrome debug port not found');
  chromeHost = discovered.host;
  chromePort = discovered.port;
  chromeWsPath = discovered.wsPath || null;
  chromeWsUrl = discovered.wsUrl || null;
  chromeProduct = discovered.product || null;
  chromeName = discovered.browserName || null;
  const wsUrl = getWebSocketUrl(chromeHost, chromePort, chromeWsPath, chromeWsUrl);
  if (!wsUrl) throw new Error('Chrome browser WebSocket URL not found');

  return new Promise((resolve, reject) => {
    const socket = new WS(wsUrl);
    ws = socket;
    const timer = setTimeout(() => {
      clearConnection(socket);
      socket.close();
      reject(new Error('Chrome connection timed out'));
    }, 10000);
    const onOpen = () => {
      clearTimeout(timer);
      if (!chromeProduct) {
        sendCDP('Browser.getVersion').then((resp) => {
          if (ws === socket && resp.result?.product) {
            chromeProduct = resp.result.product;
            chromeName = chromeName || browserNameFromProduct(chromeProduct);
          }
        }).catch(() => {});
      }
      resolve();
    };
    const onClose = () => {
      clearTimeout(timer);
      clearConnection(socket);
      reject(new Error('Chrome connection closed'));
    };
    const onError = () => {
      onClose();
      socket.close();
    };
    const onMessage = (event) => {
      if (ws !== socket) return;
      const data = event.data ?? event;
      let msg;
      try {
        msg = JSON.parse(typeof data === 'string' ? data : data.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.method === 'Target.attachedToTarget' && msg.params?.targetInfo) {
        const { sessionId, targetInfo } = msg.params;
        sessions.set(targetInfo.targetId, sessionId);
      } else if (msg.method === 'Target.detachedFromTarget' && msg.params?.sessionId) {
        clearSession(msg.params.sessionId);
      } else if (msg.method === 'Target.targetDestroyed' && sessions.has(msg.params?.targetId)) {
        clearSession(sessions.get(msg.params.targetId));
      } else if (msg.method === 'Fetch.requestPaused' && msg.params?.requestId) {
        sendCDP('Fetch.failRequest', {
          requestId: msg.params.requestId, errorReason: 'ConnectionRefused',
        }, msg.sessionId).catch(() => {});
      }
      const command = pending.get(msg.id);
      if (command) {
        clearTimeout(command.timer);
        pending.delete(msg.id);
        command.resolve(msg);
      }
    };

    if (socket.on) {
      socket.on('open', onOpen);
      socket.on('error', onError);
      socket.on('close', onClose);
      socket.on('message', onMessage);
    } else {
      socket.addEventListener('open', onOpen);
      socket.addEventListener('error', onError);
      socket.addEventListener('close', onClose);
      socket.addEventListener('message', onMessage);
    }
  });
}

function sendCDP(method, params = {}, sessionId = null) {
  return new Promise((resolve, reject) => {
    if (!ws || (ws.readyState !== WS.OPEN && ws.readyState !== 1)) {
      reject(new Error('WebSocket is not connected'));
      return;
    }
    const id = ++cmdId;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP command timeout: ${method}`));
    }, 30000);
    pending.set(id, { resolve, reject, timer, sessionId });
    try {
      ws.send(JSON.stringify(msg));
    } catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      reject(error);
    }
  });
}

async function enablePortGuard(sessionId) {
  if (!ENABLE_PORT_GUARD || !chromePort || portGuardedSessions.has(sessionId)) return;
  try {
    await sendCDP('Fetch.enable', {
      patterns: [
        { urlPattern: `http://127.0.0.1:${chromePort}/*`, requestStage: 'Request' },
        { urlPattern: `http://localhost:${chromePort}/*`, requestStage: 'Request' },
        { urlPattern: `http://[::1]:${chromePort}/*`, requestStage: 'Request' },
      ],
    }, sessionId);
    if ([...sessions.values()].includes(sessionId)) portGuardedSessions.add(sessionId);
  } catch {}
}

async function ensureSession(targetId) {
  if (attaching.has(targetId)) return attaching.get(targetId);
  if (sessions.has(targetId)) return sessions.get(targetId);
  const current = ws;
  const pendingAttachment = attachSession(targetId, current).finally(() => {
    if (attaching.get(targetId) === pendingAttachment) attaching.delete(targetId);
  });
  attaching.set(targetId, pendingAttachment);
  return pendingAttachment;
}

async function attachSession(targetId, socket) {
  // Newly created background tabs can be briefly un-attachable (Chrome may
  // freeze/discard them right after creation), so retry attach a few times.
  let lastError = null;
  for (let attempt = 0; attempt < 3 && ws === socket; attempt++) {
    try {
      const resp = await sendCDP('Target.attachToTarget', { targetId, flatten: true });
      const sessionId = resp.result?.sessionId;
      if (sessionId) {
        sessions.set(targetId, sessionId);
        await enablePortGuard(sessionId);
        return sessionId;
      }
      lastError = new Error(`attach failed: ${JSON.stringify(resp.error)}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw lastError || new Error('Chrome connection closed');
}

async function waitForLoad(sessionId, timeoutMs = 15000) {
  await sendCDP('Page.enable', {}, sessionId);
  return new Promise((resolve) => {
    let resolved = false;
    const done = (result) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      clearInterval(checkInterval);
      resolve(result);
    };
    const timer = setTimeout(() => done('timeout'), timeoutMs);
    const checkInterval = setInterval(async () => {
      try {
        const resp = await sendCDP('Runtime.evaluate', {
          expression: 'document.readyState',
          returnByValue: true,
        }, sessionId);
        if (resp.result?.result?.value === 'complete') done('complete');
      } catch {}
    }, 500);
  });
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new RequestError(413, 'Request body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function sendJson(res, data, statusCode = 200) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  try {
    if (!permittedSource(req)) return sendJson(res, { error: 'Invalid Host or Origin' }, 403);
    if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//')) {
      return sendJson(res, { error: 'Invalid request URL' }, 400);
    }
    const parsed = new URL(req.url, `http://127.0.0.1:${PORT}`);
    const pathname = parsed.pathname;
    const q = Object.fromEntries(parsed.searchParams);
    const authenticated = authorized(req);
    if (pathname === '/health' && req.method === 'GET') {
      const health = { status: 'ok', runtime: RUNTIME_NAME };
      if (authenticated) Object.assign(health, {
        connected: Boolean(ws && (ws.readyState === WS.OPEN || ws.readyState === 1)),
        sessions: sessions.size, chromePort, browserProduct: chromeProduct, browserName: chromeName,
        portGuard: ENABLE_PORT_GUARD,
      });
      return sendJson(res, health);
    }
    if (!authenticated) return sendJson(res, { error: 'Runtime authentication required' }, 401);
    const expectedMethod = GET_ENDPOINTS.has(pathname) ? 'GET' : POST_ENDPOINTS.has(pathname) ? 'POST' : null;
    if (!expectedMethod) return sendJson(res, { error: 'Unknown endpoint' }, 404);
    if (req.method !== expectedMethod) {
      res.setHeader('Allow', expectedMethod);
      return sendJson(res, { error: 'Method not allowed' }, 405);
    }
    const output = q.file && (pathname === '/screenshot' || pathname === '/pdf')
      ? safeOutputPath(q.file, pathname === '/pdf' ? ['.pdf'] : ['.png', '.jpeg', '.jpg', '.webp'])
      : null;

    await connect();

    if (pathname === '/targets') {
      const resp = await sendCDP('Target.getTargets');
      sendJson(res, resp.result.targetInfos.filter((target) => target.type === 'page'));
    } else if (pathname === '/new') {
      const targetUrl = q.url || 'about:blank';
      const background = q.background === '1' || q.background === 'true';
      const resp = await sendCDP('Target.createTarget', { url: targetUrl, background });
      const targetId = resp.result.targetId;
      // Bind the CDP session eagerly (including about:blank tabs) so a later
      // navigate cannot race against Chrome freezing the fresh background tab.
      try {
        await ensureSession(targetId);
      } catch {}
      sendJson(res, { targetId });
    } else if (pathname === '/close') {
      const resp = await sendCDP('Target.closeTarget', { targetId: q.target });
      if (sessions.has(q.target)) clearSession(sessions.get(q.target));
      sendJson(res, resp.result || { ok: true });
    } else if (pathname === '/navigate') {
      const sessionId = await ensureSession(q.target);
      const resp = await sendCDP('Page.navigate', { url: q.url }, sessionId);
      await waitForLoad(sessionId);
      sendJson(res, resp.result || { ok: true });
    } else if (pathname === '/back') {
      const sessionId = await ensureSession(q.target);
      await sendCDP('Runtime.evaluate', { expression: 'history.back()' }, sessionId);
      await waitForLoad(sessionId);
      sendJson(res, { ok: true });
    } else if (pathname === '/eval') {
      const sessionId = await ensureSession(q.target);
      const expr = await readBody(req) || q.expr || 'document.title';
      const resp = await sendCDP('Runtime.evaluate', {
        expression: expr,
        returnByValue: true,
        awaitPromise: true,
      }, sessionId);
      if (resp.result?.exceptionDetails) {
        sendJson(res, { error: resp.result.exceptionDetails.text }, 400);
      } else if (resp.result?.result?.value !== undefined) {
        sendJson(res, { value: resp.result.result.value });
      } else {
        sendJson(res, resp.result || {});
      }
    } else if (pathname === '/click') {
      const sessionId = await ensureSession(q.target);
      const selector = await readBody(req);
      if (!selector) {
        sendJson(res, { error: 'POST body must be a CSS selector' }, 400);
        return;
      }
      const selectorJson = JSON.stringify(selector);
      const js = `(() => {
        const el = document.querySelector(${selectorJson});
        if (!el) return { error: 'Element not found: ' + ${selectorJson} };
        el.scrollIntoView({ block: 'center' });
        el.click();
        return { clicked: true, tag: el.tagName, text: (el.textContent || '').slice(0, 100) };
      })()`;
      const resp = await sendCDP('Runtime.evaluate', { expression: js, returnByValue: true, awaitPromise: true }, sessionId);
      const value = resp.result?.result?.value;
      sendJson(res, value || resp.result || {}, value?.error ? 400 : 200);
    } else if (pathname === '/clickAt') {
      const sessionId = await ensureSession(q.target);
      const body = (await readBody(req)).trim();
      if (!body) {
        sendJson(res, { error: 'POST body must be a CSS selector or x,y coordinates' }, 400);
        return;
      }
      let coord;
      const xyMatch = body.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
      if (xyMatch) {
        coord = { x: Number(xyMatch[1]), y: Number(xyMatch[2]), source: 'coordinates' };
      } else {
        const selectorJson = JSON.stringify(body);
        const js = `(async () => {
          const elements = Array.from(document.querySelectorAll(${selectorJson}));
          if (!elements.length) return { error: 'Element not found: ' + ${selectorJson} };
          const state = (el) => {
            const rect = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            const visible = !!(rect.width && rect.height && style.display !== 'none' && style.visibility !== 'hidden' && style.pointerEvents !== 'none');
            const inViewport = visible && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
            const x = Math.min(Math.max(rect.x + rect.width / 2, 0), innerWidth - 1);
            const y = Math.min(Math.max(rect.y + rect.height / 2, 0), innerHeight - 1);
            const top = inViewport ? document.elementFromPoint(x, y) : null;
            return { el, rect, visible, inViewport, topmost: !!(top && (top === el || el.contains(top))) };
          };
          const candidates = elements.map(state).filter((item) => item.visible);
          if (!candidates.length) return { error: 'No visible element found: ' + ${selectorJson} };
          candidates.sort((a, b) => Number(b.topmost) - Number(a.topmost) || Number(b.inViewport) - Number(a.inViewport));
          const chosen = candidates[0];
          if (!chosen.inViewport) {
            chosen.el.scrollIntoView({ block: 'center', inline: 'center' });
            await new Promise((resolve) => setTimeout(resolve, 80));
          }
          const rect = chosen.el.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, tag: chosen.el.tagName, text: (chosen.el.textContent || '').slice(0, 100), source: 'selector' };
        })()`;
        const coordResp = await sendCDP('Runtime.evaluate', { expression: js, returnByValue: true, awaitPromise: true }, sessionId);
        coord = coordResp.result?.result?.value;
        if (!coord || coord.error) {
          sendJson(res, coord || coordResp.result || {}, 400);
          return;
        }
      }
      await sendCDP('Input.dispatchMouseEvent', { type: 'mouseMoved', x: coord.x, y: coord.y, button: 'none' }, sessionId);
      await new Promise((resolve) => setTimeout(resolve, 60));
      await sendCDP('Input.dispatchMouseEvent', { type: 'mousePressed', x: coord.x, y: coord.y, button: 'left', clickCount: 1 }, sessionId);
      await new Promise((resolve) => setTimeout(resolve, 80));
      await sendCDP('Input.dispatchMouseEvent', { type: 'mouseReleased', x: coord.x, y: coord.y, button: 'left', clickCount: 1 }, sessionId);
      sendJson(res, { clicked: true, x: coord.x, y: coord.y, tag: coord.tag, text: coord.text, source: coord.source });
    } else if (pathname === '/setFiles') {
      const sessionId = await ensureSession(q.target);
      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch (error) {
        if (error instanceof RequestError) throw error;
        throw new RequestError(400, 'Invalid JSON body');
      }
      if (!body.selector || !body.files) {
        sendJson(res, { error: 'selector and files are required' }, 400);
        return;
      }
      await sendCDP('DOM.enable', {}, sessionId);
      const doc = await sendCDP('DOM.getDocument', {}, sessionId);
      const node = await sendCDP('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: body.selector }, sessionId);
      if (!node.result?.nodeId) {
        sendJson(res, { error: `Element not found: ${body.selector}` }, 400);
        return;
      }
      await sendCDP('DOM.setFileInputFiles', { nodeId: node.result.nodeId, files: body.files }, sessionId);
      sendJson(res, { success: true, files: body.files.length });
    } else if (pathname === '/type') {
      const sessionId = await ensureSession(q.target);
      const text = await readBody(req);
      if (!text) {
        sendJson(res, { error: 'POST body must contain text' }, 400);
        return;
      }
      if (q.human === '1') {
        for (const character of Array.from(text)) {
          await sendCDP('Input.insertText', { text: character }, sessionId);
          const punctuationPause = /[\u3002\uff0c\uff01\uff1f,.!?;:\n]/.test(character) ? 70 : 0;
          const delay = 25 + Math.floor(Math.random() * 46) + punctuationPause;
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      } else {
        await sendCDP('Input.insertText', { text }, sessionId);
      }
      sendJson(res, { typed: true, length: text.length, human: q.human === '1' });
    } else if (pathname === '/key') {
      const sessionId = await ensureSession(q.target);
      const key = (await readBody(req)).trim();
      if (key === 'SelectAll') {
        const onMac = process.platform === 'darwin';
        const modifierKey = onMac ? 'Meta' : 'Control';
        const modifierCode = onMac ? 'MetaLeft' : 'ControlLeft';
        const modifierVirtualKey = onMac ? 91 : 17;
        const modifiers = onMac ? 4 : 2;
        await sendCDP('Input.dispatchKeyEvent', {
          type: 'rawKeyDown', key: modifierKey, code: modifierCode,
          windowsVirtualKeyCode: modifierVirtualKey, nativeVirtualKeyCode: modifierVirtualKey,
          modifiers,
        }, sessionId);
        await sendCDP('Input.dispatchKeyEvent', {
          type: 'rawKeyDown', key: 'a', code: 'KeyA',
          windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers,
        }, sessionId);
        await sendCDP('Input.dispatchKeyEvent', {
          type: 'keyUp', key: 'a', code: 'KeyA',
          windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers,
        }, sessionId);
        await sendCDP('Input.dispatchKeyEvent', {
          type: 'keyUp', key: modifierKey, code: modifierCode,
          windowsVirtualKeyCode: modifierVirtualKey, nativeVirtualKeyCode: modifierVirtualKey,
        }, sessionId);
        sendJson(res, { pressed: true, key, platform: process.platform });
        return;
      }
      const supported = {
        Backspace: { code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 },
        Enter: { code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 },
      };
      const info = supported[key];
      if (!info) {
        sendJson(res, { error: 'Unsupported key' }, 400);
        return;
      }
      await sendCDP('Input.dispatchKeyEvent', { type: 'keyDown', key, ...info }, sessionId);
      await new Promise((resolve) => setTimeout(resolve, 50));
      await sendCDP('Input.dispatchKeyEvent', { type: 'keyUp', key, ...info }, sessionId);
      sendJson(res, { pressed: true, key });
    } else if (pathname === '/scroll') {
      const sessionId = await ensureSession(q.target);
      const y = parseInt(q.y || '3000', 10);
      const direction = q.direction || 'down';
      let js;
      if (direction === 'top') js = 'window.scrollTo(0, 0); "scrolled to top"';
      else if (direction === 'bottom') js = 'window.scrollTo(0, document.body.scrollHeight); "scrolled to bottom"';
      else if (direction === 'up') js = `window.scrollBy(0, -${Math.abs(y)}); "scrolled up ${Math.abs(y)}px"`;
      else js = `window.scrollBy(0, ${Math.abs(y)}); "scrolled down ${Math.abs(y)}px"`;
      const resp = await sendCDP('Runtime.evaluate', { expression: js, returnByValue: true }, sessionId);
      await new Promise((resolve) => setTimeout(resolve, 800));
      sendJson(res, { value: resp.result?.result?.value });
    } else if (pathname === '/screenshot') {
      const sessionId = await ensureSession(q.target);
      const format = q.format || 'png';
      if (!['png', 'jpeg', 'webp'].includes(format)) throw new RequestError(400, 'Invalid screenshot format');
      const captureParams = { format, quality: format === 'jpeg' ? 80 : undefined };
      if (q.selector) {
        const expression = `(() => {
          const element = document.querySelector(${JSON.stringify(q.selector)});
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          return { x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: rect.width, height: rect.height };
        })()`;
        const geometry = await sendCDP('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
        const clip = geometry.result?.result?.value;
        if (!clip || clip.width <= 0 || clip.height <= 0) {
          return sendJson(res, { error: 'Screenshot selector not found' }, 404);
        }
        captureParams.clip = { ...clip, scale: 1 };
        captureParams.captureBeyondViewport = true;
      }
      const resp = await sendCDP('Page.captureScreenshot', captureParams, sessionId);
      if (output) {
        writeOutput(output, Buffer.from(resp.result.data, 'base64'));
        sendJson(res, { saved: true });
      } else {
        res.setHeader('Content-Type', `image/${format}`);
        res.end(Buffer.from(resp.result.data, 'base64'));
      }
    } else if (pathname === '/pdf') {
      const sessionId = await ensureSession(q.target);
      const resp = await sendCDP('Page.printToPDF', {
        printBackground: true,
        preferCSSPageSize: true,
        marginTop: 0.4,
        marginBottom: 0.4,
        marginLeft: 0.4,
        marginRight: 0.4,
      }, sessionId);
      if (output) {
        writeOutput(output, Buffer.from(resp.result.data, 'base64'));
        sendJson(res, { saved: true });
      } else {
        res.setHeader('Content-Type', 'application/pdf');
        res.end(Buffer.from(resp.result.data, 'base64'));
      }
    } else if (pathname === '/info') {
      const sessionId = await ensureSession(q.target);
      const resp = await sendCDP('Runtime.evaluate', {
        expression: 'JSON.stringify({title: document.title, url: location.href, ready: document.readyState})',
        returnByValue: true,
      }, sessionId);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(resp.result?.result?.value || '{}');
    } else {
      sendJson(res, {
        error: 'unknown endpoint',
        endpoints: ['/health', '/targets', '/new', '/close', '/navigate', '/back', '/eval', '/click', '/clickAt', '/type', '/key', '/setFiles', '/scroll', '/screenshot', '/pdf', '/info'],
      }, 404);
    }
  } catch (error) {
    sendJson(res, { error: error instanceof RequestError ? error.message : 'Runtime operation failed' }, error.status || 500);
  }
});

function rejectUpgrade(req, socket) {
  const response = !permittedSource(req) ? '403 Forbidden' :
    !authorized(req) ? '401 Unauthorized' : '426 Upgrade Required';
  socket.end(`HTTP/1.1 ${response}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

server.on('upgrade', rejectUpgrade);
server.on('connect', rejectUpgrade);
server.listen(PORT, '127.0.0.1', () => {
  console.log(`[CareerFlow Browser Runtime] Listening on http://127.0.0.1:${PORT}`);
});
