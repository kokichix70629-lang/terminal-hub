const test = require("node:test");
const assert = require("node:assert");
const AI = require("../voiceai");
const V = require("../voice");

const T0 = Date.UTC(2026, 11, 18, 3, 0, 0);   // 12/18(金) 12:00 JST
const tabs = [
  { kind: "claude", status: "busy", title: "商談管理アプリ", category: "app", cwd: "/Users/someone/secret-project", lastPrompt: "社外秘の依頼文です", topic: "依頼の要約", running: "node server.js --token=abc" },
  { kind: "shell", status: "idle", title: "zsh", category: "other", cwd: "/Users/someone/x" },
];
const events = [
  { title: "打ち合わせ", start: T0 + 3600e3, end: T0 + 7200e3, allDay: false },
  { title: "確認の連絡(030-1234-5678)", start: T0 + 86400e3, end: T0 + 90000e3, allDay: false },
];
const sys = { battery: { pct: 70, charging: false, estimateMin: 378 }, cpu: { pct: 24 }, mem: { pct: 75 }, disk: { pct: 36 }, repos: [{ name: "terminal-hub", ahead: 1, changed: 0 }, { name: "clean", ahead: 0, changed: 0 }], ports: [{ port: 3000, cmd: "node", cwd: "~/my-site" }] };

test("AI に渡す事実: 題名・数字だけ。依頼文・フォルダ・コマンドの中身は、入らない", () => {
  const f = AI.buildFacts({ tabs, events, sys, now: T0, tz: "Asia/Tokyo" });
  const s = JSON.stringify(f);
  for (const bad of ["社外秘", "依頼の要約", "secret-project", "/Users/", "--token", "node server.js"]) assert.ok(!s.includes(bad), bad + " が含まれている");
  assert.match(s, /商談管理アプリ/); assert.equal(f.tabCounts.claudeWorking, 1);
  assert.equal(f.now, "12/18(Fri) 12:00"); assert.match(f.events[0].start, /12\/18\(Fri\) 13:00/); assert.equal(f.events[0].end, "14:00");
  assert.deepEqual(f.projects, [{ name: "terminal-hub", unpushedCommits: 1, unsavedChanges: 0 }], "変更のないプロジェクトは、入れない");
  assert.deepEqual(f.servers, [{ port: 3000, name: "my-site" }]); assert.equal(f.battery.remainingMinutes, 378);
  assert.ok(!s.includes("030-1234-5678"), "電話番号は、伏せる");
});
test("予定の題名を送らない設定: 時刻だけ送る", () => {
  const f = AI.buildFacts({ tabs, events, sys, now: T0, tz: "Asia/Tokyo", sendEventTitles: false });
  assert.ok(f.events.every((e) => e.title === "予定")); assert.ok(!JSON.stringify(f).includes("打ち合わせ"));
});
test("数に上限がある(タブ20・予定20)。履歴は、直近3件", () => {
  const many = Array.from({ length: 50 }, (_, i) => ({ kind: "claude", status: "idle", title: "t" + i }));
  const ev = Array.from({ length: 50 }, (_, i) => ({ title: "e" + i, start: T0 + i * 6e4, end: T0 + i * 6e4 + 6e4 }));
  const f = AI.buildFacts({ tabs: many, events: ev, now: T0, history: Array.from({ length: 6 }, (_, i) => ({ q: "q" + i, a: "a" + i })) });
  assert.equal(f.tabs.length, 20); assert.equal(f.events.length, 20); assert.equal(f.history.length, 3); assert.equal(f.history[0].question, "q3"); assert.equal(f.tabCounts.open, 50);
});
test("ask: 質問と事実だけを、標準入力で渡す。システム文は、別。答えは、声向けに整える", async () => {
  let got;
  const ai = AI.create({ run: async (a) => { got = a; return "**次の三件は、** \n- 打ち合わせ\n- 連絡です。"; } });
  const f = AI.buildFacts({ tabs, events, sys, now: T0 });
  const t = await ai.ask({ question: "その後3件も教えて", facts: f, settings: { model: "claude-haiku-5-5" } });
  const sent = JSON.parse(got.input); assert.equal(sent.question, "その後3件も教えて"); assert.ok(sent.facts.events.length);
  assert.equal(got.system, AI.SYSTEM); assert.equal(got.timeoutMs, AI.TIMEOUT_MS); assert.equal(got.model, "claude-haiku-5-5");
  assert.ok(!/[*\-\n]/.test(t.replace(/ー/g, "")), "記号・改行は、除く"); assert.match(t, /次の三件は/);
});
test("ask: 質問に鍵が混ざっていたら、伏せて送る。伏せきれなければ、送らない", async () => {
  const key = "sk-ant-" + "api03-" + "A".repeat(30);
  let sent = null;
  const ai = AI.create({ run: async (a) => { sent = a.input; return "はい"; } });
  await ai.ask({ question: "これは " + key + " です", facts: { tabs: [] } });
  assert.ok(!sent.includes(key), "鍵は、送られていない");
  const bad = AI.create({ run: async () => { throw new Error("呼ばれてはいけない"); } });
  await assert.rejects(() => bad.ask({ question: "x", facts: { tabs: [{ title: "ghp_" + "B".repeat(36) }] } }), (e) => e.code === 409 && /機密の疑い/.test(e.message));
});
test("答えが長いときは、文の切れ目で、切る。空は、エラー", async () => {
  const long = "これは長い説明です。".repeat(40);
  const t = AI.cleanAnswer(long); assert.ok(t.length <= 221); assert.ok(t.endsWith("。"));
  const ai = AI.create({ run: async () => "  \n " });
  await assert.rejects(() => ai.ask({ question: "x", facts: {} }), /答えが返りませんでした/);
});

// ---- voice.js との、つなぎ
function make({ ai, st = { voiceAi: true }, extra = {} } = {}) {
  let t = T0; const asked = [];
  const v = V.create({
    tabs: () => ({ open: tabs }), system: async () => sys, calendar: { today: async () => ({ configured: false }) }, reports: {},
    ai: ai || { ask: async ({ question, facts }) => { asked.push({ question, facts }); return "三件は、打ち合わせと連絡です。"; } },
    settings: () => st, facts: async ({ history, sendEventTitles }) => AI.buildFacts({ tabs, events, sys, now: T0, history, sendEventTitles }),
    now: () => t, tz: "Asia/Tokyo", todayStr: () => "2026-12-18", ...extra,
  });
  return { v, asked, tick: (ms) => { t += ms; } };
}
test("ルールで答えられる質問は、AI を呼ばない。分からない質問だけ、AI へ", async () => {
  const { v, asked } = make();
  assert.equal((await v.handle("バッテリーは?")).intent, "battery"); assert.equal(asked.length, 0);
  const r = await v.handle("その後3件も教えて"); assert.equal(r.intent, "ai"); assert.equal(asked.length, 1); assert.match(r.reply, /三件/);
});
test("AI に聞いている間は、状態が、AI 待ちになる", async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const { v } = make({ ai: { ask: async () => { await gate; return "答えです"; } } });
  const p = v.handle("何かお願い"); await new Promise((r) => setImmediate(r));
  assert.equal(v.view().state, "thinking"); assert.equal(v.view().ai, true);
  release(); await p; assert.equal(v.view().ai, false); assert.equal(v.view().state, "idle");
});
test("続きの質問: 直前のやりとりが、AI に渡る(10分で、忘れる)", async () => {
  const { v, asked, tick } = make();
  await v.handle("バッテリーは?"); await v.handle("それって、あと何時間?");
  assert.equal(asked[0].facts.history.length, 1); assert.equal(asked[0].facts.history[0].question, "バッテリーは?"); assert.match(asked[0].facts.history[0].answer, /70パーセント/);
  tick(11 * 60 * 1000); await v.handle("さっきの続き");
  assert.equal(asked[1].facts.history.length, 0, "10分たつと、忘れる");
});
test("設定で AI を切ると、AI を呼ばない(外へ、何も送らない)", async () => {
  const { v, asked } = make({ st: { voiceAi: false } });
  const r = await v.handle("その後3件も教えて"); assert.equal(r.intent, "unknown"); assert.equal(asked.length, 0);
});
test("AI が使えないとき: 理由を、短く、伝える(落ちない)", async () => {
  const { v } = make({ ai: { ask: async () => { throw new Error("claude にログインできていません。ターミナルで claude を開いて、ログインしてください"); } } });
  const r = await v.handle("天気は?"); assert.equal(r.intent, "ai-fail"); assert.match(r.reply, /AI に、聞けませんでした。claude にログイン/);
});
test("AI の設定が、無い・壊れているときも、落ちない", async () => {
  const { v } = make({ extra: { ai: null } }); assert.equal((await v.handle("天気は?")).intent, "unknown");
  const w = make({ extra: { settings: () => null } }); assert.equal((await w.v.handle("天気は?")).intent, "ai");
});

test("AI に渡す事実: Outlook は、未読の件数だけ(動いていない・読めないときは、入れない)", () => {
  assert.deepEqual(AI.buildFacts({ sys: { mail: { running: true, unread: 12, more: false } } }).outlookUnread, { count: 12, atLeast: false });
  assert.equal(AI.buildFacts({ sys: { mail: { running: false, unread: null } } }).outlookUnread, undefined);
  assert.equal(AI.buildFacts({ sys: { mail: { running: true, unread: null } } }).outlookUnread, undefined);
});

test("AI に渡す事実: メモリが足りない状態と、重いアプリの名前だけ(プロセスの引数やパスは、入れない)", () => {
  const f = AI.buildFacts({ sys: { mem: { pct: 70, level: "warn", swapUsed: 6.4e9, apps: [{ name: "LINE", bytes: 1.7e9, comm: "/Applications/LINE.app/x" }, { name: "A", bytes: 1e9 }, { name: "B", bytes: 1e9 }, { name: "C", bytes: 1e9 }] } } });
  assert.deepEqual(f.memoryTrouble, { level: "warn", swapUsedGB: 6.4, heaviestApps: [{ name: "LINE", gb: 1.7 }, { name: "A", gb: 1 }, { name: "B", gb: 1 }] });
  assert.ok(!JSON.stringify(f).includes("/Applications"));
  assert.strictEqual(AI.buildFacts({ sys: { mem: { pct: 70 } } }).memoryTrouble, undefined);
});
