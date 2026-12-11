// メニューバー用の、短い状況の文字の試験
const test = require("node:test");
const assert = require("node:assert");
const { format, clean } = require("../menubar");

test("作業中・待機中・開いている数を、数える(Claude 以外のタブは、待機に数えない)", () => {
  const open = [{ kind: "claude", status: "busy" }, { kind: "claude", status: "idle" }, { kind: "claude", status: "idle" }, { kind: "shell" }];
  assert.strictEqual(format(open, []), "w=1 idle=2 open=4\n");
  assert.strictEqual(format([], []), "w=0 idle=0 open=0\n");
  assert.strictEqual(format(undefined, undefined), "w=0 idle=0 open=0\n");
});

test("起動台: 存在するものだけ、最大8件、id は 8桁の16進だけ。タブの題名や依頼文は、出さない", () => {
  const ls = Array.from({ length: 12 }, (_, i) => ({ id: i.toString(16).padStart(8, "0"), name: "n" + i, exists: i !== 1 }));
  ls.push({ id: "../../etc", name: "悪い id", exists: true });
  const lines = format([{ kind: "claude", status: "busy", title: "秘密の題名", firstPrompt: "秘密の依頼" }], ls).trim().split("\n");
  assert.strictEqual(lines.length, 1 + 8);
  assert.ok(!lines.join("\n").includes("n1\n") && !lines.some((l) => l.endsWith("\tn1")));
  assert.ok(!lines.join("\n").includes("秘密") && !lines.join("\n").includes("etc"));
  assert.match(lines[1], /^L\t[0-9a-f]{8}\tn0$/);
});

test("名前の改行・タブ・制御文字は、1行の中に、収める。長すぎる名前は、切る", () => {
  assert.strictEqual(clean("a\nb\tc\u0000d"), "a b c d");
  assert.ok(clean("x".repeat(100)).length <= 40);
  const out = format([], [{ id: "abcdef01", name: "行1\n行2\tL\tfake", exists: true }]);
  assert.strictEqual(out.trim().split("\n").length, 2);
  assert.strictEqual(out.split("\n")[1].split("\t").length, 3);
});
