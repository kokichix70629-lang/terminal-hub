// 日報の文章を作る(3-3)。
// - 材料は、伏せ字のあとの事実データ(reportmask.buildPayload の payload)だけ。
// - AI には、「根拠(evidence)つきの項目」を JSON で返させ、サーバーが検証する。
//     ・存在しない根拠を挙げた項目は、捨てる
//     ・コミット・予定に根拠が無い項目は、「（要確認）」にする(作業の中身を、事実として言い切らない)
//     ・数字は、AI に書かせない。AI の文の中に、材料に無い数字があれば、「（要確認）」にする
// - 時間・回数・件数・見出しは、サーバーが、事実データから入れる。
// ここでは、保存しない。claude コマンドの呼び出しは、run を差し替えられる(試験用)。
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const M = require("./reportmask");

const MAX_ITEMS = 8, MAX_TEXT = 200, TIMEOUT_MS = 90000;
const STYLE = { self: "体言止めの、短い箇条書き。1項目は、30字前後。", report: "です・ます調。1項目は、1〜2文。" };
const CONFIRM = "（要確認）";

// ---------------------------------------------------------------- 指示文
function systemPrompt(kind, template) {
  const style = STYLE[template] || STYLE.report;
  if (kind === "weekly") return `あなたは、1週間の作業の「週報の材料」を作る係です。
入力は、その週の「日ごとの日報」と、サーバーが集計したプロジェクト別の合計(JSON)です。この中にあることだけを根拠に、次の形の JSON を作ってください。

{"achievements":[{"text":"…","evidence":["d:2026-12-07"],"uncertain":false}],
 "projects":[{"id":"w1","points":[{"text":"…","evidence":["d:2026-12-08"],"uncertain":false}]}],
 "issues":[{"text":"…","evidence":["d:2026-12-09"],"uncertain":true}],
 "next":[{"text":"…","evidence":["d:2026-12-11"],"uncertain":true}]}

守ること:
1. 日報に書かれていないことは、書かない。日報どうしで、矛盾することも、書かない。確かでないことは、uncertain を true にする。
2. すべての項目に、根拠の ID(evidence)を、1つ以上つける。使える ID は、入力に出てくる、日付の id(d:YYYY-MM-DD)と、プロジェクトの id(w1 など)だけ。
3. 時間・回数・行数などの数字は、書かない(サーバーが、正しい数字を、別に入れる)。
4. 「［伏せ字］」や、秘密・個人情報らしいものは、書き写さない。
5. 所感・感想・評価・励ましは、書かない。
6. 文体: ${style}
7. 項目は、各セクション、多くても ${MAX_ITEMS} 個まで。該当が無いセクションは、空の配列 [] にする。
出力は、この JSON だけ。前後に、説明やコードフェンスを付けないこと。`;
  return `あなたは、1日の作業の「日報の材料」を作る係です。
入力は、その日の「事実データ」(JSON)です。この中にあることだけを根拠に、次の形の JSON を作ってください。

{"achievements":[{"text":"…","evidence":["c:abc1234"],"uncertain":false}],
 "projects":[{"id":"p1","points":[{"text":"…","evidence":["p1"],"uncertain":true}]}],
 "issues":[{"text":"…","evidence":["p1"],"uncertain":true}],
 "tomorrow":[{"text":"…","evidence":["u1"],"uncertain":true}]}

守ること:
1. データにないことは、書かない。確かでないことは、uncertain を true にする。
2. すべての項目に、根拠の ID(evidence)を、1つ以上つける。使える ID は、入力に出てくる、プロジェクトの id(p1 など)、コミットの id(c:…)、予定の id(e1・t1 など)、明日の状態の id(u1 など)だけ。
3. 「成果」と「作業内容」は、コミットか予定に根拠があるものだけを、uncertain: false にしてよい。コミットが無い作業は、時間・コマンドの種類(commands)・タブの題名(tabs)から言える範囲を、uncertain: true で書く。
4. 時間・回数・行数などの数字は、書かない(サーバーが、正しい数字を、別に入れる)。
5. 「［伏せ字］」や、秘密・個人情報らしいものは、書き写さない。
6. 所感・感想・評価・励ましは、書かない。
7. 次のことは、サーバーが、正確な数字で、別に載せるので、書かない: エラーの件数、未保存の変更、GitHub に未送信のコミット、明日の予定。「issues」と「tomorrow」は、入力に書かれた事実の、言い換えだけにする。入力に無い、具体的な出来事(どのコマンドが、何回、失敗したか。どのテストが、途中か。何を、やり残したか、など)は、作らない。言い換えられる事実が無ければ、空の配列 [] にする(空で、構わない)。
8. 文体: ${style}
9. 項目は、各セクション、多くても ${MAX_ITEMS} 個まで。該当が無いセクションは、空の配列 [] にする。
出力は、この JSON だけ。前後に、説明やコードフェンスを付けないこと。`;
}

// ---------------------------------------------------------------- claude の呼び出し
const EXTRA_PATH = [path.join(os.homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].join(":");
function findClaude(custom) {
  for (const c of [custom, path.join(os.homedir(), ".local", "bin", "claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"]) {
    if (!c) continue;
    try { fs.accessSync(c, fs.constants.X_OK); return c; } catch {}
  }
  return null;
}
const aiError = (msg, code = 502) => Object.assign(new Error(msg), { code });

// claude -p を、作業フォルダ(空の一時フォルダ)・道具なし・会話の保存なしで呼ぶ。文章は、標準入力で渡す(引数に、出さない)。
function defaultRun({ claudePath, model, system, input, timeoutMs = TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const bin = findClaude(claudePath);
    if (!bin) return reject(aiError("claude コマンドが見つかりません。設定で、場所を指定してください", 409));
    const cwd = path.join(os.tmpdir(), "terminal-hub-report"); fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const args = ["-p", "--no-session-persistence", "--tools", "", "--model", model, "--system-prompt", system];
    const p = spawn(bin, args, { cwd, env: { ...process.env, PATH: EXTRA_PATH + ":" + (process.env.PATH || "") }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "", done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v); };
    const timer = setTimeout(() => { try { p.kill("SIGKILL"); } catch {} finish(reject, aiError("AI の応答が、時間内に返りませんでした。もう一度、試してください")); }, timeoutMs);
    p.stdout.on("data", (d) => { out += d; if (out.length > 2e6) { try { p.kill("SIGKILL"); } catch {} } });
    p.stderr.on("data", (d) => { err += d; if (err.length > 2e4) err = err.slice(-2e4); });
    p.on("error", (e) => finish(reject, aiError("claude を起動できませんでした: " + (e.code || "error"), 409)));
    p.on("close", (code) => {
      if (code !== 0) {
        const login = /log ?in|auth|credential|401|403/i.test(err + out);
        return finish(reject, aiError(login ? "claude にログインできていません。ターミナルで claude を開いて、ログインしてください" : "AI の呼び出しに失敗しました(終了コード " + code + ")", login ? 409 : 502));
      }
      finish(resolve, out);
    });
    p.stdin.on("error", () => {});
    p.stdin.end(input);
  });
}

// ---------------------------------------------------------------- AI の返事を、読む・検証する
function parseJson(raw) {
  let t = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b <= a) throw aiError("AI の返事を、読み取れませんでした。もう一度、試してください");
  try { return JSON.parse(t.slice(a, b + 1)); } catch { throw aiError("AI の返事を、読み取れませんでした。もう一度、試してください"); }
}

const normNum = (s) => String(Number(s));
const numbersOf = (v) => new Set((JSON.stringify(v).match(/\d+/g) || []).map(normNum));

// 根拠の ID の集まり
function evidenceIds(payload, kind) {
  const ids = new Set(), concrete = new Set();       // concrete: 具体的な記録(コミット・予定・日報)の ID
  if (kind === "weekly") {
    for (const d of payload.days || []) { ids.add(d.id); concrete.add(d.id); }
    for (const p of payload.projects || []) ids.add(p.id);
  } else {
    for (const p of payload.projects || []) { ids.add(p.id); for (const c of p.commits || []) { ids.add(c.id); concrete.add(c.id); } }
    for (const e of [...(payload.events || []), ...((payload.tomorrow && payload.tomorrow.events) || [])]) { ids.add(e.id); concrete.add(e.id); }
    for (const r of (payload.tomorrow && payload.tomorrow.repos) || []) ids.add(r.id);
  }
  return { ids, concrete };
}

// AI の返事 → 検証済みの項目。戻り値: { items, dropped, flagged }
function validate(raw, payload, kind = "daily") {
  const obj = typeof raw === "string" ? parseJson(raw) : raw;
  if (!obj || typeof obj !== "object") throw aiError("AI の返事を、読み取れませんでした。もう一度、試してください");
  const { ids, concrete } = evidenceIds(payload, kind);
  const nums = numbersOf(payload);
  const dropped = { 根拠なし: 0, 存在しない根拠: 0, 空: 0, 重複: 0 };
  let flagged = 0;

  const item = (x, seen) => {
    if (!x || typeof x !== "object") { dropped.空++; return null; }
    let text = String(x.text == null ? "" : x.text).replace(/\s+/g, " ").trim();
    if (!text) { dropped.空++; return null; }
    const ev = Array.isArray(x.evidence) ? x.evidence.map(String) : [];
    if (!ev.length) { dropped.根拠なし++; return null; }
    if (ev.some((e) => !ids.has(e))) { dropped.存在しない根拠++; return null; }
    text = M.maskText(text.slice(0, MAX_TEXT)).text;                                   // 念のため、AI の文も、もう一度、伏せる
    let uncertain = x.uncertain === true || x.uncertain === "true";
    if (!uncertain && !ev.some((e) => concrete.has(e))) { uncertain = true; flagged++; }   // 具体的な記録に根拠が無い → 要確認
    if (!uncertain && (text.match(/\d+/g) || []).some((n) => !nums.has(normNum(n)))) { uncertain = true; flagged++; }   // 材料に無い数字 → 要確認
    const key = text;
    if (seen.has(key)) { dropped.重複++; return null; }
    seen.add(key);
    return { text, evidence: [...new Set(ev)], uncertain };
  };
  const list = (arr) => { const seen = new Set(); return (Array.isArray(arr) ? arr : []).map((x) => item(x, seen)).filter(Boolean).slice(0, MAX_ITEMS); };

  const projectIds = new Set((payload.projects || []).map((p) => p.id));
  const projects = [];
  for (const pr of Array.isArray(obj.projects) ? obj.projects : []) {
    if (!pr || !projectIds.has(String(pr.id))) { dropped.存在しない根拠++; continue; }
    const points = list(pr.points);
    if (points.length) projects.push({ id: String(pr.id), points });
  }
  const items = kind === "weekly"
    ? { achievements: list(obj.achievements), projects, issues: list(obj.issues), next: list(obj.next) }
    : { achievements: list(obj.achievements), projects, issues: list(obj.issues), tomorrow: list(obj.tomorrow) };
  return { items, dropped: Object.fromEntries(Object.entries(dropped).filter(([, n]) => n)), flagged };
}

// ---------------------------------------------------------------- 文章の整形(サーバーが、数字と見出しを入れる)
const WD = ["日", "月", "火", "水", "木", "金", "土"];
const ymd = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const jpDate = (s) => { const d = ymd(s); return `${d.getMonth() + 1}月${d.getDate()}日(${WD[d.getDay()]})`; };
const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)}時間${m % 60 ? String(m % 60).padStart(2, "0") + "分" : ""}` : `${m}分`);
const bullet = (it) => `- ${it.text}${it.uncertain ? CONFIRM : ""}`;
const section = (title, lines) => `## ${title}\n${lines.length ? lines.join("\n") : "- 特になし"}\n`;
const cmdLine = (p) => {
  const top = Object.entries(p.commands || {}).slice(0, 5).map(([k, v]) => `${k} ${v}回`).join("、");
  return `（作業時間 ${fmtMin(p.minutes)} / コミット ${p.commits.length}件${top ? " / 主なコマンド: " + top : ""}${p.fails ? ` / エラー ${p.fails}件` : ""}）`;
};

function renderEmpty(payload) {
  const ev = (payload.events || []).map((e) => `- ${e.start}${e.end ? "〜" + e.end : ""} ${e.title}`);
  return `# 日報 ${jpDate(payload.date)}\n\n記録なし(この日の作業の記録は、ありませんでした)\n` + (ev.length ? `\n## 今日の予定\n${ev.join("\n")}\n` : "");
}

function renderDaily(payload, items, template = "report") {
  const t = payload.totals || {};
  const byId = new Map((payload.projects || []).map((p) => [p.id, p]));
  const out = [`# 日報 ${jpDate(payload.date)}`, "", `作業時間の合計: ${fmtMin(t.minutes || 0)} / コミット ${t.commits || 0}件 / エラー ${t.fails || 0}件`, ""];
  out.push(section(template === "self" ? "成果" : "今日の成果", items.achievements.map(bullet)));
  const projLines = [];
  for (const p of payload.projects || []) {
    const mine = (items.projects.find((x) => x.id === p.id) || { points: [] }).points;
    projLines.push(`### ${p.name} — ${fmtMin(p.minutes)}`, ...mine.map(bullet), cmdLine(p), "");
  }
  out.push(`## プロジェクト別の作業内容と時間\n${projLines.length ? projLines.join("\n") : "- 特になし"}`);
  // 課題: 記録から言えること(エラーの件数)は、サーバーが入れる
  const facts = (payload.projects || []).filter((p) => p.fails > 0).map((p) => `- ${p.name}: エラーが ${p.fails}件ありました(原因は、記録からは分かりません)`);
  out.push(section(template === "self" ? "課題" : "課題・詰まった点", [...facts, ...items.issues.map(bullet)]));
  const tm = payload.tomorrow || { events: [], repos: [] };
  const tfacts = [
    ...(tm.repos || []).map((r) => `- ${r.project}: ${[r.unsaved ? `未保存の変更 ${r.unsaved}件` : "", r.unpushed ? `GitHub に未送信のコミット ${r.unpushed}件` : ""].filter(Boolean).join("、")}`),
    ...(tm.events || []).map((e) => `- 明日の予定: ${e.start}${e.end ? "〜" + e.end : ""} ${e.title}`),
  ];
  out.push(section(template === "self" ? "明日" : "明日やること", [...items.tomorrow.map((x) => bullet({ ...x, uncertain: true })), ...tfacts]));
  const ev = (payload.events || []).map((e) => `- ${e.start}${e.end ? "〜" + e.end : ""} ${e.title}`);
  if (ev.length) out.push(`## 今日の予定\n${ev.join("\n")}\n`);
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

const mondayOf = (s) => { const d = ymd(s); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return fmtYmd(d); };
const fmtYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (s, n) => { const d = ymd(s); d.setDate(d.getDate() + n); return fmtYmd(d); };

function renderWeekly(payload, items, template = "report") {
  const t = payload.totals || {};
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(payload.weekStart, i));
  const out = [`# 週報 ${jpDate(payload.weekStart)}〜${jpDate(weekDays[6])}`, "",
    `作業時間の合計: ${fmtMin(t.minutes || 0)} / コミット ${t.commits || 0}件 / エラー ${t.fails || 0}件 / 日報のある日 ${t.days || 0}日`, ""];
  out.push(section(template === "self" ? "成果" : "今週の成果", items.achievements.map(bullet)));
  const projLines = [];
  for (const p of payload.projects || []) {
    const mine = (items.projects.find((x) => x.id === p.id) || { points: [] }).points;
    projLines.push(`### ${p.name} — ${fmtMin(p.minutes)}`, ...mine.map(bullet), `（作業した日 ${p.days}日 / コミット ${p.commits}件${p.fails ? ` / エラー ${p.fails}件` : ""}）`, "");
  }
  out.push(`## プロジェクト別の作業内容と時間\n${projLines.length ? projLines.join("\n") : "- 特になし"}`);
  out.push(section(template === "self" ? "課題" : "課題・詰まった点", items.issues.map(bullet)));
  out.push(section(template === "self" ? "来週" : "来週やること", items.next.map((x) => bullet({ ...x, uncertain: true }))));
  const dayLines = weekDays.map((d) => { const x = (payload.days || []).find((y) => y.date === d); return `- ${jpDate(d)}: ${x ? fmtMin(x.minutes) : "日報なし"}`; });
  out.push(`## 日ごとの作業時間\n${dayLines.join("\n")}\n`);
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

// ---------------------------------------------------------------- 呼び出し
function create({ run = defaultRun } = {}) {
  async function generate({ payload, kind = "daily", template = "report", settings = {} }) {
    const guard = M.guard(payload);
    if (!guard.ok) throw Object.assign(new Error("機密の疑いが残っているため、AI への送信を止めました(種類: " + Object.keys(guard.findings).join("、") + ")"), { code: 409 });
    const t0 = Date.now();
    const raw = await run({ claudePath: settings.claudePath || "", model: settings.model || "claude-haiku-5-5", system: systemPrompt(kind, template), input: JSON.stringify(payload) });
    return { raw, ms: Date.now() - t0 };
  }
  return { generate };
}

module.exports = { create, validate, parseJson, systemPrompt, renderDaily, renderWeekly, renderEmpty, fmtMin, jpDate, mondayOf, addDays, ymd, fmtYmd, findClaude, defaultRun, CONFIRM };
