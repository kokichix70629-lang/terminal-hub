// 手で動かした分類から、言葉を覚える仕組みの試験。本物の ~/.terminal-hub には、触れない。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "th-learn-"));
process.env.HOME = dir;
const { create, tokens } = require("../learn");
const { classify, isBuiltin } = require("../classify");
const mk = (name) => create(path.join(dir, name + ".json"));

test("言葉の取り出し: 英数字3文字以上・カタカナ3文字以上・漢字2文字以上。ひらがなと、どこにでも出る言葉は使わない", () => {
  assert.deepStrictEqual(tokens("香水ブランド Hakoniwa studio を作って"), ["香水", "ブランド", "hakoniwa", "studio"]);
  assert.deepStrictEqual(tokens("claude terminal http localhost ターミナル"), []);
  assert.deepStrictEqual(tokens("ab あいう 田"), []);
});

test("覚える前は、点数が付かない", () => {
  const l = mk("a"); const s = l.score("香水ブランド制作", "");
  assert.strictEqual(s.hp + s.app, 0);
});

test("HP制作に移した言葉は、似たタブに点数を足す。1語だけでは分類されない", () => {
  const l = mk("b");
  l.learn("s1", "hp", "香水ブランド 世界観", "", isBuiltin);
  const one = l.score("香水の相談", "");           // 「香水」だけ
  assert.strictEqual(one.hp, 1);
  assert.strictEqual(classify({ title: "香水の相談" }, one).cat, "other");   // 1点では、足りない(3点必要)
  const three = l.score("香水ブランド 世界観の相談", "");
  assert.strictEqual(three.hp, 3);
  const r = classify({ title: "香水ブランド 世界観の相談" }, three);
  assert.strictEqual(r.cat, "hp");
  assert.ok(r.why.includes("学習"));
});

test("組み込みの言葉は、覚えない(二重に数えない)", () => {
  const l = mk("c");
  l.learn("s1", "hp", "ホームページ 香水", "", isBuiltin);
  assert.strictEqual(l.score("ホームページ", "").hp, 0);
  assert.strictEqual(l.score("香水", "").hp, 1);
});

test("同じタブを何度移しても、点数は増えない。別の欄に移し直せば、票は移る", () => {
  const l = mk("d");
  for (let i = 0; i < 5; i++) l.learn("s1", "hp", "香水ブランド", "", isBuiltin);
  assert.strictEqual(l.score("香水", "").hp, 1);
  l.learn("s1", "app", "香水ブランド", "", isBuiltin);
  const s = l.score("香水", ""); assert.strictEqual(s.hp, 0); assert.strictEqual(s.app, 1);
});

test("HPとアプリで、票が割れた言葉は、差し引きになる。1語の点数の上限は2", () => {
  const l = mk("e");
  l.learn("s1", "hp", "香水", "", isBuiltin); l.learn("s2", "app", "香水", "", isBuiltin);
  const s = l.score("香水", ""); assert.strictEqual(s.hp + s.app, 0);
  for (const id of ["s3", "s4", "s5"]) l.learn(id, "hp", "香水", "", isBuiltin);
  assert.strictEqual(l.score("香水", "").hp, 2);   // 票は +3 だが、上限で 2
});

test("「その他」「自動に戻す」で、そのタブの分は、忘れる", () => {
  const l = mk("f");
  l.learn("s1", "hp", "香水ブランド", "", isBuiltin);
  assert.strictEqual(l.count(), 1);
  l.learn("s1", "other", "香水ブランド", "", isBuiltin);
  assert.strictEqual(l.count(), 0);
  assert.strictEqual(l.score("香水ブランド", "").hp, 0);
});

test("保存して、読み直しても、覚えている。ファイルは自分だけが読める", () => {
  const f = path.join(dir, "g.json");
  create(f).learn("s1", "app", "請求書ツール", "", isBuiltin);
  assert.strictEqual(create(f).score("請求書の管理", "").app, 1);
  assert.strictEqual((fs.statSync(f).mode & 0o777).toString(8), "600");
});

test("覚えるタブは300まで。古いものから忘れる", () => {
  const l = mk("h");
  for (let i = 0; i < 305; i++) l.learn("s" + i, "hp", "ブランド" + String.fromCharCode(97 + (i % 26)) + "xyz", "", isBuiltin);
  assert.strictEqual(l.count(), 300);
});
