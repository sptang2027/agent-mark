/**
 * macOS Codex Desktop (`/Applications/ChatGPT.app`, Bundle ID `com.openai.codex`)
 * bundle verification and DevToolsActivePort discovery.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CODEX_BUNDLE_ID = 'com.openai.codex';
export const CODEX_FRAMEWORK_REL_PATH = path.join('Contents', 'Frameworks', 'Codex Framework.framework');
export const CODEX_RELAUNCH_LOCK_FILE = 'agent-cdp-relaunch-codex.lock';
export const CODEX_DEVTOOLS_PORT_REL_PATH = path.join(
  'Library',
  'Application Support',
  'Codex',
  'DevToolsActivePort'
);

export function isCodexAppBundle(bundlePath, deps = {}) {
  if (!bundlePath || typeof bundlePath !== 'string') return false;
  const existsSync = deps.existsSync || fs.existsSync;
  const readFileSync = deps.readFileSync || fs.readFileSync;
  const execFile = deps.execFileSync || execFileSync;

  try {
    if (!existsSync(bundlePath)) return false;
  } catch {
    return false;
  }

  try {
    if (existsSync(path.join(bundlePath, CODEX_FRAMEWORK_REL_PATH))) {
      return true;
    }
  } catch {}

  const plistPath = path.join(bundlePath, 'Contents', 'Info.plist');
  try {
    if (!existsSync(plistPath)) return false;
  } catch {
    return false;
  }

  try {
    const raw = readFileSync(plistPath, 'utf8');
    if (/<key>\s*CFBundleIdentifier\s*<\/key>\s*<string>\s*com\.openai\.codex\s*<\/string>/.test(raw)) {
      return true;
    }
  } catch {}

  try {
    const out = execFile('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', plistPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    });
    return String(out || '').trim() === CODEX_BUNDLE_ID;
  } catch {
    return false;
  }
}

export function getCodexDevToolsActivePortPath(homeDir = os.homedir()) {
  return path.join(homeDir, CODEX_DEVTOOLS_PORT_REL_PATH);
}

export function parseDevToolsActivePort(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) return null;
  const lines = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return null;
  if (!/^\d+$/.test(lines[0])) return null;
  const port = Number(lines[0]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  let wsPath = null;
  if (lines[1] && /^\/devtools\/browser\/[^\s]+$/.test(lines[1])) {
    wsPath = lines[1];
  }
  return { port, wsPath };
}

export function readCodexDevToolsActivePort(filePath = getCodexDevToolsActivePortPath(), deps = {}) {
  const readFileSync = deps.readFileSync || fs.readFileSync;
  try {
    const raw = readFileSync(filePath, 'utf8');
    return parseDevToolsActivePort(raw);
  } catch {
    return null;
  }
}

export const APP_CODEX = Object.freeze({
  id: 'codex',
  name: 'Codex',
  bundleName: 'ChatGPT.app',
  bundleId: CODEX_BUNDLE_ID,
  exeRelPath: 'Contents/MacOS/ChatGPT',
  lockFileName: CODEX_RELAUNCH_LOCK_FILE,
  devToolsActivePortRelPath: CODEX_DEVTOOLS_PORT_REL_PATH,
  verifyBundle: isCodexAppBundle,
});
