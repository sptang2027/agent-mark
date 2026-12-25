/**
 * Event-driven CDP daemon for Antigravity Desktop, Codex Desktop, and DeepSeek Harness Desktop
 * (Node.js 22+ native WebSocket / fetch).
 * Zero external dependencies, loopback-only, verifies target allowlist before injection,
 * and coordinates cold-start relaunches via shared lock files so coexisting with
 * AGY Plus and agent-finder never double-restarts desktop apps.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  APP_CODEX,
  APP_DESKTOP,
  APP_DSH,
  extractAppBundlePath,
  findAppBundle,
  findMainProcess,
  findPidsListeningOnPort,
  hasDebugPortFlag,
  isPidDescendantOf,
  listProcessListeningPorts,
  readCodexDevToolsActivePort,
  readDshDevToolsActivePort,
} from './apps.mjs';
import { acquireRelaunchLock, getRelaunchLockPath, releaseRelaunchLock } from './relaunch-lock.mjs';
import {
  buildInjectionPayload,
  classifyTarget,
  IGNORED_TARGET_TYPES,
  isCodexAppOriginUrl,
  isDshAppOriginUrl,
  validateCdpWsUrl,
} from './targets.mjs';

const HTTP_TIMEOUT_MS = 1500;
const WS_CONNECT_TIMEOUT_MS = 2500;
const CDP_CALL_TIMEOUT_MS = 3000;
const RELAUNCH_COOLDOWN_MS = 30000;

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchLoopbackJson(port, endpoint) {
  const res = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function probeAppCdpPort(pid, appCfg = APP_DESKTOP, deps = {}) {
  if (!pid) return null;
  const fetchJson = deps.fetchJson || fetchLoopbackJson;
  const listPorts = deps.listListeningPorts || listProcessListeningPorts;
  const findPidsOnPort = deps.findPidsOnPort || findPidsListeningOnPort;
  const defaultReadActivePort =
    appCfg?.id === APP_DSH.id
      ? readDshDevToolsActivePort
      : appCfg?.id === APP_CODEX.id
        ? readCodexDevToolsActivePort
        : null;
  const readActivePort = deps.readActivePort || defaultReadActivePort;
  const processTable = deps.processTable ?? null;

  if (appCfg?.devToolsActivePortRelPath && readActivePort) {
    const active = readActivePort();
    if (active && active.port) {
      const listeningPids = findPidsOnPort(active.port);
      const owned = listeningPids.some((listenPid) => isPidDescendantOf(listenPid, pid, processTable));
      if (owned) {
        try {
          const info = await fetchJson(active.port, '/json/version');
          const wsUrl =
            validateCdpWsUrl(info?.webSocketDebuggerUrl, active.port, '/devtools/browser/') ||
            (active.wsPath
              ? validateCdpWsUrl(`ws://127.0.0.1:${active.port}${active.wsPath}`, active.port, '/devtools/browser/')
              : null);
          if (wsUrl) return { port: active.port, browserWsUrl: wsUrl };
        } catch {}
      }
    }
  }

  const ports = listPorts(pid);
  for (const port of ports) {
    try {
      const info = await fetchJson(port, '/json/version');
      const wsUrl = validateCdpWsUrl(info?.webSocketDebuggerUrl, port, '/devtools/browser/');
      if (wsUrl) return { port, browserWsUrl: wsUrl };
    } catch {}
  }
  return null;
}

export async function listCdpTargets(port) {
  try {
    const raw = await fetchLoopbackJson(port, '/json/list');
    if (!Array.isArray(raw)) return [];
    const valid = [];
    for (const t of raw) {
      if (!t || !t.id || IGNORED_TARGET_TYPES.has(t.type)) continue;
      const wsUrl = validateCdpWsUrl(t.webSocketDebuggerUrl, port, '/devtools/page/');
      if (!wsUrl || !wsUrl.endsWith(`/${t.id}`)) continue;
      valid.push({ ...t, webSocketDebuggerUrl: wsUrl, debugPort: port });
    }
    return valid;
  } catch {
    return [];
  }
}

function openWebSocket(wsUrl, timeoutMs = WS_CONNECT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {}
      reject(new Error('WebSocket connection timeout'));
    }, timeoutMs);

    ws.addEventListener(
      'open',
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ws);
      },
      { once: true }
    );
    ws.addEventListener(
      'error',
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(err?.message || 'WebSocket connection failed'));
      },
      { once: true }
    );
  });
}

class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.onMessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'));
        else entry.resolve(msg.result);
      }
    };
    this.ws.addEventListener('message', this.onMessage);
  }

  call(method, params = {}, timeoutMs = CDP_CALL_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('WebSocket not open'));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timeout`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    this.ws.removeEventListener('message', this.onMessage);
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Session closed'));
    }
    this.pending.clear();
    try {
      this.ws.close();
    } catch {}
  }
}

async function isTargetInjectedOnSession(session, expectedFingerprint) {
  const expr =
    `window.__agentMarkInstalled === true && window.__agentMarkDocument === document && ` +
    `window.__agentMarkFingerprint === ${JSON.stringify(expectedFingerprint)}`;
  try {
    const res = await session.call('Runtime.evaluate', { expression: expr, returnByValue: true });
    return res?.result?.value === true;
  } catch {
    return false;
  }
}

export async function ensureTargetInjected(target, classification, bundle, appCfg = APP_DESKTOP) {
  const { overlay, fingerprint } = bundle;
  const ws = await openWebSocket(target.webSocketDebuggerUrl);
  const session = new CdpSession(ws);
  try {
    if (await isTargetInjectedOnSession(session, fingerprint)) {
      return { ok: true, alreadyInjected: true };
    }
    const payload = buildInjectionPayload(classification, overlay, {
      fingerprint,
      appId: appCfg?.id || APP_DESKTOP.id,
    });
    if (!payload) return { ok: false, skipped: true };

    await session.call('Page.enable').catch(() => {});
    await session.call('Page.addScriptToEvaluateOnNewDocument', { source: payload }).catch(() => {});

    const evalRes = await session.call('Runtime.evaluate', {
      expression: payload,
      awaitPromise: false,
    });
    if (evalRes?.exceptionDetails) {
      throw new Error(evalRes.exceptionDetails.text || 'Runtime.evaluate threw');
    }

    const verified = await isTargetInjectedOnSession(session, fingerprint);
    return { ok: verified, alreadyInjected: false };
  } finally {
    session.close();
  }
}

async function waitForProcessExit(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      execFileSync('/bin/kill', ['-0', String(pid)], { stdio: 'ignore' });
    } catch {
      return true;
    }
    await sleep(400);
  }
  return false;
}

export async function relaunchAppWithDebugPort(appCfg, pid, deps = {}) {
  const {
    findBundle = findAppBundle,
    acquireLock = acquireRelaunchLock,
    releaseLock = releaseRelaunchLock,
    lockPath = getRelaunchLockPath(appCfg),
    findMain = findMainProcess,
    execFile = execFileSync,
    waitExit = waitForProcessExit,
    spawnProc = spawn,
    logError = console.error,
  } = deps;

  const appPath = findBundle(appCfg);
  if (!appPath) return false;

  const lock = acquireLock(lockPath);
  if (!lock.acquired) {
    if (lock.error) {
      logError(`[agent-mark] Failed to create relaunch lock: ${lock.error.message || lock.error}`);
    } else {
      logError(`[agent-mark] Another daemon is already relaunching ${appCfg.name}; waiting for debug port…`);
    }
    return false;
  }

  try {
    const currentProc = findMain(appCfg);
    if (!currentProc || hasDebugPortFlag(currentProc) || currentProc.pid !== pid) {
      return false;
    }

    logError(`[agent-mark] ${appCfg.name} launched without debug port; restarting with --remote-debugging-port=0…`);
    try {
      execFile('/usr/bin/osascript', ['-e', `tell application id "${appCfg.bundleId}" to quit`], {
        timeout: 8000,
        stdio: 'ignore',
      });
    } catch (err) {
      logError(
        `[agent-mark] Graceful quit failed for ${appCfg.name} (pid=${pid}): ${err?.message || err}; skipping automatic relaunch.`
      );
      return false;
    }

    const exited = await waitExit(pid, 9000);
    if (!exited) {
      logError(
        `[agent-mark] ${appCfg.name} (pid=${pid}) did not exit gracefully in time; skipping automatic relaunch without sending SIGTERM.`
      );
      return false;
    }

    const cleanEnv = { ...process.env };
    delete cleanEnv.ELECTRON_RUN_AS_NODE;

    spawnProc('/usr/bin/open', ['-a', appPath, '--args', '--remote-debugging-port=0'], {
      detached: true,
      stdio: 'ignore',
      env: cleanEnv,
    }).unref();

    return true;
  } finally {
    releaseLock(lock);
  }
}

export function isTrustedDesktopUiOrigin(rawUrl, desktopMainPid, options = {}) {
  if (!rawUrl || !desktopMainPid) return false;
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') return false;
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return false;
  const pids = options.listeningPids ?? findPidsListeningOnPort(port);
  if (!pids.length) return false;
  return pids.some((pid) => isPidDescendantOf(pid, desktopMainPid, options.processTable ?? null));
}

export function classifyTrustedTarget(target, appCfg = APP_DESKTOP, desktopMainPid = null, options = {}) {
  const cls = classifyTarget(target, appCfg);
  if (!cls) return null;
  if (appCfg?.id === APP_CODEX.id) {
    if (!desktopMainPid) return null;
    return isCodexAppOriginUrl(target.url) ? cls : null;
  }
  if (appCfg?.id === APP_DSH.id) {
    if (!desktopMainPid) return null;
    return isDshAppOriginUrl(target.url) ? cls : null;
  }
  if (!isTrustedDesktopUiOrigin(target.url, desktopMainPid, options)) return null;
  return cls;
}

export function isVerifiedAppProcess(appCfg, proc) {
  if (!proc) return false;
  if (typeof appCfg?.verifyBundle !== 'function') return true;
  const procBundle = extractAppBundlePath(proc.command, appCfg);
  if (!procBundle) return false;
  return Boolean(appCfg.verifyBundle(procBundle));
}

export async function injectAppOnce(bundle, appCfg = APP_DESKTOP) {
  const proc = findMainProcess(appCfg);
  if (!proc || !isVerifiedAppProcess(appCfg, proc)) {
    return { app: appCfg.name, running: false, port: null, injected: 0 };
  }

  const cdpInfo = await probeAppCdpPort(proc.pid, appCfg);
  if (!cdpInfo) return { app: appCfg.name, running: true, port: null, injected: 0 };

  const targets = await listCdpTargets(cdpInfo.port);
  let count = 0;

  for (const target of targets) {
    const cls = classifyTrustedTarget(target, appCfg, proc.pid);
    if (!cls) continue;
    try {
      const res = await ensureTargetInjected(target, cls, bundle, appCfg);
      if (res.ok) count += 1;
    } catch {}
  }

  return { app: appCfg.name, running: true, port: cdpInfo.port, injected: count };
}

export class AgentMarkWatcher {
  constructor(bundle, appCfg = APP_DESKTOP, options = {}) {
    this.appCfg = appCfg;
    this.bundle = bundle;
    this.injectTarget = options.injectTarget || ensureTargetInjected;
    this.trustOptions = options.trustOptions || {};
    this.stopped = false;
    this.lastRelaunch = 0;
    this.inFlight = new Set();
    this.injectedFingerprints = new Map();
    this.activePort = null;
    this.activePid = null;
    this.browserWs = null;
    this.browserSession = null;
  }

  stop() {
    this.stopped = true;
    this.closeBrowserConnection();
  }

  closeBrowserConnection() {
    if (this.browserSession) {
      this.browserSession.close();
      this.browserSession = null;
    }
    this.browserWs = null;
    this.activePort = null;
    this.activePid = null;
    this.injectedFingerprints.clear();
  }

  async handleTarget(target, options = {}) {
    if (!target || !target.id) return;
    const cls = classifyTrustedTarget(target, this.appCfg, this.activePid, {
      ...this.trustOptions,
      ...options,
    });
    if (!cls) {
      this.injectedFingerprints.delete(target.id);
      return;
    }

    const expectedFp = this.bundle.fingerprint;
    if (this.injectedFingerprints.get(target.id) === expectedFp) return;

    if (this.inFlight.has(target.id)) return;
    this.inFlight.add(target.id);

    try {
      const wsUrl = validateCdpWsUrl(
        target.webSocketDebuggerUrl || `ws://127.0.0.1:${this.activePort}/devtools/page/${target.id}`,
        this.activePort,
        '/devtools/page/'
      );
      if (!wsUrl) return;
      const normalizedTarget = { ...target, webSocketDebuggerUrl: wsUrl, debugPort: this.activePort };

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          const res = await this.injectTarget(normalizedTarget, cls, this.bundle, this.appCfg);
          if (res.ok) {
            this.injectedFingerprints.set(target.id, expectedFp);
            return;
          }
          if (res.skipped) return;
        } catch {}
        if (attempt < 3) await sleep(attempt * 250);
      }
    } finally {
      this.inFlight.delete(target.id);
    }
  }

  async scanAllTargets() {
    if (!this.activePort) return;
    const targets = await listCdpTargets(this.activePort);
    const liveIds = new Set(targets.map((t) => t.id));
    for (const id of this.injectedFingerprints.keys()) {
      if (!liveIds.has(id)) {
        this.injectedFingerprints.delete(id);
      }
    }
    await Promise.all(targets.map((t) => this.handleTarget(t)));
  }

  async attachBrowser(pid, cdpInfo) {
    this.activePid = pid;
    this.activePort = cdpInfo.port;
    const ws = await openWebSocket(cdpInfo.browserWsUrl);
    const session = new CdpSession(ws);
    this.browserWs = ws;
    this.browserSession = session;

    const onEvent = (event) => {
      let msg;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.method === 'Target.targetDestroyed') {
        const id = msg.params?.targetId;
        if (id) this.injectedFingerprints.delete(id);
        return;
      }
      if (msg.method === 'Target.targetCreated' || msg.method === 'Target.targetInfoChanged') {
        const info = msg.params?.targetInfo;
        if (!info || !info.targetId || IGNORED_TARGET_TYPES.has(info.type)) return;
        this.handleTarget({
          id: info.targetId,
          type: info.type,
          title: info.title || '',
          url: info.url || '',
        }).catch(() => {});
      }
    };
    ws.addEventListener('message', onEvent);

    await session.call('Target.setDiscoverTargets', { discover: true });
    await this.scanAllTargets();

    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearInterval(watchdog);
        ws.removeEventListener('message', onEvent);
        resolve();
      };
      ws.addEventListener('close', finish, { once: true });
      ws.addEventListener('error', finish, { once: true });

      const watchdog = setInterval(() => {
        if (this.stopped || ws.readyState !== WebSocket.OPEN) {
          finish();
          return;
        }
        this.scanAllTargets().catch(() => {});
      }, 4000);
    });

    this.closeBrowserConnection();
  }

  async runLoop() {
    while (!this.stopped) {
      try {
        const proc = findMainProcess(this.appCfg);
        if (!proc || !isVerifiedAppProcess(this.appCfg, proc)) {
          await sleep(3000);
          continue;
        }

        const existingCdp = await probeAppCdpPort(proc.pid, this.appCfg);
        if (existingCdp) {
          await this.attachBrowser(proc.pid, existingCdp);
          await sleep(2000);
          continue;
        }

        if (!hasDebugPortFlag(proc)) {
          if (Date.now() - this.lastRelaunch > RELAUNCH_COOLDOWN_MS) {
            const relaunched = await relaunchAppWithDebugPort(this.appCfg, proc.pid);
            if (relaunched) {
              this.lastRelaunch = Date.now();
              await sleep(7000);
            } else {
              await sleep(5000);
            }
            continue;
          }
          await sleep(3000);
          continue;
        }

        await sleep(1500);
        continue;
      } catch (err) {
        console.error(`[agent-mark] (${this.appCfg.name}) Watcher error: ${err?.message || err}`);
        this.closeBrowserConnection();
      }
      await sleep(2000);
    }
  }
}
