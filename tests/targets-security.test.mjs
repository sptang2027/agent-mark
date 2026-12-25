import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  APP_DESKTOP,
  findMainProcess,
  hasDebugPortFlag,
  isPidDescendantOf,
  parseListeningPorts,
  parsePsOutput,
} from '../src/adapters/antigravity/apps.mjs';
import {
  AgentMarkWatcher,
  classifyTrustedTarget,
  isTrustedDesktopUiOrigin,
  relaunchAppWithDebugPort,
} from '../src/adapters/antigravity/cdp-daemon.mjs';
import {
  acquireRelaunchLock,
  DEFAULT_RELAUNCH_LOCK_TTL_MS,
  getRelaunchLockPath,
  releaseRelaunchLock,
} from '../src/adapters/antigravity/relaunch-lock.mjs';
import {
  buildInjectionPayload,
  classifyTarget,
  isMainTargetUrl,
  validateCdpWsUrl,
} from '../src/adapters/antigravity/targets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('validateCdpWsUrl enforces loopback, matching port, ws protocol, and path prefix', () => {
  assert.equal(
    validateCdpWsUrl('ws://127.0.0.1:9222/devtools/page/ABC', 9222, '/devtools/page/'),
    'ws://127.0.0.1:9222/devtools/page/ABC'
  );
  assert.equal(validateCdpWsUrl('ws://evil.com:9222/devtools/page/ABC', 9222, '/devtools/page/'), null);
  assert.equal(validateCdpWsUrl('ws://127.0.0.1:9999/devtools/page/ABC', 9222, '/devtools/page/'), null);
  assert.equal(validateCdpWsUrl('wss://127.0.0.1:9222/devtools/page/ABC', 9222, '/devtools/page/'), null);
  assert.equal(validateCdpWsUrl('ws://user:pass@127.0.0.1:9222/devtools/page/ABC', 9222, '/devtools/page/'), null);
  assert.equal(validateCdpWsUrl('ws://127.0.0.1:9222/other/ABC', 9222, '/devtools/page/'), null);
});

test('classifyTarget only accepts Antigravity Desktop main pages', () => {
  assert.equal(isMainTargetUrl('data:text/html,<title>Antigravity</title>', APP_DESKTOP), true);
  assert.equal(isMainTargetUrl('http://127.0.0.1:54321/c/conv-1', APP_DESKTOP), true);
  assert.equal(isMainTargetUrl('https://localhost:54321/', APP_DESKTOP), true);
  assert.equal(isMainTargetUrl('https://example.com/', APP_DESKTOP), false);
  assert.equal(isMainTargetUrl('http://user@127.0.0.1:54321/', APP_DESKTOP), false);

  assert.deepEqual(
    classifyTarget({ id: 't1', type: 'page', url: 'http://127.0.0.1:54321/c/1' }, APP_DESKTOP),
    { kind: 'main' }
  );
  assert.equal(
    classifyTarget({ id: 't2', type: 'iframe', url: 'http://127.0.0.1:54321/' }, APP_DESKTOP),
    null
  );
  assert.equal(
    classifyTarget({ id: 't3', type: 'service_worker', url: 'http://127.0.0.1:54321/sw.js' }, APP_DESKTOP),
    null
  );
});

test('buildInjectionPayload sets isolated agent-mark fingerprint global', () => {
  const payload = buildInjectionPayload({ kind: 'main' }, 'console.log(1);', { fingerprint: 'am-ag-0123456789ab' });
  assert.match(payload, /window\.__agentMarkRequestedFingerprint = "am-ag-0123456789ab";/);
  assert.ok(!payload.includes('__agZh'));
  assert.ok(!payload.includes('__agentFinder'));
});

test('findMainProcess ignores helper, agent-mark, agent-finder, and agy-plus processes', () => {
  const table = parsePsOutput([
    '100 1 /Applications/Antigravity.app/Contents/MacOS/Antigravity --remote-debugging-port=0',
    '101 100 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper.app/Contents/MacOS/Antigravity Helper --type=renderer',
    '102 1 node /Users/test/agent-mark/mac/bin/agent-mark.js --watch /Applications/Antigravity.app/Contents/MacOS/Antigravity',
    '103 1 node /Users/test/agent-finder/mac/bin/agent-finder.js --watch',
    '104 1 node /Users/test/agy-plus/mac/bin/antigravity-zh-patch.js --watch',
  ].join('\n'));
  const main = findMainProcess(APP_DESKTOP, table);
  assert.equal(main?.pid, 100);
  assert.equal(hasDebugPortFlag(main), true);
  assert.equal(isPidDescendantOf(101, 100, table), true);
  assert.equal(isPidDescendantOf(102, 100, table), false);
});

test('parseListeningPorts extracts loopback IPv4 and IPv6 ports', () => {
  const ports = parseListeningPorts([
    'Antigravi 100 tang 22u IPv4 0x0 0t0 TCP 127.0.0.1:51234 (LISTEN)',
    'Antigravi 100 tang 23u IPv6 0x0 0t0 TCP [::1]:51235 (LISTEN)',
    'Antigravi 100 tang 24u IPv4 0x0 0t0 TCP 0.0.0.0:9999 (LISTEN)',
  ].join('\n'));
  assert.deepEqual(ports, [51234, 51235]);
});

test('isTrustedDesktopUiOrigin verifies process ownership of loopback UI port', () => {
  const processTable = [
    { pid: 500, ppid: 1, command: '/Applications/Antigravity.app/Contents/MacOS/Antigravity' },
    { pid: 501, ppid: 500, command: 'agy server' },
    { pid: 999, ppid: 1, command: 'other-local-app' },
  ];
  assert.equal(
    isTrustedDesktopUiOrigin('http://127.0.0.1:5555/c/abc', 500, { listeningPids: [501], processTable }),
    true
  );
  assert.equal(
    isTrustedDesktopUiOrigin('http://127.0.0.1:5555/c/abc', 500, { listeningPids: [999], processTable }),
    false
  );
  assert.equal(
    isTrustedDesktopUiOrigin('https://evil.example/c/abc', 500, { listeningPids: [501], processTable }),
    false
  );
});

test('page target injection filtering enforces isTrustedDesktopUiOrigin and blocks preview local ports', async () => {
  const processTable = [
    { pid: 500, ppid: 1, command: '/Applications/Antigravity.app/Contents/MacOS/Antigravity' },
    { pid: 501, ppid: 500, command: 'agy server' },
    { pid: 999, ppid: 1, command: 'node vite-dev-server --port 3000' },
  ];
  const desktopTarget = { id: 'page-agy', type: 'page', url: 'http://127.0.0.1:5555/c/abc' };
  const previewTarget = { id: 'page-preview', type: 'page', url: 'http://127.0.0.1:3000/preview' };
  const splashTarget = { id: 'page-splash', type: 'page', url: 'data:text/html,<title>Antigravity</title>' };

  assert.deepEqual(
    classifyTrustedTarget(desktopTarget, APP_DESKTOP, 500, { listeningPids: [501], processTable }),
    { kind: 'main' }
  );
  assert.equal(
    classifyTrustedTarget(previewTarget, APP_DESKTOP, 500, { listeningPids: [999], processTable }),
    null
  );
  assert.equal(
    classifyTrustedTarget(splashTarget, APP_DESKTOP, 500, { listeningPids: [501], processTable }),
    null
  );

  const injectedIds = [];
  const watcher = new AgentMarkWatcher(
    { overlay: '', fingerprint: 'am-ag-test00000001' },
    APP_DESKTOP,
    {
      injectTarget: async (target) => {
        injectedIds.push(target.id);
        return { ok: true, alreadyInjected: false };
      },
    }
  );
  watcher.activePid = 500;
  watcher.activePort = 9222;

  await watcher.handleTarget(previewTarget, { listeningPids: [999], processTable });
  await watcher.handleTarget(splashTarget, { listeningPids: [501], processTable });
  await watcher.handleTarget(desktopTarget, { listeningPids: [501], processTable });

  assert.deepEqual(injectedIds, ['page-agy']);
});

test('relaunch-lock provides mutual exclusion, 45s TTL, serialized .reap reclaim, and shared desktop lock path', (t) => {
  assert.ok(DEFAULT_RELAUNCH_LOCK_TTL_MS >= 45000);
  assert.equal(path.basename(getRelaunchLockPath('desktop')), 'antigravity-cdp-relaunch-desktop.lock');
  assert.notEqual(getRelaunchLockPath('desktop'), getRelaunchLockPath('ide'));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-lock-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lockPath = path.join(dir, 'relaunch.lock');

  const first = acquireRelaunchLock(lockPath, DEFAULT_RELAUNCH_LOCK_TTL_MS, { pid: process.pid, now: 1000 });
  assert.equal(first.acquired, true);

  const blocked = acquireRelaunchLock(lockPath, DEFAULT_RELAUNCH_LOCK_TTL_MS, { pid: process.pid, now: 26000 });
  assert.equal(blocked.acquired, false);

  const skewBlocked = acquireRelaunchLock(lockPath, DEFAULT_RELAUNCH_LOCK_TTL_MS, { pid: process.pid, now: 500 });
  assert.equal(skewBlocked.acquired, false);

  const reaperDir = `${lockPath}.reap`;
  fs.mkdirSync(reaperDir);
  const raceBlocked = acquireRelaunchLock(lockPath, 10000, { pid: process.pid, now: 20000 });
  assert.equal(raceBlocked.acquired, false);
  fs.rmdirSync(reaperDir);

  const recoveredTtl = acquireRelaunchLock(lockPath, 10000, { pid: process.pid, now: 20000 });
  assert.equal(recoveredTtl.acquired, true);

  assert.equal(releaseRelaunchLock(first), false);
  assert.equal(fs.existsSync(lockPath), true);
  assert.equal(releaseRelaunchLock(recoveredTtl), true);
  assert.equal(fs.existsSync(lockPath), false);

  fs.writeFileSync(lockPath, JSON.stringify({ pid: 99999999, ts: 20000 }), 'utf8');
  const recoveredDead = acquireRelaunchLock(lockPath, DEFAULT_RELAUNCH_LOCK_TTL_MS, { pid: process.pid, now: 21000 });
  assert.equal(recoveredDead.acquired, true);
  assert.equal(releaseRelaunchLock(recoveredDead), true);
});

test('findMainProcess strictly requires executable path and rejects lldb/vim/wrapper processes', () => {
  const spoofedTable = parsePsOutput([
    '201 1 lldb /Applications/Antigravity.app/Contents/MacOS/Antigravity',
    '202 1 /usr/bin/lldb /Applications/Antigravity.app/Contents/MacOS/Antigravity',
    '203 1 /usr/bin/lldb Applications/Antigravity.app/Contents/MacOS/Antigravity',
    '204 1 vim /Applications/Antigravity.app/Contents/MacOS/Antigravity',
    '205 1 /usr/bin/vim -R /Applications/Antigravity.app/Contents/MacOS/Antigravity',
    '206 1 /usr/bin/vim ./Applications/Antigravity.app/Contents/MacOS/Antigravity',
    '207 1 /Applications/Antigravity.app/Contents/MacOS/AntigravityHelper',
    '208 1 /Applications/Antigravity.app/Contents/MacOS/Antigravity --type=renderer',
  ].join('\n'));
  assert.equal(findMainProcess(APP_DESKTOP, spoofedTable), null);

  const realWithSpacePath = parsePsOutput(
    '301 1 /Users/John Doe/Applications/Antigravity.app/Contents/MacOS/Antigravity --remote-debugging-port=0'
  );
  assert.equal(findMainProcess(APP_DESKTOP, realWithSpacePath)?.pid, 301);
});

test('relaunchAppWithDebugPort aborts without SIGTERM when graceful quit fails or times out', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-relaunch-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const daemonSource = fs.readFileSync(path.join(ROOT, 'src', 'adapters', 'antigravity', 'cdp-daemon.mjs'), 'utf8');
  assert.ok(!daemonSource.includes("'-TERM'"), 'cdp-daemon.mjs must never invoke kill -TERM');

  // Case 1: osascript graceful quit fails
  {
    const lockPath = path.join(dir, 'case1.lock');
    const execCalls = [];
    const spawnCalls = [];
    const logs = [];
    const res = await relaunchAppWithDebugPort(APP_DESKTOP, 4321, {
      findBundle: () => '/Applications/Antigravity.app',
      lockPath,
      findMain: () => ({ pid: 4321, ppid: 1, command: '/Applications/Antigravity.app/Contents/MacOS/Antigravity' }),
      execFile: (cmd, args) => {
        execCalls.push({ cmd, args });
        throw new Error('osascript timeout');
      },
      waitExit: async () => {
        throw new Error('waitExit should not run after osascript failure');
      },
      spawnProc: (...args) => {
        spawnCalls.push(args);
        return { unref() {} };
      },
      logError: (msg) => logs.push(msg),
    });
    assert.equal(res, false);
    assert.equal(execCalls.length, 1);
    assert.equal(execCalls[0].cmd, '/usr/bin/osascript');
    assert.equal(spawnCalls.length, 0);
    assert.equal(fs.existsSync(lockPath), false, 'relaunch lock must be released on failure');
    assert.ok(logs.some((l) => l.includes('Graceful quit failed')));
  }

  // Case 2: osascript returns, but process does not exit within grace window
  {
    const lockPath = path.join(dir, 'case2.lock');
    const execCalls = [];
    const spawnCalls = [];
    const logs = [];
    const res = await relaunchAppWithDebugPort(APP_DESKTOP, 4322, {
      findBundle: () => '/Applications/Antigravity.app',
      lockPath,
      findMain: () => ({ pid: 4322, ppid: 1, command: '/Applications/Antigravity.app/Contents/MacOS/Antigravity' }),
      execFile: (cmd, args) => {
        execCalls.push({ cmd, args });
      },
      waitExit: async () => false,
      spawnProc: (...args) => {
        spawnCalls.push(args);
        return { unref() {} };
      },
      logError: (msg) => logs.push(msg),
    });
    assert.equal(res, false);
    assert.equal(execCalls.length, 1);
    assert.ok(execCalls.every((c) => c.cmd !== '/bin/kill'), 'must not send SIGTERM on timeout');
    assert.equal(spawnCalls.length, 0);
    assert.equal(fs.existsSync(lockPath), false, 'relaunch lock must be released on timeout');
    assert.ok(logs.some((l) => l.includes('without sending SIGTERM')));
  }

  // Case 3: graceful exit succeeds -> spawns open with --remote-debugging-port=0
  {
    const lockPath = path.join(dir, 'case3.lock');
    const spawnCalls = [];
    let unrefCalled = false;
    const res = await relaunchAppWithDebugPort(APP_DESKTOP, 4323, {
      findBundle: () => '/Applications/Antigravity.app',
      lockPath,
      findMain: () => ({ pid: 4323, ppid: 1, command: '/Applications/Antigravity.app/Contents/MacOS/Antigravity' }),
      execFile: () => {},
      waitExit: async () => true,
      spawnProc: (cmd, args) => {
        spawnCalls.push({ cmd, args });
        return {
          unref() {
            unrefCalled = true;
          },
        };
      },
      logError: () => {},
    });
    assert.equal(res, true);
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].cmd, '/usr/bin/open');
    assert.deepEqual(spawnCalls[0].args, ['-a', '/Applications/Antigravity.app', '--args', '--remote-debugging-port=0']);
    assert.equal(unrefCalled, true);
    assert.equal(fs.existsSync(lockPath), false);
  }
});

test('buildInjectionPayload runtime origin guard blocks external sites and allows local/loopback origins', () => {
  const payload = buildInjectionPayload(
    { kind: 'main' },
    'window.__agentMarkInstalled = true; window.__agentMarkSentinel = "ran";',
    { fingerprint: 'am-ag-guard0000001' }
  );

  const runAt = (locationObj) => {
    const win = { location: locationObj };
    win.window = win;
    const sandbox = { window: win, location: locationObj };
    vm.runInNewContext(payload, sandbox);
    return win;
  };

  const blockedLocations = [
    { protocol: 'https:', hostname: 'example.com' },
    { protocol: 'http:', hostname: '127.0.0.1.evil.com' },
    { protocol: 'https:', hostname: 'localhost.evil.com' },
    { protocol: 'about:', hostname: '' },
    { protocol: 'data:', hostname: '' },
  ];
  for (const loc of blockedLocations) {
    const win = runAt(loc);
    const leakedGlobals = Object.keys(win).filter((k) => k.startsWith('__agentMark'));
    assert.deepEqual(leakedGlobals, [], `must not expose __agentMark* on ${loc.protocol}//${loc.hostname}`);
  }

  const allowedLocations = [
    { protocol: 'file:', hostname: '' },
    { protocol: 'vscode-file:', hostname: 'vscode-app' },
    { protocol: 'vscode-webview:', hostname: 'webview-1' },
    { protocol: 'http:', hostname: '127.0.0.1' },
    { protocol: 'https:', hostname: 'localhost' },
    { protocol: 'http:', hostname: '[::1]' },
    { protocol: 'http:', hostname: '::1' },
  ];
  for (const loc of allowedLocations) {
    const win = runAt(loc);
    assert.equal(win.__agentMarkRequestedFingerprint, 'am-ag-guard0000001');
    assert.equal(win.__agentMarkInstalled, true);
    assert.equal(win.__agentMarkSentinel, 'ran');
  }
});

test('mac/install.sh renders plist safely with Node replaceAll when paths contain & and |', (t) => {
  const installSh = fs.readFileSync(path.join(ROOT, 'mac', 'install.sh'), 'utf8');
  assert.ok(!/^\s*sed\b/m.test(installSh), 'mac/install.sh must not use sed to render plist');
  assert.ok(installSh.includes('replaceAll'), 'mac/install.sh must use Node replaceAll');

  const match = installSh.match(/"\$NODE_BIN"\s+-e\s+'([\s\S]*?)'\s+"\$SRC_PLIST"\s+"\$DEST_PLIST"/);
  assert.ok(match, 'mac/install.sh must contain inline Node plist renderer');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'am-plist-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const srcPlist = path.join(ROOT, 'mac', 'launchagents', 'com.sptang.agent-mark.plist');
  const destPlist = path.join(dir, 'com.sptang.agent-mark.plist');
  const nodeBin = '/opt/homebrew/bin/node';
  const trickyRepo = '/Users/test/R&D|box#1/$&/agent-mark';
  const scriptPath = `${trickyRepo}/mac/bin/agent-mark.js`;
  const logDir = `${trickyRepo}/mac/logs`;

  execFileSync(process.execPath, ['-e', match[1], srcPlist, destPlist, nodeBin, scriptPath, logDir], {
    stdio: 'pipe',
  });

  execFileSync('/usr/bin/plutil', ['-lint', destPlist], { stdio: 'pipe' });
  const parsed = JSON.parse(
    execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', destPlist], { encoding: 'utf8' })
  );

  assert.deepEqual(parsed.ProgramArguments, [nodeBin, scriptPath, '--watch']);
  assert.equal(parsed.StandardOutPath, `${logDir}/agent-mark.out.log`);
  assert.equal(parsed.StandardErrorPath, `${logDir}/agent-mark.err.log`);
});
