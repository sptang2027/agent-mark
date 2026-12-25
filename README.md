<div align="center">
  <h1>agent-mark</h1>
  <p><b>Non-occluding inline long-form annotations for desktop AI coding agents — supporting Antigravity Desktop, Codex Desktop &amp; DeepSeek Harness Desktop.</b></p>
  <p>Click any paragraph, nested list item, or highlighted phrase to annotate in a side popover without covering the text. Supports native voice dictation mirroring, image/file attachments, per-note quote modes, and 4 standalone themes (Apollo / Mint / Sky / System).<br>Zero dependencies. Zero app patching. 100% local.</p>
  <p>
    <a href="./README.md"><b>English</b></a> ·
    <a href="./README.zh-CN.md">简体中文</a>
  </p>
  <p>
    <a href="#theme-showcase">Themes</a> ·
    <a href="#install">Install</a> ·
    <a href="#architecture--roadmap">Architecture &amp; Roadmap</a> ·
    <a href="#companion-trio-find--mark--remember">Find / Mark / Remember</a> ·
    <a href="#coexistence--migration">Coexistence &amp; Migration</a>
  </p>
</div>

<p align="center">
  <img src="./docs/screenshots/theme-apollo.png" alt="agent-mark — Apollo theme non-occluding side annotation popover, inline note strip, 4-theme swatches, and session notes drawer" width="100%" />
  <br />
  <sub><em>Apollo theme preview (synthetic demo data): inline numbered note strip, non-occluding side editor with header 4-theme swatches, and bottom session notes bar.</em></sub>
</p>

---

## Theme Showcase

Switch between **4 standalone themes** (all light/dark adaptive) directly from the 4-dot swatch pill in the editor header or session-notes drawer — no companion plugin required:

| Apollo (Warm Console) | Mint (Editorial Paper) |
| :---: | :---: |
| ![agent-mark Apollo theme](./docs/screenshots/theme-apollo.png) | ![agent-mark Mint theme](./docs/screenshots/theme-mint.png) |
| **Sky (Ivory &amp; Cobalt)** | **System (Light / Dark Adaptive)** |
| ![agent-mark Sky theme](./docs/screenshots/theme-sky.png) | ![agent-mark System theme](./docs/screenshots/theme-glass.png) |

---

## Why agent-mark?

AI agents often return long, structured plans, diffs, and specs. Replying in one bottom text box forces you to copy-paste quotes back and forth or write vague instructions like "change the third bullet in section two".

**agent-mark** turns any desktop AI response into a calm, non-occluding review surface — forming the **Find / Mark / Remember** companion trio alongside [**agent-finder**](https://github.com/sptang2027/agent-finder) (Find) and [**seen-it**](https://github.com/sptang2027/seen-it) (Remember).

| Feature | What it solves | Highlights |
| --- | --- | --- |
| **Non-Occluding Side Popover &amp; Inline Strips** | Popups covering the exact sentence you are reviewing | Reserves dedicated right-side margin, opens directly at its final clamped position with zero vertical bounce, and collapses into crisp numbered note strips right below each paragraph, compact nested list item, or composite blockquote |
| **3 Flexible Quote Modes** | Wasting context window on full quotes vs. losing precision | Default **Short Anchor** (`head…tail`), **Notes Only** (clean numbered points), or **Full Quote** (verbatim multi-line quote) — set globally or overridden per note |
| **Voice Mirroring &amp; Attachments** | Dictating or attaching reference screenshots per point | Reuses native desktop voice dictation while masking the main composer so zero ghost text leaks; supports pasting, dragging, or picking images and files per note |
| **4 Standalone Themes (Zero Companion Required)** | Wanting consistent visual polish across desktop clients | Switch **Apollo**, **Mint**, **Sky**, or **System** directly from the 4-dot swatch pill in the popover or session-notes drawer header (or `window.__agentMarkSetUiTheme(theme)`), persisted in `localStorage['agentMarkUiThemeV1']` with cross-tab sync |
| **Collapsible Sent-Message Cards** | Raw annotation payloads cluttering chat history | Automatically folds sent annotation bundles (including Codex markdown `<br>` / `<p>` rendered user bubbles) into clean, collapsible cards while preserving the underlying message intact |
| **Zero-Patch &amp; Seamless Coexistence** | Patching `app.asar` breaks macOS code signatures | Never modifies `/Applications/Antigravity.app`, `/Applications/ChatGPT.app`, or `/Applications/DeepSeek Harness.app`; shares cold-start relaunch locks with **AGY Plus** and **agent-finder**, and auto-bridges search results from **agent-finder** |

---

## Companion Trio: Find · Mark · Remember

Each tool is standalone and modular — install one or combine all three:

| Role | Tool | What it does |
| --- | --- | --- |
| **Find** | [**agent-finder**](https://github.com/sptang2027/agent-finder) | Edge-reveal fisheye timeline, pre-compact history recovery &amp; cross-conversation full-text search |
| **Mark** | **agent-mark** *(this repo)* | Non-occluding inline paragraph/selection annotations, voice mirroring, image/file attachments &amp; structured reply assembly |
| **Remember** | [**seen-it**](https://github.com/sptang2027/seen-it) | Local AI memory for watched videos, docs, reference images &amp; repos so agents stop re-fetching |
| **Monitor** | [**agy-plus**](https://github.com/sptang2027/agy-plus) | Optional Antigravity dual-ring quota/context monitor, Google AI Studio API spend tracker &amp; smart `/compact` reminders |
| **Locale** | [**agy-zh**](https://github.com/sptang2027/agy-zh) | Optional real-time lossless Chinese/English UI localization for Antigravity Desktop &amp; IDE |

---

## Architecture &amp; Roadmap

`agent-mark` cleanly separates the pure annotation core, the shared UI layer, and per-host desktop adapters:

```text
agent-mark/
├── src/
│   ├── core/annotator-core.js         # Pure zero-DOM core: ordering, anchors, prompt assembly, parser & store
│   ├── ui/annotator-ui.js             # Shared UI: side popover, inline strips, voice mirror, 4 themes & adapter hooks
│   └── adapters/
│       ├── antigravity/               # Antigravity Desktop adapter + shared multi-client CDP daemon
│       │   ├── overlay-entry.js       # Isolated window.__agentMark* runtime + neutral bridge
│       │   ├── relaunch-lock.mjs      # Shared cold-start locks (45s TTL + .reap atomic reclaim)
│       │   ├── apps.mjs / targets.mjs # Process-tree, bundle & origin allowlist checks
│       │   └── cdp-daemon.mjs / cli.mjs
│       ├── codex/                     # Codex Desktop (/Applications/ChatGPT.app) adapter
│       │   ├── app.mjs                # Bundle verification & DevToolsActivePort discovery
│       │   └── overlay-entry.js       # app://-/ guarded runtime, transcript & ProseMirror adapter
│       └── dsh/                       # DeepSeek Harness (/Applications/DeepSeek Harness.app) adapter
│           ├── app.mjs                # Bundle ID verification & @deepseek-ai/dsh-desktop DevToolsActivePort
│           └── overlay-entry.js       # dsh-app://app/ guarded runtime, text-interaction exclude & Lexical adapter
├── tools/build.mjs                    # Zero-dependency bundler (`am-ag-<12>`, `am-cx-<12>`, `am-dsh-<12>`, --check)
├── mac/                               # LaunchAgent, install / update / uninstall scripts
└── tests/                             # Node.js 22 native regression suite
```

### Multi-Desktop Support Roadmap

| Desktop Client | Priority / Status | Technical Assessment |
| --- | --- | --- |
| **Antigravity Desktop** (macOS) | ✅ Ready | Zero-patch event-driven loopback CDP; full paragraph/selection, voice mirroring, attachments &amp; `agent-finder` bridge |
| **Codex Desktop** (`/Applications/ChatGPT.app`) | ✅ Ready | Zero-patch loopback CDP via `DevToolsActivePort`, strict `app://-/` runtime guard, semantic transcript detection, ProseMirror composer sync &amp; `agent-finder` bridge |
| **DeepSeek Harness** (`/Applications/DeepSeek Harness.app`) | ✅ Ready | Zero-patch loopback CDP via `@deepseek-ai/dsh-desktop/DevToolsActivePort`, strict `dsh-app://app/` runtime guard, `data-text-interaction-exclude="true"` host isolation, Lexical composer sync &amp; `agent-finder` bridge |

> **Scope note:** `agent-mark` focuses exclusively on desktop GUI agent clients where zero-patch inline DOM annotation adds real ergonomic value. Claude and CLI-only clients are intentionally out of scope.

---

## Privacy &amp; Security

- **100% local**: Drafts, preferences, and attachments stay strictly on your machine (`localStorage` + in-memory `File` handles). No cloud calls, no analytics, no telemetry.
- **Loopback-only CDP**: Attaches exclusively to `127.0.0.1` on the debugging port owned by the verified Antigravity Desktop, Codex Desktop, or DeepSeek Harness Desktop process, with strict WebSocket URL, target allowlist, and in-page origin guards (`app://-/` for Codex, `dsh-app://app/` for DeepSeek Harness).
- **Zero dependencies**: Built purely on Node.js 22+ standard library.

---

## Install

### Requirements
- **macOS 13+** (Apple Silicon or Intel)
- **Node.js 22+**
- **Antigravity Desktop** (`/Applications/Antigravity.app` or `~/Applications/Antigravity.app`), **Codex Desktop** (`/Applications/ChatGPT.app` or `~/Applications/ChatGPT.app`, Bundle ID `com.openai.codex`), and/or **DeepSeek Harness Desktop** (`/Applications/DeepSeek Harness.app` or `~/Applications/DeepSeek Harness.app`, Bundle ID `com.deepseek.dsh`) — installing works if any supported client is present, and one daemon watches all three automatically.

### Option 1: CLI (Recommended)

```bash
cd ~
git clone https://github.com/sptang2027/agent-mark.git
cd agent-mark
chmod +x mac/install.sh Install-Agent-Mark.command Update-Agent-Mark.command Uninstall-Agent-Mark.command
./mac/install.sh
```

> Keep the cloned folder in a permanent location (not `/tmp`) because the macOS LaunchAgent references it directly.

### Option 2: Double-Click
Double-click **`Install-Agent-Mark.command`** (right-click → Open if macOS prompts about an unidentified developer).

### Option 3: Let Your AI Agent Install It
Send this repository URL to your coding agent:

> Install https://github.com/sptang2027/agent-mark following its `AGENTS.md`.

### Why does the app restart once on cold launch?
macOS forces a 3-way trade-off between (1) keeping the original code signature untouched, (2) launching from the original Dock icon, and (3) never restarting once on cold launch. **agent-mark** preserves (1) and (2): when Antigravity, Codex, or DeepSeek Harness Desktop starts without `--remote-debugging-port`, the daemon gracefully relaunches it once with `--remote-debugging-port=0` in 3–10 seconds (and never sends `SIGTERM` if graceful quit fails or times out).

---

## Coexistence &amp; Migration

- **Automatic `agent-finder` bridge**: Exposes neutral `window.__agentMarkBridge` (`{ isPanelOpen, addExternalNote, getUiTheme, getLang, setUiTheme, version: '1' }`) and mounts `window.__agAnnotatorBridge` as a compatibility alias when absent, so search results in `agent-finder` automatically gain one-click **Annotate / Add Note**.
- **Lossless migration from AGY Plus**: Automatically reads existing drafts from `agZhAnnotations:<conversationId>`, quote mode from `agZhAnnotQuoteModeV2`, and theme fallback from `agZhUiThemeV1` — zero lost drafts on upgrade.
- **Strict DOM isolation**: Owned root nodes carry `data-agent-mark-own="1"` (plus `data-ag-zh-ui="1"` so translation overlays skip them, and `data-text-interaction-exclude="true"` on DeepSeek Harness so host selection layers never conflict); hot reloads only touch `data-agent-mark-own="1"` nodes.
- **Shared relaunch locks**: Uses `${os.tmpdir()}/antigravity-cdp-relaunch-desktop.lock` for Antigravity, `${os.tmpdir()}/agent-cdp-relaunch-codex.lock` for Codex Desktop, and `${os.tmpdir()}/agent-cdp-relaunch-dsh.lock` for DeepSeek Harness Desktop (45s TTL + atomic `.reap` reclaim) so running alongside `AGY Plus` and `agent-finder` never double-restarts any app.

---

## Useful Commands

| Action | Command | Launcher |
| --- | --- | --- |
| Check status (read-only) | `node mac/bin/agent-mark.js --status` | — |
| Install | `./mac/install.sh` | `Install-Agent-Mark.command` |
| Update | `./mac/update.sh` | `Update-Agent-Mark.command` |
| Uninstall | `./mac/uninstall.sh` | `Uninstall-Agent-Mark.command` |
| Verify LaunchAgent | `launchctl list \| grep agent-mark` | — |

## Development

```bash
node tools/build.mjs                               # Build mac/bin/overlay.generated.mjs
node tools/build.mjs --check                       # Verify build matches src/
node --test --test-timeout=30000 tests/*.test.mjs  # Run regression tests
```

## License

Licensed under the [MIT License](./LICENSE). Unofficial community project; not affiliated with Google, DeepSeek, or OpenAI.
