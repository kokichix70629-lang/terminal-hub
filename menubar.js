// メニューバー(デスクトップアプリの、画面上部の常駐アイコン)に出す、短い状況の文字。
// 形(1行目 = 数字、2行目からは、起動台の登録を、1行に1件):
//   w=1 idle=2 open=3
//   L<TAB>12ab34cd<TAB>HPのサイト
// タブの題名や、フォルダ・依頼文は、含めない(画面の上に出るので、最小限にする)。
const clean = (s) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);

function format(openTabs, launcherList, max = 8) {
  const open = Array.isArray(openTabs) ? openTabs : [];
  const claude = open.filter((t) => t && t.kind === "claude");
  const w = claude.filter((t) => t.status === "busy").length;
  const lines = [`w=${w} idle=${claude.length - w} open=${open.length}`];
  for (const l of (Array.isArray(launcherList) ? launcherList : []).filter((x) => x && x.exists && /^[0-9a-f]{8}$/.test(x.id)).slice(0, max)) {
    const name = clean(l.name); if (name) lines.push(`L\t${l.id}\t${name}`);
  }
  return lines.join("\n") + "\n";
}

module.exports = { format, clean };
