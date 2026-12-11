// 重いもの(CPU・メモリを多く使っているもの)を、見つける。読むだけ(何も止めない・変えない)。
// - Terminal のタブで動いているもの(Claude・node・next など)は、タブごとに、まとめて数える(どのタブが重いか、分かるように)
// - それ以外は、アプリごとに、まとめて数える(Chrome の補助プロセスなどを、1つにする)
// - 出すのは、名前(アプリ名・プログラム名)と数字だけ。コマンドの引数(鍵などが入りうる)は、集めない(ps の comm だけ使う)
// - CPU は、ps の値(直近の平均)。メモリは、各プロセスの実メモリの合計で、共有分の重複があり、およその値
const { execFile } = require("child_process");

// "  403     1 ??        18.5  61312 /System/.../WindowServer" → 1行1プロセス(パスに空白があっても読める)
function parsePs(text) {
  const rows = [];
  for (const line of String(text).split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    rows.push({ pid: +m[1], ppid: +m[2], tty: m[3], cpu: parseFloat(m[4]) || 0, rssKB: +m[5] || 0, path: m[6] });
  }
  return rows;
}

const base = (p) => String(p).split("/").pop().replace(/^-/, "");   // ログインシェルの「-zsh」は、「zsh」に

// 一番外側の「〇〇.app」を、アプリ名にする(Chrome の「…Helper.app」は、外側の「Google Chrome.app」に入る)
function appName(p) {
  const m = /\/([^/]+)\.app(?:\/|$)/.exec(String(p));
  return m ? m[1] : base(p);
}

function group(rows, openTabs = [], { limit = 5 } = {}) {
  const ttyToTab = new Map();
  for (const t of openTabs) { const tty = String(t.key || "").split(":")[0]; if (/^ttys\d+$/.test(tty)) ttyToTab.set(tty, t); }
  const groups = new Map();
  for (const r of rows) {
    const tab = ttyToTab.get(r.tty);
    const id = tab ? "t:" + tab.key : "a:" + appName(r.path);
    let g = groups.get(id);
    if (!g) groups.set(id, (g = { id, kind: tab ? "tab" : "app", key: tab ? tab.key : undefined, label: tab ? tab.title || "タブ" : appName(r.path), cpu: 0, rssKB: 0, n: 0, names: new Map() }));
    g.cpu += r.cpu; g.rssKB += r.rssKB; g.n++;
    g.names.set(base(r.path), (g.names.get(base(r.path)) || 0) + r.cpu + r.rssKB / 1e6);
  }
  const out = [...groups.values()].map((g) => ({
    kind: g.kind, key: g.key, label: String(g.label).slice(0, 60), cpu: Math.round(g.cpu * 10) / 10, memMB: Math.round(g.rssKB / 1024), n: g.n,
    detail: g.kind === "tab" ? [...g.names.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k).join("・") : (g.n > 1 ? `${g.n}個のプロセス` : ""),
  }));
  return {
    cpu: out.filter((g) => g.cpu >= 0.1).sort((a, b) => b.cpu - a.cpu).slice(0, limit),
    mem: out.slice().sort((a, b) => b.memMB - a.memMB).slice(0, limit),
    procs: rows.length,
  };
}

let cache = { at: 0, val: null };
function collect(openTabs, runner = (cb) => execFile("ps", ["-axo", "pid=,ppid=,tty=,pcpu=,rss=,comm="], { timeout: 4000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } }, cb), now = Date.now()) {
  if (cache.val && now - cache.at < 4000) return Promise.resolve(cache.val);
  return new Promise((resolve) => runner((err, out) => {
    if (err && !out) return resolve(cache.val || { cpu: [], mem: [], procs: 0, error: true });
    cache = { at: now, val: { ...group(parsePs(out), openTabs), at: now } };
    resolve(cache.val);
  }));
}
const resetCache = () => { cache = { at: 0, val: null }; };

module.exports = { parsePs, appName, group, collect, resetCache };
