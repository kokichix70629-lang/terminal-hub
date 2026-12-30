const test = require("node:test");
const assert = require("node:assert");
const V = require("../voice");

const T0 = Date.UTC(2026, 11, 18, 3, 0, 0);   // 12/18 12:00 (Asia/Tokyo)
function make(over = {}) {
  let t = T0, made = [];
  const openTabs = over.open || [
    { kind: "claude", status: "busy", title: "商談管理アプリ" }, { kind: "claude", status: "idle", title: "HPのサイト" },
    { kind: "claude", status: "busy", title: "Afflow(アフィリエイト自動化ツール)の、とても長い題名です" }, { kind: "shell", status: "idle", title: "zsh" },
  ];
  const v = V.create({
    tabs: () => ({ open: openTabs }),
    system: async () => over.sys || ({ battery: { pct: 75, charging: false, estimateMin: 1041 }, cpu: { pct: 22 }, mem: { pct: 76 }, disk: { pct: 36 }, repos: [{ name: "terminal-hub", ahead: 1, changed: 0 }, { name: "my-site", ahead: 0, changed: 41 }], ports: [{ port: 3000 }, { port: 4321 }] }),
    calendar: { today: async () => over.cal || ({ configured: true, ok: true, today: [{ title: "打ち合わせ", start: T0 + 3600e3, end: T0 + 7200e3, allDay: false, state: "later" }], upcoming: { title: "打ち合わせ", start: T0 + 3600e3, allDay: false } }) },
    reports: over.reports || { get: () => { throw new Error("見つかりません"); }, daily: async () => ({ status: "ok" }) },
    now: () => t, tz: "Asia/Tokyo", todayStr: () => "2026-12-18",
  });
  return { v, tick: (ms) => { t += ms; }, calls: made };
}

test("作業中のタブを、答える(件数と、題名)", async () => {
  const { v } = make();
  const r = await v.handle("作業中のタブは?");
  assert.equal(r.intent, "tabs"); assert.match(r.reply, /作業中は 2件/); assert.match(r.reply, /商談管理アプリ/); assert.match(r.reply, /待機中は 1件/);
  assert.ok(r.reply.includes("…"), "長い題名は、短くして読み上げる");
});
test("作業中のタブが、ないとき", async () => {
  const { v } = make({ open: [{ kind: "claude", status: "idle", title: "x" }] });
  assert.match((await v.handle("いまの状況は")).reply, /作業中のタブは、ありません/);
  const e = make({ open: [] });
  assert.match((await e.v.handle("タブは")).reply, /開いているタブは、ありません/);
});
test("今日の予定: 時刻つきで読む。カレンダー未接続・失敗は、そのまま伝える", async () => {
  const { v } = make();
  const r = await v.handle("今日の予定は?");
  assert.equal(r.intent, "calendar"); assert.match(r.reply, /13時から、打ち合わせ/);
  assert.match((await make({ cal: { configured: false } }).v.handle("予定")).reply, /つながっていません/);
  assert.match((await make({ cal: { configured: true, ok: false } }).v.handle("予定")).reply, /読み込めませんでした/);
  assert.match((await make({ cal: { configured: true, ok: true, today: [], upcoming: null, next: null } }).v.handle("予定")).reply, /残りの予定は、ありません/);
});
test("バッテリー: 残りの見込みを、時間と分で読む。充電中は、見込みを言わない", async () => {
  assert.match((await make().v.handle("バッテリーは?")).reply, /75パーセント.*約17時間21分/);
  const c = await make({ sys: { battery: { pct: 90, charging: true } } }).v.handle("電池");
  assert.match(c.reply, /充電中/); assert.ok(!/見込み/.test(c.reply));
  assert.match((await make({ sys: {} }).v.handle("バッテリー")).reply, /情報が、ありません/);
});
test("Macの状態・未送信・サーバー", async () => {
  const { v } = make();
  assert.match((await v.handle("Macの状態は")).reply, /CPUは 22パーセント.*メモリは 76パーセント.*ディスクは 36パーセント/);
  const g = await v.handle("未送信はある?");
  assert.equal(g.intent, "git"); assert.match(g.reply, /terminal-hub 1件/); assert.match(g.reply, /my-site 41件/);
  assert.match((await v.handle("動いているサーバーは")).reply, /2件.*3000番.*4321番/);
  assert.match((await make({ sys: { repos: [] } }).v.handle("未送信は")).reply, /ありません/);
});
test("全角・句読点・大文字小文字が混ざっても、読み取れる", async () => {
  const { v } = make();
  assert.equal((await v.handle("ＣＰＵ、使用率は。")).intent, "mac");
  assert.equal((await v.handle("バッテリー、残り?")).intent, "battery");
});
test("日報: 作る前に、確認する。「はい」で、初めて、実行する", async () => {
  let started = 0;
  const { v } = make({ reports: { get: () => { throw new Error("nf"); }, daily: async (d) => { started++; assert.equal(d, "2026-12-18"); return { status: "ok" }; } } });
  const a = await v.handle("日報を作って");
  assert.equal(a.intent, "report-ask"); assert.match(a.reply, /AI に送られます/); assert.equal(started, 0, "確認の前に、実行しない"); assert.equal(a.pending, true);
  const y = await v.handle("はい");
  assert.equal(y.intent, "report-start"); assert.equal(started, 1);
  await new Promise((r) => setImmediate(r));
  assert.equal(v.view().intent, "report-done"); assert.match(v.view().reply, /日報が、できました/);
});
test("日報: 「やめて」・別の話・30秒の経過で、確認は、消える(実行しない)", async () => {
  let started = 0;
  const mk = () => make({ reports: { get: () => { throw new Error("nf"); }, daily: async () => { started++; return { status: "ok" }; } } });
  let m = mk(); await m.v.handle("日報を作って"); assert.equal((await m.v.handle("やめて")).intent, "cancel");
  assert.equal((await m.v.handle("はい")).intent, "unknown", "取り消したあとの「はい」は、何も実行しない");
  m = mk(); await m.v.handle("日報を作って"); assert.equal((await m.v.handle("バッテリーは")).intent, "battery");
  assert.equal((await m.v.handle("はい")).intent, "unknown");
  m = mk(); await m.v.handle("日報を作って"); m.tick(V.CONFIRM_MS + 1000);
  assert.equal((await m.v.handle("はい")).intent, "unknown", "時間切れのあとの「はい」は、実行しない");
  assert.equal(started, 0);
});
test("日報: 今日の分が、すでにあれば、AI に送らず、案内だけ。失敗は、理由を伝える", async () => {
  let started = 0;
  const ex = make({ reports: { get: () => ({}), daily: async () => { started++; } } });
  const r = await ex.v.handle("日報を作って");
  assert.equal(r.intent, "report-exists"); assert.equal(r.pending, false); assert.equal(started, 0);
  const f = make({ reports: { get: () => { throw new Error("nf"); }, daily: async () => { throw new Error("claude にログインできていません"); } } });
  await f.v.handle("日報作って"); await f.v.handle("お願いします"); await new Promise((r) => setImmediate(r));
  assert.equal(f.v.view().intent, "report-fail"); assert.match(f.v.view().reply, /ログインできていません/);
});
test("日報の話だけ(作るとは言っていない)なら、作らない", async () => {
  const { v } = make();
  const r = await v.handle("日報について"); assert.equal(r.intent, "report-hint"); assert.equal(r.pending, false);
});
test("聞き取れない・未対応・できること", async () => {
  const { v } = make();
  assert.equal((await v.handle("")).intent, "empty"); assert.equal((await v.handle("  、。 ")).intent, "empty");
  const u = await v.handle("天気は?"); assert.equal(u.intent, "unknown"); assert.match(u.reply, /答えられるのは/);
  assert.equal((await v.handle("何ができる?")).intent, "help");
});
test("調べる途中で失敗しても、落ちない", async () => {
  const v = V.create({ tabs: () => ({ open: [] }), system: async () => { throw new Error("boom"); }, calendar: { today: async () => ({}) }, reports: {}, now: () => T0, tz: "Asia/Tokyo", todayStr: () => "2026-12-18" });
  const r = await v.handle("バッテリーは"); assert.equal(r.intent, "error"); assert.match(r.reply, /問題が起きました/);
});
test("状態: 聞いている間は、前の答えを消す。直近1件だけ。20秒で、表示から消える", async () => {
  const { v, tick } = make();
  await v.handle("バッテリーは");
  assert.equal(v.view().intent, "battery"); assert.ok(v.view().heard);
  v.setState("listening"); assert.equal(v.view().state, "listening"); assert.equal(v.view().reply, "");
  await v.handle("未送信は"); assert.equal(v.view().intent, "git");
  tick(V.SHOW_MS + 1); assert.equal(v.view().reply, "", "時間がたつと、画面に出さない"); assert.equal(v.view().heard, "");
  assert.throws(() => v.setState("bogus"), (e) => e.code === 400);
  v.setState("error", "マイクの許可が、ありません"); assert.equal(v.view().state, "error"); assert.match(v.view().reply, /マイクの許可/);
});
test("聞き取った文章は、長さと制御文字を、整える", async () => {
  const { v } = make();
  const r = await v.handle("バッテリー\u0000\n" + "あ".repeat(500));
  assert.ok(r.heard.length <= 200); assert.ok(!/[\u0000-\u001f]/.test(r.heard));
});

test("メール: Outlook の未読の件数を、答える。動いていない・読めない・0件も、正直に", async () => {
  const mk = (mail) => make({ sys: { mail } }).v;
  assert.match((await mk({ running: true, unread: 12, more: false }).handle("メールは?")).reply, /未読メールは、12件です/);
  assert.match((await mk({ running: true, unread: 99, more: true }).handle("Outlookの未読は")).reply, /99件以上/);
  assert.match((await mk({ running: true, unread: 0 }).handle("新着メールある?")).reply, /ありません.*バッジ表示が、オフ/);
  assert.match((await mk({ running: false, unread: null }).handle("メール")).reply, /動いていません/);
  assert.match((await mk({ running: true, unread: null }).handle("未読は?")).reply, /読み取れませんでした/);
  assert.equal((await mk(undefined).handle("メールは")).intent, "mail");
  assert.equal((await make().v.handle("未送信は")).intent, "git", "「未送信」は、これまでどおり、GitHub のこと");
});

test("Mac の状態: メモリが足りないときは、スワップと、重いアプリを、案内する。余裕があれば、案内しない", async () => {
  const mem = (o) => ({ pct: 70, total: 8e9, used: 5.6e9, ...o });
  const r1 = (await make({ sys: { cpu: { pct: 25 }, mem: mem({ level: "warn", swapUsed: 6.4e9, apps: [{ name: "LINE", bytes: 1.7e9 }, { name: "Microsoft PowerPoint", bytes: 1.1e9 }] }), disk: { pct: 36 } } }).v.handle("メモリは?")).reply;
  assert.match(r1, /メモリは 70パーセント/); assert.match(r1, /足りなくなっています/); assert.match(r1, /6\.4ギガバイト/); assert.match(r1, /LINE、Microsoft PowerPoint/); assert.match(r1, /閉じてください/);
  const r2 = (await make({ sys: { cpu: { pct: 25 }, mem: mem({ level: "ok", swapUsed: 0.2e9, apps: [{ name: "LINE", bytes: 1e9 }] }), disk: { pct: 36 } } }).v.handle("Macの状態は?")).reply;
  assert.doesNotMatch(r2, /足りなく|ギガバイト|閉じて/, "余裕があるときは、余計なことを言わない");
  assert.strictEqual((await make().v.handle("スワップは?")).intent, "mac");
});
