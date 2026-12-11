// 再起動・クラッシュ・まとめて閉じたとき、止まった Claude の会話を見つけて、まとめて復元できるようにする。
// - 「閉じた Claude の会話」のうち、短い時間(90秒以内)に、2つ以上が、続けて閉じられたものを、1つの「出来事」として束ねる
// - すでに開いている会話(同じ sessionId)は、除く。閉じて48時間より古いものも、除く
// - 外へは何も送らない。見つけるだけで、開くのは、ユーザーが押したとき

const SID = /^[0-9a-f-]{36}$/;
const GAP = 90 * 1000;                 // 同じ出来事とみなす、閉じた時刻の間隔
const MAX_AGE = 48 * 3600 * 1000;      // 古すぎるものは、出さない
const NEAR_BOOT = 10 * 60 * 1000;      // Mac の起動時刻の前後10分に閉じたものは、「再起動のころ」とみなす

function groups(closed, open, bootMs, nowMs = Date.now()) {
  const opened = new Set((open || []).map((t) => t.sessionId).filter(Boolean));
  const best = new Map();              // sessionId ごとに、いちばん新しい記録だけ
  for (const t of closed || []) {
    if (t.kind !== "claude" || !SID.test(t.sessionId || "") || !t.closedAt || nowMs - t.closedAt > MAX_AGE || opened.has(t.sessionId)) continue;
    const b = best.get(t.sessionId); if (!b || t.closedAt > b.closedAt) best.set(t.sessionId, t);
  }
  const list = [...best.values()].sort((a, b) => a.closedAt - b.closedAt);
  const clusters = []; let cur = [];
  for (const t of list) {
    if (cur.length && t.closedAt - cur[cur.length - 1].closedAt > GAP) { clusters.push(cur); cur = []; }
    cur.push(t);
  }
  if (cur.length) clusters.push(cur);
  return clusters.filter((c) => c.length >= 2).map((c) => {
    const at = c[c.length - 1].closedAt;
    const near = bootMs && Math.abs(at - bootMs) <= NEAR_BOOT;
    return { id: String(at), at, reason: near ? "restart" : "batch", items: c.map((t) => ({ key: t.key, title: t.title, category: t.category, sessionId: t.sessionId, closedAt: t.closedAt })) };
  }).sort((a, b) => b.at - a.at).slice(0, 3);
}

// 復元してよいか(閉じていて、Claude の会話で、sessionId が正しく、まだ開いていない)
function restorable(t, open) {
  return !!t && !!t.closedAt && t.kind === "claude" && SID.test(t.sessionId || "") && !(open || []).some((o) => o.sessionId === t.sessionId);
}

module.exports = { groups, restorable, GAP, MAX_AGE, NEAR_BOOT };
