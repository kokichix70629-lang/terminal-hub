// Terminal Hub: Terminal.app のタブを自動で記録・分類・復元する、あなたの Mac の中だけで動くアプリ。
// 外部ライブラリなし。127.0.0.1 のみで待ち受け、データは ~/.terminal-hub にだけ保存する(外部へは送らない)。
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const tabsMod = require("./tabs");
const PORT = Number(process.env.PORT) || 4777;
const DATA_DIR = path.join(os.homedir(), ".terminal-hub");
const PUBLIC_DIR = path.join(__dirname, "public");

// 記録にはフォルダ名や依頼文が含まれる。同じ Mac の他のユーザーから読めないよう、自分だけの権限にする(既存分も直す)。
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
try {
  fs.chmodSync(DATA_DIR, 0o700);
  for (const f of fs.readdirSync(DATA_DIR)) fs.chmodSync(path.join(DATA_DIR, f), 0o600);
} catch {}

const run = (cmd, args) =>
  new Promise((resolve) =>
    execFile(cmd, args, (err, stdout, stderr) => resolve({ err, out: stdout + stderr }))
  );

// 閉じたタブを、同じフォルダで新しい Terminal タブとして開き直す(同名のタブが既にあればそれを手前に出す)。
const OSA_FILE = path.join(__dirname, "open-terminal.applescript");
async function openTerminal(title, cmd) {
  const { out } = await run("osascript", [OSA_FILE, title, cmd]);
  return out.trim();
}

const json = (res, code, body) => {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
};
const readBody = (req) =>
  new Promise((resolve, reject) => {
    let d = "";
    req.on("data", (c) => { d += c; if (d.length > 1e5) reject(new Error("too large")); });
    req.on("end", () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(e); } });
  });

// コマンドを実行するアプリなので、他サイトからの操作(CSRF / DNS rebinding)を拒否する
const hostOk = (req) => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || "");
const originOk = (req) => {
  const o = req.headers.origin;
  return !o || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
};

const server = http.createServer(async (req, res) => {
  try {
    if (!hostOk(req)) return json(res, 403, { error: "forbidden" });
    const url = new URL(req.url, "http://localhost");

    if (url.pathname.startsWith("/api/")) {
      if (!originOk(req)) return json(res, 403, { error: "forbidden" });
      if (req.method !== "GET" && !/^application\/json/.test(req.headers["content-type"] || ""))
        return json(res, 415, { error: "json only" });

      const parts = url.pathname.split("/").filter(Boolean); // api, tabs, :key, action

      if (parts[1] === "tabs") {
        if (parts.length === 2 && req.method === "GET") return json(res, 200, tabsMod.view());
        if (parts[2] === "tools" && req.method === "GET") return json(res, 200, await tabsMod.toolStatus());
        const t = tabsMod.get(decodeURIComponent(parts[2] || ""));
        if (!t) return json(res, 404, { error: "not found" });
        if (parts[3] === "category" && req.method === "POST") { const b = await readBody(req); return tabsMod.setCategory(t.key, b.category) ? json(res, 200, { ok: true }) : json(res, 400, { error: "分類が不正です" }); }
        if (parts[3] === "pin" && req.method === "POST") { const b = await readBody(req); tabsMod.setPin(t.key, !!b.pinned); return json(res, 200, { ok: true }); }
        if (parts[3] === "focus" && req.method === "POST") return (await tabsMod.focusTab(t.key)) ? json(res, 200, { ok: true }) : json(res, 404, { error: "このタブは開いていません" });
        if (parts[3] === "detail" && req.method === "GET") return json(res, 200, await tabsMod.detail(t.key));
        if (parts[3] === "rename" && req.method === "POST") { const b = await readBody(req); await tabsMod.rename(t.key, b.name); return json(res, 200, { ok: true }); }
        if (parts[3] === "open" && req.method === "POST") {
          const b = await readBody(req);
          const r = await tabsMod.openPath(t.key, b.path, !!b.reveal);
          return r === "opened" || r === "revealed" ? json(res, 200, { ok: true, how: r }) : json(res, 403, { error: r === "NOTFOUND" ? "ファイルが見つかりません" : "このタブが作ったものではないため開けません" });
        }
        if (parts[3] === "restore" && req.method === "POST") {
          const how = await openTerminal(tabsMod.titleOf(t), tabsMod.restoreCommand(t));
          return json(res, 200, { ok: true, how });
        }
        if (parts.length === 3 && req.method === "DELETE") { tabsMod.remove(t.key); return json(res, 200, { ok: true }); }
        return json(res, 404, { error: "not found" });
      }
      return json(res, 404, { error: "not found" });
    }

    // 静的ファイル
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const full = path.join(PUBLIC_DIR, file);
    if (!full.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(full))
      return json(res, 404, { error: "not found" });
    const type = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript" }[path.extname(full)] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type });
    fs.createReadStream(full).pipe(res);
  } catch (e) {
    json(res, 500, { error: String(e.message || e) });
  }
});

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.error(`ポート ${PORT} は使用中です。別のポートで起動するには: PORT=4780 node server.js`);
    process.exit(1);
  }
  throw e;
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Terminal Hub: http://localhost:${PORT}  (このMacの中だけで動いています)`);
  tabsMod.start();
});
