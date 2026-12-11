// 日報・週報の試験。AI の呼び出し(claude)は、すべて、偽物に差し替える。何も外へ送らない。
// 鍵らしい見本は、実行時につないで作る(ソースに、鍵の形の文字列を置かない)。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const A = require("../reportai");
const R = require("../reports");
const S = require("../reportsettings");

const j = (...p) => p.join("");
const HOME = "/Users/tester";
const T = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0).getTime();
const NOW = T(2026, 1, 16, 20, 0);                     // 金曜の夜

const payload = () => ({
  date: "2026-01-15", gapMin: 10, empty: false, totals: { minutes: 95, commits: 2, commands: 12, fails: 2, events: 1 },
  projects: [
    { id: "p1", name: "my-app", minutes: 80, first: "09:00", last: "11:00", commands: { git: 5, npm: 3 }, helpers: 4, commandTotal: 12, fails: 2, commits: [{ id: "c:aaa1111", msg: "ログイン画面を追加", files: 3, add: 40, del: 2, at: "10:00" }, { id: "c:bbb2222", msg: "テストを直す", files: 1, add: 5, del: 5, at: "10:50" }], tabs: ["商談管理アプリ"] },
    { id: "p2", name: "memo", minutes: 15, first: "13:00", last: "13:15", commands: {}, helpers: 0, commandTotal: 0, fails: 0, commits: [], tabs: [] },
  ],
  events: [{ id: "e1", title: "定例MTG", start: "12:30", end: "13:00", allDay: false }],
  tomorrow: { events: [{ id: "t1", title: "歯医者", start: "09:00", end: "10:00", allDay: false }], repos: [{ id: "u1", project: "my-app", unsaved: 3, unpushed: 1 }] },
});

// ----------------------------------------------------------------------------- 検証
test("AI の返事: コードフェンスや前置きがあっても、読み取れる。読めなければ、分かりやすい失敗", () => {
  assert.deepStrictEqual(A.parseJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepStrictEqual(A.parseJson('はい、こちらです。\n{"a":{"b":2}}\n以上'), { a: { b: 2 } });
  for (const x of ["", "ただの文章", "{壊れた", null]) assert.throws(() => A.parseJson(x), (e) => e.code === 502 && /読み取れません/.test(e.message));
});

test("検証: 存在しない根拠・根拠なし・存在しないプロジェクトの項目は、捨てる。作り話は、1つも残らない", () => {
  const raw = {
    achievements: [
      { text: "ログイン画面を追加した", evidence: ["c:aaa1111"], uncertain: false },
      { text: "決済機能を実装した", evidence: ["c:zzz9999"], uncertain: false },          // 存在しないコミット
      { text: "新規サービスを公開した", evidence: [] },                                     // 根拠なし
      { text: "ログイン画面を追加した", evidence: ["c:aaa1111"] },                          // 重複
      { text: "", evidence: ["p1"] }, null, "文字列",
    ],
    projects: [
      { id: "p1", points: [{ text: "テストを直した", evidence: ["c:bbb2222"], uncertain: false }, { text: "別の話", evidence: ["p9"] }] },
      { id: "p99", points: [{ text: "存在しないプロジェクトの作業", evidence: ["p1"] }] },
    ],
    issues: [{ text: "エラーが出た", evidence: ["p1"], uncertain: false }],
    tomorrow: [{ text: "コミットを送る", evidence: ["u1"] }],
  };
  const v = A.validate(raw, payload(), "daily");
  assert.deepStrictEqual(v.items.achievements.map((x) => x.text), ["ログイン画面を追加した"]);
  assert.deepStrictEqual(v.items.projects.map((p) => [p.id, p.points.map((x) => x.text)]), [["p1", ["テストを直した"]]]);
  const all = JSON.stringify(v.items);
  for (const fabricated of ["決済機能", "新規サービス", "存在しないプロジェクト", "別の話"]) assert.ok(!all.includes(fabricated), fabricated + " が残っている");
  assert.ok(v.dropped["存在しない根拠"] >= 3 && v.dropped["根拠なし"] === 1 && v.dropped["重複"] === 1 && v.dropped["空"] >= 3);
});

test("検証: 具体的な記録(コミット・予定)に根拠が無い項目は、「要確認」になる。数字が材料に無ければ、要確認", () => {
  const v = A.validate({
    achievements: [
      { text: "ログイン画面を追加した", evidence: ["c:aaa1111"], uncertain: false },          // コミットに根拠 → 確か
      { text: "認証まわりを整えた", evidence: ["p1"], uncertain: false },                     // プロジェクトの存在だけ → 要確認に変わる
      { text: "7時間かけて整えた", evidence: ["c:aaa1111"], uncertain: false },               // 材料に無い数字 → 要確認
      { text: "80分の作業をした", evidence: ["p1", "c:aaa1111"], uncertain: false },           // 材料にある数字 → そのまま
    ], projects: [], issues: [], tomorrow: [],
  }, payload(), "daily");
  assert.deepStrictEqual(v.items.achievements.map((x) => [x.text, x.uncertain]), [["ログイン画面を追加した", false], ["認証まわりを整えた", true], ["7時間かけて整えた", true], ["80分の作業をした", false]]);
  assert.strictEqual(v.flagged, 2);
});

test("検証: AI の文に鍵が混じっても、もう一度、伏せる。件数は、8個まで。文は、200字まで", () => {
  const leak = j("gh", "p_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8");
  const many = Array.from({ length: 20 }, (_, i) => ({ text: `項目${i}`, evidence: ["c:aaa1111"] }));
  const v = A.validate({ achievements: [{ text: "鍵 " + leak + " を使った", evidence: ["c:aaa1111"] }, ...many, { text: "あ".repeat(500), evidence: ["c:aaa1111"] }], projects: [], issues: [], tomorrow: [] }, payload(), "daily");
  assert.ok(!JSON.stringify(v.items).includes("a1B2c3D4e5F6"));
  assert.strictEqual(v.items.achievements.length, 8);
  const long = A.validate({ achievements: [{ text: "あ".repeat(500), evidence: ["c:aaa1111"] }] }, payload(), "daily");
  assert.strictEqual(long.items.achievements[0].text.length, 200);
});

// ----------------------------------------------------------------------------- 整形
test("日報の整形: 時間・件数は、材料の数字をサーバーが入れる。要確認の印・エラーの行・明日の状態が、入る", () => {
  const items = { achievements: [{ text: "ログイン画面を追加しました", uncertain: false }, { text: "認証まわりを整えました", uncertain: true }], projects: [{ id: "p1", points: [{ text: "テストを修正しました", uncertain: false }] }], issues: [], tomorrow: [{ text: "未保存の変更を整理します", uncertain: false }] };
  const md = A.renderDaily(payload(), items, "report");
  assert.ok(md.startsWith("# 日報 1月15日(木)\n\n作業時間の合計: 1時間35分 / コミット 2件 / エラー 2件"));
  assert.ok(md.includes("- ログイン画面を追加しました\n") && md.includes("- 認証まわりを整えました（要確認）"));
  assert.ok(md.includes("### my-app — 1時間20分\n- テストを修正しました\n（作業時間 1時間20分 / コミット 2件 / 主なコマンド: git 5回、npm 3回 / エラー 2件）"));
  assert.ok(md.includes("### memo — 15分"));
  assert.ok(md.includes("- my-app: エラーが 2件ありました(原因は、記録からは分かりません)"));
  assert.ok(md.includes("- 未保存の変更を整理します（要確認）"), "明日の項目は、必ず、要確認");
  assert.ok(md.includes("- my-app: 未保存の変更 3件、GitHub に未送信のコミット 1件") && md.includes("- 明日の予定: 09:00〜10:00 歯医者"));
  assert.ok(md.includes("## 今日の予定\n- 12:30〜13:00 定例MTG"));
  assert.ok(A.renderDaily(payload(), items, "self").includes("## 成果\n") && A.renderDaily(payload(), items, "self").includes("## 明日\n"));
  assert.strictEqual(A.fmtMin(0), "0分"); assert.strictEqual(A.fmtMin(60), "1時間"); assert.strictEqual(A.fmtMin(125), "2時間05分");
});

test("作業ゼロの日: 「記録なし」。予定だけは、載せる", () => {
  const md = A.renderEmpty({ date: "2026-01-14", events: [{ start: "09:00", end: "10:00", title: "会議" }] });
  assert.ok(md.includes("記録なし") && md.includes("- 09:00〜10:00 会議"));
  assert.ok(A.renderEmpty({ date: "2026-01-14", events: [] }).includes("記録なし"));
});

test("日付の道具: 月曜の求め方・曜日", () => {
  assert.strictEqual(A.mondayOf("2026-01-15"), "2026-01-12"); assert.strictEqual(A.mondayOf("2026-01-12"), "2026-01-12"); assert.strictEqual(A.mondayOf("2026-01-18"), "2026-01-12");
  assert.strictEqual(A.addDays("2026-01-31", 1), "2026-02-01"); assert.strictEqual(A.jpDate("2026-01-12"), "1月12日(月)");
});

// ----------------------------------------------------------------------------- 日報・週報の流れ
function setup({ run, factsFor } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "th-rep-"));
  const settings = S.create({ file: path.join(dir, "settings.json"), home: HOME });
  const calls = [];
  const fakeRun = run || (async ({ input }) => { calls.push(input); return JSON.stringify({ achievements: [{ text: "ログイン画面を追加しました", evidence: ["c:aaa1111"] }], projects: [{ id: "p1", points: [{ text: "テストを修正しました", evidence: ["c:bbb2222"] }] }], issues: [], tomorrow: [] }); });
  const wrapped = run ? run : async (a) => fakeRun(a);
  const ai = A.create({ run: async (a) => { calls.push(a); return wrapped(a); } });
  const facts = { facts: async (date) => (factsFor ? factsFor(date) : factsFor0(date)) };
  const rep = R.create({ dir: path.join(dir, "reports"), exportDir: path.join(dir, "out"), facts, settings, ai, now: () => NOW, home: HOME });
  return { rep, calls, dir, settings };
}
function factsFor0(date) {
  const p = payload(); p.date = date;
  const KEY = j("sk-", "ant-api03-AbCdEf0123456789xyzXYZ0123");
  return { ...p, generatedAt: 1, projects: p.projects.map((x, i) => ({ ...x, path: "~/x" + i, isRepo: true, commits: x.commits.map((c, k) => (i === 0 && k === 0 ? { ...c, msg: `API_KEY=${KEY} を整理 taro@example.com` } : c)) })), sources: {} };
}

test("日報: 材料 → 伏せ字 → AI → 検証 → 整形 → 保存。AI へ渡す内容に鍵は無く、作り話は、本文に無い", async () => {
  const fabricating = async ({ input }) => JSON.stringify({
    achievements: [{ text: "ログイン画面を追加しました", evidence: ["c:aaa1111"] }, { text: "決済システムを公開しました", evidence: ["c:nope"] }],
    projects: [{ id: "p1", points: [{ text: "テストを修正しました", evidence: ["c:bbb2222"] }, { text: "海外展開を始めました", evidence: [] }] }, { id: "p7", points: [{ text: "幻の作業", evidence: ["p1"] }] }],
    issues: [], tomorrow: [],
  });
  const { rep, calls, dir } = setup({ run: fabricating });
  const r = await rep.daily("2026-01-15");
  assert.strictEqual(calls.length, 1);
  const sent = JSON.stringify(calls[0]);
  for (const bad of ["AbCdEf0123456789", "taro@", "example.com", "~/x0", "isRepo", "generatedAt"]) assert.ok(!sent.includes(bad), `AI へ渡す内容に「${bad}」`);
  assert.ok(sent.includes("を整理") && sent.includes("テストを直す"), "作業の中身(コミットの題名)は、渡る");
  assert.ok(sent.includes("API_KEY=［伏せ字］"), "鍵の値だけが、伏せ字になって渡る");
  for (const fabricated of ["決済システム", "海外展開", "幻の作業"]) assert.ok(!r.text.includes(fabricated), `「${fabricated}」が、日報に入った`);
  assert.ok(r.text.includes("ログイン画面を追加しました") && r.text.includes("1時間35分"));
  assert.strictEqual(r.status, "ok"); assert.strictEqual(r.template, "report"); assert.ok(r.dropped["存在しない根拠"] >= 2);
  const f = path.join(dir, "reports", "daily-2026-01-15.json");
  assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(JSON.parse(fs.readFileSync(f, "utf8"))).includes("AbCdEf0123456789"), "保存した記録にも、鍵は無い");
});

test("作業ゼロの日: AI を呼ばずに、「記録なし」を保存する", async () => {
  const { rep, calls } = setup({ factsFor: (date) => ({ date, gapMin: 10, empty: true, totals: { minutes: 0, commits: 0, commands: 0, fails: 0, events: 0 }, projects: [], events: [], tomorrow: null }) });
  const r = await rep.daily("2026-01-14");
  assert.strictEqual(calls.length, 0); assert.strictEqual(r.status, "empty"); assert.ok(r.text.includes("記録なし"));
  assert.strictEqual(rep.get("daily", "2026-01-14").status, "empty");
});

test("機密が残っていたら、AI を呼ばずに止める(送信が、起きない)", async () => {
  const leak = j("gh", "p_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8");
  const { rep, calls } = setup();
  // 伏せ字をすり抜けた、という状況を、AI の窓口に直接つくる
  const ai = A.create({ run: async (a) => { calls.push(a); return "{}"; } });
  await assert.rejects(ai.generate({ payload: { ...payload(), projects: [{ ...payload().projects[0], name: leak }] }, kind: "daily", template: "report", settings: {} }), (e) => e.code === 409 && /止めました/.test(e.message));
  assert.strictEqual(calls.length, 0);
  assert.ok(rep);
});

test("AI が失敗したら、何も保存しない。分かりやすい理由が、返る", async () => {
  const { rep, dir } = setup({ run: async () => { throw Object.assign(new Error("claude にログインできていません"), { code: 409 }); } });
  await assert.rejects(rep.daily("2026-01-15"), (e) => e.code === 409 && /ログイン/.test(e.message));
  assert.ok(!fs.existsSync(path.join(dir, "reports", "daily-2026-01-15.json")));
  const bad = setup({ run: async () => "これは JSON ではありません" });
  await assert.rejects(bad.rep.daily("2026-01-15"), (e) => /読み取れません/.test(e.message));
});

test("編集した日報は、作り直しで消えない(強制しない限り)。同時に2回は、作らない", async () => {
  let release; const gate = new Promise((r) => (release = r));
  const slow = async () => { await gate; return JSON.stringify({ achievements: [], projects: [], issues: [], tomorrow: [] }); };
  const { rep } = setup({ run: slow });
  const first = rep.daily("2026-01-15");
  await new Promise((r) => setImmediate(r));
  await assert.rejects(rep.daily("2026-01-15"), (e) => e.code === 409 && /作成中/.test(e.message));
  release(); await first;
  rep.edit("daily", "2026-01-15", "# 日報 手で直した本文\n");
  await assert.rejects(rep.daily("2026-01-15"), (e) => e.code === 409 && /編集/.test(e.message));
  assert.ok(rep.get("daily", "2026-01-15").text.includes("手で直した"));
  const again = await rep.daily("2026-01-15", { force: true });
  assert.ok(!again.text.includes("手で直した") && again.editedAt === null);
});

test("週報: 保存済みの日報だけが材料。合計は、日報の数字の和。AI が挙げた存在しない日は、捨てる", async () => {
  let weeklyInput = null;
  const run = async ({ system, input }) => {
    if (system.includes("週報")) {
      weeklyInput = JSON.parse(input);
      return JSON.stringify({ achievements: [{ text: "ログイン画面を作り込みました", evidence: ["d:2026-01-13"] }, { text: "存在しない日の話", evidence: ["d:2026-01-17"] }],
        projects: [{ id: "w1", points: [{ text: "my-app を進めました", evidence: ["d:2026-01-14"] }] }], issues: [], next: [{ text: "続きを進めます", evidence: ["d:2026-01-15"] }] });
    }
    return JSON.stringify({ achievements: [{ text: "ログイン画面を追加しました", evidence: ["c:aaa1111"] }], projects: [], issues: [], tomorrow: [] });
  };
  const { rep } = setup({ run });
  for (const d of ["2026-01-13", "2026-01-14", "2026-01-15"]) await rep.daily(d);       // 火・水・木 の日報(各 95分)
  rep.edit("daily", "2026-01-14", "# 日報 水曜(手で直した)\n- 手で書き足した内容 ZZ-EDITED\n");
  const w = await rep.weekly("2026-01-16");                                              // 金曜の日付 → 月曜 2026-01-12 の週
  assert.strictEqual(w.date, "2026-01-12"); assert.strictEqual(w.kind, "weekly");
  assert.strictEqual(w.payload.totals.minutes, 95 * 3); assert.strictEqual(w.payload.totals.commits, 6); assert.strictEqual(w.payload.totals.days, 3);
  assert.deepStrictEqual(w.payload.projects.map((p) => [p.name, p.minutes, p.days]), [["my-app", 240, 3], ["memo", 45, 3]]);
  assert.ok(w.text.includes("作業時間の合計: 4時間45分") && w.text.includes("### my-app — 4時間"));
  assert.ok(w.text.includes("- 1月12日(月): 日報なし") && w.text.includes("- 1月13日(火): 1時間35分") && w.text.includes("- 1月16日(金): 日報なし"));
  assert.ok(!w.text.includes("存在しない日の話"));
  assert.ok(JSON.stringify(weeklyInput).includes("ZZ-EDITED"), "週報の材料には、手で直した日報の本文が、使われる");
  assert.deepStrictEqual(weeklyInput.days.map((d) => d.id), ["d:2026-01-13", "d:2026-01-14", "d:2026-01-15"]);
  assert.ok(w.text.includes("- 続きを進めます（要確認）"));
});

test("週報: その週に日報が無ければ、断る。空の日報(記録なし)は、材料にしない", async () => {
  const { rep } = setup({ factsFor: (date) => ({ date, gapMin: 10, empty: true, totals: { minutes: 0, commits: 0, commands: 0, fails: 0, events: 0 }, projects: [], events: [], tomorrow: null }) });
  await assert.rejects(rep.weekly("2026-01-15"), (e) => e.code === 409 && /日報が、ありません/.test(e.message));
  await rep.daily("2026-01-14");
  await assert.rejects(rep.weekly("2026-01-15"), (e) => e.code === 409);
});

test("一覧・検索・取り出し・編集・削除。不正な入力は、断る", async () => {
  const { rep } = setup();
  await rep.daily("2026-01-15"); await rep.daily("2026-01-14");
  assert.deepStrictEqual(rep.list().map((x) => [x.kind, x.date]), [["daily", "2026-01-15"], ["daily", "2026-01-14"]]);
  assert.strictEqual(rep.list({ q: "ログイン画面" }).length, 2); assert.strictEqual(rep.list({ q: "存在しない言葉" }).length, 0); assert.strictEqual(rep.list({ q: "01-14" }).length, 1);
  assert.deepStrictEqual(rep.list()[0].projects, ["my-app", "memo"]); assert.strictEqual(rep.list()[0].minutes, 95);
  for (const f of [() => rep.get("daily", "2026-01-01"), () => rep.edit("daily", "2026-01-01", "x"), () => rep.remove("daily", "2026-01-01")]) assert.throws(f, (e) => e.code === 404);
  for (const f of [() => rep.get("daily", "../etc/passwd"), () => rep.get("weekly", "abc"), () => rep.get("monthly", "2026-01-15"), () => rep.edit("daily", "2026-01-15", ""), () => rep.edit("daily", "2026-01-15", "x".repeat(70000)), () => rep.get("daily", "2026-02-01")]) assert.throws(f, (e) => e.code === 400);
  await assert.rejects(rep.daily("2026-02-30"), (e) => e.code === 400); await assert.rejects(rep.daily("2026-12-31"), (e) => e.code === 400);
  assert.deepStrictEqual(rep.remove("daily", "2026-01-14"), { ok: true });
  assert.strictEqual(rep.list().length, 1);
});

// ----------------------------------------------------------------------------- claude の呼び出し(偽の claude で)
function fakeClaude(dir, body) { const f = path.join(dir, "claude"); fs.writeFileSync(f, "#!/bin/sh\n" + body); fs.chmodSync(f, 0o755); return f; }

test("claude の呼び出し: 道具なし・会話の保存なし・文章は標準入力で渡す(引数に、材料を出さない)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "th-fc-")); const rec = path.join(dir, "rec.txt");
  const bin = fakeClaude(dir, `printf '%s\\n' "$@" > "${rec}"\ncat > "${rec}.in"\necho '{"achievements":[],"projects":[],"issues":[],"tomorrow":[]}'\n`);
  const out = await A.defaultRun({ claudePath: bin, model: "claude-haiku-5-5", system: A.systemPrompt("daily", "report"), input: '{"secret-material":"ひみつ-12345"}' });
  assert.ok(out.includes("achievements"));
  const args = fs.readFileSync(rec, "utf8"), stdin = fs.readFileSync(rec + ".in", "utf8");
  assert.ok(args.includes("--no-session-persistence") && args.includes("--tools") && args.includes("claude-haiku-5-5") && args.startsWith("-p\n"));
  assert.ok(!args.includes("ひみつ-12345"), "材料は、引数に、出ない"); assert.strictEqual(stdin, '{"secret-material":"ひみつ-12345"}');
});

test("claude の呼び出し: 見つからない・ログインできていない・失敗・時間切れ", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "th-fc2-"));
  const run = (bin, t) => A.defaultRun({ claudePath: bin, model: "m", system: "s", input: "x", timeoutMs: t });
  assert.strictEqual(A.findClaude(path.join(dir, "ない")), A.findClaude(""));      // 無い場所を指定しても、ほかの候補を探す
  const login = fakeClaude(dir, `echo "Please log in" >&2\nexit 1\n`);
  await assert.rejects(run(login), (e) => e.code === 409 && /ログイン/.test(e.message));
  const fail = fakeClaude(dir + "/", `echo "boom" >&2\nexit 3\n`);
  await assert.rejects(run(fail), (e) => e.code === 502 && /終了コード 3/.test(e.message));
  const slow = fakeClaude(dir, `sleep 5\n`);
  const t0 = Date.now(); await assert.rejects(run(slow, 300), (e) => /時間内/.test(e.message)); assert.ok(Date.now() - t0 < 3000, "時間切れで、止まる");
});

test("Markdown の書き出し: 編集後の本文が、そのまま、決まった名前で出る。権限600。不正な指定は、断る", async () => {
  const { rep, dir } = setup();
  await rep.daily("2026-01-15"); rep.edit("daily", "2026-01-15", "# 日報 手で直した\n- 書き足し\n");
  const o = rep.exportMd("daily", "2026-01-15");
  assert.strictEqual(o.name, "日報-2026-01-15.md");
  const f = path.join(dir, "out", o.name);
  assert.strictEqual(fs.readFileSync(f, "utf8"), "# 日報 手で直した\n- 書き足し\n"); assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
  assert.ok(!fs.existsSync(f + ".tmp"));
  assert.throws(() => rep.exportMd("daily", "2026-01-01"), (e) => e.code === 404);
  for (const bad of ["../x", "2026-13-40", "abc"]) assert.throws(() => rep.exportMd("daily", bad), (e) => e.code === 400);
  assert.throws(() => rep.exportMd("../daily", "2026-01-15"), (e) => e.code === 400);
  const noDir = R.create({ dir: path.join(dir, "reports"), facts: {}, settings: S.create({ file: path.join(dir, "s2.json"), home: HOME }), now: () => NOW });
  assert.throws(() => noDir.exportMd("daily", "2026-01-15"), (e) => e.code === 409);
});
