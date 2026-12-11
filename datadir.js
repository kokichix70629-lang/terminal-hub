// データフォルダの権限を、自分だけにする。ファイルは 600、フォルダ(日報の reports など)は 700。
// フォルダを 600 にすると、中に入れなくなり、保存できなくなる(起動時の処理が、以前、そうなっていた)。
"use strict";
const fs = require("fs");
const path = require("path");

function harden(dir, depth = 0) {
  try { fs.chmodSync(dir, 0o700); } catch { return; }
  let names = []; try { names = fs.readdirSync(dir); } catch { return; }
  for (const f of names) {
    const p = path.join(dir, f);
    try {
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) continue;                       // リンクの先は、触らない
      if (st.isDirectory()) { if (depth < 2) harden(p, depth + 1); else fs.chmodSync(p, 0o700); }
      else fs.chmodSync(p, 0o600);
    } catch {}
  }
}

module.exports = { harden };
