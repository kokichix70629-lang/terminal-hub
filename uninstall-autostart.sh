#!/bin/bash
# 自動起動を解除する。記録(~/.terminal-hub)は消さない。
LABEL=com.terminal-hub
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "OK: 自動起動を解除しました。"
echo "記録も消すには:  rm -rf ~/.terminal-hub"
