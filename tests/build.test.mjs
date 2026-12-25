import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { buildArtifacts } from '../tools/build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createSandboxEnv({
  storageInit = {},
  navLang = 'en-US',
  docLang = '',
  existingLegacyBridge = null,
} = {}) {
  const storage = new Map(Object.entries(storageInit));
  const winListeners = new Map();
  const timers = new Set();

  const createEl = (tag) => {
    const attrs = new Map();
    const cls = new Set();
    return {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      style: {},
      children: [],
      isConnected: true,
      parentElement: null,
      className: '',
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
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: (k) => attrs.delete(k),
      appendChild(c) {
        c.parentElement = this;
        this.children.push(c);
        return c;
      },
      insertBefore(c) {
        return this.appendChild(c);
      },
      addEventListener() {},
      removeEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ left: 100, top: 200, right: 600, bottom: 260, width: 500, height: 60 }),
      closest: () => null,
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
        this.isConnected = false;
      },
    };
  };

  const docEl = createEl('html');
  docEl.lang = docLang;
  const head = createEl('head');
  const body = createEl('body');
  const composerFooter = createEl('div');
  composerFooter.className = 'agy-composer-footer';
  body.appendChild(composerFooter);

  const win = {
    location: { protocol: 'http:', hostname: '127.0.0.1', pathname: '/c/conv-mark-1', origin: 'http://127.0.0.1:5123' },
    navigator: { language: navLang },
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
    dispatchWindowEvent(evt) {
      for (const fn of [...(winListeners.get(evt.type) || [])]) fn(evt);
    },
    matchMedia: () => ({ matches: false }),
    getSelection: () => ({ isCollapsed: true, toString: () => '' }),
  };
  if (existingLegacyBridge) {
    win.__agAnnotatorBridge = existingLegacyBridge;
  }
  win.window = win;
  win.self = win;
  win.top = win;

  const document = {
    readyState: 'complete',
    documentElement: docEl,
    body,
    head,
    createElement: createEl,
    querySelector: (sel) => {
      if (sel.includes('conversation-view')) return { getAttribute: () => 'conv-mark-1' };
      if (sel === '.agy-composer-footer') return composerFooter;
      return null;
    },
    querySelectorAll: (sel) => (sel === '.agy-composer-footer' ? [composerFooter] : []),
    addEventListener() {},
    removeEventListener() {},
  };
  win.document = document;

  const sandbox = {
    window: win,
    document,
    navigator: win.navigator,
    localStorage: win.localStorage,
    location: win.location,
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
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    console,
  };

  return { win, document, docEl, storage, timers, sandbox };
}

test('buildArtifacts produces valid isolated overlay with am-ag-<12> fingerprint synced with disk', () => {
  const built = buildArtifacts();
  assert.match(built.fingerprint, /^am-ag-[0-9a-f]{12}$/);
  assert.doesNotThrow(() => new Function(built.overlay));

  // Verify strict global namespace isolation from AGY Plus and agent-finder
  assert.ok(built.overlay.includes('window.__agentMarkInstalled'));
  assert.ok(built.overlay.includes('window.__agentMarkCleanup'));
  assert.ok(built.overlay.includes('window.__agentMarkBridge'));
  assert.ok(built.overlay.includes('window.__agentMarkSetUiTheme'));
  assert.ok(!built.overlay.includes('window.__agZhInstalled'));
  assert.ok(!built.overlay.includes('window.__agZhCleanup'));
  assert.ok(!built.overlay.includes('window.__agentFinderInstalled'));

  const outPath = path.join(ROOT, 'mac', 'bin', 'overlay.generated.mjs');
  if (fs.existsSync(outPath)) {
    const disk = fs.readFileSync(outPath, 'utf8').replace(/\r\n/g, '\n');
    assert.equal(disk, built.generatedModule, 'mac/bin/overlay.generated.mjs must match src/ (run node tools/build.mjs)');
  }
});

test('overlay mounts cleanly, exposes neutral bridge + fallback alias, supports 4 themes & storage sync, and cleans up completely', () => {
  const { overlay, fingerprint } = buildArtifacts();
  const env = createSandboxEnv({
    storageInit: { agZhUiThemeV1: 'apollo', agZhLang: 'zh' },
    navLang: 'en-US',
  });

  try {
    vm.runInNewContext(overlay, env.sandbox);
    assert.equal(env.win.__agentMarkInstalled, true);
    assert.equal(env.win.__agentMarkFingerprint, fingerprint);

    // Fallback read from legacy agZhUiThemeV1 and agZhLang
    assert.equal(env.win.__agentMarkGetState().uiTheme, 'apollo');
    assert.equal(env.win.__agentMarkGetState().effectiveLang, 'zh');

    // Neutral bridge & legacy compatibility alias
    assert.ok(env.win.__agentMarkBridge);
    assert.equal(env.win.__agentMarkBridge.version, '1');
    assert.equal(env.win.__agAnnotatorBridge, env.win.__agentMarkBridge);
    assert.equal(env.win.__agentMarkBridge.getUiTheme(), 'apollo');
    assert.equal(env.win.__agentMarkBridge.getLang(), 'zh');
    assert.equal(env.win.__agentMarkBridge.isPanelOpen(), false);

    // Independent theme switching via global API persists to agentMarkUiThemeV1
    env.win.__agentMarkSetUiTheme('mint');
    assert.equal(env.storage.get('agentMarkUiThemeV1'), 'mint');
    assert.equal(env.win.__agentMarkBridge.getUiTheme(), 'mint');

    // Bridge setUiTheme also works
    env.win.__agentMarkBridge.setUiTheme('glass');
    assert.equal(env.storage.get('agentMarkUiThemeV1'), 'glass');
    assert.equal(env.win.__agentMarkGetState().uiTheme, 'glass');

    // Cross-tab storage sync updates uiTheme
    env.storage.set('agentMarkUiThemeV1', 'sky');
    env.win.dispatchWindowEvent({ type: 'storage', key: 'agentMarkUiThemeV1', newValue: 'sky' });
    assert.equal(env.win.__agentMarkGetState().uiTheme, 'sky');

    // External note bridge (used by agent-finder)
    const added = env.win.__agentMarkBridge.addExternalNote({ quote: 'Matched paragraph from agent-finder', comment: 'Double check' });
    assert.equal(added, true);
    assert.equal(env.win.__agentMarkBridge.isPanelOpen(), true);
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }

  assert.equal(env.win.__agentMarkInstalled, undefined);
  assert.equal(env.win.__agentMarkBridge, undefined);
  assert.equal(env.win.__agAnnotatorBridge, undefined);
  assert.equal(env.win.__agentMarkSetUiTheme, undefined);
  assert.equal(env.win.__agentMarkCleanup, undefined);
  assert.equal(env.timers.size, 0);
});

test('overlay preserves pre-existing window.__agAnnotatorBridge on mount and cleanup, and detects language without agy-zh', () => {
  const { overlay } = buildArtifacts();
  const foreignBridge = { isPanelOpen: () => false, addExternalNote: () => false, version: 'legacy' };
  const env = createSandboxEnv({
    docLang: 'zh-CN',
    navLang: 'en-US',
    existingLegacyBridge: foreignBridge,
  });

  try {
    vm.runInNewContext(overlay, env.sandbox);
    assert.equal(env.win.__agentMarkGetState().effectiveLang, 'zh', 'reads document.documentElement.lang when no storage pref exists');
    assert.equal(env.win.__agAnnotatorBridge, foreignBridge, 'must NOT overwrite pre-existing __agAnnotatorBridge');
    assert.ok(env.win.__agentMarkBridge && env.win.__agentMarkBridge !== foreignBridge);
  } finally {
    env.win.__agentMarkCleanup?.();
    for (const id of env.timers) clearInterval(id);
  }

  assert.equal(env.win.__agAnnotatorBridge, foreignBridge, 'cleanup must NOT delete pre-existing foreign __agAnnotatorBridge');
  assert.equal(env.win.__agentMarkBridge, undefined);
});
