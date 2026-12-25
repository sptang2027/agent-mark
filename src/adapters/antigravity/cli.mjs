/**
 * agent-mark unified CLI entry point for Antigravity Desktop, Codex Desktop, and DeepSeek Harness Desktop.
 * Flags:
 *   --watch   Keep running in event-driven daemon mode (LaunchAgent default)
 *   --status  Read-only status check across all supported desktop clients (never restarts apps)
 *   (none)    Single-pass inject into any running supported desktop client with CDP port
 */
import {
  SUPPORTED_APPS,
  findAppBundle,
  findMainProcess,
  hasDebugPortFlag,
} from './apps.mjs';
import {
  AgentMarkWatcher,
  injectAppOnce,
  isVerifiedAppProcess,
  probeAppCdpPort,
} from './cdp-daemon.mjs';

export function resolveBundleForApp(bundleInput, appCfg) {
  if (!bundleInput) return null;
  if (bundleInput.bundles && bundleInput.bundles[appCfg.id]) {
    return bundleInput.bundles[appCfg.id];
  }
  if (bundleInput[appCfg.id] && typeof bundleInput[appCfg.id].overlay === 'string') {
    return bundleInput[appCfg.id];
  }
  if (typeof bundleInput.overlay === 'string') {
    return bundleInput;
  }
  return null;
}

export async function collectMultiAppStatus(bundleInput, deps = {}) {
  const apps = deps.apps || SUPPORTED_APPS;
  const findBundle = deps.findBundle || findAppBundle;
  const findMain = deps.findMain || findMainProcess;
  const verifyProc = deps.verifyProc || isVerifiedAppProcess;
  const probePort = deps.probePort || probeAppCdpPort;

  const entries = [];
  for (const appCfg of apps) {
    const bundlePath = findBundle(appCfg);
    const rawProc = findMain(appCfg);
    const proc = rawProc && verifyProc(appCfg, rawProc) ? rawProc : null;
    const hasFlag = proc ? hasDebugPortFlag(proc) : false;
    const cdp = proc ? await probePort(proc.pid, appCfg) : null;
    const overlayBundle = resolveBundleForApp(bundleInput, appCfg);
    entries.push({
      app: appCfg,
      installed: bundlePath || null,
      proc,
      hasFlag,
      cdpPort: cdp ? cdp.port : null,
      fingerprint: overlayBundle?.fingerprint || null,
    });
  }
  return entries;
}

export function formatMultiAppStatusLines(entries) {
  const lines = ['=== agent-mark Status ==='];
  for (const entry of entries) {
    if (entry.fingerprint) {
      lines.push(`${entry.app.name} overlay fingerprint: ${entry.fingerprint}`);
    }
  }
  for (const entry of entries) {
    lines.push(
      `- ${entry.app.name}: installed=${entry.installed || 'no'} | running=${entry.proc ? `PID ${entry.proc.pid}` : 'no'} | debugFlag=${entry.hasFlag ? 'yes' : 'no'} | cdpPort=${entry.cdpPort ?? 'none'}`
    );
  }
  return lines;
}

export async function runCli(argv, bundleInput, deps = {}) {
  const apps = deps.apps || SUPPORTED_APPS;
  const log = deps.log || console.log;

  if (argv.includes('--status')) {
    const entries = await collectMultiAppStatus(bundleInput, { ...deps, apps });
    for (const line of formatMultiAppStatusLines(entries)) {
      log(line);
    }
    return entries;
  }

  if (argv.includes('--watch')) {
    const watchers = [];
    for (const appCfg of apps) {
      const appBundle = resolveBundleForApp(bundleInput, appCfg);
      if (!appBundle) continue;
      watchers.push(new AgentMarkWatcher(appBundle, appCfg));
    }
    const shutdown = () => {
      for (const w of watchers) w.stop();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    await Promise.all(watchers.map((w) => w.runLoop()));
    return;
  }

  const results = [];
  for (const appCfg of apps) {
    const appBundle = resolveBundleForApp(bundleInput, appCfg);
    if (!appBundle) continue;
    const res = await injectAppOnce(appBundle, appCfg);
    results.push(res);
    if (res.running && res.port) {
      log(`[agent-mark] ${appCfg.name}: injected into ${res.injected} target(s) on port ${res.port}.`);
    } else if (res.running) {
      log(
        `[agent-mark] ${appCfg.name} is running without --remote-debugging-port. Start the watcher with --watch.`
      );
    }
  }
  if (results.every((r) => !r.running)) {
    log('[agent-mark] No supported desktop app (Antigravity / Codex / DeepSeek Harness) is currently running.');
  }
  return results;
}
