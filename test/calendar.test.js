// Google カレンダー(iCal)の読み取りの試験。ネットワークには、つながない。タイムゾーンは、Asia/Tokyo で固定する。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const cal = require("../calendar");

const TZ = "Asia/Tokyo";
const jst = (y, mo, d, h = 0, mi = 0) => cal.wallToUtc(TZ, y, mo, d, h, mi, 0);
const ics = (...v) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...v.flat(), "END:VCALENDAR"].join("\r\n");
const ev = (...lines) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"];
const titles = (l) => l.map((e) => e.title);

test("アドレス: Google の非公開アドレスだけ通す(ほかの宛先・形は、拒否)", () => {
  const ok = "https://calendar.google.com/calendar/ical/me%40gmail.com/private-abc123/basic.ics";
  assert.ok(cal.checkUrl(ok));
  for (const bad of ["http://calendar.google.com/calendar/ical/x/basic.ics", "https://evil.example/calendar/ical/x/basic.ics",
    "https://calendar.google.com.evil.example/calendar/ical/x/basic.ics", "https://calendar.google.com/other/x.ics",
    "https://calendar.google.com/calendar/ical/x/basic.txt", "https://user:pw@calendar.google.com/calendar/ical/x/basic.ics",
    "https://calendar.google.com:8443/calendar/ical/x/basic.ics", "http://127.0.0.1:4777/calendar/ical/x.ics", "", null, "file:///etc/passwd"])
    assert.ok(!cal.checkUrl(bad), String(bad));
});

test("単発の予定: 東京時間・UTC・日付だけ(終日)を、正しい時刻にする。折り返しと、エスケープも、読む", () => {
  const text = ics(
    ev("UID:a", "DTSTART;TZID=Asia/Tokyo:20261211T100000", "DTEND;TZID=Asia/Tokyo:20261211T110000", "SUMMARY:打ち合わせ\\, 香水HP", "LOCATION:渋谷"),
    ev("UID:b", "DTSTART:20261211T050000Z", "DTEND:20261211T060000Z", "SUMMARY:UTCの予定"),
    ev("UID:c", "DTSTART;VALUE=DATE:20261211", "DTEND;VALUE=DATE:20261212", "SUMMARY:終日の", " 予定"),
  );
  const l = cal.between(cal.parseICS(text, TZ), jst(2026, 12, 11), jst(2026, 12, 12), TZ);
  assert.deepStrictEqual(titles(l), ["終日の予定", "打ち合わせ, 香水HP", "UTCの予定"].sort((a, b) => 0) && titles(l));
  const by = Object.fromEntries(l.map((e) => [e.title, e]));
  assert.strictEqual(by["打ち合わせ, 香水HP"].start, jst(2026, 12, 11, 10));
  assert.strictEqual(by["打ち合わせ, 香水HP"].end, jst(2026, 12, 11, 11));
  assert.strictEqual(by["打ち合わせ, 香水HP"].location, "渋谷");
  assert.strictEqual(by["UTCの予定"].start, jst(2026, 12, 11, 14));   // 05:00Z = 14:00 JST
  assert.ok(by["終日の予定"].allDay);
  assert.strictEqual(by["終日の予定"].start, jst(2026, 12, 11));
  assert.strictEqual(by["終日の予定"].end, jst(2026, 12, 12));
});

test("窓の外の予定は、出ない。窓をまたぐ予定は、出る。取り消された予定は、出ない", () => {
  const text = ics(
    ev("UID:1", "DTSTART;TZID=Asia/Tokyo:20261210T100000", "DTEND;TZID=Asia/Tokyo:20261210T110000", "SUMMARY:昨日"),
    ev("UID:2", "DTSTART;TZID=Asia/Tokyo:20261211T233000", "DTEND;TZID=Asia/Tokyo:20261212T003000", "SUMMARY:日またぎ"),
    ev("UID:3", "DTSTART;TZID=Asia/Tokyo:20261211T120000", "DTEND;TZID=Asia/Tokyo:20261211T130000", "SUMMARY:取り消し", "STATUS:CANCELLED"),
  );
  const e = cal.parseICS(text, TZ);
  assert.deepStrictEqual(titles(cal.between(e, jst(2026, 12, 11), jst(2026, 12, 12), TZ)), ["日またぎ"]);
  assert.deepStrictEqual(titles(cal.between(e, jst(2026, 12, 12), jst(2026, 12, 13), TZ)), ["日またぎ"]);
});

test("毎週(曜日指定)・間隔・COUNT・UNTIL・EXDATE を、守る", () => {
  const text = ics(
    ev("UID:w", "DTSTART;TZID=Asia/Tokyo:20261102T100000", "DTEND;TZID=Asia/Tokyo:20261102T110000", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE", "EXDATE;TZID=Asia/Tokyo:20261209T100000", "SUMMARY:定例"),
    ev("UID:b", "DTSTART;TZID=Asia/Tokyo:20261104T090000", "DTEND;TZID=Asia/Tokyo:20261104T093000", "RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3", "SUMMARY:隔週3回"),
    ev("UID:u", "DTSTART;TZID=Asia/Tokyo:20261101T180000", "DTEND;TZID=Asia/Tokyo:20261101T190000", "RRULE:FREQ=DAILY;UNTIL=20261212T000000Z", "SUMMARY:毎日"),
  );
  const e = cal.parseICS(text, TZ);
  const day = (d) => titles(cal.between(e, jst(2026, 12, d), jst(2026, 12, d + 1), TZ));
  assert.deepStrictEqual(day(7), ["定例", "毎日"]);  // 月曜: 定例(10時)と、毎日(18時)
  assert.deepStrictEqual(day(9), ["毎日"]);          // 水曜だが、この回は、EXDATE で除外(毎日は、残る)
  assert.deepStrictEqual(day(8), ["毎日"]);          // 火曜: 定例なし
  assert.deepStrictEqual(day(14), ["定例"]);         // 毎日は、UNTIL(12/12 09:00 JST)で終わっている
  // 隔週3回: 11/4, 11/18, 12/2 だけ
  const b = cal.between(e, jst(2026, 11, 1), jst(2027, 1, 1), TZ).filter((x) => x.title === "隔週3回").map((x) => x.start);
  assert.deepStrictEqual(b, [jst(2026, 11, 4, 9), jst(2026, 11, 18, 9), jst(2026, 12, 2, 9)]);
});

test("毎月(第2火曜・最終金曜・日付)と、毎年を、数える", () => {
  const text = ics(
    ev("UID:m1", "DTSTART;TZID=Asia/Tokyo:20260106T150000", "DTEND;TZID=Asia/Tokyo:20260106T160000", "RRULE:FREQ=MONTHLY;BYDAY=2TU", "SUMMARY:第2火曜"),
    ev("UID:m2", "DTSTART;TZID=Asia/Tokyo:20260130T150000", "DTEND;TZID=Asia/Tokyo:20260130T160000", "RRULE:FREQ=MONTHLY;BYDAY=-1FR", "SUMMARY:最終金曜"),
    ev("UID:m3", "DTSTART;TZID=Asia/Tokyo:20260115T090000", "DTEND;TZID=Asia/Tokyo:20260115T100000", "RRULE:FREQ=MONTHLY;BYMONTHDAY=15", "SUMMARY:15日"),
    ev("UID:y", "DTSTART;VALUE=DATE:20200301", "DTEND;VALUE=DATE:20200302", "RRULE:FREQ=YEARLY", "SUMMARY:記念日"),
  );
  const e = cal.parseICS(text, TZ);
  const range = (t, a, b) => cal.between(e, a, b, TZ).filter((x) => x.title === t).map((x) => x.start);
  assert.deepStrictEqual(range("第2火曜", jst(2026, 12, 1), jst(2027, 1, 1)), [jst(2026, 12, 8, 15)]);
  assert.deepStrictEqual(range("最終金曜", jst(2026, 12, 1), jst(2027, 1, 1)), [jst(2026, 12, 25, 15)]);
  assert.deepStrictEqual(range("15日", jst(2026, 12, 1), jst(2027, 1, 1)), [jst(2026, 12, 15, 9)]);
  const a = cal.between(e, jst(2026, 3, 1), jst(2026, 3, 2), TZ);
  assert.deepStrictEqual(titles(a), ["記念日"]); assert.ok(a[0].allDay);
});

test("繰り返しの一回だけ、時刻を変えた予定(RECURRENCE-ID)は、差し替わる。元の回は、重ならない", () => {
  const text = ics(
    ev("UID:r", "DTSTART;TZID=Asia/Tokyo:20261201T100000", "DTEND;TZID=Asia/Tokyo:20261201T110000", "RRULE:FREQ=DAILY", "SUMMARY:朝会"),
    ev("UID:r", "RECURRENCE-ID;TZID=Asia/Tokyo:20261211T100000", "DTSTART;TZID=Asia/Tokyo:20261211T150000", "DTEND;TZID=Asia/Tokyo:20261211T160000", "SUMMARY:朝会(移動)"),
    ev("UID:r", "RECURRENCE-ID;TZID=Asia/Tokyo:20261212T100000", "DTSTART;TZID=Asia/Tokyo:20261212T100000", "DTEND;TZID=Asia/Tokyo:20261212T110000", "STATUS:CANCELLED", "SUMMARY:朝会"),
  );
  const e = cal.parseICS(text, TZ);
  const l = cal.between(e, jst(2026, 12, 11), jst(2026, 12, 13), TZ);
  assert.deepStrictEqual(l.map((x) => [x.title, x.start]), [["朝会(移動)", jst(2026, 12, 11, 15)]]);
});

test("夏時間の国でも、壁の時計の時刻のまま繰り返す(ニューヨークの毎日10時)", () => {
  const text = ics(ev("UID:n", "DTSTART;TZID=America/New_York:20261001T100000", "DTEND;TZID=America/New_York:20261001T110000", "RRULE:FREQ=DAILY", "SUMMARY:NY"));
  const e = cal.parseICS(text, TZ);
  const l = cal.between(e, jst(2026, 10, 25), jst(2026, 11, 10), TZ).map((x) => x.start);
  assert.ok(l.length > 0);
  // 11/1 は夏時間の終わり。10:00 NY は、10/31 までは 23:00 JST、11/2 からは 24:00 JST
  assert.ok(l.includes(cal.wallToUtc("America/New_York", 2026, 10, 31, 10, 0, 0)));
  assert.ok(l.includes(cal.wallToUtc("America/New_York", 2026, 11, 2, 10, 0, 0)));
  // 夏時間(10/31, UTC-4)と、冬時間(11/2, UTC-5)では、同じ「10時」が、UTC では、1時間ずれる
  assert.strictEqual((cal.wallToUtc("America/New_York", 2026, 11, 2, 10, 0, 0) - cal.wallToUtc("America/New_York", 2026, 10, 31, 10, 0, 0)) % 86400000, 3600000);
});

test("読めない・壊れたファイルでも、落ちない", () => {
  assert.deepStrictEqual(cal.parseICS("", TZ), []);
  assert.deepStrictEqual(cal.parseICS("BEGIN:VEVENT\nDTSTART:xxxx\nEND:VEVENT", TZ), []);
  const e = cal.parseICS(ics(ev("DTSTART:20261211T100000Z", "RRULE:FREQ=BANANA", "SUMMARY:変")), TZ);
  assert.doesNotThrow(() => cal.between(e, 0, 4e12, TZ));
});

test("つなぐ: 取得に成功したときだけ、保存する。失敗したら、保存しない。保存は、自分だけが読める", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cal-")); const file = path.join(dir, "calendar.json");
  const url = "https://calendar.google.com/calendar/ical/me%40gmail.com/private-secret999/basic.ics";
  let fail = true;
  const body = ics(ev("UID:a", "DTSTART;TZID=Asia/Tokyo:20261211T150000", "DTEND;TZID=Asia/Tokyo:20261211T160000", "SUMMARY:商談"));
  const c = cal.create({ file, tz: TZ, fetcher: async () => { if (fail) throw new Error("取得できませんでした"); return body; } });
  await assert.rejects(c.connect("https://example.com/x.ics"), /非公開アドレス/);
  await assert.rejects(c.connect(url), /取得できませんでした/);
  assert.ok(!fs.existsSync(file)); assert.ok(!c.configured());
  fail = false; await c.connect(url);
  assert.ok(c.configured()); assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  const now = jst(2026, 12, 11, 12);
  const t = await c.today(now);
  assert.strictEqual(t.configured, true); assert.strictEqual(t.ok, true);
  assert.strictEqual(t.today[0].title, "商談"); assert.strictEqual(t.today[0].state, "later");
  assert.strictEqual(t.upcoming.title, "商談");
  assert.ok(!JSON.stringify(t).includes("secret999"), "アドレスを、画面向けの答えに、含めてはいけない");
  // 再起動しても、保存したアドレスで、つながったまま
  const c2 = cal.create({ file, tz: TZ, fetcher: async () => body }); assert.ok(c2.configured());
  c2.clear(); assert.ok(!c2.configured()); assert.ok(!fs.existsSync(file));
  assert.deepStrictEqual(await c2.today(now), { configured: false });
});

test("今日の状態(いま・これから・終わった)と、今日が空のときの、次の予定", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cal-")); const file = path.join(dir, "calendar.json");
  const body = ics(
    ev("UID:1", "DTSTART;TZID=Asia/Tokyo:20261211T090000", "DTEND;TZID=Asia/Tokyo:20261211T100000", "SUMMARY:朝"),
    ev("UID:2", "DTSTART;TZID=Asia/Tokyo:20261211T120000", "DTEND;TZID=Asia/Tokyo:20261211T130000", "SUMMARY:昼"),
    ev("UID:3", "DTSTART;TZID=Asia/Tokyo:20261211T170000", "DTEND;TZID=Asia/Tokyo:20261211T180000", "SUMMARY:夕"),
    ev("UID:4", "DTSTART;TZID=Asia/Tokyo:20261213T100000", "DTEND;TZID=Asia/Tokyo:20261213T110000", "SUMMARY:明後日"),
  );
  const c = cal.create({ file, tz: TZ, fetcher: async () => body });
  await c.connect("https://calendar.google.com/calendar/ical/x/private-k/basic.ics");
  const t = await c.today(jst(2026, 12, 11, 12, 30));
  assert.deepStrictEqual(t.today.map((e) => [e.title, e.state]), [["朝", "past"], ["昼", "now"], ["夕", "later"]]);
  assert.strictEqual(t.upcoming.title, "夕");
  assert.strictEqual(t.next.title, "明後日");
  const late = await c.today(jst(2026, 12, 11, 20));
  assert.strictEqual(late.upcoming, null); assert.strictEqual(late.next.title, "明後日");
});
