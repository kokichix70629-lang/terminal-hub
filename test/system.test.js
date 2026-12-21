// Mac の状態を読む部分の試験。実際のコマンドの出力の例を渡して、解析だけを確かめる(本物のコマンドは動かさない)
const test = require("node:test");
const assert = require("node:assert");
const s = require("../system");

test("vm_stat: 使用中 = アクティブ + 固定 + 圧縮。ページの大きさを読む", () => {
  const t = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 3566.\nPages active: 77502.\nPages wired down: 126692.\nPages occupied by compressor: 30000.\n";
  const r = s.parseVmStat(t, 8589934592);
  assert.strictEqual(r.used, (77502 + 126692 + 30000) * 16384);
  assert.strictEqual(r.pct, Math.round((r.used / 8589934592) * 100));
  assert.strictEqual(s.parseVmStat("", 0).pct, 0);                       // 読めないときも、落ちない
  assert.strictEqual(s.parseVmStat(t, 1000).pct, 100);                    // 100% を超えない
});

test("pmset: バッテリーの残り・充電中か・残り時間", () => {
  const a = s.parsePmset("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t33%; discharging; 3:28 remaining present: true");
  assert.deepStrictEqual([a.pct, a.charging, a.remaining, a.ac], [33, false, "3:28", false]);
  const b = s.parsePmset("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t80%; charging; 1:10 remaining present: true");
  assert.deepStrictEqual([b.pct, b.charging, b.ac], [80, true, true]);
  const c = s.parsePmset("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged; 0:00 remaining present: true");
  assert.strictEqual(c.charging, true);
  assert.strictEqual(s.parsePmset("Now drawing from 'AC Power'\n"), null);  // バッテリーのない Mac
});

test("df: 合計・使用・空き・使用率", () => {
  const r = s.parseDf("Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted on\n/dev/disk3s5   482797652 199027316 233659528    46% 1729668 2336595280    0%   /System/Volumes/Data");
  assert.strictEqual(r.total, 482797652 * 1024); assert.strictEqual(r.avail, 233659528 * 1024); assert.strictEqual(r.pct, 41);
  assert.strictEqual(s.parseDf(""), null);
});

test("lsof: 待ち受けを読み、開発中のサーバーだけを残す(OS の常駐・Claude 本体・1024 未満は除く)", () => {
  const t = "p621\ncControlCenter\nf9\nn*:7000\np629\ncrapportd\nn*:63365\np5810\ncclaude\nn127.0.0.1:52783\np7607\ncnode\nn127.0.0.1:4777\np99\nc2.1.339\nn127.0.0.1:49741\np50\ncnode\nn*:80\np51\ncPython\nn*:8000\nn*:8000\n";
  const l = s.parseLsofListen(t);
  assert.strictEqual(l.length, 8);
  const d = s.devServers(l);
  assert.deepStrictEqual(d.map((x) => x.port), [4777, 8000]);              // 同じポートの重複は、1つ
  assert.deepStrictEqual(d.map((x) => x.cmd), ["node", "Python"]);
});

test("lsof: 外のマシンに向けて開いているもの(IPv6 の全体など)は、拾わない", () => {
  const d = s.devServers(s.parseLsofListen("p1\ncnode\nn192.168.1.5:3000\np2\ncnode\nn[::1]:3001\n"));
  assert.deepStrictEqual(d.map((x) => x.port), [3001]);
});

test("git status: ブランチ・先行・変更の数", () => {
  const g = s.parseGitStatus("## main...origin/main [ahead 2, behind 1]\n M a.js\n?? b.js\n");
  assert.deepStrictEqual([g.branch, g.ahead, g.behind, g.changed, g.hasRemote], ["main", 2, 1, 2, true]);
  const h = s.parseGitStatus("## main\n");
  assert.deepStrictEqual([h.branch, h.changed, h.hasRemote], ["main", 0, false]);
  assert.strictEqual(s.parseGitStatus("## No commits yet on dev\n").branch, "dev");
  assert.strictEqual(s.parseGitStatus("").branch, "?");
});

test("launchctl list: 動いている・止まっている・失敗", () => {
  const m = s.parseLaunchctlList("PID\tStatus\tLabel\n123\t0\tcom.a\n-\t0\tcom.b\n-\t78\tcom.c\n");
  assert.strictEqual(m.get("com.a").pid, 123); assert.strictEqual(m.get("com.b").pid, 0); assert.strictEqual(m.get("com.c").status, 78);
});

test("snapshot: 返す内容に、ユーザー名・ホスト名・IP が入らない", async () => {
  const r = await s.snapshot([]);
  const text = JSON.stringify(r);
  assert.ok(!text.includes(require("os").hostname()), "ホスト名が入っている");
  assert.ok(!text.includes(require("os").userInfo().username), "ユーザー名が入っている");
  assert.ok(r.cpu.pct >= 0 && r.cpu.pct <= 100);
  assert.ok(r.mem.total > 0);
});

test("バッテリー: 放電・充電・見積もりなし・満充電・電源のみ、の5つの状態を読み分ける(画面の「持続時間」の元)", () => {
  const { parsePmset } = require("../system");
  const row = (src, tail) => `Now drawing from '${src}'\n -InternalBattery-0 (id=1)\t${tail} present: true`;
  assert.deepStrictEqual(parsePmset(row("Battery Power", "20%; discharging; 2:00 remaining")), { pct: 20, charging: false, state: "discharging", remaining: "2:00", ac: false });
  const ch = parsePmset(row("AC Power", "45%; charging; 1:05 remaining")); assert.ok(ch.charging && ch.remaining === "1:05" && ch.ac);
  const ne = parsePmset(row("Battery Power", "60%; discharging; (no estimate)")); assert.ok(!ne.charging && ne.remaining === "" && !ne.ac);
  const full = parsePmset(row("AC Power", "100%; charged; 0:00 remaining")); assert.ok(full.state === "charged" && full.charging);
  const acOnly = parsePmset(row("AC Power", "80%; AC attached; not charging")); assert.ok(!acOnly.charging && acOnly.ac && acOnly.remaining === "");
});

// ---- Outlook の未読(Dock のバッジの数字だけ) ----
test("parseBadge: バッジの数字だけを読む。数字でない印・動いていないときは、件数にしない", () => {
  const { parseBadge } = require("../system");
  const L = (v) => `"StatusLabel"={ "label"="${v}" }`;
  assert.deepEqual(parseBadge(L("12")), { running: true, unread: 12, more: false });
  assert.deepEqual(parseBadge(L("")), { running: true, unread: 0, more: false });
  assert.deepEqual(parseBadge(L("1,234")), { running: true, unread: 1234, more: false });
  assert.deepEqual(parseBadge(L("99+")), { running: true, unread: 99, more: true });
  assert.deepEqual(parseBadge(L("１２")), { running: true, unread: 12, more: false }, "全角の数字も読む");
  for (const bad of [L("•"), L("12; rm -rf"), L("abc"), L("1234567")]) assert.deepEqual(parseBadge(bad), { running: true, unread: null, more: false }, bad);
  for (const off of ['"StatusLabel"=NULL', "", null, undefined]) assert.deepEqual(parseBadge(off), { running: false, unread: null, more: false });
});
