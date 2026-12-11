// 動いていた開発サーバーを覚えて、(1) 落ちたことを見つける (2) Mac の再起動のあとに、まとめて起動し直せるようにする。
// - 覚えるのは、ポート・作業フォルダ・起動したときのコマンド。この Mac の ~/.terminal-hub にだけ保存し、外へは送らない
// - 起動し直すコマンドは、「安全な形」のものだけ。引用符・パイプ・; & $ ` ( ) < > などを含むものは、自動では起動しない(手で起動してください、と出す)
// - 起動するのは、ユーザーが押したときだけ。コマンドは、ここに保存した記録から作る(画面から送られた文字列は、使わない)

const fs = require("fs");
const os = require("os");
const path = require("path");

const FILE = () => path.join(os.homedir(), ".terminal-hub", "servers.json");
const KEEP = 7 * 24 * 3600 * 1000;       // 記録を残す期間
const DOWN_WITHIN = 90 * 1000;           // 直前の観測から、この時間内に消えたら「落ちた」
const BOOT_WINDOW = 10 * 60 * 1000;      // Mac の起動の、この時間前まで動いていたものを、「再起動で止まった」とみなす

const SAFE = /^[A-Za-z0-9_\-+.,:=@%/ ~]+$/;
const safeCommand = (c) => typeof c === "string" && c.length > 0 && c.length <= 400 && SAFE.test(c) && !c.includes("..") && !/\s-c\s|\s-e\s|\seval\s/.test(" " + c + " ");
const safeDir = (d) => typeof d === "string" && d.startsWith(os.homedir() + path.sep) && d.length <= 300 && /^[A-Za-z0-9_\-+.,:=@%/ ~]+$/.test(d) && !d.includes("..");

const idOf = (s) => `${s.port}|${s.cwd}`;

function load() { try { const o = JSON.parse(fs.readFileSync(FILE(), "utf8")); return o && typeof o.servers === "object" ? o : { servers: {} }; } catch { return { servers: {} }; } }
function save(st) {
  fs.mkdirSync(path.dirname(FILE()), { recursive: true, mode: 0o700 });
  fs.writeFileSync(FILE() + ".tmp", JSON.stringify(st), { mode: 0o600 });
  fs.renameSync(FILE() + ".tmp", FILE());
}

// 今動いているサーバーの一覧(port, cwd, cmd, command, name)を渡す。落ちたものの一覧を返す
function observe(current, now = Date.now(), bootMs = 0) {
  const st = load(), events = [], seen = new Set();
  for (const c of current || []) {
    if (!c || !c.port || !c.cwd) continue;
    const id = idOf(c); seen.add(id);
    const prev = st.servers[id];
    st.servers[id] = { port: c.port, cwd: c.cwd, cmd: c.cmd || "", command: c.command || (prev && prev.command) || "", name: path.basename(c.cwd), lastSeen: now, firstSeen: prev ? prev.firstSeen : now };
  }
  for (const [id, r] of Object.entries(st.servers)) {
    if (seen.has(id)) continue;
    // 直前まで動いていて、Mac が再起動していないのに消えた → 落ちた
    const sinceBoot = !bootMs || r.lastSeen >= bootMs;
    if (!r.down && sinceBoot && now - r.lastSeen <= DOWN_WITHIN) { r.down = now; events.push({ type: "down", server: { ...r, id } }); }
    if (now - r.lastSeen > KEEP) delete st.servers[id];
  }
  for (const id of seen) delete st.servers[id].down;
  save(st);
  return events;
}

// 再起動で止まったサーバー: Mac の起動の直前まで動いていて、いまは動いていないもの
function recoverable(current, bootMs, now = Date.now()) {
  if (!bootMs) return [];
  const st = load(), up = new Set((current || []).map((c) => c.port));
  if (st.dismissedBoot === bootMs) return [];
  return Object.entries(st.servers)
    .filter(([, r]) => r.lastSeen < bootMs && bootMs - r.lastSeen <= BOOT_WINDOW && !up.has(r.port))
    .map(([id, r]) => ({ id, port: r.port, name: r.name, cwd: r.cwd, command: r.command, safe: safeCommand(r.command) && safeDir(r.cwd) }))
    .sort((a, b) => a.port - b.port);
}

// 起動し直す命令(記録から作る)。安全でなければ null
function startCommand(id) {
  const r = load().servers[id];
  if (!r || !safeCommand(r.command) || !safeDir(r.cwd)) return null;
  return { title: `サーバー :${r.port} ${r.name}`, cmd: `cd '${r.cwd}' && ${r.command}`, port: r.port };
}
function dismiss(bootMs) { const st = load(); st.dismissedBoot = bootMs; save(st); }

module.exports = { observe, recoverable, startCommand, dismiss, safeCommand, safeDir, idOf, DOWN_WITHIN, BOOT_WINDOW };
