#!/usr/bin/env node
'use strict';

/**
 * agent-mark unified CLI entry point (macOS LaunchAgent & manual usage).
 * Supports Antigravity Desktop, Codex Desktop, and DeepSeek Harness Desktop simultaneously.
 *   node mac/bin/agent-mark.js --watch
 *   node mac/bin/agent-mark.js --status
 *   node mac/bin/agent-mark.js
 */
const path = require('path');
const { pathToFileURL } = require('url');

(async () => {
  const cliUrl = pathToFileURL(path.resolve(__dirname, '../../src/adapters/antigravity/cli.mjs')).href;
  const overlayUrl = pathToFileURL(path.resolve(__dirname, './overlay.generated.mjs')).href;

  const [{ runCli }, overlay] = await Promise.all([import(cliUrl), import(overlayUrl)]);

  await runCli(process.argv.slice(2), {
    overlay: overlay.OVERLAY_SOURCE,
    fingerprint: overlay.OVERLAY_FINGERPRINT,
    bundles: overlay.OVERLAYS,
  });
})().catch((err) => {
  console.error('[agent-mark] Failed to start:', err && err.stack ? err.stack : err);
  process.exit(1);
});
