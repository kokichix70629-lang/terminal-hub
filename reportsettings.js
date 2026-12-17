// 日報の設定。この Mac の中の、自分だけが読めるファイルに、保存する。
// 3-2 で使うのは、gapMin・excludeDirs・sendEventTitles。残りは、3-3 以降のための、置き場所と検査。
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULTS = {
  gapMin: 10,                    // この分数以上、間が空いたら、別の作業
  excludeDirs: [],               // 日報の材料から、完全に外すフォルダ(名前も、AI へ送らない)
  voiceAi: true,                 // 声の質問で、ルールで答えられないときだけ、AI に聞くか(質問と題名だけを、伏せ字にして送る)
  sendEventTitles: true,         // 予定の題名を、AI へ送るか(false なら、「予定」とだけ送る)
  template: "report",            // "self"(自分用・箇条書き) / "report"(報告用・です・ます調)
  auto: { enabled: false, time: "18:00", days: [1, 2, 3, 4, 5] },     // 自動で作る時刻と曜日(0=日曜)
  weekly: { enabled: false, day: 5, time: "18:30" },                   // 週報を作る曜日と時刻
  model: "claude-haiku-5-5",
  claudePath: "",                // claude コマンドの場所(空なら、自動で探す)
};

const bad = (msg) => Object.assign(new Error(msg), { code: 400 });
const hhmm = (v, name) => { if (typeof v !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw bad(`${name} は、HH:MM の形で指定してください`); return v; };
const wday = (v, name) => { if (!Number.isInteger(v) || v < 0 || v > 6) throw bad(`${name} は、0(日)〜6(土)で指定してください`); return v; };

function create({ file, home = os.homedir() } = {}) {
  const expand = (d) => {
    let x = String(d).trim().replace(/^~(?=\/|$)/, home).replace(/\/+$/, "");
    if (!x.startsWith("/")) throw bad("除外するフォルダは、「~/…」か「/…」で始まる、絶対のパスで指定してください");
    x = path.normalize(x).replace(/\/+$/, "");
    if (x === home || x === "" || x === "/") throw bad("ホーム全体や、ルートは、除外できません");
    if (!(x === home || x.startsWith(home + "/"))) throw bad("除外できるのは、ホームの中のフォルダだけです");
    return x;
  };

  function validate(input, base) {
    const s = { ...base };
    const i = input || {};
    if ("gapMin" in i) { const n = Number(i.gapMin); if (!Number.isInteger(n) || n < 1 || n > 120) throw bad("間隔は、1〜120分の整数で指定してください"); s.gapMin = n; }
    if ("excludeDirs" in i) {
      if (!Array.isArray(i.excludeDirs) || i.excludeDirs.length > 50) throw bad("除外するフォルダは、50件までの一覧で指定してください");
      s.excludeDirs = [...new Set(i.excludeDirs.filter((x) => String(x).trim()).map(expand))];
    }
    if ("voiceAi" in i) { if (typeof i.voiceAi !== "boolean") throw bad("声でAIを使うかは、true / false で指定してください"); s.voiceAi = i.voiceAi; }
    if ("sendEventTitles" in i) { if (typeof i.sendEventTitles !== "boolean") throw bad("予定の題名を送るかは、true / false で指定してください"); s.sendEventTitles = i.sendEventTitles; }
    if ("template" in i) { if (!["self", "report"].includes(i.template)) throw bad("テンプレートは、self か report です"); s.template = i.template; }
    if ("auto" in i) {
      const a = i.auto || {}; s.auto = { ...base.auto };
      if ("enabled" in a) { if (typeof a.enabled !== "boolean") throw bad("自動生成は、true / false で指定してください"); s.auto.enabled = a.enabled; }
      if ("time" in a) s.auto.time = hhmm(a.time, "時刻");
      if ("days" in a) { if (!Array.isArray(a.days) || a.days.length > 7) throw bad("曜日は、一覧で指定してください"); s.auto.days = [...new Set(a.days.map((d) => wday(d, "曜日")))].sort(); }
    }
    if ("weekly" in i) {
      const w = i.weekly || {}; s.weekly = { ...base.weekly };
      if ("enabled" in w) { if (typeof w.enabled !== "boolean") throw bad("週報は、true / false で指定してください"); s.weekly.enabled = w.enabled; }
      if ("day" in w) s.weekly.day = wday(w.day, "週報の曜日");
      if ("time" in w) s.weekly.time = hhmm(w.time, "週報の時刻");
    }
    if ("model" in i) { if (typeof i.model !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(i.model)) throw bad("モデル名の形が、正しくありません"); s.model = i.model; }
    if ("claudePath" in i) {
      if (typeof i.claudePath !== "string" || i.claudePath.length > 300 || /[\n\0]/.test(i.claudePath)) throw bad("claude の場所が、正しくありません");
      if (i.claudePath && !path.isAbsolute(i.claudePath)) throw bad("claude の場所は、絶対のパスで指定してください");
      s.claudePath = i.claudePath;
    }
    return s;
  }

  const read = () => {
    try { return validate(JSON.parse(fs.readFileSync(file, "utf8")), structuredClone(DEFAULTS)); }
    catch { return structuredClone(DEFAULTS); }                                   // 無い・壊れている → 既定値
  };
  function update(patch) {
    const next = validate(patch, read());
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file + ".tmp", JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(file + ".tmp", file); try { fs.chmodSync(file, 0o600); } catch {}
    return next;
  }
  return { get: read, update, DEFAULTS };
}

module.exports = { create, DEFAULTS };
