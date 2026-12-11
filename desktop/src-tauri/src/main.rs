// Terminal Hub のデスクトップアプリ。
// 役目は3つだけ: ① 専用のウィンドウを出す ② 裏の Terminal Hub(localhost:4777)が止まっていれば起動する
//               ③ ウィンドウの外へ出るリンクは、Mac の標準ブラウザで開く
// 記録・分類などの本体は、これまでどおり Node のサーバー側(~/terminal-hub)が行う。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::process::Command;
use std::time::Duration;
use tauri::webview::{NewWindowResponse, WebviewWindowBuilder};
use tauri::{Url, WebviewUrl};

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

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![ensure_hub])
        .setup(|app| {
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
        .run(tauri::generate_context!())
        .expect("Terminal Hub を起動できませんでした");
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

    #[test] fn hub_is_recognised() { assert!(hub_ready(serve("<title>Terminal Hub</title>"))); }
    #[test] fn other_app_on_the_port_is_not_hub() { assert!(!hub_ready(serve("<title>Something Else</title>"))); }
    #[test] fn closed_port_is_not_hub() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap(); let p = l.local_addr().unwrap().port(); drop(l);
        assert!(!hub_ready(p));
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
