const test = require("node:test");
const assert = require("node:assert");
const { classify } = require("../classify");
const c = (title, topic = "") => classify({ title, topic });

test("HP制作: 題名や依頼文に、ホームページ系の言葉がある", () => {
  assert.strictEqual(c("香水ホームページ").cat, "hp");
  assert.strictEqual(c("", "香水販売店向けのかっこいいランディングページを作って。framer-motionでアニメーションをつけて").cat, "hp");
  assert.strictEqual(c("Hakoniwa Studio ホームページ").cat, "hp");
  assert.strictEqual(c("", "今香水のHP作ってるページと同じツールにログインして").cat, "hp");
  assert.strictEqual(c("LP を直す").cat, "hp");
  assert.strictEqual(c("", "コーポレートサイトのデザインを刷新したい").cat, "hp");
});

test("アプリ制作: 題名や依頼文に、アプリ・ツール開発系の言葉がある", () => {
  assert.strictEqual(c("ターミナル管理アプリ").cat, "app");
  assert.strictEqual(c("", "今から管理ツールアプリを作りたい").cat, "app");
  assert.strictEqual(c("", "Rust でデーモンを作る。Tauri の画面も").cat, "app");
  assert.strictEqual(c("API サーバーの修正").cat, "app");
});

test("迷うとき・手がかりが無いときは、その他", () => {
  assert.strictEqual(c("ターミナル").cat, "other");
  assert.strictEqual(c("株式会社リアリー商談資料", "今から商談資料を作成改良します 必要なツールのログインをしたい").cat, "other");
  assert.strictEqual(c("", "").cat, "other");
  assert.strictEqual(c().cat, "other");
  assert.strictEqual(c("", "ログインして").cat, "other");
  assert.strictEqual(c("ホームページのアプリ化").cat, "other", "HP と アプリ が拮抗 → 決めつけない");
});

test("1つの言葉の繰り返しでは、点数が膨らまない", () => {
  assert.strictEqual(c("", "ツール ツール ツール ツール ツール").cat, "other");
  assert.strictEqual(c("", "ページ ページ ページ ページ").cat, "other");
});

test("英数字の短い語は、単語の切れ目でだけ一致する", () => {
  assert.strictEqual(c("http サーバー設定").cat, "other", "http の hp は、HP ではない(サーバーだけでは 2 点)");
  assert.strictEqual(c("happy path").cat, "other");
  assert.strictEqual(c("", "wrapper を作る").cat, "other", "wrapper の app は、アプリではない");
  assert.strictEqual(c("My HP").cat, "other", "HP だけでは 2 点で、足りない");
  assert.strictEqual(c("HP とランディング").cat, "hp");
});

test("全角・半角・大文字小文字の違いを吸収する", () => {
  assert.strictEqual(c("ＬＰ制作とＨＰ").cat, "hp");
  assert.strictEqual(c("Ｗｅｂサイト").cat, "hp");
  assert.strictEqual(c("TAURI アプリ").cat, "app");
});

test("理由に、反応した言葉が入る", () => {
  const r = c("香水ホームページ");
  assert.ok(r.why.includes("ホームページ"), r.why);
  assert.strictEqual(c("ターミナル").why, "");
});

test("とても長い依頼文でも、速く終わる", () => {
  const t = Date.now(); c("", "あ".repeat(500000)); assert.ok(Date.now() - t < 200);
});

test("重なる言葉は、長い方だけを数える(二重に数えない)", () => {
  assert.strictEqual(c("サーバー設定").cat, "other", "サーバー と サーバ の二重計上で、アプリに傾かない");
  assert.strictEqual(c("ページ").cat, "other");
  assert.ok(c("ホームページ").hp === 3, "ホームページ=3点(ページの1点を足さない): " + c("ホームページ").hp);
});
