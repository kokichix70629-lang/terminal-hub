-- 起動台: 同じ題名の Terminal タブが、すでにあれば、それを手前に出す。無ければ、新しいタブで、コマンドを実行する。
-- 題名とコマンドは、引数で受け取る(文字列に埋め込まないので、引用符などで、壊れない)
on run argv
  set ttl to item 1 of argv
  set cmd to item 2 of argv
  tell application "Terminal"
    activate
    repeat with w in windows
      repeat with t in tabs of w
        try
          if (custom title of t) is ttl then
            set selected tab of w to t
            set index of w to 1
            return "focused"
          end if
        end try
      end repeat
    end repeat
    set t to do script cmd
    set custom title of t to ttl
    return "new"
  end tell
end run
