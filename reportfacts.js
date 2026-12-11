// 日報の材料(事実データ)を集める。読むだけで、何も変えない。
// - 材料: Claude の会話記録(時刻・作業フォルダ・コマンド名・成否だけ)、手打ちの記録(cmdlog)、git のコミット、カレンダーの予定
// - 読まないもの: 会話の本文、依頼文、コマンドの引数、コマンドの出力
// - ここでは、AI へ送らない。伏せる処理(3-2)と送る処理(3-3)は、別のファイル。
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const readline = require("readline");
const { execFile } = require("child_process");

const DEFAULT_GAP_MIN = 10;      // コマンドの間隔が、これ以上(分)空いたら、別の作業とする
const TOP_COMMANDS = 12;         // プロジェクトごとに、出すコマンドの種類の数(あとは「他」にまとめる)
const SKIP_DIRS = new Set(["Library", "Applications", "Movies", "Music", "Pictures", "Public", "node_modules", "Desktop", "Documents", "Downloads"]);
const PREFIXES = new Set(["sudo", "env", "time", "nohup", "command", "exec", "builtin", "noglob", "nice", "do", "then", "else", "elif", "while", "until", "if", "!"]);   // 「本物のコマンド」の前に付くもの
const SEG_SKIP = new Set(["for", "select", "case", "done", "fi", "esac", "in", "{", "}", "break", "continue", "return", "local", "declare", "typeset", "readonly", "shift", "trap"]);                                                           // 区間ぜんぶが、コマンドではないもの
// 補助的なコマンド: 数は数える(commandTotal)が、「何をしたか」の一覧(commands)には、出さない。AI に渡す材料の、ノイズになるため
const HELPERS = new Set(["cd", "echo", "ls", "pwd", "cat", "head", "tail", "cut", "sed", "awk", "grep", "egrep", "rg", "sort", "uniq", "wc", "tr", "tee", "xargs", "true", "false", "sleep", "printf", "test", "which", "date", "export", "source", "read", "exit", "clear", "basename", "dirname", "wait", "stat", "file", "find", "diff", "open", "set", "unset", "alias", "type", "[", "[["]);

const bad = (msg) => Object.assign(new Error(msg), { code: 400 });
const pad = (n) => String(n).padStart(2, "0");
const hhmm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dateStr = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const gitTime = (ms) => { const d = new Date(ms); return `${dateStr(ms)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

// ---------------------------------------------------------------- 日付
function dayBounds(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  if (!m) throw bad("日付は YYYY-MM-DD の形で指定してください");
  const y = +m[1], mo = +m[2], d = +m[3];
  const a = new Date(y, mo - 1, d);
  if (a.getFullYear() !== y || a.getMonth() !== mo - 1 || a.getDate() !== d) throw bad("存在しない日付です");
  return { from: a.getTime(), to: new Date(y, mo - 1, d + 1).getTime() };
}

// ---------------------------------------------------------------- コマンド名(引数は、捨てる)
// 「FOO=1 sudo git commit -m "x"」→ ["git"]、「cd a && npm run dev | tee log」→ ["cd","npm","tee"]
// 複数行(ヒアドキュメントなど)は、最初の行だけ。名前に使えない文字を含むものは、捨てる。
function commandNames(cmd) {
  let s = String(cmd || "").split("\n")[0].replace(/\\\s*$/, "");
  s = s.replace(/<<-?.*$/, "");                                                  // ヒアドキュメントの印から後ろ
  s = s.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');                              // 引用符の中は、空にする(中の ; や && を、区切りと取り違えない)
  s = s.replace(/\$\(|`|\(/g, " ; ").replace(/\)/g, " ");                                              // $( ) と ` ` の中も、別のコマンドとして数える(閉じる ) は、取るだけ。あとに続く文字は、前のコマンドの引数)
  s = s.replace(/\d*>&\d+|&>>?\s*\S+|\d*>>?\s*\S+|<\s*\S+/g, " ");                     // リダイレクト(2>&1、> file、< file)は、コマンドではない
  const out = [];
  for (const seg of s.split(/&&|\|\||;|\||&/)) {
    const toks = seg.trim().split(/\s+/).filter(Boolean);
    let name = null;
    for (let t of toks) {
      t = t.replace(/^[({!]+/, "");
      if (!t) continue;
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) continue;                          // 環境変数の代入(値は、見ない)
      if (PREFIXES.has(t)) continue;
      if (SEG_SKIP.has(t)) break;                                                // for / done / fi など
      name = t.includes("/") ? path.basename(t) : t; break;
    }
    if (name && /^[A-Za-z0-9._][A-Za-z0-9._+-]{0,31}$/.test(name)) out.push(name);
  }
  return out;
}

// ---------------------------------------------------------------- 作業時間
// 時刻の並びから、「間隔が gapMs 未満のところだけ」を足す。間隔が gapMs 以上なら、別の作業(足さない)。
function activeMs(times, gapMs) {
  const t = [...times].sort((a, b) => a - b);
  let sum = 0;
  for (let i = 1; i < t.length; i++) { const d = t[i] - t[i - 1]; if (d < gapMs) sum += d; }
  return sum;
}

// ---------------------------------------------------------------- Claude の会話記録
function walk(dir, out = []) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile() && e.name.endsWith(".jsonl")) out.push(p);
  }
  return out;
}

// [from, to) の間の、時刻・作業フォルダ・コマンド名・失敗だけを取り出す。本文・引数・出力は、保持しない。
async function readClaude(dir, from, to, dirOf = (cwd) => cwd) {
  const res = { files: 0, events: [], commands: [], fails: [] };
  for (const f of walk(dir)) {
    let st; try { st = fs.statSync(f); } catch { continue; }
    if (st.mtimeMs < from) continue;                              // この日より前に、最後に書かれたファイルは、読まない
    res.files++;
    const names = new Map();                                       // tool_use の id → 道具の名前
    const rl = readline.createInterface({ input: fs.createReadStream(f, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.includes('"timestamp"')) continue;
      const isU = line.includes('"type":"user"'), isA = line.includes('"type":"assistant"');
      if (!isU && !isA) continue;
      let o; try { o = JSON.parse(line); } catch { continue; }
      if (o.type !== "user" && o.type !== "assistant") continue;
      const t = Date.parse(o.timestamp);
      if (!(t >= from && t < to)) continue;
      const cwd = typeof o.cwd === "string" ? o.cwd : "";
      const c = o.message && o.message.content;
      let lineCwd = cwd;                                          // この行の時刻を、どのプロジェクトに数えるか
      if (Array.isArray(c)) {
        let first = true;
        for (const b of c) {
          if (!b || typeof b !== "object") continue;
          if (b.type === "tool_use") {
            const eff = b.name === "Bash" ? dirOf(cwd, b.input && b.input.command) || cwd : cwd;
            names.set(b.id, { name: b.name, cwd: eff });
            if (b.name === "Bash") { res.commands.push({ t, cwd: eff, names: commandNames(b.input && b.input.command) }); if (first) { lineCwd = eff; first = false; } }
          } else if (b.type === "tool_result") {
            const u = names.get(b.tool_use_id);
            if (u && first) { lineCwd = u.cwd; first = false; }
            if (b.is_error && u && u.name === "Bash") res.fails.push({ t, cwd: u.cwd });
          }
        }
      }
      res.events.push({ t, cwd: lineCwd });
    }
  }
  return res;
}

// ---------------------------------------------------------------- 手打ちの記録(cmdlog)
function readCmdlog(file, from, to) {
  const out = [];
  let text = ""; try { text = fs.readFileSync(file, "utf8"); } catch { return { installed: false, entries: out }; }
  for (const l of text.split("\n")) {
    if (!l.trim()) continue;
    let o; try { o = JSON.parse(l); } catch { continue; }
    if (!o || typeof o.t !== "number" || !(o.t >= from && o.t < to)) continue;
    out.push({ t: o.t, cwd: typeof o.cwd === "string" ? o.cwd : "", names: Array.isArray(o.cmds) ? o.cmds.filter((x) => typeof x === "string" && /^[A-Za-z0-9._][A-Za-z0-9._+-]{0,31}$/.test(x)) : [], exit: Number.isInteger(o.exit) ? o.exit : 0 });
  }
  return { installed: true, entries: out };
}

// ---------------------------------------------------------------- git
const git = (dir, args, ms = 10000) => new Promise((res) =>
  execFile("git", ["--no-optional-locks", "-C", dir, ...args], { timeout: ms, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } }, (e, out) => res(e ? "" : String(out))));

// 「@@短いID|時刻|題名」の行と、そのあとの「追加\t削除\tパス」の行
function parseGitLog(text) {
  const out = []; let cur = null;
  for (const l of String(text).split("\n")) {
    if (l.startsWith("@@")) {
      const i = l.indexOf("|"), j = l.indexOf("|", i + 1);
      if (i < 0 || j < 0) { cur = null; continue; }
      cur = { id: l.slice(2, i), t: Number(l.slice(i + 1, j)) * 1000, msg: l.slice(j + 1), files: 0, add: 0, del: 0 };
      out.push(cur);
    } else if (cur) {
      const m = /^(\d+|-)\t(\d+|-)\t/.exec(l);
      if (m) { cur.files++; cur.add += m[1] === "-" ? 0 : Number(m[1]); cur.del += m[2] === "-" ? 0 : Number(m[2]); }
    }
  }
  return out;
}

async function readCommits(repo, from, to) {
  const name = (await git(repo, ["config", "user.name"])).trim();
  const args = ["log", "--branches", "--no-merges", "--numstat", `--since=${gitTime(from - 86400000)}`, `--until=${gitTime(to + 86400000)}`, "--format=@@%h|%ct|%s"];
  if (name) args.push("--author=" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const seen = new Set();
  return parseGitLog(await git(repo, args)).filter((c) => c.t >= from && c.t < to && !seen.has(c.id) && seen.add(c.id));
}

// ---------------------------------------------------------------- 作業フォルダ → プロジェクト
function create({ home = os.homedir(), claudeDir = path.join(os.homedir(), ".claude", "projects"), cmdlogFile = path.join(os.homedir(), ".terminal-hub", "cmdlog.jsonl"), calendar = null, tabs = () => ({ open: [], closed: [] }), now = () => Date.now() } = {}) {
  const topCache = new Map();
  const short = (p) => (p && (p === home || p.startsWith(home + "/")) ? "~" + p.slice(home.length) : p || "");

  // git のいちばん上のフォルダ(無ければ、null)。ホーム自身は、プロジェクトとして扱わない。
  function repoTop(cwd) {
    if (!cwd) return null;
    if (topCache.has(cwd)) return topCache.get(cwd);
    let d = cwd, top = null;
    for (let i = 0; i < 40; i++) {
      if (d === home || d === path.dirname(d)) break;
      if (fs.existsSync(path.join(d, ".git"))) { top = d; break; }
      d = path.dirname(d);
    }
    topCache.set(cwd, top);
    return top;
  }
  // [キー, 名前, パス]
  function projectOf(cwd) {
    const top = repoTop(cwd);
    if (top) return [top, path.basename(top), top];
    if (!cwd || cwd === home) return ["dir:~", "その他(ホーム)", home];
    if (cwd.startsWith(home + "/")) { const first = cwd.slice(home.length + 1).split("/")[0]; if (first.startsWith(".")) return ["dir:~", "その他(ホーム)", home]; return ["dir:" + first, `その他(${first})`, path.join(home, first)]; }
    return ["dir:" + cwd, `その他(${path.basename(cwd) || cwd})`, cwd];
  }

  // Bash コマンドが、実際に動いたフォルダ: 「cd 〇〇」「git -C 〇〇」、または、ホーム直下の git プロジェクトを指すパス。見つからなければ、null(起動したフォルダのまま)
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const homeRe = new RegExp("(?:~|\\$HOME|\\$\\{HOME\\}|" + esc(home) + ")/([A-Za-z0-9_][^/\\s\"'`;&|)]*)");
  function dirOf(cwd, command) {
    const line = String(command || "").split("\n")[0];
    const m = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/.exec(line) || /(?:^|[\s;&|])git\s+-C\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/.exec(line);
    let arg = m && (m[1] || m[2] || m[3] || m[4] || m[5] || m[6]);
    if (arg) {
      arg = arg.replace(/^~(?=\/|$)/, home).replace(/^\$\{?HOME\}?(?=\/|$)/, home);
      const abs = path.resolve(arg.startsWith("/") ? "/" : cwd || home, arg);
      if ((abs === home || abs.startsWith(home + "/")) && !path.relative(home, abs).startsWith(".")) return abs;
      return null;                                                   // ホームの外(/tmp など)は、使わない
    }
    const t = homeRe.exec(line);
    if (t) { const d = path.join(home, t[1]); if (repoTop(d) === d) return d; }
    return null;
  }

  function discoverRepos() {
    const found = new Set();
    try { for (const e of fs.readdirSync(home, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name) && fs.existsSync(path.join(home, e.name, ".git"))) found.add(path.join(home, e.name)); } catch {}
    return found;
  }

  async function facts(date, opts = {}) {
    const { from, to } = dayBounds(date);
    const n = now();
    if (from > n) throw bad("未来の日付は、指定できません");
    const gapMin = Math.min(120, Math.max(1, Math.round(Number(opts.gapMin) || DEFAULT_GAP_MIN)));
    const gapMs = gapMin * 60000;
    const excluded = (opts.excludeDirs || []).map((d) => String(d).replace(/\/+$/, "")).filter(Boolean);
    const isExcluded = (cwd) => !!cwd && excluded.some((d) => cwd === d || cwd.startsWith(d + "/"));

    const proj = new Map();
    const get = (cwd) => {
      const [key, name, p] = projectOf(cwd);
      if (!proj.has(key)) proj.set(key, { key, name, path: p, times: [], cmds: new Map(), fails: 0, commits: [], tabs: new Set() });
      return proj.get(key);
    };
    const addNames = (pj, names) => { for (const x of names) pj.cmds.set(x, (pj.cmds.get(x) || 0) + 1); };

    // 1) Claude の会話記録
    const cl = await readClaude(claudeDir, from, to, dirOf);
    let claudeEvents = 0;
    for (const e of cl.events) { if (isExcluded(e.cwd)) continue; get(e.cwd).times.push(e.t); claudeEvents++; }
    for (const c of cl.commands) { if (isExcluded(c.cwd)) continue; addNames(get(c.cwd), c.names); }
    for (const f of cl.fails) { if (isExcluded(f.cwd)) continue; get(f.cwd).fails++; }

    // 2) 手打ちの記録(ctrl-C の 130 は、失敗に数えない)
    const cm = readCmdlog(cmdlogFile, from, to);
    let cmdEntries = 0;
    for (const e of cm.entries) {
      if (isExcluded(e.cwd)) continue;
      const pj = get(e.cwd); pj.times.push(e.t); addNames(pj, e.names); cmdEntries++;
      if (e.exit !== 0 && e.exit !== 130) pj.fails++;
    }

    // 3) git のコミット(あなたの名前のものだけ)
    const repos = discoverRepos();
    for (const pj of [...proj.values()]) if (fs.existsSync(path.join(pj.path, ".git"))) repos.add(pj.path);
    let commitCount = 0;
    const lists = await Promise.all([...repos].filter((r) => !isExcluded(r)).map(async (r) => [r, await readCommits(r, from, to)]));
    for (const [r, list] of lists) {
      if (!list.length) continue;
      const pj = get(r);
      for (const c of list) { pj.commits.push({ id: "c:" + c.id, msg: c.msg, files: c.files, add: c.add, del: c.del, at: hhmm(c.t) }); pj.times.push(c.t); commitCount++; }
    }

    // 4) タブの題名(その日に見たタブ)
    try {
      const v = tabs() || {};
      for (const t of [...(v.open || []), ...(v.closed || [])]) {
        if (!t || !t.cwd || isExcluded(t.cwd) || !(t.lastSeen >= from && t.lastSeen < to) || !t.title || t.title === "(無題)") continue;
        const key = projectOf(t.cwd)[0];
        if (proj.has(key)) proj.get(key).tabs.add(String(t.title));
      }
    } catch {}

    // 5) 予定
    const events = []; let calStatus = "未接続"; let tomorrowEvents = [];
    if (calendar && typeof calendar.range === "function") {
      try {
        const [d1, d2] = await Promise.all([calendar.range(from, to), calendar.range(to, new Date(new Date(to).getFullYear(), new Date(to).getMonth(), new Date(to).getDate() + 1).getTime())]);
        if (d1 && d1.configured) {
          calStatus = d1.ok ? "ok" : "エラー";
          const fmt = (list, p) => list.map((e, i) => ({ id: p + (i + 1), title: String(e.title || ""), start: e.allDay ? "終日" : hhmm(e.start), end: e.allDay ? "" : hhmm(e.end), allDay: !!e.allDay }));
          events.push(...fmt(d1.events || [], "e"));
          tomorrowEvents = fmt((d2 && d2.events) || [], "t");
        }
      } catch { calStatus = "エラー"; }
    }

    // 組み立て
    const projects = [...proj.values()].map((pj) => {
      const all = [...pj.cmds.entries()];
      const ranked = all.filter((x) => !HELPERS.has(x[0])).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const commands = Object.fromEntries(ranked.slice(0, TOP_COMMANDS));
      const rest = ranked.slice(TOP_COMMANDS).reduce((s, x) => s + x[1], 0);
      if (rest) commands["(他)"] = rest;
      const helpers = all.filter((x) => HELPERS.has(x[0])).reduce((s, x) => s + x[1], 0);
      const ts = pj.times;
      return {
        name: pj.name, path: short(pj.path), isRepo: fs.existsSync(path.join(pj.path, ".git")),
        minutes: Math.round(activeMs(ts, gapMs) / 60000),
        first: ts.length ? hhmm(Math.min(...ts)) : null, last: ts.length ? hhmm(Math.max(...ts)) : null,
        commands, helpers, commandTotal: all.reduce((s, x) => s + x[1], 0), fails: pj.fails,
        commits: pj.commits.sort((a, b) => a.at.localeCompare(b.at)), tabs: [...pj.tabs].slice(0, 5), _key: pj.key,
      };
    }).filter((p) => p.minutes > 0 || p.commits.length > 0)      // 1回きりの操作(0分)で、コミットも無いものは、出さない
      .sort((a, b) => b.minutes - a.minutes || b.commits.length - a.commits.length || a.name.localeCompare(b.name))
      .map((p, i) => { const { _key, ...rest } = p; return { id: "p" + (i + 1), ...rest, _key }; });

    // 明日のこと(今日の分のときだけ。「いまの状態」なので、過去の日には、出さない)
    let tomorrow = null;
    if (dateStr(from) === dateStr(n)) {
      const items = [];
      await Promise.all(projects.filter((p) => p.isRepo).map(async (p) => {
        const dir = proj.get(p._key).path;
        const st = (await git(dir, ["status", "--porcelain"], 8000)).split("\n").filter(Boolean).length;
        const ahead = Number((await git(dir, ["rev-list", "--count", "@{u}..HEAD"], 8000)).trim()) || 0;
        if (st || ahead) items.push({ project: p.name, unsaved: st, unpushed: ahead });
      }));
      tomorrow = { events: tomorrowEvents, repos: items.sort((a, b) => a.project.localeCompare(b.project)) };
    }
    const outProjects = projects.map(({ _key, ...p }) => p);

    return {
      date: dateStr(from), generatedAt: n, gapMin, empty: outProjects.length === 0,
      totals: { minutes: outProjects.reduce((s, p) => s + p.minutes, 0), commits: commitCount, commands: outProjects.reduce((s, p) => s + p.commandTotal, 0), fails: outProjects.reduce((s, p) => s + p.fails, 0), events: events.length },
      projects: outProjects, events, tomorrow,
      sources: { claude: { files: cl.files, events: claudeEvents }, cmdlog: { installed: cm.installed, entries: cmdEntries }, git: { repos: repos.size, commits: commitCount }, calendar: calStatus },
    };
  }

  return { facts };
}

module.exports = { create, dayBounds, commandNames, activeMs, parseGitLog, readClaude, readCmdlog, DEFAULT_GAP_MIN };
