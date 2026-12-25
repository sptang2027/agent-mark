#!/bin/zsh
if [ -z "${ZSH_VERSION:-}" ]; then exec /bin/zsh "$0" "$@"; fi
# agent-mark · macOS uninstaller
set -euo pipefail

LABEL="com.sptang.agent-mark"
DEST_PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

launchctl bootout "gui/$(id -u)" "$DEST_PLIST" 2>/dev/null || true
rm -f "$DEST_PLIST"

echo "✅ agent-mark daemon stopped and removed from LaunchAgents."
echo "   Antigravity.app, Codex Desktop (ChatGPT.app), and DeepSeek Harness.app were never modified."
echo "   Note: If AGY Plus or agent-finder is installed, their LaunchAgents were left untouched."
