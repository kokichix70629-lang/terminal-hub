// Google カレンダーの予定を、ホームに出す。見るだけ(予定の追加・変更は、しない)。
// - つなぎ方: Google カレンダーの「iCal 形式の非公開アドレス」を、1回、貼る。ログインや、Google 側の開発者設定は、要らない。
// - そのアドレスは、知っている人が誰でも予定を見られる「鍵」。この Mac の中(~/.terminal-hub/calendar.json、自分だけが読める)にだけ置き、
//   画面や API には、一切、返さない(「つながっている」という事実だけを返す)。外へ送るのも、Google への取得だけ。
// - 取得先は、https://calendar.google.com/calendar/ical/….ics だけ。ほかの宛先は、受け付けない(アドレスを悪用した、内部への接続を防ぐ)。
const fs = require("fs");
const path = require("path");
const https = require("https");

const TTL = 5 * 60 * 1000;        // 取得し直すまでの間隔
const MAX_BYTES = 8 * 1024 * 1024; // 大きすぎるファイルは、読まない
const TIMEOUT = 15000;
const WINDOW_DAYS = 8;             // 今日から、何日先まで見るか
const MAX_PERIODS = 4000;          // 繰り返しの展開の上限(暴走を防ぐ)

/* ---------------- アドレスの検査 ---------------- */
function checkUrl(raw) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch { return null; }
  if (u.protocol !== "https:" || u.hostname !== "calendar.google.com" || u.port || u.username || u.password) return null;
  if (!u.pathname.startsWith("/calendar/ical/") || !u.pathname.endsWith(".ics")) return null;
  return u.toString();
}

/* ---------------- 取得 ---------------- */
function fetchText(urlStr, hops = 0) {
  return new Promise((resolve, reject) => {
    const u = checkUrl(urlStr);
    if (!u) return reject(new Error("アドレスの形が、違います"));
    const req = https.get(u, { headers: { "User-Agent": "terminal-hub", Accept: "text/calendar" }, timeout: TIMEOUT }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 2) {
        res.resume();
        let next; try { next = new URL(res.headers.location, u).toString(); } catch { return reject(new Error("取得できませんでした")); }
        return fetchText(next, hops + 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(res.statusCode === 404 ? "アドレスが、正しくないか、無効になっています" : `取得できませんでした(${res.statusCode})`)); }
      let n = 0; const chunks = [];
      res.on("data", (c) => { n += c.length; if (n > MAX_BYTES) { req.destroy(new Error("ファイルが大きすぎます")); } else chunks.push(c); });
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("時間内に、取得できませんでした")));
    req.on("error", (e) => reject(new Error(e.message && /大きすぎ|時間内/.test(e.message) ? e.message : "取得できませんでした(ネットワークを確認してください)")));
  });
}

/* ---------------- 時刻の変換(タイムゾーン) ---------------- */
const localTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const dtfCache = new Map();
function offsetMs(tz, utcMs) {   // その瞬間の、UTC との差(ミリ秒)
  let f = dtfCache.get(tz);
  if (!f) { f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }); dtfCache.set(tz, f); }
  const o = {}; for (const p of f.formatToParts(new Date(utcMs))) o[p.type] = +p.value;
  return Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute, o.second) - Math.floor(utcMs / 1000) * 1000;
}
function wallToUtc(tz, y, mo, d, h, mi, s) {   // その土地の「壁の時計」の時刻 → UTC
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let utc = guess - offsetMs(tz, guess);
  const again = offsetMs(tz, utc);
  if (again !== guess - utc) utc = guess - again;
  return utc;
}
const validTz = (tz) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };

/* ---------------- iCal の読み取り ---------------- */
function unfold(text) { return String(text).replace(/\r\n|\r/g, "\n").replace(/\n[ \t]/g, "").split("\n"); }
const unesc = (v) => String(v).replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1").trim();

function parseLine(line) {
  const i = line.indexOf(":"); if (i < 0) return null;
  const head = line.slice(0, i), value = line.slice(i + 1);
  const parts = head.split(";"), name = parts[0].toUpperCase(), params = {};
  for (const p of parts.slice(1)) { const j = p.indexOf("="); if (j > 0) params[p.slice(0, j).toUpperCase()] = p.slice(j + 1).replace(/^"|"$/g, ""); }
  return { name, params, value };
}

// 日時の値 → { utc, y, mo, d, allDay }(allDay は、日付だけの値)
function parseDate(value, params, tz) {
  const m = String(value).trim().match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  if (m[4] === undefined) return { allDay: true, y, mo, d, utc: wallToUtc(tz, y, mo, d, 0, 0, 0) };
  const [h, mi, s] = [+m[4], +m[5], +m[6]];
  if (m[7]) return { allDay: false, y, mo, d, h, mi, s, utc: Date.UTC(y, mo - 1, d, h, mi, s), tz: "UTC" };
  const ev = params.TZID && validTz(params.TZID) ? params.TZID : tz;
  return { allDay: false, y, mo, d, h, mi, s, utc: wallToUtc(ev, y, mo, d, h, mi, s), tz: ev };
}

function parseDuration(v) {
  const m = String(v).match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  return sign * (((+m[2] || 0) * 7 + (+m[3] || 0)) * 86400 + (+m[4] || 0) * 3600 + (+m[5] || 0) * 60 + (+m[6] || 0)) * 1000;
}

function parseRule(v) {
  const r = {}; for (const kv of String(v).split(";")) { const j = kv.indexOf("="); if (j > 0) r[kv.slice(0, j).toUpperCase()] = kv.slice(j + 1); }
  return r;
}

function parseICS(text, tz = localTz()) {
  const events = []; let cur = null;
  for (const line of unfold(text)) {
    if (line === "BEGIN:VEVENT") { cur = { exdates: [], props: {} }; continue; }
    if (line === "END:VEVENT") { if (cur && cur.start) events.push(cur); cur = null; continue; }
    if (!cur) continue;
    const p = parseLine(line); if (!p) continue;
    switch (p.name) {
      case "DTSTART": cur.start = parseDate(p.value, p.params, tz); break;
      case "DTEND": cur.end = parseDate(p.value, p.params, tz); break;
      case "DURATION": cur.duration = parseDuration(p.value); break;
      case "SUMMARY": cur.title = unesc(p.value); break;
      case "LOCATION": cur.location = unesc(p.value); break;
      case "UID": cur.uid = p.value.trim(); break;
      case "STATUS": cur.status = p.value.trim().toUpperCase(); break;
      case "RRULE": cur.rule = parseRule(p.value); break;
      case "RECURRENCE-ID": cur.recId = parseDate(p.value, p.params, tz); break;
      case "EXDATE": for (const v of p.value.split(",")) { const d = parseDate(v, p.params, tz); if (d) cur.exdates.push(d); } break;
      default: break;
    }
  }
  return events;
}

/* ---------------- 繰り返しの展開 ---------------- */
const DAYS = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();   // m: 1〜12
const dow = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
const addDays = (y, m, d, n) => { const t = new Date(Date.UTC(y, m - 1, d + n)); return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() }; };

function byDayList(rule) {
  return rule.BYDAY ? rule.BYDAY.split(",").map((x) => { const m = x.match(/^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/); return m ? { n: m[1] ? +m[1] : 0, wd: DAYS[m[2]] } : null; }).filter(Boolean) : [];
}
function nthWeekday(y, m, n, wd) {   // その月の、n 番目(負は、後ろから)の、ある曜日の「日」
  const days = []; for (let d = 1; d <= dim(y, m); d++) if (dow(y, m, d) === wd) days.push(d);
  const i = n > 0 ? n - 1 : days.length + n;
  return days[i];
}

// 1つの繰り返しの予定から、[from, to) に重なる回を、取り出す
function expand(ev, from, to, tz) {
  const s = ev.start;
  const out = [];
  const allDay = s.allDay;
  let durMs, durDays = 0;
  if (allDay) {
    const e = ev.end || addDays(s.y, s.mo, s.d, 1);
    durDays = Math.max(1, Math.round((Date.UTC(e.y, e.mo - 1, e.d) - Date.UTC(s.y, s.mo - 1, s.d)) / 86400000));
  } else {
    durMs = ev.end ? Math.max(0, ev.end.utc - s.utc) : (ev.duration != null ? ev.duration : 0);
  }
  const evTz = allDay ? tz : (s.tz && s.tz !== "UTC" ? s.tz : (s.tz === "UTC" ? "UTC" : tz));
  const make = (y, mo, d) => {
    const utc = allDay ? wallToUtc(tz, y, mo, d, 0, 0, 0) : (evTz === "UTC" ? Date.UTC(y, mo - 1, d, s.h, s.mi, s.s) : wallToUtc(evTz, y, mo, d, s.h, s.mi, s.s));
    const end = allDay ? (() => { const e = addDays(y, mo, d, durDays); return wallToUtc(tz, e.y, e.mo, e.d, 0, 0, 0); })() : utc + durMs;
    return { start: utc, end, allDay, key: allDay ? `d${y}${mo}${d}` : `t${utc}` };
  };
  const excluded = new Set(ev.exdates.map((x) => (allDay ? `d${x.y}${x.mo}${x.d}` : `t${x.utc}`)));
  const push = (o) => { if (o.end > from && o.start < to && !excluded.has(o.key)) out.push(o); };

  if (!ev.rule) { push(make(s.y, s.mo, s.d)); return out; }

  const r = ev.rule, freq = r.FREQ, interval = Math.max(1, +r.INTERVAL || 1), count = r.COUNT ? +r.COUNT : 0;
  let until = Infinity;
  if (r.UNTIL) { const u = parseDate(r.UNTIL, {}, tz); if (u) until = u.allDay ? wallToUtc(tz, u.y, u.mo, u.d, 23, 59, 59) : u.utc; }
  const bd = byDayList(r);
  const bmd = r.BYMONTHDAY ? r.BYMONTHDAY.split(",").map(Number) : [];
  const bm = r.BYMONTH ? r.BYMONTH.split(",").map(Number) : [];
  let made = 0;

  // 期間(日・週・月・年)ごとに、候補の日を出す。窓より前は、COUNT がないときだけ、飛ばす
  const base = Date.UTC(s.y, s.mo - 1, s.d), wstart = new Date(from - 86400000 * 2);
  const periodsBefore = (unit) => {
    const diffDays = Math.floor((Date.UTC(wstart.getUTCFullYear(), wstart.getUTCMonth(), wstart.getUTCDate()) - base) / 86400000);
    if (unit === "d") return Math.floor(diffDays / interval);
    if (unit === "w") return Math.floor(diffDays / 7 / interval);
    if (unit === "m") return Math.floor(((wstart.getUTCFullYear() - s.y) * 12 + (wstart.getUTCMonth() + 1 - s.mo)) / interval);
    return Math.floor((wstart.getUTCFullYear() - s.y) / interval);
  };
  const unit = { DAILY: "d", WEEKLY: "w", MONTHLY: "m", YEARLY: "y" }[freq];
  if (!unit) { push(make(s.y, s.mo, s.d)); return out; }
  let k = count ? 0 : Math.max(0, periodsBefore(unit) - 1);

  for (let n = 0; n < MAX_PERIODS; n++, k++) {
    let days = [];   // {y,mo,d}
    if (unit === "d") {
      const t = addDays(s.y, s.mo, s.d, k * interval);
      if ((!bd.length || bd.some((x) => x.wd === dow(t.y, t.mo, t.d))) && (!bm.length || bm.includes(t.mo))) days.push(t);
    } else if (unit === "w") {
      const wd0 = (dow(s.y, s.mo, s.d) + 6) % 7;                 // 月曜始まり
      const ws = addDays(s.y, s.mo, s.d, -wd0 + k * interval * 7);
      const wds = bd.length ? bd.map((x) => x.wd) : [dow(s.y, s.mo, s.d)];
      for (const wd of [...new Set(wds)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))) days.push(addDays(ws.y, ws.mo, ws.d, (wd + 6) % 7));
    } else if (unit === "m") {
      const total = s.y * 12 + (s.mo - 1) + k * interval, y = Math.floor(total / 12), m = (total % 12) + 1;
      if (bm.length && !bm.includes(m)) continue;
      if (bd.length) { for (const x of bd) { const d = x.n ? nthWeekday(y, m, x.n, x.wd) : null; if (d) days.push({ y, mo: m, d }); else if (!x.n) for (let dd = 1; dd <= dim(y, m); dd++) if (dow(y, m, dd) === x.wd) days.push({ y, mo: m, d: dd }); } }
      else for (const d0 of (bmd.length ? bmd : [s.d])) { const d = d0 < 0 ? dim(y, m) + 1 + d0 : d0; if (d >= 1 && d <= dim(y, m)) days.push({ y, mo: m, d }); }
    } else {
      const y = s.y + k * interval;
      for (const m of (bm.length ? bm : [s.mo])) {
        if (bd.length) { for (const x of bd) { const d = x.n ? nthWeekday(y, m, x.n, x.wd) : null; if (d) days.push({ y, mo: m, d }); } }
        else for (const d0 of (bmd.length ? bmd : [s.d])) { const d = d0 < 0 ? dim(y, m) + 1 + d0 : d0; if (d >= 1 && d <= dim(y, m)) days.push({ y, mo: m, d }); }
      }
    }
    days.sort((a, b) => Date.UTC(a.y, a.mo - 1, a.d) - Date.UTC(b.y, b.mo - 1, b.d));
    let beyond = false;
    for (const t of days) {
      if (Date.UTC(t.y, t.mo - 1, t.d) < base) continue;       // 最初の日より前は、数えない
      const o = make(t.y, t.mo, t.d);
      if (o.start > until) { beyond = true; break; }
      made++;
      push(o);
      if (count && made >= count) return out;
      if (o.start >= to) { beyond = true; break; }
    }
    if (beyond) break;
    // 次の期間の最初の日が、すでに窓の外なら、終わり
    const nextStart = (() => {
      if (unit === "d") { const t = addDays(s.y, s.mo, s.d, (k + 1) * interval); return Date.UTC(t.y, t.mo - 1, t.d); }
      if (unit === "w") { const t = addDays(s.y, s.mo, s.d, -((dow(s.y, s.mo, s.d) + 6) % 7) + (k + 1) * interval * 7); return Date.UTC(t.y, t.mo - 1, t.d); }
      if (unit === "m") { const total = s.y * 12 + (s.mo - 1) + (k + 1) * interval; return Date.UTC(Math.floor(total / 12), total % 12, 1); }
      return Date.UTC(s.y + (k + 1) * interval, 0, 1);
    })();
    if (nextStart - 86400000 > to) break;
  }
  return out;
}

// 全体: 予定の一覧(繰り返し・例外・取り消しを、反映した形)を、[from, to) の間で出す
function between(events, from, to, tz = localTz()) {
  const overridden = new Set();
  for (const e of events) if (e.recId && e.uid) overridden.add(`${e.uid}|${e.recId.allDay ? `d${e.recId.y}${e.recId.mo}${e.recId.d}` : `t${e.recId.utc}`}`);
  const list = [];
  for (const e of events) {
    if (e.status === "CANCELLED") continue;
    let occ;
    try { occ = expand(e, from, to, tz); } catch { continue; }
    for (const o of occ) {
      if (!e.recId && e.uid && overridden.has(`${e.uid}|${o.key}`)) continue;   // 例外に差し替えられた回
      list.push({ title: e.title || "(題名なし)", location: e.location || "", start: o.start, end: o.end, allDay: o.allDay });
    }
  }
  list.sort((a, b) => a.start - b.start || a.end - b.end);
  return list;
}

/* ---------------- 保存と、画面向けの形 ---------------- */
function create({ file, fetcher = fetchText, tz = localTz() } = {}) {
  let url = null, events = [], fetchedAt = 0, error = "", inflight = null;
  try { url = checkUrl(JSON.parse(fs.readFileSync(file, "utf8")).url); } catch {}

  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file + ".tmp", JSON.stringify({ url }), { mode: 0o600 });
    fs.renameSync(file + ".tmp", file); try { fs.chmodSync(file, 0o600); } catch {}
  };

  async function refresh(force = false) {
    if (!url) return;
    if (!force && fetchedAt && Date.now() - fetchedAt < TTL) return;
    if (inflight) return inflight;
    inflight = (async () => {
      try { events = parseICS(await fetcher(url), tz); fetchedAt = Date.now(); error = ""; }
      catch (e) { error = e.message || "取得できませんでした"; fetchedAt = Date.now() - TTL + 30000; }   // 失敗したときは、30秒後に、もう一度
      finally { inflight = null; }
    })();
    return inflight;
  }

  async function connect(raw) {
    const u = checkUrl(raw);
    if (!u) throw Object.assign(new Error("Google カレンダーの「iCal 形式の非公開アドレス」を、貼ってください(https://calendar.google.com/calendar/ical/… で始まり、.ics で終わります)"), { code: 400 });
    const text = await fetcher(u);      // 取得できるか、先に確かめる。失敗したら、保存しない
    const parsed = parseICS(text, tz);
    url = u; events = parsed; fetchedAt = Date.now(); error = ""; save();
    return { count: parsed.length };
  }
  function clear() { url = null; events = []; fetchedAt = 0; error = ""; try { fs.unlinkSync(file); } catch {} }

  // 今日の予定と、次の予定(今日のうちに無ければ、数日先から)
  async function today(now = Date.now()) {
    if (!url) return { configured: false };
    await refresh();
    const d = new Date(now), parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d).split("-").map(Number);
    const dayStart = wallToUtc(tz, parts[0], parts[1], parts[2], 0, 0, 0);
    const nd = addDays(parts[0], parts[1], parts[2], 1), dayEnd = wallToUtc(tz, nd.y, nd.mo, nd.d, 0, 0, 0);
    const wEnd = wallToUtc(tz, ...(() => { const e = addDays(parts[0], parts[1], parts[2], WINDOW_DAYS); return [e.y, e.mo, e.d]; })(), 0, 0, 0);
    const all = between(events, dayStart, wEnd, tz);
    const state = (e) => (e.allDay ? "allday" : e.end <= now ? "past" : e.start <= now ? "now" : "later");
    const todays = all.filter((e) => e.start < dayEnd).map((e) => ({ ...e, state: state(e) }));
    const next = all.find((e) => !e.allDay && e.start > now && e.start >= dayEnd) || null;   // 明日以降の、最初の予定
    const upcoming = todays.find((e) => e.state === "later") || null;
    return { configured: true, ok: !error, error, updated: fetchedAt, today: todays.slice(0, 20), more: Math.max(0, todays.length - 20), upcoming, next, dayEnd };
  }

  // 指定した期間 [from, to)(ミリ秒)の予定。日報など、過去の日を調べるときに使う。保持している範囲(取得した予定の全部)から出す。
  async function range(from, to) {
    if (!url) return { configured: false, events: [] };
    await refresh();
    return { configured: true, ok: !error, events: between(events, from, to, tz) };
  }

  return { configured: () => !!url, connect, clear, refresh, today, range };
}

module.exports = { create, checkUrl, parseICS, between, wallToUtc, WINDOW_DAYS };
