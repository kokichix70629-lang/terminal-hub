#!/bin/bash
# Terminal Hub を、この Mac のログイン時に自動で起動するよう設定する。
# 解除: ./uninstall-autostart.sh      別のポートにする: PORT=4780 ./install-autostart.sh
set -e

if [ "$(uname)" != "Darwin" ]; then echo "エラー: macOS 専用です。"; exit 1; fi

LABEL=com.terminal-hub
PORT="${PORT:-4777}"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DIR="$(cd "$(dirname "$0")" && pwd)"
NODE="$(command -v node || true)"

if [ -z "$NODE" ]; then
  echo "エラー: Node.js が見つかりません。https://nodejs.org から入れてください(18 以上)。"; exit 1
fi
MAJOR="$("$NODE" -p 'process.versions.node.split(".")[0]')"
if [ "$MAJOR" -lt 18 ]; then
  echo "エラー: Node.js $MAJOR は古すぎます。18 以上が必要です。"; exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents"
mkdir -p -m 700 "$HOME/.terminal-hub"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$DIR/server.js</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>PORT</key><string>$PORT</string>
  </dict>
  <key>StandardOutPath</key><string>$HOME/.terminal-hub/server.log</string>
  <key>StandardErrorPath</key><string>$HOME/.terminal-hub/server.log</string>
</dict></plist>
PL
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

echo "OK: 自動起動を設定しました。"
echo "  開く:   http://localhost:$PORT   (この Mac の中だけで動きます)"
echo "  初回は、macOS が「Terminal の制御を許可しますか?」と聞きます。「OK」を選んでください。"
