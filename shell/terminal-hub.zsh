# Terminal Hub: 手で打ったコマンドの記録(日報の材料)。
# 記録するのは、時刻・作業フォルダ・コマンド名・終了コード・所要時間だけ。
# 引数、コマンドの出力は、記録しない。行頭に空白を付けて打ったコマンドは、記録しない(履歴と同じ決まり)。
# 記録先: ~/.terminal-hub/cmdlog.jsonl(自分だけが読める権限)。外へは、送らない。
# 解除: install-shell-hook.sh --remove

[[ -o interactive ]] || return 0
[[ -n "$_TH_HOOK_LOADED" ]] && return 0
typeset -g _TH_HOOK_LOADED=1
zmodload zsh/datetime 2>/dev/null || return 0
autoload -Uz add-zsh-hook

typeset -g _TH_LOG="${TERMINAL_HUB_CMDLOG:-$HOME/.terminal-hub/cmdlog.jsonl}"
typeset -g _th_line="" _th_start=0

_th_preexec() {
  [[ "$1" == [[:space:]]* ]] && { _th_line=""; return 0 }
  _th_line="$1"; _th_start=$EPOCHREALTIME
}

_th_precmd() {
  local rc=$?
  [[ -z "$_th_line" ]] && return $rc
  local line="$_th_line"; _th_line=""
  local -a words; words=("${(z)line}")
  local -a names; local w name expect=1
  for w in $words; do
    if [[ "$w" == '&&' || "$w" == '||' || "$w" == ';' || "$w" == '|' || "$w" == '&' ]]; then expect=1; continue; fi
    (( expect )) || continue
    [[ "$w" == [A-Za-z_]*=* ]] && continue
    case "$w" in sudo|env|time|nohup|command|exec|builtin|noglob|nice) continue;; esac
    name="${w:t}"
    [[ "$name" =~ '^[A-Za-z0-9._+-]{1,32}$' ]] && names+=("\"$name\"")
    expect=0
  done
  local ms=$(( (EPOCHREALTIME - _th_start) * 1000 ))
  local cwd="${PWD//\\/\\\\}"; cwd="${cwd//\"/\\\"}"
  {
    [[ -e "$_TH_LOG" ]] || { mkdir -p "${_TH_LOG:h}" && ( umask 077; : >> "$_TH_LOG" ) }
    print -r -- "{\"t\":$(( ${EPOCHREALTIME%.*} * 1000 )),\"cwd\":\"$cwd\",\"cmds\":[${(j:,:)names}],\"exit\":$rc,\"ms\":${ms%.*}}" >> "$_TH_LOG"
  } 2>/dev/null
  return $rc
}

add-zsh-hook preexec _th_preexec
precmd_functions=(_th_precmd ${precmd_functions:#_th_precmd})   # 先頭に置く(ほかの precmd が、終了コードを上書きする前に読むため)
