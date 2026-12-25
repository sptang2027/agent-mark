/**
 * macOS DeepSeek Harness Desktop (`/Applications/DeepSeek Harness.app`, Bundle ID `com.deepseek.dsh`)
 * bundle verification and DevToolsActivePort discovery.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDevToolsActivePort } from '../codex/app.mjs';

export const DSH_BUNDLE_ID = 'com.deepseek.dsh';
export const DSH_RELAUNCH_LOCK_FILE = 'agent-cdp-relaunch-dsh.lock';
export const DSH_DEVTOOLS_PORT_REL_PATH = path.join(
  'Library',
  'Application Support',
  '@deepseek-ai',
  'dsh-desktop',
  'DevToolsActivePort'
);

export function isDshAppBundle(bundlePath, deps = {}) {
  if (!bundlePath || typeof bundlePath !== 'string') return false;
  const existsSync = deps.existsSync || fs.existsSync;
  const readFileSync = deps.readFileSync || fs.readFileSync;
  const execFile = deps.execFileSync || execFileSync;

  try {
    if (!existsSync(bundlePath)) return false;
  } catch {
    return false;
  }

  const plistPath = path.join(bundlePath, 'Contents', 'Info.plist');
  try {
    if (!existsSync(plistPath)) return false;
  } catch {
    return false;
  }

  try {
    const raw = readFileSync(plistPath, 'utf8');
    if (/<key>\s*CFBundleIdentifier\s*<\/key>\s*<string>\s*com\.deepseek\.dsh\s*<\/string>/.test(raw)) {
      return true;
    }
  } catch {}

  try {
    const out = execFile('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', plistPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    });
    return String(out || '').trim() === DSH_BUNDLE_ID;
  } catch {
    return false;
  }
}

export function getDshDevToolsActivePortPath(homeDir = os.homedir()) {
  return path.join(homeDir, DSH_DEVTOOLS_PORT_REL_PATH);
}

export function readDshDevToolsActivePort(filePath = getDshDevToolsActivePortPath(), deps = {}) {
  const readFileSync = deps.readFileSync || fs.readFileSync;
  try {
    const raw = readFileSync(filePath, 'utf8');
    return parseDevToolsActivePort(raw);
  } catch {
    return null;
  }
}

export const APP_DSH = Object.freeze({
  id: 'dsh',
  name: 'DeepSeek Harness',
  bundleName: 'DeepSeek Harness.app',
  bundleId: DSH_BUNDLE_ID,
  exeRelPath: 'Contents/MacOS/DeepSeek Harness',
  lockFileName: DSH_RELAUNCH_LOCK_FILE,
  devToolsActivePortRelPath: DSH_DEVTOOLS_PORT_REL_PATH,
  verifyBundle: isDshAppBundle,
});
