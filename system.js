// Mac 全体の状態を、読むだけで集める(何も変更しない。外へも送らない)。
// ホーム画面の「司令室」が使う: 負荷・メモリ・ディスク・バッテリー・動いているサーバー・作業フォルダ(git)・常駐ジョブ
// ユーザー名・ホスト名・IP などは、集めない。パスは「~」に短くして返す。

const os = require("os");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const run = (cmd, args, ms = 3000) =>
  new Promise((resolve) => execFile(cmd, args, { timeout: ms, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } }, (err, out) => resolve(err ? "" : String(out))));

const HOME = () => os.homedir();
const short = (p) => (p && p.startsWith(HOME()) ? "~" + p.slice(HOME().length) : p || "");

/* ---------- 解析(外から文字列を渡して試験できるように、実行と分けてある) ---------- */

// メモリの余裕。macOS は、メモリが足りなくなると、中身を圧縮し、それでも足りない分を、ディスク(スワップ)に逃がす。
// 「使用中のメモリ」の%だけでは、この状態を見つけられない(8GB の Mac で、スワップを 9.7GB 使っていても、70% と出ていた)。
//   sysctl vm.swapusage:  vm.swapusage: total = 7168.00M  used = 6254.12M  free = 913.88M  (encrypted)
function parseSwap(text) {
  const m = /total\s*=\s*([\d.]+)M\s+used\s*=\s*([\d.]+)M\s+free\s*=\s*([\d.]+)M/.exec(String(text || ""));
  if (!m) return null;
  const MB = 1048576;
  return { total: Math.round(Number(m[1]) * MB), used: Math.round(Number(m[2]) * MB), free: Math.round(Number(m[3]) * MB) };
}
// sysctl -n kern.memorystatus_vm_pressure_level: 1=正常 2=注意 4=危険。(スワップを 6GB 使っていても 1 のままのことがあるので、これだけでは、決めない)
function parsePressure(text) { const n = Number(String(text || "").trim()); return n === 4 ? "critical" : n === 2 ? "warn" : n === 1 ? "normal" : null; }
// 注意: スワップが、物理メモリの半分以上。 要対応: 物理メモリ以上、または macOS が「危険」と言うとき
function memLevel({ total, swapUsed, pressure }) {
  if (pressure === "critical" || (total > 0 && swapUsed >= total)) return "crit";
  if (pressure === "warn" || (total > 0 && swapUsed >= total * 0.5)) return "warn";
  return "ok";
}
// top -l 1 -o mem -stats pid,mem,command の「MEM」は、圧縮されている分を含む(例: 1665M, 1.2G, 512K, 100M+, 941M-)
const SIZE_UNIT = { B: 1, K: 1024, M: 1048576, G: 1073741824 };
function parseTopMem(text) {
  const out = []; let on = false;
  for (const line of String(text || "").split("\n")) {
    if (/^\s*PID\s+MEM/.test(line)) { on = true; continue; }
    if (!on) continue;
    const m = /^\s*(\d+)\s+([\d.]+)([BKMG])[+-]?\s/.exec(line);
    if (m) out.push({ pid: Number(m[1]), bytes: Math.round(Number(m[2]) * SIZE_UNIT[m[3]]) });
  }
  return out;
}
// ps -o pid=,comm= : 「  641 /Applications/LINE.app/Contents/MacOS/LINE」(パスに空白があってもよい)
function parsePsComm(text) {
  const m = new Map();
  for (const line of String(text || "").split("\n")) { const x = /^\s*(\d+)\s+(\/.+?)\s*$/.exec(line); if (x) m.set(Number(x[1]), x[2]); }
  return m;
}
// 閉じられるアプリだけ(/Applications と ~/Applications)。ヘルパーや子プロセスは、最も外側の .app の名前にまとめる
const appOf = (comm) => { const m = /^\/(?:Applications|Users\/[^/]+\/Applications)\/([^/]+?)\.app\//.exec(String(comm || "")); return m ? m[1] : null; };
function groupApps(rows, comms, limit = 5) {
  const t = new Map();
  for (const r of rows) { const n = appOf(comms.get(r.pid)); if (n) t.set(n, (t.get(n) || 0) + r.bytes); }
  return [...t].map(([name, bytes]) => ({ name, bytes })).sort((a, b) => b.bytes - a.bytes).slice(0, limit);
}
async function heavyApps() {
  const rows = parseTopMem(await run("top", ["-l", "1", "-o", "mem", "-n", "40", "-stats", "pid,mem,command"], 6000));
  if (!rows.length) return [];
  const comms = parsePsComm(await run("ps", ["-o", "pid=,comm=", "-p", rows.map((r) => r.pid).join(",")], 3000));
  return groupApps(rows, comms);
}

// Outlook の Dock のバッジ(未読の数字)。`lsappinfo info -only StatusLabel "Microsoft Outlook"` の出力を読む。
//   動いていて、バッジあり:  "StatusLabel"={ "label"="12" }
//   動いていて、バッジなし:  "StatusLabel"={ "label"="" }          (未読0件か、Outlook の「Dock にバッジを表示」がオフ)
//   動いていない:            "StatusLabel"=NULL など
// 読むのは、数字だけ。メールの中身・差出人・件名には、触れない。
function parseBadge(text) {
  const t = String(text || "");
  const m = t.match(/"label"\s*=\s*"([^"]*)"/);
  if (!m) return { running: false, unread: null, more: false };
  const raw = m[1].normalize("NFKC").replace(/[,\s]/g, "");
  if (raw === "") return { running: true, unread: 0, more: false };
  const d = raw.match(/^(\d{1,6})(\+?)$/);
  if (!d) return { running: true, unread: null, more: false };      // 「•」など、数字でない印は、件数として扱わない
  return { running: true, unread: Number(d[1]), more: d[2] === "+" };
}

// vm_stat: ページ数から、使用量を出す。使用中 = アクティブ + 固定 + 圧縮に使われている分(アクティビティモニタの「使用メモリ」に近い値)
function parseVmStat(text, totalBytes) {
  const page = Number((/page size of (\d+) bytes/.exec(text) || [])[1]) || 16384;
  const get = (label) => Number((new RegExp(label + ":\\s+(\\d+)").exec(text) || [])[1]) || 0;
  const used = (get("Pages active") + get("Pages wired down") + get("Pages occupied by compressor")) * page;
  const total = totalBytes || 0;
  return { total, used: Math.min(used, total || used), pct: total ? Math.min(100, Math.round((used / total) * 100)) : 0 };
}

// pmset -g batt
function parsePmset(text) {
  const m = /(\d+)%;\s*([a-z ]+?)(?:;|$)/i.exec(text);
  if (!m) return null;                                   // バッテリーのない Mac
  const rem = /(\d+:\d+) remaining/.exec(text);
  const state = m[2].trim().toLowerCase();
  return { pct: Number(m[1]), charging: state === "charging" || state === "finishing charge" || state === "charged", state, remaining: rem ? rem[1] : "", ac: /AC Power/.test(text) };
}

// df -k <path>: 末尾の行
function parseDf(text) {
  const line = text.trim().split("\n").pop() || "";
  const c = line.trim().split(/\s+/);
  if (c.length < 4) return null;
  const total = Number(c[1]) * 1024, used = Number(c[2]) * 1024, avail = Number(c[3]) * 1024;
  if (!(total > 0)) return null;
  return { total, used, avail, pct: Math.round((used / total) * 100) };
}

// lsof -nP -iTCP -sTCP:LISTEN -Fpcn: p=PID, c=コマンド名, n=待ち受け先(例: 127.0.0.1:4777 / *:7000)
function parseLsofListen(text) {
  const out = []; let pid = 0, cmd = "";
  for (const l of text.split("\n")) {
    if (l[0] === "p") pid = Number(l.slice(1));
    else if (l[0] === "c") cmd = l.slice(1);
    else if (l[0] === "n") {
      const m = /^(.*):(\d+)$/.exec(l.slice(1)); if (!m) continue;
      out.push({ pid, cmd, host: m[1], port: Number(m[2]) });
    }
  }
  return out;
}

// 開発中のサーバーだけを残す: 1024 番以上・この Mac の中だけ(またはすべて)で待ち受け・OS や常駐アプリの待ち受けは除く
const OS_PROCS = new Set(["ControlCenter", "rapportd", "identityservicesd", "sharingd", "WiFiAgent", "SystemUIServer", "Spotlight", "mDNSResponder", "airportd", "AirPlayXPCHelper", "launchd", "remoted", "netbiosd", "claude", "Google Chrome", "Google Chrome Helper", "Dock", "Finder", "loginwindow", "Electron", "Slack", "Code Helper"]);
function devServers(listens) {
  const seen = new Set(), res = [];
  for (const x of listens) {
    if (x.port < 1024 || OS_PROCS.has(x.cmd) || /^\d+(\.\d+)+$/.test(x.cmd)) continue;
    if (!/^(127\.0\.0\.1|\[::1\]|\*|localhost)$/.test(x.host)) continue;
    const k = x.pid + ":" + x.port; if (seen.has(k)) continue; seen.add(k);
    res.push(x);
  }
  return res.sort((a, b) => a.port - b.port);
}

// git status --porcelain=v1 -b の先頭: "## main...origin/main [ahead 2, behind 1]"
function parseGitStatus(text) {
  const lines = text.split("\n").filter(Boolean);
  const head = (lines[0] || "").startsWith("##") ? lines[0].slice(3) : "";
  const branch = (head.split("...")[0] || "").replace(/^No commits yet on /, "") || "?";
  const ahead = Number((/ahead (\d+)/.exec(head) || [])[1]) || 0, behind = Number((/behind (\d+)/.exec(head) || [])[1]) || 0;
  const changed = lines.filter((l) => !l.startsWith("##")).length;
  return { branch, ahead, behind, changed, hasRemote: head.includes("...") };
}

// launchctl list: "PID\tStatus\tLabel"
function parseLaunchctlList(text) {
  const m = new Map();
  for (const l of text.split("\n")) {
    const c = l.split("\t"); if (c.length < 3) continue;
    m.set(c[2].trim(), { pid: c[0] === "-" ? 0 : Number(c[0]), status: c[1] === "-" ? 0 : Number(c[1]) });
  }
  return m;
}

/* ---------- 非表示にしたプロジェクト(過去のものなど、注意に出したくないもの) ---------- */
const hiddenFile = () => path.join(HOME(), ".terminal-hub", "hidden-repos.json");
function readHidden() { try { const a = JSON.parse(fs.readFileSync(hiddenFile(), "utf8")); return Array.isArray(a) ? a.filter((x) => typeof x === "string") : []; } catch { return []; } }
// "~/mealog" の形(ホームの中)だけを受け付ける。ほかの文字列は、保存しない
const validRepoPath = (p) => typeof p === "string" && p.length <= 300 && /^~\/[^\0]+$/.test(p) && !p.includes("..");
function setRepoHidden(p, hidden) {
  if (!validRepoPath(p)) return false;
  const cur = readHidden().filter((x) => x !== p);
  if (hidden) cur.push(p);
  fs.mkdirSync(path.dirname(hiddenFile()), { recursive: true, mode: 0o700 });
  fs.writeFileSync(hiddenFile() + ".tmp", JSON.stringify(cur, null, 2), { mode: 0o600 });
  fs.renameSync(hiddenFile() + ".tmp", hiddenFile());
  return true;
}

/* ---------- 集める ---------- */

let prevCpu = null;
const cpuSample = () => os.cpus().reduce((a, c) => { const t = c.times; a.idle += t.idle; a.total += t.user + t.nice + t.sys + t.idle + t.irq; return a; }, { idle: 0, total: 0, at: Date.now() });
async function cpuPct() {
  let a = prevCpu || cpuSample();
  if (!prevCpu || Date.now() - a.at < 800) { await new Promise((r) => setTimeout(r, 500)); }
  const b = cpuSample(); prevCpu = b;
  const dt = b.total - a.total; if (dt <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - (b.idle - a.idle) / dt) * 100)));
}

const memo = new Map();
// 一定時間は、前の結果を使う。同じ調べものを、同時に何度も走らせない
async function cached(key, ms, fn) {
  const m = memo.get(key);
  if (m && (m.p || Date.now() - m.at < ms)) return m.p || m.v;
  const p = fn().then((v) => { memo.set(key, { at: Date.now(), v }); return v; }, (e) => { memo.delete(key); throw e; });
  memo.set(key, { at: 0, p });
  return p;
}

const LAUNCHERS = new Set(["node", "npm", "npx", "yarn", "pnpm", "bun", "deno", "python", "python3", "Python", "ruby", "php", "uvicorn", "gunicorn", "flask", "vite", "next", "expo", "serve", "http-server"]);
const launcherOk = (c) => { const first = String(c || "").trim().split(/\s+/)[0] || ""; return LAUNCHERS.has(path.basename(first)) || /node_modules\/\.bin\//.test(first); };

// 動いている開発サーバー(ポート番号・どのフォルダで動いているか)
async function ports() {
  const listens = devServers(parseLsofListen(await run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"])));
  const top = listens.slice(0, 24);
  const all = await Promise.all(top.map(async (x) => {
    const [cw, ps] = await Promise.all([run("lsof", ["-a", "-p", String(x.pid), "-d", "cwd", "-Fn"], 2000), run("ps", ["-o", "ppid=,command=", "-p", String(x.pid)], 2000)]);
    const cwd = (cw.split("\n").find((l) => l[0] === "n") || "").slice(1);
    const m = /^\s*(\d+)\s+(.*)$/.exec(ps.trim()) || [];
    let command = (m[2] || "").trim();
    // `next dev` のように、待ち受けるプロセスが名前を変える(例: "next-server (v16)")ものは、親の起動コマンドを使う。ただし、既知の起動ツール(node・npm・python など)のものだけ
    if (!require("./servers").safeCommand(command) && m[1] && Number(m[1]) > 1) {
      const pp = (await run("ps", ["-o", "command=", "-p", m[1]], 2000)).trim();
      if (launcherOk(pp) && require("./servers").safeCommand(pp)) command = pp;
    }
    return { port: x.port, cmd: x.cmd, pid: x.pid, cwd, command, url: `http://localhost:${x.port}/` };
  }));
  // 自分の作業フォルダ(ホームの中・Library の外)で動いているものだけ。常駐アプリ(OneDrive・LINE など)は除く
  const lib = path.join(HOME(), "Library") + path.sep;
  return all.filter((x) => x.cwd.startsWith(HOME() + path.sep) && !x.cwd.startsWith(lib)).map((x) => ({ ...x }));
}

const SKIP_DIRS = new Set(["Library", "Applications", "Movies", "Music", "Pictures", "Public", "node_modules", "Desktop", "Documents", "Downloads"]);
async function repoInfo(dir) {
  const [st, lg] = await Promise.all([run("git", ["--no-optional-locks", "-C", dir, "status", "--porcelain=v1", "-b"], 4000), run("git", ["-C", dir, "log", "-1", "--format=%ct|%s"], 3000)]);
  if (!st) return null;
  const g = parseGitStatus(st), [ct, ...subj] = lg.trim().split("|");
  return { name: path.basename(dir), path: short(dir), ...g, lastCommitAt: Number(ct) * 1000 || 0, lastCommit: subj.join("|").slice(0, 70) };
}
async function repos(extraDirs = []) {
  const found = new Set();
  try { for (const e of fs.readdirSync(HOME(), { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name) && fs.existsSync(path.join(HOME(), e.name, ".git"))) found.add(path.join(HOME(), e.name)); } catch {}
  for (const d of extraDirs) {                      // 開いているタブの作業フォルダも、git の中なら入れる
    if (!d || !d.startsWith(HOME()) || d === HOME()) continue;
    const top = await run("git", ["-C", d, "rev-parse", "--show-toplevel"], 2000);
    if (top.trim()) found.add(top.trim());
  }
  const list = (await Promise.all([...found].slice(0, 16).map(repoInfo))).filter(Boolean);
  return list.sort((a, b) => b.lastCommitAt - a.lastCommitAt).slice(0, 10);
}

async function agents() {
  const dir = path.join(HOME(), "Library", "LaunchAgents");
  let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".plist")); } catch {}
  const live = parseLaunchctlList(await run("launchctl", ["list"]));
  return files.map((f) => f.replace(/\.plist$/, "")).map((label) => { const s = live.get(label); return { label, loaded: !!s, running: !!(s && s.pid), failed: !!(s && !s.pid && s.status > 0 && s.status < 128) }; })
    .sort((a, b) => (b.running - a.running) || a.label.localeCompare(b.label));
}

// 内部用: 通知やサーバーの記録が使う(画面には出さない完全な情報)
const portsNow = () => cached("ports", 4000, ports);
const batteryEst = require("./battery").create();
async function vitals() {
  const [batt, df] = await Promise.all([cached("batt", 10000, () => run("pmset", ["-g", "batt"])), cached("df", 20000, () => run("df", ["-k", "/System/Volumes/Data"]))]);
  const b = parsePmset(batt);
  return { battery: b && { ...b, estimateMin: batteryEst.track(b) }, disk: parseDf(df) };
}
// Mac の起動時刻(ミリ秒)。sysctl の値を使う(uptime から引き算すると、呼ぶたびに、ずれるため)
let bootCache = 0;
function bootMs() {
  if (bootCache) return bootCache;
  try { const m = /\bsec = (\d+)/.exec(require("child_process").execFileSync("sysctl", ["-n", "kern.boottime"], { encoding: "utf8", timeout: 2000 })); if (m) return (bootCache = Number(m[1]) * 1000); } catch {}
  return (bootCache = Math.round(Date.now() - os.uptime() * 1000));
}

async function snapshot(extraDirs = []) {
  const total = os.totalmem();
  const [cpu, vm, disk, batt, pt, rp, ag, swapTxt, pressTxt, apps] = await Promise.all([
    cpuPct(),
    cached("vm", 2000, () => run("vm_stat", [])),
    cached("df", 20000, () => run("df", ["-k", "/System/Volumes/Data"])),
    cached("batt", 10000, () => run("pmset", ["-g", "batt"])),
    cached("ports", 4000, ports),
    cached("repos", 30000, () => repos(extraDirs)),
    cached("agents", 15000, agents),
    cached("swap", 5000, () => run("sysctl", ["vm.swapusage"], 2000)),
    cached("press", 5000, () => run("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], 2000)),
    cached("heavy", 20000, heavyApps).catch(() => []),
  ]);
  const cpus = os.cpus();
  const hidden = readHidden();
  const mail = await cached("mail", 15000, async () => parseBadge(await run("/usr/bin/lsappinfo", ["info", "-only", "StatusLabel", "Microsoft Outlook"], 2000)));
  return {
    at: Date.now(),
    chip: (cpus[0] && cpus[0].model || "").replace(/\(R\)|\(TM\)/g, "").trim(),
    cores: cpus.length,
    uptime: Math.round(os.uptime()),
    cpu: { pct: cpu, load: os.loadavg().map((n) => Math.round(n * 100) / 100) },
    mem: (() => { const m = parseVmStat(vm, total), sw = parseSwap(swapTxt), pr = parsePressure(pressTxt); return { ...m, swapUsed: sw ? sw.used : 0, swapTotal: sw ? sw.total : 0, pressure: pr, level: memLevel({ total: m.total, swapUsed: sw ? sw.used : 0, pressure: pr }), apps }; })(),
    disk: parseDf(disk),
    battery: (() => { const b = parsePmset(batt); return b && { ...b, estimateMin: batteryEst.track(b) }; })(),   // estimateMin: 減り方からの予測(分)。macOS の見積もりが出ないとき用
    ports: pt.map(({ command, cwd, ...rest }) => ({ ...rest, cwd: short(cwd) })),   // 画面には、コマンドを出さない(引数に秘密が混じることがあるため)
    repos: rp.filter((r) => !hidden.includes(r.path)),
    hidden: rp.filter((r) => hidden.includes(r.path)).map((r) => ({ name: r.name, path: r.path, changed: r.changed })),
    agents: ag,
    mail: { app: "Outlook", ...mail },
  };
}

const bust = (key) => memo.delete(key);   // 保存(コミット)のあと、プロジェクトの一覧を、すぐ読み直すため
module.exports = { parseSwap, parsePressure, memLevel, parseTopMem, parsePsComm, appOf, groupApps, parseBadge, bust, launcherOk, portsNow, vitals, bootMs, setRepoHidden, validRepoPath, snapshot, parseVmStat, parsePmset, parseDf, parseLsofListen, devServers, parseGitStatus, parseLaunchctlList };
