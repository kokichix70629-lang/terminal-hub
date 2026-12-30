// 声でハブを操作する: 聞き取った文章(Mac の中で文字にしたもの)から、やりたいことを読み取り、短い答えを返す。
// - ここは、AI を使わない。決まった言い回し(キーワード)だけを見る。文章は、外へ出ない。
// - 答えられるのは、見るだけのこと。Mac や外のサービスに作用すること(日報の作成 = AI へ送る)は、
//   「はい」と言うまで、実行しない(確認の状態は、メモリの中だけで、30秒で消える)。
// - 聞き取った文章と答えは、メモリの中に、直近1件だけ置く。ファイルには、残さない。
const CONFIRM_MS = 30000;
const SHOW_MS = 20000;

// 全角・半角をそろえ、空白と句読点を取る(音声の文字化は、句読点が入ったり入らなかったりするため)
const norm = (s) =>
  String(s == null ? "" : s).normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, " ").toLowerCase()
    .replace(/[\s、。,.!?！？「」『』()（）~〜-]+/g, "").slice(0, 200);

const YES = /^(はい|うん|ええ|お願い|おねがい|おっけー?|オーケー|ok|実行|やって|いいよ|いいです|どうぞ|お願いします)/;
const NO = /^(いいえ|いや|やめ|やめて|やめる|キャンセル|だめ|ダメ|中止|ストップ|いらない|結構)/;

// 「◯時◯分」の読み(読み上げ向け)
const hm = (ms, tz) => {
  const p = new Intl.DateTimeFormat("ja-JP", { timeZone: tz, hour: "numeric", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  const h = Number(p.find((x) => x.type === "hour").value), m = Number(p.find((x) => x.type === "minute").value);
  return m ? `${h}時${m}分` : `${h}時`;
};
const dur = (min) => {
  min = Math.round(min);
  if (!(min > 0)) return "";
  const h = Math.floor(min / 60), m = min % 60;
  return h ? (m ? `${h}時間${m}分` : `${h}時間`) : `${m}分`;
};
const clip = (s, n = 18) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n) + "…" : s; };
const list = (a) => a.join("、");

const HELP = "答えられるのは、作業中のタブ、今日の予定、バッテリー、Macの状態、未送信、メールの未読、動いているサーバー、そして日報の作成です。";

const HIST_MS = 10 * 60 * 1000;   // 続きの質問(「その後3件も」)のために、直前のやりとりを、10分だけ覚える

function create({ tabs, system, calendar, reports, ai = null, settings = () => ({}), facts = null, now = () => Date.now(), tz = Intl.DateTimeFormat().resolvedOptions().timeZone, todayStr }) {
  let last = { state: "idle", heard: "", reply: "", intent: "", at: 0, pending: false, seq: 0 };
  let pending = null;   // { intent, until }
  let hist = [];        // 直近3件の { q, a, at }(メモリの中だけ)
  let settling = false, late = null;   // 日報の完了が、答えの書き込みより先に来たときの置き場
  const today = todayStr || (() => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now())));

  const view = () => {
    const age = now() - last.at;
    const fresh = last.at && age < SHOW_MS;
    return { state: last.state, ai: last.state === "thinking" && !!last.ai, heard: fresh ? last.heard : "", reply: fresh ? last.reply : "", intent: fresh ? last.intent : "", pending: !!(pending && pending.until > now()), seq: last.seq, at: last.at };
  };
  const set = (patch) => { last = { ...last, ...patch, at: now(), seq: last.seq + 1 }; };

  const STATES = ["idle", "listening", "thinking", "error"];
  function setState(state, message) {
    if (!STATES.includes(state)) { const e = new Error("状態は、idle・listening・thinking・error のどれかです"); e.code = 400; throw e; }
    if (state === "listening") { set({ state, heard: "", reply: "", intent: "" }); return view(); }
    if (state === "error") { set({ state, heard: "", reply: clip(message, 80) || "声の操作で、問題が起きました", intent: "error" }); return view(); }
    set({ state }); return view();
  }

  // ---- 答え(見るだけ) ----
  async function aTabs() {
    const open = tabs().open || [];
    const claude = open.filter((t) => t.kind === "claude");
    const busy = claude.filter((t) => t.status === "busy");
    if (!open.length) return "開いているタブは、ありません。";
    if (!busy.length) return `いま作業中のタブは、ありません。待機中は ${claude.length}件、開いているタブは ${open.length}件です。`;
    const names = busy.slice(0, 3).map((t) => clip(t.title));
    return `作業中は ${busy.length}件です。${list(names)}${busy.length > 3 ? "、ほか" : ""}。待機中は ${claude.length - busy.length}件です。`;
  }
  async function aCalendar() {
    const c = await calendar.today(now());
    if (!c.configured) return "カレンダーが、つながっていません。";
    if (!c.ok) return "カレンダーを、読み込めませんでした。";
    const ev = (e) => `${e.allDay ? "終日" : hm(e.start, tz)}から、${clip(e.title, 24)}`;
    const nowEv = c.today.find((e) => e.state === "now");
    const parts = [];
    if (nowEv) parts.push(`いまは、${clip(nowEv.title, 24)}の最中です。`);
    if (c.upcoming) parts.push(`次の予定は、${ev(c.upcoming)}です。`);
    const rest = c.today.filter((e) => e.state === "later").length;
    if (!parts.length) return c.next ? `今日の残りの予定は、ありません。次は、${hm(c.next.start, tz)}の、${clip(c.next.title, 24)}です。` : "今日の残りの予定は、ありません。";
    if (rest > 1) parts.push(`今日は、あと ${rest}件です。`);
    return parts.join("");
  }
  async function aBattery() {
    const s = await system();
    const b = s.battery;
    if (!b) return "バッテリーの情報が、ありません。";
    const base = `バッテリーは ${b.pct}パーセントです。${b.charging ? "充電中です。" : "電池で動いています。"}`;
    if (b.charging) return base;
    const left = b.estimateMin ? `あと、約${dur(b.estimateMin)}の見込みです。` : (b.remaining ? `残りは、${b.remaining}と表示されています。` : "");
    return base + left;
  }
  async function aMac() {
    const s = await system();
    const bits = [];
    if (s.cpu) bits.push(`CPUは ${s.cpu.pct}パーセント`);
    if (s.mem) bits.push(`メモリは ${s.mem.pct}パーセント`);   // (足りないときの案内は、下)
    if (s.disk) bits.push(`ディスクは ${s.disk.pct}パーセント`);
    if (!bits.length) return "Macの情報を、読み取れませんでした。";
    let tail = "";
    const m = s.mem;
    if (m && (m.level === "warn" || m.level === "crit")) {
      const gb = Math.round((m.swapUsed || 0) / 1e8) / 10, names = (m.apps || []).slice(0, 3).map((a) => a.name);
      tail = ` ただし、メモリが足りなくなっています。足りない分を、ディスクに ${gb}ギガバイト逃がしています。${names.length ? `重いアプリは、${list(names)}です。` : ""}使っていないものを、閉じてください。`;
    }
    return `${list(bits)}、使っています。${tail}`;
  }
  async function aMail() {
    const m = (await system()).mail;
    if (!m || !m.running) return "Outlook が、動いていません。";
    if (m.unread == null) return "未読の件数を、読み取れませんでした。";
    if (m.unread === 0) return "未読メールは、ありません。ただし、Outlook の Dock のバッジ表示が、オフの場合は、数字を読めません。";
    return `Outlook の未読メールは、${m.unread}件${m.more ? "以上" : ""}です。`;
  }
  async function aGit() {
    const s = await system();
    const repos = (s.repos || []);
    const ahead = repos.filter((r) => r.ahead > 0), changed = repos.filter((r) => r.changed > 0);
    if (!ahead.length && !changed.length) return "未送信も、未保存の変更も、ありません。";
    const p = [];
    if (ahead.length) p.push(`GitHubに未送信は、${list(ahead.slice(0, 3).map((r) => `${r.name} ${r.ahead}件`))}`);
    if (changed.length) p.push(`未保存の変更は、${list(changed.slice(0, 3).map((r) => `${r.name} ${r.changed}件`))}`);
    return p.join("。") + "です。";
  }
  async function aServers() {
    const s = await system();
    const p = s.ports || [];
    if (!p.length) return "動いているサーバーは、ありません。";
    return `動いているサーバーは ${p.length}件です。${list(p.slice(0, 4).map((x) => `${x.port}番`))}${p.length > 4 ? "、ほか" : ""}。`;
  }

  // ---- 確認が要る操作 ----
  function askReport() {
    const date = today();
    let exists = false;
    try { reports.get("daily", date); exists = true; } catch (_) { /* まだ、ない */ }
    if (exists) return { reply: "今日の日報は、もう、あります。画面の日報で、見られます。作り直す場合は、画面で、行ってください。", intent: "report-exists" };
    pending = { intent: "report", until: now() + CONFIRM_MS };
    return { reply: "今日の日報を作ります。材料は、鍵などを伏せたうえで、AI に送られます。よろしいですか。「はい」か「やめて」で、答えてください。", intent: "report-ask" };
  }
  async function doReport() {
    const date = today();
    // 時間のかかる処理(約7〜30秒)。完了は、画面(日報のカード)と、ここの直近の答えで、知らせる。
    // 一瞬で終わっても、「作り始めました」の答えを、上書きしない(handle の最後の書き込みのあとで、反映する)
    const finish = (patch) => { if (settling) late = patch; else set(patch); };
    settling = true;
    reports.daily(date, {}).then(
      (r) => finish({ state: "idle", intent: "report-done", reply: r && r.status === "empty" ? "今日は、記録がなかったので、日報は「記録なし」になりました。" : "今日の日報が、できました。画面の日報で、見られます。" }),
      (e) => finish({ state: "idle", intent: "report-fail", reply: clip(e && e.message, 70) || "日報を作れませんでした。" })
    );
    return { reply: "日報を作り始めました。できたら、画面でお知らせします。", intent: "report-start" };
  }

  // ルールで答えられなかったときだけ、AI に聞く(設定で、いつでも、切れる)。伏せ字と最後の検査は、voiceai.js が行う。
  async function askAi(heard) {
    const unknown = { reply: "聞き取れましたが、まだ、その操作には、対応していません。" + HELP, intent: "unknown" };
    const st = settings() || {};
    if (!ai || !facts || st.voiceAi === false) return unknown;
    set({ state: "thinking", heard, reply: "", intent: "ai", ai: true });
    try {
      hist = hist.filter((h) => now() - h.at < HIST_MS);
      const f = await facts({ history: hist, sendEventTitles: st.sendEventTitles !== false });
      return { reply: await ai.ask({ question: heard, facts: f, settings: st }), intent: "ai" };
    } catch (e) {
      return { reply: "AI に、聞けませんでした。" + clip(e && e.message, 60), intent: "ai-fail" };
    }
  }

  const RULES = [
    [/(できること|何ができ|なにができ|ヘルプ|使い方|つかいかた|何を聞け)/, "help", async () => HELP],
    [/日報|週報/, "report", null],
    [/(予定|スケジュール|カレンダー|ミーティング|会議|打ち合わせ)/, "calendar", aCalendar],
    [/(バッテリー|電池|充電)/, "battery", aBattery],
    [/(メール|めーる|outlook|アウトルック|未読|新着)/, "mail", aMail],
    [/(未送信|送信してない|プッシュ|ぷっしゅ|未保存|コミット|ギット|git|保存してない)/, "git", aGit],
    [/(サーバー|ポート|localhost|ローカルホスト)/, "servers", aServers],
    [/(cpu|メモリ|ディスク|容量|マック|mac|重い|状態|負荷|スワップ)/, "mac", aMac],
    [/(作業中|タブ|状況|じょうきょう|いまの|今の|何してる|なにしてる|ターミナル)/, "tabs", aTabs],
  ];

  async function handle(textRaw) {
    const heard = String(textRaw == null ? "" : textRaw).normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
    const t = norm(textRaw);
    let out;
    if (!t) out = { reply: "うまく、聞き取れませんでした。もう一度、お願いします。", intent: "empty" };
    else {
      const wait = pending && pending.until > now() ? pending : null;
      if (pending && !wait) pending = null;
      if (wait && YES.test(t)) { pending = null; out = await doReport(); }
      else if (wait && NO.test(t)) { pending = null; out = { reply: "やめました。", intent: "cancel" }; }
      else {
        if (wait) pending = null;   // 別のことを言ったら、確認は、取り消す
        const rule = RULES.find(([re]) => re.test(t));
        if (!rule) out = await askAi(heard);
        else if (rule[1] === "report") {
          if (/(作|つく|生成|出して|お願い|書い|かい)/.test(t)) out = askReport();
          else out = { reply: "日報は、「日報を作って」と言うと、作れます。作る前に、確認します。", intent: "report-hint" };
        } else {
          try { out = { reply: await rule[2](), intent: rule[1] }; }
          catch (e) { out = { reply: "調べている途中で、問題が起きました。", intent: "error" }; }
        }
      }
    }
    set({ state: "idle", heard, reply: out.reply, intent: out.intent, ai: false });
    if (heard && out.intent !== "empty") { hist.push({ q: heard, a: out.reply, at: now() }); hist = hist.slice(-3); }
    settling = false; if (late) { const p = late; late = null; set(p); }
    return { ...out, heard, spoken: out.reply, pending: !!(pending && pending.until > now()) };
  }

  return { handle, setState, view, HELP };
}

module.exports = { create, norm, YES, NO, CONFIRM_MS, SHOW_MS };
