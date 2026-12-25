/**
 * CDP Target allowlist, WebSocket URL validation, and injection payload wrapper
 * for Antigravity Desktop, Codex Desktop, and DeepSeek Harness Desktop.
 */
import { APP_CODEX, APP_DESKTOP, APP_DSH } from './apps.mjs';

export const IGNORED_TARGET_TYPES = new Set([
  'worker',
  'service_worker',
  'shared_worker',
  'background_page',
]);

export function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

export function validateCdpWsUrl(rawUrl, expectedPort, expectedPathPrefix = '/devtools/') {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'ws:') return null;
  if (u.username || u.password) return null;
  if (!isLoopbackHost(u.hostname)) return null;
  if (Number(u.port) !== Number(expectedPort)) return null;
  if (!u.pathname.startsWith(expectedPathPrefix)) return null;
  return u.toString();
}

export function isCodexAppOriginUrl(rawURL) {
  if (typeof rawURL !== 'string' || !rawURL) return false;
  let u;
  try {
    u = new URL(rawURL);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  return u.protocol === 'app:' && u.hostname === '-' && u.port === '';
}

export function isDshAppOriginUrl(rawURL) {
  if (typeof rawURL !== 'string' || !rawURL) return false;
  let u;
  try {
    u = new URL(rawURL);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  return u.protocol === 'dsh-app:' && u.hostname.toLowerCase() === 'app' && u.port === '';
}

export function isMainTargetUrl(rawURL, appCfg = APP_DESKTOP) {
  if (typeof rawURL !== 'string' || !rawURL || !appCfg) return false;
  if (appCfg.id === APP_CODEX.id) {
    return isCodexAppOriginUrl(rawURL);
  }
  if (appCfg.id === APP_DSH.id) {
    return isDshAppOriginUrl(rawURL);
  }
  if (appCfg.id !== APP_DESKTOP.id) return false;
  const lower = rawURL.toLowerCase();
  if (lower.startsWith('data:text/html')) return true;
  let u;
  try {
    u = new URL(rawURL);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  return (u.protocol === 'http:' || u.protocol === 'https:') && isLoopbackHost(u.hostname);
}

export function classifyTarget(target, appCfg = APP_DESKTOP) {
  if (!target || !target.id || IGNORED_TARGET_TYPES.has(target.type)) return null;
  if (target.type === 'page' && isMainTargetUrl(target.url, appCfg)) {
    return { kind: 'main' };
  }
  return null;
}

export function buildInjectionPayload(classification, baseSource, options = {}) {
  const { fingerprint, appId = options.appCfg?.id || APP_DESKTOP.id } = options;
  if (!classification || classification.kind !== 'main') return '';
  if (appId === APP_CODEX.id) {
    return [
      '(() => {',
      "  if (typeof window === 'undefined') return;",
      "  const loc = window.location || (typeof location !== 'undefined' ? location : null);",
      "  const proto = String((loc && loc.protocol) || '').toLowerCase();",
      "  const host = String((loc && loc.hostname) || '').toLowerCase();",
      "  const port = String((loc && loc.port) || '');",
      "  if (proto !== 'app:' || host !== '-' || port !== '') return;",
      `  window.__agentMarkRequestedFingerprint = ${JSON.stringify(fingerprint)};`,
      String(baseSource || ''),
      '})();',
    ].join('\n');
  }
  if (appId === APP_DSH.id) {
    return [
      '(() => {',
      "  if (typeof window === 'undefined') return;",
      "  const loc = window.location || (typeof location !== 'undefined' ? location : null);",
      "  const proto = String((loc && loc.protocol) || '').toLowerCase();",
      "  const host = String((loc && loc.hostname) || '').toLowerCase();",
      "  const port = String((loc && loc.port) || '');",
      "  if (proto !== 'dsh-app:' || host !== 'app' || port !== '') return;",
      `  window.__agentMarkRequestedFingerprint = ${JSON.stringify(fingerprint)};`,
      String(baseSource || ''),
      '})();',
    ].join('\n');
  }
  return [
    '(() => {',
    "  if (typeof window === 'undefined') return;",
    "  const loc = window.location || (typeof location !== 'undefined' ? location : null);",
    "  const proto = String((loc && loc.protocol) || '').toLowerCase();",
    "  const host = String((loc && loc.hostname) || '').toLowerCase();",
    "  const allowedProto = proto === 'file:' || proto === 'vscode-file:' || proto === 'vscode-webview:';",
    "  const allowedLoopback =",
    "    (proto === 'http:' || proto === 'https:') &&",
    "    (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]');",
    '  if (!allowedProto && !allowedLoopback) return;',
    `  window.__agentMarkRequestedFingerprint = ${JSON.stringify(fingerprint)};`,
    String(baseSource || ''),
    '})();',
  ].join('\n');
}
