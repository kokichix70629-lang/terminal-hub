on run argv
  set ttl to item 1 of argv
  set cmd to item 2 of argv
  tell application "Terminal"
    activate
    repeat with w in windows
      repeat with t in tabs of w
        try
          if (custom title of t) is ttl and ((processes of t) contains "screen") then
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
