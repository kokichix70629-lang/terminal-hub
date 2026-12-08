on run argv
  set theTTY to item 1 of argv
  set newTitle to item 2 of argv
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        try
          if (tty of t) is theTTY then
            set custom title of t to newTitle
            return "ok"
          end if
        end try
      end repeat
    end repeat
  end tell
  return "notfound"
end run
