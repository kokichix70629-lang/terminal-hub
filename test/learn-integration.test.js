// 手で動かした分類が、tabs.js の自動分類に反映される流れの試験(隔離した HOME。本物には触れない)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "th-int-"));
process.env.HOME = home;
fs.mkdirSync(path.join(home, ".terminal-hub"), { recursive: true });
const now = Date.now();
const T = (key, sid, title, topic = "") => ({ key, kind: "claude", sessionId: sid, cwd: home, title, rawTitle: title, topic, lastPrompt: "", status: "idle", firstSeen: now, lastSeen: now, closedAt: null, tools: {} });
fs.writeFileSync(path.join(home, ".terminal-hub", "tabs.json"), JSON.stringify({
  "a:1": T("a:1", "s1", "香水ブランド 世界観", "香水ブランドの世界観を整理する"),   // 手で HP制作 に移す
  "b:2": T("b:2", "s2", "香水ブランド 世界観 相談", ""),                          // 似たタブ(新しい)
  "c:3": T("c:3", "s3", "香水の相談", ""),                                       // 1語だけ似ている
  "d:4": T("d:4", "s4", "経理メモ", "月次の経理"),                                // 無関係
}));
const tabs = require("../tabs");
const by = (k) => tabs.view().open.find((t) => t.key === k);

test("覚える前は、どれも「その他」", () => {
  for (const k of ["a:1", "b:2", "c:3", "d:4"]) assert.strictEqual(by(k).category, "other");
});
test("手で HP制作 に移すと、似たタブが、自動で HP制作 に入る(理由に「学習」と出る)", () => {
  assert.ok(tabs.setCategory("a:1", "hp"));
  assert.strictEqual(by("a:1").catManual, true);
  assert.strictEqual(by("b:2").category, "hp");
  assert.strictEqual(by("b:2").catAuto, true);
  assert.ok(by("b:2").catWhy.includes("学習"), by("b:2").catWhy);
});
test("1語だけ似たタブと、無関係なタブは、動かない", () => {
  assert.strictEqual(by("c:3").category, "other");
  assert.strictEqual(by("d:4").category, "other");
});
test("「自動に戻す」と、覚えた分は忘れる(新しい判断では、似たタブは動かない)", () => {
  fs.writeFileSync(path.join(home, ".terminal-hub", "aliases.json"), JSON.stringify({}));   // 固定された自動分類を、消す
  assert.ok(tabs.setCategory("a:1", "auto"));
  const fresh = tabs._autoOf({ key: "b:2", sessionId: "s2", title: "香水ブランド 世界観 相談", topic: "" }, false);
  assert.strictEqual(fresh.cat, "other");
});
test("学習の記録は、この Mac の中の隔離した場所にだけ、自分だけが読める形で書かれる", () => {
  tabs.setCategory("a:1", "hp");
  const f = path.join(home, ".terminal-hub", "learned.json");
  assert.ok(fs.existsSync(f));
  assert.strictEqual((fs.statSync(f).mode & 0o777).toString(8), "600");
});
