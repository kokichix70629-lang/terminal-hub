#!/bin/bash
# Mac にログインしたとき、Terminal Hub アプリを、窓を出さずに(メニューバーだけに)起動する。
# 使い方: ./install-login.sh [アプリの場所]   解除: ./install-login.sh --remove
# 仕組み: ~/Library/LaunchAgents に、ログイン時に1回だけ「open -g -j」を実行する設定を置く(-j = 隠して起動、-g = 手前に出さない)。
set -e
LABEL=dev.terminalhub.app
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

if [ "${1:-}" = "--remove" ]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "解除しました(アプリ本体は、そのままです)"
  exit 0
fi

APP="${1:-$HOME/Desktop/Terminal Hub.app}"
[ -d "$APP" ] || { echo "アプリが見つかりません: $APP" >&2; exit 1; }
case "$APP" in *\<*|*\>*|*\&*|*\"*) echo "アプリの場所に、使えない文字が含まれています" >&2; exit 1 ;; esac

mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/open</string><string>-g</string><string>-j</string><string>-a</string><string>$APP</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict></plist>
PL
chmod 644 "$PLIST"
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"
echo "登録しました: ログインのたびに、Terminal Hub を、メニューバーに起動します"
