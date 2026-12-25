/**
 * macOS desktop client (Antigravity + Codex + DeepSeek Harness) process discovery and loopback port ownership checks.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  APP_CODEX,
  getCodexDevToolsActivePortPath,
  isCodexAppBundle,
  parseDevToolsActivePort,
  readCodexDevToolsActivePort,
} from '../codex/app.mjs';
import {
  APP_DSH,
  getDshDevToolsActivePortPath,
  isDshAppBundle,
  readDshDevToolsActivePort,
} from '../dsh/app.mjs';

export {
  APP_CODEX,
  APP_DSH,
  getCodexDevToolsActivePortPath,
  getDshDevToolsActivePortPath,
  isCodexAppBundle,
  isDshAppBundle,
  parseDevToolsActivePort,
  readCodexDevToolsActivePort,
  readDshDevToolsActivePort,
};

export const APP_DESKTOP = Object.freeze({
  id: 'desktop',
  name: 'Antigravity',
  bundleName: 'Antigravity.app',
  bundleId: 'com.google.antigravity',
  exeRelPath: 'Contents/MacOS/Antigravity',
});

export const SUPPORTED_APPS = Object.freeze([APP_DESKTOP, APP_CODEX, APP_DSH]);

export function findAppBundle(appCfg = APP_DESKTOP, envOverride = null) {
  const verify = typeof appCfg?.verifyBundle === 'function' ? appCfg.verifyBundle : null;
  const isValidBundle = (candidate) => {
    try {
      if (!candidate || !fs.existsSync(candidate)) return false;
      return verify ? Boolean(verify(candidate)) : true;
    } catch {
      return false;
    }
  };
  if (envOverride && isValidBundle(envOverride)) return envOverride;
  const candidates = [
    path.join('/Applications', appCfg.bundleName),
    path.join(os.homedir(), 'Applications', appCfg.bundleName),
  ];
  for (const c of candidates) {
    if (isValidBundle(c)) return c;
  }
  return null;
}

export function extractAppBundlePath(command, appCfg = APP_DESKTOP) {
  const trimmed = String(command || '').trimStart();
  const exeMarker = `/${appCfg.bundleName}/${appCfg.exeRelPath}`;
  const exeIdx = trimmed.indexOf(exeMarker);
  if (exeIdx < 0) return null;
  return trimmed.slice(0, exeIdx + 1 + appCfg.bundleName.length);
}

export function parsePsOutput(psOutput) {
  const list = [];
  for (const raw of String(psOutput || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(\d+)\s+(\d+)\s+([\s\S]+)$/);
    if (!m) continue;
    list.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      command: m[3],
    });
  }
  return list;
}

export function readProcessTable() {
  try {
    const out = execFileSync('/bin/ps', ['-eo', 'pid,ppid,command'], { encoding: 'utf8' });
    return parsePsOutput(out);
  } catch {
    return [];
  }
}

export function findMainProcess(appCfg = APP_DESKTOP, processTable = null) {
  const table = processTable ?? readProcessTable();
  const exeMarker = `/${appCfg.bundleName}/${appCfg.exeRelPath}`;
  for (const proc of table) {
    const trimmed = String(proc.command || '').trimStart();
    const exeIdx = trimmed.indexOf(exeMarker);
    if (exeIdx < 0) continue;
    const afterExe = trimmed.slice(exeIdx + exeMarker.length);
    if (afterExe.length > 0 && !/^\s/.test(afterExe)) continue;
    const prefix = trimmed.slice(0, exeIdx);
    if (prefix && !prefix.startsWith('/')) continue;
    if (/\s/.test(prefix)) {
      if (/\s+(?:\/|\.{1,2}\/|~\/)/.test(prefix)) continue;
      if (/^\/(?:s?bin|usr\/(?:local\/)?s?bin|opt\/homebrew\/s?bin)\b/i.test(prefix)) continue;
      if (/\s-[a-zA-Z0-9-]/.test(prefix)) continue;
      if (
        /\b(?:node|zsh|bash|sh|python\d*|osascript|lldb|gdb|vim|nvim|vi|nano|emacs|open|sudo|env|deepseek-harness-sdk-runtime)\b/i.test(
          prefix
        )
      ) {
        continue;
      }
    }
    if (!trimmed.includes('Helper') && !trimmed.includes('--type=') && !trimmed.includes('deepseek-harness-sdk-runtime')) {
      return proc;
    }
  }
  return null;
}

export function hasDebugPortFlag(proc) {
  if (!proc || !proc.command) return false;
  return proc.command.includes('--remote-debugging-port');
}

export function parseListeningPorts(lsofOutput) {
  const ports = new Set();
  for (const m of String(lsofOutput || '').matchAll(/(?:127\.0\.0\.1|\[::1\]):(\d+)\s+\(LISTEN\)/g)) {
    const p = Number(m[1]);
    if (p > 0 && p <= 65535) ports.add(p);
  }
  return Array.from(ports);
}

export function listProcessListeningPorts(pid) {
  if (!pid) return [];
  try {
    const out = execFileSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN'], {
      encoding: 'utf8',
    });
    return parseListeningPorts(out);
  } catch {
    return [];
  }
}

export function findPidsListeningOnPort(port) {
  if (!port || port <= 0 || port > 65535) return [];
  try {
    const out = execFileSync('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], {
      encoding: 'utf8',
    });
    const pids = [];
    for (const line of out.split('\n')) {
      if (line.startsWith('p')) {
        const pid = Number(line.slice(1));
        if (pid > 0) pids.push(pid);
      }
    }
    return pids;
  } catch {
    return [];
  }
}

export function isPidDescendantOf(childPid, ancestorPid, processTable = null) {
  if (!childPid || !ancestorPid) return false;
  if (childPid === ancestorPid) return true;
  const table = processTable ?? readProcessTable();
  const byPid = new Map(table.map((p) => [p.pid, p]));
  const visited = new Set();
  let cur = childPid;
  for (let depth = 0; depth < 32 && cur > 0 && !visited.has(cur); depth += 1) {
    if (cur === ancestorPid) return true;
    visited.add(cur);
    const info = byPid.get(cur);
    if (!info) break;
    cur = info.ppid;
  }
  return false;
}
