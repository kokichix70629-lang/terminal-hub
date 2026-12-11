// 起動台: よく使う作業(フォルダ + コマンド)を登録して、ボタン1つで、新しい Terminal のタブに起動する。
// - 登録は、画面から、自分で追加・編集・削除できる。保存先: ~/.terminal-hub/launchers.json(自分だけが読める)
// - 起動する命令は、保存した記録から作る。画面から送られるのは、「どの登録を起動するか」の id だけ(命令の文字列は、送らない)
// - フォルダは、ホームの中だけ。コマンドは、1行だけ(改行・制御文字は、受け付けない)
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const MAX_ITEMS = 40;
const MAX_NAME = 40;
const MAX_COMMAND = 400;

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;   // シェル用の、安全な引用
const bad = (msg) => Object.assign(new Error(msg), { code: 400 });

function create({ file, home = os.homedir(), exists } = {}) {
  const HOME = fs.existsSync(home) ? fs.realpathSync(home) : home;
  let items = [];
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); if (Array.isArray(j)) items = j.filter(isItem).slice(0, MAX_ITEMS); } catch {}

  function isItem(x) { return x && typeof x.id === "string" && /^[0-9a-f]{8}$/.test(x.id) && typeof x.name === "string" && typeof x.dir === "string" && typeof x.command === "string"; }

  const short = (abs) => (abs === HOME ? "~" : abs.startsWith(HOME + path.sep) ? "~" + abs.slice(HOME.length) : abs);

  // 「~/foo」「/Users/me/foo」→ 絶対パス。ホームの外・存在しない・フォルダでない、は、拒否
  function resolveDir(input) {
    let p = String(input == null ? "" : input).trim();
    if (!p) throw bad("フォルダを入れてください");
    if (p.length > 300 || /[\0\r\n]/.test(p)) throw bad("フォルダの指定が、正しくありません");
    if (p === "~") p = HOME; else if (p.startsWith("~/")) p = path.join(HOME, p.slice(2));
    if (!path.isAbsolute(p)) throw bad("フォルダは、「~/フォルダ名」の形で入れてください");
    let real;
    try { real = fs.realpathSync(p); } catch { throw bad("そのフォルダは、見つかりません"); }
    if (real !== HOME && !real.startsWith(HOME + path.sep)) throw bad("ホームの外のフォルダは、登録できません");
    if (real === HOME) throw bad("ホームそのものは、登録できません。中のフォルダを指定してください");
    let st; try { st = fs.statSync(real); } catch { throw bad("そのフォルダは、見つかりません"); }
    if (!st.isDirectory()) throw bad("フォルダではありません");
    return real;
  }

  function clean({ name, dir, command }) {
    const n = String(name == null ? "" : name).replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    if (!n) throw bad("名前を入れてください");
    if (n.length > MAX_NAME) throw bad(`名前は、${MAX_NAME}文字までです`);
    const c = String(command == null ? "" : command).trim();
    if (c.length > MAX_COMMAND) throw bad(`コマンドは、${MAX_COMMAND}文字までです`);
    if (/[\u0000-\u001f\u007f]/.test(c)) throw bad("コマンドは、1行だけにしてください(改行は、使えません)");
    return { name: n, dir: short(resolveDir(dir)), command: c };
  }

  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file + ".tmp", JSON.stringify(items, null, 2), { mode: 0o600 });
    fs.renameSync(file + ".tmp", file); try { fs.chmodSync(file, 0o600); } catch {}
  };

  const view = (it) => {
    const abs = it.dir === "~" ? HOME : it.dir.startsWith("~/") ? path.join(HOME, it.dir.slice(2)) : it.dir;
    return { id: it.id, name: it.name, dir: it.dir, command: it.command, exists: exists ? exists(abs) : fs.existsSync(abs), abs };
  };

  return {
    list: () => items.map(view),
    get: (id) => { const it = items.find((x) => x.id === id); return it ? view(it) : null; },
    add(body) {
      if (items.length >= MAX_ITEMS) throw bad(`登録は、${MAX_ITEMS}件までです`);
      const it = { id: crypto.randomBytes(4).toString("hex"), ...clean(body || {}) };
      items.push(it); save(); return view(it);
    },
    update(id, body) {
      const i = items.findIndex((x) => x.id === id); if (i < 0) throw Object.assign(new Error("見つかりません"), { code: 404 });
      items[i] = { id, ...clean(body || {}) }; save(); return view(items[i]);
    },
    remove(id) { const n = items.length; items = items.filter((x) => x.id !== id); if (items.length !== n) save(); return items.length !== n; },
    move(id, dir) {   // dir: -1(上へ) / +1(下へ)
      const i = items.findIndex((x) => x.id === id), j = i + (dir < 0 ? -1 : 1);
      if (i < 0 || j < 0 || j >= items.length) return false;
      [items[i], items[j]] = [items[j], items[i]]; save(); return true;
    },
    // 起動する命令: 保存した記録からだけ作る
    runOf(id) {
      const it = items.find((x) => x.id === id); if (!it) return null;
      const v = view(it); if (!v.exists) throw bad("フォルダが見つかりません。登録を、直してください");
      return { title: `起動台・${it.name}`, cmd: `cd ${q(v.abs)}${it.command ? ` && ${it.command}` : ""}`, abs: v.abs };
    },
    resolveDir,
    short,
  };
}

// フォルダの中身から、よくあるコマンドを、おすすめする
function suggest(abs) {
  const has = (f) => { try { return fs.existsSync(path.join(abs, f)); } catch { return false; } };
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(abs, "package.json"), "utf8"));
    const sc = (pkg && pkg.scripts) || {};
    const pm = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : has("bun.lockb") || has("bun.lock") ? "bun run" : "npm run";
    for (const k of ["dev", "start", "serve"]) if (typeof sc[k] === "string") return { command: k === "start" && pm === "npm run" ? "npm start" : `${pm} ${k}`, label: `開発サーバー(${k})` };
  } catch {}
  if (has("Cargo.toml")) return { command: "cargo run", label: "Rust(cargo run)" };
  if (has("manage.py")) return { command: "python3 manage.py runserver", label: "Django" };
  return { command: "claude", label: "Claude を開く" };
}

module.exports = { create, suggest, q, MAX_ITEMS, MAX_NAME, MAX_COMMAND };
