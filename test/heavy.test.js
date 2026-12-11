// 重いものの見つけ方の試験(ps の出力を、文字で渡す。何も実行しない)
const test = require("node:test");
const assert = require("node:assert");
const H = require("../heavy");

const PS = `  403     1 ??        18.5  61312 /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer
  631     1 ??        13.4 130240 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome
 1021   631 ??        11.8  65904 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/159/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)
 1022   631 ??         9.0 900000 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/159/Helpers/Google Chrome Helper (GPU).app/Contents/MacOS/Google Chrome Helper (GPU)
14713     1 ttys004     0.0   2000 -zsh
14720 14713 ttys004    40.5 214976 claude
14800 14720 ttys004    55.0 500000 /Users/me/.nvm/bin/node
15000     1 ttys007     0.2   1500 -zsh
15010 15000 ttys007     0.0   3000 /usr/bin/vim
`;
const tabs = [{ key: "ttys004:14713", title: "ターミナル管理アプリ" }, { key: "ttys007:15000", title: "メモ" }];

test("ps の出力を読む: 空白を含むパスも、数字も、正しく", () => {
  const r = H.parsePs(PS);
  assert.strictEqual(r.length, 9);
  assert.deepStrictEqual(r[2], { pid: 1021, ppid: 631, tty: "??", cpu: 11.8, rssKB: 65904, path: r[2].path });
  assert.ok(r[2].path.endsWith("Google Chrome Helper (Renderer)"));
  assert.deepStrictEqual(H.parsePs("ヘッダ行\n\n壊れた 行"), []);
});

test("アプリ名: 一番外側の .app。システムのプログラムは、名前だけ", () => {
  assert.strictEqual(H.appName("/Applications/Google Chrome.app/Contents/Frameworks/X.framework/Helpers/Google Chrome Helper (GPU).app/Contents/MacOS/x"), "Google Chrome");
  assert.strictEqual(H.appName("/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal"), "Terminal");
  assert.strictEqual(H.appName("/usr/libexec/trustd"), "trustd");
  assert.strictEqual(H.appName("-zsh"), "zsh");
});

test("まとめ方: Chrome は1つ、タブは、題名つきで、ttyのものを全部合算", () => {
  const g = H.group(H.parsePs(PS), tabs);
  const chrome = g.mem.find((x) => x.label === "Google Chrome");
  assert.strictEqual(chrome.kind, "app"); assert.strictEqual(chrome.n, 3);
  assert.strictEqual(chrome.memMB, Math.round((130240 + 65904 + 900000) / 1024));
  assert.strictEqual(chrome.detail, "3個のプロセス");
  const tab = g.cpu.find((x) => x.kind === "tab");
  assert.strictEqual(tab.label, "ターミナル管理アプリ"); assert.strictEqual(tab.key, "ttys004:14713");
  assert.strictEqual(tab.cpu, 95.5); assert.strictEqual(tab.n, 3);
  assert.deepStrictEqual(tab.detail.split("・").sort(), ["claude", "node", "zsh"]);
});

test("並び順と件数: CPU は、多い順(0に近いものは、出さない)・メモリは、多い順。最大5件", () => {
  const g = H.group(H.parsePs(PS), tabs);
  // Chrome は、補助も合わせて 34.2 で、WindowServer(18.5)より多い
  assert.deepStrictEqual(g.cpu.map((x) => x.label), ["ターミナル管理アプリ", "Google Chrome", "WindowServer", "メモ"]);
  assert.strictEqual(g.mem[0].label, "Google Chrome");
  const many = Array.from({ length: 30 }, (_, i) => `${i + 1} 1 ?? ${i + 1}.0 ${1000 + i} /usr/bin/p${i}`).join("\n");
  assert.strictEqual(H.group(H.parsePs(many), []).cpu.length, 5);
  assert.deepStrictEqual(H.group([], []).cpu, []);
});

test("引数や鍵は、集めない: 出力に、パスの引数や、ホームのパスは、含まれない", () => {
  const text = "100 1 ttys001 5.0 1000 node\n101 1 ?? 4.0 1000 /Users/me/secret-project/node_modules/.bin/tool";
  const j = JSON.stringify(H.group(H.parsePs(text), [{ key: "ttys001:1", title: "x" }]));
  assert.ok(!j.includes("secret-project") && !j.includes("/Users/me"));
});

test("題名に HTML が入っていても、そのまま文字として返る(表示側で、無害化する)。長すぎる題名は、切る", () => {
  const g = H.group(H.parsePs("1 1 ttys009 9.0 1 node"), [{ key: "ttys009:1", title: "<img src=x onerror=1>" + "あ".repeat(100) }]);
  assert.ok(g.cpu[0].label.startsWith("<img")); assert.ok(g.cpu[0].label.length <= 60);
});

test("collect: 4秒は、同じ結果を使い回す。ps が失敗しても、落ちない", async () => {
  H.resetCache();
  let calls = 0; const ok = (cb) => { calls++; cb(null, PS); };
  const a = await H.collect(tabs, ok, 1000), b = await H.collect(tabs, ok, 3000);
  assert.strictEqual(calls, 1); assert.strictEqual(a, b);
  await H.collect(tabs, ok, 6000); assert.strictEqual(calls, 2);
  H.resetCache();
  const bad = await H.collect(tabs, (cb) => cb(new Error("x"), ""), 9000);
  assert.deepStrictEqual([bad.cpu, bad.mem, bad.error], [[], [], true]);
});
