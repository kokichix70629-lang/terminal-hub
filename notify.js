// Mac の通知。Claude が入力待ちになったとき・バッテリーやディスクが少ないとき・開発サーバーが落ちたとき・
// 再起動のあとに復元できるものがあるとき、に知らせる。
// - 見張るだけで、何も変更しない。通知は、この Mac の中だけで出す(外へは送らない)
// - 種類ごとに、オン・オフを選べる(~/.terminal-hub/notify.json)
// - 同じ通知を、何度も出さない。1分に出す数にも、上限がある
// - 起動した直後は、すでにある状態では、通知しない(あとから変わったものだけ)

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const DEFAULTS = { claude: true, battery: true, disk: true, server: true, recover: true };
const LABELS = { claude: "Claude が入力待ちになったとき", battery: "バッテリーが少ないとき", disk: "ディスクの空きが少ないとき", server: "開発サーバーが止まったとき", recover: "再起動のあと、復元できるものがあるとき" };
const MIN_BUSY = 15 * 1000;       // これより短い作業(すぐ終わる返事)では、通知しない
const PER_MINUTE = 6;

const clean = (s, n) => String(s).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
// AppleScript の文字列リテラルにする(JSON の \" と \\ は、AppleScript でも同じ意味)
const lit = (s) => JSON.stringify(String(s));
function osaSend(title, body) {
  return new Promise((res) => execFile("osascript", ["-e", `display notification ${lit(clean(body, 200))} with title ${lit(clean(title, 80))}`], { timeout: 5000 }, (err) => res(!err)));
}

function create(opts = {}) {
  const file = opts.file || path.join(os.homedir(), ".terminal-hub", "notify.json");
  const send = opts.send || osaSend;
  let cfg = { ...DEFAULTS }, seenRecover = new Set();
  try {
    const o = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const k of Object.keys(DEFAULTS)) if (typeof o[k] === "boolean") cfg[k] = o[k];
    if (Array.isArray(o.recoverSeen)) seenRecover = new Set(o.recoverSeen.filter((x) => typeof x === "string"));
  } catch {}
  const saveCfg = () => { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file + ".tmp", JSON.stringify({ ...cfg, recoverSeen: [...seenRecover].slice(-30) }), { mode: 0o600 }); fs.renameSync(file + ".tmp", file); };

  const tabs = new Map();                 // key → { busySince }
  let first = true, armed20 = true, armed10 = true, diskDay = "";
  const recent = [];
  const out = [];                         // この回に出した通知(試験用に返す)

  async function emit(kind, title, body, now) {
    if (!cfg[kind]) return;
    while (recent.length && now - recent[0] > 60000) recent.shift();
    if (recent.length >= PER_MINUTE) return;
    recent.push(now); out.push({ kind, title, body });
    await send(title, body);
  }

  // input: { tabs:[{key,title,kind,status}], battery, disk, serverEvents:[{type,server}], restartItems:[{id,body}] }
  async function tick(input, now = Date.now()) {
    out.length = 0;
    const live = new Set();
    for (const t of input.tabs || []) {
      if (t.kind !== "claude") continue;
      live.add(t.key);
      const st = tabs.get(t.key) || { busySince: 0 }; tabs.set(t.key, st);
      if (t.status === "busy") { if (!st.busySince) st.busySince = now; }
      else if (st.busySince) {
        const dur = now - st.busySince; st.busySince = 0;
        if (!first && dur >= MIN_BUSY) await emit("claude", "Claude が入力待ちです", `「${clean(t.title, 40)}」の作業が終わりました(${Math.max(1, Math.round(dur / 60000))}分)`, now);
      }
    }
    for (const k of [...tabs.keys()]) if (!live.has(k)) tabs.delete(k);

    const b = input.battery;
    if (b) {
      if (b.charging || b.ac || b.pct > 25) { armed20 = true; armed10 = true; }
      else {
        if (b.pct <= 10 && armed10) { armed10 = false; armed20 = false; await emit("battery", "バッテリーが、ほとんどありません", `残り ${b.pct}% です。すぐに充電してください`, now); }
        else if (b.pct <= 20 && armed20) { armed20 = false; await emit("battery", "バッテリーが少なくなっています", `残り ${b.pct}% です。充電してください`, now); }
      }
    }
    const d = input.disk;
    if (d && d.pct >= 90) { const day = new Date(now).toDateString(); if (diskDay !== day) { diskDay = day; await emit("disk", "ディスクの空きが少なくなっています", `使用率 ${d.pct}% です(空き ${Math.round(d.avail / 1e9)} GB)`, now); } }

    for (const ev of input.serverEvents || []) if (ev && ev.type === "down" && ev.server) await emit("server", "開発サーバーが止まりました", `:${ev.server.port}(${clean(ev.server.name || "", 40)})`, now);

    // 再起動のあとの復元: ハブも起動し直したばかりのときに、こそ必要なので、起動直後でも出す。出したものは覚えて、二度は出さない
    for (const g of input.restartItems || []) {
      if (!g || !g.id || seenRecover.has(g.id)) continue;
      seenRecover.add(g.id); saveCfg();
      await emit("recover", "止まった作業があります", clean(g.body, 120), now);
    }
    first = false;
    return out.slice();
  }

  return {
    tick,
    config: () => ({ ...cfg }),
    labels: () => ({ ...LABELS }),
    setConfig(patch) { let ch = false; for (const k of Object.keys(DEFAULTS)) if (patch && typeof patch[k] === "boolean" && cfg[k] !== patch[k]) { cfg[k] = patch[k]; ch = true; } if (ch) saveCfg(); return { ...cfg }; },
    test: () => send("Terminal Hub", "通知のテストです。この通知が見えていれば、設定は、うまくいっています"),
  };
}

module.exports = { create, DEFAULTS, LABELS, MIN_BUSY, PER_MINUTE, lit, clean };
