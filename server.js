// Terminal Hub: Terminal.app のタブを自動で記録・分類・復元する、あなたの Mac の中だけで動くアプリ。
// 外部ライブラリなし。127.0.0.1 のみで待ち受け、データは ~/.terminal-hub にだけ保存する(外部へは送らない)。
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const tabsMod = require("./tabs");
const systemMod = require("./system");
const recoverMod = require("./recover");
const serversMod = require("./servers");
const notifier = require("./notify").create();
const PORT = Number(process.env.PORT) || 4777;
const DATA_DIR = path.join(os.homedir(), ".terminal-hub");
const PUBLIC_DIR = path.join(__dirname, "public");

// 記録にはフォルダ名や依頼文が含まれる。同じ Mac の他のユーザーから読めないよう、自分だけの権限にする(既存分も直す)。
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
require("./datadir").harden(DATA_DIR);
const calendarMod = require("./calendar").create({ file: path.join(DATA_DIR, "calendar.json") });
const launchersMod = require("./launchers");
const menubar = require("./menubar");
const heavy = require("./heavy");
const savecommit = require("./savecommit").create({ resolveDir: (p) => launchers.resolveDir(p) });
const reportsettings = require("./reportsettings").create({ file: path.join(DATA_DIR, "report-settings.json") });
const reportmask = require("./reportmask");
const reportai = require("./reportai");
const reportfacts = require("./reportfacts").create({ calendar: calendarMod, tabs: () => tabsMod.view(), cmdlogFile: path.join(DATA_DIR, "cmdlog.jsonl") });
const voiceai = require("./voiceai");
const voice = require("./voice").create({
  tabs: () => tabsMod.view(), calendar: calendarMod,
  system: () => systemMod.snapshot(tabsMod.view().open.map((t) => t.cwd)),
  reports: { get: (k, d) => reports.get(k, d), daily: (d, o) => reports.daily(d, o) },
  // ルールで答えられない質問だけ、AI へ。送るのは、質問と、題名・時刻・件数・数字だけ(伏せ字と最後の検査つき)
  ai: voiceai.create(), settings: () => reportsettings.get(),
  facts: async ({ history, sendEventTitles }) => {
    const now = Date.now(), cal = await calendarMod.range(now - 3600e3, now + 7 * 86400e3);
    return voiceai.buildFacts({ tabs: tabsMod.view().open, events: (cal.events || []).filter((e) => e.allDay || e.end > now), sys: await systemMod.snapshot(tabsMod.view().open.map((t) => t.cwd)), now, sendEventTitles, history });
  },
});
const reports = require("./reports").create({ dir: path.join(DATA_DIR, "reports"), exportDir: path.join(os.homedir(), "Terminal Hub 日報"), facts: reportfacts, settings: reportsettings, home: os.homedir() });
const launchers = launchersMod.create({ file: path.join(DATA_DIR, "launchers.json") });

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

// 起動台: 同じ題名のタブが、すでにあれば、それを手前に出す。無ければ、新しいタブで、命令を実行する
async function openLauncher(title, cmd) {
  const { out } = await run("osascript", [path.join(__dirname, "open-launcher.applescript"), title, cmd]);
  return out.trim();
}
const failWith = (res, e) => json(res, e.code === 400 || e.code === 404 || e.code === 409 ? e.code : 500, { error: e.code ? e.message : "うまくいきませんでした" });

const short = (p) => (p && p.startsWith(os.homedir()) ? "~" + p.slice(os.homedir().length) : p || "");
// 画面に出すコマンドは、ホームを短くして、長い英数字(鍵や token に見えるもの)を伏せる(実際に起動する命令は、保存した記録から作る)
const maskCommand = (c) => short(String(c || "").replaceAll(os.homedir(), "~")).replace(/\b[A-Za-z0-9_\-]{24,}\b/g, "…").slice(0, 160);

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

      // 画面の版: 開いたままの窓(アプリ)が、古い画面のままにならないように、画面が変わったら自分で読み込み直す
      if (url.pathname === "/api/build" && req.method === "GET") {
        const v = ["home.html", "index.html"].map((f) => { try { return fs.statSync(path.join(PUBLIC_DIR, f)).mtimeMs; } catch { return 0; } }).join("-");
        return json(res, 200, { v });
      }

      const parts = url.pathname.split("/").filter(Boolean); // api, tabs, :key, action

      // 止まった Claude の会話を、まとめて復元する(見つける: GET / 開く: POST)
      if (parts[1] === "recover" && parts.length === 2 && req.method === "GET") {
        const v = tabsMod.view();
        return json(res, 200, { groups: recoverMod.groups(v.closed, v.open, systemMod.bootMs()) });
      }
      if (parts[1] === "recover" && parts[2] === "restore" && req.method === "POST") {
        const b = await readBody(req);
        const keys = Array.isArray(b.keys) ? b.keys.filter((k) => typeof k === "string").slice(0, 12) : [];
        const opened = [], skipped = [];
        for (const k of keys) {
          const t = tabsMod.get(k), open = tabsMod.view().open;
          if (!recoverMod.restorable(t, open)) { skipped.push(k); continue; }
          await openTerminal(tabsMod.titleOf(t), tabsMod.restoreCommand(t));
          opened.push(k);
          await new Promise((r) => setTimeout(r, 1500));    // 窓が一度に開きすぎないよう、少しずつ
        }
        return json(res, 200, { ok: true, opened: opened.length, skipped: skipped.length });
      }

      // 再起動のあとの、開発サーバーの復元(見つける・起動する・無視する)
      if (parts[1] === "servers" && parts[2] === "recover") {
        const boot = systemMod.bootMs();
        if (parts.length === 3 && req.method === "GET") {
          const items = serversMod.recoverable(await systemMod.portsNow(), boot).map((r) => ({ id: r.id, port: r.port, name: r.name, cwd: short(r.cwd), safe: r.safe, command: maskCommand(r.command) }));
          return json(res, 200, { items });
        }
        if (parts[3] === "start" && req.method === "POST") {
          const b = await readBody(req);
          const ids = Array.isArray(b.ids) ? b.ids.filter((x) => typeof x === "string").slice(0, 16) : [];
          const allowed = new Set(serversMod.recoverable(await systemMod.portsNow(), boot).map((r) => r.id));   // 「いま復元の候補になっているもの」だけ
          let started = 0, skipped = 0;
          for (const id of ids) {
            const c = allowed.has(id) ? serversMod.startCommand(id) : null;
            if (!c) { skipped++; continue; }
            await openTerminal(c.title, c.cmd); started++;
            await new Promise((r) => setTimeout(r, 1500));
          }
          return json(res, 200, { ok: true, started, skipped });
        }
        if (parts[3] === "dismiss" && req.method === "POST") { serversMod.dismiss(boot); return json(res, 200, { ok: true }); }
      }

      // 手元に保存(git commit): 確認(何も変えない)と、保存。GitHub などへは、送らない
      if (parts[1] === "save") {
        try {
          if (parts[2] === "preview" && parts.length === 3 && req.method === "GET") return json(res, 200, await savecommit.preview(url.searchParams.get("path")));
          if (parts[2] === "commit" && parts.length === 3 && req.method === "POST") {
            const b = await readBody(req), r = await savecommit.commit(b.path, b.message);
            systemMod.bust("repos"); return json(res, 200, r);
          }
        } catch (e) { return e.code === 409 ? json(res, 409, { error: e.message }) : failWith(res, e); }
      }

      // 日報(材料の集計・伏せ字・設定)。ここでは、どこにも送らない
      if (parts[1] === "report") {
        const today = () => { const t = new Date(), pad = (n) => String(n).padStart(2, "0"); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };
        try {
          if (parts[2] === "settings" && parts.length === 3) {
            if (req.method === "GET") return json(res, 200, reportsettings.get());
            if (req.method === "PUT") {
              let b; try { b = await readBody(req); } catch { return json(res, 400, { error: "JSON の形が、正しくありません" }); }
              return json(res, 200, reportsettings.update(b));
            }
          }
          // 材料(事実データ)。ローカルのパスを含む。画面で確かめる用で、AI へは、これを送らない
          if (parts[2] === "facts" && parts.length === 3 && req.method === "GET") {
            const st = reportsettings.get();
            return json(res, 200, await reportfacts.facts(url.searchParams.get("date") || today(), { gapMin: url.searchParams.get("gap") || st.gapMin, excludeDirs: st.excludeDirs }));
          }
          // 日報・週報(作成・取り出し・編集・削除・一覧)。AI へ送るのは、伏せ字と検査のあとの内容だけ
          if (parts[2] === "status" && parts.length === 3 && req.method === "GET") {
            const st = reportsettings.get(); const day = today(); let todayRec = null;
            try { const r = reports.get("daily", day); todayRec = { status: r.status, createdAt: r.createdAt, editedAt: r.editedAt }; } catch {}
            return json(res, 200, { today: day, daily: todayRec, claudeFound: !!reportai.findClaude(st.claudePath), template: st.template, model: st.model });
          }
          if (parts[2] === "list" && parts.length === 3 && req.method === "GET") return json(res, 200, { items: reports.list({ q: url.searchParams.get("q") || "", limit: url.searchParams.get("limit") || 60 }) });
          if (parts[2] === "generate" && parts.length === 3 && req.method === "POST") {
            let b; try { b = await readBody(req); } catch { return json(res, 400, { error: "JSON の形が、正しくありません" }); }
            const kind = b.kind === "weekly" ? "weekly" : "daily";
            const opt = { template: b.template, force: b.force === true };
            return json(res, 200, kind === "weekly" ? await reports.weekly(b.date || today(), opt) : await reports.daily(b.date || today(), opt));
          }
          if (parts[2] === "export" && parts.length === 3 && req.method === "POST") {
            let b; try { b = await readBody(req); } catch { return json(res, 400, { error: "JSON の形が、正しくありません" }); }
            const out = reports.exportMd(b.kind === "weekly" ? "weekly" : "daily", String(b.date || ""));
            if (b.reveal === true) require("child_process").execFile("open", ["-R", out.file], () => {});   // Finder で、そのファイルを選んで表示する
            return json(res, 200, { name: out.name, shown: out.shown });
          }
          if (parts[2] === "item" && parts.length === 3) {
            const kind = url.searchParams.get("kind") === "weekly" ? "weekly" : "daily", date = url.searchParams.get("date") || "";
            if (req.method === "GET") return json(res, 200, reports.get(kind, date));
            if (req.method === "DELETE") return json(res, 200, reports.remove(kind, date));
            if (req.method === "PUT") {
              let b; try { b = await readBody(req); } catch { return json(res, 400, { error: "JSON の形が、正しくありません" }); }
              return json(res, 200, reports.edit(kind, date, b.text));
            }
          }
          // AI へ送る内容(伏せ字のあと)と、最後の検査の結果。送る前に、中身を見られるようにする
          if (parts[2] === "payload" && parts.length === 3 && req.method === "GET") {
            const st = reportsettings.get();
            const f = await reportfacts.facts(url.searchParams.get("date") || today(), { gapMin: url.searchParams.get("gap") || st.gapMin, excludeDirs: st.excludeDirs });
            return json(res, 200, reportmask.buildPayload(f, st, { home: os.homedir() }));
          }
        } catch (e) { return failWith(res, e); }
      }

      // 重いもの(CPU・メモリを多く使っているタブとアプリ)。読むだけ。コマンドの引数は、集めない
      if (parts[1] === "procs" && parts.length === 2 && req.method === "GET") return json(res, 200, await heavy.collect(tabsMod.view().open));

      // 声の操作。聞き取りは、デスクトップアプリが、Mac の中で行い、文字になったものだけが、ここへ来る。
      // 答えられるのは、見るだけのこと。日報の作成(AI へ送る)は、「はい」と言うまで、実行しない。
      if (parts[1] === "voice") {
        try {
          if (parts.length === 2 && req.method === "GET") return json(res, 200, voice.view());
          if (parts[2] === "state" && req.method === "POST") { const b = await readBody(req); return json(res, 200, voice.setState(b.state, b.message)); }
          if (parts[2] === "command" && req.method === "POST") {
            const b = await readBody(req); const r = await voice.handle(b.text);
            if (url.searchParams.get("format") === "speech") { res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }); return res.end(r.spoken); }
            return json(res, 200, r);
          }
        } catch (e) {
          if (e instanceof SyntaxError || e.message === "too large") { const b = new Error("送られた内容の形が、正しくありません"); b.code = 400; e = b; }
          return failWith(res, e);
        }
      }

      // メニューバー(デスクトップアプリの画面上部のアイコン)に出す、短い状況。題名や依頼文は、含めない
      if (parts[1] === "menubar" && parts.length === 2 && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
        return res.end(menubar.format(tabsMod.view().open, launchers.list()));
      }

      // 起動台(よく使う作業を、ボタン1つで、新しい Terminal のタブに起動する)
      if (parts[1] === "launchers") {
        try {
          if (parts.length === 2 && req.method === "GET") {
            const ports = await systemMod.portsNow();
            const items = launchers.list().map(({ abs, ...v }) => {
              const hit = ports.find((p) => p.cwd && (p.cwd === abs || p.cwd.startsWith(abs + "/")));
              return { ...v, running: hit ? { port: hit.port } : null };
            });
            return json(res, 200, { items });
          }
          if (parts[2] === "suggest" && req.method === "GET") return json(res, 200, launchersMod.suggest(launchers.resolveDir(url.searchParams.get("dir"))));
          if (parts.length === 2 && req.method === "POST") return json(res, 200, { item: launchers.add(await readBody(req)) });
          if (parts.length === 3 && req.method === "POST") return json(res, 200, { item: launchers.update(parts[2], await readBody(req)) });
          if (parts[3] === "delete" && req.method === "POST") return json(res, 200, { ok: launchers.remove(parts[2]) });
          if (parts[3] === "move" && req.method === "POST") { const b = await readBody(req); return json(res, 200, { ok: launchers.move(parts[2], b.dir < 0 ? -1 : 1) }); }
          if (parts[3] === "run" && req.method === "POST") {
            const r = launchers.runOf(parts[2]); if (!r) return json(res, 404, { error: "見つかりません" });
            return json(res, 200, { ok: true, how: await openLauncher(r.title, r.cmd) });
          }
        } catch (e) { return failWith(res, e); }
      }

      // プロジェクトの行から: Finder で開く・Claude で開く・Terminal で開く(フォルダは、ホームの中だけ)
      if (parts[1] === "open" && parts.length === 2 && req.method === "POST") {
        try {
          const b = await readBody(req), abs = launchers.resolveDir(b.path), name = path.basename(abs);
          if (b.how === "finder") { await run("open", [abs]); return json(res, 200, { ok: true }); }
          if (b.how === "claude") return json(res, 200, { ok: true, how: await openLauncher(`Claude・${name}`, `cd ${launchersMod.q(abs)} && claude`) });
          if (b.how === "terminal") return json(res, 200, { ok: true, how: await openLauncher(`Terminal・${name}`, `cd ${launchersMod.q(abs)}`) });
          return json(res, 400, { error: "開き方が、正しくありません" });
        } catch (e) { return failWith(res, e); }
      }

      // Google カレンダー(見るだけ)。アドレスは、画面には、返さない
      if (parts[1] === "calendar") {
        if (parts.length === 2 && req.method === "GET") return json(res, 200, await calendarMod.today());
        if (parts.length === 2 && req.method === "POST") {
          const b = await readBody(req);
          try { const r = await calendarMod.connect(b.url); return json(res, 200, { ok: true, count: r.count }); }
          catch (e) { return json(res, e.code === 400 ? 400 : 502, { error: e.message }); }
        }
        if (parts[2] === "clear" && req.method === "POST") { calendarMod.clear(); return json(res, 200, { ok: true }); }
      }

      // 通知の設定
      if (parts[1] === "notify") {
        if (parts.length === 2 && req.method === "GET") return json(res, 200, { config: notifier.config(), labels: notifier.labels() });
        if (parts.length === 2 && req.method === "POST") { const b = await readBody(req); return json(res, 200, { config: notifier.setConfig(b) }); }
        if (parts[2] === "test" && req.method === "POST") return json(res, 200, { ok: await notifier.test() });
      }

      if (parts[1] === "system" && parts[2] === "hide" && req.method === "POST") {
        const b = await readBody(req);
        return systemMod.setRepoHidden(b.path, !!b.hidden) ? json(res, 200, { ok: true }) : json(res, 400, { error: "このパスは扱えません" });
      }
      if (parts[1] === "system" && parts.length === 2 && req.method === "GET")
        return json(res, 200, await systemMod.snapshot(tabsMod.view().open.map((t) => t.cwd)));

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
    const file = url.pathname === "/" ? "index.html" : url.pathname === "/home" ? "home.html" : url.pathname.slice(1);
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

// 10秒ごとに見張る: サーバーの記録・落ちたものの検出・通知。1回ぶんが終わってから、次を始める(重ならない)
async function watch() {
  try {
    const boot = systemMod.bootMs();
    const ports = (await systemMod.portsNow()).filter((p) => p.port !== PORT && !String(p.command).includes("terminal-hub/server.js"));
    const serverEvents = serversMod.observe(ports.map((p) => ({ port: p.port, cwd: p.cwd, cmd: p.cmd, command: p.command })), Date.now(), boot);
    const v = tabsMod.view(), vit = await systemMod.vitals();
    const restartItems = [];
    if (Date.now() - boot < 6 * 3600 * 1000) {         // 再起動から6時間以内のときだけ、「再起動のあとの復元」を知らせる
      for (const g of recoverMod.groups(v.closed, v.open, boot)) if (g.reason === "restart") restartItems.push({ id: "claude:" + g.id, body: `${g.items.length}件の Claude の会話を、ホーム画面からまとめて復元できます` });
      const sv = serversMod.recoverable(await systemMod.portsNow(), boot);
      const okSv = sv.filter((x) => x.safe).length;
      if (sv.length) restartItems.push({ id: "servers:" + boot, body: okSv ? `${okSv}件の開発サーバーを、ホーム画面からまとめて起動できます${sv.length > okSv ? `(ほか${sv.length - okSv}件は、手で起動してください)` : ""}` : `${sv.length}件の開発サーバーが止まっています。手で起動してください` });
    }
    await notifier.tick({ tabs: v.open, battery: vit.battery, disk: vit.disk, serverEvents, restartItems });
  } catch (e) { console.error("watch:", e.message); }
  setTimeout(watch, 10000);
}

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Terminal Hub: http://localhost:${PORT}  (このMacの中だけで動いています)`);
  tabsMod.start();
  setTimeout(watch, 8000);       // 記録の読み込みが落ち着いてから始める
});
