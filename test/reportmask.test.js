// 日報の「伏せ字」と、最後の検査の試験。
// 鍵らしい見本は、すべて、実行時に文字をつないで作る(ソースに、本物らしい鍵の文字列を、置かない:
// 公開リポジトリへ送るときに、GitHub の秘密検出に、止められないため)。見本は、すべて、作り物。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const M = require("../reportmask");
const S = require("../reportsettings");

const j = (...p) => p.join("");
const HOME = "/Users/tester";

// [名前, 見本の文, 残ってはいけない断片(複数)]
const SAMPLES = [
  ["Anthropic のキー", j("env: sk-", "ant-api03-", "AbCdEf0123456789xyzXYZ0123"), [j("sk-", "ant-api03"), "AbCdEf0123456789"]],
  ["OpenAI 形式のキー", j("使った sk-", "proj-A1b2C3d4E5f6G7h8I9j0K1l2M3"), ["A1b2C3d4E5f6G7h8"]],
  ["Stripe", j("sk_", "live_51Habc123DEF456ghi789JKL"), ["51Habc123DEF456"]],
  ["GitHub トークン", j("push with gh", "p_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"), ["a1B2c3D4e5F6g7H8"]],
  ["GitHub 細粒度", j("github", "_pat_11ABCDEFG0abcdefghijkl_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"), ["11ABCDEFG0abcdefghijkl"]],
  ["GitLab", j("gl", "pat-aBcDeFgHiJkLmNoPqRsT"), ["aBcDeFgHiJkLmNoPqRsT"]],
  ["AWS", j("AK", "IA", "IOSFODNN7EXAMPLE"), [j("AK", "IA", "IOSFODNN7")]],
  ["Google", j("AI", "za", "SyA1B2C3D4E5F6G7H8I9J0K1L2M3N4O5P6Q"), ["SyA1B2C3D4E5F6G7"]],
  ["Slack トークン", j("xo", "xb-123456789012-abcdefghijkl"), ["123456789012-abcdef"]],
  ["Slack webhook", j("https://hooks.", "slack.com/services/T000/B000/XXXXYYYY"), ["T000/B000"]],
  ["npm トークン", j("npm", "_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"), ["a1B2c3D4e5F6g7H8"]],
  ["JWT", j("ey", "JhbGciOiJIUzI1NiJ9.", "ey", "JzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123456_-xyz"), ["JhbGciOiJIUzI1NiJ9", "abcDEF123456"]],
  ["Bearer", "curl -H 'Authorization: Bearer abc123DEF456ghi789' x", ["abc123DEF456ghi789"]],
  ["Basic 認証", "Authorization: Basic dXNlcjpwYXNzd29yZA==", ["dXNlcjpwYXNzd29yZA"]],
  ["名前=値(KEY)", "OPENAI_API_KEY=abc123xyz deploy", ["abc123xyz"]],
  ["名前=値(引用符つき)", 'DB_PASSWORD="my secret pass" run', ["my secret pass"]],
  ["名前=値(ドット名)", "aws.secret.access.key=abcdefghij0123 を設定", ["abcdefghij0123"]],
  ["token: 値", "token: abc123def456", ["abc123def456"]],
  ["password: 値", "Password: hunter2", ["hunter2"]],
  ["日本語のパスワード", "パスワードは hunter2 です、パスワード: p4ssw0rd!", ["p4ssw0rd"]],
  ["メールアドレス", "連絡は taro.yamada+dev@example.co.jp まで", ["taro.yamada", "example.co.jp"]],
  ["URL の認証情報", "git clone https://user:pa55w0rd@git.example.com/r.git", ["pa55w0rd", "user:"]],
  ["URL の ? 以降", "https://example.com/cb?code=abc123&state=xyz789 を開く", ["abc123", "xyz789"]],
  ["カレンダーの非公開アドレス", j("https://calendar.google.com/calendar/ical/x%40gmail.com/priv", "ate-0123456789abcdef0123456789abcdef/basic.ics"), ["0123456789abcdef0123456789abcdef", "x%40gmail"]],
  ["16進の長い文字列", "hash a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0 です", ["a1b2c3d4e5f6a7b8c9d0e1f2"]],
  ["長い英数字", "key Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZjEyMzQ1Ng を使う", ["Zm9vYmFyMTIzNDU2"]],
  ["電話番号", "電話 090-1234-5678 または 03-1234-5678 まで", ["090-1234-5678", "03-1234-5678"]],
  ["電話番号(ハイフン無し)", "携帯 09012345678", ["09012345678"]],
  ["秘密鍵", j("-----BEGIN PRIVATE ", "KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE ", "KEY-----"), ["MIIEvQIBADANBg"]],
  ["ホームのパス", "/Users/yamada/work/secret-project/x.js を直した", ["yamada"]],
];

test("伏せ字: 約30種類の見本が、1つも、残らない", () => {
  for (const [name, text, frags] of SAMPLES) {
    const r = M.maskText(text, { home: HOME });
    for (const f of frags) assert.ok(!r.text.includes(f), `「${name}」の「${f}」が、残っている → ${r.text}`);
    assert.ok(Object.keys(r.hits).length > 0, `「${name}」が、検出されていない`);
    assert.ok(r.text.includes(M.MASK) || name === "ホームのパス", `「${name}」に、伏せ字が入っていない`);
  }
});

test("伏せ字: 2回かけても同じ(伏せ字の部分を、また検出しない)。最後の検査も、通る", () => {
  for (const [name, text] of SAMPLES) {
    const once = M.maskText(text, { home: HOME }).text;
    const twice = M.maskText(once, { home: HOME });
    assert.strictEqual(twice.text, once, `「${name}」: 2回目で、変わった`);
    assert.deepStrictEqual(twice.hits, {}, `「${name}」: 2回目にも、検出された`);
  }
});

test("普通の文章・コミットの題名は、壊さない", () => {
  const benign = [
    "ホーム: 動いているサーバーとプロジェクトの見た目を整理", "Fix parser bug (#123)", "npm run build", "v1.2.3", "feature/login-form",
    "abcdef1", "src/components/Button.tsx", "docs: README を更新", "2026-12-11 22:45", "Tally: 更新配信先をGitHub Releasesに設定",
    "refactor: tokenizer の分割を改善", "auth: ログイン画面を追加", "monkey patch fix", "2026-12-11-add-login-form-and-tests-final",
    "コミット補助を追加: 未保存の変更を、確認してから、手元の1コミットにする", "09:00 会議 / 12:30 定例MTG", "第3回 オンデマンド授業", "cache-control: no-cache",
    "plus-arts-deck", "その他(ホーム)", "~/terminal-hub", "10 files changed, 120 insertions(+), 3 deletions(-)",
    "550e8400-e29b-41d4-a716-446655440000",
  ];
  for (const t of benign) assert.strictEqual(M.maskText(t, { home: HOME }).text, t, `壊れた: ${t}`);
});

function factsWithSecrets() {
  const KEY = j("sk-", "ant-api03-AbCdEf0123456789xyzXYZ0123"), GH = j("gh", "p_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8");
  return {
    date: "2026-01-15", generatedAt: 1, gapMin: 10, empty: false, totals: { minutes: 30, commits: 1, commands: 4, fails: 1, events: 1 },
    projects: [{
      id: "p1", name: "proj-" + "taro@example.com", path: "~/secret-dir-xyz", isRepo: true, minutes: 30, first: "10:00", last: "10:30",
      commands: { git: 2, [KEY]: 1, npm: 1 }, helpers: 3, commandTotal: 7, fails: 1,
      commits: [{ id: "c:abc1234", msg: `API_KEY=${KEY} を直す。連絡: taro.yamada@example.co.jp`, files: 2, add: 5, del: 1, at: "10:20" }],
      tabs: [`デプロイ token: ${GH}`],
    }],
    events: [{ id: "e1", title: "田中さんと面談 (090-1234-5678)", start: "12:30", end: "13:00", allDay: false }],
    tomorrow: { events: [{ id: "t1", title: "歯医者", start: "09:00", end: "10:00", allDay: false }], repos: [{ project: "proj-x", unsaved: 2, unpushed: 0 }] },
    sources: { claude: { files: 1, events: 2 }, cmdlog: { installed: false, entries: 0 }, git: { repos: 1, commits: 1 }, calendar: "ok" },
  };
}

test("AI へ送る内容: 鍵・メール・電話・コマンド名の鍵・ローカルのパスが、1つも入らない。件数だけを返す", () => {
  const f = factsWithSecrets();
  const r = M.buildPayload(f, {}, { home: HOME });
  const all = JSON.stringify(r.payload);
  for (const bad of ["AbCdEf0123456789", "a1B2c3D4e5F6g7H8", "taro", "example.co.jp", "090-1234-5678", "secret-dir-xyz", "~/secret", "sources", "generatedAt", "path", "isRepo"]) assert.ok(!all.includes(bad), `送る内容に「${bad}」が入っている`);
  assert.deepStrictEqual(Object.keys(r.payload.projects[0].commands).sort(), ["(伏せ字)", "git", "npm"]);   // コマンド名の鍵は、別の名前になる
  assert.strictEqual(r.guard.ok, true);
  assert.ok(r.masked.total >= 5 && r.masked.byKind["メールアドレス"] >= 2 && r.masked.byKind["電話番号"] === 1);
  assert.ok(!JSON.stringify(r.masked).includes("AbCdEf"));          // 件数の報告にも、中身は入らない
  // 作業の中身(時間・回数・コミットの数字)は、そのまま
  assert.strictEqual(r.payload.projects[0].minutes, 30); assert.strictEqual(r.payload.projects[0].commits[0].files, 2);
  assert.deepStrictEqual(Object.keys(r.payload.projects[0]).sort(), ["commandTotal", "commands", "commits", "fails", "first", "helpers", "id", "last", "minutes", "name", "tabs"]);
});

test("予定の題名を送らない設定: 「予定」とだけ送り、時刻は残す", () => {
  const r = M.buildPayload(factsWithSecrets(), { sendEventTitles: false }, { home: HOME });
  assert.deepStrictEqual(r.payload.events.map((e) => [e.title, e.start]), [["予定", "12:30"]]);
  assert.deepStrictEqual(r.payload.tomorrow.events.map((e) => e.title), ["予定"]);
  assert.ok(!JSON.stringify(r.payload).includes("田中") && !JSON.stringify(r.payload).includes("歯医者"));
  const on = M.buildPayload(factsWithSecrets(), { sendEventTitles: true }, { home: HOME });
  assert.ok(on.payload.events[0].title.startsWith("田中さんと面談"));
});

test("最後の検査: あとから、鍵が紛れ込んだ内容は、止める(見つけた種類だけを返し、中身は返さない)", () => {
  const r = M.buildPayload(factsWithSecrets(), {}, { home: HOME });
  assert.strictEqual(M.guard(r.payload, { home: HOME }).ok, true);
  const tampered = structuredClone(r.payload);
  const leak = j("gh", "p_ZZZZ1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8");
  tampered.projects[0].commits[0].msg = "後から入った " + leak;
  tampered.events[0].title = "mail me: someone@example.com";
  tampered.projects[0].name = j("sk-", "ant-api03-LEAKLEAKLEAK0123456789");
  const g = M.guard(tampered, { home: HOME });
  assert.strictEqual(g.ok, false);
  assert.ok(g.findings["APIキー"] >= 2 && g.findings["メールアドレス"] === 1);
  assert.ok(!JSON.stringify(g).includes("ZZZZ") && !JSON.stringify(g).includes("someone") && !JSON.stringify(g).includes("LEAK"));
  // オブジェクトのキー名に、鍵が入っていても、止める
  assert.strictEqual(M.guard({ [j("sk-", "ant-api03-KEYNAMEKEYNAME0123456")]: 1 }).ok, false);
});

test("何もない日・空の項目でも、エラーにならない", () => {
  const r = M.buildPayload({ date: "2026-01-14", gapMin: 10, empty: true, totals: { minutes: 0, commits: 0, commands: 0, fails: 0, events: 0 }, projects: [], events: [], tomorrow: null }, {}, { home: HOME });
  assert.strictEqual(r.payload.empty, true); assert.deepStrictEqual(r.payload.projects, []); assert.strictEqual(r.guard.ok, true); assert.strictEqual(r.masked.total, 0);
  assert.doesNotThrow(() => M.maskText(null)); assert.doesNotThrow(() => M.maskText(undefined)); assert.strictEqual(M.maskText("").text, "");
});

test("設定: 既定値・検査・保存。範囲外・ホームの外・ホーム全体は、断る", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "th-set-")); const file = path.join(dir, "s.json");
  const s = S.create({ file, home: HOME });
  assert.deepStrictEqual(s.get(), S.DEFAULTS);
  const u = s.update({ gapMin: 15, excludeDirs: ["~/private-work/", "/Users/tester/a/../clients", "~/private-work"], sendEventTitles: false, auto: { enabled: true, time: "18:30", days: [5, 1, 1] } });
  assert.strictEqual(u.gapMin, 15); assert.deepStrictEqual(u.excludeDirs, ["/Users/tester/private-work", "/Users/tester/clients"]);   // ~ を展開し、重複を除く
  assert.strictEqual(u.sendEventTitles, false); assert.deepStrictEqual(u.auto, { enabled: true, time: "18:30", days: [1, 5] });
  assert.deepStrictEqual(S.create({ file, home: HOME }).get(), u, "再び読むと、同じ");
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  for (const bad of [{ gapMin: 0 }, { gapMin: 121 }, { gapMin: 1.5 }, { gapMin: "x" }, { excludeDirs: ["~"] }, { excludeDirs: ["/etc"] }, { excludeDirs: ["relative/dir"] }, { excludeDirs: "x" },
    { sendEventTitles: "yes" }, { template: "x" }, { auto: { time: "25:00" } }, { auto: { days: [7] } }, { weekly: { day: -1 } }, { model: "a b" }, { claudePath: "relative/claude" }, { claudePath: "/x\ny" }]) {
    assert.throws(() => s.update(bad), (e) => e.code === 400, JSON.stringify(bad));
  }
  assert.deepStrictEqual(s.get(), u, "断った更新は、保存されない");
  fs.writeFileSync(file, "壊れた{"); assert.deepStrictEqual(s.get(), S.DEFAULTS, "壊れたファイルは、既定値に戻る");
  fs.writeFileSync(file, JSON.stringify({ gapMin: 9999, excludeDirs: ["/etc"], template: "self" })); assert.strictEqual(s.get().template, S.DEFAULTS.template, "一部でも不正なら、全体を既定値に");
});
