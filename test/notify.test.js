// 通知の規則の試験。本物の通知は出さない(送る関数を、偽物に差し替える)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { create, MIN_BUSY, PER_MINUTE, lit } = require("../notify");
const mk = (name = "n") => { const sent = []; const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "th-n-")), name + ".json"); const n = create({ file, send: async (t, b) => { sent.push([t, b]); return true; } }); return { n, sent, file }; };
const tab = (status, key = "t1", title = "香水ホームページ", kind = "claude") => ({ key, title, kind, status });
let T = 1_000_000;

test("Claude: 15秒以上の作業が終わって、入力待ちになったら、1回だけ通知する", async () => {
  const { n, sent } = mk();
  await n.tick({ tabs: [tab("idle")] }, T);                              // 起動直後(すでに待機)
  await n.tick({ tabs: [tab("busy")] }, T + 1000);
  await n.tick({ tabs: [tab("busy")] }, T + 20000);
  const out = await n.tick({ tabs: [tab("idle")] }, T + 40000);
  assert.strictEqual(out.length, 1); assert.ok(sent[0][1].includes("香水ホームページ"));
  await n.tick({ tabs: [tab("idle")] }, T + 50000);
  assert.strictEqual(sent.length, 1, "待機のままでは、もう出ない");
});
test("Claude: すぐ終わる作業(15秒未満)では、通知しない", async () => {
  const { n, sent } = mk();
  await n.tick({ tabs: [tab("idle")] }, T); await n.tick({ tabs: [tab("busy")] }, T + 1000); await n.tick({ tabs: [tab("idle")] }, T + 1000 + MIN_BUSY - 1);
  assert.strictEqual(sent.length, 0);
});
test("Claude: ハブの起動時にすでに作業中だったものも、終わったら通知する(観測した時間で数える)", async () => {
  const { n, sent } = mk();
  await n.tick({ tabs: [tab("busy")] }, T);                              // 最初の回: 作業中を、観測し始める(この回は、通知しない)
  assert.strictEqual(sent.length, 0);
  await n.tick({ tabs: [tab("idle")] }, T + 30000);                      // 観測してから30秒で、終わった
  assert.strictEqual(sent.length, 1);
});
test("Claude: 最初の回に、すでに待機中のものは、通知しない", async () => {
  const { n, sent } = mk();
  await n.tick({ tabs: [tab("idle")] }, T); assert.strictEqual(sent.length, 0);
});
test("Claude 以外のタブ(ふつうのシェル)は、対象外", async () => {
  const { n, sent } = mk();
  await n.tick({ tabs: [tab("idle", "s", "zsh", "shell")] }, T); await n.tick({ tabs: [tab("busy", "s", "zsh", "shell")] }, T + 1000); await n.tick({ tabs: [tab("idle", "s", "zsh", "shell")] }, T + 60000);
  assert.strictEqual(sent.length, 0);
});
test("バッテリー: 20%以下で1回、10%以下でもう1回。充電すると、また出せる", async () => {
  const { n, sent } = mk();
  const b = (pct, extra = {}) => ({ battery: { pct, charging: false, ac: false, ...extra }, tabs: [] });
  await n.tick(b(50), T); await n.tick(b(21), T + 1); assert.strictEqual(sent.length, 0);
  await n.tick(b(20), T + 2); assert.strictEqual(sent.length, 1);
  await n.tick(b(19), T + 3); assert.strictEqual(sent.length, 1, "20%台では、くり返さない");
  await n.tick(b(10), T + 4); assert.strictEqual(sent.length, 2, "10%で、もう1回");
  await n.tick(b(9), T + 5); assert.strictEqual(sent.length, 2);
  await n.tick(b(40, { charging: true }), T + 6);                        // 充電した
  await n.tick(b(18), T + 70000); assert.strictEqual(sent.length, 3, "充電のあとは、また出せる");
});
test("バッテリー: 電源につながっているときは、出さない", async () => {
  const { n, sent } = mk();
  await n.tick({ battery: { pct: 5, charging: false, ac: true }, tabs: [] }, T); assert.strictEqual(sent.length, 0);
});
test("ディスク: 90%以上で、1日に1回だけ", async () => {
  const { n, sent } = mk(); const d = { disk: { pct: 93, avail: 3e10 }, tabs: [] };
  await n.tick(d, T); await n.tick(d, T + 1000); assert.strictEqual(sent.length, 1);
  await n.tick(d, T + 25 * 3600 * 1000); assert.strictEqual(sent.length, 2, "翌日は、また出る");
});
test("サーバーが止まったら、通知する", async () => {
  const { n, sent } = mk();
  await n.tick({ tabs: [], serverEvents: [{ type: "down", server: { port: 3000, name: "my-site" } }] }, T);
  assert.strictEqual(sent.length, 1); assert.ok(sent[0][1].includes(":3000") && sent[0][1].includes("my-site"));
});
test("再起動のあとの復元: 起動直後でも1回出す。同じものは、ハブを再起動しても、もう出さない", async () => {
  const { n, sent, file } = mk();
  await n.tick({ tabs: [], restartItems: [{ id: "claude:1", body: "5件を復元できます" }] }, T);
  assert.strictEqual(sent.length, 1);
  await n.tick({ tabs: [], restartItems: [{ id: "claude:1", body: "5件を復元できます" }] }, T + 5000); assert.strictEqual(sent.length, 1);
  const again = create({ file, send: async (t, b) => { sent.push([t, b]); } });
  await again.tick({ tabs: [], restartItems: [{ id: "claude:1", body: "x" }] }, T + 9000); assert.strictEqual(sent.length, 1, "作り直しても、覚えている");
});
test("種類ごとに、オフにできる。設定は、保存される(自分だけが読める形)", async () => {
  const { n, sent, file } = mk();
  n.setConfig({ battery: false });
  await n.tick({ battery: { pct: 5, charging: false, ac: false }, tabs: [] }, T); assert.strictEqual(sent.length, 0);
  assert.strictEqual(create({ file }).config().battery, false);
  assert.strictEqual((fs.statSync(file).mode & 0o777).toString(8), "600");
  n.setConfig({ battery: "yes", nothing: true }); assert.strictEqual(n.config().battery, false, "真偽以外・未知の項目は、受け付けない");
});
test("1分に出せる数に、上限がある(通知の連発を防ぐ)", async () => {
  const { n, sent } = mk();
  const ev = Array.from({ length: 20 }, (_, i) => ({ type: "down", server: { port: 3000 + i, name: "s" + i } }));
  await n.tick({ tabs: [], serverEvents: ev }, T); assert.strictEqual(sent.length, PER_MINUTE);
});
test("AppleScript の文字列: 引用符・バックスラッシュ・改行で、命令が壊れない", () => {
  assert.strictEqual(lit('a"b\\c'), '"a\\"b\\\\c"');
  const { clean } = require("../notify"); assert.strictEqual(clean('x\n"y"\u0000z', 20), 'x "y" z');
});
