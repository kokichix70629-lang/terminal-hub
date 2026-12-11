// 予測持続時間の試験(時刻を渡して、純粋に計算する)
const test = require("node:test");
const assert = require("node:assert");
const { create, MIN_SPAN } = require("../battery");
const M = 60000, T = 1_000_000_000_000;
const dis = (pct) => ({ pct, charging: false, ac: false });

test("10分で2%減ったら、残り20%は、約100分と予測する", () => {
  const b = create();
  b.track(dis(22), T); b.track(dis(22), T + 5 * M);
  assert.strictEqual(b.track(dis(20), T + 10 * M), 100);
});
test("データが少ない間(8分未満)や、減りが小さい間(2ポイント未満)は、予測しない", () => {
  const b = create();
  b.track(dis(50), T); assert.strictEqual(b.track(dis(49), T + MIN_SPAN - 1000), 0);
  const c = create(); c.track(dis(50), T); assert.strictEqual(c.track(dis(49), T + 20 * M), 0, "1ポイントでは出さない");
});
test("充電・電源につながっているときは、予測しない。記録も作り直す", () => {
  const b = create();
  b.track(dis(30), T); b.track(dis(28), T + 10 * M);
  assert.strictEqual(b.track({ pct: 28, charging: true, ac: true }, T + 11 * M), 0);
  assert.strictEqual(b.track(dis(27), T + 12 * M), 0, "作り直したので、また、たまるまで出さない");
});
test("%が増えたら(充電したあと)、記録を作り直す", () => {
  const b = create();
  b.track(dis(20), T); b.track(dis(18), T + 10 * M);
  assert.strictEqual(b.track(dis(60), T + 11 * M), 0);
});
test("変なものを渡しても、壊れない", () => {
  const b = create();
  assert.strictEqual(b.track(null), 0); assert.strictEqual(b.track({}), 0); assert.strictEqual(b.track({ pct: "x" }), 0);
});
test("ゆっくり減る場合(30分で2ポイント)でも、極端な値にならない: 88% ÷ (2ポイント / 29分) = 1276分", () => {
  const b = create();
  b.track(dis(90), T);
  assert.strictEqual(b.track(dis(88), T + 29 * M), 1276);
});
