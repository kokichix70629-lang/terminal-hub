// 「手元に保存」の試験。本物の git で、一時のフォルダの中に、小さなプロジェクトを作って、確かめる。ネットワークも、本物のホームも、使わない
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const S = require("../savecommit");
const launchers = require("../launchers");

const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hub-save-")));
const lc = launchers.create({ file: path.join(HOME, ".terminal-hub", "launchers.json"), home: HOME });
const save = S.create({ resolveDir: lc.resolveDir, now: () => new Date(2026, 11, 11, 18, 5) });
const G = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).trim();
const write = (dir, rel, body = "x\n") => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), body); };
function repo(name, { commit = true } = {}) {
  const d = path.join(HOME, name); fs.mkdirSync(d, { recursive: true });
  G(d, "init", "-q", "-b", "main"); G(d, "config", "user.name", "テスト"); G(d, "config", "user.email", "t@example.com"); G(d, "config", "commit.gpgsign", "false");
  if (commit) { write(d, "a.txt", "1\n"); write(d, "c.txt", "c\n"); G(d, "add", "-A"); G(d, "commit", "-q", "-m", "first"); }
  return d;
}
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

test("git status -z の読み取り: 空白・日本語・名前の変更(元の名前は、使わない)", () => {
  const t = " M a.txt\0?? 日本語 ファイル.txt\0R  new.txt\0old.txt\0D  gone.txt\0";
  assert.deepStrictEqual(S.parseStatusZ(t).map((e) => [e.x + e.y, e.path]), [[" M", "a.txt"], ["??", "日本語 ファイル.txt"], ["R ", "new.txt"], ["D ", "gone.txt"]]);
  assert.deepStrictEqual(S.parseStatusZ(""), []);
});

test("外すもの: 鍵・パスワード・認証情報・ライブラリ・大きいファイル。ふつうのファイルや、見本(.env.example)は、外さない", () => {
  for (const f of [".env", ".env.local", ".env.production", "app/.env", "server.key", "cert.pem", "a/b.p12", "id_rsa", "id_ed25519", ".npmrc", ".netrc", "credentials.json", "service-account-prod.json", "my-secrets.txt", "node_modules/x/y.js", ".DS_Store"])
    assert.ok(S.skipReason(f), f + " は、外す");
  for (const f of [".env.example", ".env.sample", "id_rsa.pub", "README.md", "src/環境.ts", "keyboard.ts", "package.json", "monkey.js"])
    assert.strictEqual(S.skipReason(f), "", f + " は、外さない");
  assert.ok(S.skipReason("movie.mov", S.BIG + 1)); assert.strictEqual(S.skipReason("movie.mov", S.BIG), "");
});

test("メッセージ: 空なら、日時つきの既定。長すぎる・改行・制御文字は、整える", () => {
  assert.strictEqual(S.defaultMessage(new Date(2026, 11, 11, 8, 5)), "作業の保存 2026-12-11 08:05");
  assert.strictEqual(S.cleanMessage("", new Date(2026, 0, 2, 3, 4)), "作業の保存 2026-01-02 03:04");
  assert.strictEqual(S.cleanMessage("  商談\n管理\u0000を保存  "), "商談 管理 を保存");
  assert.throws(() => S.cleanMessage("あ".repeat(201)), /200文字/);
});

test("確認と保存: 変更・新規・削除だけを、1回のコミットにする。鍵・ライブラリは、外して、そのまま残る(add 済みでも、入れない)", async () => {
  const d = repo("proj");
  write(d, "a.txt", "2\n"); write(d, "b.txt", "new\n"); fs.rmSync(path.join(d, "c.txt"));
  write(d, ".env", "TOKEN=abc\n"); write(d, "server.key", "KEY\n"); write(d, "node_modules/x/index.js"); write(d, "日本語 ファイル.txt");
  G(d, "add", ".env");                                      // 先に、利用者が、.env を add していても、今回のコミットには入らない
  const before = Number(G(d, "rev-list", "--count", "HEAD"));
  const pv = await save.preview("~/proj");
  assert.strictEqual(pv.blocked, ""); assert.strictEqual(pv.branch, "main");
  assert.deepStrictEqual(pv.files.map((f) => f.path).sort(), ["a.txt", "b.txt", "c.txt", "日本語 ファイル.txt"]);
  assert.deepStrictEqual(Object.fromEntries(pv.files.map((f) => [f.path, f.label])), { "a.txt": "変更", "b.txt": "新規", "c.txt": "削除", "日本語 ファイル.txt": "新規" });
  assert.deepStrictEqual(pv.skipped.map((f) => f.path).sort(), [".env", "node_modules/x/index.js", "server.key"]);
  assert.strictEqual(pv.defaultMessage, "作業の保存 2026-12-11 18:05");
  assert.strictEqual(Number(G(d, "rev-list", "--count", "HEAD")), before, "確認だけでは、コミットしない");

  const r = await save.commit("~/proj", "商談画面を直した");
  assert.strictEqual(r.ok, true); assert.strictEqual(r.count, 4); assert.strictEqual(r.skippedCount, 3);
  assert.strictEqual(Number(G(d, "rev-list", "--count", "HEAD")), before + 1, "コミットは、ちょうど1つ");
  assert.strictEqual(G(d, "log", "-1", "--format=%s"), "商談画面を直した");
  assert.deepStrictEqual(G(d, "-c", "core.quotepath=false", "diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD").split("\n").sort(), ["a.txt", "b.txt", "c.txt", "日本語 ファイル.txt"]);
  assert.ok(!G(d, "ls-tree", "-r", "--name-only", "HEAD").includes(".env"), ".env は、履歴に入らない");
  assert.ok(fs.existsSync(path.join(d, ".env")) && fs.existsSync(path.join(d, "server.key")), "外したファイルは、そのまま残る");
  assert.ok(G(d, "status", "--porcelain").includes(".env"), "外したものは、未保存のまま");
  assert.strictEqual(G(d, "remote").trim(), "", "送信先は、増えない(送らない)");
  await assert.rejects(save.commit("~/proj", ""), /保存できるファイルが、ありません/);
});

test("変更がないときは、保存しない(空のコミットを、作らない)", async () => {
  const d = repo("clean"); const n = G(d, "rev-list", "--count", "HEAD");
  await assert.rejects(save.commit("~/clean", "x"), /保存する変更は、ありません/);
  assert.strictEqual(G(d, "rev-list", "--count", "HEAD"), n);
});

test("最初のコミット(まだ1つも、コミットがないプロジェクト)でも、保存できる", async () => {
  const d = repo("fresh", { commit: false }); write(d, "index.html", "<p>hi</p>"); write(d, ".env", "A=1");
  const r = await save.commit("~/fresh", "");
  assert.strictEqual(r.count, 1); assert.strictEqual(G(d, "ls-tree", "-r", "--name-only", "HEAD"), "index.html");
  assert.strictEqual(G(d, "log", "-1", "--format=%s"), "作業の保存 2026-12-11 18:05");
});

test("git の検査用フック(pre-commit)が、失敗しても、保存は止まらない", async () => {
  const d = repo("hooked"); write(d, "a.txt", "changed\n");
  fs.writeFileSync(path.join(d, ".git", "hooks", "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  assert.strictEqual((await save.commit("~/hooked", "x")).ok, true);
});

test("保存できない状態は、理由を出して断る: 競合・detached HEAD・マージの途中", async () => {
  const d = repo("conflict");
  G(d, "checkout", "-q", "-b", "other"); write(d, "a.txt", "other\n"); G(d, "commit", "-qam", "o");
  G(d, "checkout", "-q", "main"); write(d, "a.txt", "main\n"); G(d, "commit", "-qam", "m");
  try { G(d, "merge", "other"); } catch {}
  const pv = await save.preview("~/conflict"); assert.match(pv.blocked, /マージ/);
  await assert.rejects(save.commit("~/conflict", "x"), /マージ|競合/);

  const e = repo("detached"); G(e, "checkout", "-q", "--detach"); write(e, "a.txt", "z\n");
  assert.match((await save.preview("~/detached")).blocked, /detached/);
  await assert.rejects(save.commit("~/detached", "x"), /detached/);
  assert.strictEqual(G(e, "rev-list", "--count", "HEAD"), "1");
});

test("対象の確認: 中のフォルダ・git でないフォルダ・ホームの外・ホームそのものは、断る", async () => {
  const d = repo("outer"); write(d, "sub/inner.txt"); fs.mkdirSync(path.join(HOME, "plain"));
  await assert.rejects(save.preview("~/outer/sub"), /いちばん上/);
  await assert.rejects(save.commit("~/plain", "x"), /git のプロジェクトではありません/);
  await assert.rejects(save.commit("/etc", "x"), /ホームの外/);
  await assert.rejects(save.commit("~", "x"), /ホームそのもの/);
  await assert.rejects(save.commit("~/../etc", "x"), /ホームの外|見つかりません/);
  await assert.rejects(save.commit("", "x"), /入れてください/);
  fs.symlinkSync("/etc", path.join(HOME, "lnk")); await assert.rejects(save.commit("~/lnk", "x"), /ホームの外/);
});

test("同じプロジェクトの保存を、同時に2回押しても、コミットは1つだけ", async () => {
  const d = repo("twice"); write(d, "a.txt", "2\n"); const n = Number(G(d, "rev-list", "--count", "HEAD"));
  const r = await Promise.allSettled([save.commit("~/twice", "1"), save.commit("~/twice", "2")]);
  assert.strictEqual(r.filter((x) => x.status === "fulfilled").length, 1);
  assert.strictEqual(Number(G(d, "rev-list", "--count", "HEAD")), n + 1);
});

test("変更が多すぎるとき(ライブラリの置き忘れなど)は、保存せずに、知らせる", async () => {
  const d = repo("many"); for (let i = 0; i < S.MAX_FILES + 5; i++) fs.writeFileSync(path.join(d, `f${i}.txt`), "x");
  const pv = await save.preview("~/many"); assert.match(pv.blocked, /多すぎます/); assert.strictEqual(pv.count, 0);
  await assert.rejects(save.commit("~/many", "x"), /多すぎます/);
});
