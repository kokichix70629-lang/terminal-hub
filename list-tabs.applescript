tell application "Terminal"
  set out to ""
  repeat with w in windows
    repeat with t in tabs of w
      try
        set out to out & (tty of t) & (ASCII character 9) & (custom title of t) & linefeed
      end try
    end repeat
  end repeat
  return out
end tell
