#!/bin/bash
# Terminal Hub の手打ちコマンドの記録(shell/terminal-hub.zsh)を、~/.zshrc に、入れる・外す。
#   ./install-shell-hook.sh --check     何を足すか、見せるだけ(何も変えない)
#   ./install-shell-hook.sh --install   ~/.zshrc に、印つきの4行を足す(元のファイルは、バックアップする)
#   ./install-shell-hook.sh --remove    印つきの部分だけを、取り除く
# ZSHRC=/別の場所 で、対象のファイルを変えられる(試験用)。
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
RC="${ZSHRC:-$HOME/.zshrc}"
BEGIN="# >>> terminal-hub shell hook >>>"
END="# <<< terminal-hub shell hook <<<"
BLOCK="$BEGIN
# 手で打ったコマンドの記録(コマンド名・終了コード・所要時間だけ)。外すには: $HERE/install-shell-hook.sh --remove
[ -r \"$HERE/shell/terminal-hub.zsh\" ] && source \"$HERE/shell/terminal-hub.zsh\"
$END"
has() { [ -f "$RC" ] && grep -qF "$BEGIN" "$RC"; }
case "${1:-}" in
  --check)
    echo "対象: $RC"; has && echo "状態: すでに入っています" || echo "状態: まだ入っていません"
    echo "--- 足す内容 ---"; echo "$BLOCK" ;;
  --install)
    if has; then echo "すでに入っています(何も変えません)"; exit 0; fi
    [ -f "$RC" ] && cp -p "$RC" "$RC.terminal-hub.bak" && echo "バックアップ: $RC.terminal-hub.bak"
    { [ -f "$RC" ] && [ -n "$(tail -c1 "$RC")" ] && echo; printf '\n%s\n' "$BLOCK"; } >> "$RC"
    echo "入れました。新しく開いた Terminal のタブから、記録が始まります" ;;
  --remove)
    if ! has; then echo "入っていません(何も変えません)"; exit 0; fi
    cp -p "$RC" "$RC.terminal-hub.bak"
    # 印の間(と、足したときに入れた、直前の空行1つ)だけを取り除く。ほかの行は、そのまま
    awk -v b="$BEGIN" -v e="$END" '{ L[NR]=$0 } END {
      for (i=1;i<=NR;i++) if (L[i]==b) { s=i; if (s>1 && L[s-1]=="") s--; for (j=i;j<=NR && L[j]!=e;j++); for (k=s;k<=j;k++) D[k]=1; i=j }
      for (i=1;i<=NR;i++) if (!D[i]) print L[i] }' "$RC.terminal-hub.bak" > "$RC.tmp" && mv "$RC.tmp" "$RC"
    echo "外しました(バックアップ: $RC.terminal-hub.bak)" ;;
  *) echo "使い方: $0 --check | --install | --remove"; exit 2 ;;
esac
