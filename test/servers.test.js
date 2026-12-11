// サーバーの記録・落ちた検出・再起動のあとの復元の試験。隔離した HOME で、何も起動しない
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "th-srv-"));
process.env.HOME = home;
const sv = require("../servers");
const S = (port, name, command) => ({ port, cwd: path.join(home, name), cmd: "node", command: command || `/usr/local/bin/node ${path.join(home, name)}/node_modules/.bin/next dev -p ${port}` });
const T0 = 1_000_000_000_000;

test("安全なコマンド: ふつうの起動コマンドは通る。引用符・パイプ・; & $ ` などは、通さない", () => {
  assert.ok(sv.safeCommand("/usr/local/bin/node /a/b/.bin/next dev -p 3000"));
  assert.ok(sv.safeCommand("python3 -m http.server 8080"));
  for (const bad of ["node a.js; rm -rf ~", "node a.js && curl x", "node a.js | sh", "node `id`", "node $(id)", "node 'a b'", 'node "a"', "node a.js > /etc/x", "node -e 'x'", "node ../../x", "", "x".repeat(500), null, 5])
    assert.ok(!sv.safeCommand(bad), String(bad));
  assert.ok(!sv.safeCommand("bash -c ls"), "-c は通さない");
});
test("安全な作業フォルダ: ホームの中の、ふつうの名前だけ", () => {
  assert.ok(sv.safeDir(path.join(home, "my-site")));
  for (const bad of ["/etc", home, path.join(home, "a'b"), path.join(home, "../x"), path.join(home, "a;b"), ""]) assert.ok(!sv.safeDir(bad), bad);
});
test("動いていたサーバーが、Mac が動いたまま消えたら、「落ちた」と1回だけ知らせる", () => {
  sv.observe([S(3000, "my-site"), S(4000, "app")], T0, 0);
  const ev = sv.observe([S(4000, "app")], T0 + 10000, 0);
  assert.deepStrictEqual(ev.map((e) => [e.type, e.server.port]), [["down", 3000]]);
  assert.deepStrictEqual(sv.observe([S(4000, "app")], T0 + 20000, 0), [], "2回目は、知らせない");
  assert.deepStrictEqual(sv.observe([S(3000, "my-site"), S(4000, "app")], T0 + 30000, 0), [], "戻ったら、落ちた印は消える");
  assert.strictEqual(sv.observe([S(4000, "app")], T0 + 40000, 0).length, 1, "また落ちたら、また知らせる");
});
test("再起動をまたいだときは、「落ちた」とは言わない(再起動の復元の話になる)", () => {
  const boot = T0 + 1_000_000;
  sv.observe([S(5000, "old")], boot - 20000, 0);                         // 再起動の直前まで動いていた
  const ev = sv.observe([], boot + 120000, boot);                        // 起動のあと、最初の観測
  assert.deepStrictEqual(ev, []);
});
test("再起動の直前まで動いていて、いま動いていないものを、復元の候補に出す", () => {
  const boot = T0 + 5_000_000;
  sv.observe([S(6000, "site-a"), S(6001, "site-b", "node a.js; rm -rf x")], boot - 30000, 0);
  const r = sv.recoverable([], boot);
  const a = r.find((x) => x.port === 6000), b = r.find((x) => x.port === 6001);
  assert.ok(a && a.safe, "安全なものは、起動できる"); assert.ok(b && !b.safe, "安全でないものは、候補に出すが、自動起動はしない");
  assert.deepStrictEqual(sv.recoverable([{ port: 6000 }], boot).map((x) => x.port).filter((p) => p === 6000), [], "もう動いているものは、出さない");
});
test("古い記録(再起動の10分より前に止まったもの)は、候補に出さない", () => {
  const boot = T0 + 9_000_000;
  sv.observe([S(7000, "stopped-long-ago")], boot - 3_600_000, 0);
  assert.ok(!sv.recoverable([], boot).some((x) => x.port === 7000));
});
test("起動の命令は、保存した記録からだけ作る。安全でないものは、作らない", () => {
  const id = sv.idOf(S(6000, "site-a"));
  const c = sv.startCommand(id); assert.ok(c && c.cmd.startsWith(`cd '${path.join(home, "site-a")}' && `)); assert.strictEqual(c.port, 6000);
  assert.strictEqual(sv.startCommand(sv.idOf(S(6001, "site-b"))), null, "安全でない");
  assert.strictEqual(sv.startCommand("9999|/etc"), null, "知らない id");
  assert.strictEqual(sv.startCommand("'; rm -rf ~; '"), null);
});
test("「無視」すると、その起動のぶんは、候補が出なくなる", () => {
  const boot = T0 + 5_000_000; sv.dismiss(boot);
  assert.deepStrictEqual(sv.recoverable([], boot), []);
});
test("保存ファイルは、自分だけが読める", () => {
  assert.strictEqual((fs.statSync(path.join(home, ".terminal-hub", "servers.json")).mode & 0o777).toString(8), "600");
});

test("親の起動コマンドを使ってよいのは、既知の起動ツール(node・npm・python など)だけ", () => {
  const { launcherOk } = require("../system");
  for (const good of ["/usr/local/bin/node /a/node_modules/.bin/next dev", "npm run dev", "python3 -m http.server 8080", "/a/node_modules/.bin/vite --port 3000"]) assert.ok(launcherOk(good), good);
  for (const bad of ["/sbin/launchd", "-zsh", "/bin/bash script.sh", "login -pfl user", "", null]) assert.ok(!launcherOk(bad), String(bad));
  assert.ok(!sv.safeCommand("next-server (v16.0.0)"), "括弧つきは、そのままでは、安全でない");
});
