// Terminal Hub: 題名つきでターミナル作業を管理し、ワンクリックで再開するローカルアプリ。
// 外部ライブラリなし。127.0.0.1 のみで待ち受ける。
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn, execFile } = require("child_process");

const tabsMod = require("./tabs");
const PORT = Number(process.env.PORT) || 4777;
const DATA_DIR = path.join(os.homedir(), ".terminal-hub");
const DATA_FILE = path.join(DATA_DIR, "sessions.json");
const PUBLIC_DIR = path.join(__dirname, "public");

fs.mkdirSync(DATA_DIR, { recursive: true });

const load = () => {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, "utf8")); } catch { return []; }
};
const save = (list) => {
  const tmp = DATA_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
  fs.renameSync(tmp, DATA_FILE);
};

const screenName = (id) => `th-${id}`;
const run = (cmd, args) =>
  new Promise((resolve) =>
    execFile(cmd, args, (err, stdout, stderr) => resolve({ err, out: stdout + stderr }))
  );

async function runningNames() {
  const { out } = await run("screen", ["-ls"]);
  const names = new Set();
  for (const m of out.matchAll(/\d+\.(th-[a-z0-9]+)\s/g)) names.add(m[1]);
  return names;
}

// 確認用URLがつながるか。ローカルのURLだけ調べる(外部へは問い合わせない)。
async function probe(u) {
  try {
    const h = new URL(u).hostname;
    if (!["localhost", "127.0.0.1", "[::1]"].includes(h)) return null;
    await fetch(u, { method: "GET", signal: AbortSignal.timeout(800), redirect: "manual" });
    return true;
  } catch { return false; }
}

const expandHome = (p) => (p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);

function startSession(s) {
  const dir = expandHome(s.dir || "~");
  const script = (s.command ? `${s.command}; ` : "") + "exec zsh -l";
  return new Promise((resolve) => {
    const child = spawn("screen", ["-dmS", screenName(s.id), "zsh", "-lc", script], {
      cwd: fs.existsSync(dir) ? dir : os.homedir(),
      stdio: "ignore",
      detached: true,
    });
    child.on("error", () => resolve(false));
    child.on("exit", (code) => resolve(code === 0));
    child.unref();
  });
}

// 同じ作業のタブが既にあればそれを手前に出し、なければ新しく開く。
// タブの目印は「題名 [th-ID]」(Terminal のタブのカスタムタイトル)。
const OSA_FILE = path.join(__dirname, "open-terminal.applescript");

async function openTerminal(s) {
  // __plain: 自動記録したタブの復元(screen は使わず、そのまま新しいタブで実行)
  const ttl = s.__plain ? `${s.title}` : `${s.title} [${screenName(s.id)}]`;
  // 他のウィンドウで接続中でも奪って再接続する (-d -r)
  const cmd = s.__plain ? s.__cmd : `screen -d -r ${screenName(s.id)}`;
  const { out } = await run("osascript", [OSA_FILE, ttl, cmd]);
  return out.trim();
}

const cleanCommands = (arr) =>
  (Array.isArray(arr) ? arr : [])
    .map((c) => ({
      label: String((c && c.label) || "").trim().slice(0, 60),
      cmd: String((c && c.cmd) || "").trim().slice(0, 2000),
    }))
    .filter((c) => c.cmd)
    .map((c) => ({ label: c.label || c.cmd.slice(0, 30), cmd: c.cmd }))
    .slice(0, 30);
const clean = (b) => ({
  title: String(b.title || "").trim().slice(0, 100) || "無題",
  dir: String(b.dir || "").trim().slice(0, 500),
  command: String(b.command || "").trim().slice(0, 2000),
  url: String(b.url || "").trim().slice(0, 500),
  note: String(b.note || "").trim().slice(0, 2000),
  commands: cleanCommands(b.commands),
});
const validUrl = (u) => u === "" || /^https?:\/\//i.test(u);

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

// コマンドを実行するアプリなので、他サイトからの操作(CSRF/DNS rebinding)を拒否する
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

      const parts = url.pathname.split("/").filter(Boolean); // api, sessions, :id, action
      const list = load();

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
          const how = await openTerminal({ title: tabsMod.titleOf(t), id: "tab", __cmd: tabsMod.restoreCommand(t), __plain: true });
          return json(res, 200, { ok: true, how });
        }
        if (parts.length === 3 && req.method === "DELETE") { tabsMod.remove(t.key); return json(res, 200, { ok: true }); }
        return json(res, 404, { error: "not found" });
      }

      if (parts[1] === "sessions" && parts.length === 2) {
        if (req.method === "GET") {
          const running = await runningNames();
          const ups = await Promise.all(list.map((s) => (s.url ? probe(s.url) : null)));
          return json(res, 200, list.map((s, i) => ({ ...s, running: running.has(screenName(s.id)), up: ups[i] })));
        }
        if (req.method === "POST") {
          const b = clean(await readBody(req));
          if (!validUrl(b.url)) return json(res, 400, { error: "URLは http(s):// で始めてください" });
          const s = { id: crypto.randomBytes(4).toString("hex"), ...b };
          list.push(s);
          save(list);
          return json(res, 201, s);
        }
      }

      if (parts[1] === "sessions" && parts[2]) {
        const idx = list.findIndex((s) => s.id === parts[2]);
        if (idx < 0) return json(res, 404, { error: "not found" });
        const s = list[idx];

        if (parts.length === 3 && req.method === "PUT") {
          const b = clean(await readBody(req));
          if (!validUrl(b.url)) return json(res, 400, { error: "URLは http(s):// で始めてください" });
          list[idx] = { ...s, ...b };
          save(list);
          return json(res, 200, list[idx]);
        }
        if (parts.length === 3 && req.method === "DELETE") {
          await run("screen", ["-S", screenName(s.id), "-X", "quit"]);
          list.splice(idx, 1);
          save(list);
          return json(res, 200, { ok: true });
        }
        if (parts[3] === "open" && req.method === "POST") {
          const running = await runningNames();
          let started = false;
          if (!running.has(screenName(s.id))) {
            started = true;
            if (!(await startSession(s))) return json(res, 500, { error: "screen を起動できませんでした" });
          }
          const how = await openTerminal(s);
          list[idx].lastOpened = Date.now();
          save(list);
          if (s.url) await run("open", [s.url]);
          return json(res, 200, { ok: true, started, how });
        }
        if (parts[3] === "send" && req.method === "POST") {
          // 保存済みのコマンドだけを番号で指定して送る(任意の文字列は受け付けない)
          const { index } = await readBody(req);
          const c = (s.commands || [])[Number(index)];
          if (!c) return json(res, 400, { error: "コマンドが見つかりません" });
          const running = await runningNames();
          if (!running.has(screenName(s.id))) return json(res, 409, { error: "先に「開く」で起動してください" });
          await run("screen", ["-S", screenName(s.id), "-p", "0", "-X", "stuff", c.cmd + "\n"]);
          return json(res, 200, { ok: true });
        }
        if (parts[3] === "move" && req.method === "POST") {
          const { delta } = await readBody(req);
          const to = idx + (Number(delta) < 0 ? -1 : 1);
          if (to < 0 || to >= list.length) return json(res, 200, { ok: true });
          [list[idx], list[to]] = [list[to], list[idx]];
          save(list);
          return json(res, 200, { ok: true });
        }
        if (parts[3] === "stop" && req.method === "POST") {
          await run("screen", ["-S", screenName(s.id), "-X", "quit"]);
          return json(res, 200, { ok: true });
        }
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

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Terminal Hub: http://localhost:${PORT}`);
  tabsMod.start();
});
