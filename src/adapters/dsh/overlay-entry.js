/**
 * agent-mark · DeepSeek Harness Desktop (`/Applications/DeepSeek Harness.app`) standalone browser overlay entry.
 * Strictly guarded to `dsh-app://app/` origins; marks all own DOM roots/popovers/drawers with
 * `data-text-interaction-exclude="true"` to avoid host text-interaction conflicts; uses isolated
 * `window.__agentMark*` globals and exposes neutral `window.__agentMarkBridge`.
 *
 * Built into `mac/bin/overlay.generated.mjs` by `tools/build.mjs`.
 */
(() => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const loc = window.location || (typeof location !== 'undefined' ? location : null);
  const proto = String((loc && loc.protocol) || '').toLowerCase();
  const host = String((loc && loc.hostname) || '').toLowerCase();
  const port = String((loc && loc.port) || '');
  if (proto !== 'dsh-app:' || host !== 'app' || port !== '') return;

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

  const DSH_OWN_UI_SELECTOR = '[data-ag-zh-ui="1"], [data-agent-mark-own="1"], [data-text-interaction-exclude="true"]';
  const DSH_COMPOSER_EXCLUDE_SELECTOR = '[data-composer-seat], [data-lexical-editor]';
  const DSH_USER_MESSAGE_SELECTOR = [
    '[data-chat-flow-kind="user"]',
    '[data-chat-flow-kind="user-message"]',
    '[data-chat-flow-kind="user_message"]',
    '[data-chat-flow-kind="human"]',
    '[data-chat-flow-kind="prompt"]',
    '[data-chat-flow="user"]',
    '[data-chat-turn="user"]',
    '[data-chat-turn-role="user"]',
    '[data-text-interaction-source="user"]',
    '[data-text-interaction-source="user-message"]',
    '[data-message-author-role="user"]',
    '[data-role="user"]',
  ].join(', ');
  const DSH_ASSISTANT_EXPLICIT_SELECTOR = [
    '[data-chat-flow-kind="assistant"]',
    '[data-chat-flow-kind="response"]',
    '[data-chat-flow-kind="reply"]',
    '[data-chat-flow-kind="answer"]',
    '[data-chat-flow-kind="markdown"]',
    '[data-chat-flow-kind="message"]',
    '[data-chat-flow-kind="text"]',
    '[data-chat-turn="assistant"]',
    '[data-chat-turn-role="assistant"]',
    '[data-text-interaction-source="assistant"]',
    '[data-text-interaction-source="assistant-message"]',
    '[data-message-author-role="assistant"]',
    '[data-role="assistant"]',
  ].join(', ');
  const DSH_TEXT_INTERACTION_SELECTOR = '[data-text-interaction-source], [data-text-interaction-surface]';
  const DSH_CHAT_NODE_SELECTOR = '[data-chat-flow], [data-chat-node-key], [data-chat-turn]';
  const DSH_NON_ASSISTANT_FLOW_KINDS = new Set([
    'user',
    'user-message',
    'user_message',
    'human',
    'prompt',
    'system',
    'composer',
    'input',
  ]);

  const DSH_ADAPTER_SELECTORS = Object.freeze({
    nonMainComposer:
      '[data-side-panel-composer], [data-testid="side-question-tab-content"], [data-testid="subagent-tab-composer"], [data-testid="voice-dock-composer"]',
    aiResponse: `${DSH_ASSISTANT_EXPLICIT_SELECTOR}, ${DSH_TEXT_INTERACTION_SELECTOR}, ${DSH_CHAT_NODE_SELECTOR}`,
    userMessage: DSH_USER_MESSAGE_SELECTOR,
    userMessageQuotable: '[data-text-interaction-source], [data-text-interaction-surface], [data-chat-node-key], p',
    composerFooter: '[data-composer-footer], [data-composer-seat]',
    conversationView: '[data-conversation-content], [data-chat-history], [data-conversation-scroll], main, [role="main"]',
    blockTags: 'p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, tr',
    interactiveClick:
      'a, button, input, textarea, select, option, summary, label, [role="button"], [role="link"], [contenteditable="true"], [data-ag-zh-ui="1"], [data-agent-mark-own="1"], [data-text-interaction-exclude="true"]',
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

  const DSH_SIDEBAR_SELECTOR = 'aside, nav, [role="navigation"], [data-sidebar], [data-session-list], [data-testid="sidebar"]';

  function isInSidebarOrOwnUi(el) {
    if (!el) return true;
    return Boolean(el.closest?.(DSH_OWN_UI_SELECTOR) || el.closest?.(DSH_SIDEBAR_SELECTOR));
  }

  function findActiveConversationScope() {
    try {
      for (const sel of ['[data-conversation-content]', '[data-chat-history]', '[data-conversation-scroll]', 'main, [role="main"]']) {
        const el = document.querySelector?.(sel);
        if (el && !isInSidebarOrOwnUi(el)) return el;
      }
      const turn = document.querySelector?.('[data-chat-turn]');
      if (turn && !isInSidebarOrOwnUi(turn)) return turn.parentElement || turn;
    } catch {}
    return null;
  }

  function sanitizeSessionId(raw) {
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

  function collectDshConversationAncestors(scope) {
    const ancestors = [];
    if (!scope) return ancestors;
    const chain = [];
    let cur = scope.parentElement;
    let outerMainIdx = -1;
    let outerConvIdx = -1;
    for (let depth = 0; depth < 24 && cur && cur !== document.body && cur !== document.documentElement; depth += 1) {
      chain.push(cur);
      if (!isInSidebarOrOwnUi(cur)) {
        if (cur.tagName === 'MAIN' || cur.getAttribute?.('role') === 'main') {
          outerMainIdx = chain.length - 1;
        }
        if (
          cur.hasAttribute?.('data-conversation-session') ||
          cur.hasAttribute?.('data-conversation-scroll') ||
          cur.hasAttribute?.('data-conversation-content') ||
          cur.hasAttribute?.('data-chat-history')
        ) {
          outerConvIdx = chain.length - 1;
        }
      }
      cur = cur.parentElement;
    }
    const stopIdx = outerMainIdx >= 0 ? outerMainIdx : outerConvIdx;
    if (stopIdx < 0) return ancestors;
    for (let i = 0; i <= stopIdx; i += 1) {
      const el = chain[i];
      if (!el || isInSidebarOrOwnUi(el)) continue;
      ancestors.push(el);
    }
    return ancestors;
  }

  function findExplicitConversationAttr(attrNames, scope) {
    if (!scope) return '';
    try {
      if (!isInSidebarOrOwnUi(scope)) {
        for (const attr of attrNames) {
          const ownVal = sanitizeSessionId(scope.getAttribute?.(attr));
          if (ownVal) return ownVal;
        }
      }
      for (const attr of attrNames) {
        const nodes = scope.querySelectorAll?.(`[${attr}]`) || [];
        for (const el of nodes) {
          if (!el || isInSidebarOrOwnUi(el)) continue;
          const safe = sanitizeSessionId(el.getAttribute?.(attr));
          if (safe) return safe;
        }
      }
      const convAncestors = collectDshConversationAncestors(scope);
      for (const anc of convAncestors) {
        for (const attr of attrNames) {
          const ancVal = sanitizeSessionId(anc.getAttribute?.(attr));
          if (ancVal) return ancVal;
        }
      }
    } catch {}
    return '';
  }

  function getNonGenericDocumentTitle() {
    try {
      const title = String(document.title || '').replace(/\s+/g, ' ').trim();
      if (!title) return '';
      if (/^(?:deepseek|deepseek\s+harness|dsh|new\s+(?:chat|session|conversation)|新对话|新建对话|首页)$/i.test(title)) {
        return '';
      }
      return title;
    } catch {
      return '';
    }
  }

  function extractSessionIdFromUrl() {
    const paramKeys = [
      'sessionId',
      'session_id',
      'session',
      'conversationId',
      'conversation_id',
      'chatId',
      'chat_id',
      'threadId',
      'cid',
    ];
    const pathPattern = /(?:^|\/)(?:sessions?|chats?|conversations?|threads?|s|c|t)\/([A-Za-z0-9_.:-]{1,128})(?:\/|$)/i;

    try {
      const search = String(window.location?.search || '');
      if (search && typeof URLSearchParams === 'function') {
        const params = new URLSearchParams(search);
        for (const key of paramKeys) {
          const val = sanitizeSessionId(params.get(key));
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
          for (const key of paramKeys) {
            const val = sanitizeSessionId(hParams.get(key));
            if (val) return val;
          }
        } catch {}
      }
      const hashPath = (qIdx >= 0 ? hashRaw.slice(0, qIdx) : hashRaw).replace(/^#/, '');
      const hm = hashPath.match(pathPattern);
      if (hm) {
        const val = sanitizeSessionId(hm[1]);
        if (val) return val;
      }
    }

    try {
      const pathname = String(window.location?.pathname || '');
      const pm = pathname.match(pathPattern);
      if (pm) {
        const val = sanitizeSessionId(pm[1]);
        if (val) return val;
      }
    } catch {}

    return '';
  }

  function resolveConversationId() {
    const fromUrl = extractSessionIdFromUrl();
    if (fromUrl) return `dsh:${fromUrl}`;

    const activeScope = findActiveConversationScope();

    // 1. Strictly prefer explicit session/conversation/thread ID attributes inside active conversation scope (never sidebar)
    const explicitId = findExplicitConversationAttr(
      ['data-conversation-session', 'data-session-id', 'data-conversation-id', 'data-thread-id'],
      activeScope
    );
    if (explicitId) return `dsh:${explicitId}`;

    // 2. Fallback to non-generic unique node/turn keys inside active conversation scope
    if (activeScope) {
      try {
        const nodeKeyEls = activeScope.querySelectorAll?.('[data-chat-node-key]') || [];
        for (const nodeKeyEl of nodeKeyEls) {
          if (!nodeKeyEl || isInSidebarOrOwnUi(nodeKeyEl)) continue;
          const safe = sanitizeSessionId(nodeKeyEl.getAttribute?.('data-chat-node-key'));
          if (safe && !isGenericStructuralKey(safe)) return `dsh:nk_${safe}`;
        }
      } catch {}

      try {
        const turnEls = activeScope.querySelectorAll?.('[data-chat-turn]') || [];
        for (const turnEl of turnEls) {
          if (!turnEl || isInSidebarOrOwnUi(turnEl)) continue;
          for (const attr of ['data-chat-turn', 'id']) {
            const safe = sanitizeSessionId(turnEl.getAttribute?.(attr));
            if (safe && !isGenericStructuralKey(safe)) return `dsh:turn_${safe}`;
          }
        }
      } catch {}

      // 3. Fallback to non-generic page title + first immutable user message (never streaming assistant output)
      const pageTitle = getNonGenericDocumentTitle();
      let stableSeed = '';
      try {
        const userNodes = activeScope.querySelectorAll?.(DSH_USER_MESSAGE_SELECTOR) || [];
        for (const node of userNodes) {
          if (!node || isInSidebarOrOwnUi(node) || node.closest?.(DSH_COMPOSER_EXCLUDE_SELECTOR)) continue;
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
              `${DSH_ASSISTANT_EXPLICIT_SELECTOR}, ${DSH_TEXT_INTERACTION_SELECTOR}, [data-chat-flow]`
            ) || [];
          for (const node of msgNodes) {
            if (!node || isInSidebarOrOwnUi(node) || node.closest?.(DSH_COMPOSER_EXCLUDE_SELECTOR)) continue;
            const text = String(node.textContent || '').replace(/\s+/g, ' ').trim();
            if (text) {
              stableSeed = text;
              break;
            }
          }
        } catch {}
      }
      if (pageTitle && stableSeed) {
        return `dsh:dom_${hashShort(`${pageTitle}\n${stableSeed}`)}`;
      }
      if (stableSeed) {
        return `dsh:dom_${hashShort(stableSeed)}`;
      }
      if (pageTitle) {
        return `dsh:title_${hashShort(pageTitle)}`;
      }
    }

    return 'dsh:__default__';
  }

  function isDshHostSupportedWindow() {
    try {
      if (window.top !== window.self) return false;
      const curLoc = window.location || (typeof location !== 'undefined' ? location : null);
      return (
        String(curLoc?.protocol || '').toLowerCase() === 'dsh-app:' &&
        String(curLoc?.hostname || '').toLowerCase() === 'app' &&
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

  function isDshUserElement(el) {
    if (!el) return false;
    if (el.closest?.(DSH_USER_MESSAGE_SELECTOR)) return true;
    let cur = el;
    for (let depth = 0; depth < 6 && cur && cur.nodeType === 1; depth += 1) {
      for (const attr of [
        'data-chat-flow-kind',
        'data-chat-turn',
        'data-chat-turn-role',
        'data-text-interaction-source',
        'data-message-author-role',
        'data-role',
      ]) {
        const val = String(cur.getAttribute?.(attr) || '').trim().toLowerCase();
        if (/^(?:user|human|prompt)(?:$|[-_])/.test(val)) return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function isOwnUiOrUserOrComposer(el) {
    if (!el) return true;
    return Boolean(
      el.closest?.(DSH_OWN_UI_SELECTOR) ||
        el.closest?.(DSH_COMPOSER_EXCLUDE_SELECTOR) ||
        el.closest?.(DSH_ADAPTER_SELECTORS.nonMainComposer) ||
        isDshUserElement(el)
    );
  }

  function hasDshUserDescendant(el) {
    if (!el || typeof el.querySelector !== 'function') return false;
    try {
      return Boolean(el.querySelector(DSH_USER_MESSAGE_SELECTOR));
    } catch {
      return false;
    }
  }

  function findDshResponseContainers() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return [];
    const selected = [];
    const seen = new Set();

    const overlapsSelected = (el) =>
      selected.some((other) => other === el || other.contains?.(el) || el.contains?.(other));

    const addUnique = (el) => {
      if (!el || !el.isConnected || seen.has(el)) return;
      if (isOwnUiOrUserOrComposer(el)) return;
      seen.add(el);
      selected.push(el);
    };

    // 1. Explicit assistant flow/turn/role nodes (prefer inner [data-text-interaction-source] when present)
    const explicitAssistants = Array.from(document.querySelectorAll(DSH_ASSISTANT_EXPLICIT_SELECTOR)).filter(
      (el) => !isOwnUiOrUserOrComposer(el) && !hasDshUserDescendant(el)
    );
    for (const el of explicitAssistants) {
      const innerSources = Array.from(el.querySelectorAll?.('[data-text-interaction-source]') || []).filter(
        (s) => !isOwnUiOrUserOrComposer(s) && !hasDshUserDescendant(s)
      );
      if (innerSources.length > 0) {
        for (const s of innerSources) {
          if (!overlapsSelected(s)) addUnique(s);
        }
        continue;
      }
      const innerSurfaces = Array.from(el.querySelectorAll?.('[data-text-interaction-surface]') || []).filter(
        (s) => !isOwnUiOrUserOrComposer(s) && !hasDshUserDescendant(s)
      );
      if (innerSurfaces.length > 0) {
        for (const s of innerSurfaces) {
          if (!overlapsSelected(s)) addUnique(s);
        }
        continue;
      }
      if (!overlapsSelected(el)) addUnique(el);
    }

    // 2. Assistant [data-text-interaction-source] / [data-text-interaction-surface] not inside user bubbles
    for (const sel of ['[data-text-interaction-source]', '[data-text-interaction-surface]']) {
      const nodes = Array.from(document.querySelectorAll(sel)).filter(
        (el) => !isOwnUiOrUserOrComposer(el) && !hasDshUserDescendant(el)
      );
      for (const el of nodes) {
        if (!overlapsSelected(el)) addUnique(el);
      }
    }

    // 3. Fallback to [data-chat-flow] -> [data-chat-node-key] -> [data-chat-turn]
    for (const sel of ['[data-chat-flow]', '[data-chat-node-key]', '[data-chat-turn]']) {
      const nodes = Array.from(document.querySelectorAll(sel)).filter((el) => !isOwnUiOrUserOrComposer(el));
      for (const el of nodes) {
        const flowKind = String(el.getAttribute?.('data-chat-flow-kind') || '').trim().toLowerCase();
        if (flowKind && DSH_NON_ASSISTANT_FLOW_KINDS.has(flowKind)) continue;
        if (overlapsSelected(el)) continue;
        if (!hasDshUserDescendant(el)) {
          if (String(el.textContent || '').trim().length > 0) {
            addUnique(el);
          }
          continue;
        }
        // Mixed turn wrapper with user flow + unlabeled assistant sibling blocks
        for (const child of Array.from(el.children || [])) {
          if (!child || isOwnUiOrUserOrComposer(child) || hasDshUserDescendant(child)) continue;
          if (!overlapsSelected(child) && String(child.textContent || '').trim().length > 0) {
            addUnique(child);
          }
        }
      }
    }

    return selected.filter((el) => !selected.some((other) => other !== el && other.contains?.(el)));
  }

  function findDshUserMessageRawElement(container) {
    if (!container || container.closest?.(DSH_OWN_UI_SELECTOR)) return null;
    const innerUser = container.querySelector?.(DSH_USER_MESSAGE_SELECTOR);
    if (innerUser && innerUser !== container) return null;
    return (
      container.querySelector?.('[data-text-interaction-source]') ||
      container.querySelector?.('[data-text-interaction-surface]') ||
      container.querySelector?.('[data-chat-node-key]') ||
      container
    );
  }

  function findDshComposerEditableInput() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return null;
    const selectorList = [
      '[data-composer-seat] [data-lexical-editor][contenteditable="true"]',
      '[data-composer-seat] [data-lexical-editor]',
      '[data-lexical-editor][contenteditable="true"]',
      '[data-lexical-editor="true"]',
      '[data-composer-seat] [role="textbox"][contenteditable="true"]',
      '[data-composer-seat] textarea:not([disabled])',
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
        if (!el || el.closest?.(DSH_OWN_UI_SELECTOR)) continue;
        if (el.closest?.(DSH_ADAPTER_SELECTORS.nonMainComposer)) continue;
        if (isElVisible(el)) return el;
        if (!fallback) fallback = el;
      }
    }
    return fallback;
  }

  function findDshMainComposerContainer() {
    const input = findDshComposerEditableInput();
    if (!input) {
      const directCard = document.querySelector?.('[data-composer-card]');
      if (directCard && !directCard.closest?.(DSH_OWN_UI_SELECTOR)) return directCard;
      const direct = document.querySelector?.('[data-composer-seat]');
      return direct && !direct.closest?.(DSH_OWN_UI_SELECTOR) ? direct : null;
    }
    const card = input.closest?.('[data-composer-card]');
    if (card && !card.closest?.(DSH_OWN_UI_SELECTOR)) return card;
    const seat = input.closest?.('[data-composer-seat]');
    if (seat && !seat.closest?.(DSH_OWN_UI_SELECTOR)) return seat;
    const form = input.closest?.('form');
    if (form && !form.closest?.(DSH_OWN_UI_SELECTOR)) return form;
    const surface = input.closest?.('[data-composer-surface], [data-composer-container], [data-composer-input]');
    if (surface && !surface.closest?.(DSH_OWN_UI_SELECTOR)) return surface;
    let cur = input.parentElement;
    for (let depth = 0; depth < 3 && cur; depth += 1) {
      if (cur.querySelector?.('button')) return cur;
      cur = cur.parentElement;
    }
    return input.parentElement || input;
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

  function findDshVoiceActivityRow() {
    const input = findDshComposerEditableInput();
    const scopes = [];
    const card = input?.closest?.('[data-composer-card]') || document.querySelector?.('[data-composer-card]');
    if (card) scopes.push(card);
    const mainComposer = findDshMainComposerContainer();
    if (mainComposer && !scopes.includes(mainComposer)) scopes.push(mainComposer);
    if (typeof document !== 'undefined') scopes.push(document);

    for (const scope of scopes) {
      if (!scope || !scope.querySelectorAll) continue;
      let rows = [];
      try {
        rows = Array.from(scope.querySelectorAll('[data-voice-activity]'));
      } catch {
        rows = [];
      }
      for (const row of rows) {
        if (!row || row.closest?.(DSH_OWN_UI_SELECTOR)) continue;
        if (row.closest?.(DSH_ADAPTER_SELECTORS.nonMainComposer)) continue;
        if (isElVisible(row)) return row;
      }
    }
    return null;
  }

  function isDshVoiceCancelBtn(btn) {
    if (!btn) return false;
    const label = `${btn.getAttribute?.('aria-label') || ''} ${btn.getAttribute?.('title') || ''}`;
    if (/(?:取消|丢弃|cancel|discard)/i.test(label)) return true;
    try {
      if (btn.querySelector?.('svg[data-icon*="close"], svg[class*="close"]')) return true;
    } catch {}
    return false;
  }

  function findDshVoiceStopButton(activityRow) {
    if (!activityRow || !activityRow.querySelectorAll) return null;
    const buttons = Array.from(activityRow.querySelectorAll('button'));
    for (const btn of buttons) {
      if (!btn || btn.closest?.(DSH_OWN_UI_SELECTOR) || !isElVisible(btn)) continue;
      if (isDshVoiceCancelBtn(btn)) continue;
      const label = `${btn.getAttribute?.('aria-label') || ''} ${btn.getAttribute?.('title') || ''}`;
      if (/(?:停止|结束|完成|stop|finish)/i.test(label)) return btn;
      try {
        if (btn.querySelector?.('svg[data-icon*="stop"], svg[class*="stop"]')) return btn;
      } catch {}
    }
    return null;
  }

  function findDshVoiceCancelButton(activityRow) {
    if (!activityRow || !activityRow.querySelectorAll) return null;
    const buttons = Array.from(activityRow.querySelectorAll('button'));
    for (const btn of buttons) {
      if (!btn || btn.closest?.(DSH_OWN_UI_SELECTOR) || !isElVisible(btn)) continue;
      if (isDshVoiceCancelBtn(btn)) return btn;
    }
    return null;
  }

  function findDshNativeVoiceButton() {
    // Active DSH VoiceInput unmounts .pn0E2q_trigger and mounts [data-voice-activity] captureRow
    const activityRow = findDshVoiceActivityRow();
    if (activityRow) {
      const stopBtn = findDshVoiceStopButton(activityRow);
      if (stopBtn) return stopBtn;
      const phase = String(activityRow.getAttribute?.('data-voice-activity') || '').trim().toLowerCase();
      if (phase === 'recording' || phase === 'requesting' || phase === 'transcribing') {
        return null;
      }
    }

    const input = findDshComposerEditableInput();
    const scope =
      input?.closest?.('[data-composer-card]') ||
      document.querySelector?.('[data-composer-card]') ||
      findDshMainComposerContainer();
    if (!scope || !scope.querySelectorAll) return null;

    try {
      const directNodes = scope.querySelectorAll(
        'button[aria-label*="开始录音"], button[aria-label*="停止并识别"], button[aria-label*="停止录音"], button[aria-label*="完成录音"], button[aria-label*="结束录音"], button[class*="pn0E2q_trigger"]'
      );
      for (const btn of directNodes) {
        if (!btn || btn.closest?.(DSH_OWN_UI_SELECTOR)) continue;
        const aria = `${btn.getAttribute?.('aria-label') || ''} ${btn.getAttribute?.('title') || ''}`;
        if (/(?:停止生成|停止响应|停止任务|取消生成|发送|stop generating|stop response|stop task|send)/i.test(aria)) continue;
        if (isElVisible(btn)) return btn;
      }
    } catch {}

    const buttons = Array.from(scope.querySelectorAll('button'));
    for (const btn of buttons) {
      if (!btn || btn.closest?.(DSH_OWN_UI_SELECTOR)) continue;
      if (!isElVisible(btn)) continue;
      const aria = String(btn.getAttribute?.('aria-label') || '');
      const cls = typeof btn.className === 'string' ? btn.className : String(btn.getAttribute?.('class') || '');
      if (/(?:开始录音|停止并识别|停止录音|完成录音|结束录音|start recording|stop recording)/i.test(aria) || cls.includes('pn0E2q_trigger')) {
        return btn;
      }
    }
    return null;
  }

  function readDshVoiceFiberState(node, out) {
    if (!node) return;
    try {
      const fiberKey = Object.keys(node).find((k) => k.startsWith('__reactFiber'));
      if (!fiberKey) return;
      let f = resolveCurrentReactFiber(node[fiberKey]);
      for (let i = 0; i < 16 && f; i += 1) {
        const props = f.memoizedProps;
        if (props && typeof props === 'object') {
          const hasVoiceContext =
            'isRecording' in props ||
            'recording' in props ||
            'isListening' in props ||
            'isDictating' in props ||
            'isStarting' in props ||
            'isTranscribing' in props ||
            'isFinalizing' in props ||
            'audioPhase' in props ||
            'recordingState' in props ||
            'voiceState' in props ||
            typeof props.stopRecording === 'function' ||
            typeof props.cancelRecording === 'function' ||
            typeof props.onStopRecording === 'function' ||
            typeof props.onCancelRecording === 'function' ||
            typeof props.startRecording === 'function';

          if (out.audioPhase === null) {
            if (typeof props.audioPhase === 'string') {
              out.audioPhase = props.audioPhase;
            } else if (typeof props.recordingState === 'string' || typeof props.voiceState === 'string') {
              const rawState = String(props.recordingState || props.voiceState || '').toLowerCase();
              if (/(?:^|[\s_-])(?:transcribing|finalizing|processing|submitting)(?:$|[\s_-])/.test(rawState)) out.audioPhase = 'finalizing';
              else if (/(?:^|[\s_-])(?:recording|listening|dictating|starting|active|live)(?:$|[\s_-])/.test(rawState)) out.audioPhase = 'recording';
              else if (/(?:^|[\s_-])(?:idle|ready|stopped|inactive|none|off)(?:$|[\s_-])/.test(rawState)) out.audioPhase = 'idle';
            } else if (props.isTranscribing === true || props.isFinalizing === true) {
              out.audioPhase = 'finalizing';
            } else if (
              props.isRecording === true ||
              props.recording === true ||
              props.isListening === true ||
              props.isDictating === true ||
              props.isStarting === true
            ) {
              out.audioPhase = 'recording';
            } else if (
              props.isRecording === false ||
              props.recording === false ||
              props.isListening === false ||
              props.isDictating === false
            ) {
              out.audioPhase = 'idle';
            }
          }

          if (!out.cancelRecording) {
            if (typeof props.cancelRecording === 'function') out.cancelRecording = props.cancelRecording;
            else if (typeof props.onCancelRecording === 'function') out.cancelRecording = props.onCancelRecording;
            else if (hasVoiceContext && typeof props.cancel === 'function') out.cancelRecording = props.cancel;
          }
          if (!out.stopRecording) {
            if (typeof props.stopRecording === 'function') out.stopRecording = props.stopRecording;
            else if (typeof props.onStopRecording === 'function') out.stopRecording = props.onStopRecording;
            else if (hasVoiceContext && typeof props.stop === 'function') out.stopRecording = props.stop;
          }
          if (!out.startRecording) {
            if (typeof props.startRecording === 'function') out.startRecording = props.startRecording;
            else if (typeof props.onStartRecording === 'function') out.startRecording = props.onStartRecording;
          }
          if (out.audioPhase !== null && out.cancelRecording && out.stopRecording) break;
        }
        f = f.return;
      }
    } catch {}
  }

  function getDshNativeVoiceActions(btn) {
    const out = { audioPhase: null, cancelRecording: null, stopRecording: null, startRecording: null };
    // Check live [data-voice-activity] row BEFORE bailing on a disconnected start button reference
    const activityRow = findDshVoiceActivityRow();
    if (activityRow) {
      const phase = String(activityRow.getAttribute?.('data-voice-activity') || '').trim().toLowerCase();
      if (phase === 'requesting' || phase === 'recording') {
        out.audioPhase = 'recording';
      } else if (phase === 'transcribing' || phase === 'finalizing' || phase === 'processing') {
        out.audioPhase = 'finalizing';
      } else if (phase === 'feedback' || phase === 'idle') {
        out.audioPhase = 'idle';
      }
      const stopBtn = findDshVoiceStopButton(activityRow);
      const cancelBtn = findDshVoiceCancelButton(activityRow);
      if (stopBtn) {
        out.stopRecording = () => stopBtn.click();
      } else if (phase === 'requesting' && cancelBtn) {
        out.stopRecording = () => cancelBtn.click();
      }
      if (cancelBtn) {
        out.cancelRecording = () => cancelBtn.click();
      }
      readDshVoiceFiberState(stopBtn || cancelBtn || activityRow, out);
      if (!out.cancelRecording && out.stopRecording) {
        out.cancelRecording = out.stopRecording;
      }
      return out;
    }

    if (btn && btn.isConnected === false) return out;
    const targetBtn = btn || findDshNativeVoiceButton();
    if (targetBtn) {
      readDshVoiceFiberState(targetBtn, out);
    }
    if (out.audioPhase === null && targetBtn) {
      const label = `${targetBtn.getAttribute?.('aria-label') || ''} ${targetBtn.getAttribute?.('title') || ''}`;
      if (/(?:停止|结束|完成|stop)/i.test(label) || targetBtn.getAttribute?.('aria-pressed') === 'true' || targetBtn.getAttribute?.('data-active') === 'true') {
        out.audioPhase = 'recording';
      } else if (/(?:转写|识别中|transcrib|finaliz|process)/i.test(label)) {
        out.audioPhase = 'finalizing';
      } else if (/(?:开始录音|start recording)/i.test(label)) {
        out.audioPhase = 'idle';
      }
    }
    if (!out.cancelRecording && out.stopRecording) {
      out.cancelRecording = out.stopRecording;
    }
    return out;
  }

  function isDshNativeVoiceRecording(btn) {
    const activityRow = findDshVoiceActivityRow();
    if (activityRow) {
      const phase = String(activityRow.getAttribute?.('data-voice-activity') || '').trim().toLowerCase();
      if (phase === 'recording' || phase === 'requesting') return true;
      if (phase === 'transcribing' || phase === 'finalizing' || phase === 'processing' || phase === 'feedback' || phase === 'idle') {
        return false;
      }
    }
    if (!btn || btn.isConnected === false) return false;
    const label = `${btn.getAttribute?.('aria-label') || ''} ${btn.getAttribute?.('title') || ''}`;
    if (/(?:停止|结束|完成|stop)/i.test(label)) return true;
    if (btn.getAttribute?.('aria-pressed') === 'true') return true;
    if (btn.getAttribute?.('data-active') === 'true' || btn.getAttribute?.('data-recording') === 'true') return true;
    const actions = getDshNativeVoiceActions(btn);
    return actions.audioPhase === 'recording';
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

  function findDshComposerSendButton() {
    const scope = findDshMainComposerContainer();
    if (!scope || !scope.querySelectorAll) return null;

    const isExcluded = (btn) => {
      if (!btn || btn.closest?.(DSH_OWN_UI_SELECTOR)) return true;
      const tid = String(btn.getAttribute?.('data-testid') || '').toLowerCase();
      if (
        /(?:stop|cancel|abort|voice|mic|microphone|attach|upload|file|image|model|mode|permission|search|think|tool|more|menu|option|setting|feedback|report|bug|share|export|copy)/.test(
          tid
        )
      ) {
        return true;
      }
      const label = `${btn.getAttribute?.('aria-label') || ''} ${btn.getAttribute?.('title') || ''} ${btn.textContent || ''}`;
      if (
        /(?:voice|mic|microphone|attach|upload|file|image|model|permission|mode|cancel|stop|abort|search|think|more|menu|option|setting|feedback|report|bug|share|export|copy|语音|麦克风|附件|上传|模型|权限|模式|取消|停止|中止|搜索|深度思考|更多|菜单|选项|设置|反馈|举报|分享|导出|复制)/i.test(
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

  function findDshMainComposerFooter() {
    const scope = findDshMainComposerContainer();
    if (!scope) return null;
    const explicitFooter = scope.querySelector?.('[data-composer-footer]');
    if (explicitFooter && !explicitFooter.closest?.(DSH_OWN_UI_SELECTOR)) return explicitFooter;
    const sendBtn = findDshComposerSendButton();
    if (sendBtn && sendBtn.parentElement && scope.contains?.(sendBtn.parentElement)) {
      return sendBtn.parentElement;
    }
    return scope;
  }

  function findDshChatPaneElement() {
    try {
      for (const sel of ['[data-conversation-scroll]', '[data-conversation-content]', '[data-chat-history]', 'main, [role="main"]']) {
        const el = document.querySelector?.(sel);
        if (el && el.isConnected) return el;
      }
    } catch {}
    return null;
  }

  function normalizeDraftText(raw) {
    const cleaned = String(raw ?? '')
      .replace(/[\u200B\uFEFF]/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/^[ \t\n]+|[ \t\n]+$/g, '');
    return cleaned;
  }

  function readDshComposerDraftText(input) {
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

  function createClipboardData(text) {
    if (typeof DataTransfer === 'function') {
      try {
        const dt = new DataTransfer();
        dt.setData('text/plain', text);
        return dt;
      } catch {}
    }
    const store = new Map([['text/plain', text]]);
    return {
      types: ['text/plain'],
      getData(type) {
        if (store.has(type)) return store.get(type);
        if (type === 'text') return text;
        return '';
      },
      setData(type, val) {
        store.set(String(type), String(val ?? ''));
      },
    };
  }

  function createPasteEvent(text) {
    const dt = createClipboardData(text);
    let pasteEv = null;
    if (typeof ClipboardEvent === 'function') {
      try {
        pasteEv = new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        });
      } catch {}
    }
    if (!pasteEv) {
      pasteEv = new Event('paste', { bubbles: true, cancelable: true });
    }
    if (!pasteEv.clipboardData) {
      try {
        Object.defineProperty(pasteEv, 'clipboardData', { value: dt, configurable: true });
      } catch {}
    }
    return pasteEv;
  }

  function dispatchLexicalInputEvent(input, type, inputType, data, cancelable = false) {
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

  function writeTextIntoDshLexical(input, text) {
    if (!input) return false;
    const str = String(text ?? '');
    try {
      input.focus?.();
      if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
        const proto = input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(input, str);
        else input.value = str;
        dispatchLexicalInputEvent(input, 'input', 'insertText', str, false);
        input.setSelectionRange?.(str.length, str.length);
        return true;
      }

      const targetComparable = normalizeComparable(str);
      selectAllContent(input);

      // 1. Primary path: ClipboardEvent('paste', { clipboardData }) — Lexical natively parses multi-line text into EditorState
      if (str.length > 0) {
        try {
          const pasteEv = createPasteEvent(str);
          const notCanceled = input.dispatchEvent?.(pasteEv);
          const afterPaste = normalizeComparable(readDshComposerDraftText(input));
          if (!notCanceled || pasteEv.defaultPrevented || afterPaste === targetComparable) {
            return true;
          }
        } catch {}
      }

      // 2. Secondary path: cancelable InputEvent('beforeinput', { inputType: 'insertText' | 'deleteContentBackward', data })
      const beforeEv = dispatchLexicalInputEvent(
        input,
        'beforeinput',
        str.length > 0 ? 'insertText' : 'deleteContentBackward',
        str.length > 0 ? str : null,
        true
      );
      if (
        beforeEv.defaultPrevented ||
        (str.length > 0
          ? normalizeComparable(readDshComposerDraftText(input)) === targetComparable
          : readDshComposerDraftText(input).length === 0)
      ) {
        return true;
      }

      // 3. Fallback path: document.execCommand('insertText' / 'delete')
      try {
        if (typeof document.execCommand === 'function') {
          const cmdOk =
            str.length > 0 ? document.execCommand('insertText', false, str) : document.execCommand('delete', false, null);
          if (cmdOk && normalizeComparable(readDshComposerDraftText(input)) === targetComparable) {
            return true;
          }
        }
      } catch {}

      // 4. Deterministic Selection/Range + <p>/TextNode write + InputEvent('input') fallback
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
      dispatchLexicalInputEvent(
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

  function clearDshLexicalInput(input, origEditorState = null) {
    if (!input) return false;
    try {
      const lexicalEditor = input.__lexicalEditor;
      if (lexicalEditor && origEditorState && typeof lexicalEditor.setEditorState === 'function') {
        try {
          lexicalEditor.setEditorState(origEditorState, { tag: 'skip-dom-selection' });
        } catch {
          lexicalEditor.setEditorState(origEditorState);
        }
        return true;
      }
    } catch {}
    return writeTextIntoDshLexical(input, '');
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
          name: 'dsh',
          selectors: DSH_ADAPTER_SELECTORS,
          ownRootAttributes: { 'data-text-interaction-exclude': 'true' },
          isHostSupportedWindow: isDshHostSupportedWindow,
          extractConversationId: resolveConversationId,
          findResponseContainers: findDshResponseContainers,
          findUserMessageRawElement: findDshUserMessageRawElement,
          findComposerEditableInput: findDshComposerEditableInput,
          findMainComposerContainer: findDshMainComposerContainer,
          findMainComposerFooter: findDshMainComposerFooter,
          findComposerSendButton: findDshComposerSendButton,
          findNativeVoiceButton: findDshNativeVoiceButton,
          isNativeVoiceRecording: isDshNativeVoiceRecording,
          getNativeVoiceActions: getDshNativeVoiceActions,
          findChatPaneElement: findDshChatPaneElement,
          readComposerDraftText: readDshComposerDraftText,
          writeTextIntoComposer: writeTextIntoDshLexical,
          clearComposerInput: clearDshLexicalInput,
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
      adapter: 'dsh',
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
