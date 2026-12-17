// Terminal Hub のデスクトップアプリ。
// 役目: ① 専用のウィンドウを出す ② 裏の Terminal Hub(localhost:4777)が止まっていれば起動する
//       ③ ウィンドウの外へ出るリンクは、Mac の標準ブラウザで開く
//       ④ メニューバーに常駐する(作業中の数・ホームを開く・起動台の起動・終了)。窓を閉じても、終了しない
//       ⑤ どのアプリを使っていても、ショートカット(Control + Option + H)で、窓を出し入れする
//       ⑥ 声の操作: Control + Option + V を「押している間だけ」マイクで聞き、Mac の中で文字にして、Terminal Hub に渡す(下の「声の操作」)
// 記録・分類などの本体は、これまでどおり Node のサーバー側(~/terminal-hub)が行う。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{NewWindowResponse, WebviewWindowBuilder};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WindowEvent};
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut, ShortcutState};

const PORT: u16 = 4777;
const LABEL: &str = "com.terminal-hub";

/// 4777 で動いているのが、本当に Terminal Hub か(別のアプリではないか)を確かめる。
fn hub_ready(port: u16) -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(400)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_millis(1500)));
    let req = format!("GET / HTTP/1.0\r\nHost: localhost:{port}\r\nConnection: close\r\n\r\n");
    if s.write_all(req.as_bytes()).is_err() { return false; }
    let mut buf = vec![0u8; 16384];
    let mut n = 0;
    while n < buf.len() {
        match s.read(&mut buf[n..]) { Ok(0) | Err(_) => break, Ok(k) => n += k }
    }
    let head = String::from_utf8_lossy(&buf[..n]);
    (head.starts_with("HTTP/1.0 200") || head.starts_with("HTTP/1.1 200")) && head.contains("Terminal Hub")
}

fn uid() -> Option<String> {
    let o = Command::new("/usr/bin/id").arg("-u").output().ok()?;
    let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
    (!s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())).then_some(s)
}

/// 止まっていれば launchd 経由で起動し、最大 ~12 秒待つ。
fn ensure(port: u16) -> Result<(), String> {
    if hub_ready(port) { return Ok(()); }
    let uid = uid().ok_or("ユーザーを確認できませんでした")?;
    let target = format!("gui/{uid}/{LABEL}");
    let started = Command::new("/bin/launchctl").args(["kickstart", &target]).output();
    if !matches!(&started, Ok(o) if o.status.success()) {
        return Err("Terminal Hub が入っていません。ターミナルで次を実行してください:\ncd ~/terminal-hub && ./install-autostart.sh".into());
    }
    for _ in 0..24 {
        std::thread::sleep(Duration::from_millis(500));
        if hub_ready(port) { return Ok(()); }
    }
    Err("Terminal Hub を起動しましたが、応答がありません。\nログ: ~/.terminal-hub/server.log".into())
}

#[tauri::command]
async fn ensure_hub() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| ensure(PORT)).await.map_err(|e| e.to_string())?
}

fn is_hub(u: &Url) -> bool {
    u.scheme() == "http" && matches!(u.host_str(), Some("localhost") | Some("127.0.0.1")) && u.port() == Some(PORT)
}

/// 標準のブラウザで開く(http/https だけ。file:// など、実行につながるものは開かない)
fn open_external(u: &Url) {
    if matches!(u.scheme(), "http" | "https") {
        let _ = Command::new("/usr/bin/open").arg(u.as_str()).spawn();
    }
}


// ---------------- メニューバー ----------------
/// メニューバーに出す状況(Terminal Hub の /api/menubar の答え)
#[derive(Debug, Default, PartialEq, Clone)]
struct Status { working: u32, idle: u32, open: u32, launchers: Vec<(String, String)> }

/// 1行目: `w=1 idle=2 open=3`。2行目から: `L<TAB>id<TAB>名前`(id は 8桁の16進だけ受け付ける)
fn parse_status(body: &str) -> Status {
    let mut st = Status::default();
    let mut lines = body.lines();
    if let Some(first) = lines.next() {
        for kv in first.split_whitespace() {
            let mut it = kv.splitn(2, '=');
            let (k, v) = (it.next().unwrap_or(""), it.next().unwrap_or(""));
            let n: u32 = v.parse().unwrap_or(0);
            match k { "w" => st.working = n, "idle" => st.idle = n, "open" => st.open = n, _ => {} }
        }
    }
    for l in lines {
        let p: Vec<&str> = l.split('\t').collect();
        if p.len() == 3 && p[0] == "L" && valid_id(p[1]) && !p[2].trim().is_empty() {
            st.launchers.push((p[1].to_string(), p[2].trim().chars().take(40).collect()));
        }
        if st.launchers.len() >= 8 { break; }
    }
    st
}

fn valid_id(s: &str) -> bool { s.len() == 8 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) }

/// 画面上部の、アイコンの横の文字(作業中があるときだけ、数を出す)
fn title_of(st: &Status) -> Option<String> { (st.working > 0).then(|| st.working.to_string()) }

fn status_line(st: Option<&Status>) -> String {
    match st {
        None => "Terminal Hub に、つながりません".to_string(),
        Some(s) => format!("作業中 {} ・ 待機中 {} ・ 開いているタブ {}", s.working, s.idle, s.open),
    }
}

/// ローカルの Terminal Hub に、HTTP で、問い合わせる(外へは、出ない)。本文だけ返す。
fn http_with(method: &str, path: &str, body: Option<&str>, read_ms: u64) -> Option<String> {
    let addr: SocketAddr = ([127, 0, 0, 1], PORT).into();
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_millis(600)).ok()?;
    let _ = s.set_read_timeout(Some(Duration::from_millis(read_ms)));
    let body = body.unwrap_or("");
    let ct = if method == "POST" { format!("Content-Type: application/json\r\nContent-Length: {}\r\n", body.len()) } else { String::new() };
    let req = format!("{method} {path} HTTP/1.0\r\nHost: localhost:{PORT}\r\n{ct}Connection: close\r\n\r\n{body}");
    s.write_all(req.as_bytes()).ok()?;
    let mut buf = Vec::new();
    let _ = s.take(1 << 20).read_to_end(&mut buf);
    let all = String::from_utf8_lossy(&buf).to_string();
    if !(all.starts_with("HTTP/1.0 200") || all.starts_with("HTTP/1.1 200")) { return None; }
    all.split_once("\r\n\r\n").map(|(_, b)| b.to_string())
}
fn http(method: &str, path: &str) -> Option<String> { http_with(method, path, if method == "POST" { Some("{}") } else { None }, 2500) }

// ---------- 声の操作(押している間だけ聞く) ----------
// Control + Option + V を押している間だけ、同じアプリの中にある小さな部品(thub-listen)が、マイクで聞く。
// 文字にするのは、Mac の中だけ(端末内の音声認識)。録音は保存しない。文字になったものだけを、ローカルの Terminal Hub に渡し、
// 返ってきた答えを、Mac の読み上げ(say)で話す。常に聞き続けることは、しない(押していない間は、マイクを使わない)。
static VOICE_IN: Mutex<Option<ChildStdin>> = Mutex::new(None);
static SAY: Mutex<Option<Child>> = Mutex::new(None);

/// 声の操作の動きを、~/.terminal-hub/voice-app.log に残す(押された・登録できた・部品が動いた、だけ。話した内容は、書かない)。
fn dlog(msg: &str) {
    let Some(home) = std::env::var_os("HOME") else { return };
    let dir = std::path::Path::new(&home).join(".terminal-hub");
    let path = dir.join("voice-app.log");
    if std::fs::metadata(&path).map(|m| m.len() > 100_000).unwrap_or(false) { let _ = std::fs::remove_file(&path); }
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) { let _ = writeln!(f, "{t} {msg}"); }
}

fn json_escape(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 8);
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""), '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"), '\r' => o.push_str("\\r"), '\t' => o.push_str("\\t"),
            c if (c as u32) < 0x20 => o.push(' '),
            c => o.push(c),
        }
    }
    o
}

#[derive(Debug, PartialEq)]
enum Line { Ready, Partial, Final(String), Error(String), Other }
fn parse_line(l: &str) -> Line {
    if l == "R:" { Line::Ready }
    else if l.starts_with("L:") { Line::Partial }
    else if let Some(t) = l.strip_prefix("F:") { Line::Final(t.trim().to_string()) }
    else if let Some(c) = l.strip_prefix("E:") { Line::Error(c.trim().to_string()) }
    else { Line::Other }
}
fn error_message(code: &str) -> &'static str {
    match code {
        "mic_denied" => "マイクの許可が、ありません。システム設定の、プライバシーとセキュリティで、Terminal Hub を許可してください。",
        "speech_denied" => "音声認識の許可が、ありません。システム設定の、プライバシーとセキュリティで、Terminal Hub を許可してください。",
        "no_on_device" => "この Mac では、Mac の中だけで行う音声認識が、使えないため、声の操作は、動きません。",
        "no_input_device" => "マイクが、見つかりません。",
        _ => "声を、文字にできませんでした。",
    }
}

fn voice_state(state: &str, msg: &str) {
    let body = if msg.is_empty() { format!("{{\"state\":\"{state}\"}}") } else { format!("{{\"state\":\"{state}\",\"message\":\"{}\"}}", json_escape(msg)) };
    let _ = http_with("POST", "/api/voice/state", Some(&body), 2500);
}
fn play(name: &str) {
    if let Ok(mut c) = Command::new("/usr/bin/afplay").arg(format!("/System/Library/Sounds/{name}.aiff")).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() {
        std::thread::spawn(move || { let _ = c.wait(); });
    }
}
fn stop_speaking() {
    if let Some(mut c) = SAY.lock().unwrap().take() { let _ = c.kill(); let _ = c.wait(); }
}
fn speak(text: &str) {
    stop_speaking();
    let t: String = text.chars().take(300).collect();
    if t.trim().is_empty() { return; }
    if let Ok(c) = Command::new("/usr/bin/say").args(["-v", "Kyoko", "-r", "185", "--"]).arg(&t).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn() {
        *SAY.lock().unwrap() = Some(c);
    }
}
fn voice_handle_text(text: &str) {
    voice_state("thinking", "");
    let body = format!("{{\"text\":\"{}\"}}", json_escape(text));
    // AI に聞くときは、数秒〜十数秒かかる。3秒たっても答えが来なければ、「調べています」と話して、待っていることを、知らせる
    let done = Arc::new(AtomicBool::new(false));
    let d2 = done.clone();
    std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(3000)); if !d2.load(Ordering::SeqCst) { speak("調べています。"); } });
    let reply = http_with("POST", "/api/voice/command?format=speech", Some(&body), 40000);
    done.store(true, Ordering::SeqCst);
    match reply {
        Some(spoken) => speak(&spoken),
        None => { let m = "Terminal Hub から、答えが、ありませんでした。Terminal Hub を、再起動してみてください。"; voice_state("error", m); speak(m); }
    }
}

fn voice_start() {
    dlog("voice_start");
    if VOICE_IN.lock().unwrap().is_some() { dlog("voice_start: すでに聞いている"); return; }      // 押しっぱなしの重複・連打では、2つ目を作らない
    stop_speaking();
    let helper = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.join("thub-listen"))).filter(|h| h.exists());
    let Some(helper) = helper else {
        dlog("部品が見つからない");
        std::thread::spawn(|| { voice_state("error", "声の部品が、見つかりません"); speak("声の部品が、見つかりません。アプリを、作り直してください。"); });
        return;
    };
    let Ok(mut child) = Command::new(&helper).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn() else {
        std::thread::spawn(|| { voice_state("error", "声の部品を、起動できませんでした"); });
        return;
    };
    let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else { let _ = child.kill(); return; };
    *VOICE_IN.lock().unwrap() = Some(stdin);
    dlog("部品を起動した");
    play("Tink");
    std::thread::spawn(move || {
        voice_state("listening", "");
        let mut answered = false;
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            match parse_line(&line) {
                Line::Final(t) => { answered = true; dlog(&format!("認識できた(文字数 {})", t.chars().count())); voice_handle_text(&t); }
                Line::Error(c) => { answered = true; dlog(&format!("部品のエラー: {c}")); let m = error_message(&c); voice_state("error", m); speak(m); }
                Line::Ready => dlog("部品: 聞き始めた"),
                _ => {}
            }
        }
        let code = child.wait().ok().and_then(|s| s.code());
        dlog(&format!("部品が終了(コード {code:?})"));
        *VOICE_IN.lock().unwrap() = None;
        if !answered { voice_state("idle", ""); }
    });
}
fn voice_stop() {
    dlog("voice_stop");
    let taken = VOICE_IN.lock().unwrap().take();
    if let Some(mut s) = taken {
        let _ = s.write_all(b"stop\n");
        play("Pop");
        // s をここで閉じる(入力が閉じられても、部品は、聞き終わる)
    }
}

fn fetch_status() -> Option<Status> { http("GET", "/api/menubar").map(|b| parse_status(&b)) }

// 窓を出さない起動(ログイン時の自動起動)のあと、最初に窓を出したとき、中身が描かれず、真っ暗になることがあった。
// 最初に出すときだけ、一度、画面を読み直す(2回目以降は、何もしない)。
static FIRST_SHOW: AtomicBool = AtomicBool::new(true);
fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize(); let _ = w.show(); let _ = w.set_focus();
        if FIRST_SHOW.swap(false, Ordering::SeqCst) { let _ = w.eval("location.reload()"); }
    }
}
fn toggle_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false) { let _ = w.hide(); } else { show_main(app); }
    }
}
/// 窓の中身を、固定の宛先(Terminal Hub)へ移す。外から来た文字は、使わない。
fn go(app: &AppHandle, path: &str) {
    show_main(app);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.eval(&format!("location.replace('http://localhost:{PORT}{path}')"));
    }
}

fn build_menu(app: &AppHandle, st: Option<&Status>) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(app, "status", status_line(st), false, None::<&str>)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(app, "home", "ホームを開く", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "manager", "タブの管理を開く", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, "voice", "声で操作する(押すと聞き始め、もう一度押すと答える)", true, None::<&str>)?)?;
    if let Some(s) = st {
        if !s.launchers.is_empty() {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
            for (id, name) in &s.launchers {
                menu.append(&MenuItem::with_id(app, format!("run:{id}"), format!("▶ {name}"), true, None::<&str>)?)?;
            }
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(app, "quit", "Terminal Hub を終了", true, None::<&str>)?)?;
    Ok(menu)
}

fn apply_status(app: &AppHandle, st: Option<Status>) {
    let app2 = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(tray) = app2.tray_by_id("hub") else { return };
        let _ = tray.set_title(st.as_ref().and_then(title_of));
        let _ = tray.set_tooltip(Some(status_line(st.as_ref())));
        if let Ok(m) = build_menu(&app2, st.as_ref()) { let _ = tray.set_menu(Some(m)); }
    });
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let icon = Image::from_bytes(include_bytes!("../icons/tray.png"))?;
    TrayIconBuilder::with_id("hub")
        .icon_templated(icon)                   // 白黒の絵として渡す: メニューバーの明るさ(ライト/ダーク)に、自動で合わせる
        .tooltip("Terminal Hub")
        .menu(&build_menu(app, None)?)
        .show_menu_on_left_click(false)         // 左クリックは、窓の出し入れ。右クリックで、メニュー
        .on_menu_event(|app, ev| {
            let id = ev.id.as_ref();
            match id {
                "home" => go(app, "/home"),
                "manager" => go(app, "/"),
                "voice" => { let on = VOICE_IN.lock().unwrap().is_some(); dlog(&format!("メニューから声: {}", if on { "聞き終える" } else { "聞き始める" })); if on { voice_stop() } else { voice_start() } }
                "quit" => app.exit(0),
                _ => {
                    // 起動台: id は、8桁の16進だけ。Terminal Hub に、「この登録を、起動して」と頼む(命令は、Terminal Hub が、保存した記録から作る)
                    if let Some(rid) = id.strip_prefix("run:").filter(|r| valid_id(r)) {
                        let path = format!("/api/launchers/{rid}/run");
                        std::thread::spawn(move || { let _ = http("POST", &path); });
                    }
                }
            }
        })
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev { toggle_main(tray.app_handle()); }
        })
        .build(app)?;
    // 5秒ごとに、状況を、確かめる(変わったときだけ、メニューを作り直す)
    let handle = app.clone();
    std::thread::spawn(move || {
        let mut last: Option<Option<Status>> = None;
        loop {
            let now = fetch_status();
            if last.as_ref() != Some(&now) { apply_status(&handle, now.clone()); last = Some(now); }
            std::thread::sleep(Duration::from_secs(5));
        }
    });
    Ok(())
}

fn main() {
    let hotkey = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyH);   // Control + Option + H
    let voicekey = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyV);   // Control + Option + V(押している間だけ聞く)
    let app = tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, sc, ev| {
                    if sc == &hotkey && ev.state() == ShortcutState::Pressed { toggle_main(app); }
                    if sc == &voicekey { dlog(&format!("ショートカット {:?}", ev.state())); match ev.state() { ShortcutState::Pressed => voice_start(), ShortcutState::Released => voice_stop() } }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![ensure_hub])
        // 窓の ✕ は、終了ではなく、隠すだけ(メニューバーに、常駐し続ける)。終了は、メニューの「終了」か、Cmd+Q
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event { api.prevent_close(); let _ = window.hide(); }
        })
        .setup(move |app| {
            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            match app.global_shortcut().register(voicekey) { Ok(_) => dlog("Control+Option+V を登録した"), Err(e) => dlog(&format!("Control+Option+V を登録できなかった: {e}")) }
            match app.global_shortcut().register(hotkey) { Ok(_) => dlog("Control+Option+H を登録した"), Err(e) => dlog(&format!("Control+Option+H を登録できなかった: {e}")) }   // 他のアプリが、同じキーを使っていれば、登録できない(その場合も、アプリは、動く)
            setup_tray(app.handle())?;
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Terminal Hub")
                .inner_size(1280.0, 840.0)
                .min_inner_size(760.0, 480.0)
                .background_color(tauri::window::Color(11, 13, 18, 255))
                // ウィンドウの中で開くのは、起動画面と Terminal Hub だけ。他の http(s) は、標準ブラウザへ。
                .on_navigation(|u| {
                    if matches!(u.scheme(), "http" | "https") && !is_hub(u) {
                        open_external(u);
                        return false;
                    }
                    true
                })
                // 「動いているページ」などの、新しいタブで開くリンク(target=_blank)
                .on_new_window(|u, _| { open_external(&u); NewWindowResponse::Deny })
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Terminal Hub を起動できませんでした");
    app.run(|app, event| {
        // Dock のアイコンを押したとき、窓が隠れていれば、出す
        if let RunEvent::Reopen { .. } = event { show_main(app); }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn serve(body: &'static str) -> u16 {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for c in l.incoming().take(4) {
                let mut c = c.unwrap();
                let mut b = [0u8; 512]; let _ = c.read(&mut b);
                let r = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{}", body.len(), body);
                let _ = c.write_all(r.as_bytes());
            }
        });
        port
    }

    #[test] fn json_text_is_escaped() {
        assert_eq!(json_escape("a\"b\\c\nd\te"), "a\\\"b\\\\c\\nd\\te");
        assert_eq!(json_escape("日報を作って\u{0}"), "日報を作って ");
    }
    #[test] fn helper_lines_are_parsed() {
        assert_eq!(parse_line("R:"), Line::Ready);
        assert_eq!(parse_line("L:作業"), Line::Partial);
        assert_eq!(parse_line("F:  作業中のタブは "), Line::Final("作業中のタブは".to_string()));
        assert_eq!(parse_line("F:"), Line::Final(String::new()));
        assert_eq!(parse_line("E:mic_denied"), Line::Error("mic_denied".to_string()));
        assert_eq!(parse_line("???"), Line::Other);
    }
    #[test] fn every_helper_error_has_a_message() {
        for c in ["mic_denied", "speech_denied", "no_on_device", "no_input_device", "recognition_failed", "whatever"] { assert!(!error_message(c).is_empty()); }
        assert!(error_message("mic_denied").contains("マイク"));
    }
    #[test] fn hub_is_recognised() { assert!(hub_ready(serve("<title>Terminal Hub</title>"))); }
    #[test] fn other_app_on_the_port_is_not_hub() { assert!(!hub_ready(serve("<title>Something Else</title>"))); }
    #[test] fn closed_port_is_not_hub() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap(); let p = l.local_addr().unwrap().port(); drop(l);
        assert!(!hub_ready(p));
    }
    #[test] fn status_is_parsed() {
        let st = parse_status("w=2 idle=3 open=6\nL\t12ab34cd\tHPのサイト\nL\tfeedbeef\t  アプリ  \n");
        assert_eq!((st.working, st.idle, st.open), (2, 3, 6));
        assert_eq!(st.launchers, vec![("12ab34cd".to_string(), "HPのサイト".to_string()), ("feedbeef".to_string(), "アプリ".to_string())]);
    }
    #[test] fn bad_status_lines_are_ignored() {
        let st = parse_status("w=x idle=1\nL\t../../etc\t悪い\nL\tABCDEF01\t大文字\nL\t12ab34cd\t\nL\t12ab34cd\ta\tb\nfoo\n");
        assert_eq!((st.working, st.idle, st.open), (0, 1, 0));
        assert!(st.launchers.is_empty());
        assert_eq!(parse_status(""), Status::default());
    }
    #[test] fn at_most_eight_launchers() {
        let body: String = std::iter::once("w=0 idle=0 open=0\n".to_string()).chain((0..12).map(|i| format!("L\t{:08x}\tn{i}\n", i))).collect();
        assert_eq!(parse_status(&body).launchers.len(), 8);
    }
    #[test] fn only_hex_ids_can_run() {
        assert!(valid_id("12ab34cd")); assert!(!valid_id("12AB34CD")); assert!(!valid_id("12ab34c")); assert!(!valid_id("../x/../y"));
        assert!(!valid_id("12ab34cd/run")); assert!(!valid_id(""));
    }
    #[test] fn title_shows_only_when_working() {
        assert_eq!(title_of(&Status { working: 3, ..Default::default() }), Some("3".to_string()));
        assert_eq!(title_of(&Status::default()), None);
        assert!(status_line(None).contains("つながりません"));
        assert!(status_line(Some(&Status { working: 1, idle: 2, open: 3, ..Default::default() })).contains("作業中 1"));
    }
    #[test] fn only_the_hub_origin_stays_inside() {
        assert!(is_hub(&"http://localhost:4777/".parse().unwrap()));
        assert!(is_hub(&"http://127.0.0.1:4777/x?y=1".parse().unwrap()));
        assert!(!is_hub(&"http://localhost:3000/".parse().unwrap()));       // 作業中のページは、ブラウザへ
        assert!(!is_hub(&"http://localhost.evil.com:4777/".parse().unwrap()));   // 名前が似ているだけの別サイト
        assert!(!is_hub(&"https://localhost:4777/".parse().unwrap()));
        assert!(!is_hub(&"http://evil.com:4777/".parse().unwrap()));
    }
}
