// 日報の材料(事実データ)の試験。本物の git と、偽の会話記録・偽の予定を、一時フォルダの中で使う。
// この Mac の本物の記録・本物のホームには、触らない。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const R = require("../reportfacts");

const T = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0).getTime();
const iso = (ms) => new Date(ms).toISOString();
const NOW = T(2026, 1, 15, 20, 0);             // 「いま」は、2026-01-15 20:00 とする
const DAY = "2026-01-15";

function sh(cwd, args, env = {}) { return execFileSync("git", args, { cwd, env: { ...process.env, ...env }, encoding: "utf8" }); }
function mkHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "th-rf-"));
  fs.mkdirSync(path.join(home, ".claude", "projects", "p1"), { recursive: true });
  fs.mkdirSync(path.join(home, ".terminal-hub"));
  return home;
}
function mkRepo(home, name, author = "テスト 太郎") {
  const d = path.join(home, name); fs.mkdirSync(d);
  sh(d, ["init", "-q", "-b", "main"]); sh(d, ["config", "user.name", author]); sh(d, ["config", "user.email", "t@example.com"]);
  return d;
}
function commit(d, file, body, msg, when, author) {
  fs.writeFileSync(path.join(d, file), body); sh(d, ["add", "-A"]);
  const e = { GIT_AUTHOR_DATE: iso(when), GIT_COMMITTER_DATE: iso(when) };
  sh(d, ["commit", "-q", "-m", msg, ...(author ? ["--author", author] : [])], e);
}
const aLine = (t, cwd, tools = []) => JSON.stringify({ type: "assistant", timestamp: iso(t), cwd, message: { role: "assistant", content: [{ type: "text", text: "返事の本文 秘密の返事" }, ...tools] } });
const uLine = (t, cwd, content) => JSON.stringify({ type: "user", timestamp: iso(t), cwd, message: { role: "user", content } });
const bash = (id, command) => ({ type: "tool_use", id, name: "Bash", input: { command } });
function writeClaude(home, name, lines, mtime) {
  const f = path.join(home, ".claude", "projects", "p1", name);
  fs.writeFileSync(f, lines.join("\n") + "\n"); fs.utimesSync(f, new Date(mtime), new Date(mtime)); return f;
}
const mk = (home, extra = {}) => R.create({ home, claudeDir: path.join(home, ".claude", "projects"), cmdlogFile: path.join(home, ".terminal-hub", "cmdlog.jsonl"), now: () => NOW, ...extra });

test("コマンド名: 引数を捨て、複数のコマンドを分け、環境変数と sudo を飛ばす", () => {
  assert.deepStrictEqual(R.commandNames('FOO=1 sudo git commit -m "x; npm test"'), ["git"]);
  assert.deepStrictEqual(R.commandNames("cd a && npm run dev | tee out.log"), ["cd", "npm", "tee"]);
  assert.deepStrictEqual(R.commandNames("./scripts/deploy.sh --token abc"), ["deploy.sh"]);
  assert.deepStrictEqual(R.commandNames("python3 - <<'EOF'\nimport os\nprint(os.environ)\nEOF"), ["python3"]);
  assert.deepStrictEqual(R.commandNames('curl -H "Authorization: Bearer sk-ant-SECRET" https://x.example/?k=1'), ["curl"]);
  assert.deepStrictEqual(R.commandNames("npm test \\\n --foo"), ["npm"]);
  assert.deepStrictEqual(R.commandNames(""), []);
  assert.deepStrictEqual(R.commandNames('"$HOME/bin/a b"'), []);   // 名前に使えないものは、捨てる
  assert.ok(!JSON.stringify(R.commandNames("echo sk-ant-aaaaaaaaaaaa")).includes("sk-ant"));
});

test("コマンド名: リダイレクトの切れ端(2>&1 の「1」)・for/do/done・if を、コマンドと取り違えない", () => {
  assert.deepStrictEqual(R.commandNames("npm test 2>&1 | tail -5"), ["npm", "tail"]);
  assert.deepStrictEqual(R.commandNames("ls > out.txt"), ["ls"]);
  assert.deepStrictEqual(R.commandNames("sort < in.txt &> /dev/null"), ["sort"]);
  assert.deepStrictEqual(R.commandNames("for f in a b; do echo $f; done"), ["echo"]);
  assert.deepStrictEqual(R.commandNames("while read l; do git add x; done < list.txt"), ["read", "git"]);
  assert.deepStrictEqual(R.commandNames("if [ -f x ]; then npm i; fi"), ["npm"]);
  assert.deepStrictEqual(R.commandNames("sleep 1 &"), ["sleep"]);
});

test("コマンド名: $(…) の中も数え、-f や -v をコマンド名にしない。break などは、飛ばす", () => {
  assert.deepStrictEqual(R.commandNames('OLD=$(pgrep -f "x"); kill $OLD'), ["pgrep", "kill"]);
  assert.deepStrictEqual(R.commandNames("command -v pip3"), []);
  assert.deepStrictEqual(R.commandNames("for i in $(seq 1 3); do break; done"), ["seq"]);
  assert.deepStrictEqual(R.commandNames("P=`lsof -t -i:80`; echo $P"), ["lsof", "echo"]);
  assert.deepStrictEqual(R.commandNames("(cd x && make)"), ["cd", "make"]);
  assert.ok(R.commandNames("x -f -d -nostdin").every((n) => !n.startsWith("-")));
});

test("作業時間: 間隔が、設定の分数以上なら、別の作業(足さない)。ちょうど同じ間隔も、別", () => {
  const m = (x) => x * 60000;
  assert.strictEqual(R.activeMs([m(0), m(5), m(20), m(24), m(40)], m(10)), m(9));
  assert.strictEqual(R.activeMs([m(0), m(10)], m(10)), 0);          // ちょうど10分は、別の作業
  assert.strictEqual(R.activeMs([m(0), m(9.9)], m(10)), m(9.9));
  assert.strictEqual(R.activeMs([m(24), m(0), m(5)], m(10)), m(5)); // 順番が、バラバラでも
  assert.strictEqual(R.activeMs([m(3)], m(10)), 0);
  assert.strictEqual(R.activeMs([], m(10)), 0);
  assert.strictEqual(R.activeMs([0, m(25), m(50)], m(30)), m(50));  // 設定を変えると、結果も変わる
});

test("日付: 形式と、存在しない日を断る", () => {
  assert.strictEqual(R.dayBounds("2026-01-15").to - R.dayBounds("2026-01-15").from, 86400000);
  for (const bad of ["", "2026-1-5", "2026-02-30", "abc", "2026-13-01", null]) assert.throws(() => R.dayBounds(bad), (e) => e.code === 400);
});

test("git のログを読む: 数字・バイナリ(-)・題名に | を含むもの", () => {
  const out = R.parseGitLog("@@abc1234|1768000000|題名に | を含む\n3\t1\ta.js\n-\t-\timg.png\n\n@@def5678|1768000100|二つ目\n10\t0\tb.js\n");
  assert.strictEqual(out.length, 2);
  assert.deepStrictEqual({ ...out[0], t: 0 }, { id: "abc1234", t: 0, msg: "題名に | を含む", files: 2, add: 3, del: 1 });
  assert.strictEqual(out[1].add, 10);
  assert.deepStrictEqual(R.parseGitLog("壊れた\n行"), []);
});

test("事実データ: 会話記録・手打ち・git・予定を、プロジェクトごとにまとめる。本文・引数・出力は、入らない", async () => {
  const home = mkHome();
  const repo = mkRepo(home, "proj");
  fs.mkdirSync(path.join(repo, "src"));
  const cwd = path.join(repo, "src");               // 作業フォルダが、サブフォルダでも、リポジトリ単位にまとまる
  commit(repo, "a.txt", "1\n2\n3\n", "最初のコミット", T(2026, 1, 15, 10, 6));
  commit(repo, "b.txt", "x\n", "他の人のコミット", T(2026, 1, 15, 10, 7), "別人 <o@example.com>");
  commit(repo, "c.txt", "y\n", "昨日のコミット", T(2026, 1, 14, 10, 0));
  const SECRET = "sk-ant-SECRET123456789";
  writeClaude(home, "s1.jsonl", [
    uLine(T(2026, 1, 15, 10, 0), cwd, [{ type: "text", text: "秘密の依頼文です " + SECRET }]),
    aLine(T(2026, 1, 15, 10, 4), cwd, [bash("b1", `curl -H "Authorization: Bearer ${SECRET}" https://x.example && git status`), bash("b2", "cd /tmp && npm test | tee out.log")]),
    uLine(T(2026, 1, 15, 10, 8), cwd, [{ type: "tool_result", tool_use_id: "b1", is_error: true, content: "SECRET OUTPUT " + SECRET }, { type: "tool_result", tool_use_id: "b2", is_error: false, content: "ok" }]),
    aLine(T(2026, 1, 15, 10, 30), cwd, [{ type: "tool_use", id: "r1", name: "Read", input: { file_path: "/x" } }]),
    uLine(T(2026, 1, 15, 10, 33), cwd, [{ type: "tool_result", tool_use_id: "r1", is_error: true, content: "Read の失敗は、数えない" }]),
    aLine(T(2026, 1, 14, 23, 59), cwd),                // 前の日
    aLine(T(2026, 1, 16, 0, 1), cwd),                  // 次の日
  ], T(2026, 1, 15, 11, 0));
  writeClaude(home, "old.jsonl", [aLine(T(2026, 1, 15, 9, 0), cwd)], T(2026, 1, 10, 9, 0));   // 最後に書かれたのが、この日より前 → 読まない
  fs.writeFileSync(path.join(home, ".terminal-hub", "cmdlog.jsonl"), [
    JSON.stringify({ t: T(2026, 1, 15, 10, 34), cwd, cmds: ["git", "git"], exit: 1, ms: 50 }),
    JSON.stringify({ t: T(2026, 1, 15, 10, 35), cwd, cmds: ["npm"], exit: 130, ms: 9000 }),   // ctrl-C は、失敗に数えない
    "壊れた行", JSON.stringify({ t: T(2026, 1, 14, 10, 0), cwd, cmds: ["ls"], exit: 0 }),
  ].join("\n") + "\n");
  const cal = { range: async (from, to) => ({ configured: true, ok: true, events: [{ title: "定例MTG", start: T(2026, 1, 15, 12, 30), end: T(2026, 1, 15, 13, 0), allDay: false }, { title: "明日の予定", start: T(2026, 1, 16, 9, 0), end: T(2026, 1, 16, 10, 0), allDay: false }].filter((e) => e.start >= from && e.start < to) }) };
  fs.writeFileSync(path.join(repo, "new.txt"), "未保存");   // 明日のために: 未保存が1件

  const f = await mk(home, { calendar: cal }).facts(DAY);
  assert.strictEqual(f.empty, false);
  assert.strictEqual(f.projects.length, 1);
  const p = f.projects[0];
  assert.strictEqual(p.name, "proj"); assert.strictEqual(p.path, "~/proj"); assert.strictEqual(p.isRepo, true);
  // 10:00 10:04 10:06(コミット) 10:08 | 10:30 10:33 10:34 10:35 → 4+2+2 + 3+1+1 = 13分(22分の空きは、別の作業)
  assert.strictEqual(p.minutes, 13);
  assert.strictEqual(p.first, "10:00"); assert.strictEqual(p.last, "10:35");
  assert.deepStrictEqual(p.commands, { git: 3, npm: 2, curl: 1 });            // 「何をしたか」の一覧には、補助的なもの(cd・tee)を出さない
  assert.strictEqual(p.helpers, 2); assert.strictEqual(p.commandTotal, 8);     // 数としては、全部数える
  assert.strictEqual(p.fails, 2);                    // 会話記録の Bash の失敗1 + 手打ちの exit 1(130 と Read の失敗は、数えない)
  assert.deepStrictEqual(p.commits.map((c) => [c.msg, c.files, c.add, c.del]), [["最初のコミット", 1, 3, 0]]);   // 自分の、この日の、コミットだけ
  assert.strictEqual(f.totals.commits, 1); assert.strictEqual(f.totals.minutes, 13);
  assert.deepStrictEqual(f.events.map((e) => [e.id, e.title, e.start, e.end]), [["e1", "定例MTG", "12:30", "13:00"]]);
  assert.deepStrictEqual(f.tomorrow.events.map((e) => [e.title, e.start]), [["明日の予定", "09:00"]]);
  assert.deepStrictEqual(f.tomorrow.repos, [{ project: "proj", unsaved: 1, unpushed: 0 }]);
  assert.strictEqual(f.sources.claude.files, 1); assert.strictEqual(f.sources.cmdlog.entries, 2); assert.strictEqual(f.sources.calendar, "ok");

  // 入ってはいけないもの
  const all = JSON.stringify(f);
  for (const bad of ["SECRET", "Bearer", "sk-ant", "秘密の依頼文", "秘密の返事", "SECRET OUTPUT", "out.log", "x.example"]) assert.ok(!all.includes(bad), `「${bad}」が、事実データに入っている`);

  // 設定を変える: 間隔を 30 分にすると、22分の空きも、つながる
  assert.strictEqual((await mk(home, { calendar: cal }).facts(DAY, { gapMin: 30 })).projects[0].minutes, 13 + 22);
  // 昨日: 明日のことは、出さない(いまの状態なので)。昨日のコミットだけ
  const y = await mk(home).facts("2026-01-14");
  assert.strictEqual(y.tomorrow, null); assert.deepStrictEqual(y.projects[0].commits.map((c) => c.msg), ["昨日のコミット"]);
});

test("作業フォルダ: 起動したフォルダのまま、cd や git -C で、別のプロジェクトを触ったときは、実際に動いたフォルダに数える", async () => {
  const home = mkHome();
  const main = mkRepo(home, "main-proj"), other = mkRepo(home, "other-proj"), third = mkRepo(home, "third-proj");
  writeClaude(home, "s.jsonl", [
    aLine(T(2026, 1, 15, 10, 0), main, [bash("c1", `cd ${other} && npm test 2>&1 | tail -3`)]),
    uLine(T(2026, 1, 15, 10, 2), main, [{ type: "tool_result", tool_use_id: "c1", is_error: true, content: "失敗" }]),
    aLine(T(2026, 1, 15, 10, 4), main, [bash("c2", `git -C ${other} status`)]),
    uLine(T(2026, 1, 15, 10, 5), main, [{ type: "tool_result", tool_use_id: "c2", is_error: false, content: "ok" }]),
    aLine(T(2026, 1, 15, 10, 6), main, [bash("c3", `node ${third}/run.js`)]),         // ホーム直下の git プロジェクトを指すパス
    aLine(T(2026, 1, 15, 10, 7), main, [bash("c4", "cd /tmp && ls")]),                // ホームの外は、使わない(起動したフォルダのまま)
    aLine(T(2026, 1, 15, 10, 8), main),
  ], T(2026, 1, 15, 11, 0));
  const f = await mk(home).facts(DAY);
  const by = Object.fromEntries(f.projects.map((p) => [p.name, p]));
  // other-proj: 10:00 10:02 10:04 10:05 → 5分。実行したコマンド(npm test と、あとの tail)、失敗1(結果の行も、同じ所に数える)
  assert.strictEqual(by["other-proj"].minutes, 5);
  assert.deepStrictEqual(by["other-proj"].commands, { git: 1, npm: 1 }); assert.strictEqual(by["other-proj"].fails, 1);
  assert.strictEqual(by["third-proj"], undefined, "1回きり(0分)は、出さない");
  assert.strictEqual(by["main-proj"].minutes, 1);                                  // 10:07 と 10:08 だけが、起動したフォルダ
  assert.ok(!JSON.stringify(f).includes("/tmp"));
});

test("1回きりの操作(0分)で、コミットも無いプロジェクトは、出さない。コミットがあれば、0分でも出す", async () => {
  const home = mkHome(); const a = mkRepo(home, "only-commit");
  commit(a, "x", "1", "ひとつだけのコミット", T(2026, 1, 15, 9, 0));
  fs.mkdirSync(path.join(home, "memo"));
  writeClaude(home, "s.jsonl", [aLine(T(2026, 1, 15, 9, 0), path.join(home, "memo"))], T(2026, 1, 15, 10, 0));
  const f = await mk(home).facts(DAY);
  assert.deepStrictEqual(f.projects.map((p) => [p.name, p.minutes, p.commits.length]), [["only-commit", 0, 1]]);
});

test("除外フォルダ: そのフォルダの作業・コミットは、名前も含めて、入らない", async () => {
  const home = mkHome();
  const a = mkRepo(home, "open-proj"), b = mkRepo(home, "secret-proj");
  commit(a, "a", "1", "公開してよい", T(2026, 1, 15, 9, 0)); commit(b, "b", "1", "ひみつの作業", T(2026, 1, 15, 9, 5));
  writeClaude(home, "s.jsonl", [aLine(T(2026, 1, 15, 9, 1), b, [bash("x", "ls")]), aLine(T(2026, 1, 15, 9, 2), a, [bash("y", "pwd")])], T(2026, 1, 15, 10, 0));
  const f = await mk(home).facts(DAY, { excludeDirs: [b + "/"] });
  assert.deepStrictEqual(f.projects.map((p) => p.name), ["open-proj"]);
  const all = JSON.stringify(f);
  assert.ok(!all.includes("secret-proj") && !all.includes("ひみつの作業"));
});

test("作業がゼロの日: エラーにならず、empty になる。予定が未接続でも、動く", async () => {
  const home = mkHome();
  const f = await mk(home).facts("2026-01-14");
  assert.strictEqual(f.empty, true); assert.deepStrictEqual(f.projects, []);
  assert.deepStrictEqual(f.totals, { minutes: 0, commits: 0, commands: 0, fails: 0, events: 0 });
  assert.strictEqual(f.sources.calendar, "未接続"); assert.strictEqual(f.sources.cmdlog.installed, false);
  // 予定だけがある日も、作業は「なし」
  const cal = { range: async () => ({ configured: true, ok: true, events: [{ title: "会議", start: T(2026, 1, 14, 9), end: T(2026, 1, 14, 10), allDay: false }] }) };
  const g = await mk(home, { calendar: cal }).facts("2026-01-14");
  assert.strictEqual(g.empty, true); assert.strictEqual(g.events.length, 1);
  // 予定の取得が壊れても、全体は、止まらない
  const h = await mk(home, { calendar: { range: async () => { throw new Error("通信できません"); } } }).facts("2026-01-14");
  assert.strictEqual(h.sources.calendar, "エラー");
});

test("未来の日付・不正な日付は、断る", async () => {
  const f = mk(mkHome());
  await assert.rejects(f.facts("2026-01-16"), (e) => e.code === 400);
  await assert.rejects(f.facts("2026-02-31"), (e) => e.code === 400);
  await assert.rejects(f.facts(undefined), (e) => e.code === 400);
});

test("git の外のフォルダ: 「その他(フォルダ名)」にまとまる。ホーム自身は、「その他(ホーム)」", async () => {
  const home = mkHome();
  fs.mkdirSync(path.join(home, "memo")); fs.mkdirSync(path.join(home, "memo", "deep"));
  writeClaude(home, "s.jsonl", [aLine(T(2026, 1, 15, 9, 0), path.join(home, "memo", "deep")), aLine(T(2026, 1, 15, 9, 3), path.join(home, "memo")), aLine(T(2026, 1, 15, 9, 5), home), aLine(T(2026, 1, 15, 9, 6), home)], T(2026, 1, 15, 10, 0));
  const f = await mk(home).facts(DAY);
  assert.deepStrictEqual(f.projects.map((p) => [p.name, p.minutes]), [["その他(memo)", 3], ["その他(ホーム)", 1]]);
});

test("ホーム直下の隠しフォルダ(~/.claude など)は、プロジェクトにしない", async () => {
  const home = mkHome(); fs.mkdirSync(path.join(home, ".claude", "x"), { recursive: true });
  writeClaude(home, "s.jsonl", [aLine(T(2026, 1, 15, 9, 0), path.join(home, ".claude", "x")), aLine(T(2026, 1, 15, 9, 4), path.join(home, ".claude", "x"), [bash("a", `cd ${home}/.claude/x && ls`)])], T(2026, 1, 15, 10, 0));
  const f = await mk(home).facts(DAY);
  assert.deepStrictEqual(f.projects.map((p) => p.name), ["その他(ホーム)"]);
});

test("手打ちの記録(zsh のフック): コマンド名・終了コード・フォルダだけ。引数・空白始まりは、記録しない", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "th-hook-"));
  const log = path.join(home, ".terminal-hub", "cmdlog.jsonl");
  fs.writeFileSync(path.join(home, ".zshrc"), `source "${path.join(__dirname, "..", "shell", "terminal-hub.zsh")}"\nPROMPT='> '\n`);
  const input = ["FOO=1 env echo hi-SECRET && cd /tmp", "false", " echo 空白始まり-HIDDEN", "git --version | cat", "exit", ""].join("\n");
  const r = spawnSync("zsh", ["-i"], { input, encoding: "utf8", env: { ...process.env, HOME: home, ZDOTDIR: home, TERMINAL_HUB_CMDLOG: log }, timeout: 20000 });
  assert.ok(fs.existsSync(log), "記録のファイルができる: " + r.stderr.slice(0, 200));
  const rows = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));   // 全部、正しい JSON
  assert.deepStrictEqual(rows.map((x) => x.cmds), [["echo", "cd"], ["false"], ["git", "cat"]]);
  assert.deepStrictEqual(rows.map((x) => x.exit), [0, 1, 0]);
  for (const x of rows) assert.ok(typeof x.t === "number" && x.ms >= 0 && typeof x.cwd === "string");
  assert.strictEqual(rows[0].cwd.endsWith("tmp"), true);   // 「cd /tmp」のあとの、フォルダ
  const raw = fs.readFileSync(log, "utf8");
  assert.ok(!raw.includes("SECRET") && !raw.includes("HIDDEN") && !raw.includes("hi-"), "引数・空白始まりは、記録に入らない");
  assert.strictEqual(fs.statSync(log).mode & 0o777, 0o600);
  // 読み込む側で、集計できる
  const parsed = R.readCmdlog(log, 0, Date.now() + 1000);
  assert.strictEqual(parsed.entries.length, 3);
});

test("手打ちの記録の導入・解除: 印の間だけを足し、外すと、もとの内容に戻る。二重には、入れない", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "th-inst-")); const rc = path.join(dir, "zshrc");
  const script = path.join(__dirname, "..", "install-shell-hook.sh");
  const run = (arg) => spawnSync("bash", [script, arg], { encoding: "utf8", env: { ...process.env, ZSHRC: rc, HOME: dir } });
  const orig = "export A=1\nalias ll='ls -l'\n";
  fs.writeFileSync(rc, orig);
  assert.ok(/まだ入っていません/.test(run("--check").stdout)); assert.strictEqual(fs.readFileSync(rc, "utf8"), orig, "--check は、何も変えない");
  assert.strictEqual(run("--install").status, 0);
  const after = fs.readFileSync(rc, "utf8");
  assert.ok(after.startsWith(orig) && after.includes("terminal-hub shell hook") && after.includes("terminal-hub.zsh"));
  assert.strictEqual(fs.readFileSync(rc + ".terminal-hub.bak", "utf8"), orig, "元のファイルを、バックアップする");
  run("--install"); assert.strictEqual(fs.readFileSync(rc, "utf8"), after, "二重には、足さない");
  assert.strictEqual(run("--remove").status, 0);
  assert.strictEqual(fs.readFileSync(rc, "utf8"), orig, "外すと、もとの内容に戻る");
  run("--remove"); assert.strictEqual(fs.readFileSync(rc, "utf8"), orig);
  // 末尾に改行の無いファイルでも、他の行は、壊さない
  fs.writeFileSync(rc, "export B=2"); run("--install"); run("--remove");
  assert.strictEqual(fs.readFileSync(rc, "utf8").trim(), "export B=2");
  assert.strictEqual(spawnSync("bash", [script, "--bogus"], { encoding: "utf8" }).status, 2);
});
