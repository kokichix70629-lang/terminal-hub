// 「手元に保存」(git commit)の補助。未保存の変更を、確認してから、手元の履歴に、1回のコミットとして残す。
// - GitHub などへは、送らない(push はしない)。手元の履歴にだけ、残る
// - 保存する前に、保存するファイルの一覧を見せる。鍵やパスワードが入っていそうなファイルなどは、自動で外す(外したものは、そのまま残る)
// - 対象は、ホームの中にある、git のプロジェクトのいちばん上のフォルダだけ。コミットのときに、渡した一覧のファイルだけを入れる
//   (すでに、ほかのファイルを git add していても、それは、今回のコミットに、入れない)
// - フック(pre-commit など)は、動かさない(--no-verify)。「とにかく、手元に残す」ための操作なので、検査で止まらないようにするため
const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

const MAX_FILES = 3000;                 // これを超えると、ふつうは、.gitignore の書き忘れ(ライブラリや生成物)。保存せずに、知らせる
const MAX_SHOW = 40, MAX_SHOW_SKIPPED = 20;
const BIG = 20 * 1024 * 1024;           // 20MB を超えるファイルは、外す
const MAX_MESSAGE = 200;

const bad = (m, code = 400) => Object.assign(new Error(m), { code });

/* ---------- 解析と判定(git を動かさずに、試験できる部分) ---------- */

// git status --porcelain=v1 -z の出力。各項目は「XY ファイル名」で、名前が変わったもの(R / C)だけ、次に、元の名前が続く
function parseStatusZ(text) {
  const parts = String(text).split("\0"), out = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]; if (p.length < 4 || p[2] !== " ") continue;
    const x = p[0], y = p[1], file = p.slice(3);
    if (x === "R" || x === "C" || y === "R" || y === "C") i++;     // 元の名前は、使わない(新しい名前だけを、入れる)
    out.push({ x, y, path: file });
  }
  return out;
}

const CONFLICT = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
const isConflict = (e) => CONFLICT.has(e.x + e.y);
const isDeleted = (e) => e.x === "D" || e.y === "D";
const labelOf = (e) => (e.x === "?" ? "新規" : isDeleted(e) ? "削除" : e.x === "A" || e.y === "A" ? "追加" : "変更");

// 鍵・パスワード・認証情報に見えるもの、保存しないほうがよいものを、外す。理由を返す(外さないなら、空)
function skipReason(file, size = 0) {
  const segs = String(file).split("/"), base = segs[segs.length - 1], lower = base.toLowerCase();
  const SECRET = "鍵やパスワードが入っていることがあるため";
  if (lower === ".env" || (lower.startsWith(".env.") && !/\.(example|sample|template)$/.test(lower))) return SECRET;
  if (/\.(pem|key|p12|pfx|jks|keystore)$/.test(lower)) return SECRET;
  if (/^id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$)/.test(lower)) return SECRET;
  if (/^(\.npmrc|\.netrc|\.git-credentials|\.pypirc)$/.test(lower)) return SECRET;
  if (/^credentials(\.|$)/.test(lower) || /^service[-_]?account.*\.json$/.test(lower) || lower.includes("secret")) return SECRET;
  if (segs.includes("node_modules")) return "ライブラリの置き場のため(ふつうは、保存しません)";
  if (lower === ".ds_store") return "Mac が自動で作るファイルのため";
  if (size > BIG) return "大きいファイル(20MB 超)のため";
  return "";
}

// 保存してよいものと、外すものに分ける。sizeOf(相対パス) は、ファイルの大きさ(なければ 0)
function classify(entries, sizeOf = () => 0) {
  const include = [], skipped = [];
  for (const e of entries) {
    const why = isDeleted(e) ? "" : skipReason(e.path, sizeOf(e.path));
    (why ? skipped : include).push(why ? { path: e.path, reason: why, label: labelOf(e) } : { path: e.path, label: labelOf(e) });
  }
  return { include, skipped };
}

const defaultMessage = (now = new Date()) => {
  const p = (n) => String(n).padStart(2, "0");
  return `作業の保存 ${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}`;
};
function cleanMessage(input, now) {
  const m = String(input == null ? "" : input).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (m.length > MAX_MESSAGE) throw bad(`メッセージは、${MAX_MESSAGE}文字までです`);
  return m || defaultMessage(now);
}

/* ---------- git の実行 ---------- */

function git(dir, args, { input, ms = 15000 } = {}) {
  return new Promise((resolve) => {
    const c = execFile("git", ["--no-optional-locks", "-C", dir, ...args], { timeout: ms, maxBuffer: 32 * 1024 * 1024, encoding: "utf8", env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat" } },
      (err, out, errOut) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: out || "", err: errOut || "", timedOut: !!(err && err.killed) }));
    if (input != null) c.stdin.end(input); else if (c.stdin) c.stdin.end();
  });
}

function create({ resolveDir, now = () => new Date() }) {
  const busy = new Set();

  // 対象のフォルダを確かめる: ホームの中・git のいちばん上のフォルダ(中のフォルダを指して、親のリポジトリを保存してしまわない)
  async function target(input) {
    const abs = resolveDir(input);
    const top = (await git(abs, ["rev-parse", "--show-toplevel"])).out.trim();
    if (!top) throw bad("git のプロジェクトではありません");        // 空の文字を realpath にかけると、「いまのフォルダ」になってしまうので、先に断る
    let realTop = ""; try { realTop = fs.realpathSync(top); } catch {}
    if (!realTop) throw bad("git のプロジェクトではありません");
    if (realTop !== abs) throw bad("プロジェクトの、いちばん上のフォルダを指定してください");
    return abs;
  }

  async function inspect(abs) {
    const gd = (await git(abs, ["rev-parse", "--git-dir"])).out.trim();
    const gitDir = path.resolve(abs, gd);
    const st = await git(abs, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { ms: 20000 });
    if (st.code !== 0) throw bad("変更を調べられませんでした", 500);
    const entries = parseStatusZ(st.out);
    const branch = (await git(abs, ["symbolic-ref", "-q", "--short", "HEAD"])).out.trim();
    let blocked = "";
    if (["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "BISECT_LOG"].some((f) => fs.existsSync(path.join(gitDir, f)))) blocked = "マージや、リベースの途中です。先に、その操作を終えてください";
    else if (entries.some(isConflict)) blocked = "競合(ぶつかり)が残っています。先に、解決してください";
    else if (!branch) blocked = "どのブランチにも入っていない状態(detached HEAD)です。ブランチに入ってから、保存してください";
    else if (entries.length > MAX_FILES) blocked = `変更が ${entries.length} 件あり、多すぎます。ライブラリや生成物が入っていないか、.gitignore を確認してください`;
    return { entries, branch, blocked };
  }

  // 保存の前の確認用: 何も変えない
  async function preview(input) {
    const abs = await target(input);
    const { entries, branch, blocked } = await inspect(abs);
    const sizeOf = (rel) => { try { return fs.statSync(path.join(abs, rel)).size; } catch { return 0; } };
    const { include, skipped } = classify(entries.length > MAX_FILES ? [] : entries, sizeOf);
    return {
      name: path.basename(abs), branch, blocked, defaultMessage: defaultMessage(now()),
      count: include.length, files: include.slice(0, MAX_SHOW),
      skippedCount: skipped.length, skipped: skipped.slice(0, MAX_SHOW_SKIPPED),
    };
  }

  // 保存: 見せた一覧と、同じ規則で、調べ直してから、そのファイルだけを、1回のコミットにする
  async function commit(input, message) {
    const abs = await target(input);
    if (busy.has(abs)) throw bad("いま、保存中です。少し待ってください", 409);
    busy.add(abs);
    try {
      const msg = cleanMessage(message, now());
      const { entries, blocked } = await inspect(abs);
      if (blocked) throw bad(blocked);
      const sizeOf = (rel) => { try { return fs.statSync(path.join(abs, rel)).size; } catch { return 0; } };
      const { include, skipped } = classify(entries, sizeOf);
      if (!include.length) throw bad(skipped.length ? "保存できるファイルが、ありません(鍵などの外したファイルだけが、残っています)" : "保存する変更は、ありません");
      const list = include.map((f) => f.path).join("\0") + "\0";
      const add = await git(abs, ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], { input: list, ms: 60000 });
      if (add.code !== 0) throw bad("ファイルを、保存の対象に入れられませんでした: " + add.err.trim().split("\n")[0].slice(0, 120), 500);
      // 「-- パス」で、渡したファイルだけを、コミットする(ほかに、add 済みのものは、入れない)
      const cm = await git(abs, ["commit", "--no-verify", "-m", msg, "--pathspec-from-file=-", "--pathspec-file-nul"], { input: list, ms: 60000 });
      if (cm.code !== 0) {
        const why = (cm.err + cm.out).trim();
        if (/user\.(name|email)|Please tell me who you are|empty ident/i.test(why)) throw bad("git の名前とメールが、設定されていません(git config --global user.name / user.email)");
        throw bad("保存できませんでした: " + (why.split("\n").find((l) => l.trim()) || "").slice(0, 140), 500);
      }
      const hash = (await git(abs, ["rev-parse", "--short", "HEAD"])).out.trim();
      return { ok: true, hash, count: include.length, skippedCount: skipped.length, message: msg };
    } finally { busy.delete(abs); }
  }

  return { preview, commit };
}

module.exports = { create, parseStatusZ, classify, skipReason, cleanMessage, defaultMessage, labelOf, MAX_FILES, BIG };
