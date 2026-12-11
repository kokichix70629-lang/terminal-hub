const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { harden } = require("../datadir");

const mode = (p) => fs.statSync(p).mode & 0o777;

test("権限の修復: ファイルは 600、フォルダは 700(中に入れなくならない)。リンクの先は、触らない", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "th-dd-"));
  const data = path.join(root, "data"), outside = path.join(root, "outside.txt");
  fs.mkdirSync(path.join(data, "reports"), { recursive: true });
  fs.writeFileSync(path.join(data, "tabs.json"), "{}"); fs.writeFileSync(path.join(data, "reports", "daily-2026-01-01.json"), "{}");
  fs.writeFileSync(outside, "x"); fs.chmodSync(outside, 0o644); fs.symlinkSync(outside, path.join(data, "link"));
  for (const p of [data, path.join(data, "reports")]) fs.chmodSync(p, 0o755);
  fs.chmodSync(path.join(data, "tabs.json"), 0o644); fs.chmodSync(path.join(data, "reports", "daily-2026-01-01.json"), 0o644);

  harden(data); harden(data);                                       // 2回かけても、同じ
  assert.strictEqual(mode(data), 0o700); assert.strictEqual(mode(path.join(data, "reports")), 0o700);
  assert.strictEqual(mode(path.join(data, "tabs.json")), 0o600); assert.strictEqual(mode(path.join(data, "reports", "daily-2026-01-01.json")), 0o600);
  assert.strictEqual(mode(outside), 0o644, "リンクの先は、変えない");
  fs.writeFileSync(path.join(data, "reports", "new.json"), "{}");     // フォルダの中に、書ける
  assert.ok(fs.readdirSync(path.join(data, "reports")).includes("new.json"));
});

test("無いフォルダでも、落ちない", () => { harden(path.join(os.tmpdir(), "th-dd-ない-" + Date.now())); });
