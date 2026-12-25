import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {
  APP_CODEX,
  APP_DESKTOP,
  APP_DSH,
  SUPPORTED_APPS,
  extractAppBundlePath,
  findMainProcess,
  getDshDevToolsActivePortPath,
  isDshAppBundle,
  parsePsOutput,
  readDshDevToolsActivePort,
} from '../src/adapters/antigravity/apps.mjs';
import {
  AgentMarkWatcher,
  classifyTrustedTarget,
  isVerifiedAppProcess,
  probeAppCdpPort,
  relaunchAppWithDebugPort,
} from '../src/adapters/antigravity/cdp-daemon.mjs';
import { runCli } from '../src/adapters/antigravity/cli.mjs';
import { getRelaunchLockPath } from '../src/adapters/antigravity/relaunch-lock.mjs';
import {
  buildInjectionPayload,
  classifyTarget,
  isDshAppOriginUrl,
  isMainTargetUrl,
} from '../src/adapters/antigravity/targets.mjs';
import { buildArtifacts } from '../tools/build.mjs';

test('isDshAppBundle verifies Info.plist CFBundleIdentifier com.deepseek.dsh and rejects other bundles', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-dsh-bundle-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // 1. Valid XML Info.plist with com.deepseek.dsh
  const validApp = path.join(tmpDir, 'DeepSeek Harness.app');
  fs.mkdirSync(path.join(validApp, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(validApp, 'Contents', 'Info.plist'),
    '<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.deepseek.dsh</string></dict></plist>',
    'utf8'
  );
  assert.equal(isDshAppBundle(validApp), true);

  // 2. Valid binary plist fallback via plutil
  const binApp = path.join(tmpDir, 'DeepSeek Harness Binary.app');
  fs.mkdirSync(path.join(binApp, 'Contents'), { recursive: true });
  fs.writeFileSync(path.join(binApp, 'Contents', 'Info.plist'), 'bplist00mock', 'utf8');
  assert.equal(
    isDshAppBundle(binApp, {
      execFileSync: () => 'com.deepseek.dsh\n',
    }),
    true
  );

  // 3. Rejected: different bundle identifier
  const otherApp = path.join(tmpDir, 'OtherApp.app');
  fs.mkdirSync(path.join(otherApp, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(otherApp, 'Contents', 'Info.plist'),
    '<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.example.other</string></dict></plist>',
    'utf8'
  );
  assert.equal(
    isDshAppBundle(otherApp, {
      execFileSync: () => 'com.example.other\n',
    }),
    false
  );

  // 4. Rejected: non-existent bundle
  assert.equal(isDshAppBundle(path.join(tmpDir, 'Missing.app')), false);
});

test('findMainProcess for DeepSeek Harness matches space-containing paths strictly and rejects sdk-runtime, lldb, vim, helpers', () => {
  const spoofedTable = parsePsOutput([
    '201 1 /Applications/DeepSeek Harness.app/Contents/Resources/deepseek-harness-sdk-runtime --stdio',
    '202 1 deepseek-harness-sdk-runtime /Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
    '203 1 /usr/local/bin/deepseek-harness-sdk-runtime /Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
    '204 1 /Users/test/bin/deepseek-harness-sdk-runtime Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
    '205 1 lldb /Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
    '206 1 /usr/bin/lldb /Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
    '207 1 vim /Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
    '208 1 /usr/bin/vim -R /Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
    '209 1 /Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek HarnessHelper',
    '210 1 /Applications/DeepSeek Harness.app/Contents/Frameworks/DeepSeek Harness Helper (Renderer).app/Contents/MacOS/DeepSeek Harness Helper (Renderer) --type=renderer',
    '211 1 /Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness --type=gpu-process',
    '212 1 node /Users/test/agent-mark/mac/bin/agent-mark.js --watch /Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
  ].join('\n'));
  assert.equal(findMainProcess(APP_DSH, spoofedTable), null);

  const realTable = parsePsOutput([
    '600 1 /Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness --remote-debugging-port=0',
    '601 600 /Applications/DeepSeek Harness.app/Contents/Resources/deepseek-harness-sdk-runtime',
    '602 600 /Applications/DeepSeek Harness.app/Contents/Frameworks/DeepSeek Harness Helper (Renderer).app/Contents/MacOS/DeepSeek Harness Helper (Renderer) --type=renderer',
  ].join('\n'));
  const mainProc = findMainProcess(APP_DSH, realTable);
  assert.equal(mainProc?.pid, 600);
  assert.equal(extractAppBundlePath(mainProc.command, APP_DSH), '/Applications/DeepSeek Harness.app');

  const spaceUserTable = parsePsOutput(
    '603 1 /Users/Jane Doe/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness --remote-debugging-port=0'
  );
  const spaceProc = findMainProcess(APP_DSH, spaceUserTable);
  assert.equal(spaceProc?.pid, 603);
  assert.equal(
    extractAppBundlePath(spaceProc.command, APP_DSH),
    '/Users/Jane Doe/Applications/DeepSeek Harness.app'
  );
});

test('DeepSeek Harness shared relaunch lock is agent-cdp-relaunch-dsh.lock and relaunch never sends SIGTERM', async (t) => {
  assert.equal(path.basename(getRelaunchLockPath('dsh')), 'agent-cdp-relaunch-dsh.lock');
  assert.equal(path.basename(getRelaunchLockPath(APP_DSH)), 'agent-cdp-relaunch-dsh.lock');
  assert.notEqual(getRelaunchLockPath(APP_DSH), getRelaunchLockPath(APP_CODEX));
  assert.notEqual(getRelaunchLockPath(APP_DSH), getRelaunchLockPath(APP_DESKTOP));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-dsh-relaunch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Case 1: osascript graceful quit fails -> abort cleanly without SIGTERM
  {
    const lockPath = path.join(dir, 'dsh-fail.lock');
    const execCalls = [];
    const spawnCalls = [];
    const res = await relaunchAppWithDebugPort(APP_DSH, 7101, {
      findBundle: () => '/Applications/DeepSeek Harness.app',
      lockPath,
      findMain: () => ({
        pid: 7101,
        ppid: 1,
        command: '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
      }),
      execFile: (cmd, args) => {
        execCalls.push({ cmd, args });
        throw new Error('osascript failed');
      },
      waitExit: async () => {
        throw new Error('waitExit should not run');
      },
      spawnProc: (...args) => {
        spawnCalls.push(args);
        return { unref() {} };
      },
      logError: () => {},
    });
    assert.equal(res, false);
    assert.equal(execCalls.length, 1);
    assert.equal(execCalls[0].cmd, '/usr/bin/osascript');
    assert.match(execCalls[0].args[1], /com\.deepseek\.dsh/);
    assert.equal(spawnCalls.length, 0);
    assert.equal(fs.existsSync(lockPath), false);
  }

  // Case 2: graceful exit times out -> abort cleanly without SIGTERM
  {
    const lockPath = path.join(dir, 'dsh-timeout.lock');
    const execCalls = [];
    const spawnCalls = [];
    const res = await relaunchAppWithDebugPort(APP_DSH, 7102, {
      findBundle: () => '/Applications/DeepSeek Harness.app',
      lockPath,
      findMain: () => ({
        pid: 7102,
        ppid: 1,
        command: '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
      }),
      execFile: (cmd, args) => execCalls.push({ cmd, args }),
      waitExit: async () => false,
      spawnProc: (...args) => {
        spawnCalls.push(args);
        return { unref() {} };
      },
      logError: () => {},
    });
    assert.equal(res, false);
    assert.ok(execCalls.every((c) => c.cmd !== '/bin/kill'), 'must never send SIGTERM');
    assert.equal(spawnCalls.length, 0);
    assert.equal(fs.existsSync(lockPath), false);
  }

  // Case 3: graceful exit succeeds -> relaunches DeepSeek Harness.app with --remote-debugging-port=0
  {
    const lockPath = path.join(dir, 'dsh-ok.lock');
    const spawnCalls = [];
    const res = await relaunchAppWithDebugPort(APP_DSH, 7103, {
      findBundle: () => '/Applications/DeepSeek Harness.app',
      lockPath,
      findMain: () => ({
        pid: 7103,
        ppid: 1,
        command: '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness',
      }),
      execFile: () => {},
      waitExit: async () => true,
      spawnProc: (cmd, args) => {
        spawnCalls.push({ cmd, args });
        return { unref() {} };
      },
      logError: () => {},
    });
    assert.equal(res, true);
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].cmd, '/usr/bin/open');
    assert.deepEqual(spawnCalls[0].args, [
      '-a',
      '/Applications/DeepSeek Harness.app',
      '--args',
      '--remote-debugging-port=0',
    ]);
    assert.equal(fs.existsSync(lockPath), false);
  }
});

test('@deepseek-ai/dsh-desktop/DevToolsActivePort path, parsing, PID ownership verification, and lsof fallback', async (t) => {
  assert.equal(
    getDshDevToolsActivePortPath('/Users/tester'),
    path.join('/Users/tester', 'Library', 'Application Support', '@deepseek-ai', 'dsh-desktop', 'DevToolsActivePort')
  );

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-dsh-port-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const portFile = path.join(dir, 'DevToolsActivePort');
  fs.writeFileSync(portFile, '61234\n/devtools/browser/dsh-uuid-01', 'utf8');
  assert.deepEqual(readDshDevToolsActivePort(portFile), {
    port: 61234,
    wsPath: '/devtools/browser/dsh-uuid-01',
  });

  // 1. Owned DevToolsActivePort resolves immediately without lsof fallback
  let lsofCalled = false;
  const hit = await probeAppCdpPort(8201, APP_DSH, {
    readActivePort: () => ({ port: 61234, wsPath: '/devtools/browser/dsh-uuid-01' }),
    findPidsOnPort: (port) => (port === 61234 ? [8201] : []),
    listListeningPorts: () => {
      lsofCalled = true;
      return [];
    },
    fetchJson: async (port) => ({
      webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/dsh-uuid-01`,
    }),
  });
  assert.deepEqual(hit, {
    port: 61234,
    browserWsUrl: 'ws://127.0.0.1:61234/devtools/browser/dsh-uuid-01',
  });
  assert.equal(lsofCalled, false);

  // 2. Stale DevToolsActivePort owned by another PID falls back to lsof loopback port
  const fallbackHit = await probeAppCdpPort(8201, APP_DSH, {
    readActivePort: () => ({ port: 61234, wsPath: '/devtools/browser/stale' }),
    findPidsOnPort: () => [9999],
    processTable: [
      { pid: 8201, ppid: 1, command: '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness --remote-debugging-port=0' },
      { pid: 9999, ppid: 1, command: 'other-service' },
    ],
    listListeningPorts: () => [61999],
    fetchJson: async (port) => ({
      webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/dsh-fallback`,
    }),
  });
  assert.deepEqual(fallbackHit, {
    port: 61999,
    browserWsUrl: 'ws://127.0.0.1:61999/devtools/browser/dsh-fallback',
  });
});

test('DeepSeek Harness target allowlist accepts only dsh-app://app/ and runtime origin guard blocks external sites', async () => {
  assert.equal(isDshAppOriginUrl('dsh-app://app/'), true);
  assert.equal(isDshAppOriginUrl('dsh-app://app/sessions/sess_01?tab=chat'), true);
  assert.equal(isDshAppOriginUrl('dsh-app://app/#/session/sess_02'), true);
  assert.equal(isMainTargetUrl('dsh-app://app/', APP_DSH), true);
  assert.equal(isMainTargetUrl('dsh-app://evil.com/', APP_DSH), false);
  assert.equal(isMainTargetUrl('dsh-app://app:8080/', APP_DSH), false);
  assert.equal(isMainTargetUrl('dsh-app://user@app/', APP_DSH), false);
  assert.equal(isMainTargetUrl('app://-/index.html', APP_DSH), false);
  assert.equal(isMainTargetUrl('https://chat.deepseek.com/', APP_DSH), false);
  assert.equal(isMainTargetUrl('https://example.com/', APP_DSH), false);
  assert.equal(isMainTargetUrl('http://127.0.0.1:5123/', APP_DSH), false);
  assert.equal(isMainTargetUrl('file:///index.html', APP_DSH), false);

  const dshMainTarget = { id: 'dsh-page-1', type: 'page', url: 'dsh-app://app/' };
  const externalTarget = { id: 'dsh-ext-1', type: 'page', url: 'https://deepseek.com/docs' };
  const workerTarget = { id: 'dsh-sw-1', type: 'service_worker', url: 'dsh-app://app/sw.js' };

  assert.deepEqual(classifyTarget(dshMainTarget, APP_DSH), { kind: 'main' });
  assert.equal(classifyTarget(externalTarget, APP_DSH), null);
  assert.equal(classifyTarget(workerTarget, APP_DSH), null);

  assert.deepEqual(classifyTrustedTarget(dshMainTarget, APP_DSH, 8201), { kind: 'main' });
  assert.equal(classifyTrustedTarget(dshMainTarget, APP_DSH, null), null);
  assert.equal(classifyTrustedTarget(externalTarget, APP_DSH, 8201), null);

  const injectedIds = [];
  const watcher = new AgentMarkWatcher(
    { overlay: '', fingerprint: 'am-dsh-test00000001' },
    APP_DSH,
    {
      injectTarget: async (target) => {
        injectedIds.push(target.id);
        return { ok: true, alreadyInjected: false };
      },
    }
  );
  watcher.activePid = 8201;
  watcher.activePort = 61234;
  await watcher.handleTarget(externalTarget);
  await watcher.handleTarget(workerTarget);
  await watcher.handleTarget(dshMainTarget);
  assert.deepEqual(injectedIds, ['dsh-page-1']);

  // Runtime origin guard inside buildInjectionPayload
  const payload = buildInjectionPayload(
    { kind: 'main' },
    'window.__agentMarkInstalled = true; window.__agentMarkSentinel = "dsh-ok";',
    { fingerprint: 'am-dsh-guard000001', appId: APP_DSH.id }
  );

  const runAt = (locationObj) => {
    const win = { location: locationObj };
    win.window = win;
    vm.runInNewContext(payload, { window: win, location: locationObj });
    return win;
  };

  for (const blocked of [
    { protocol: 'https:', hostname: 'example.com', port: '' },
    { protocol: 'https:', hostname: 'chat.deepseek.com', port: '' },
    { protocol: 'http:', hostname: '127.0.0.1', port: '5123' },
    { protocol: 'app:', hostname: '-', port: '' },
    { protocol: 'dsh-app:', hostname: 'evil.com', port: '' },
    { protocol: 'dsh-app:', hostname: 'app', port: '8080' },
    { protocol: 'file:', hostname: '', port: '' },
  ]) {
    const win = runAt(blocked);
    const leaked = Object.keys(win).filter((k) => k.startsWith('__agentMark'));
    assert.deepEqual(leaked, [], `must block and leak zero globals on ${blocked.protocol}//${blocked.hostname}:${blocked.port}`);
  }

  const okWin = runAt({ protocol: 'dsh-app:', hostname: 'app', port: '' });
  assert.equal(okWin.__agentMarkRequestedFingerprint, 'am-dsh-guard000001');
  assert.equal(okWin.__agentMarkInstalled, true);
  assert.equal(okWin.__agentMarkSentinel, 'dsh-ok');
});

function createDshDomSandbox({
  location = { protocol: 'dsh-app:', hostname: 'app', port: '', pathname: '/', search: '?sessionId=sess_alpha', hash: '' },
  nodeKey = 'node-alpha-1',
  turnId = 'turn-alpha-1',
  initialDraft = '',
  lexicalMode = 'paste', // 'paste' | 'beforeinput' | 'execCommand'
  title = '',
} = {}) {
  const storage = new Map();
  const timers = new Set();
  const winListeners = new Map();
  const docListeners = new Map();

  function matchesSimpleSelector(el, sel) {
    const s = sel.trim();
    if (!s || !el || el.nodeType !== 1) return false;
    if (s === '*') return true;

    const parts = s.split(/\s+/);
    if (parts.length > 1) {
      if (!matchesSimpleSelector(el, parts[parts.length - 1])) return false;
      let cur = el.parentElement;
      for (let i = parts.length - 2; i >= 0; i -= 1) {
        let matched = false;
        while (cur) {
          if (matchesSimpleSelector(cur, parts[i])) {
            matched = true;
            cur = cur.parentElement;
            break;
          }
          cur = cur.parentElement;
        }
        if (!matched) return false;
      }
      return true;
    }

    let rest = s;
    const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[0].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }

    while (rest.length > 0) {
      if (rest.startsWith(':not(')) {
        const end = rest.indexOf(')');
        if (end < 0) return false;
        const inner = rest.slice(5, end);
        if (matchesSimpleSelector(el, inner)) return false;
        rest = rest.slice(end + 1);
      } else if (rest.startsWith('.')) {
        const m = rest.match(/^\.([a-zA-Z0-9_-]+)/);
        if (!m || !el.classList.contains(m[1])) return false;
        rest = rest.slice(m[0].length);
      } else if (rest.startsWith('[')) {
        const m = rest.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/);
        if (!m) return false;
        const val = el.getAttribute(m[1]);
        if (m[2] !== undefined) {
          if (val !== m[2]) return false;
        } else if (val === null) {
          return false;
        }
        rest = rest.slice(m[0].length);
      } else {
        return false;
      }
    }
    return true;
  }

  function matchesSelector(el, selector) {
    if (!selector || !el || el.nodeType !== 1) return false;
    return String(selector)
      .split(',')
      .some((part) => matchesSimpleSelector(el, part));
  }

  function createTextNode(value) {
    return {
      nodeType: 3,
      nodeValue: String(value ?? ''),
      get textContent() {
        return this.nodeValue;
      },
      set textContent(v) {
        this.nodeValue = String(v ?? '');
      },
      parentElement: null,
      parentNode: null,
      isConnected: true,
    };
  }

  function createEl(tag) {
    const attrs = new Map();
    const cls = new Set();
    const listeners = new Map();
    const childNodes = [];
    let rawText = '';

    const el = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      style: {
        setProperty(k, v) {
          this[k] = v;
        },
        getPropertyValue(k) {
          return this[k] || '';
        },
        removeProperty(k) {
          delete this[k];
        },
      },
      parentElement: null,
      parentNode: null,
      isConnected: true,
      disabled: false,
      value: '',
      type: '',
      get childNodes() {
        return childNodes;
      },
      get children() {
        return childNodes.filter((n) => n.nodeType === 1);
      },
      get firstChild() {
        return childNodes[0] || null;
      },
      get lastElementChild() {
        const c = this.children;
        return c[c.length - 1] || null;
      },
      get className() {
        return [...cls].join(' ');
      },
      set className(v) {
        cls.clear();
        for (const item of String(v || '').split(/\s+/).filter(Boolean)) cls.add(item);
      },
      classList: {
        add: (...a) => a.forEach((x) => cls.add(x)),
        remove: (...a) => a.forEach((x) => cls.delete(x)),
        toggle: (x, f) => {
          const on = f === undefined ? !cls.has(x) : Boolean(f);
          if (on) cls.add(x);
          else cls.delete(x);
          return on;
        },
        contains: (x) => cls.has(x),
      },
      get isContentEditable() {
        return attrs.get('contenteditable') === 'true';
      },
      get textContent() {
        if (childNodes.length === 0) return rawText;
        return childNodes.map((n) => n.textContent || '').join('');
      },
      set textContent(v) {
        childNodes.length = 0;
        rawText = String(v ?? '');
      },
      get innerText() {
        if (childNodes.length === 0) return rawText;
        return childNodes
          .map((n) => {
            if (n.nodeType === 1 && n.tagName === 'P') return n.innerText;
            return n.textContent || '';
          })
          .join('\n');
      },
      set innerHTML(v) {
        const html = String(v ?? '');
        this._innerHTML = html;
        if (html.includes('class="ag-annot-pop-ta"')) {
          childNodes.length = 0;
          const ta = createEl('textarea');
          ta.className = 'ag-annot-pop-ta';
          const voiceBtn = createEl('button');
          voiceBtn.setAttribute('data-action', 'voice-note');
          const closeBtn = createEl('button');
          closeBtn.setAttribute('data-action', 'close-editor');
          this.appendChild(ta);
          this.appendChild(voiceBtn);
          this.appendChild(closeBtn);
        }
      },
      get innerHTML() {
        return this._innerHTML || '';
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'class') this.className = v;
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      appendChild(c) {
        if (c.parentElement && typeof c.parentElement.removeChild === 'function') {
          c.parentElement.removeChild(c);
        }
        c.parentElement = this;
        c.parentNode = this;
        childNodes.push(c);
        return c;
      },
      removeChild(c) {
        const idx = childNodes.indexOf(c);
        if (idx >= 0) {
          childNodes.splice(idx, 1);
          c.parentElement = null;
          c.parentNode = null;
        }
        return c;
      },
      insertBefore(c, ref) {
        const idx = ref ? childNodes.indexOf(ref) : -1;
        c.parentElement = this;
        c.parentNode = this;
        if (idx >= 0) childNodes.splice(idx, 0, c);
        else childNodes.push(c);
        return c;
      },
      after(node) {
        if (!this.parentElement) return;
        if (node.parentElement && typeof node.parentElement.removeChild === 'function') {
          node.parentElement.removeChild(node);
        }
        const siblings = this.parentElement.childNodes;
        const idx = siblings.indexOf(this);
        node.parentElement = this.parentElement;
        node.parentNode = this.parentElement;
        if (idx >= 0) siblings.splice(idx + 1, 0, node);
        else siblings.push(node);
      },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      matches(sel) {
        return matchesSelector(this, sel);
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.nodeType === 1 && matchesSelector(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const child of node.children || []) {
            if (matchesSelector(child, sel)) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = listeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      dispatchEvent(ev) {
        ev.target = ev.target || this;
        ev.currentTarget = this;
        for (const fn of [...(listeners.get(ev.type) || [])]) fn(ev);
        if (ev.bubbles && this.parentElement) {
          this.parentElement.dispatchEvent(ev);
        }
        return !ev.defaultPrevented;
      },
      click() {
        const ev = createEvent('click', { bubbles: true, cancelable: true });
        this.dispatchEvent(ev);
      },
      focus() {
        document.activeElement = this;
      },
      blur() {
        if (document.activeElement === this) document.activeElement = document.body;
      },
      getBoundingClientRect: () => ({ left: 100, top: 180, right: 640, bottom: 220, width: 540, height: 40 }),
      attachShadow() {
        const sr = createEl('shadow-root');
        const nodes = {
          '.ov-root': createEl('div'),
          '.composite-hl-hover': createEl('div'),
          '.composite-hl-active': createEl('div'),
          '.composite-hl-flash': createEl('div'),
          '.hover-btn': createEl('button'),
          '.sel-btn': createEl('button'),
          '.dock-wrap': createEl('div'),
          '.panel-card': createEl('div'),
          '.dock-bar': createEl('div'),
          '.note-mode-popover': createEl('div'),
          '.theme-picker-popover': createEl('div'),
          '.slot-root': createEl('div'),
          '.sb-root': createEl('div'),
        };
        sr.querySelector = (sel) => nodes[sel] || null;
        this.shadowRoot = sr;
        return sr;
      },
      remove() {
        if (this.parentElement) this.parentElement.removeChild(this);
        this.isConnected = false;
      },
    };
    return el;
  }

  function createEvent(type, init = {}) {
    return {
      type,
      bubbles: Boolean(init.bubbles),
      cancelable: Boolean(init.cancelable),
      inputType: init.inputType,
      data: init.data,
      clipboardData: init.clipboardData,
      defaultPrevented: false,
      preventDefault() {
        if (this.cancelable) this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
  }

  class MockEvent {
    constructor(type, init = {}) {
      Object.assign(this, createEvent(type, init));
    }
  }
  class MockInputEvent extends MockEvent {}
  class MockClipboardEvent extends MockEvent {}
  class MockDataTransfer {
    constructor() {
      this._map = new Map();
    }
    setData(type, val) {
      this._map.set(type, String(val ?? ''));
    }
    getData(type) {
      return this._map.get(type) || '';
    }
  }

  const docEl = createEl('html');
  const head = createEl('head');
  const body = createEl('body');
  docEl.appendChild(head);
  docEl.appendChild(body);

  // DeepSeek Harness semantic conversation hierarchy
  const convScroll = createEl('div');
  convScroll.setAttribute('data-conversation-scroll', 'true');
  const convContent = createEl('div');
  convContent.setAttribute('data-conversation-content', 'true');
  const chatHistory = createEl('div');
  chatHistory.setAttribute('data-chat-history', 'true');
  convScroll.appendChild(convContent);
  convContent.appendChild(chatHistory);
  body.appendChild(convScroll);

  const turn = createEl('div');
  turn.setAttribute('data-chat-turn', turnId);
  if (nodeKey) turn.setAttribute('data-chat-node-key', nodeKey);
  chatHistory.appendChild(turn);

  // User flow (must be skipped for annotation)
  const userFlow = createEl('div');
  userFlow.setAttribute('data-chat-flow', 'true');
  userFlow.setAttribute('data-chat-flow-kind', 'user');
  userFlow.setAttribute('data-chat-node-key', 'node-user-1');
  const userSurface = createEl('div');
  userSurface.setAttribute('data-text-interaction-surface', 'true');
  const userSource = createEl('div');
  userSource.setAttribute('data-text-interaction-source', 'user');
  const userP = createEl('p');
  userP.textContent = 'Help me refactor the daemon lock logic.';
  userSource.appendChild(userP);
  userSurface.appendChild(userSource);
  userFlow.appendChild(userSurface);
  turn.appendChild(userFlow);

  // Assistant long-form flow (must be annotatable)
  const assistantFlow = createEl('div');
  assistantFlow.setAttribute('data-chat-flow', 'true');
  assistantFlow.setAttribute('data-chat-flow-kind', 'assistant');
  assistantFlow.setAttribute('data-chat-node-key', 'node-asst-1');
  const asstSurface = createEl('div');
  asstSurface.setAttribute('data-text-interaction-surface', 'true');
  const asstSource = createEl('div');
  asstSource.setAttribute('data-text-interaction-source', 'assistant');
  const assistantP1 = createEl('p');
  assistantP1.textContent = 'First, isolate the shared lock file under os.tmpdir().';
  const assistantP2 = createEl('p');
  assistantP2.textContent = 'Second, verify DevToolsActivePort PID ownership before connecting.';
  asstSource.appendChild(assistantP1);
  asstSource.appendChild(assistantP2);
  asstSurface.appendChild(asstSource);
  assistantFlow.appendChild(asstSurface);
  turn.appendChild(assistantFlow);

  // DeepSeek Harness Lexical composer
  const composerSeat = createEl('div');
  composerSeat.setAttribute('data-composer-seat', 'true');
  const lexicalEl = createEl('div');
  lexicalEl.setAttribute('data-lexical-editor', 'true');
  lexicalEl.setAttribute('contenteditable', 'true');
  lexicalEl.setAttribute('role', 'textbox');

  function setLexicalDomText(val) {
    lexicalEl.childNodes.length = 0;
    const text = String(val ?? '');
    if (!text) {
      const p = createEl('p');
      p.appendChild(createEl('br'));
      lexicalEl.appendChild(p);
      return;
    }
    for (const line of text.split('\n')) {
      const p = createEl('p');
      p.appendChild(createTextNode(line));
      lexicalEl.appendChild(p);
    }
  }
  setLexicalDomText(initialDraft);
  composerSeat.appendChild(lexicalEl);

  const composerFooter = createEl('div');
  composerFooter.setAttribute('data-composer-footer', 'true');
  const sendBtn = createEl('button');
  sendBtn.type = 'submit';
  sendBtn.setAttribute('aria-label', 'Send');
  sendBtn.disabled = !initialDraft;
  composerFooter.appendChild(sendBtn);
  composerSeat.appendChild(composerFooter);
  body.appendChild(composerSeat);

  const editorEvents = [];
  let lexicalEditorStateText = initialDraft;
  let submittedText = null;

  lexicalEl.addEventListener('paste', (ev) => {
    const pasted = ev.clipboardData?.getData?.('text/plain') || '';
    editorEvents.push({ type: 'paste', text: pasted });
    if (lexicalMode === 'paste') {
      ev.preventDefault();
      lexicalEditorStateText = pasted;
      setLexicalDomText(pasted);
      sendBtn.disabled = !pasted.trim();
    }
  });
  lexicalEl.addEventListener('beforeinput', (ev) => {
    editorEvents.push({ type: 'beforeinput', inputType: ev.inputType, data: ev.data });
    if (lexicalMode === 'beforeinput') {
      ev.preventDefault();
      const next = ev.inputType === 'deleteContentBackward' ? '' : String(ev.data || '');
      lexicalEditorStateText = next;
      setLexicalDomText(next);
      sendBtn.disabled = !next.trim();
    }
  });
  lexicalEl.addEventListener('input', (ev) => {
    editorEvents.push({ type: 'input', inputType: ev.inputType, data: ev.data });
    lexicalEditorStateText = String(lexicalEl.innerText || '').trim();
    sendBtn.disabled = !lexicalEditorStateText;
  });

  sendBtn.addEventListener('click', () => {
    if (sendBtn.disabled) return;
    submittedText = lexicalEditorStateText;
    lexicalEditorStateText = '';
    setLexicalDomText('');
    sendBtn.disabled = true;
  });

  const selectionState = {
    ranges: [],
    isCollapsed: true,
    get rangeCount() {
      return this.ranges.length;
    },
    getRangeAt(i) {
      return this.ranges[i];
    },
    removeAllRanges() {
      this.ranges = [];
      this.isCollapsed = true;
    },
    addRange(r) {
      this.ranges = [r];
      this.isCollapsed = Boolean(r.collapsed);
    },
    toString: () => '',
  };

  const document = {
    readyState: 'complete',
    title,
    documentElement: docEl,
    body,
    head,
    activeElement: body,
    createElement: createEl,
    createTextNode,
    createRange: () => ({
      node: null,
      collapsed: false,
      selectNodeContents(n) {
        this.node = n;
        this.collapsed = false;
      },
      setStart(n) {
        this.node = n;
      },
      setEnd(n) {
        this.node = n;
        this.collapsed = true;
      },
      collapse() {
        this.collapsed = true;
      },
      deleteContents() {
        if (this.node && this.node.childNodes) {
          this.node.childNodes.length = 0;
        }
      },
    }),
    execCommand(cmd, _ui, val) {
      editorEvents.push({ type: 'execCommand', cmd, val });
      if (lexicalMode === 'execCommand' && cmd === 'insertText') {
        const next = String(val || '');
        lexicalEditorStateText = next;
        setLexicalDomText(next);
        sendBtn.disabled = !next.trim();
        return true;
      }
      return false;
    },
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = docListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent(ev) {
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn(ev);
      return !ev.defaultPrevented;
    },
  };

  const win = {
    location,
    navigator: { language: 'zh-CN' },
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    matchMedia: () => ({ matches: false }),
    getSelection: () => selectionState,
    getComputedStyle: () => ({ overflowY: 'auto', backgroundColor: 'rgb(255, 255, 255)' }),
    document,
  };
  win.window = win;
  win.self = win;
  win.top = win;

  const sandbox = {
    window: win,
    document,
    navigator: win.navigator,
    localStorage: win.localStorage,
    location: win.location,
    URLSearchParams,
    Event: MockEvent,
    InputEvent: MockInputEvent,
    ClipboardEvent: MockClipboardEvent,
    DataTransfer: MockDataTransfer,
    setTimeout,
    clearTimeout,
    setInterval: (fn, ms) => {
      const id = setInterval(fn, ms);
      timers.add(id);
      return id;
    },
    clearInterval: (id) => {
      timers.delete(id);
      clearInterval(id);
    },
    requestAnimationFrame: (cb) => {
      const id = setTimeout(() => {
        timers.delete(id);
        cb();
      }, 0);
      timers.add(id);
      return id;
    },
    cancelAnimationFrame: (id) => {
      timers.delete(id);
      clearTimeout(id);
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    console,
  };

  return {
    win,
    document,
    storage,
    timers,
    sandbox,
    convScroll,
    convContent,
    turn,
    composerFooter,
    userP,
    assistantP1,
    assistantP2,
    lexicalEl,
    sendBtn,
    editorEvents,
    getSubmittedText: () => submittedText,
  };
}

test('DSH overlay (am-dsh-<12>) guards origin, sets data-text-interaction-exclude="true" on all own roots, skips user flows, isolates sessionId, and writes Lexical via paste', async () => {
  const built = buildArtifacts();
  assert.match(built.dshFingerprint, /^am-dsh-[0-9a-f]{12}$/);
  assert.doesNotThrow(() => new Function(built.dshOverlay));

  // 1. Overlay refuses to mount on external origin
  {
    const extEnv = createDshDomSandbox({
      location: { protocol: 'https:', hostname: 'chat.deepseek.com', port: '', pathname: '/', search: '', hash: '' },
    });
    vm.runInNewContext(built.dshOverlay, extEnv.sandbox);
    assert.equal(extEnv.win.__agentMarkInstalled, undefined);
    assert.equal(extEnv.win.__agentMarkBridge, undefined);
  }

  // 2. Mount in dsh-app://app/ with initial Lexical draft & ClipboardEvent('paste') handler
  const env = createDshDomSandbox({
    initialDraft: '请保留原有锁协议',
    lexicalMode: 'paste',
  });
  try {
    vm.runInNewContext(built.dshOverlay, env.sandbox);
    assert.equal(env.win.__agentMarkInstalled, true);
    assert.equal(env.win.__agentMarkFingerprint, built.dshFingerprint);
    assert.equal(env.win.__agentMarkGetState().adapter, 'dsh');
    assert.equal(env.win.__agentMarkGetState().conversationId, 'dsh:sess_alpha');

    // Verify all own root containers / popover / drawer carry data-text-interaction-exclude="true"
    const overlayHost = env.document.querySelector('[data-ag-annot-overlay="1"]');
    const editorHost = env.document.querySelector('[data-ag-annot-editor="1"]');
    assert.ok(overlayHost, 'overlay host should be mounted');
    assert.ok(editorHost, 'editor host should be mounted');
    assert.equal(overlayHost.getAttribute('data-text-interaction-exclude'), 'true');
    assert.equal(editorHost.getAttribute('data-text-interaction-exclude'), 'true');
    assert.ok(
      String(overlayHost.shadowRoot?.innerHTML || '').includes('data-text-interaction-exclude="true"'),
      'shadow overlay/drawer template must mark data-text-interaction-exclude="true"'
    );

    // 4 standalone themes & neutral bridge
    assert.ok(env.win.__agentMarkBridge);
    assert.equal(env.win.__agentMarkBridge.version, '1');
    env.win.__agentMarkSetUiTheme('mint');
    assert.equal(env.storage.get('agentMarkUiThemeV1'), 'mint');
    assert.equal(env.win.__agentMarkBridge.getUiTheme(), 'mint');

    // Clicking user message flow must NOT open annotation editor
    assert.equal(editorHost.classList.contains('is-open'), false);
    env.document.dispatchEvent({
      type: 'pointerdown',
      target: env.userP,
      button: 0,
      clientX: 200,
      clientY: 200,
    });
    env.document.dispatchEvent({
      type: 'click',
      target: env.userP,
      button: 0,
      clientX: 200,
      clientY: 200,
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(editorHost.classList.contains('is-open'), false, 'clicking user flow must not open editor');

    // Clicking assistant paragraph MUST open annotation editor
    env.document.dispatchEvent({
      type: 'pointerdown',
      target: env.assistantP1,
      button: 0,
      clientX: 200,
      clientY: 200,
    });
    env.document.dispatchEvent({
      type: 'click',
      target: env.assistantP1,
      button: 0,
      clientX: 200,
      clientY: 200,
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(editorHost.classList.contains('is-open'), true, 'clicking assistant paragraph must open editor');
    assert.ok(
      String(editorHost.innerHTML || '').includes('First, isolate the shared lock file under os.tmpdir().'),
      'editor must display clicked assistant paragraph quote'
    );

    // Add note via neutral bridge -> creates inline slot + persists under dsh:sess_alpha
    const added = env.win.__agentMarkBridge.addExternalNote({
      quote: 'First, isolate the shared lock file under os.tmpdir().',
      comment: '补齐原子锁回收测试',
    });
    assert.equal(added, true);
    assert.equal(env.win.__agentMarkBridge.isPanelOpen(), true);
    assert.ok(env.storage.has('agentMarkAnnotations:dsh:sess_alpha'));

    const allOwnHosts = env.document.querySelectorAll('[data-agent-mark-own="1"]');
    assert.ok(allOwnHosts.length >= 3, 'should have own roots including overlay, editor, style/slot/button');
    for (const node of allOwnHosts) {
      assert.equal(
        node.getAttribute('data-text-interaction-exclude'),
        'true',
        `own node ${node.tagName} must carry data-text-interaction-exclude="true"`
      );
    }

    // Trigger send via Enter on Lexical -> reads existing draft, merges annotation, fires ClipboardEvent('paste'), activates & clicks Send
    env.document.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      target: env.lexicalEl,
      preventDefault() {},
      stopPropagation() {},
    });

    await new Promise((r) => setTimeout(r, 80));

    assert.equal(
      env.editorEvents.filter((e) => e.type === 'paste').length,
      1,
      'Lexical writer should dispatch paste once'
    );
    assert.equal(
      env.editorEvents.filter((e) => e.type === 'beforeinput').length,
      0,
      'must not double-insert via beforeinput after Lexical intercepts paste'
    );
    const submitted = env.getSubmittedText();
    assert.ok(submitted, 'Send button must be activated and clicked');
    assert.ok(submitted.includes('补齐原子锁回收测试'), 'Submitted payload must include annotation comment');
    assert.ok(submitted.includes('请保留原有锁协议'), 'Submitted payload must preserve original Lexical draft');
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }

  assert.equal(env.win.__agentMarkInstalled, undefined);
  assert.equal(env.win.__agentMarkBridge, undefined);
  assert.equal(env.timers.size, 0);
});

test('DSH Lexical writer falls back to beforeinput and execCommand cleanly, and sessionId falls back to data-chat-node-key / data-chat-turn', async () => {
  const built = buildArtifacts();

  // 1. Fallback to beforeinput when paste is not intercepted
  const biEnv = createDshDomSandbox({
    location: { protocol: 'dsh-app:', hostname: 'app', port: '', pathname: '/', search: '', hash: '' },
    nodeKey: 'nk-room-77',
    initialDraft: '先验证端口归属',
    lexicalMode: 'beforeinput',
  });
  try {
    vm.runInNewContext(built.dshOverlay, biEnv.sandbox);
    assert.equal(biEnv.win.__agentMarkGetState().conversationId, 'dsh:nk_nk-room-77');
    biEnv.win.__agentMarkBridge.addExternalNote({
      quote: 'Second, verify DevToolsActivePort PID ownership before connecting.',
      comment: '增加 lsof 兜底测试',
    });
    biEnv.document.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      target: biEnv.lexicalEl,
      preventDefault() {},
      stopPropagation() {},
    });
    await new Promise((r) => setTimeout(r, 80));

    assert.ok(biEnv.editorEvents.some((e) => e.type === 'beforeinput' && e.inputType === 'insertText'));
    assert.equal(
      biEnv.editorEvents.filter((e) => e.type === 'execCommand' && e.cmd === 'insertText').length,
      0,
      'must not fall back to execCommand(insertText) after beforeinput was intercepted'
    );
    const submitted = biEnv.getSubmittedText();
    assert.ok(submitted && submitted.includes('增加 lsof 兜底测试') && submitted.includes('先验证端口归属'));
  } finally {
    biEnv.win.__agentMarkCleanup?.();
    for (const id of biEnv.timers) clearInterval(id);
  }

  // 2. Fallback to execCommand('insertText') and data-chat-turn sessionId when no URL sessionId & no nodeKey
  const ecEnv = createDshDomSandbox({
    location: { protocol: 'dsh-app:', hostname: 'app', port: '', pathname: '/', search: '', hash: '' },
    nodeKey: '',
    turnId: 'turn-fallback-9',
    lexicalMode: 'execCommand',
  });
  try {
    // Clear inner flow data-chat-node-key so [data-chat-turn] fallback is exercised
    for (const el of ecEnv.document.querySelectorAll('[data-chat-node-key]')) {
      el.removeAttribute('data-chat-node-key');
    }
    vm.runInNewContext(built.dshOverlay, ecEnv.sandbox);
    assert.equal(ecEnv.win.__agentMarkGetState().conversationId, 'dsh:turn_turn-fallback-9');
    ecEnv.win.__agentMarkBridge.addExternalNote({
      quote: 'Second, verify DevToolsActivePort PID ownership before connecting.',
      comment: '走 execCommand 兜底验证',
    });
    ecEnv.document.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      target: ecEnv.lexicalEl,
      preventDefault() {},
      stopPropagation() {},
    });
    await new Promise((r) => setTimeout(r, 80));

    assert.ok(ecEnv.editorEvents.some((e) => e.type === 'execCommand' && e.cmd === 'insertText'));
    const submitted = ecEnv.getSubmittedText();
    assert.ok(submitted && submitted.includes('走 execCommand 兜底验证'));
  } finally {
    ecEnv.win.__agentMarkCleanup?.();
    for (const id of ecEnv.timers) clearInterval(id);
  }
});

test('CLI --status outputs all three desktop clients (Antigravity, Codex, DeepSeek Harness) clearly', async () => {
  assert.deepEqual(
    SUPPORTED_APPS.map((a) => a.id),
    ['desktop', 'codex', 'dsh']
  );

  const lines = [];
  const entries = await runCli(
    ['--status'],
    {
      bundles: {
        desktop: { fingerprint: 'am-ag-111111111111', overlay: '' },
        codex: { fingerprint: 'am-cx-222222222222', overlay: '' },
        dsh: { fingerprint: 'am-dsh-333333333333', overlay: '' },
      },
    },
    {
      log: (line) => lines.push(line),
      findBundle: (app) => {
        if (app.id === APP_DESKTOP.id) return '/Applications/Antigravity.app';
        if (app.id === APP_CODEX.id) return '/Applications/ChatGPT.app';
        if (app.id === APP_DSH.id) return '/Applications/DeepSeek Harness.app';
        return null;
      },
      findMain: (app) => {
        if (app.id === APP_DSH.id) {
          return {
            pid: 9201,
            ppid: 1,
            command: '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness --remote-debugging-port=0',
          };
        }
        return null;
      },
      verifyProc: () => true,
      probePort: async (pid, app) =>
        app.id === APP_DSH.id && pid === 9201
          ? { port: 61234, browserWsUrl: 'ws://127.0.0.1:61234/devtools/browser/dsh' }
          : null,
    }
  );

  assert.equal(entries.length, 3);
  assert.ok(lines.includes('=== agent-mark Status ==='));
  assert.ok(lines.some((l) => l.includes('Antigravity overlay fingerprint: am-ag-111111111111')));
  assert.ok(lines.some((l) => l.includes('Codex overlay fingerprint: am-cx-222222222222')));
  assert.ok(lines.some((l) => l.includes('DeepSeek Harness overlay fingerprint: am-dsh-333333333333')));
  assert.ok(
    lines.includes(
      '- Antigravity: installed=/Applications/Antigravity.app | running=no | debugFlag=no | cdpPort=none'
    )
  );
  assert.ok(
    lines.includes('- Codex: installed=/Applications/ChatGPT.app | running=no | debugFlag=no | cdpPort=none')
  );
  assert.ok(
    lines.includes(
      '- DeepSeek Harness: installed=/Applications/DeepSeek Harness.app | running=PID 9201 | debugFlag=yes | cdpPort=61234'
    )
  );
});

test('Blocker 1 regression: isVerifiedAppProcess rejects unverified DeepSeek Harness bundle without falling back', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-dual-dsh-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const validBundle = path.join(tmpDir, 'valid', 'DeepSeek Harness.app');
  fs.mkdirSync(path.join(validBundle, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(validBundle, 'Contents', 'Info.plist'),
    '<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.deepseek.dsh</string></dict></plist>',
    'utf8'
  );

  const spoofBundle = path.join(tmpDir, 'spoof', 'DeepSeek Harness.app');
  fs.mkdirSync(path.join(spoofBundle, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(spoofBundle, 'Contents', 'Info.plist'),
    '<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.example.fake</string></dict></plist>',
    'utf8'
  );

  assert.equal(
    isVerifiedAppProcess(APP_DSH, {
      pid: 9301,
      ppid: 1,
      command: `${validBundle}/Contents/MacOS/DeepSeek Harness --remote-debugging-port=0`,
    }),
    true
  );
  assert.equal(
    isVerifiedAppProcess(APP_DSH, {
      pid: 9302,
      ppid: 1,
      command: `${spoofBundle}/Contents/MacOS/DeepSeek Harness --remote-debugging-port=0`,
    }),
    false
  );
});

test('Blocker 2 regression: DSH empty composer without explicit send button never hijacks ordinary/submit/feedback buttons', async () => {
  const built = buildArtifacts();
  const env = createDshDomSandbox({ initialDraft: '' });
  try {
    env.sendBtn.remove();
    const extraBtn = env.document.createElement('button');
    extraBtn.type = 'submit';
    extraBtn.textContent = '+';
    const feedbackBtn = env.document.createElement('button');
    feedbackBtn.type = 'button';
    feedbackBtn.setAttribute('aria-label', 'Send feedback');
    let extraBtnClicks = 0;
    let feedbackBtnClicks = 0;
    extraBtn.addEventListener('click', () => {
      extraBtnClicks += 1;
    });
    feedbackBtn.addEventListener('click', () => {
      feedbackBtnClicks += 1;
    });
    env.composerFooter.appendChild(extraBtn);
    env.composerFooter.appendChild(feedbackBtn);

    vm.runInNewContext(built.dshOverlay, env.sandbox);
    env.win.__agentMarkBridge.addExternalNote({
      quote: 'First, isolate the shared lock file under os.tmpdir().',
      comment: '绝不劫持非发送按钮',
    });

    for (const btn of [extraBtn, feedbackBtn]) {
      const downEv = new env.sandbox.Event('pointerdown', { bubbles: true, cancelable: true });
      downEv.button = 0;
      downEv.target = btn;
      env.document.dispatchEvent(downEv);

      const clickEv = new env.sandbox.Event('click', { bubbles: true, cancelable: true });
      clickEv.button = 0;
      clickEv.target = btn;
      btn.dispatchEvent(clickEv);
      env.document.dispatchEvent(clickEv);

      assert.equal(downEv.defaultPrevented, false, 'pointerdown on non-send button must not be prevented');
      assert.equal(clickEv.defaultPrevented, false, 'click on non-send button must not be prevented');
    }

    await new Promise((r) => setTimeout(r, 60));

    assert.equal(extraBtnClicks, 1, 'generic submit + button must still receive clicks');
    assert.equal(feedbackBtnClicks, 1, 'feedback button must still receive clicks');
    assert.equal(env.getSubmittedText(), null, 'non-send composer buttons must not trigger submission');
    assert.equal(env.editorEvents.length, 0, 'non-send composer buttons must not write into Lexical editor');
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }
});

test('Blocker 3 regression: DSH preserves ZWJ (\\u200D), ZWNJ (\\u200C), and NBSP (\\u00A0) in drafts while stripping \\u200B', async () => {
  const built = buildArtifacts();
  const env = createDshDomSandbox({
    initialDraft: '继续排查👩‍💻\u200B [a\u00A0b] [x\u200Cy]',
    lexicalMode: 'paste',
  });
  try {
    vm.runInNewContext(built.dshOverlay, env.sandbox);
    env.win.__agentMarkBridge.addExternalNote({
      quote: 'First, isolate the shared lock file under os.tmpdir().',
      comment: '保留精确草稿字符',
    });

    env.document.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      target: env.lexicalEl,
      preventDefault() {},
      stopPropagation() {},
    });

    await new Promise((r) => setTimeout(r, 80));

    const submitted = env.getSubmittedText();
    assert.ok(submitted, 'submission should succeed');
    assert.ok(
      submitted.includes('继续排查👩‍💻 [a\u00A0b] [x\u200Cy]'),
      'draft must preserve ZWJ, ZWNJ, and NBSP verbatim while stripping \\u200B'
    );
    assert.ok(submitted.includes('\u200D'), 'U+200D ZWJ must be preserved');
    assert.ok(submitted.includes('\u200C'), 'U+200C ZWNJ must be preserved');
    assert.ok(submitted.includes('\u00A0'), 'U+00A0 NBSP must be preserved');
    assert.ok(!submitted.includes('\u200B'), 'U+200B zero-width space should still be stripped');
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }
});

test('Blocker 4 regression: DSH resolveConversationId ignores sidebar IDs, prefers active explicit IDs, and hashes beyond 320 chars', () => {
  const built = buildArtifacts();
  const noUrlLoc = { protocol: 'dsh-app:', hostname: 'app', port: '', pathname: '/', search: '', hash: '' };

  // 1. Sidebar retains stale session ID while active conversation content carries real session/thread ID
  const envA = createDshDomSandbox({ location: noUrlLoc, nodeKey: 'node-0', turnId: 'turn-1' });
  const envB = createDshDomSandbox({ location: noUrlLoc, nodeKey: 'node-0', turnId: 'turn-1' });
  try {
    const sidebarA = envA.document.createElement('aside');
    const staleA = envA.document.createElement('div');
    staleA.setAttribute('data-session-id', 'sess_sidebar_stale');
    sidebarA.appendChild(staleA);
    envA.document.body.insertBefore(sidebarA, envA.convScroll);
    envA.convContent.setAttribute('data-session-id', 'sess_explicit_A');

    const sidebarB = envB.document.createElement('aside');
    const staleB = envB.document.createElement('div');
    staleB.setAttribute('data-session-id', 'sess_sidebar_stale');
    sidebarB.appendChild(staleB);
    envB.document.body.insertBefore(sidebarB, envB.convScroll);
    envB.turn.setAttribute('data-thread-id', 'thr_explicit_B');

    vm.runInNewContext(built.dshOverlay, envA.sandbox);
    vm.runInNewContext(built.dshOverlay, envB.sandbox);
    assert.equal(envA.win.__agentMarkGetState().conversationId, 'dsh:sess_explicit_A');
    assert.equal(envB.win.__agentMarkGetState().conversationId, 'dsh:thr_explicit_B');
  } finally {
    envA.win.__agentMarkCleanup?.();
    envB.win.__agentMarkCleanup?.();
    for (const id of envA.timers) clearInterval(id);
    for (const id of envB.timers) clearInterval(id);
  }

  // 2. Without explicit ID, identical 360-char prefix + differing suffix still produce distinct IDs, and streaming assistant chunks keep ID stable
  const sharedPrefix = 'B'.repeat(360);
  const genA = createDshDomSandbox({ location: noUrlLoc, nodeKey: 'node-0', turnId: 'turn-1' });
  const genB = createDshDomSandbox({ location: noUrlLoc, nodeKey: 'node-0', turnId: 'turn-1' });
  try {
    const sb = genB.document.createElement('aside');
    const sbItem = genB.document.createElement('div');
    sbItem.setAttribute('data-session-id', 'sess_sidebar_only');
    sb.appendChild(sbItem);
    genB.document.body.insertBefore(sb, genB.convScroll);

    genA.userP.textContent = `${sharedPrefix}--session-alpha`;
    genB.userP.textContent = `${sharedPrefix}--session-beta`;
    vm.runInNewContext(built.dshOverlay, genA.sandbox);
    vm.runInNewContext(built.dshOverlay, genB.sandbox);
    const idA = genA.win.__agentMarkGetState().conversationId;
    const idB = genB.win.__agentMarkGetState().conversationId;
    assert.match(idA, /^dsh:dom_/);
    assert.match(idB, /^dsh:dom_/);
    assert.notEqual(idA, idB, 'sessions sharing >320-char prefix must still hash to distinct IDs');

    // Streaming assistant response must NOT mutate the conversationId
    genA.assistantP1.textContent = 'Streaming assistant delta 1... delta 2...';
    assert.equal(genA.win.__agentMarkGetState().conversationId, idA, 'streaming output must not drift conversationId');
  } finally {
    genA.win.__agentMarkCleanup?.();
    genB.win.__agentMarkCleanup?.();
    for (const id of genA.timers) clearInterval(id);
    for (const id of genB.timers) clearInterval(id);
  }
});

test('DSH send button detection prefers explicit send semantics over earlier generic submit buttons', async () => {
  const built = buildArtifacts();
  const env = createDshDomSandbox({ initialDraft: '验证提交优先级', lexicalMode: 'paste' });
  try {
    const genericSubmit = env.document.createElement('button');
    genericSubmit.type = 'submit';
    genericSubmit.textContent = 'Apply';
    let genericClicks = 0;
    genericSubmit.addEventListener('click', () => {
      genericClicks += 1;
    });
    env.composerFooter.insertBefore(genericSubmit, env.sendBtn);

    vm.runInNewContext(built.dshOverlay, env.sandbox);
    env.win.__agentMarkBridge.addExternalNote({
      quote: 'First, isolate the shared lock file under os.tmpdir().',
      comment: '精准点击发送按钮',
    });

    env.document.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      target: env.lexicalEl,
      preventDefault() {},
      stopPropagation() {},
    });

    await new Promise((r) => setTimeout(r, 80));

    assert.equal(genericClicks, 0, 'must not click earlier generic submit button');
    assert.ok(env.getSubmittedText()?.includes('精准点击发送按钮'));
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }
});

test('DSH Bug 2 & 4 & 6 回归：[data-composer-card] 居中对齐、data-conversation-session 会话隔离、原生录音按钮匹配与录音态识别', async () => {
  const built = buildArtifacts();
  const noUrlLoc = { protocol: 'dsh-app:', hostname: 'app', port: '', pathname: '/', search: '', hash: '' };
  const env = createDshDomSandbox({ location: noUrlLoc, nodeKey: 'node-0', turnId: 'turn-1' });
  try {
    // 1) DSH data-conversation-session 精准隔离会话 ID
    env.convScroll.setAttribute('data-conversation-session', 'dsh_conv_sess_99');

    // 2) 用 [data-composer-card="true"] 包裹 lexicalEl 与底栏按钮，模拟窄居中卡片（width=620, left=290）置于宽 [data-composer-seat]（width=1160, left=20）内
    const composerSeat = env.lexicalEl.parentElement;
    composerSeat.getBoundingClientRect = () => ({ left: 20, right: 1180, top: 680, bottom: 780, width: 1160, height: 100 });
    const composerCard = env.document.createElement('div');
    composerCard.setAttribute('data-composer-card', 'true');
    composerCard.getBoundingClientRect = () => ({ left: 290, right: 910, top: 690, bottom: 770, width: 620, height: 80 });
    composerSeat.appendChild(composerCard);
    composerCard.appendChild(env.lexicalEl);
    composerCard.appendChild(env.composerFooter);

    env.convScroll.getBoundingClientRect = () => ({ left: 0, right: 1200, top: 0, bottom: 800, width: 1200, height: 800 });
    env.assistantP1.getBoundingClientRect = () => ({ left: 100, top: 180, right: 640, bottom: 220, width: 540, height: 40 });
    env.sendBtn.getBoundingClientRect = () => ({ left: 860, top: 720, right: 896, bottom: 750, width: 36, height: 30 });

    // 3) 放入 DSH 原生麦克风按钮（开始录音 / pn0E2q_trigger），点击后切换为停止录音态并附带 React Fiber 停止回调
    const dshMicBtn = env.document.createElement('button');
    dshMicBtn.className = 'btn pn0E2q_trigger';
    dshMicBtn.setAttribute('aria-label', '开始录音');
    dshMicBtn.getBoundingClientRect = () => ({ left: 820, top: 720, right: 850, bottom: 750, width: 30, height: 30 });
    let micClicks = 0;
    let isRecordingNow = false;
    let fiberStopCalled = 0;
    dshMicBtn.__reactFiber$dsh = {
      memoizedProps: {
        get isRecording() {
          return isRecordingNow;
        },
        stopRecording: () => {
          fiberStopCalled += 1;
          isRecordingNow = false;
          dshMicBtn.setAttribute('aria-label', '开始录音');
          dshMicBtn.removeAttribute('data-active');
        },
      },
      return: null,
    };
    dshMicBtn.addEventListener('click', () => {
      micClicks += 1;
      isRecordingNow = !isRecordingNow;
      if (isRecordingNow) {
        dshMicBtn.setAttribute('aria-label', '停止录音');
        dshMicBtn.setAttribute('data-active', 'true');
      } else {
        dshMicBtn.setAttribute('aria-label', '开始录音');
        dshMicBtn.removeAttribute('data-active');
      }
    });
    env.composerFooter.appendChild(dshMicBtn);

    vm.runInNewContext(built.dshOverlay, env.sandbox);

    assert.equal(env.win.__agentMarkGetState().conversationId, 'dsh:dsh_conv_sess_99');

    // 添加一条外部批注展开 dock，验证其严格对齐 [data-composer-card] (left=290, width=620) 而非宽 [data-composer-seat]
    env.win.__agentMarkBridge.addExternalNote({
      quote: 'First, isolate the shared lock file under os.tmpdir().',
      comment: '验证 DSH 便签居中卡片对齐',
    });
    const ovHost = env.document.body.querySelector('[data-ag-annot-overlay="1"]');
    const dockWrap = ovHost.shadowRoot.querySelector('.dock-wrap');
    assert.equal(dockWrap.style.left, '290px', 'DSH 暂存便签条应左对齐 [data-composer-card]');
    assert.equal(dockWrap.style.width, '620px', 'DSH 暂存便签条宽度应严格对齐 [data-composer-card]');

    // 打开段落批注并点击批注框麦克风，验证成功调用 DSH 原生录音按钮而不闪退
    env.document.dispatchEvent({
      type: 'pointerdown',
      button: 0,
      clientX: 150,
      clientY: 190,
      target: env.assistantP1,
      composedPath: () => [env.assistantP1],
      preventDefault() {},
      stopPropagation() {},
    });
    env.document.dispatchEvent({
      type: 'click',
      button: 0,
      clientX: 150,
      clientY: 190,
      target: env.assistantP1,
      composedPath: () => [env.assistantP1],
      preventDefault() {},
      stopPropagation() {},
    });
    const editorHost = env.document.body.querySelector('[data-ag-annot-editor="1"]');
    assert.ok(editorHost && editorHost.classList.contains('is-open'));
    const editorVoiceBtn = editorHost.querySelector('[data-action="voice-note"]');
    assert.ok(editorVoiceBtn, 'editorHost 内应存在 [data-action="voice-note"]');

    // 点击批注框麦克风 -> 真实唤醒 DSH 原生录音按钮，并保持录音态不立即关闭
    editorVoiceBtn.click();
    assert.equal(micClicks, 1, '点击批注框麦克风应真实触发 DSH 原生录音按钮');
    assert.equal(dshMicBtn.getAttribute('aria-label'), '停止录音');
    assert.equal(editorVoiceBtn.classList.contains('is-recording'), true, '批注框麦克风应处于录音激活态而非立即关闭');

    // 再次点击批注框麦克风停止录音 -> 触发原生停止并切回非录音态
    editorVoiceBtn.click();
    assert.equal(micClicks, 2, '再次点击批注框麦克风应触发原生停止录音');
    assert.equal(dshMicBtn.getAttribute('aria-label'), '开始录音');
    // 关闭编辑框时立即清理（无残留定时器/状态）
    editorHost.querySelector('[data-action="close-editor"]').click();
    assert.equal(fiberStopCalled, 0);
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }
});

test('DSH 复审回归：外层 body/壳层存在共享 data-session-id 时，内部会话独立 data-session-id 优先，绝不跨会话误发', async () => {
  const built = buildArtifacts();
  const noUrlLoc = { protocol: 'dsh-app:', hostname: 'app', port: '', pathname: '/', search: '', hash: '' };
  const env = createDshDomSandbox({ location: noUrlLoc, initialDraft: 'B draft' });
  try {
    env.document.body.setAttribute('data-session-id', 'shared-app-shell');
    env.turn.setAttribute('data-session-id', 'thread_A');

    vm.runInNewContext(built.dshOverlay, env.sandbox);
    assert.equal(env.win.__agentMarkGetState().conversationId, 'dsh:thread_A');

    env.win.__agentMarkBridge.addExternalNote({
      quote: env.assistantP1.textContent,
      comment: 'A only',
    });

    // 切换到会话 B，内部 turn 的 data-session-id 更新为 thread_B
    env.turn.setAttribute('data-session-id', 'thread_B');
    env.userP.textContent = 'B opening';
    env.assistantP1.textContent = 'B reply';

    env.document.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      target: env.lexicalEl,
      preventDefault() {},
      stopPropagation() {},
    });
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(env.win.__agentMarkGetState().conversationId, 'dsh:thread_B');
    assert.equal(env.getSubmittedText(), null, 'DSH 切换会话后绝不可命中外层共享 ID 导致把 A 批注发到 B');

    // 外层滚动容器带共享 data-session-id、内部节点带独立 data-conversation-id 时，内部属性仍优先于祖先高优先级属性
    env.convScroll.setAttribute('data-session-id', 'shared-scroll-session');
    env.turn.removeAttribute('data-session-id');
    env.turn.setAttribute('data-conversation-id', 'conv_inner_C');
    assert.equal(env.win.__agentMarkGetState().conversationId, 'dsh:conv_inner_C');
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }
});

test('DSH 实测回归：#5 开始录音后 .pn0E2q_trigger 卸载并挂载 [data-voice-activity="recording"]，再次点击批注框麦克风直接点击「停止并识别」结束录音', () => {
  const built = buildArtifacts();
  const env = createDshDomSandbox({
    location: { protocol: 'dsh-app:', hostname: 'app', port: '', pathname: '/', search: '', hash: '' },
    sessionAttr: 'dsh_voice_lifecycle_1',
  });
  try {
    let startClicks = 0;
    let stopClicks = 0;
    let cancelClicks = 0;

    const startBtn = env.document.createElement('button');
    startBtn.className = 'btn pn0E2q_trigger';
    startBtn.setAttribute('aria-label', '开始录音');

    const activityRow = env.document.createElement('div');
    activityRow.setAttribute('data-voice-activity', 'recording');
    const cancelBtn = env.document.createElement('button');
    cancelBtn.setAttribute('aria-label', '取消');
    cancelBtn.addEventListener('click', () => {
      cancelClicks += 1;
      activityRow.remove();
      env.composerFooter.appendChild(startBtn);
    });
    const stopBtn = env.document.createElement('button');
    stopBtn.setAttribute('aria-label', '停止并识别');
    stopBtn.addEventListener('click', () => {
      stopClicks += 1;
      activityRow.setAttribute('data-voice-activity', 'transcribing');
    });
    activityRow.appendChild(cancelBtn);
    activityRow.appendChild(stopBtn);

    startBtn.addEventListener('click', () => {
      startClicks += 1;
      startBtn.remove();
      activityRow.setAttribute('data-voice-activity', 'recording');
      env.composerFooter.appendChild(activityRow);
    });
    env.composerFooter.appendChild(startBtn);

    vm.runInNewContext(built.dshOverlay, env.sandbox);

    env.document.dispatchEvent({
      type: 'pointerdown',
      button: 0,
      clientX: 150,
      clientY: 190,
      target: env.assistantP1,
      composedPath: () => [env.assistantP1],
      preventDefault() {},
      stopPropagation() {},
    });
    env.document.dispatchEvent({
      type: 'click',
      button: 0,
      clientX: 150,
      clientY: 190,
      target: env.assistantP1,
      composedPath: () => [env.assistantP1],
      preventDefault() {},
      stopPropagation() {},
    });

    const editorHost = env.document.body.querySelector('[data-ag-annot-editor="1"]');
    const editorVoiceBtn = editorHost.querySelector('[data-action="voice-note"]');
    assert.ok(editorVoiceBtn);

    // 第一次点击：唤醒 DSH 开始录音（startBtn 卸载，captureRow 挂载）
    editorVoiceBtn.click();
    assert.equal(startClicks, 1);
    assert.equal(startBtn.isConnected, false);
    assert.equal(activityRow.isConnected, true);
    assert.equal(editorVoiceBtn.classList.contains('is-recording'), true);

    // 第二次点击：直接点击 captureRow 里的「停止并识别」，绝不误点「取消」
    editorVoiceBtn.click();
    assert.equal(stopClicks, 1, '再次点击批注框麦克风应直接点击「停止并识别」');
    assert.equal(cancelClicks, 0, '普通停止绝不应误点「取消」');
    assert.equal(activityRow.getAttribute('data-voice-activity'), 'transcribing');
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }
});
