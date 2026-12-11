// タブの自動分類: 題名と「最初の依頼文」から、HP制作 / アプリ制作 / その他 を推測する。
// - 作業フォルダは使わない(同じフォルダで、いろいろな作業をするため)
// - 自信がないときは「その他」にする(無理に分けない)
// - 理由(どの言葉に反応したか)を返す。画面に出して、本人が判断・訂正できるようにする
// - 外部へは何も送らない。キーワードの一致だけで決める(AI は使わない)

// [キーワード, 重み]。英数字だけの短い語は、単語の切れ目でだけ一致させる(例: "hp" が "http" に反応しない)
const HP = [
  ["ホームページ", 3], ["ランディングページ", 3], ["ランディング", 3], ["lp", 3], ["homepage", 3], ["landing", 3],
  ["webサイト", 3], ["ウェブサイト", 3], ["公式サイト", 3], ["コーポレートサイト", 3],
  ["hp", 2], ["サイト", 2], ["webページ", 2], ["ウェブページ", 2], ["トップページ", 2], ["ヒーロー", 2], ["フッター", 2], ["レイアウト", 2], ["デザイン", 2],
  ["ページ", 1], ["css", 1], ["html", 1], ["tailwind", 1], ["framer-motion", 1], ["アニメーション", 1], ["lp制作", 1],
];
const APP = [
  ["アプリ", 3], ["デーモン", 3], ["管理ツール", 3], ["app", 3],
  ["管理画面", 2], ["ダッシュボード", 2], ["api", 2], ["サーバー", 2], ["サーバ", 2], ["cli", 2], ["バックエンド", 2], ["データベース", 2],
  ["tauri", 2], ["rust", 2], ["swift", 2], ["swiftui", 2], ["electron", 2], ["expo", 2], ["react native", 2], ["flutter", 2],
  ["スクリプト", 2], ["ボット", 2], ["bot", 2], ["拡張機能", 2],
  ["ツール", 1], ["コマンド", 1], ["db", 1], ["python", 1], ["自動化", 1],
];

const norm = (s) => String(s || "").normalize("NFKC").toLowerCase();
const isAscii = (w) => /^[a-z0-9 -]+$/.test(w);
const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const make = (list) => list.map(([w, n]) => { const src = isAscii(w) ? `(?<![a-z0-9])${esc(w)}(?![a-z0-9])` : esc(w); return { w, n, re: new RegExp(src), g: new RegExp(src, "g") }; });
const HPR = make(HP), APPR = make(APP);

// 同じ言葉は、1つの欄につき1回だけ数える(同じ言葉の繰り返しで、点数が膨らまないように)。
// 重なる言葉(「ホームページ」と「ページ」など)は、長い方だけを数える: 長い言葉から先に調べ、一致した部分は消す。
const byLen = (rules) => [...rules].sort((a, b) => b.w.length - a.w.length);
function score(rules, fields) {
  let total = 0; const hits = new Map();
  const ordered = byLen(rules);
  for (const f of fields) {
    let rest = f; if (!rest) continue;
    for (const r of ordered) {
      if (!r.re.test(rest)) continue;
      total += r.n; hits.set(r.w, (hits.get(r.w) || 0) + r.n);
      rest = rest.replace(r.g, " ");
    }
  }
  const words = [...hits.entries()].sort((a, b) => b[1] - a[1]).map(([w]) => w).slice(0, 3);
  return { total, words };
}

const MIN_SCORE = 3;   // これ以上の点数がないと、分類しない
const MIN_MARGIN = 2;  // もう一方との差が、これ以上ないと、分類しない(迷うときは「その他」)

// learned: 手で動かした分類から覚えた言葉の点数(learn.js の score の結果)。なくてもよい
function classify({ title, topic } = {}, learned) {
  const fields = [norm(title), norm(topic).slice(0, 600)];
  const hp = score(HPR, fields), app = score(APPR, fields);
  if (learned) { hp.total += learned.hp || 0; app.total += learned.app || 0; }
  const [best, other, cat] = hp.total >= app.total ? [hp, app, "hp"] : [app, hp, "app"];
  if (best.total < MIN_SCORE || best.total - other.total < MIN_MARGIN) return { cat: "other", why: "", hp: hp.total, app: app.total };
  // 理由に出す言葉: 組み込みの言葉を先に、覚えた言葉をあとに(合わせて3つまで)
  const mine = learned ? learned.words.filter(([, c]) => c === cat).map(([w]) => w) : [];
  const shown = [...best.words, ...mine].slice(0, 3);
  const usedLearned = mine.some((w) => shown.includes(w));
  return { cat, why: shown.map((w) => `「${w}」`).join("") + "を含むため" + (usedLearned ? "(手で動かした分類から学習)" : ""), hp: hp.total, app: app.total };
}

// 組み込みの言葉に、すでに入っているか(学習で、二重に数えないため)
const isBuiltin = (w) => HPR.some((r) => r.re.test(w)) || APPR.some((r) => r.re.test(w));

module.exports = { classify, isBuiltin, MIN_SCORE, MIN_MARGIN };
