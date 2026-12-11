// バッテリーの「予測持続時間」。macOS の見積もり(pmset の remaining)が出ないとき(電源を抜いた直後など)や、
// 0:00 のときに、最近の減り方(%の変化)から、残り時間を自分で予測する。
// - 放電中だけ。充電・電源につながっているとき・%が増えたときは、記録を作り直す
// - 8分以上、2ポイント以上減ったときだけ予測する(少ないデータで、あてずっぽうを出さない)
// - 記録はメモリの中だけ(外へは出さない)

const WINDOW = 30 * 60 * 1000;     // 直近30分の減り方で、予測する
const MIN_SPAN = 8 * 60 * 1000;
const MIN_DROP = 2;
const MAX_MIN = 48 * 60;           // 48時間を超える予測は出さない
const STEP = 20 * 1000;            // 記録は、20秒に1回まで

function create() {
  let samples = [];
  return {
    // b: { pct, charging, ac }。戻り値: 予測の残り分(出せないときは 0)
    track(b, now = Date.now()) {
      if (!b || typeof b.pct !== "number") return 0;
      if (b.charging || b.ac) { samples = []; return 0; }
      const last = samples[samples.length - 1];
      if (last && b.pct > last.pct) samples = [];                         // %が増えた: 充電したあと。作り直す
      const l2 = samples[samples.length - 1];
      if (!l2 || now - l2.t >= STEP) samples.push({ t: now, pct: b.pct });
      samples = samples.filter((s) => now - s.t <= 60 * 60 * 1000);
      const recent = samples.filter((s) => now - s.t <= WINDOW);
      if (recent.length < 2) return 0;
      const first = recent[0], end = recent[recent.length - 1];
      const span = end.t - first.t, drop = first.pct - end.pct;
      if (span < MIN_SPAN || drop < MIN_DROP) return 0;
      const mins = Math.round(end.pct / (drop / (span / 60000)));
      return mins > 0 && mins <= MAX_MIN ? mins : 0;
    },
    reset() { samples = []; },
  };
}

module.exports = { create, WINDOW, MIN_SPAN, MIN_DROP };
