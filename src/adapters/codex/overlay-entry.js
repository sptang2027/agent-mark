/**
 * agent-mark · Codex Desktop (`/Applications/ChatGPT.app`) standalone browser overlay entry.
 * Strictly guarded to `app://-/` origins; uses isolated `window.__agentMark*` globals and
 * exposes neutral `window.__agentMarkBridge` for Codex `agent-finder` integration.
 *
 * Built into `mac/bin/overlay.generated.mjs` by `tools/build.mjs`.
 */
(() => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const loc = window.location || (typeof location !== 'undefined' ? location : null);
  const proto = String((loc && loc.protocol) || '').toLowerCase();
  const host = String((loc && loc.hostname) || '').toLowerCase();
  const port = String((loc && loc.port) || '');
  if (proto !== 'app:' || host !== '-' || port !== '') return;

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
    lang: 'agentMarkLang',
    enabled: 'agentMarkEnabled',
  };
  const VALID_THEMES = new Set(['apollo', 'mint', 'sky', 'glass']);

  const CODEX_USER_BUBBLE_SELECTOR = '[data-user-message-bubble], [data-message-author-role="user"]';
  const CODEX_ASSISTANT_EXPLICIT_SELECTOR =
    '[data-markdown-text-style="assistant-message"], [data-message-author-role="assistant"]';
  const CODEX_SEARCH_UNIT_SELECTOR = '[data-content-search-unit-key]';
  const CODEX_TRANSCRIPT_SELECTOR = '[data-turn-transcript], [data-transcript-key]';
  const CODEX_OWN_UI_SELECTOR = '[data-ag-zh-ui="1"], [data-agent-mark-own="1"]';

  const CODEX_ADAPTER_SELECTORS = Object.freeze({
    nonMainComposer:
      '[data-side-panel-composer], [data-testid="side-question-tab-content"], [data-testid="subagent-tab-composer"], [data-testid="voice-dock-composer"]',
    aiResponse: `${CODEX_ASSISTANT_EXPLICIT_SELECTOR}, ${CODEX_SEARCH_UNIT_SELECTOR}, ${CODEX_TRANSCRIPT_SELECTOR}`,
    userMessage: CODEX_USER_BUBBLE_SELECTOR,
    userMessageQuotable: '[data-markdown-text-tone="user-message"], [data-content-search-unit-key], [data-markdown-text-style], p',
    composerFooter: '[data-composer-footer], [data-composer-input]',
    conversationView: 'main, [role="main"]',
    blockTags: 'p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, tr',
    interactiveClick:
      'a, button, input, textarea, select, option, summary, label, [role="button"], [role="link"], [contenteditable="true"], [data-ag-zh-ui="1"], [data-agent-mark-own="1"]',
  });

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
    return own ? normalizeTheme(own) : 'sky';
  }

  function resolveInitialEnabled() {
    const own = loadPref(STORAGE_KEYS.enabled);
    if (own !== null) return own !== '0';
    return true;
  }

  function resolveEffectiveLang(mode) {
    if (mode === 'zh' || mode === 'en') return mode;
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
      const themeAttr = String(
        root?.getAttribute?.('data-theme') ||
          root?.getAttribute?.('data-color-scheme') ||
          body?.getAttribute?.('data-theme') ||
          ''
      ).toLowerCase();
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

  function hashShort(str) {
    const s = String(str || '').replace(/\s+/g, ' ').trim();
    let h1 = 2166136261;
    let h2 = 33554467;
    for (let i = 0; i < s.length; i += 1) {
      const ch = s.charCodeAt(i);
      h1 ^= ch;
      h1 = Math.imul(h1, 16777619);
      h2 ^= ch;
      h2 = Math.imul(h2, 2654435761);
    }
    h1 ^= s.length;
    h1 = Math.imul(h1, 16777619);
    return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
  }

  const CODEX_SIDEBAR_SELECTOR = 'aside, nav, [role="navigation"], [data-sidebar], [data-thread-list], [data-testid="sidebar"]';

  function isInSidebarOrOwnUi(el) {
    if (!el) return true;
    return Boolean(el.closest?.(CODEX_OWN_UI_SELECTOR) || el.closest?.(CODEX_SIDEBAR_SELECTOR));
  }

  function findActiveConversationScope() {
    try {
      const pane = findCodexChatPaneElement();
      if (pane && !isInSidebarOrOwnUi(pane)) return pane;
      const mainSurface = document.querySelectorAll?.('main[data-app-shell-main-surface]') || [];
      for (const el of mainSurface) {
        if (el && !isInSidebarOrOwnUi(el) && isCodexPaneVisible(el)) return el;
      }
      const mains = document.querySelectorAll?.('main, [role="main"]') || [];
      for (const el of mains) {
        if (el && !isInSidebarOrOwnUi(el) && isCodexPaneVisible(el)) return el;
      }
      const transcript = document.querySelector?.(CODEX_TRANSCRIPT_SELECTOR);
      if (transcript && !isInSidebarOrOwnUi(transcript)) return transcript.parentElement || transcript;
    } catch {}
    return null;
  }

  function findActiveSidebarThreadId() {
    try {
      const nodes = document.querySelectorAll?.('[data-app-action-sidebar-thread-active="true"]') || [];
      for (const el of nodes) {
        if (!el || el.closest?.(CODEX_OWN_UI_SELECTOR)) continue;
        if (!isCodexPaneVisible(el)) continue;
        const candidates = [
          el.getAttribute?.('data-sidebar-archive-thread-id'),
          el.getAttribute?.('data-app-action-sidebar-thread-id'),
        ];
        try {
          const innerArchive = el.querySelector?.('[data-sidebar-archive-thread-id]');
          if (innerArchive) candidates.push(innerArchive.getAttribute?.('data-sidebar-archive-thread-id'));
          const innerAction = el.querySelector?.('[data-app-action-sidebar-thread-id]');
          if (innerAction) candidates.push(innerAction.getAttribute?.('data-app-action-sidebar-thread-id'));
          const wrapArchive = el.closest?.('[data-sidebar-archive-thread-id]');
          if (wrapArchive) candidates.push(wrapArchive.getAttribute?.('data-sidebar-archive-thread-id'));
          const wrapAction = el.closest?.('[data-app-action-sidebar-thread-id]');
          if (wrapAction) candidates.push(wrapAction.getAttribute?.('data-app-action-sidebar-thread-id'));
        } catch {}
        for (const raw of candidates) {
          if (!raw) continue;
          const stripped = String(raw).trim().replace(/^local:/i, '');
          const safe = sanitizeThreadId(stripped);
          if (safe) return safe;
        }
      }
    } catch {}
    return '';
  }

  function sanitizeThreadId(raw) {
    const v = String(raw || '').trim();
    if (!v) return '';
    if (/^(?:index\.html|new|home|settings|login|auth|true|false|1|0|null|undefined|user|assistant)$/i.test(v)) {
      return '';
    }
    if (/^[A-Za-z0-9_.:-]{1,128}$/.test(v)) return v;
    return `h_${hashShort(v)}`;
  }

  function isGenericStructuralKey(raw) {
    const v = String(raw || '').trim().toLowerCase();
    if (!v) return true;
    if (/^\d+$/.test(v)) return true;
    if (
      /^(?:turn|node|msg|message|item|row|block|chunk|entry|chat|transcript|conversation|session|thread|root|main|default|current|active|user|assistant|asst)(?:[-_:](?:user|assistant|asst|system|human|ai|bot|turn|node|msg|item|row))?(?:[-_:]?\d{1,3})?$/.test(
        v
      )
    ) {
      return true;
    }
    return false;
  }

  function collectVisibleAncestorsToOuterMain(scope) {
    const ancestors = [];
    if (!scope) return ancestors;
    const chain = [];
    let cur = scope.parentElement;
    let outerMainIdx = -1;
    for (let depth = 0; depth < 24 && cur && cur !== document.body && cur !== document.documentElement; depth += 1) {
      chain.push(cur);
      if (
        (cur.tagName === 'MAIN' || cur.getAttribute?.('role') === 'main') &&
        !isInSidebarOrOwnUi(cur) &&
        isCodexPaneVisible(cur)
      ) {
        outerMainIdx = chain.length - 1;
      }
      cur = cur.parentElement;
    }
    if (outerMainIdx < 0) return ancestors;
    for (let i = 0; i <= outerMainIdx; i += 1) {
      const el = chain[i];
      if (!el || isInSidebarOrOwnUi(el) || !isCodexPaneVisible(el)) continue;
      ancestors.push(el);
    }
    return ancestors;
  }

  function findExplicitConversationAttr(attrNames, scope) {
    if (!scope) return '';
    try {
      if (!isInSidebarOrOwnUi(scope) && isCodexPaneVisible(scope)) {
        for (const attr of attrNames) {
          const ownVal = sanitizeThreadId(scope.getAttribute?.(attr));
          if (ownVal) return ownVal;
        }
      }
      for (const attr of attrNames) {
        const nodes = scope.querySelectorAll?.(`[${attr}]`) || [];
        for (const el of nodes) {
          if (!el || isInSidebarOrOwnUi(el) || !isCodexPaneVisible(el)) continue;
          const safe = sanitizeThreadId(el.getAttribute?.(attr));
          if (safe) return safe;
        }
      }
      const visibleAncestors = collectVisibleAncestorsToOuterMain(scope);
      for (const anc of visibleAncestors) {
        for (const attr of attrNames) {
          const safe = sanitizeThreadId(anc.getAttribute?.(attr));
          if (safe) return safe;
        }
      }
    } catch {}
    return '';
  }

  function getNonGenericDocumentTitle() {
    try {
      const title = String(document.title || '').replace(/\s+/g, ' ').trim();
      if (!title) return '';
      if (/^(?:codex|chatgpt|openai|new\s+(?:chat|thread|conversation)|新对话|新建对话|首页)$/i.test(title)) {
        return '';
      }
      return title;
    } catch {
      return '';
    }
  }

  function extractThreadIdFromUrl() {
    try {
      const search = String(window.location?.search || '');
      if (search && typeof URLSearchParams === 'function') {
        const params = new URLSearchParams(search);
        for (const key of ['threadId', 'thread_id', 'thread', 'conversationId', 'cid']) {
          const val = sanitizeThreadId(params.get(key));
          if (val) return val;
        }
      }
    } catch {}

    const hashRaw = String(window.location?.hash || '');
    if (hashRaw) {
      const qIdx = hashRaw.indexOf('?');
      if (qIdx >= 0 && typeof URLSearchParams === 'function') {
        try {
          const hParams = new URLSearchParams(hashRaw.slice(qIdx + 1));
          for (const key of ['threadId', 'thread_id', 'thread', 'conversationId', 'cid']) {
            const val = sanitizeThreadId(hParams.get(key));
            if (val) return val;
          }
        } catch {}
      }
      const hashPath = (qIdx >= 0 ? hashRaw.slice(0, qIdx) : hashRaw).replace(/^#/, '');
      const hm = hashPath.match(/(?:^|\/)(?:threads?|t|c|conversations?)\/([A-Za-z0-9_.:-]{1,128})(?:\/|$)/i);
      if (hm) {
        const val = sanitizeThreadId(hm[1]);
        if (val) return val;
      }
    }

    try {
      const pathname = String(window.location?.pathname || '');
      const pm = pathname.match(/(?:^|\/)(?:threads?|t|c|conversations?)\/([A-Za-z0-9_.:-]{1,128})(?:\/|$)/i);
      if (pm) {
        const val = sanitizeThreadId(pm[1]);
        if (val) return val;
      }
    } catch {}

    return '';
  }

  function resolveConversationId() {
    const fromUrl = extractThreadIdFromUrl();
    if (fromUrl) return `codex:${fromUrl}`;

    const activeScope = findActiveConversationScope();

    // 1. Strictly prefer explicit conversation/thread/session ID attributes inside active conversation scope (never sidebar)
    const explicitId = findExplicitConversationAttr(
      ['data-thread-id', 'data-session-id', 'data-conversation-id'],
      activeScope
    );
    if (explicitId) return `codex:${explicitId}`;

    // 2. Fallback to non-generic unique transcript / turn keys inside active conversation scope
    if (activeScope) {
      try {
        const keyNodes = activeScope.querySelectorAll?.('[data-transcript-key]') || [];
        for (const keyEl of keyNodes) {
          if (!keyEl || isInSidebarOrOwnUi(keyEl)) continue;
          const safe = sanitizeThreadId(keyEl.getAttribute?.('data-transcript-key'));
          if (safe && !isGenericStructuralKey(safe)) return `codex:tk_${safe}`;
        }
      } catch {}

      try {
        const turnNodes = activeScope.querySelectorAll?.('[data-turn-transcript]') || [];
        for (const turnEl of turnNodes) {
          if (!turnEl || isInSidebarOrOwnUi(turnEl)) continue;
          for (const attr of ['data-turn-transcript', 'id']) {
            const safe = sanitizeThreadId(turnEl.getAttribute?.(attr));
            if (safe && !isGenericStructuralKey(safe)) return `codex:turn_${safe}`;
          }
        }
      } catch {}
    }

    // 2.5. Prefer visible active sidebar thread marker only when active scope carries neither explicit thread ID nor unique transcript/turn keys
    const activeSidebarId = findActiveSidebarThreadId();
    if (activeSidebarId) return `codex:${activeSidebarId}`;

    if (activeScope) {
      // 3. Fallback to non-generic page title + first immutable user message (never streaming assistant output)
      const pageTitle = getNonGenericDocumentTitle();
      let stableSeed = '';
      try {
        const userNodes = activeScope.querySelectorAll?.(CODEX_USER_BUBBLE_SELECTOR) || [];
        for (const node of userNodes) {
          if (!node || isInSidebarOrOwnUi(node)) continue;
          const text = String(node.textContent || '').replace(/\s+/g, ' ').trim();
          if (text) {
            stableSeed = text;
            break;
          }
        }
      } catch {}
      if (!stableSeed) {
        try {
          const msgNodes =
            activeScope.querySelectorAll?.(
              `${CODEX_ASSISTANT_EXPLICIT_SELECTOR}, ${CODEX_SEARCH_UNIT_SELECTOR}, [data-turn-transcript]`
            ) || [];
          for (const node of msgNodes) {
            if (!node || isInSidebarOrOwnUi(node)) continue;
            const text = String(node.textContent || '').replace(/\s+/g, ' ').trim();
            if (text) {
              stableSeed = text;
              break;
            }
          }
        } catch {}
      }
      if (pageTitle && stableSeed) {
        return `codex:dom_${hashShort(`${pageTitle}\n${stableSeed}`)}`;
      }
      if (stableSeed) {
        return `codex:dom_${hashShort(stableSeed)}`;
      }
      if (pageTitle) {
        return `codex:title_${hashShort(pageTitle)}`;
      }
    }

    return 'codex:__default__';
  }

  function isCodexHostSupportedWindow() {
    try {
      if (window.top !== window.self) return false;
      const curLoc = window.location || (typeof location !== 'undefined' ? location : null);
      return (
        String(curLoc?.protocol || '').toLowerCase() === 'app:' &&
        String(curLoc?.hostname || '').toLowerCase() === '-' &&
        String(curLoc?.port || '') === ''
      );
    } catch {
      return false;
    }
  }

  function isElVisible(el) {
    if (!el || !el.isConnected) return false;
    try {
      if (typeof el.checkVisibility === 'function') {
        if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      }
      const r = el.getBoundingClientRect?.();
      if (!r) return true;
      return r.width > 12 && r.height > 8;
    } catch {
      return true;
    }
  }

  function isCodexPaneVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest?.('.invisible, [hidden], [aria-hidden="true"]')) return false;
    try {
      if (typeof window.getComputedStyle === 'function') {
        let cur = el;
        for (let d = 0; d < 12 && cur && cur !== document.body && cur !== document.documentElement; d += 1) {
          const cs = window.getComputedStyle(cur);
          if (
            cs?.display === 'none' ||
            cs?.visibility === 'hidden' ||
            cs?.opacity === '0' ||
            (d === 0 && cs?.pointerEvents === 'none')
          ) {
            return false;
          }
          cur = cur.parentElement;
        }
      }
    } catch {}
    return isElVisible(el);
  }

  function isOwnUiOrUser(el) {
    if (!el) return true;
    return Boolean(el.closest?.(CODEX_OWN_UI_SELECTOR) || el.closest?.(CODEX_USER_BUBBLE_SELECTOR));
  }

  function hasUserBubbleDescendant(el) {
    if (!el || typeof el.querySelector !== 'function') return false;
    try {
      return Boolean(el.querySelector(CODEX_USER_BUBBLE_SELECTOR));
    } catch {
      return false;
    }
  }

  function findCodexResponseContainers() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return [];
    const selected = [];
    const seen = new Set();

    const addUnique = (el) => {
      if (!el || !el.isConnected || seen.has(el)) return;
      if (isOwnUiOrUser(el)) return;
      if (el.closest?.(CODEX_ADAPTER_SELECTORS.nonMainComposer)) return;
      seen.add(el);
      selected.push(el);
    };

    // 1. Prefer explicit assistant markdown bodies; fall back to assistant role wrappers without markdown body
    const markdownAssistants = Array.from(
      document.querySelectorAll('[data-markdown-text-style="assistant-message"]')
    ).filter((el) => !isOwnUiOrUser(el));
    for (const el of markdownAssistants) addUnique(el);

    const roleAssistants = Array.from(
      document.querySelectorAll('[data-message-author-role="assistant"]')
    ).filter((el) => !isOwnUiOrUser(el));
    for (const el of roleAssistants) {
      const hasInnerMarkdown = markdownAssistants.some((md) => md !== el && el.contains?.(md));
      if (!hasInnerMarkdown) addUnique(el);
    }

    // 2. Assistant search units not inside user bubbles and not overlapping explicit assistant nodes
    const searchUnits = Array.from(document.querySelectorAll(CODEX_SEARCH_UNIT_SELECTOR)).filter(
      (el) => !isOwnUiOrUser(el) && !hasUserBubbleDescendant(el)
    );
    for (const el of searchUnits) {
      const overlaps = selected.some((other) => other === el || other.contains?.(el) || el.contains?.(other));
      if (!overlaps) addUnique(el);
    }

    // 3. Fallback to transcript containers that contain no user bubble and no already-matched assistant container
    const transcripts = Array.from(document.querySelectorAll(CODEX_TRANSCRIPT_SELECTOR)).filter(
      (el) => !isOwnUiOrUser(el)
    );
    for (const el of transcripts) {
      const overlaps = selected.some((other) => other === el || other.contains?.(el) || el.contains?.(other));
      if (overlaps) continue;
      if (!hasUserBubbleDescendant(el)) {
        addUnique(el);
        continue;
      }
      // Mixed turn wrapper with user bubble + unlabeled assistant sibling blocks
      for (const child of Array.from(el.children || [])) {
        if (!child || isOwnUiOrUser(child) || hasUserBubbleDescendant(child)) continue;
        if (String(child.textContent || '').trim().length > 0) {
          addUnique(child);
        }
      }
    }

    return selected.filter((el) => !selected.some((other) => other !== el && other.contains?.(el)));
  }

  function findCodexUserMessageRawElement(container) {
    if (!container || container.closest?.(CODEX_OWN_UI_SELECTOR)) return null;
    if (
      container.getAttribute?.('data-message-author-role') === 'user' &&
      !container.hasAttribute?.('data-user-message-bubble') &&
      container.querySelector?.('[data-user-message-bubble]')
    ) {
      return null;
    }
    return (
      container.querySelector?.('[data-markdown-text-tone="user-message"]') ||
      container.querySelector?.('[data-content-search-unit-key]') ||
      container.querySelector?.('[data-markdown-text-style]') ||
      container
    );
  }

  function findCodexComposerEditableInput() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return null;
    const selectorList = [
      '[data-composer-input] [role="textbox"][contenteditable="true"]',
      '[data-composer-input] .ProseMirror[contenteditable="true"]',
      '[data-composer-input] .ProseMirror',
      '.ProseMirror[role="textbox"][contenteditable="true"]',
      '.ProseMirror[contenteditable="true"]',
      '[data-composer-input] textarea:not([disabled])',
      'form [role="textbox"][contenteditable="true"]',
    ];
    let fallback = null;
    for (const sel of selectorList) {
      let nodes;
      try {
        nodes = document.querySelectorAll(sel);
      } catch {
        continue;
      }
      for (const el of nodes) {
        if (!el || el.closest?.(CODEX_OWN_UI_SELECTOR)) continue;
        if (el.closest?.(CODEX_ADAPTER_SELECTORS.nonMainComposer)) continue;
        if (isElVisible(el)) return el;
        if (!fallback) fallback = el;
      }
    }
    return fallback;
  }

  function findCodexMainComposerContainer() {
    const input = findCodexComposerEditableInput();
    if (!input) {
      const direct = document.querySelector?.('[data-codex-composer-root], [data-composer-footer-responsive], [data-composer-input]');
      return direct && !direct.closest?.(CODEX_OWN_UI_SELECTOR) ? direct : null;
    }
    const form = input.closest?.('form');
    if (form && !form.closest?.(CODEX_OWN_UI_SELECTOR)) return form;
    const explicit = input.closest?.('[data-codex-composer-root], [data-composer-body], [data-composer-footer-responsive], [data-composer-surface], [data-composer-container]');
    if (explicit && !explicit.closest?.(CODEX_OWN_UI_SELECTOR)) return explicit;
    const composerInput = input.closest?.('[data-composer-input]');
    if (composerInput) {
      let cur = composerInput;
      for (let depth = 0; depth < 6 && cur?.parentElement && cur !== document.body; depth += 1) {
        if (cur.querySelector?.('button')) return cur;
        cur = cur.parentElement;
      }
      return composerInput;
    }
    return input.parentElement || input;
  }

  function isExplicitSendIcon(btn) {
    try {
      const svgs = Array.from(btn.querySelectorAll?.('svg') || []);
      for (const svg of svgs) {
        const meta = [
          svg.getAttribute?.('data-icon') || '',
          svg.getAttribute?.('data-testid') || '',
          svg.getAttribute?.('aria-label') || '',
          typeof svg.className === 'string' ? svg.className : svg.getAttribute?.('class') || '',
        ].join(' ');
        if (/(?:^|[\s_-])(?:send|submit|arrow[-_]?up|paper[-_]?plane)(?:$|[\s_-])/i.test(meta)) {
          return true;
        }
      }
    } catch {}
    return false;
  }

  function findCodexComposerSendButton() {
    const scope = findCodexMainComposerContainer();
    if (!scope || !scope.querySelectorAll) return null;

    const isExcluded = (btn) => {
      if (!btn || btn.closest?.(CODEX_OWN_UI_SELECTOR)) return true;
      const tid = String(btn.getAttribute?.('data-testid') || '').toLowerCase();
      if (
        /(?:stop|cancel|abort|voice|mic|microphone|attach|upload|file|image|model|mode|permission|more|menu|option|setting|feedback|report|bug|share|export|copy)/.test(
          tid
        )
      ) {
        return true;
      }
      const label = `${btn.getAttribute?.('aria-label') || ''} ${btn.getAttribute?.('title') || ''} ${btn.textContent || ''}`;
      if (
        /(?:voice|mic|microphone|attach|upload|file|image|model|permission|mode|cancel|stop|abort|more|menu|option|setting|feedback|report|bug|share|export|copy|语音|麦克风|附件|上传|模型|权限|模式|取消|停止|中止|更多|菜单|选项|设置|反馈|举报|分享|导出|复制)/i.test(
          label
        )
      ) {
        return true;
      }
      return false;
    };

    const buttons = Array.from(scope.querySelectorAll('button')).filter((b) => !isExcluded(b));

    for (const btn of buttons) {
      const tid = String(btn.getAttribute?.('data-testid') || '').trim().toLowerCase();
      if (
        tid === 'send-button' ||
        tid === 'composer-submit-button' ||
        /(?:^|[-_])(?:send|submit)(?:$|[-_])/.test(tid) ||
        btn.hasAttribute?.('data-composer-send')
      ) {
        return btn;
      }
    }

    for (const btn of buttons) {
      const label = `${btn.getAttribute?.('aria-label') || ''} ${btn.getAttribute?.('title') || ''} ${btn.textContent || ''}`;
      if (/(?:^|\b)(?:send|submit)(?:\b|$)|发送|提交/i.test(label)) {
        return btn;
      }
      const trimmedText = String(btn.textContent || '').trim();
      if (/^[↑⬆➤➔➜⏎↵]$/.test(trimmedText) || isExplicitSendIcon(btn)) {
        return btn;
      }
    }

    return null;
  }

  function findCodexMainComposerFooter() {
    const scope = findCodexMainComposerContainer();
    if (!scope) return null;
    const explicitFooter = scope.querySelector?.('[data-composer-footer]');
    if (explicitFooter && !explicitFooter.closest?.(CODEX_OWN_UI_SELECTOR)) return explicitFooter;
    const sendBtn = findCodexComposerSendButton();
    if (sendBtn && sendBtn.parentElement && scope.contains?.(sendBtn.parentElement)) {
      return sendBtn.parentElement;
    }
    return scope;
  }

  function elevateCodexPaneForFooter(el) {
    if (!el) return el;
    try {
      const activityRoot = el.closest?.('[data-request-input-activity-root]');
      const parent = activityRoot?.parentElement;
      if (
        parent &&
        parent !== document.body &&
        parent !== document.documentElement &&
        !isInSidebarOrOwnUi(parent) &&
        !parent.querySelector?.('aside, [data-app-action-sidebar-thread-row]') &&
        isCodexPaneVisible(parent)
      ) {
        return parent;
      }
    } catch {}
    return el;
  }

  function findCodexChatPaneElement() {
    try {
      // 1. Prefer visible scroll host containers (real Codex Desktop: [data-mcp-app-scroll-host="true"] / .thread-scroll-container)
      //    Elevate to [data-request-input-activity-root].parentElement when present so BOTH transcript and
      //    position:absolute bottom composer (.footer-A8ZvKV / [data-thread-scroll-footer]) shift left together.
      const scrollHosts = Array.from(
        document.querySelectorAll?.('[data-mcp-app-scroll-host="true"], .thread-scroll-container') || []
      ).filter((el) => el && !isInSidebarOrOwnUi(el) && isCodexPaneVisible(el));
      if (scrollHosts.length > 0) {
        const withTranscript = scrollHosts.find((el) => Boolean(el.querySelector?.(CODEX_TRANSCRIPT_SELECTOR)));
        return elevateCodexPaneForFooter(withTranscript || scrollHosts[0]);
      }

      // 2. Walk up from visible transcript up to 16 levels, preferring visible main[data-app-shell-main-surface] or scroll containers
      const transcripts = Array.from(document.querySelectorAll?.(CODEX_TRANSCRIPT_SELECTOR) || []);
      const visibleTranscript = transcripts.find((t) => t && !isInSidebarOrOwnUi(t) && isCodexPaneVisible(t));
      if (visibleTranscript) {
        let cur = visibleTranscript.parentElement;
        let fallbackVisibleMain = null;
        for (let depth = 0; depth < 16 && cur && cur !== document.body; depth += 1) {
          if (isCodexPaneVisible(cur) && !isInSidebarOrOwnUi(cur)) {
            if (cur.matches?.('[data-mcp-app-scroll-host="true"], .thread-scroll-container')) {
              return elevateCodexPaneForFooter(cur);
            }
            if (cur.matches?.('main[data-app-shell-main-surface]')) return cur;
            try {
              const style = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(cur) : null;
              const oy = String(style?.overflowY || '');
              if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return cur;
            } catch {}
            if (!fallbackVisibleMain && (cur.tagName === 'MAIN' || cur.getAttribute?.('role') === 'main')) {
              fallbackVisibleMain = cur;
            }
          }
          cur = cur.parentElement;
        }
        if (fallbackVisibleMain) return fallbackVisibleMain;
      }

      // 3. Fallback to visible main[data-app-shell-main-surface], then any visible main (never hidden ghost <main>)
      const mainSurfaces = Array.from(document.querySelectorAll?.('main[data-app-shell-main-surface]') || []);
      for (const el of mainSurfaces) {
        if (el && !isInSidebarOrOwnUi(el) && isCodexPaneVisible(el)) return el;
      }
      const mains = Array.from(document.querySelectorAll?.('main, [role="main"]') || []);
      for (const el of mains) {
        if (el && !isInSidebarOrOwnUi(el) && isCodexPaneVisible(el)) return el;
      }
    } catch {}
    return null;
  }

  function resolveCurrentReactFiber(fiber) {
    if (!fiber) return null;
    try {
      let root = fiber;
      let hops = 0;
      while (root && root.return && hops < 2000) {
        root = root.return;
        hops += 1;
      }
      if (root && root.stateNode && root.stateNode.current && root.stateNode.current !== root && fiber.alternate) {
        return fiber.alternate;
      }
    } catch {}
    return fiber;
  }

  function findCodexNativeVoiceButton() {
    const isValidDictationBtn = (btn) => {
      if (!btn || btn.closest?.(CODEX_OWN_UI_SELECTOR)) return false;
      if (btn.closest?.(CODEX_ADAPTER_SELECTORS.nonMainComposer)) return false;
      if (btn.hasAttribute?.('data-composer-voice-start') || btn.closest?.('[data-composer-voice-start]')) return false;
      return isCodexPaneVisible(btn);
    };

    try {
      const footers = Array.from(document.querySelectorAll?.('[data-composer-footer-responsive]') || []).filter(
        (el) => el && !el.closest?.(CODEX_OWN_UI_SELECTOR) && !el.closest?.(CODEX_ADAPTER_SELECTORS.nonMainComposer) && isCodexPaneVisible(el)
      );
      for (const footer of footers) {
        const btns = Array.from(footer.querySelectorAll?.('button[data-dictation-button]') || []);
        for (const btn of btns) {
          if (isValidDictationBtn(btn)) return btn;
        }
      }
    } catch {}

    const scope = findCodexMainComposerContainer();
    if (scope && scope.querySelectorAll) {
      const btns = Array.from(scope.querySelectorAll('button[data-dictation-button]'));
      for (const btn of btns) {
        if (isValidDictationBtn(btn)) return btn;
      }
    }
    return null;
  }

  function readCodexDictationFiber(node, out) {
    if (!node) return;
    try {
      const fiberKey = Object.keys(node).find((k) => k.startsWith('__reactFiber'));
      if (!fiberKey) return;
      let f = resolveCurrentReactFiber(node[fiberKey]);
      for (let i = 0; i < 16 && f; i += 1) {
        const props = f.memoizedProps;
        if (props && typeof props === 'object') {
          if (out.isDictating === null && typeof props.isDictating === 'boolean') {
            out.isDictating = props.isDictating;
          }
          if (out.isStarting === null && typeof props.isStarting === 'boolean') {
            out.isStarting = props.isStarting;
          }
          if (out.isTranscribing === null && (typeof props.isTranscribing === 'boolean' || typeof props.isFinalizing === 'boolean')) {
            out.isTranscribing = Boolean(props.isTranscribing || props.isFinalizing);
          }
          if (!out.stopRecording) {
            if (typeof props.stopDictation === 'function') {
              const rawStop = props.stopDictation;
              out.stopRecording = () => rawStop('insert');
              if (!out.cancelRecording) {
                out.cancelRecording = () => rawStop('abort');
              }
            } else if (typeof props.onStopDictation === 'function') out.stopRecording = props.onStopDictation;
            else if (typeof props.stopRecording === 'function') out.stopRecording = props.stopRecording;
          }
          if (typeof props.cancelDictation === 'function') out.cancelRecording = props.cancelDictation;
          else if (!out.cancelRecording && typeof props.onCancelDictation === 'function') out.cancelRecording = props.onCancelDictation;
          else if (!out.cancelRecording && typeof props.cancelRecording === 'function') out.cancelRecording = props.cancelRecording;
          if (!out.startRecording) {
            if (typeof props.startDictation === 'function') {
              const rawStart = props.startDictation;
              out.startRecording = () =>
                rawStart({
                  buttonActivatedAtMs: typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now(),
                });
            } else if (typeof props.onStartDictation === 'function') out.startRecording = props.onStartDictation;
            else if (typeof props.startRecording === 'function') out.startRecording = props.startRecording;
          }
          if (out.isDictating !== null && out.stopRecording) break;
        }
        f = f.return;
      }
    } catch {}
  }

  function isCodexDictationActiveAttr(normalized) {
    if (!normalized) return false;
    return /(?:^|[\s_-])(?:recording|listening|dictating|starting|active|live)(?:$|[\s_-])/.test(normalized);
  }

  function isCodexDictationIdleAttr(normalized) {
    if (!normalized) return false;
    return /(?:^|[\s_-])(?:idle|ready|stopped|inactive|off|false|retry)(?:$|[\s_-])/.test(normalized);
  }

  function getCodexNativeVoiceActions(btn) {
    const out = {
      audioPhase: null,
      cancelRecording: null,
      stopRecording: null,
      startRecording: null,
      isDictating: null,
      isStarting: null,
      isTranscribing: null,
    };
    if (btn && btn.isConnected === false) {
      return { audioPhase: null, cancelRecording: null, stopRecording: null, startRecording: null };
    }
    const targetBtn = btn || findCodexNativeVoiceButton();
    const candidates = [];
    if (targetBtn) candidates.push(targetBtn);
    try {
      const footer = targetBtn?.closest?.('[data-composer-footer-responsive]') || document.querySelector?.('[data-composer-footer-responsive]');
      if (footer && isCodexPaneVisible(footer)) candidates.push(footer);
    } catch {}
    for (const node of candidates) {
      readCodexDictationFiber(node, out);
      if (out.isDictating !== null && out.stopRecording) break;
    }

    const attrState = targetBtn?.getAttribute?.('data-dictation-button');
    const normalizedAttr = attrState !== null && attrState !== undefined ? String(attrState).trim().toLowerCase() : '';
    const label = `${targetBtn?.getAttribute?.('aria-label') || ''} ${targetBtn?.getAttribute?.('title') || ''}`;
    const attrIndicatesRecording =
      isCodexDictationActiveAttr(normalizedAttr) ||
      targetBtn?.getAttribute?.('aria-pressed') === 'true' ||
      targetBtn?.getAttribute?.('data-active') === 'true' ||
      targetBtn?.getAttribute?.('data-recording') === 'true' ||
      /(?:停止|结束|stop\s*(?:dictat|record))/i.test(label);
    const attrIndicatesIdle = isCodexDictationIdleAttr(normalizedAttr);

    if (out.isTranscribing === true || /(?:^|[\s_-])(?:transcribing|finalizing|processing|submitting)(?:$|[\s_-])/.test(normalizedAttr)) {
      out.audioPhase = 'finalizing';
    } else if (out.isDictating === true || out.isStarting === true) {
      out.audioPhase = 'recording';
    } else if (out.isDictating === false && out.isStarting !== true) {
      out.audioPhase = 'idle';
    } else if (attrIndicatesRecording) {
      out.audioPhase = 'recording';
    } else if (attrIndicatesIdle) {
      out.audioPhase = 'idle';
    }

    if (!out.cancelRecording && out.stopRecording) {
      out.cancelRecording = out.stopRecording;
    }

    return {
      audioPhase: out.audioPhase,
      cancelRecording: out.cancelRecording,
      stopRecording: out.stopRecording,
      startRecording: out.startRecording,
    };
  }

  function isCodexNativeVoiceRecording(btn) {
    if (!btn || btn.isConnected === false) return false;
    const actions = getCodexNativeVoiceActions(btn);
    if (actions.audioPhase) return actions.audioPhase === 'recording';
    const attrState = btn.getAttribute?.('data-dictation-button');
    if (attrState !== null && attrState !== undefined) {
      const normalized = String(attrState).trim().toLowerCase();
      if (isCodexDictationActiveAttr(normalized)) {
        return true;
      }
    }
    return false;
  }

  function normalizeDraftText(raw) {
    const cleaned = String(raw ?? '')
      .replace(/[\u200B\uFEFF]/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/^[ \t\n]+|[ \t\n]+$/g, '');
    return cleaned;
  }

  function readCodexComposerDraftText(input) {
    if (!input) return '';
    if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
      return normalizeDraftText(input.value);
    }
    if (typeof input.innerText === 'string') {
      const normalized = normalizeDraftText(input.innerText);
      if (normalized) return normalized;
    }
    try {
      const paragraphs = Array.from(input.querySelectorAll?.('p') || []);
      if (paragraphs.length > 0) {
        const joined = paragraphs
          .map((p) => String(p.textContent || '').replace(/[\u200B\uFEFF]/g, ''))
          .join('\n');
        return normalizeDraftText(joined);
      }
    } catch {}
    return normalizeDraftText(input.textContent);
  }

  function normalizeComparable(raw) {
    return normalizeDraftText(raw)
      .replace(/\u00A0/g, ' ')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .join('\n');
  }

  function selectAllContent(input) {
    try {
      input.focus?.();
      const sel = window.getSelection?.();
      if (sel && typeof document.createRange === 'function') {
        const range = document.createRange();
        range.selectNodeContents(input);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      try {
        document.dispatchEvent?.(new Event('selectionchange'));
      } catch {}
    } catch {}
  }

  function dispatchProseMirrorInputEvent(input, type, inputType, data, cancelable = false) {
    let ev;
    try {
      if (typeof InputEvent === 'function') {
        ev = new InputEvent(type, {
          bubbles: true,
          cancelable,
          inputType,
          data,
        });
      } else {
        ev = new Event(type, { bubbles: true, cancelable });
        ev.inputType = inputType;
        ev.data = data;
      }
    } catch {
      ev = new Event(type, { bubbles: true, cancelable });
      ev.inputType = inputType;
      ev.data = data;
    }
    input.dispatchEvent?.(ev);
    return ev;
  }

  function setCaretToEnd(input, targetNode) {
    try {
      const sel = window.getSelection?.();
      if (!sel || typeof document.createRange !== 'function') return;
      const range = document.createRange();
      const node = targetNode || input;
      if (node.nodeType === 3) {
        const len = String(node.nodeValue || '').length;
        range.setStart(node, len);
        range.setEnd(node, len);
      } else {
        range.selectNodeContents(node);
        range.collapse(false);
      }
      sel.removeAllRanges();
      sel.addRange(range);
      try {
        document.dispatchEvent?.(new Event('selectionchange'));
      } catch {}
    } catch {}
  }

  function writeTextIntoProseMirror(input, text) {
    if (!input) return false;
    const str = String(text ?? '');
    try {
      input.focus?.();
      if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
        const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(input, str);
        else input.value = str;
        dispatchProseMirrorInputEvent(input, 'input', 'insertText', str, false);
        input.setSelectionRange?.(str.length, str.length);
        return true;
      }

      const targetComparable = normalizeComparable(str);
      selectAllContent(input);

      // 1. Try Clipboard paste with DataTransfer (ProseMirror parses multi-line text natively)
      if (str.length > 0 && typeof DataTransfer === 'function') {
        try {
          const dt = new DataTransfer();
          dt.setData('text/plain', str);
          const pasteEv = new Event('paste', { bubbles: true, cancelable: true });
          Object.defineProperty(pasteEv, 'clipboardData', { value: dt });
          const notCanceled = input.dispatchEvent?.(pasteEv);
          const afterPaste = normalizeComparable(readCodexComposerDraftText(input));
          if (!notCanceled || pasteEv.defaultPrevented || afterPaste === targetComparable) {
            return true;
          }
        } catch {}
      }

      // 2. Dispatch cancelable beforeinput so ProseMirror / React handlers can intercept directly
      const beforeEv = dispatchProseMirrorInputEvent(
        input,
        'beforeinput',
        str.length > 0 ? 'insertText' : 'deleteContentBackward',
        str.length > 0 ? str : null,
        true
      );
      if (beforeEv.defaultPrevented && normalizeComparable(readCodexComposerDraftText(input)) === targetComparable) {
        return true;
      }

      // 3. Try execCommand insertText / delete (triggers ProseMirror DOMObserver)
      try {
        if (typeof document.execCommand === 'function') {
          const cmdOk =
            str.length > 0 ? document.execCommand('insertText', false, str) : document.execCommand('delete', false, null);
          if (cmdOk && normalizeComparable(readCodexComposerDraftText(input)) === targetComparable) {
            return true;
          }
        }
      } catch {}

      // 4. Deterministic Selection/Range + <p>/TextNode write + InputEvent fallback
      try {
        const sel = window.getSelection?.();
        if (sel && sel.rangeCount > 0 && typeof sel.getRangeAt === 'function') {
          const r = sel.getRangeAt(0);
          r?.deleteContents?.();
        }
      } catch {}

      while (input.firstChild) {
        input.removeChild(input.firstChild);
      }

      let lastCaretNode = input;
      if (str.length === 0) {
        const p = document.createElement('p');
        const br = document.createElement('br');
        p.appendChild(br);
        input.appendChild(p);
        lastCaretNode = p;
      } else {
        const lines = str.replace(/\r\n?/g, '\n').split('\n');
        for (const line of lines) {
          const p = document.createElement('p');
          if (line.length === 0) {
            p.appendChild(document.createElement('br'));
            lastCaretNode = p;
          } else if (typeof document.createTextNode === 'function') {
            const tn = document.createTextNode(line);
            p.appendChild(tn);
            lastCaretNode = tn;
          } else {
            p.textContent = line;
            lastCaretNode = p;
          }
          input.appendChild(p);
        }
      }

      setCaretToEnd(input, lastCaretNode);
      dispatchProseMirrorInputEvent(
        input,
        'input',
        str.length > 0 ? 'insertText' : 'deleteContentBackward',
        str.length > 0 ? str : null,
        false
      );
      return true;
    } catch {
      return false;
    }
  }

  function clearProseMirrorInput(input) {
    return writeTextIntoProseMirror(input, '');
  }

  let enabled = resolveInitialEnabled();
  let langMode = normalizeLangMode(loadPref(STORAGE_KEYS.lang));
  let uiTheme = resolveInitialTheme();
  let controller = null;
  let observer = null;
  let maintenanceTimer = null;
  let bridge = null;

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
    } else if (e.key === STORAGE_KEYS.lang) {
      const next = normalizeLangMode(e.newValue);
      if (next !== langMode) setLangMode(next, false);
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
          name: 'codex',
          selectors: CODEX_ADAPTER_SELECTORS,
          isHostSupportedWindow: isCodexHostSupportedWindow,
          extractConversationId: resolveConversationId,
          findResponseContainers: findCodexResponseContainers,
          findUserMessageRawElement: findCodexUserMessageRawElement,
          findComposerEditableInput: findCodexComposerEditableInput,
          findMainComposerContainer: findCodexMainComposerContainer,
          findMainComposerFooter: findCodexMainComposerFooter,
          findComposerSendButton: findCodexComposerSendButton,
          findNativeVoiceButton: findCodexNativeVoiceButton,
          isNativeVoiceRecording: isCodexNativeVoiceRecording,
          getNativeVoiceActions: getCodexNativeVoiceActions,
          findChatPaneElement: findCodexChatPaneElement,
          readComposerDraftText: readCodexComposerDraftText,
          writeTextIntoComposer: writeTextIntoProseMirror,
          clearComposerInput: clearProseMirrorInput,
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

    window.__agentMarkSetEnabled = (next) => setEnabled(next, true);
    window.__agentMarkSetUiTheme = (next) => setUiTheme(next, true);
    window.__agentMarkSetLang = (next) => setLangMode(next, true);
    window.__agentMarkGetState = () => ({
      enabled,
      langMode,
      effectiveLang: resolveEffectiveLang(langMode),
      uiTheme,
      fingerprint: FINGERPRINT,
      adapter: 'codex',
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
    bridge = null;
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
