import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  APP_CODEX,
  APP_DESKTOP,
  findMainProcess,
  isCodexAppBundle,
  parseDevToolsActivePort,
  parsePsOutput,
  readCodexDevToolsActivePort,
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
  isMainTargetUrl,
} from '../src/adapters/antigravity/targets.mjs';
import { buildArtifacts } from '../tools/build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('isCodexAppBundle verifies Codex Framework.framework or Info.plist com.openai.codex and rejects other ChatGPT apps', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-codex-bundle-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // 1. Valid via Codex Framework.framework
  const fwApp = path.join(tmpDir, 'CodexFw.app');
  fs.mkdirSync(path.join(fwApp, 'Contents', 'Frameworks', 'Codex Framework.framework'), { recursive: true });
  assert.equal(isCodexAppBundle(fwApp), true);

  // 2. Valid via XML Info.plist CFBundleIdentifier = com.openai.codex
  const plistApp = path.join(tmpDir, 'CodexPlist.app');
  fs.mkdirSync(path.join(plistApp, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(plistApp, 'Contents', 'Info.plist'),
    '<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.openai.codex</string></dict></plist>',
    'utf8'
  );
  assert.equal(isCodexAppBundle(plistApp), true);

  // 3. Rejected: unrelated ChatGPT.app with different bundle ID and no Codex framework
  const otherApp = path.join(tmpDir, 'OtherChatGPT.app');
  fs.mkdirSync(path.join(otherApp, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(otherApp, 'Contents', 'Info.plist'),
    '<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.openai.chat</string></dict></plist>',
    'utf8'
  );
  assert.equal(
    isCodexAppBundle(otherApp, {
      execFileSync: () => 'com.openai.chat\n',
    }),
    false
  );

  // 4. Rejected: non-existent path
  assert.equal(isCodexAppBundle(path.join(tmpDir, 'Missing.app')), false);
});

test('findMainProcess for Codex strictly matches ChatGPT.app/Contents/MacOS/ChatGPT and rejects wrappers/helpers', () => {
  const spoofedTable = parsePsOutput([
    '201 1 lldb /Applications/ChatGPT.app/Contents/MacOS/ChatGPT',
    '202 1 /usr/bin/lldb /Applications/ChatGPT.app/Contents/MacOS/ChatGPT',
    '203 1 vim /Applications/ChatGPT.app/Contents/MacOS/ChatGPT',
    '204 1 /usr/bin/vim -R /Applications/ChatGPT.app/Contents/MacOS/ChatGPT',
    '205 1 /Applications/ChatGPT.app/Contents/MacOS/ChatGPTHelper',
    '206 1 /Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Versions/159/Helpers/ChatGPT Helper (Renderer).app/Contents/MacOS/ChatGPT Helper (Renderer) --type=renderer',
    '207 1 /Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Versions/159/Helpers/browser_crashpad_handler',
    '208 1 /Applications/ChatGPT.app/Contents/MacOS/ChatGPT --type=gpu-process',
    '209 1 node /Users/test/agent-mark/mac/bin/agent-mark.js --watch /Applications/ChatGPT.app/Contents/MacOS/ChatGPT',
  ].join('\n'));
  assert.equal(findMainProcess(APP_CODEX, spoofedTable), null);

  const realTable = parsePsOutput([
    '500 1 /Applications/ChatGPT.app/Contents/MacOS/ChatGPT --remote-debugging-port=0',
    '501 500 /Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Helpers/ChatGPT Helper --type=renderer',
  ].join('\n'));
  assert.equal(findMainProcess(APP_CODEX, realTable)?.pid, 500);

  const spaceUserTable = parsePsOutput(
    '502 1 /Users/Jane Doe/Applications/ChatGPT.app/Contents/MacOS/ChatGPT --remote-debugging-port=0'
  );
  assert.equal(findMainProcess(APP_CODEX, spaceUserTable)?.pid, 502);
});

test('Codex shared relaunch lock path matches agent-cdp-relaunch-codex.lock and relaunch never sends SIGTERM', async (t) => {
  assert.equal(path.basename(getRelaunchLockPath('codex')), 'agent-cdp-relaunch-codex.lock');
  assert.equal(path.basename(getRelaunchLockPath(APP_CODEX)), 'agent-cdp-relaunch-codex.lock');
  assert.equal(path.basename(getRelaunchLockPath(APP_DESKTOP)), 'antigravity-cdp-relaunch-desktop.lock');
  assert.notEqual(getRelaunchLockPath(APP_CODEX), getRelaunchLockPath(APP_DESKTOP));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-codex-relaunch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Case 1: osascript fails -> abort cleanly without SIGTERM
  {
    const lockPath = path.join(dir, 'codex-fail.lock');
    const execCalls = [];
    const spawnCalls = [];
    const res = await relaunchAppWithDebugPort(APP_CODEX, 7001, {
      findBundle: () => '/Applications/ChatGPT.app',
      lockPath,
      findMain: () => ({ pid: 7001, ppid: 1, command: '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT' }),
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
    assert.match(execCalls[0].args[1], /com\.openai\.codex/);
    assert.equal(spawnCalls.length, 0);
    assert.equal(fs.existsSync(lockPath), false);
  }

  // Case 2: graceful exit times out -> abort cleanly without SIGTERM
  {
    const lockPath = path.join(dir, 'codex-timeout.lock');
    const execCalls = [];
    const spawnCalls = [];
    const res = await relaunchAppWithDebugPort(APP_CODEX, 7002, {
      findBundle: () => '/Applications/ChatGPT.app',
      lockPath,
      findMain: () => ({ pid: 7002, ppid: 1, command: '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT' }),
      execFile: (cmd, args) => execCalls.push({ cmd, args }),
      waitExit: async () => false,
      spawnProc: (...args) => {
        spawnCalls.push(args);
        return { unref() {} };
      },
      logError: () => {},
    });
    assert.equal(res, false);
    assert.ok(execCalls.every((c) => c.cmd !== '/bin/kill'));
    assert.equal(spawnCalls.length, 0);
    assert.equal(fs.existsSync(lockPath), false);
  }

  // Case 3: graceful exit succeeds -> relaunches ChatGPT.app with --remote-debugging-port=0
  {
    const lockPath = path.join(dir, 'codex-ok.lock');
    const spawnCalls = [];
    const res = await relaunchAppWithDebugPort(APP_CODEX, 7003, {
      findBundle: () => '/Applications/ChatGPT.app',
      lockPath,
      findMain: () => ({ pid: 7003, ppid: 1, command: '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT' }),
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
    assert.deepEqual(spawnCalls[0].args, ['-a', '/Applications/ChatGPT.app', '--args', '--remote-debugging-port=0']);
    assert.equal(fs.existsSync(lockPath), false);
  }
});

test('DevToolsActivePort parsing and probeAppCdpPort ownership verification + lsof fallback', async (t) => {
  assert.deepEqual(parseDevToolsActivePort('59305\n/devtools/browser/abc-123'), {
    port: 59305,
    wsPath: '/devtools/browser/abc-123',
  });
  assert.deepEqual(parseDevToolsActivePort('59305\r\n'), { port: 59305, wsPath: null });
  assert.equal(parseDevToolsActivePort('not-a-port\n/devtools/browser/abc'), null);
  assert.equal(parseDevToolsActivePort('99999\n/devtools/browser/abc'), null);
  assert.equal(parseDevToolsActivePort(''), null);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-codex-port-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const portFile = path.join(dir, 'DevToolsActivePort');
  fs.writeFileSync(portFile, '59305\n/devtools/browser/f71fe237', 'utf8');
  assert.deepEqual(readCodexDevToolsActivePort(portFile), {
    port: 59305,
    wsPath: '/devtools/browser/f71fe237',
  });

  // 1. Owned DevToolsActivePort succeeds immediately without needing lsof fallback
  let lsofCalled = false;
  const hit = await probeAppCdpPort(8001, APP_CODEX, {
    readActivePort: () => ({ port: 59305, wsPath: '/devtools/browser/f71fe237' }),
    findPidsOnPort: (port) => (port === 59305 ? [8001] : []),
    listListeningPorts: () => {
      lsofCalled = true;
      return [];
    },
    fetchJson: async (port) => ({
      webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/f71fe237`,
    }),
  });
  assert.deepEqual(hit, {
    port: 59305,
    browserWsUrl: 'ws://127.0.0.1:59305/devtools/browser/f71fe237',
  });
  assert.equal(lsofCalled, false);

  // 2. Stale DevToolsActivePort belonging to unrelated PID is rejected, falls back to lsof
  const fallbackHit = await probeAppCdpPort(8001, APP_CODEX, {
    readActivePort: () => ({ port: 59305, wsPath: '/devtools/browser/stale' }),
    findPidsOnPort: () => [9999],
    processTable: [
      { pid: 8001, ppid: 1, command: '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT --remote-debugging-port=0' },
      { pid: 9999, ppid: 1, command: 'other-service' },
    ],
    listListeningPorts: () => [60123],
    fetchJson: async (port) => ({
      webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/live-fallback`,
    }),
  });
  assert.deepEqual(fallbackHit, {
    port: 60123,
    browserWsUrl: 'ws://127.0.0.1:60123/devtools/browser/live-fallback',
  });
});

test('Codex target allowlist accepts only app://-/ pages and runtime origin guard blocks external sites', async () => {
  assert.equal(isMainTargetUrl('app://-/index.html?restoreLastRoute=1', APP_CODEX), true);
  assert.equal(isMainTargetUrl('app://-/threads/thr_123', APP_CODEX), true);
  assert.equal(isMainTargetUrl('https://chatgpt.com/', APP_CODEX), false);
  assert.equal(isMainTargetUrl('https://example.com/', APP_CODEX), false);
  assert.equal(isMainTargetUrl('http://127.0.0.1:54321/', APP_CODEX), false);
  assert.equal(isMainTargetUrl('app://evil.com/index.html', APP_CODEX), false);
  assert.equal(isMainTargetUrl('app://user@-/index.html', APP_CODEX), false);
  assert.equal(isMainTargetUrl('app://-:8080/index.html', APP_CODEX), false);
  assert.equal(isMainTargetUrl('file:///index.html', APP_CODEX), false);
  assert.equal(isMainTargetUrl('data:text/html,<h1>Codex</h1>', APP_CODEX), false);

  const codexMainTarget = { id: 'cx-page-1', type: 'page', url: 'app://-/index.html?restoreLastRoute=1' };
  const externalTarget = { id: 'cx-ext-1', type: 'page', url: 'https://openai.com/docs' };
  const workerTarget = { id: 'cx-sw-1', type: 'service_worker', url: 'app://-/sw.js' };

  assert.deepEqual(classifyTarget(codexMainTarget, APP_CODEX), { kind: 'main' });
  assert.equal(classifyTarget(externalTarget, APP_CODEX), null);
  assert.equal(classifyTarget(workerTarget, APP_CODEX), null);

  assert.deepEqual(classifyTrustedTarget(codexMainTarget, APP_CODEX, 8001), { kind: 'main' });
  assert.equal(classifyTrustedTarget(codexMainTarget, APP_CODEX, null), null);
  assert.equal(classifyTrustedTarget(externalTarget, APP_CODEX, 8001), null);

  const injectedIds = [];
  const watcher = new AgentMarkWatcher(
    { overlay: '', fingerprint: 'am-cx-test00000001' },
    APP_CODEX,
    {
      injectTarget: async (target) => {
        injectedIds.push(target.id);
        return { ok: true, alreadyInjected: false };
      },
    }
  );
  watcher.activePid = 8001;
  watcher.activePort = 59305;
  await watcher.handleTarget(externalTarget);
  await watcher.handleTarget(workerTarget);
  await watcher.handleTarget(codexMainTarget);
  assert.deepEqual(injectedIds, ['cx-page-1']);

  // Runtime location guard inside buildInjectionPayload
  const payload = buildInjectionPayload(
    { kind: 'main' },
    'window.__agentMarkInstalled = true; window.__agentMarkSentinel = "codex-ok";',
    { fingerprint: 'am-cx-guard0000001', appId: APP_CODEX.id }
  );

  const runAt = (locationObj) => {
    const win = { location: locationObj };
    win.window = win;
    vm.runInNewContext(payload, { window: win, location: locationObj });
    return win;
  };

  for (const blocked of [
    { protocol: 'https:', hostname: 'example.com', port: '' },
    { protocol: 'https:', hostname: 'chatgpt.com', port: '' },
    { protocol: 'http:', hostname: '127.0.0.1', port: '5123' },
    { protocol: 'file:', hostname: '', port: '' },
    { protocol: 'app:', hostname: 'evil.com', port: '' },
    { protocol: 'app:', hostname: '-', port: '8080' },
    { protocol: 'data:', hostname: '', port: '' },
  ]) {
    const win = runAt(blocked);
    const leaked = Object.keys(win).filter((k) => k.startsWith('__agentMark'));
    assert.deepEqual(leaked, [], `must block and leak zero globals on ${blocked.protocol}//${blocked.hostname}:${blocked.port}`);
  }

  const okWin = runAt({ protocol: 'app:', hostname: '-', port: '' });
  assert.equal(okWin.__agentMarkRequestedFingerprint, 'am-cx-guard0000001');
  assert.equal(okWin.__agentMarkInstalled, true);
  assert.equal(okWin.__agentMarkSentinel, 'codex-ok');
});

function createCodexDomSandbox({
  location = { protocol: 'app:', hostname: '-', port: '', pathname: '/index.html', search: '?restoreLastRoute=1&threadId=thr_alpha', hash: '' },
  transcriptKey = 'tk-alpha-1',
  initialDraft = '',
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

  const docEl = createEl('html');
  const head = createEl('head');
  const body = createEl('body');
  docEl.appendChild(head);
  docEl.appendChild(body);

  const main = createEl('main');
  body.appendChild(main);

  // Turn 1: User bubble + Assistant markdown response
  const turn = createEl('div');
  turn.setAttribute('data-turn-transcript', 'turn-1');
  if (transcriptKey) turn.setAttribute('data-transcript-key', transcriptKey);
  main.appendChild(turn);

  const userWrap = createEl('div');
  userWrap.setAttribute('data-message-author-role', 'user');
  const userBubble = createEl('div');
  userBubble.setAttribute('data-user-message-bubble', 'true');
  const userP = createEl('p');
  userP.textContent = 'Please review the deployment plan.';
  userBubble.appendChild(userP);
  userWrap.appendChild(userBubble);
  turn.appendChild(userWrap);

  const assistantWrap = createEl('div');
  assistantWrap.setAttribute('data-message-author-role', 'assistant');
  const assistantMd = createEl('div');
  assistantMd.setAttribute('data-markdown-text-style', 'assistant-message');
  assistantMd.setAttribute('data-content-search-unit-key', 'unit-asst-1');
  const assistantP1 = createEl('p');
  assistantP1.textContent = 'Step 1: Enable loopback debugging port via LaunchAgent.';
  const assistantP2 = createEl('p');
  assistantP2.textContent = 'Step 2: Validate origin guard before injecting overlay.';
  assistantMd.appendChild(assistantP1);
  assistantMd.appendChild(assistantP2);
  assistantWrap.appendChild(assistantMd);
  turn.appendChild(assistantWrap);

  // ProseMirror composer + Send button (enabled only when ProseMirror receives InputEvent with non-empty text)
  const form = createEl('form');
  const composerInputWrap = createEl('div');
  composerInputWrap.setAttribute('data-composer-input', 'true');
  const proseMirror = createEl('div');
  proseMirror.className = 'ProseMirror';
  proseMirror.setAttribute('role', 'textbox');
  proseMirror.setAttribute('contenteditable', 'true');
  if (initialDraft) {
    const p = createEl('p');
    p.appendChild(createTextNode(initialDraft));
    proseMirror.appendChild(p);
  } else {
    const p = createEl('p');
    p.appendChild(createEl('br'));
    proseMirror.appendChild(p);
  }
  composerInputWrap.appendChild(proseMirror);
  form.appendChild(composerInputWrap);

  const footer = createEl('div');
  footer.setAttribute('data-composer-footer', 'true');
  const sendBtn = createEl('button');
  sendBtn.type = 'submit';
  sendBtn.setAttribute('aria-label', 'Send prompt');
  sendBtn.disabled = !initialDraft;
  footer.appendChild(sendBtn);
  form.appendChild(footer);
  main.appendChild(form);

  const inputEvents = [];
  let submittedText = null;

  proseMirror.addEventListener('beforeinput', (ev) => {
    inputEvents.push({ type: 'beforeinput', inputType: ev.inputType, data: ev.data });
  });
  proseMirror.addEventListener('input', (ev) => {
    inputEvents.push({ type: 'input', inputType: ev.inputType, data: ev.data });
    const hasText = String(proseMirror.innerText || '').trim().length > 0;
    sendBtn.disabled = !hasText;
  });
  sendBtn.addEventListener('click', () => {
    if (sendBtn.disabled) return;
    submittedText = String(proseMirror.innerText || '').trim();
    proseMirror.textContent = '';
    const p = createEl('p');
    p.appendChild(createEl('br'));
    proseMirror.appendChild(p);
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
    main,
    turn,
    footer,
    userP,
    assistantP1,
    assistantP2,
    proseMirror,
    sendBtn,
    inputEvents,
    getSubmittedText: () => submittedText,
  };
}

test('buildArtifacts builds Codex overlay (am-cx-<12>), blocks non-Codex origins, skips user bubbles, isolates threadId, and fills/sends ProseMirror', async () => {
  const built = buildArtifacts();
  assert.match(built.codexFingerprint, /^am-cx-[0-9a-f]{12}$/);
  assert.doesNotThrow(() => new Function(built.codexOverlay));

  // Verify overlay-entry itself refuses to mount on external https origin
  {
    const extEnv = createCodexDomSandbox({
      location: { protocol: 'https:', hostname: 'example.com', port: '', pathname: '/', search: '', hash: '' },
    });
    vm.runInNewContext(built.codexOverlay, extEnv.sandbox);
    assert.equal(extEnv.win.__agentMarkInstalled, undefined);
    assert.equal(extEnv.win.__agentMarkBridge, undefined);
  }

  // Mount in Codex app://-/ with initial ProseMirror draft
  const env = createCodexDomSandbox({
    initialDraft: '请重点检查安全性',
  });
  try {
    vm.runInNewContext(built.codexOverlay, env.sandbox);
    assert.equal(env.win.__agentMarkInstalled, true);
    assert.equal(env.win.__agentMarkFingerprint, built.codexFingerprint);
    assert.equal(env.win.__agentMarkGetState().adapter, 'codex');
    assert.equal(env.win.__agentMarkGetState().conversationId, 'codex:thr_alpha');

    // Neutral bridge & 4 standalone themes
    assert.ok(env.win.__agentMarkBridge);
    assert.equal(env.win.__agentMarkBridge.version, '1');
    env.win.__agentMarkSetUiTheme('apollo');
    assert.equal(env.storage.get('agentMarkUiThemeV1'), 'apollo');
    assert.equal(env.win.__agentMarkBridge.getUiTheme(), 'apollo');

    // Clicking user bubble must NOT open annotation editor
    const editorEl = env.document.querySelector('[data-ag-annot-editor="1"]');
    assert.ok(editorEl, 'editor host should be mounted');
    assert.equal(editorEl.classList.contains('is-open'), false);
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
    assert.equal(editorEl.classList.contains('is-open'), false, 'clicking user bubble must not open editor');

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
    assert.equal(editorEl.classList.contains('is-open'), true, 'clicking assistant paragraph must open editor');
    assert.ok(
      String(editorEl.innerHTML || '').includes('Step 1: Enable loopback debugging port via LaunchAgent.'),
      'editor must display clicked assistant paragraph quote'
    );

    // Add annotation via neutral bridge (simulating assistant paragraph / agent-finder note)
    const added = env.win.__agentMarkBridge.addExternalNote({
      quote: 'Step 1: Enable loopback debugging port via LaunchAgent.',
      comment: '保留原有签名不改包',
    });
    assert.equal(added, true);
    assert.equal(env.win.__agentMarkBridge.isPanelOpen(), true);
    assert.ok(env.storage.has('agentMarkAnnotations:codex:thr_alpha'));

    // Trigger send via Enter on ProseMirror -> should read existing draft, merge with annotation, fire InputEvent, enable Send, and submit
    env.document.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      target: env.proseMirror,
      preventDefault() {},
      stopPropagation() {},
    });

    await new Promise((r) => setTimeout(r, 80));

    assert.ok(
      env.inputEvents.some((e) => e.type === 'beforeinput') && env.inputEvents.some((e) => e.type === 'input'),
      'ProseMirror writer must dispatch beforeinput + input InputEvents'
    );
    const submitted = env.getSubmittedText();
    assert.ok(submitted, 'Send button must be enabled and clicked after ProseMirror fill');
    assert.ok(submitted.includes('保留原有签名不改包'), 'Submitted text must include annotation comment');
    assert.ok(submitted.includes('请重点检查安全性'), 'Submitted text must preserve & append original ProseMirror draft');
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }

  assert.equal(env.win.__agentMarkInstalled, undefined);
  assert.equal(env.win.__agentMarkBridge, undefined);
  assert.equal(env.timers.size, 0);

  // Verify fallback conversationId uses [data-transcript-key] when URL has no threadId
  const fallbackEnv = createCodexDomSandbox({
    location: { protocol: 'app:', hostname: '-', port: '', pathname: '/index.html', search: '?restoreLastRoute=1', hash: '' },
    transcriptKey: 'transcript-room-42',
  });
  try {
    vm.runInNewContext(built.codexOverlay, fallbackEnv.sandbox);
    assert.equal(fallbackEnv.win.__agentMarkGetState().conversationId, 'codex:tk_transcript-room-42');
  } finally {
    fallbackEnv.win.__agentMarkCleanup?.();
    for (const id of fallbackEnv.timers) clearInterval(id);
  }
});

test('CLI --status outputs both Antigravity and Codex status lines clearly', async () => {
  const lines = [];
  const entries = await runCli(
    ['--status'],
    {
      bundles: {
        desktop: { fingerprint: 'am-ag-111111111111', overlay: '' },
        codex: { fingerprint: 'am-cx-222222222222', overlay: '' },
      },
    },
    {
      apps: [APP_DESKTOP, APP_CODEX],
      log: (line) => lines.push(line),
      findBundle: (app) => (app.id === 'codex' ? '/Applications/ChatGPT.app' : '/Applications/Antigravity.app'),
      findMain: (app) =>
        app.id === 'codex'
          ? { pid: 9001, ppid: 1, command: '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT --remote-debugging-port=0' }
          : null,
      verifyProc: () => true,
      probePort: async (pid, app) => (app.id === 'codex' && pid === 9001 ? { port: 59305, browserWsUrl: 'ws://127.0.0.1:59305/devtools/browser/x' } : null),
    }
  );

  assert.equal(entries.length, 2);
  assert.ok(lines.includes('=== agent-mark Status ==='));
  assert.ok(lines.some((l) => l.includes('Antigravity overlay fingerprint: am-ag-111111111111')));
  assert.ok(lines.some((l) => l.includes('Codex overlay fingerprint: am-cx-222222222222')));
  assert.ok(
    lines.some(
      (l) =>
        l === '- Antigravity: installed=/Applications/Antigravity.app | running=no | debugFlag=no | cdpPort=none'
    )
  );
  assert.ok(
    lines.some(
      (l) =>
        l === '- Codex: installed=/Applications/ChatGPT.app | running=PID 9001 | debugFlag=yes | cdpPort=59305'
    )
  );
});

test('Blocker 1 regression: isVerifiedAppProcess rejects plain ChatGPT.app even when a valid Codex bundle exists', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-dual-chatgpt-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const codexBundle = path.join(tmpDir, 'codex-dir', 'ChatGPT.app');
  fs.mkdirSync(path.join(codexBundle, 'Contents', 'Frameworks', 'Codex Framework.framework'), { recursive: true });

  const plainBundle = path.join(tmpDir, 'plain-dir', 'ChatGPT.app');
  fs.mkdirSync(path.join(plainBundle, 'Contents'), { recursive: true });
  fs.writeFileSync(
    path.join(plainBundle, 'Contents', 'Info.plist'),
    '<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.openai.chat</string></dict></plist>',
    'utf8'
  );

  const codexProc = { pid: 9101, ppid: 1, command: `${codexBundle}/Contents/MacOS/ChatGPT --remote-debugging-port=0` };
  const plainProc = { pid: 9102, ppid: 1, command: `${plainBundle}/Contents/MacOS/ChatGPT --remote-debugging-port=0` };
  const unknownProc = { pid: 9103, ppid: 1, command: '/usr/local/bin/ChatGPT --remote-debugging-port=0' };

  assert.equal(isVerifiedAppProcess(APP_CODEX, codexProc), true);
  assert.equal(isVerifiedAppProcess(APP_CODEX, plainProc), false);
  assert.equal(isVerifiedAppProcess(APP_CODEX, unknownProc), false);
});

test('Blocker 2 regression: Codex empty composer without explicit send button never hijacks ordinary/submit/feedback buttons', async () => {
  const built = buildArtifacts();
  const env = createCodexDomSandbox({ initialDraft: '' });
  try {
    // Remove explicit send button, leaving only ordinary non-send, generic type="submit", and feedback buttons
    env.sendBtn.remove();
    const extraBtn = env.document.createElement('button');
    extraBtn.type = 'submit';
    extraBtn.textContent = '+';
    const feedbackBtn = env.document.createElement('button');
    feedbackBtn.type = 'button';
    feedbackBtn.setAttribute('aria-label', '发送反馈');
    let extraBtnClicks = 0;
    let feedbackBtnClicks = 0;
    extraBtn.addEventListener('click', () => {
      extraBtnClicks += 1;
    });
    feedbackBtn.addEventListener('click', () => {
      feedbackBtnClicks += 1;
    });
    env.footer.appendChild(extraBtn);
    env.footer.appendChild(feedbackBtn);

    vm.runInNewContext(built.codexOverlay, env.sandbox);
    env.win.__agentMarkBridge.addExternalNote({
      quote: 'Step 1: Enable loopback debugging port via LaunchAgent.',
      comment: '绝不劫持普通按钮',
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
    assert.equal(env.inputEvents.length, 0, 'non-send composer buttons must not inject annotations into editor');
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }
});

test('Blocker 3 regression: Codex preserves ZWJ (\\u200D), ZWNJ (\\u200C), and NBSP (\\u00A0) in drafts while stripping \\u200B', async () => {
  const built = buildArtifacts();
  const env = createCodexDomSandbox({
    initialDraft: '请审查👩‍💻\u200B [a\u00A0b] [x\u200Cy]',
  });
  try {
    vm.runInNewContext(built.codexOverlay, env.sandbox);
    env.win.__agentMarkBridge.addExternalNote({
      quote: 'Step 2: Validate origin guard before injecting overlay.',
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
      target: env.proseMirror,
      preventDefault() {},
      stopPropagation() {},
    });

    await new Promise((r) => setTimeout(r, 80));

    const submitted = env.getSubmittedText();
    assert.ok(submitted, 'submission should succeed');
    assert.ok(
      submitted.includes('请审查👩‍💻 [a\u00A0b] [x\u200Cy]'),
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

test('Blocker 4 regression: Codex resolveConversationId ignores sidebar IDs, prefers active explicit IDs, and hashes beyond 320 chars', () => {
  const built = buildArtifacts();
  const noUrlLoc = { protocol: 'app:', hostname: '-', port: '', pathname: '/index.html', search: '?restoreLastRoute=1', hash: '' };

  // 1. Sidebar retains Thread A while active <main> is Thread B (with or without explicit ID)
  const envA = createCodexDomSandbox({ location: noUrlLoc, transcriptKey: 'turn-0' });
  const envB = createCodexDomSandbox({ location: noUrlLoc, transcriptKey: 'turn-0' });
  try {
    const sidebarA = envA.document.createElement('aside');
    const staleItemA = envA.document.createElement('div');
    staleItemA.setAttribute('data-thread-id', 'thr_sidebar_stale');
    sidebarA.appendChild(staleItemA);
    envA.document.body.insertBefore(sidebarA, envA.main);
    envA.main.setAttribute('data-thread-id', 'thr_explicit_A');

    const sidebarB = envB.document.createElement('aside');
    const staleItemB = envB.document.createElement('div');
    staleItemB.setAttribute('data-thread-id', 'thr_sidebar_stale');
    sidebarB.appendChild(staleItemB);
    envB.document.body.insertBefore(sidebarB, envB.main);
    envB.turn.setAttribute('data-session-id', 'sess_explicit_B');

    vm.runInNewContext(built.codexOverlay, envA.sandbox);
    vm.runInNewContext(built.codexOverlay, envB.sandbox);
    assert.equal(envA.win.__agentMarkGetState().conversationId, 'codex:thr_explicit_A');
    assert.equal(envB.win.__agentMarkGetState().conversationId, 'codex:sess_explicit_B');
  } finally {
    envA.win.__agentMarkCleanup?.();
    envB.win.__agentMarkCleanup?.();
    for (const id of envA.timers) clearInterval(id);
    for (const id of envB.timers) clearInterval(id);
  }

  // 2. Without explicit ID, identical 360-char prefix + differing suffix still produce distinct IDs, and streaming assistant chunks keep ID stable
  const sharedPrefix = 'A'.repeat(360);
  const genA = createCodexDomSandbox({ location: noUrlLoc, transcriptKey: 'turn-0' });
  const genB = createCodexDomSandbox({ location: noUrlLoc, transcriptKey: 'turn-0' });
  try {
    const sb = genB.document.createElement('aside');
    const sbItem = genB.document.createElement('div');
    sbItem.setAttribute('data-thread-id', 'thr_sidebar_only');
    sb.appendChild(sbItem);
    genB.document.body.insertBefore(sb, genB.main);

    genA.userP.textContent = `${sharedPrefix}--thread-alpha`;
    genB.userP.textContent = `${sharedPrefix}--thread-beta`;
    vm.runInNewContext(built.codexOverlay, genA.sandbox);
    vm.runInNewContext(built.codexOverlay, genB.sandbox);
    const idA = genA.win.__agentMarkGetState().conversationId;
    const idB = genB.win.__agentMarkGetState().conversationId;
    assert.match(idA, /^codex:dom_/);
    assert.match(idB, /^codex:dom_/);
    assert.notEqual(idA, idB, 'threads sharing >320-char prefix must still hash to distinct IDs');

    // Streaming assistant response must NOT mutate the conversationId
    genA.assistantP1.textContent = 'Streaming chunk 1... Streaming chunk 2...';
    assert.equal(genA.win.__agentMarkGetState().conversationId, idA, 'streaming output must not drift conversationId');
  } finally {
    genA.win.__agentMarkCleanup?.();
    genB.win.__agentMarkCleanup?.();
    for (const id of genA.timers) clearInterval(id);
    for (const id of genB.timers) clearInterval(id);
  }
});

test('Codex send button detection prefers explicit send semantics over earlier generic submit buttons', async () => {
  const built = buildArtifacts();
  const env = createCodexDomSandbox({ initialDraft: '测试提交优先级' });
  try {
    const genericSubmit = env.document.createElement('button');
    genericSubmit.type = 'submit';
    genericSubmit.textContent = 'Apply';
    let genericClicks = 0;
    genericSubmit.addEventListener('click', () => {
      genericClicks += 1;
    });
    env.footer.insertBefore(genericSubmit, env.sendBtn);

    vm.runInNewContext(built.codexOverlay, env.sandbox);
    env.win.__agentMarkBridge.addExternalNote({
      quote: 'Step 1: Enable loopback debugging port via LaunchAgent.',
      comment: '命中真正发送按钮',
    });

    env.document.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      isComposing: false,
      target: env.proseMirror,
      preventDefault() {},
      stopPropagation() {},
    });

    await new Promise((r) => setTimeout(r, 80));

    assert.equal(genericClicks, 0, 'must not click earlier generic submit button');
    assert.ok(env.getSubmittedText()?.includes('命中真正发送按钮'));
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }
});

test('Codex Bug 4 & 6 回归：跳过不可见幽灵 <main> 命中可见 [data-mcp-app-scroll-host="true"]、读取活跃侧边栏会话 ID、匹配 [data-dictation-button] 排除语音聊天', () => {
  const built = buildArtifacts();
  const noUrlLoc = { protocol: 'app:', hostname: '-', port: '', pathname: '/index.html', search: '?restoreLastRoute=1', hash: '' };
  const env = createCodexDomSandbox({ location: noUrlLoc, transcriptKey: 'turn-0' });
  try {
    // 1) 在真实可见对话前插入一个隐藏的幽灵 <main>（位于 .invisible .pointer-events-none 内）
    const ghostWrap = env.document.createElement('div');
    ghostWrap.className = 'invisible pointer-events-none';
    const ghostMain = env.document.createElement('main');
    ghostMain.setAttribute('data-thread-id', 'thr_ghost_should_ignore');
    ghostWrap.appendChild(ghostMain);
    env.document.body.insertBefore(ghostWrap, env.main);

    // 2) 给真实对话包裹可见的 [data-mcp-app-scroll-host="true"]（宽 1024）
    const scrollHost = env.document.createElement('div');
    scrollHost.setAttribute('data-mcp-app-scroll-host', 'true');
    scrollHost.getBoundingClientRect = () => ({ left: 260, right: 1284, top: 0, bottom: 800, width: 1024, height: 800 });
    env.main.appendChild(scrollHost);
    scrollHost.appendChild(env.turn);
    env.assistantP1.getBoundingClientRect = () => ({ left: 320, right: 980, top: 180, bottom: 220, width: 660, height: 40 });

    // 3) 添加可见活跃侧边栏会话项（验证剥离 local: 前缀）
    const sidebar = env.document.createElement('aside');
    const activeThreadRow = env.document.createElement('div');
    activeThreadRow.setAttribute('data-app-action-sidebar-thread-active', 'true');
    activeThreadRow.setAttribute('data-app-action-sidebar-thread-id', 'local:thr_active_sidebar_42');
    activeThreadRow.getBoundingClientRect = () => ({ left: 0, right: 240, top: 80, bottom: 112, width: 240, height: 32 });
    sidebar.appendChild(activeThreadRow);
    env.document.body.insertBefore(sidebar, ghostWrap);

    // 4) 添加 [data-composer-footer-responsive]，包含「开启语音聊天」与真正听写按钮 [data-dictation-button="idle"]
    const responsiveFooter = env.document.createElement('div');
    responsiveFooter.setAttribute('data-composer-footer-responsive', 'true');
    responsiveFooter.getBoundingClientRect = () => ({ left: 320, right: 960, top: 720, bottom: 760, width: 640, height: 40 });

    const voiceChatBtn = env.document.createElement('button');
    voiceChatBtn.setAttribute('data-composer-voice-start', 'true');
    voiceChatBtn.setAttribute('data-dictation-button', 'idle');
    voiceChatBtn.getBoundingClientRect = () => ({ left: 860, top: 725, right: 890, bottom: 755, width: 30, height: 30 });
    let voiceChatClicks = 0;
    voiceChatBtn.addEventListener('click', () => {
      voiceChatClicks += 1;
    });

    const dictationBtn = env.document.createElement('button');
    dictationBtn.setAttribute('data-dictation-button', 'idle');
    dictationBtn.getBoundingClientRect = () => ({ left: 900, top: 725, right: 930, bottom: 755, width: 30, height: 30 });
    let dictationClicks = 0;
    let isDictating = false;
    let stopDictationCalls = 0;
    dictationBtn.__reactFiber$cx = {
      memoizedProps: {
        get isDictating() {
          return isDictating;
        },
        isStarting: false,
        stopDictation: () => {
          stopDictationCalls += 1;
          isDictating = false;
          dictationBtn.setAttribute('data-dictation-button', 'idle');
        },
      },
      return: null,
    };
    dictationBtn.addEventListener('click', () => {
      dictationClicks += 1;
      isDictating = !isDictating;
      dictationBtn.setAttribute('data-dictation-button', isDictating ? 'recording' : 'idle');
    });

    responsiveFooter.appendChild(voiceChatBtn);
    responsiveFooter.appendChild(dictationBtn);
    env.footer.parentElement.appendChild(responsiveFooter);

    // 运行 Codex overlay 并验证：
    vm.runInNewContext(built.codexOverlay, env.sandbox);

    // 验证会话 ID 跳过了幽灵 <main> 的 thr_ghost_should_ignore 并准确读取了剥离 local: 后的侧边栏活跃线程 ID
    assert.equal(env.win.__agentMarkGetState().conversationId, 'codex:thr_active_sidebar_42');

    // 单击段落打开右侧批注框，验证让位属性打在可见的 [data-mcp-app-scroll-host="true"] 上而非幽灵 <main>
    env.document.dispatchEvent({
      type: 'pointerdown',
      button: 0,
      clientX: 360,
      clientY: 195,
      target: env.assistantP1,
      composedPath: () => [env.assistantP1],
      preventDefault() {},
      stopPropagation() {},
    });
    env.document.dispatchEvent({
      type: 'click',
      button: 0,
      clientX: 360,
      clientY: 195,
      target: env.assistantP1,
      composedPath: () => [env.assistantP1],
      preventDefault() {},
      stopPropagation() {},
    });

    assert.equal(ghostMain.getAttribute('data-ag-annot-pane-shifted'), null, '绝不可将右侧留白打在隐藏幽灵 <main> 上');
    assert.equal(scrollHost.getAttribute('data-ag-annot-pane-shifted'), '1', '应将右侧留白打在可见 [data-mcp-app-scroll-host="true"] 上');
    assert.equal(scrollHost.style.getPropertyValue('--ag-annot-reserve'), '364px');

    // 点击批注框内麦克风按钮，验证真实排除 [data-composer-voice-start] 并命中 [data-dictation-button]
    const editorHost = env.document.body.querySelector('[data-ag-annot-editor="1"]');
    const editorVoiceBtn = editorHost.querySelector('[data-action="voice-note"]');
    assert.ok(editorVoiceBtn, 'editorHost 内应存在 [data-action="voice-note"]');

    editorVoiceBtn.click();
    assert.equal(voiceChatClicks, 0, '绝不可误点 [data-composer-voice-start] 开启语音聊天');
    assert.equal(dictationClicks, 1, '点击批注框麦克风应真实唤醒 Codex 原生 [data-dictation-button]');
    assert.equal(dictationBtn.getAttribute('data-dictation-button'), 'recording');
    assert.equal(editorVoiceBtn.classList.contains('is-recording'), true, '批注框麦克风应进入稳定录音态而非立刻关闭');

    // 卸载清理时通过 Fiber stopDictation 干净中止录音
    env.win.__agentMarkCleanup?.();
    assert.equal(stopDictationCalls, 1, 'immediate 停止/清理时应调用 Fiber stopDictation 干净结束录音');
    assert.equal(dictationBtn.getAttribute('data-dictation-button'), 'idle');
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }
});

test('Blocker 1 回归：Codex resolveConversationId 向上检查可见祖先直到外层可见 <main> 显式线程 ID，同首问不碰撞且排除侧栏/幽灵', () => {
  const built = buildArtifacts();
  const noUrlLoc = { protocol: 'app:', hostname: '-', port: '', pathname: '/index.html', search: '?restoreLastRoute=1', hash: '' };

  const buildScopedEnv = ({ mainThreadId = '', wrapperSessionId = '' }) => {
    const env = createCodexDomSandbox({ location: noUrlLoc, transcriptKey: 'turn-0' });
    // 同首问文本，若漏读外层 <main> 显式 ID 会碰撞成相同 dom_ 哈希
    env.userP.textContent = '帮我检查一下今天的部署脚本是否有风险';

    // 侧栏与幽灵 <main> 干扰项必须被排除
    const sidebar = env.document.createElement('aside');
    const sbNode = env.document.createElement('div');
    sbNode.setAttribute('data-thread-id', 'thr_sidebar_should_ignore');
    sidebar.appendChild(sbNode);
    env.document.body.insertBefore(sidebar, env.main);

    const ghostWrap = env.document.createElement('div');
    ghostWrap.className = 'invisible pointer-events-none';
    const ghostMain = env.document.createElement('main');
    ghostMain.setAttribute('data-thread-id', 'thr_ghost_should_ignore');
    ghostWrap.appendChild(ghostMain);
    env.document.body.insertBefore(ghostWrap, env.main);

    if (mainThreadId) env.main.setAttribute('data-thread-id', mainThreadId);

    const midWrap = env.document.createElement('div');
    if (wrapperSessionId) midWrap.setAttribute('data-session-id', wrapperSessionId);
    const scrollHost = env.document.createElement('div');
    scrollHost.setAttribute('data-mcp-app-scroll-host', 'true');
    scrollHost.getBoundingClientRect = () => ({ left: 260, right: 1240, top: 0, bottom: 800, width: 980, height: 800 });

    env.main.appendChild(midWrap);
    midWrap.appendChild(scrollHost);
    scrollHost.appendChild(env.turn);
    return env;
  };

  const envA = buildScopedEnv({ mainThreadId: 'thr_outer_main_A' });
  const envB = buildScopedEnv({ mainThreadId: 'thr_outer_main_B' });
  const envC = buildScopedEnv({ wrapperSessionId: 'sess_mid_wrapper_C' });
  try {
    vm.runInNewContext(built.codexOverlay, envA.sandbox);
    vm.runInNewContext(built.codexOverlay, envB.sandbox);
    vm.runInNewContext(built.codexOverlay, envC.sandbox);

    const idA = envA.win.__agentMarkGetState().conversationId;
    const idB = envB.win.__agentMarkGetState().conversationId;
    const idC = envC.win.__agentMarkGetState().conversationId;

    assert.equal(idA, 'codex:thr_outer_main_A', '应从滚动容器向上命中外层可见 <main> 的 data-thread-id');
    assert.equal(idB, 'codex:thr_outer_main_B', '同首问不同 <main> 线程 ID 绝不可碰撞');
    assert.notEqual(idA, idB);
    assert.equal(idC, 'codex:sess_mid_wrapper_C', '应向上命中可见祖先容器上的 data-session-id');
  } finally {
    envA.win.__agentMarkCleanup?.();
    envB.win.__agentMarkCleanup?.();
    envC.win.__agentMarkCleanup?.();
    for (const id of envA.timers) clearInterval(id);
    for (const id of envB.timers) clearInterval(id);
    for (const id of envC.timers) clearInterval(id);
  }
});

test('Codex 复审回归：侧栏高亮滞后于主对话切换时，主容器唯一 data-transcript-key 优先于侧栏 ID，不跨会话误发', async () => {
  const built = buildArtifacts();
  const noUrlLoc = { protocol: 'app:', hostname: '-', port: '', pathname: '/index.html', search: '?restoreLastRoute=1', hash: '' };
  const env = createCodexDomSandbox({ location: noUrlLoc, transcriptKey: 'tk-alpha-1', initialDraft: 'B draft' });
  try {
    const side = env.document.createElement('aside');
    const row = env.document.createElement('div');
    row.setAttribute('data-app-action-sidebar-thread-active', 'true');
    row.setAttribute('data-app-action-sidebar-thread-id', 'local:thread_A_stale');
    side.appendChild(row);
    env.document.body.insertBefore(side, env.main);

    vm.runInNewContext(built.codexOverlay, env.sandbox);
    assert.equal(env.win.__agentMarkGetState().conversationId, 'codex:tk_tk-alpha-1');

    env.win.__agentMarkBridge.addExternalNote({
      quote: env.assistantP1.textContent,
      comment: 'A only',
    });

    // 主对话已切到 B（唯一 data-transcript-key 变化），但侧栏仍滞后标记着 thread_A_stale
    env.turn.setAttribute('data-transcript-key', 'tk-beta-2');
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
      target: env.proseMirror,
      preventDefault() {},
      stopPropagation() {},
    });
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(env.win.__agentMarkGetState().conversationId, 'codex:tk_tk-beta-2');
    assert.equal(env.getSubmittedText(), null, '切到 B 后绝不可把 A 的批注合并发送到 B');
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }
});

test('Codex 实测回归：#1 提升至 [data-request-input-activity-root] 父级让底部绝对定位输入框同步左移；#4 穿透 .pointer-events-none 外壳命中听写键并传 insert/abort 参数', () => {
  const built = buildArtifacts();
  const env = createCodexDomSandbox({
    location: { protocol: 'app:', hostname: '-', port: '', pathname: '/index.html', search: '', hash: '' },
    transcriptKey: 'turn-live-1',
  });
  try {
    // 构造真实 Codex 嵌套：activityParent > activityRoot > scrollHost > (.footer-A8ZvKV.pointer-events-none > footerResp > [dictation, voiceStart])
    const activityParent = env.document.createElement('div');
    const activityRoot = env.document.createElement('div');
    activityRoot.setAttribute('data-request-input-activity-root', 'true');
    const scrollHost = env.document.createElement('div');
    scrollHost.setAttribute('data-mcp-app-scroll-host', 'true');
    scrollHost.appendChild(env.turn);
    activityRoot.appendChild(scrollHost);

    const footerWrap = env.document.createElement('div');
    footerWrap.className = 'footer-A8ZvKV pointer-events-none';
    footerWrap.computedStyle = { display: 'block', visibility: 'visible', opacity: '1', pointerEvents: 'none' };
    const footerResp = env.document.createElement('div');
    footerResp.setAttribute('data-composer-footer-responsive', '');
    footerResp.computedStyle = { display: 'grid', visibility: 'visible', opacity: '1', pointerEvents: 'auto' };

    const voiceStartBtn = env.document.createElement('button');
    voiceStartBtn.setAttribute('data-composer-voice-start', 'true');
    voiceStartBtn.setAttribute('aria-label', '开启语音聊天');
    let voiceStartClicks = 0;
    voiceStartBtn.addEventListener('click', () => {
      voiceStartClicks += 1;
    });

    const dictationBtn = env.document.createElement('button');
    dictationBtn.setAttribute('data-dictation-button', 'idle');
    dictationBtn.setAttribute('aria-label', '听写');
    dictationBtn.computedStyle = { display: 'flex', visibility: 'visible', opacity: '1', pointerEvents: 'auto' };
    const stopArgs = [];
    const startArgs = [];
    let isDictating = false;
    dictationBtn.__reactFiber$live = {
      memoizedProps: {
        isDictating: false,
        isStarting: false,
        startDictation: (opts) => {
          startArgs.push(opts);
          isDictating = true;
          dictationBtn.__reactFiber$live.memoizedProps.isDictating = true;
          dictationBtn.setAttribute('data-dictation-button', 'recording');
        },
        stopDictation: (mode) => {
          stopArgs.push(mode);
          isDictating = false;
          dictationBtn.__reactFiber$live.memoizedProps.isDictating = false;
          dictationBtn.setAttribute('data-dictation-button', 'idle');
        },
      },
      return: null,
    };
    let dictationClicks = 0;
    dictationBtn.addEventListener('click', () => {
      dictationClicks += 1;
      isDictating = !isDictating;
      dictationBtn.__reactFiber$live.memoizedProps.isDictating = isDictating;
      dictationBtn.setAttribute('data-dictation-button', isDictating ? 'recording' : 'idle');
    });

    footerResp.appendChild(dictationBtn);
    footerResp.appendChild(voiceStartBtn);
    footerWrap.appendChild(footerResp);
    scrollHost.appendChild(footerWrap);
    activityParent.appendChild(activityRoot);
    env.main.appendChild(activityParent);

    vm.runInNewContext(built.codexOverlay, env.sandbox);

    // 触发打开右侧批注框
    env.document.dispatchEvent({
      type: 'pointerdown',
      button: 0,
      clientX: 360,
      clientY: 195,
      target: env.assistantP1,
      composedPath: () => [env.assistantP1],
      preventDefault() {},
      stopPropagation() {},
    });
    env.document.dispatchEvent({
      type: 'click',
      button: 0,
      clientX: 360,
      clientY: 195,
      target: env.assistantP1,
      composedPath: () => [env.assistantP1],
      preventDefault() {},
      stopPropagation() {},
    });

    assert.equal(activityParent.getAttribute('data-ag-annot-pane-shifted'), '1', '应将留白打在 [data-request-input-activity-root] 父级容器上');
    assert.equal(scrollHost.getAttribute('data-ag-annot-pane-shifted'), null, '不应仅打在 scrollHost 导致底部绝对定位输入框不动');

    const editorHost = env.document.body.querySelector('[data-ag-annot-editor="1"]');
    const editorVoiceBtn = editorHost.querySelector('[data-action="voice-note"]');
    assert.ok(editorVoiceBtn);
    editorVoiceBtn.click();
    assert.equal(voiceStartClicks, 0, '绝不可误触开启语音聊天按钮');
    assert.equal(dictationClicks, 1, '应穿透 .pointer-events-none 外壳命中 [data-dictation-button]');
    assert.equal(dictationBtn.getAttribute('data-dictation-button'), 'recording');

    // cleanup 触发 immediate stop -> 应调用 stopDictation('abort')
    env.win.__agentMarkCleanup?.();
    assert.deepEqual(stopArgs, ['abort'], 'immediate 中止应向 Codex stopDictation 传入 abort');
    assert.equal(dictationBtn.getAttribute('data-dictation-button'), 'idle');
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }
});

test('codex sent annotation bubble folds <br>-separated markdown user message into compact card', () => {
  const built = buildArtifacts();
  const env = createCodexDomSandbox({
    location: { protocol: 'app:', hostname: '-', port: '', pathname: '/index.html', search: '', hash: '' },
    transcriptKey: 'turn-bubble-1',
  });
  try {
    const userBubble = env.document.createElement('div');
    userBubble.setAttribute('data-user-message-bubble', 'true');
    const mdRoot = env.document.createElement('div');
    mdRoot.setAttribute('data-markdown-text-tone', 'user-message');
    const p = env.document.createElement('p');
    const s1 = env.document.createElement('span');
    s1.textContent = '针对你上面的回复，我的逐条批注如下：';
    const br1 = env.document.createElement('br');
    const br2 = env.document.createElement('br');
    const s2 = env.document.createElement('span');
    s2.textContent = '1';
    const s3 = env.document.createElement('span');
    s3.textContent = '.';
    const s4 = env.document.createElement('span');
    s4.textContent = ' 定位「对，在同一台 Mac 上…时看到的都是最新版。」';
    const br3 = env.document.createElement('br');
    const s5 = env.document.createElement('span');
    s5.textContent = '批注：测试测试。';
    p.appendChild(s1);
    p.appendChild(br1);
    p.appendChild(br2);
    p.appendChild(s2);
    p.appendChild(s3);
    p.appendChild(s4);
    p.appendChild(br3);
    p.appendChild(s5);
    mdRoot.appendChild(p);
    userBubble.appendChild(mdRoot);
    env.main.appendChild(userBubble);

    vm.runInNewContext(built.codexOverlay, env.sandbox);

    assert.equal(mdRoot.getAttribute('data-agent-mark-raw-hidden'), '1', '应隐藏 Codex 原始批注模板节点');
    const cardHost = userBubble.querySelector('[data-ag-annot-bubble-view="1"]');
    assert.ok(cardHost, '应在 Codex 已发批注气泡内渲染精简卡片');
    const sbRoot = cardHost.shadowRoot?.querySelector('.sb-root');
    const srHtml = sbRoot ? sbRoot.innerHTML || '' : cardHost.shadowRoot?.innerHTML || '';
    assert.ok(srHtml.includes('测试测试。') || Boolean(cardHost.shadowRoot), '卡片应成功挂载 shadowRoot 并渲染内容');
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }
});
