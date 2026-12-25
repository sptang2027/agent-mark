/**
 * agent-mark · Antigravity Desktop standalone browser overlay entry.
 * Uses strictly isolated `window.__agentMark*` globals so it coexists cleanly
 * with AGY Plus (`window.__agZh*` / `window.__agHud*`) and agent-finder
 * (`window.__agentFinder*`).
 *
 * Built into `mac/bin/overlay.generated.mjs` by `tools/build.mjs`.
 */
(() => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const FINGERPRINT = window.__agentMarkRequestedFingerprint || '__BUILD_FINGERPRINT__';
  if (
    window.__agentMarkInstalled === true &&
    window.__agentMarkDocument === document &&
    window.__agentMarkFingerprint === FINGERPRINT
  ) {
    return;
  }

  if (typeof window.__agentMarkCleanup === 'function') {
    try {
      window.__agentMarkCleanup();
    } catch {}
  }

  window.__agentMarkInstalled = true;
  window.__agentMarkDocument = document;
  window.__agentMarkFingerprint = FINGERPRINT;

  /* __ANNOTATOR_CORE_BODY__ */

  /* __ANNOTATOR_UI_BODY__ */

  const STORAGE_KEYS = {
    uiTheme: 'agentMarkUiThemeV1',
    legacyUiTheme: 'agZhUiThemeV1',
    lang: 'agentMarkLang',
    legacyLang: 'agZhLang',
    enabled: 'agentMarkEnabled',
    legacyEnabled: 'agZhAnnotatorEnabled',
  };
  const VALID_THEMES = new Set(['apollo', 'mint', 'sky', 'glass']);

  function loadPref(key) {
    try {
      return window.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  function savePref(key, value) {
    try {
      window.localStorage?.setItem(key, value);
    } catch {}
  }

  function normalizeTheme(raw) {
    const t = String(raw || '').trim().toLowerCase();
    return VALID_THEMES.has(t) ? t : 'sky';
  }

  function normalizeLangMode(raw) {
    const v = String(raw || '').trim().toLowerCase();
    if (v === 'zh' || v === 'en') return v;
    return 'auto';
  }

  function resolveInitialTheme() {
    const own = loadPref(STORAGE_KEYS.uiTheme);
    if (own) return normalizeTheme(own);
    const legacy = loadPref(STORAGE_KEYS.legacyUiTheme);
    if (legacy) return normalizeTheme(legacy);
    return 'sky';
  }

  function resolveInitialEnabled() {
    const own = loadPref(STORAGE_KEYS.enabled);
    if (own !== null) return own !== '0';
    const legacy = loadPref(STORAGE_KEYS.legacyEnabled);
    if (legacy !== null) return legacy !== '0';
    return true;
  }

  function resolveEffectiveLang(mode) {
    if (mode === 'zh' || mode === 'en') return mode;
    const legacy = loadPref(STORAGE_KEYS.legacyLang);
    if (legacy === 'zh' || legacy === 'en') return legacy;
    try {
      const docLang = String(document.documentElement?.lang || '').toLowerCase();
      if (docLang.startsWith('zh')) return 'zh';
      if (docLang.startsWith('en')) return 'en';
    } catch {}
    try {
      const navLang = String(window.navigator?.language || '').toLowerCase();
      return navLang.startsWith('zh') ? 'zh' : 'en';
    } catch {
      return 'en';
    }
  }

  function parseCssColorLuma(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const m = raw.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    const alpha = m[4] !== undefined ? Number(m[4]) : 1;
    if (alpha < 0.2) return null;
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function detectDarkTheme() {
    try {
      const root = document.documentElement;
      if (root?.classList?.contains?.('dark')) return true;
      const body = document.body;
      if (body?.classList?.contains?.('dark')) return true;
      const themeAttr = String(root?.getAttribute?.('data-theme') || body?.getAttribute?.('data-theme') || '').toLowerCase();
      if (themeAttr === 'dark') return true;
      if (themeAttr === 'light') return false;
      if (typeof window.getComputedStyle === 'function') {
        for (const el of [body, root]) {
          if (!el) continue;
          const luma = parseCssColorLuma(window.getComputedStyle(el)?.backgroundColor);
          if (luma !== null) return luma < 128;
        }
      }
      return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)')?.matches);
    } catch {
      return false;
    }
  }

  function resolveConversationId() {
    try {
      const view = document.querySelector?.('[data-testid="conversation-view"][data-cascade-id]');
      const cid = view?.getAttribute?.('data-cascade-id')?.trim();
      if (cid && /^[A-Za-z0-9_-]{1,128}$/.test(cid)) return cid;
    } catch {}
    try {
      const m = String(window.location?.pathname || '').match(/\/c\/([A-Za-z0-9_-]{1,128})(?:\/|$)/);
      if (m) return m[1];
    } catch {}
    return '__default__';
  }

  let enabled = resolveInitialEnabled();
  let langMode = normalizeLangMode(loadPref(STORAGE_KEYS.lang));
  let uiTheme = resolveInitialTheme();
  let controller = null;
  let observer = null;
  let maintenanceTimer = null;
  let bridge = null;
  let registeredLegacyBridgeAlias = false;

  function setEnabled(next, persist = true) {
    enabled = Boolean(next);
    if (persist) savePref(STORAGE_KEYS.enabled, enabled ? '1' : '0');
    controller?.setEnabled?.(enabled);
  }

  function setLangMode(next, persist = true) {
    langMode = normalizeLangMode(next);
    if (persist) savePref(STORAGE_KEYS.lang, langMode);
    controller?.setLang?.(resolveEffectiveLang(langMode));
  }

  function setUiTheme(next, persist = true) {
    uiTheme = normalizeTheme(next);
    if (persist) savePref(STORAGE_KEYS.uiTheme, uiTheme);
    controller?.setUiTheme?.(uiTheme, false);
  }

  function onStorageSync(e) {
    if (!e || !e.key) return;
    if (e.key === STORAGE_KEYS.enabled) {
      const next = e.newValue !== '0';
      if (next !== enabled) setEnabled(next, false);
    } else if (e.key === STORAGE_KEYS.uiTheme) {
      const next = normalizeTheme(e.newValue);
      if (next !== uiTheme) setUiTheme(next, false);
    } else if (e.key === STORAGE_KEYS.legacyUiTheme && !loadPref(STORAGE_KEYS.uiTheme)) {
      const next = normalizeTheme(e.newValue);
      if (next !== uiTheme) setUiTheme(next, false);
    } else if (e.key === STORAGE_KEYS.lang) {
      const next = normalizeLangMode(e.newValue);
      if (next !== langMode) setLangMode(next, false);
    } else if (e.key === STORAGE_KEYS.legacyLang && langMode === 'auto') {
      controller?.setLang?.(resolveEffectiveLang('auto'));
    }
  }

  function start() {
    if (typeof createDesktopAnnotatorController === 'function') {
      controller = createDesktopAnnotatorController({
        detectDarkTheme,
        getLang: () => resolveEffectiveLang(langMode),
        getUiTheme: () => uiTheme,
        onUiThemeChange: (next) => setUiTheme(next, true),
        isEnabled: enabled,
        adapter: {
          name: 'antigravity',
          selectors: DEFAULT_ANTIGRAVITY_ADAPTER_SELECTORS,
          extractConversationId: resolveConversationId,
        },
      });
      controller.start();
    }

    bridge = {
      isPanelOpen: () => Boolean(controller?.isPanelOpen?.()),
      addExternalNote: (payload) => Boolean(controller?.addExternalNote?.(payload)),
      getUiTheme: () => uiTheme,
      getLang: () => resolveEffectiveLang(langMode),
      setUiTheme: (theme) => setUiTheme(theme, true),
      version: '1',
    };
    window.__agentMarkBridge = bridge;
    if (!window.__agAnnotatorBridge) {
      window.__agAnnotatorBridge = bridge;
      registeredLegacyBridgeAlias = true;
    }

    window.__agentMarkSetEnabled = (next) => setEnabled(next, true);
    window.__agentMarkSetUiTheme = (next) => setUiTheme(next, true);
    window.__agentMarkSetLang = (next) => setLangMode(next, true);
    window.__agentMarkGetState = () => ({
      enabled,
      langMode,
      effectiveLang: resolveEffectiveLang(langMode),
      uiTheme,
      fingerprint: FINGERPRINT,
      conversationId: resolveConversationId(),
    });

    if (typeof MutationObserver === 'function' && document.documentElement) {
      observer = new MutationObserver((mutations) => {
        controller?.onDomMutations?.(mutations);
      });
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
    }

    maintenanceTimer = setInterval(() => {
      try {
        controller?.syncTheme?.();
        if (langMode === 'auto') {
          controller?.setLang?.(resolveEffectiveLang('auto'));
        }
      } catch {}
    }, 2500);

    window.addEventListener?.('storage', onStorageSync);
  }

  window.__agentMarkCleanup = () => {
    try {
      observer?.disconnect?.();
    } catch {}
    observer = null;
    if (maintenanceTimer) {
      clearInterval(maintenanceTimer);
      maintenanceTimer = null;
    }
    try {
      window.removeEventListener?.('DOMContentLoaded', start);
      window.removeEventListener?.('storage', onStorageSync);
      controller?.cleanup?.();
    } catch {}
    controller = null;
    if (window.__agentMarkBridge === bridge) {
      delete window.__agentMarkBridge;
    }
    if (registeredLegacyBridgeAlias && window.__agAnnotatorBridge === bridge) {
      delete window.__agAnnotatorBridge;
    }
    bridge = null;
    registeredLegacyBridgeAlias = false;
    delete window.__agentMarkInstalled;
    delete window.__agentMarkDocument;
    delete window.__agentMarkFingerprint;
    delete window.__agentMarkSetEnabled;
    delete window.__agentMarkSetUiTheme;
    delete window.__agentMarkSetLang;
    delete window.__agentMarkGetState;
    delete window.__agentMarkCleanup;
  };

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
