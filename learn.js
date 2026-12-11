// 手で動かした分類から、言葉を覚える。
// - タブを手で「HP制作」「アプリ制作」に移すと、そのタブの題名と最初の依頼文から、目立つ言葉を取り出して覚える
// - 次からは、覚えた言葉を含むタブに、少しだけ点数を足す(組み込みの言葉より、弱い)
// - 1つの言葉だけでは分類されない(MIN_SCORE が3点のため)。似たタブが、何度か同じ欄に移されたときに、効いてくる
// - 同じタブを何度移しても、点数は増えない(タブごとに、取り消して、入れ直す)
// - 保存先は ~/.terminal-hub/learned.json(この Mac の中だけ)。外部へは何も送らない

const fs = require("fs");
const os = require("os");
const path = require("path");

const FILE = path.join(os.homedir(), ".terminal-hub", "learned.json");
const MAX_TOKENS = 12;      // 1つのタブから覚える言葉の数
const MAX_WEIGHT = 2;       // 1つの言葉が、足せる点数の上限
const MAX_TABS = 300;       // 覚えておくタブの数(古いものから忘れる)

// 分類の役に立たない言葉(どのタブにも出る言葉)
const STOP = new Set([
  "claude", "code", "terminal", "ターミナル", "http", "https", "localhost", "www", "com", "the", "and", "for", "with", "this", "that",
  "npm", "node", "bash", "zsh", "login", "users", "usr", "bin", "src", "dev", "run", "build", "test", "index", "html", "css",
  "ください", "お願い", "ほしい", "したい", "ます", "です", "について", "作って", "作成", "確認", "実行", "今日", "今から",
]);

const norm = (s) => String(s || "").normalize("NFKC").toLowerCase();

// 英数字の語(3文字以上)、カタカナの連続(3文字以上)、漢字の連続(2文字以上)を取り出す。ひらがなは、使わない
function tokens(text) {
  const out = [];
  const seen = new Set();
  const re = /[a-z][a-z0-9-]{2,}|[ァ-ヶー]{3,}|[一-龠]{2,}/g;
  for (const m of norm(text).match(re) || []) {
    if (STOP.has(m) || seen.has(m)) continue;
    seen.add(m); out.push(m);
  }
  return out;
}

// 題名の言葉を先に、依頼文の言葉をあとに数える(題名のほうが、本人が付けた名前で、確か)
function pick(title, topic, skip) {
  const seen = new Set(), out = [];
  for (const w of [...tokens(title), ...tokens(String(topic || "").slice(0, 600))]) {
    if (seen.has(w) || (skip && skip(w))) continue;
    seen.add(w); out.push(w);
    if (out.length >= MAX_TOKENS) break;
  }
  return out;
}

function create(file = FILE) {
  let state = { tabs: {} };
  try { const o = JSON.parse(fs.readFileSync(file, "utf8")); if (o && typeof o.tabs === "object") state = o; } catch {}
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file + ".tmp", JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(file + ".tmp", file);
  };
  // 言葉ごとの票を、タブの記録から数え直す(取り消しを、単純で確実にするため)
  let votes = null;
  const tally = () => {
    votes = new Map();
    for (const rec of Object.values(state.tabs)) for (const w of rec.words) {
      const v = votes.get(w) || { hp: 0, app: 0 }; v[rec.cat]++; votes.set(w, v);
    }
  };
  return {
    // 手で分類したとき。cat が hp / app なら覚え直す。それ以外(その他・自動に戻す)なら、そのタブの分は、忘れる
    learn(id, cat, title, topic, skip) {
      if (!id) return;
      if (cat === "hp" || cat === "app") {
        const words = pick(title, topic, skip);
        if (!words.length) { delete state.tabs[id]; }
        else state.tabs[id] = { cat, words, at: Date.now() };
      } else delete state.tabs[id];
      const ids = Object.keys(state.tabs);
      if (ids.length > MAX_TABS) for (const k of ids.sort((a, b) => state.tabs[a].at - state.tabs[b].at).slice(0, ids.length - MAX_TABS)) delete state.tabs[k];
      votes = null; save();
    },
    // 与えられた文章に含まれる、覚えた言葉から、{ hp, app, words } を返す(各語の点数は、差し引きの票で、上限つき)
    score(title, topic) {
      if (!votes) tally();
      const r = { hp: 0, app: 0, words: [] };
      for (const w of pick(title, topic)) {
        const v = votes.get(w); if (!v) continue;
        const net = v.hp - v.app; if (!net) continue;
        const n = Math.min(Math.abs(net), MAX_WEIGHT);
        if (net > 0) r.hp += n; else r.app += n;
        r.words.push([w, net > 0 ? "hp" : "app", n]);
      }
      return r;
    },
    count: () => Object.keys(state.tabs).length,
    forget: (id) => { if (state.tabs[id]) { delete state.tabs[id]; votes = null; save(); } },
  };
}

module.exports = { create, tokens, pick, FILE };
