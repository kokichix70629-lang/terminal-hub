// 日報の事実データを、AI へ送る前に、伏せる(3-2)。
// 守ること:
//  1. 送る内容は、「許可した項目だけ」を、作り直したもの(元のデータを、そのまま渡さない)。ローカルのパスは、入れない。
//  2. 文字は、鍵・トークン・パスワード・メール・長い英数字・URL の認証情報や ? 以降などを、伏せる。
//  3. 最後に、組み立てた内容を、もう一度検査する(guard)。1つでも残っていたら、送らない。
// ここでは、どこにも送らない。結果を返すだけ。
"use strict";

const MASK = "［伏せ字］";
const noMask = "(?!" + MASK + ")";

// [種類, 正規表現, 置き換え(省略時は、全体を MASK に)]。上から順に、適用する。
const RULES = [
  ["秘密鍵", /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ["カレンダーの非公開アドレス", /https?:\/\/calendar\.google\.com\/calendar\/ical\/\S*/gi],
  ["カレンダーの非公開アドレス", /private-[0-9a-f]{16,}/gi],
  ["Webhook", /https?:\/\/hooks\.slack\.com\/services\/\S+/gi],
  ["URLの認証情報", /(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1" + MASK + "@"],
  ["URLの ? 以降", new RegExp("(https?://[^\\s?#\"'<>)\\]]+)[?#]" + noMask + "[^\\s\"'<>)\\]]+", "gi"), "$1?" + MASK],
  ["APIキー", /\bsk-ant-[A-Za-z0-9_-]{8,}/g],
  ["APIキー", /\bsk[-_](?:live|test|proj)?[-_]?[A-Za-z0-9_-]{16,}/g],
  ["APIキー", /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/g],
  ["APIキー", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}/g],
  ["APIキー", /\bgithub_pat_[A-Za-z0-9_]{16,}/g],
  ["APIキー", /\bglpat-[A-Za-z0-9_-]{16,}/g],
  ["APIキー", /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\b/g],
  ["APIキー", /\bAIza[0-9A-Za-z_-]{30,}/g],
  ["APIキー", /\bxox[abprso]-[A-Za-z0-9-]{8,}/g],
  ["APIキー", /\bnpm_[A-Za-z0-9]{30,}/g],
  ["APIキー", /\bvercel_[A-Za-z0-9_-]{16,}/gi],
  ["JWT", /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]*/g],
  ["Bearer", /\bBearer\s+[A-Za-z0-9._~+\/=-]{8,}/gi, "Bearer " + MASK],
  ["Basic認証", /\bBasic\s+[A-Za-z0-9+\/]{8,}={0,2}/g, "Basic " + MASK],
  // 名前に KEY / TOKEN / SECRET / PASSWORD などを含む、「名前=値」「名前: 値」
  ["名前=値の秘密", new RegExp("\\b([A-Za-z0-9_.-]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|AUTH|CREDENTIAL|COOKIE|SESSION)[A-Za-z0-9_.-]*)\\s*=\\s*" + noMask + "(\"[^\"]*\"|'[^']*'|\\S+)", "gi"), "$1=" + MASK],
  ["名前: 値の秘密", new RegExp("\\b(token|password|passwd|pwd|secret|api[_ -]?key|access[_ -]?key|private[_ -]?key|authorization|cookie|credentials?)\\s*[:：]\\s*" + noMask + "(\"[^\"]*\"|'[^']*'|\\S+)", "gi"), "$1=" + MASK],
  ["パスワード等", new RegExp("(パスワード|暗証番号|トークン|秘密鍵|合言葉)\\s*[=:：は]\\s*" + noMask + "\\S+", "g"), "$1=" + MASK],
  ["メールアドレス", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g],
  ["長い英数字", /\b[0-9a-fA-F]{32,}\b/g],
  ["長い英数字", /(?<![A-Za-z0-9_-])(?=[A-Za-z_]*[0-9])(?=[0-9_]*[A-Za-z])[A-Za-z0-9_]{32,}(?![A-Za-z0-9_-])/g],            // ハイフンを含まない、32文字以上(文字と数字が混ざる)
  ["長い英数字", /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g],   // ハイフンを含む場合は、大文字・小文字・数字が、全部混ざるものだけ(ブランチ名などを、壊さない)
  ["電話番号", /(?<![0-9])0\d{1,4}-\d{1,4}-\d{3,4}(?![0-9])/g],
  ["電話番号", /(?<![0-9])0[789]0\d{8}(?![0-9])/g],
];

// 文字を伏せる。戻り値: { text, hits: { 種類: 件数 } }
function maskText(input, { home } = {}) {
  let text = String(input == null ? "" : input);
  const hits = {};
  for (const [kind, re, rep] of RULES) {
    text = text.replace(re, (...m) => {
      hits[kind] = (hits[kind] || 0) + 1;
      return rep === undefined ? MASK : rep.replace(/\$(\d)/g, (_, i) => (m[Number(i)] == null ? "" : m[Number(i)]));
    });
  }
  const before = text;
  let home1 = text.replace(/\/Users\/[^/\s"'`)]+/g, "~");
  if (home) home1 = home1.split(home).join("~");
  if (home1 !== before) { hits["ホームのパス"] = (hits["ホームのパス"] || 0) + 1; text = home1; }
  return { text, hits };
}

const add = (acc, hits) => { for (const [k, n] of Object.entries(hits)) acc[k] = (acc[k] || 0) + n; };

// AI へ送る内容を、許可した項目だけで、作り直す。ローカルのパス(path)・設定・生の記録は、入れない。
// 戻り値: { payload, masked: { total, byKind }, guard: { ok, findings } }
function buildPayload(facts, settings = {}, { home } = {}) {
  const byKind = {};
  const m = (s) => { const r = maskText(s, { home }); add(byKind, r.hits); return r.text; };
  const sendEventTitles = settings.sendEventTitles !== false;

  const nameOf = (n) => { const r = maskText(n, { home }); if (Object.keys(r.hits).length) { add(byKind, r.hits); return "(伏せ字)"; } return n; };   // コマンド名は、伏せるより、「別の名前」にする
  const projects = (facts.projects || []).map((p) => {
    const commands = {};
    for (const [k, v] of Object.entries(p.commands || {})) { const nm = nameOf(k); commands[nm] = (commands[nm] || 0) + v; }
    return {
      id: String(p.id), name: m(p.name), minutes: p.minutes | 0, first: p.first, last: p.last,
      commands, helpers: p.helpers | 0, commandTotal: p.commandTotal | 0, fails: p.fails | 0,
      commits: (p.commits || []).map((c) => ({ id: String(c.id), msg: m(c.msg), files: c.files | 0, add: c.add | 0, del: c.del | 0, at: c.at })),
      tabs: (p.tabs || []).map(m),
    };
  });
  const ev = (e) => ({ id: String(e.id), title: sendEventTitles ? m(e.title) : "予定", start: e.start, end: e.end, allDay: !!e.allDay });
  const tomorrow = facts.tomorrow ? { events: (facts.tomorrow.events || []).map(ev), repos: (facts.tomorrow.repos || []).map((r, i) => ({ id: "u" + (i + 1), project: m(r.project), unsaved: r.unsaved | 0, unpushed: r.unpushed | 0 })) } : null;
  const payload = { date: facts.date, gapMin: facts.gapMin, empty: !!facts.empty, totals: { ...facts.totals }, projects, events: (facts.events || []).map(ev), tomorrow };
  const total = Object.values(byKind).reduce((a, b) => a + b, 0);
  return { payload, masked: { total, byKind }, guard: guard(payload, { home }) };
}

// 最後の検査: 組み立てた内容の、すべての文字を、もう一度、検査する。1つでも残っていたら、ok: false。
// 戻り値には、見つけた「種類と件数」だけを入れ、中身は、入れない。
function guard(payload, { home } = {}) {
  const findings = {};
  const walk = (v) => {
    if (typeof v === "string") { const r = maskText(v, { home }); add(findings, r.hits); }
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { walk(k); walk(x); }
  };
  walk(payload);
  return { ok: Object.keys(findings).length === 0, findings };
}

module.exports = { maskText, buildPayload, guard, MASK, RULES };
