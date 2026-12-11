// 止まった会話を見つける部分の試験(純粋な関数なので、何も開かない)
const test = require("node:test");
const assert = require("node:assert");
const { groups, restorable } = require("../recover");
const now = Date.parse("2026-12-11T11:00:00+09:00");
const at = (hhmmss) => Date.parse(`2026-12-11T${hhmmss}+09:00`);
const sid = (n) => `${String(n).padStart(8, "0")}-aaaa-bbbb-cccc-dddddddddddd`;
const C = (n, title, closedAt, over = {}) => ({ key: "k" + n, kind: "claude", sessionId: sid(n), title, category: "hp", closedAt, ...over });
const boot = at("10:37:26");

test("近い時刻に、2つ以上が閉じられたら、1つの出来事になる。Mac の起動の前後なら「再起動」", () => {
  const g = groups([C(1, "A", at("10:36:05")), C(2, "B", at("10:36:07")), C(3, "C", at("10:36:09"))], [], boot, now);
  assert.strictEqual(g.length, 1); assert.strictEqual(g[0].items.length, 3); assert.strictEqual(g[0].reason, "restart");
});
test("起動と関係ない時刻なら「まとめて閉じた」", () => {
  const g = groups([C(1, "A", at("08:00:00")), C(2, "B", at("08:00:20"))], [], boot, now);
  assert.strictEqual(g[0].reason, "batch");
});
test("1つだけ閉じたものは、出来事にならない(ふつうに閉じただけ)", () => {
  assert.deepStrictEqual(groups([C(1, "A", at("10:00:00"))], [], boot, now), []);
});
test("間隔が90秒より空くと、別の出来事。新しい順", () => {
  const g = groups([C(1, "A", at("09:00:00")), C(2, "B", at("09:00:30")), C(3, "C", at("10:00:00")), C(4, "D", at("10:00:10"))], [], boot, now);
  assert.strictEqual(g.length, 2); assert.deepStrictEqual(g[0].items.map((x) => x.title), ["C", "D"]);
});
test("すでに開いている会話は、除く。除いて1つになったら、出来事ではなくなる", () => {
  const open = [{ sessionId: sid(2) }];
  assert.deepStrictEqual(groups([C(1, "A", at("10:36:05")), C(2, "B", at("10:36:07"))], open, boot, now), []);
});
test("48時間より古いもの・Claude 以外・sessionId が不正なものは、除く", () => {
  const old = now - 49 * 3600 * 1000;
  const g = groups([C(1, "A", old), C(2, "B", old + 1000), C(3, "shell", at("10:36:00"), { kind: "shell" }), C(4, "bad", at("10:36:01"), { sessionId: "x; rm -rf /" })], [], boot, now);
  assert.deepStrictEqual(g, []);
});
test("同じ会話の記録が2つあっても、1つに数える(新しいほう)", () => {
  const g = groups([C(1, "A-old", at("10:30:00")), C(1, "A", at("10:36:05"), { key: "k1b" }), C(2, "B", at("10:36:07"))], [], boot, now);
  assert.strictEqual(g[0].items.length, 2); assert.ok(g[0].items.some((x) => x.key === "k1b"));
});
test("復元してよいか: 閉じた・Claude・正しい sessionId・まだ開いていない、のときだけ", () => {
  const t = C(1, "A", at("10:00:00"));
  assert.ok(restorable(t, []));
  assert.ok(!restorable(t, [{ sessionId: sid(1) }]));
  assert.ok(!restorable({ ...t, closedAt: null }, []));
  assert.ok(!restorable({ ...t, kind: "shell" }, []));
  assert.ok(!restorable({ ...t, sessionId: "../../etc" }, []));
  assert.ok(!restorable(undefined, []));
});
