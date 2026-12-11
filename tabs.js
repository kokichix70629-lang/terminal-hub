// Terminal.app の全タブを自動で記録し、消えたタブを「復元」できるようにする。
// 読み取り専用(タブの閉じ・停止は一切しない)。外部送信なし。
const { classify, isBuiltin } = require("./classify");
const learner = require("./learn").create(process.env.TERMINAL_HUB_LEARNED || undefined);
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const insights = require("./insights");

const DATA = path.join(os.homedir(), ".terminal-hub", "tabs.json");
const SESS = path.join(os.homedir(), ".claude", "sessions");
const FOCUS_FILE = path.join(__dirname, "focus-tab.applescript");
const RENAME_FILE = path.join(__dirname, "rename-tab.applescript");
const ALIAS = path.join(os.homedir(), ".terminal-hub", "aliases.json");
const LIST_FILE = path.join(__dirname, "list-tabs.applescript");
const KEEP_CLOSED_MS = 30 * 24 * 3600 * 1000;
const MAX_CLOSED = 100;

const run = (cmd, args) =>
  new Promise((res) => execFile(cmd, args, { maxBuffer: 4e6 }, (err, out) => res({ err, out: out || "" })));

let aliases = {};
try { aliases = JSON.parse(fs.readFileSync(ALIAS, "utf8")); } catch {}
const saveAliases = () => { fs.writeFileSync(ALIAS + ".tmp", JSON.stringify(aliases, null, 2), { mode: 0o600 }); fs.renameSync(ALIAS + ".tmp", ALIAS); };
const aliasFor = (t) => (t.sessionId && aliases["sid:" + t.sessionId]) || aliases["key:" + t.key] || "";
const TOOL_RUNNING = [[/\b(npm|node|next|vite|npx|pnpm|yarn)\b/, "Node.js"], [/python/, "Python"], [/cargo|rustc/, "Rust"], [/\bgh\b/, "GitHub"], [/clasp/, "GAS"]];
let tabs = {};
let lastError = "";
try { tabs = JSON.parse(fs.readFileSync(DATA, "utf8")); } catch {}
const save = () => {
  fs.writeFileSync(DATA + ".tmp", JSON.stringify(tabs, null, 2), { mode: 0o600 });
  fs.renameSync(DATA + ".tmp", DATA);
};

async function cwdOf(pid) {
  const { out } = await run("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]);
  const m = out.match(/^n(.+)$/m);
  return m ? m[1] : "";
}

async function inspectTty(tty) {
  const short = tty.replace("/dev/", "");
  const { out } = await run("ps", ["-t", short, "-o", "pid=,command="]);
  const procs = out.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
    const i = l.indexOf(" ");
    return { pid: Number(l.slice(0, i)), cmd: l.slice(i + 1).trim() };
  }).sort((a, b) => a.pid - b.pid);
  if (!procs.length) return null;
  if (procs.some((p) => /\bSCREEN\b|screen -d -r th-/.test(p.cmd))) return { managed: true };
  const root = procs[0];
  const claude = procs.find((p) => /(^|\/)claude(\s|$)/.test(p.cmd));
  let kind = "shell", sessionId = null, cwd = "", name = "", status = "", statusAt = 0;
  if (claude) {
    try {
      const o = JSON.parse(fs.readFileSync(path.join(SESS, `${claude.pid}.json`), "utf8"));
      kind = "claude"; sessionId = o.sessionId || null; cwd = o.cwd || ""; name = o.name || ""; status = o.status || ""; statusAt = Number(o.updatedAt) || 0;
    } catch {}
  }
  if (!cwd) cwd = await cwdOf(procs.find((p) => /(^|\/)-?(zsh|bash|fish)$/.test(p.cmd.split(" ")[0]))?.pid || root.pid);
  const fg = procs.filter((p) => p.pid !== root.pid && !/^-?(zsh|bash|fish)$/.test(p.cmd)).pop();
  return { key: `${short}:${root.pid}`, kind, sessionId, cwd, name, status, statusAt, running: fg ? fg.cmd.slice(0, 120) : "" };
}

async function scan() {
  const now = Date.now();
  const alive = (await run("pgrep", ["-x", "Terminal"])).out.trim();
  const seen = new Set();
  if (alive) {
    const r = await run("osascript", [LIST_FILE]);
    if (r.err) { lastError = String(r.err.message || r.err).slice(0, 300); return; } // 取得失敗時は「閉じた」と判断しない
    lastError = "";
    for (const line of r.out.split("\n")) {
      const [tty, title] = line.split("\t");
      if (!tty || !tty.startsWith("/dev/")) continue;
      const info = await inspectTty(tty);
      if (!info || info.managed) continue;
      seen.add(info.key);
      const prev = tabs[info.key] || { firstSeen: now };
      let tools = prev.tools || {};
      let topic = prev.topic || "", lastPrompt = prev.lastPrompt || "";
      if (info.kind === "claude" && info.sessionId) { try { const r = insights.update(info.sessionId, info.cwd); tools = { ...r.tools }; topic = r.firstPrompt || topic; lastPrompt = r.lastPrompt || lastPrompt; } catch {} }
      else { tools = {}; for (const [re, n] of TOOL_RUNNING) if (re.test(info.running || "")) tools[n] = 1; }
      const scanned = (title || "").trim();
      const keepRaw = prev.title && scanned && scanned === aliasFor({ ...prev, ...info }); // アプリで付けた名前を Terminal に反映しただけなら、元の名前を保持
      tabs[info.key] = { ...prev, ...info, tools, topic, lastPrompt, title: keepRaw ? prev.title : scanned || prev.title || "(無題)", lastSeen: now, closedAt: null };
    }
  }
  for (const t of Object.values(tabs)) if (!t.closedAt && !manualCat(t)) autoOf(t, true);
  for (const [k, t] of Object.entries(tabs)) if (!seen.has(k) && !t.closedAt) t.closedAt = now;
  // 再開済みの会話は「消えたタブ」から外す
  const openIds = new Set(Object.values(tabs).filter((t) => !t.closedAt && t.sessionId).map((t) => t.sessionId));
  const latestClosed = {};
  for (const [k, t] of Object.entries(tabs)) {
    if (!t.closedAt) continue;
    if ((t.sessionId && openIds.has(t.sessionId)) || now - t.closedAt > KEEP_CLOSED_MS) { delete tabs[k]; continue; }
    if (t.sessionId) {
      const o = latestClosed[t.sessionId];
      if (o && tabs[o]) { if (tabs[o].closedAt >= t.closedAt) { delete tabs[k]; continue; } delete tabs[o]; }
      latestClosed[t.sessionId] = k;
    }
  }
  const closed = Object.entries(tabs).filter(([, t]) => t.closedAt).sort((a, b) => b[1].closedAt - a[1].closedAt);
  for (const [k] of closed.slice(MAX_CLOSED)) delete tabs[k];
  save();
}

const CATS = ["hp", "app", "other"];
// 分類は「手で決めた分類(最優先)」→「自動の分類」→「その他」の順に決まる。
// 手で決めたものは、「その他」も含めて、自動では上書きしない。
const manualCat = (t) => { const v = (t.sessionId && aliases["cat:sid:" + t.sessionId]) || aliases["cat:key:" + t.key]; return CATS.includes(v) ? v : null; };
const autoKey = (t) => (t.sessionId ? "auto:sid:" + t.sessionId : "auto:key:" + t.key);
// 自動の分類は、保存して固定する(Claude が題名を書き換えても、タブが勝手に動かないように)。
// ただし、判断の元になった「最初の依頼文」が変わったとき(読み取れていなかったタブで、あとから読めたときなど)は、
// 少ない情報で決めた古い判断を引きずらないよう、一度だけ判断し直す。保存の形: "分類:理由#依頼文の印"
const sigOf = (topic) => require("crypto").createHash("md5").update(String(topic || "")).digest("hex").slice(0, 8);
function parseAuto(stored) {
  if (!stored) return null;
  const h = stored.lastIndexOf("#"), body = h >= 0 ? stored.slice(0, h) : stored, sig = h >= 0 ? stored.slice(h + 1) : null;
  const i = body.indexOf(":"), cat = body.slice(0, i);
  return CATS.includes(cat) ? { cat, why: body.slice(i + 1), sig } : null;
}
function autoOf(t, save) {
  const key = autoKey(t), sig = sigOf(t.topic), kept = parseAuto(aliases[key]);
  if (kept && kept.sig === sig) return { cat: kept.cat, why: kept.why };
  const r = classify({ title: t.title, topic: t.topic }, learner.score(t.title, t.topic));
  if (r.cat === "other") return kept ? { cat: kept.cat, why: kept.why } : r; // 自信がないときは、前の判断をそのまま使う
  if (save) { aliases[key] = r.cat + ":" + r.why + "#" + sig; saveAliases(); }
  return r;
}
const catOf = (t) => manualCat(t) || autoOf(t, false).cat;
// cat = "hp" | "app" | "other"(手で決める) / "auto"(手で決めた分類を外して、自動に戻す)
function setCategory(key, cat) {
  const t = tabs[key]; if (!t || !(CATS.includes(cat) || cat === "auto")) return false;
  const ak = t.sessionId ? "cat:sid:" + t.sessionId : "cat:key:" + key;
  delete aliases["cat:key:" + key]; if (t.sessionId) delete aliases["cat:sid:" + t.sessionId];
  if (cat === "auto") delete aliases[autoKey(t)]; // 自動に戻すときは、あらためて判断し直す
  else aliases[ak] = cat;
  // 手で「HP制作」「アプリ制作」に移したときだけ、言葉を覚える。それ以外(その他・自動に戻す)は、そのタブの分を忘れる
  learner.learn(t.sessionId || key, cat, t.title, t.topic, isBuiltin);
  saveAliases(); return true;
}
const isPinned = (t) => !!((t.sessionId && aliases["pin:sid:" + t.sessionId]) || aliases["pin:key:" + t.key]);
const withClaude = (t) => (t.kind === "claude" ? { Claude: 1, ...(t.tools || {}) } : t.tools || {});
const view = () => {
  const all = Object.values(tabs);
  const strip = (t) => ({ category: catOf(t), catManual: !!manualCat(t), catAuto: !manualCat(t) && catOf(t) !== "other", catWhy: manualCat(t) ? "" : autoOf(t, false).why, topic: t.topic || "", lastPrompt: t.lastPrompt || "", pinned: isPinned(t), key: t.key, title: aliasFor(t) || t.title, rawTitle: t.title, renamed: !!aliasFor(t), kind: t.kind, cwd: t.cwd, sessionId: t.sessionId, status: t.status, statusAt: t.statusAt, running: t.running, tools: withClaude(t), lastSeen: t.lastSeen, closedAt: t.closedAt });
  return {
    error: lastError,
    home: os.homedir(),
    open: all.filter((t) => !t.closedAt).sort((a, b) => a.firstSeen - b.firstSeen).map(strip),
    closed: all.filter((t) => t.closedAt).sort((a, b) => b.closedAt - a.closedAt).map(strip),
  };
};

async function rename(key, name) {
  const t = tabs[key]; if (!t) return false;
  name = String(name || "").trim().slice(0, 100);
  const ak = t.sessionId ? "sid:" + t.sessionId : "key:" + key;
  if (name) aliases[ak] = name; else delete aliases[ak];
  saveAliases();
  // Terminal 側のタブ名にも反映を試みる(Claude が書き換えることがあるため、アプリ側の名前が正)
  if (!t.closedAt) await run("osascript", [RENAME_FILE, "/dev/" + key.split(":")[0], name || t.title]);
  return true;
}

function setPin(key, on) {
  const t = tabs[key]; if (!t) return false;
  const ak = t.sessionId ? "pin:sid:" + t.sessionId : "pin:key:" + key;
  if (on) aliases[ak] = 1; else { delete aliases[ak]; delete aliases["pin:key:" + key]; }
  saveAliases(); return true;
}
async function focusTab(key) {
  const t = tabs[key]; if (!t || t.closedAt) return false;
  const r = await run("osascript", [FOCUS_FILE, "/dev/" + key.split(":")[0]]);
  return r.out.trim() === "ok";
}

const OPENABLE = new Set(["html", "htm", "png", "jpg", "jpeg", "gif", "webp", "svg", "pdf", "md", "txt", "css", "json", "csv", "js", "jsx", "ts", "tsx", "rs", "py", "toml", "yaml", "yml"]);
const tilde = (p) => p.replace(os.homedir(), "~");

/** 実際に HTML のページを返す localhost のポートだけを「ページ」として扱う(内部通信用のポートを除外) */
async function isWebPage(port) {
  try {
    const r = await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(800), redirect: "manual" });
    return /text\/html/i.test(r.headers.get("content-type") || "") || (r.status >= 300 && r.status < 400);
  } catch { return false; }
}

async function ttyDescendants(key) {
  const tty = key.split(":")[0];
  const [a, b] = await Promise.all([run("ps", ["-t", tty, "-o", "pid="]), run("ps", ["-axo", "pid=,ppid="])]);
  const kids = {};
  for (const l of b.out.split("\n")) { const [p, pp] = l.trim().split(/\s+/).map(Number); if (p) (kids[pp] = kids[pp] || []).push(p); }
  const set = new Set(a.out.split("\n").map((x) => Number(x.trim())).filter(Boolean));
  const stack = [...set];
  while (stack.length) for (const c of kids[stack.pop()] || []) if (!set.has(c)) { set.add(c); stack.push(c); }
  return set;
}

/** そのタブの「生成物」: 書き込んだファイル + 動いているページ(localhost) */
async function detail(key) {
  const t = tabs[key]; if (!t) return null;
  const listen = await insights.listening();
  const urls = new Map(); let files = [];
  if (!t.closedAt) {
    const pids = await ttyDescendants(key);
    for (const l of listen) if (pids.has(l.pid)) urls.set(l.port, "このタブで起動中");
  }
  if (t.sessionId) {
    const rec = insights.update(t.sessionId, t.cwd);
    for (const [p, v] of rec.files) if (!/\/scratchpad\/|^\/private\/tmp\/|^\/tmp\/|\/node_modules\/|\/target\/|\/\.git\//.test(p)) files.push({ path: p, ts: v.ts });
    for (const port of rec.ports) if (!urls.has(port) && listen.some((l) => l.port === port)) urls.set(port, "会話に出てきたページ(今も動作中)");
  } else if (t.cwd) {
    files = insights.recentFiles(t.cwd, Date.now() - 24 * 3600 * 1000);
  }
  for (const port of [...urls.keys()]) if (!(await isWebPage(port))) urls.delete(port);
  files = files.filter((f) => { try { return fs.statSync(f.path).isFile(); } catch { return false; } })
    .sort((a, b) => b.ts - a.ts).slice(0, 40)
    .map((f) => ({ path: f.path, rel: f.path.startsWith((t.cwd || "\0") + "/") ? f.path.slice(t.cwd.length + 1) : tilde(f.path), ts: f.ts, canOpen: OPENABLE.has(path.extname(f.path).slice(1).toLowerCase()) }));
  return { files, urls: [...urls].map(([port, note]) => ({ url: `http://localhost:${port}`, note })), note: t.sessionId ? "この会話が書き込んだ・編集したファイルです" : "このフォルダで直近24時間に更新されたファイルです" };
}

/** ファイルを開く/Finderで表示。そのタブの生成物(または作業フォルダ内)に限る。 */
async function openPath(key, p, reveal) {
  const t = tabs[key]; if (!t || typeof p !== "string" || !path.isAbsolute(p)) return "NG";
  let real; try { real = fs.realpathSync(p); } catch { return "NOTFOUND"; }
  const known = t.sessionId ? insights.update(t.sessionId, t.cwd).files.has(p) : false;
  let inCwd = false; try { const c = fs.realpathSync(t.cwd); inCwd = real.startsWith(c + "/"); } catch {}
  if (!known && !inCwd) return "FORBIDDEN";
  if (reveal || !OPENABLE.has(path.extname(real).slice(1).toLowerCase())) { await run("open", ["-R", real]); return "revealed"; }
  await run("open", ["--", real]); return "opened";
}

// ツールの「ログイン状態」。ログインは Mac 全体のもので、タブごとではない(60秒キャッシュ)。
const EXTRA = `${os.homedir()}/.npm-global/bin:${os.homedir()}/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`;
const runP = (cmd, args) => new Promise((res) => execFile(cmd, args, { env: { ...process.env, PATH: EXTRA }, timeout: 8000 }, (err, out, e2) => res({ err, out: out || "", all: (out || "") + (e2 || "") })));
let toolCache = { at: 0, v: [] };
async function toolStatus() {
  if (Date.now() - toolCache.at < 60000 && toolCache.v.length) return toolCache.v;
  const [gh, vc, node, git] = await Promise.all([runP("gh", ["auth", "status"]), runP("vercel", ["whoami"]), runP("node", ["-v"]), runP("git", ["config", "--get", "user.name"])]);
  const missing = (r) => r.err && r.err.code === "ENOENT";          // コマンド自体が無い
  const ghUser = (gh.all.match(/account\s+(\S+)/) || [])[1];
  const clasp = fs.existsSync(path.join(os.homedir(), ".clasprc.json"));
  const hasClaude = fs.existsSync(path.join(os.homedir(), ".claude"));
  const v = [
    { id: "Claude", state: hasClaude ? "ok" : "no", detail: hasClaude ? "Claude Code を使用中" : "Claude Code の記録が見つかりません(使っていなければ問題ありません)" },
    { id: "GitHub", state: missing(gh) ? "no" : gh.err ? "no" : "ok", detail: missing(gh) ? "未導入(gh コマンドがありません)" : gh.err ? "未ログイン(gh auth login)" : `ログイン済み: ${ghUser || ""}` },
    { id: "Vercel", state: missing(vc) ? "no" : vc.err ? "no" : "ok", detail: missing(vc) ? "未導入(vercel コマンドがありません)" : vc.err ? "未ログイン(vercel login)" : `ログイン済み: ${vc.out.trim().split("\n").pop() || ""}` },
    { id: "Node.js", state: node.err ? "no" : "ok", detail: node.err ? "未導入" : node.out.trim() },
    { id: "GAS", state: clasp ? "ok" : "no", detail: clasp ? "clasp ログイン済み" : "未ログイン(clasp login)" },
    { id: "Git", state: git.out.trim() ? "ok" : "no", detail: git.out.trim() ? `ユーザー名: ${git.out.trim()}` : "ユーザー名が未設定(コミット時に必要)" },
    { id: "21st", state: "unknown", detail: "Claude の連携(MCP)経由。このアプリからは確認できません" },
    { id: "Google", state: "unknown", detail: "Claude の連携(Gmail/Drive 等)経由。確認不可" },
  ];
  toolCache = { at: Date.now(), v };
  return v;
}

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const restoreCommand = (t) => {
  const cd = t.cwd ? `cd ${q(t.cwd)} && ` : "";
  return t.kind === "claude" && /^[0-9a-f-]{36}$/.test(t.sessionId || "") ? `${cd}claude --resume ${t.sessionId}` : `${cd}clear`;
};

let timer = null;
function start() {
  if (timer) return;
  const loop = async () => { try { await scan(); } catch (e) { console.error("tabs scan:", e.message); } timer = setTimeout(loop, 5000); };
  loop();
}

module.exports = { _autoOf: autoOf, start, view, get: (k) => tabs[k], remove: (k) => { delete tabs[k]; save(); }, restoreCommand, rename, setPin, setCategory, focusTab, detail, openPath, toolStatus, titleOf: (t) => aliasFor(t) || t.title };
