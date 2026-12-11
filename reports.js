// 日報・週報の、作成の流れと、保存。すべて、この Mac の、自分だけが読めるフォルダ(権限600)に置く。
//   reports/daily-YYYY-MM-DD.json   reports/weekly-YYYY-MM-DD.json(月曜の日付)
// 外へ出るのは、AI の呼び出し(伏せ字・検査のあとの内容だけ)のみ。
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const M = require("./reportmask");
const A = require("./reportai");

const bad = (msg, code = 400) => Object.assign(new Error(msg), { code });
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TEXT = 60000;

function create({ dir, exportDir, facts, settings, ai = A.create(), now = () => Date.now(), home = os.homedir() }) {
  const busy = new Set();
  const today = () => A.fmtYmd(new Date(now()));
  const checkDate = (d) => {
    if (!DATE_RE.test(String(d || ""))) throw bad("日付は YYYY-MM-DD の形で指定してください");
    const x = A.ymd(d); if (A.fmtYmd(x) !== d) throw bad("存在しない日付です");
    if (d > today()) throw bad("未来の日付は、指定できません");
    return d;
  };
  const fileOf = (kind, date) => {
    if (!["daily", "weekly"].includes(kind)) throw bad("種類は、daily か weekly です");
    return path.join(dir, `${kind}-${checkDate(date)}.json`);
  };
  const read = (kind, date) => { try { return JSON.parse(fs.readFileSync(fileOf(kind, date), "utf8")); } catch (e) { if (e.code === 400) throw e; return null; } };
  const write = (kind, date, rec) => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const f = fileOf(kind, date);
    fs.writeFileSync(f + ".tmp", JSON.stringify(rec, null, 2), { mode: 0o600 }); fs.renameSync(f + ".tmp", f);
    try { fs.chmodSync(f, 0o600); } catch {}
  };
  const lock = async (key, fn) => {
    if (busy.has(key)) throw bad("すでに作成中です。しばらく待ってください", 409);
    busy.add(key); try { return await fn(); } finally { busy.delete(key); }
  };
  const guardEdited = (old, force) => { if (old && old.editedAt && !force) throw bad("この日報は、編集してあります。作り直すと、編集した内容が消えます", 409); };

  // ------------------------------------------------------------ 日報
  async function daily(date, { template, force } = {}) {
    checkDate(date);
    return lock("daily:" + date, async () => {
      const st = settings.get(); template = ["self", "report"].includes(template) ? template : st.template;
      const old = read("daily", date); guardEdited(old, force);
      const f = await facts.facts(date, { gapMin: st.gapMin, excludeDirs: st.excludeDirs });
      const built = M.buildPayload(f, st, { home });
      if (!built.guard.ok) throw bad("機密の疑いが残っているため、AI への送信を止めました(種類: " + Object.keys(built.guard.findings).join("、") + ")。設定の「除外フォルダ」で、外せます", 409);
      let text, items = null, status = "ok", model = null, ms = 0, dropped = {}, flagged = 0;
      if (f.empty) { text = A.renderEmpty(built.payload); status = "empty"; }
      else {
        const r = await ai.generate({ payload: built.payload, kind: "daily", template, settings: st });
        const v = A.validate(r.raw, built.payload, "daily");
        items = v.items; dropped = v.dropped; flagged = v.flagged; ms = r.ms; model = st.model;
        text = A.renderDaily(built.payload, items, template);
      }
      const rec = { kind: "daily", date, status, template, createdAt: now(), editedAt: null, model, ms, text, items, dropped, flagged, payload: built.payload, masked: built.masked };
      write("daily", date, rec); return rec;
    });
  }

  // ------------------------------------------------------------ 週報(保存済みの日報だけを材料にする)
  async function weekly(anyDate, { template, force } = {}) {
    checkDate(anyDate);
    const monday = A.mondayOf(anyDate);
    return lock("weekly:" + monday, async () => {
      const st = settings.get(); template = ["self", "report"].includes(template) ? template : st.template;
      const old = read("weekly", monday); guardEdited(old, force);
      const days = [];
      for (let i = 0; i < 7; i++) {
        const d = A.addDays(monday, i); if (d > today()) break;
        const r = read("daily", d);
        if (r && r.status === "ok" && r.payload) days.push({ date: d, rec: r });
      }
      if (!days.length) throw bad("この週には、作成済みの日報が、ありません。先に、日ごとの日報を作ってください", 409);
      // 合計は、日報の数字を、サーバーが足す(AI には、計算させない)
      const projects = new Map();
      for (const { date, rec } of days) for (const p of rec.payload.projects || []) {
        const x = projects.get(p.name) || { name: p.name, minutes: 0, commits: 0, fails: 0, days: 0 };
        x.minutes += p.minutes; x.commits += (p.commits || []).length; x.fails += p.fails || 0; x.days++; projects.set(p.name, x);
      }
      const plist = [...projects.values()].sort((a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name)).map((p, i) => ({ id: "w" + (i + 1), ...p }));
      const totals = { minutes: days.reduce((s, x) => s + (x.rec.payload.totals.minutes || 0), 0), commits: days.reduce((s, x) => s + (x.rec.payload.totals.commits || 0), 0), fails: days.reduce((s, x) => s + (x.rec.payload.totals.fails || 0), 0), days: days.length };
      // 材料: 日ごとの、確認・編集のあとの本文(保存した文章)。もう一度、伏せ字を通す
      const payload = {
        weekStart: monday, totals, projects: plist.map(({ id, name, minutes, days: n, commits }) => ({ id, name: M.maskText(name, { home }).text, minutes, days: n, commits })),
        days: days.map(({ date, rec }) => ({ id: "d:" + date, date, minutes: rec.payload.totals.minutes, text: M.maskText(String(rec.text || "").slice(0, 4000), { home }).text })),
      };
      const guard = M.guard(payload, { home });
      if (!guard.ok) throw bad("機密の疑いが残っているため、AI への送信を止めました(種類: " + Object.keys(guard.findings).join("、") + ")", 409);
      const r = await ai.generate({ payload, kind: "weekly", template, settings: st });
      const v = A.validate(r.raw, payload, "weekly");
      const text = A.renderWeekly({ ...payload, projects: plist }, v.items, template);
      const rec = { kind: "weekly", date: monday, status: "ok", template, createdAt: now(), editedAt: null, model: st.model, ms: r.ms, text, items: v.items, dropped: v.dropped, flagged: v.flagged, payload, masked: { total: 0, byKind: {} } };
      write("weekly", monday, rec); return rec;
    });
  }

  // ------------------------------------------------------------ 取り出し・編集・削除・一覧
  const get = (kind, date) => { const r = read(kind, kind === "weekly" ? A.mondayOf(checkDate(date)) : date); if (!r) throw bad("見つかりません", 404); return r; };
  function edit(kind, date, text) {
    if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT) throw bad("本文が、空か、長すぎます");
    const d = kind === "weekly" ? A.mondayOf(checkDate(date)) : date;
    const r = read(kind, d); if (!r) throw bad("見つかりません", 404);
    r.text = text; r.editedAt = now(); write(kind, d, r); return r;
  }
  function remove(kind, date) {
    const f = fileOf(kind, kind === "weekly" ? A.mondayOf(checkDate(date)) : date);
    if (!fs.existsSync(f)) throw bad("見つかりません", 404);
    fs.unlinkSync(f); return { ok: true };
  }
  function list({ q = "", limit = 60 } = {}) {
    let names = []; try { names = fs.readdirSync(dir).filter((n) => /^(daily|weekly)-\d{4}-\d{2}-\d{2}\.json$/.test(n)); } catch {}
    const needle = String(q || "").trim().toLowerCase();
    const out = [];
    for (const n of names) {
      let r; try { r = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")); } catch { continue; }
      if (needle && !String(r.text || "").toLowerCase().includes(needle) && !r.date.includes(needle)) continue;
      out.push({ kind: r.kind, date: r.date, status: r.status, template: r.template, createdAt: r.createdAt, editedAt: r.editedAt, minutes: r.kind === "weekly" ? r.payload.totals.minutes : (r.payload && r.payload.totals ? r.payload.totals.minutes : 0), projects: ((r.payload && r.payload.projects) || []).map((p) => p.name).slice(0, 4) });
    }
    return out.sort((a, b) => (b.date + b.kind).localeCompare(a.date + a.kind)).slice(0, Math.min(200, Math.max(1, Number(limit) || 60)));
  }

  // Markdown のファイルとして、書き出す(アプリの窓では、ブラウザのダウンロードが効かない恐れがあるため)。
  // 場所は exportDir(既定: ホームの「Terminal Hub 日報」)。ファイル名は、種類と日付だけで決まる(利用者の入力は、使わない)。
  function exportMd(kind, date) {
    if (!exportDir) throw bad("書き出し先が、設定されていません", 409);
    const r = get(kind, date);
    const name = `${kind === "weekly" ? "週報" : "日報"}-${r.date}.md`;
    fs.mkdirSync(exportDir, { recursive: true, mode: 0o700 });
    const f = path.join(exportDir, name);
    fs.writeFileSync(f + ".tmp", String(r.text || ""), { mode: 0o600 }); fs.renameSync(f + ".tmp", f);
    return { file: f, name, shown: f.startsWith(home + "/") ? "~" + f.slice(home.length) : f };
  }

  return { daily, weekly, get, edit, remove, list, today, exportMd };
}

module.exports = { create };
