// Claude Code の会話記録(~/.claude/projects/**/<sessionId>.jsonl)から、
// 「使ったツール」「書き込んだファイル」「出てきた localhost の番号」を読み取る。読み取り専用・ローカルのみ。
// 追記分だけを読む(差分読み込み)ので、動いている会話でも軽い。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const PROJECTS = path.join(os.homedir(), ".claude", "projects");
const cache = new Map(); // sessionId -> { file, offset, tools, files, ports }

function findFile(sessionId, cwd) {
  const enc = String(cwd || "").replace(/[^a-zA-Z0-9]/g, "-");
  const p = path.join(PROJECTS, enc, `${sessionId}.jsonl`);
  if (fs.existsSync(p)) return p;
  try {
    for (const d of fs.readdirSync(PROJECTS)) {
      const q = path.join(PROJECTS, d, `${sessionId}.jsonl`);
      if (fs.existsSync(q)) return q;
    }
  } catch {}
  return null;
}

const MCP = [
  [/^mcp__21st__/, "21st"],
  [/^mcp__plugin_vercel/, "Vercel"],
  [/^mcp__claude_ai_Gmail/, "Gmail"],
  [/^mcp__claude_ai_Google_(Drive|Docs|Sheets|Slides|Calendar)/, "Google"],
  [/^mcp__claude-artifacts|^mcp__claude_ai_Claude_Docs/, "Artifacts"],
  [/^mcp__plugin_expo/, "Expo"],
];
const BASH = [
  [/^gh$/, "GitHub"], [/^git$/, "Git"], [/^(npm|npx|node|pnpm|yarn|bun)$/, "Node.js"],
  [/^clasp$/, "GAS"], [/^(vercel|vc)$/, "Vercel"], [/^(cargo|rustc|rustup)$/, "Rust"],
  [/^python3?$/, "Python"], [/^(codex)$/, "Codex"],
];

function firstWords(cmd) {
  const out = [];
  for (let seg of String(cmd).split(/&&|\|\||;|\||\n/)) {
    seg = seg.trim().replace(/^(\w+=\S*\s+)+/, "");
    if (/^cd\s/.test(seg)) continue;
    const w = seg.split(/\s+/)[0].replace(/^.*\//, "");
    if (w) out.push(w);
  }
  return out;
}

/** Bash コマンドから、`cat > file` / `tee file` / `> file` で作られたファイルを拾う(ヒアドキュメントの本文は読み飛ばす) */
function bashFiles(command, cwd) {
  const out = []; let dir = cwd || os.homedir(); let heredoc = null;
  const abs = (t) => {
    t = t.replace(/^['"]|['"]$/g, "");
    if (!t || t.startsWith("&") || t === "/dev/null" || /[$`*{}()]/.test(t)) return null;
    if (t.startsWith("~")) t = os.homedir() + t.slice(1);
    return path.isAbsolute(t) ? t : path.join(dir, t);
  };
  for (const line of String(command).split("\n")) {
    if (heredoc) { if (line.trim() === heredoc) heredoc = null; continue; }
    const hd = line.match(/<<-?\s*['"]?(\w+)['"]?/);
    for (const seg of line.split(/&&|\|\||;/)) {
      const cd = seg.trim().match(/^cd\s+(\S+)/);
      if (cd) { const d = abs(cd[1]); if (d) dir = d; continue; }
      for (const m of seg.matchAll(/(?:^|\s)(?:tee(?:\s+-a)?\s+|\d?>>?\s*)(\S+)/g)) { const f = abs(m[1]); if (f) out.push(f); }
    }
    if (hd) heredoc = hd[1];
  }
  return out;
}

function addTool(rec, name) { rec.tools[name] = (rec.tools[name] || 0) + 1; }

function userText(o) {
  if (o.isMeta || o.type !== "user") return "";
  let c = o.message?.content;
  if (Array.isArray(c)) c = c.filter((x) => x && x.type === "text").map((x) => x.text).join(" ");
  if (typeof c !== "string") return "";
  c = c.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").replace(/<pasted_content[^>]*>[\s\S]*?<\/pasted_content[^>]*>/g, "[貼り付け]").trim();
  if (!c || c.startsWith("<") || c.startsWith("[Request interrupted") || c.startsWith("Caveat:") || c.startsWith("This session is being continued")) return "";
  return c.replace(/\s+/g, " ").slice(0, 90);
}

function handleLine(rec, line) {
  for (const m of line.matchAll(/localhost:(\d{2,5})/g)) rec.ports.add(Number(m[1]));
  if (line.includes('"type":"user"') && !line.includes('"tool_result"')) {
    try { const t = userText(JSON.parse(line)); if (t) { if (!rec.firstPrompt) rec.firstPrompt = t; rec.lastPrompt = t; } } catch {}
  }
  if (!line.includes('"tool_use"')) return;
  let o;
  try { o = JSON.parse(line); } catch { return; }
  const ts = Date.parse(o.timestamp) || 0;
  for (const c of o.message?.content || []) {
    if (!c || c.type !== "tool_use") continue;
    const n = c.name || "";
    const mcp = MCP.find(([re]) => re.test(n));
    if (mcp) addTool(rec, mcp[1]);
    if (n === "Bash") {
      for (const w of firstWords(c.input?.command)) { const b = BASH.find(([re]) => re.test(w)); if (b) addTool(rec, b[1]); }
      for (const f of bashFiles(c.input?.command, rec.cwd)) rec.files.set(f, { ts, written: true });
    }
    if (/^(Write|Edit|NotebookEdit|MultiEdit)$/.test(n)) {
      const fp = c.input?.file_path || c.input?.notebook_path;
      if (fp && path.isAbsolute(fp)) rec.files.set(fp, { ts, written: n === "Write" || (rec.files.get(fp)?.written ?? false) });
    }
  }
}

/** 追記分だけ読み込む。戻り値: { tools, files, ports } */
function update(sessionId, cwd) {
  let rec = cache.get(sessionId);
  if (!rec) { rec = { firstPrompt: "", lastPrompt: "", cwd, file: findFile(sessionId, cwd), offset: 0, tools: {}, files: new Map(), ports: new Set(), tail: "" }; cache.set(sessionId, rec); }
  if (!rec.file) { rec.file = findFile(sessionId, cwd); if (!rec.file) return rec; }
  let st; try { st = fs.statSync(rec.file); } catch { return rec; }
  if (st.size < rec.offset) { rec.offset = 0; rec.tools = {}; rec.files = new Map(); rec.ports = new Set(); rec.tail = ""; rec.firstPrompt = ""; rec.lastPrompt = ""; }
  if (st.size === rec.offset) return rec;
  const fd = fs.openSync(rec.file, "r");
  try {
    const CH = 8 * 1024 * 1024;
    while (rec.offset < st.size) {
      const len = Math.min(CH, st.size - rec.offset);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, rec.offset);
      rec.offset += len;
      const text = rec.tail + buf.toString("utf8");
      const lines = text.split("\n");
      rec.tail = lines.pop(); // 未完成の最終行は次回に回す
      for (const l of lines) if (l) handleLine(rec, l);
    }
  } finally { fs.closeSync(fd); }
  return rec;
}

/** いま待ち受け中の TCP ポート → [{pid, port}] */
function listening() {
  return new Promise((res) =>
    execFile("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"], { maxBuffer: 4e6 }, (err, out) => {
      const r = []; let pid = 0;
      for (const l of (out || "").split("\n")) {
        if (l[0] === "p") pid = Number(l.slice(1));
        else if (l[0] === "n") { const m = l.match(/:(\d+)$/); if (m) r.push({ pid, port: Number(m[1]) }); }
      }
      res(r);
    })
  );
}

const SKIP = new Set(["node_modules", ".git", ".next", "dist", "target", ".cache", "build", ".turbo", ".venv", "__pycache__"]);
/** フォルダ内で最近更新されたファイル(会話が無いシェル用) */
function recentFiles(root, sinceMs, limit = 30) {
  const found = []; let seen = 0;
  const walk = (dir, depth) => {
    if (depth > 4 || seen > 8000) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith(".") && e.name !== ".env.example") continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(p, depth + 1); }
      else if (e.isFile()) { seen++; try { const m = fs.statSync(p).mtimeMs; if (m >= sinceMs) found.push({ path: p, ts: m }); } catch {} }
    }
  };
  walk(root, 0);
  return found.sort((a, b) => b.ts - a.ts).slice(0, limit);
}

module.exports = { update, listening, recentFiles };
