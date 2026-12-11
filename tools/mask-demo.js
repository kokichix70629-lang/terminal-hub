#!/usr/bin/env node
// 伏せ字の見本: 「作り物の鍵・メールなど」が、どう伏せられるかを、一覧で見る。何も送らない・何も保存しない。
//   node tools/mask-demo.js
// 見本は、実行時に文字をつないで作る(ソースに、本物らしい鍵を、置かないため)。すべて作り物。
const { maskText } = require("../reportmask");
const j = (...p) => p.join("");
const rows = [
  ["Anthropic のキー", j("API_KEY=sk-", "ant-api03-FAKE0123456789abcdefXYZ を設定")],
  ["GitHub のトークン", j("push した gh", "p_FAKE1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6")],
  ["AWS のキー", j("AK", "IA", "FAKEFAKEFAKE1234")],
  ["Bearer トークン", "curl -H 'Authorization: Bearer FAKEabc123DEF456ghi'"],
  ["JWT", j("ey", "JhbGciOiJIUzI1NiJ9.", "ey", "JzdWIiOiJGQUtFIn0.FAKEsig123456")],
  ["パスワード(日本語)", "パスワード: FAKEhunter2 でログイン"],
  ["名前=値", 'DB_PASSWORD="fake pass phrase" で起動'],
  ["メールアドレス", "連絡は fake.taro+dev@example.co.jp まで"],
  ["電話番号", "電話 090-0000-0000 まで"],
  ["URL の認証情報", "git clone https://fakeuser:FAKEpa55@git.example.com/r.git"],
  ["URL の ? 以降", "https://example.com/callback?code=FAKEcode123&state=xyz"],
  ["カレンダーの非公開アドレス", j("https://calendar.google.com/calendar/ical/fake%40gmail.com/priv", "ate-00000000000000000000000000000000/basic.ics")],
  ["長い英数字", "key Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZjEyMzQ1Ng を使う"],
  ["ホームのパス", "/Users/someone/work/app/index.js を直した"],
  ["(普通の文章)", "ホーム: 動いているサーバーとプロジェクトの見た目を整理"],
];
console.log("伏せ字の見本(すべて作り物)\n");
for (const [name, text] of rows) {
  const r = maskText(text, { home: "/Users/someone" });
  console.log(`■ ${name}`); console.log(`   前: ${text}`); console.log(`   後: ${r.text}\n`);
}
