// 非表示のプロジェクト: 隔離した HOME の中に、本物の git のフォルダを作って試す(本物の ~ には触れない)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "th-hide-"));
process.env.HOME = home;
const proj = path.join(home, "oldproj"); fs.mkdirSync(proj);
const git = (...a) => cp.execFileSync("git", ["-C", proj, ...a], { stdio: "pipe" });
git("init", "-q", "-b", "main"); git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
for (let i = 0; i < 25; i++) fs.writeFileSync(path.join(proj, `f${i}.txt`), "x");   // 25件の未保存の変更
const sys = require("../system");

test("パスの検査: ホームの中の「~/名前」だけを受け付ける", () => {
  assert.ok(sys.validRepoPath("~/mealog")); assert.ok(sys.validRepoPath("~/a/b"));
  for (const bad of ["/etc/passwd", "~/../x", "", "~", null, 5, "~/a\0b", "x".repeat(400)]) assert.ok(!sys.validRepoPath(bad), String(bad));
});
test("非表示にすると、一覧から消えて、「非表示」の一覧に移る。戻すと、元に戻る", async () => {
  let r = await sys.snapshot([]);
  assert.ok(r.repos.some((x) => x.path === "~/oldproj" && x.changed >= 25), "最初は、一覧にある");
  assert.deepStrictEqual(r.hidden, []);
  assert.ok(sys.setRepoHidden("~/oldproj", true));
  r = await sys.snapshot([]);
  assert.ok(!r.repos.some((x) => x.path === "~/oldproj"), "一覧から消える");
  assert.deepStrictEqual(r.hidden.map((x) => x.path), ["~/oldproj"]);
  assert.ok(sys.setRepoHidden("~/oldproj", true));            // 2回押しても、重複しない
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(home, ".terminal-hub", "hidden-repos.json"), "utf8")).length, 1);
  assert.ok(sys.setRepoHidden("~/oldproj", false));
  r = await sys.snapshot([]);
  assert.ok(r.repos.some((x) => x.path === "~/oldproj"), "戻すと、一覧に出る");
});
test("不正なパスは、保存しない。保存ファイルは自分だけが読める", () => {
  assert.strictEqual(sys.setRepoHidden("/etc/passwd", true), false);
  sys.setRepoHidden("~/oldproj", true);
  assert.strictEqual((fs.statSync(path.join(home, ".terminal-hub", "hidden-repos.json")).mode & 0o777).toString(8), "600");
});
test("フォルダ自体は、触られない(ファイルは、そのまま)", () => {
  assert.ok(fs.existsSync(path.join(proj, "f24.txt")));
});
