// 隔離した HOME に、試験用のタブを置いて、分類の優先順位・固定・自動に戻す、を確かめる。
// (本物の ~/.terminal-hub には、触れない)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "th-test-"));
process.env.HOME = home;
fs.mkdirSync(path.join(home, ".terminal-hub"), { recursive: true });
const now = Date.now();
const T = (key, sid, title, topic = "") => ({ key, kind: sid ? "claude" : "shell", sessionId: sid || null, cwd: home, title, topic, lastPrompt: "", status: "idle", firstSeen: now, lastSeen: now, closedAt: null, tools: {} });
fs.writeFileSync(path.join(home, ".terminal-hub", "tabs.json"), JSON.stringify({
  "t1:1": T("t1:1", "s1", "香水ホームページ"),
  "t2:2": T("t2:2", null, "ターミナル"),
  "t3:3": T("t3:3", "s3", "ターミナル管理アプリ"),                 // 手で HP制作 に決めてある(自動なら アプリ制作)
  "t4:4": T("t4:4", "s4", "ツール作成", "管理ツールアプリを作りたい"),
  "t5:5": T("t5:5", "s5", "商談資料", "商談資料を作成改良します。必要なツールのログイン"),
}));
fs.writeFileSync(path.join(home, ".terminal-hub", "aliases.json"), JSON.stringify({ "cat:sid:s3": "hp" }));
const tabs = require("../tabs");
const by = (k) => tabs.view().open.find((t) => t.key === k);

test("自動で分類される(理由つき)", () => {
  assert.strictEqual(by("t1:1").category, "hp");
  assert.strictEqual(by("t1:1").catAuto, true);
  assert.ok(by("t1:1").catWhy.includes("ホームページ"));
  assert.strictEqual(by("t4:4").category, "app");
});
test("迷うものは、その他のまま(自動の印も付かない)", () => {
  for (const k of ["t2:2", "t5:5"]) { assert.strictEqual(by(k).category, "other"); assert.strictEqual(by(k).catAuto, false); assert.strictEqual(by(k).catWhy, ""); }
});
test("手で決めた分類は、自動より優先される", () => {
  assert.strictEqual(by("t3:3").category, "hp");
  assert.strictEqual(by("t3:3").catAuto, false);
});
test("手で「その他」にしたものは、自動で戻されない", () => {
  assert.ok(tabs.setCategory("t4:4", "other"));
  assert.strictEqual(by("t4:4").category, "other");
  assert.strictEqual(by("t4:4").catAuto, false);
  tabs._autoOf(tabs.get("t4:4"), true);
  assert.strictEqual(by("t4:4").category, "other", "自動の判断を保存しても、手で決めたものが優先");
});
test("「自動に戻す」で、あらためて自動の分類になる", () => {
  assert.ok(tabs.setCategory("t4:4", "auto"));
  assert.strictEqual(by("t4:4").category, "app");
  assert.strictEqual(by("t4:4").catAuto, true);
});
test("自動の分類は固定される(題名が変わっても動かない)", () => {
  tabs._autoOf(tabs.get("t1:1"), true);
  tabs.get("t1:1").title = "別の名前に変わった";
  assert.strictEqual(by("t1:1").category, "hp");
  assert.ok(by("t1:1").catWhy.includes("ホームページ"));
  assert.ok(JSON.parse(fs.readFileSync(path.join(home, ".terminal-hub", "aliases.json"), "utf8"))["auto:sid:s1"].startsWith("hp:"));
});
test("不正な分類は、受け付けない", () => {
  assert.strictEqual(tabs.setCategory("t1:1", "zzz"), false);
  assert.strictEqual(tabs.setCategory("nope", "hp"), false);
  assert.strictEqual(by("t1:1").category, "hp");
});
test("手で移すと、手の選択が優先され、自動の印は消える", () => {
  assert.ok(tabs.setCategory("t1:1", "app"));
  assert.strictEqual(by("t1:1").category, "app"); assert.strictEqual(by("t1:1").catAuto, false);
});
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
