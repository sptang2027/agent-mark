#!/bin/zsh
if [ -z "${ZSH_VERSION:-}" ]; then exec /bin/zsh "$0" "$@"; fi
# agent-mark · macOS installer (zero-dependency, zero-patch)
set -euo pipefail

ROOT="${0:A:h}"            # .../mac
REPO_ROOT="${ROOT:h}"      # repository root
LABEL="com.sptang.agent-mark"
PLIST_NAME="$LABEL.plist"
SRC_PLIST="$ROOT/launchagents/$PLIST_NAME"
DEST_PLIST="$HOME/Library/LaunchAgents/$PLIST_NAME"
BIN_SCRIPT="$ROOT/bin/agent-mark.js"
GENERATED_OVERLAY="$ROOT/bin/overlay.generated.mjs"
LOG_DIR="$ROOT/logs"

say() { printf '%s\n' "$*"; }
die() { printf '\n❌ Error: %s\n' "$*" >&2; exit 1; }

say "== agent-mark Installer (macOS · Antigravity / Codex / DeepSeek Harness) =="

# 1) Platform check
if [[ "$(uname -s)" != "Darwin" ]]; then
  die "agent-mark currently supports macOS only (detected: $(uname -s))."
fi

# 2) Locate supported desktop clients (Antigravity Desktop, Codex Desktop, and/or DeepSeek Harness Desktop)
AGY_APP_DIR=""
for _d in "/Applications/Antigravity.app" "$HOME/Applications/Antigravity.app"; do
  if [[ -d "$_d" ]]; then AGY_APP_DIR="$_d"; break; fi
done

CODEX_APP_DIR=""
for _d in "/Applications/ChatGPT.app" "$HOME/Applications/ChatGPT.app"; do
  if [[ -d "$_d" ]]; then
    if [[ -d "$_d/Contents/Frameworks/Codex Framework.framework" ]]; then
      CODEX_APP_DIR="$_d"
      break
    fi
    if [[ -f "$_d/Contents/Info.plist" ]]; then
      _bid="$(plutil -extract CFBundleIdentifier raw "$_d/Contents/Info.plist" 2>/dev/null || true)"
      if [[ "$_bid" == "com.openai.codex" ]]; then
        CODEX_APP_DIR="$_d"
        break
      fi
    fi
  fi
done

DSH_APP_DIR=""
for _d in "/Applications/DeepSeek Harness.app" "$HOME/Applications/DeepSeek Harness.app"; do
  if [[ -d "$_d" && -f "$_d/Contents/Info.plist" ]]; then
    _bid="$(plutil -extract CFBundleIdentifier raw "$_d/Contents/Info.plist" 2>/dev/null || true)"
    if [[ "$_bid" == "com.deepseek.dsh" ]]; then
      DSH_APP_DIR="$_d"
      break
    fi
  fi
done

if [[ -z "$AGY_APP_DIR" && -z "$CODEX_APP_DIR" && -z "$DSH_APP_DIR" ]]; then
  die "Could not find Antigravity.app, Codex Desktop (ChatGPT.app / com.openai.codex), or DeepSeek Harness.app (com.deepseek.dsh) in /Applications or ~/Applications."
fi
[[ -n "$AGY_APP_DIR" ]] && say "✅ Found Antigravity Desktop: $AGY_APP_DIR"
[[ -n "$CODEX_APP_DIR" ]] && say "✅ Found Codex Desktop: $CODEX_APP_DIR"
[[ -n "$DSH_APP_DIR" ]] && say "✅ Found DeepSeek Harness Desktop: $DSH_APP_DIR"

# 3) Node.js 22+
NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  for _c in /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" "$HOME/.local/bin/node"; do
    if [[ -x "$_c" ]]; then NODE_BIN="$_c"; break; fi
  done
fi
if [[ -z "$NODE_BIN" ]]; then
  _nvm_bin=$(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -1 || true)
  [[ -n "$_nvm_bin" ]] && NODE_BIN="$_nvm_bin"
fi
[[ -n "$NODE_BIN" ]] || die "Node.js 22+ is required. Install from https://nodejs.org"
NODE_MAJOR="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if (( ${NODE_MAJOR:-0} < 22 )); then
  die "Node.js 22+ is required (found $("$NODE_BIN" -v))."
fi
say "✅ Node.js $("$NODE_BIN" -v)"

# 4) Build overlay bundle if missing
if [[ ! -f "$GENERATED_OVERLAY" && -f "$REPO_ROOT/tools/build.mjs" ]]; then
  say "→ Building overlay bundle…"
  "$NODE_BIN" "$REPO_ROOT/tools/build.mjs"
fi
[[ -f "$GENERATED_OVERLAY" ]] || die "Missing $GENERATED_OVERLAY. Run: node tools/build.mjs"

# 5) Permissions & LaunchAgent registration
mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"
chmod +x "$BIN_SCRIPT" "$REPO_ROOT/tools/build.mjs" \
  "$REPO_ROOT/Install-Agent-Mark.command" \
  "$REPO_ROOT/Update-Agent-Mark.command" \
  "$REPO_ROOT/Uninstall-Agent-Mark.command" 2>/dev/null || true

"$NODE_BIN" -e '
const fs = require("node:fs");
const [src, dest, nodeBin, scriptPath, logDir] = process.argv.slice(1);
const escapeXml = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("\u0027", "&apos;");
const rendered = fs
  .readFileSync(src, "utf8")
  .replaceAll("__NODE_BIN__", () => escapeXml(nodeBin))
  .replaceAll("__AGENT_MARK_SCRIPT__", () => escapeXml(scriptPath))
  .replaceAll("__LOG_DIR__", () => escapeXml(logDir));
fs.writeFileSync(dest, rendered, "utf8");
' "$SRC_PLIST" "$DEST_PLIST" "$NODE_BIN" "$BIN_SCRIPT" "$LOG_DIR"
plutil -lint "$DEST_PLIST" >/dev/null || die "Generated LaunchAgent plist is invalid."

launchctl bootout "gui/$(id -u)" "$DEST_PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$DEST_PLIST"
launchctl kickstart -k "gui/$(id -u)/$LABEL"

STARTED=0
for _i in {1..12}; do
  if launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then
    JOBS_SNAPSHOT="$(launchctl list 2>/dev/null || true)"
    if printf '%s\n' "$JOBS_SNAPSHOT" | awk -v lbl="$LABEL" '$3 == lbl && $1 != "-" { found=1 } END { exit(found ? 0 : 1) }'; then
      STARTED=1
      break
    fi
  fi
  if (( _i < 12 )); then
    sleep 0.5
  fi
done
if (( STARTED == 1 )); then
  say "✅ agent-mark daemon started (LaunchAgent · event-driven CDP)"
else
  die "Daemon failed to start. Check logs: $LOG_DIR/agent-mark.err.log"
fi

say ""
say "🎉 Installation complete!"
say ""
say "Good to know:"
say "  · Antigravity.app, Codex Desktop (ChatGPT.app), and DeepSeek Harness.app were NOT modified (original code signatures intact)."
say "  · On cold launch via the original icon, the daemon automatically restarts the app once within 3–10 seconds with --remote-debugging-port=0 so it can attach over local loopback CDP."
say "  · Coexists seamlessly with AGY Plus & agent-finder (shared relaunch locks + automatic search-to-annotate bridge)."
say "  · Click any AI paragraph or highlight text to annotate; switch between Apollo / Mint / Sky / System right in the popover or notes drawer header."
say ""
say "Useful commands:"
say "  Status:    node mac/bin/agent-mark.js --status"
say "  Update:    ./mac/update.sh"
say "  Uninstall: ./mac/uninstall.sh"
say "  Service:   launchctl list | grep agent-mark"
