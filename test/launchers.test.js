// 起動台の試験: 登録の検査・保存・命令の組み立て・おすすめ。ホームは、試験用の一時フォルダ。何も起動しない。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const L = require("../launchers");

function setup() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-")));
  fs.mkdirSync(path.join(home, "site")); fs.mkdirSync(path.join(home, "my app"));
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "out-")));
  const file = path.join(home, ".terminal-hub", "launchers.json");
  return { home, outside, file, l: L.create({ file, home }) };
}

test("登録: 追加・一覧・更新・削除が、できる。保存は、自分だけが読める。再読み込みしても、残る", () => {
  const { l, file, home } = setup();
  const a = l.add({ name: "  サイト ", dir: "~/site", command: "npm run dev" });
  assert.strictEqual(a.name, "サイト"); assert.strictEqual(a.dir, "~/site"); assert.ok(a.exists);
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  const l2 = L.create({ file, home }); assert.strictEqual(l2.list().length, 1);
  l.update(a.id, { name: "サイト2", dir: "~/site", command: "" });
  assert.strictEqual(l.get(a.id).name, "サイト2");
  assert.ok(l.remove(a.id)); assert.strictEqual(l.list().length, 0); assert.ok(!l.remove(a.id));
  assert.throws(() => l.update("00000000", { name: "x", dir: "~/site" }), /見つかりません/);
});

test("フォルダ: ホームの外・存在しない・ファイル・..・ホーム自身・改行入りは、拒否", () => {
  const { l, home, outside } = setup();
  fs.writeFileSync(path.join(home, "file.txt"), "x");
  fs.symlinkSync(outside, path.join(home, "link-out"));
  for (const d of [outside, "/etc", "~/nothing", "~/file.txt", "~/../etc", "~", home, "site", "", null, "~/site\n/etc", "~/link-out"])
    assert.throws(() => l.add({ name: "x", dir: d, command: "" }), (e) => e.code === 400, String(d));
  assert.ok(l.add({ name: "ok", dir: path.join(home, "site"), command: "" }));   // 絶対パスでも、ホームの中なら、可
});

test("名前とコマンド: 空・長すぎ・改行や制御文字は、拒否。1行のコマンドは、パイプや && も、そのまま保存", () => {
  const { l } = setup();
  assert.throws(() => l.add({ name: "", dir: "~/site", command: "" }), /名前/);
  assert.throws(() => l.add({ name: "x".repeat(41), dir: "~/site", command: "" }), /40文字/);
  assert.throws(() => l.add({ name: "x", dir: "~/site", command: "a".repeat(401) }), /400文字/);
  assert.throws(() => l.add({ name: "x", dir: "~/site", command: "ls\nrm -rf ~" }), /1行/);
  assert.throws(() => l.add({ name: "x", dir: "~/site", command: "ls\u0000" }), /1行/);
  const a = l.add({ name: "a\tb", dir: "~/site", command: "npm i && npm run dev | cat" });
  assert.strictEqual(a.name, "a b"); assert.strictEqual(a.command, "npm i && npm run dev | cat");
});

test("件数の上限(40件)", () => {
  const { l } = setup();
  for (let i = 0; i < L.MAX_ITEMS; i++) l.add({ name: "n" + i, dir: "~/site", command: "" });
  assert.throws(() => l.add({ name: "x", dir: "~/site", command: "" }), /40件/);
});

test("起動する命令: 保存した記録からだけ作る。フォルダ名に、引用符や空白があっても、安全に引用される", () => {
  const { l, home } = setup();
  fs.mkdirSync(path.join(home, "it's $(x)"));
  const a = l.add({ name: "サイト", dir: "~/site", command: "npm run dev" });
  const b = l.add({ name: "変な名前", dir: path.join(home, "it's $(x)"), command: "" });
  const c = l.add({ name: "空白", dir: "~/my app", command: "claude" });
  assert.deepStrictEqual(l.runOf(a.id), { title: "起動台・サイト", cmd: `cd '${path.join(home, "site")}' && npm run dev`, abs: path.join(home, "site") });
  assert.strictEqual(l.runOf(b.id).cmd, `cd '${path.join(home, "it").replace(/\\/g, "")}'\\''s $(x)'`);   // 引用符は、'\\'' に直る(展開されない)
  assert.strictEqual(l.runOf(c.id).cmd, `cd '${path.join(home, "my app")}' && claude`);
  assert.strictEqual(l.runOf("ffffffff"), null);
});

test("フォルダが消えていたら、起動せず、理由を返す", () => {
  const { l, home } = setup();
  const a = l.add({ name: "x", dir: "~/site", command: "" });
  fs.rmdirSync(path.join(home, "site"));
  assert.strictEqual(l.list()[0].exists, false);
  assert.throws(() => l.runOf(a.id), /見つかりません/);
});

test("並べ替え(上へ・下へ)", () => {
  const { l } = setup();
  const a = l.add({ name: "a", dir: "~/site", command: "" }), b = l.add({ name: "b", dir: "~/site", command: "" });
  assert.ok(l.move(b.id, -1)); assert.deepStrictEqual(l.list().map((x) => x.name), ["b", "a"]);
  assert.ok(!l.move(b.id, -1)); assert.ok(!l.move(a.id, 1));
});

test("壊れた保存ファイルでも、落ちず、空から始まる。不正な項目は、捨てる", () => {
  const { file, home } = setup();
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "{ここは壊れている");
  assert.strictEqual(L.create({ file, home }).list().length, 0);
  fs.writeFileSync(file, JSON.stringify([{ id: "../../x", name: "x", dir: "~/site", command: "" }, { id: "abcd1234", name: "ok", dir: "~/site", command: "" }]));
  assert.deepStrictEqual(L.create({ file, home }).list().map((x) => x.id), ["abcd1234"]);
});

test("おすすめ: package.json の dev / start、パッケージマネージャ、Cargo、なければ Claude", () => {
  const { home } = setup();
  const mk = (n, files) => { const d = path.join(home, n); fs.mkdirSync(d, { recursive: true }); for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(d, f), c); return d; };
  assert.strictEqual(L.suggest(mk("a", { "package.json": '{"scripts":{"dev":"next dev"}}' })).command, "npm run dev");
  assert.strictEqual(L.suggest(mk("b", { "package.json": '{"scripts":{"dev":"vite"}}', "pnpm-lock.yaml": "" })).command, "pnpm dev");
  assert.strictEqual(L.suggest(mk("c", { "package.json": '{"scripts":{"start":"node x"}}' })).command, "npm start");
  assert.strictEqual(L.suggest(mk("d", { "Cargo.toml": "" })).command, "cargo run");
  assert.strictEqual(L.suggest(mk("e", { "package.json": "{壊れ" })).command, "claude");
  assert.strictEqual(L.suggest(mk("f", {})).command, "claude");
});
