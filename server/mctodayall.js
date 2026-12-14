// インターン生全員の今日の分を、まとめて同時に作る（2026-12-10 福井さん「すべてのインターン生に割り振られたリストのリードの均等化という結果が欲しい」）。
//
// なぜ要るか：
//   今日の分（かけるリスト）は、本人が「かける」を開いたときに1人ずつ作っていた（db.js mcTodayHold）。
//   開いていない人には何も配られず、「かけるの状態」を見ると開いた人（岩浪さん・足立さん）だけにリードがある、ということが起きていた。
//   補充を人数おきに取る決まり（mcfair.js）も、人数を「直近7日に今日の分を作った人」で数えていたので、しばらく開いていない人は数に入らなかった。
//
// ここでは、インターン生の名簿の全員について、1人ずつ順に今日の分を作り直す。i 人目は「まだ作っていない人数（n−i）おき」に上から取るので、
//   全員で見ると、未割り振りのリードを上（アポ確率の高い順）から1件ずつ交互に配ったのと同じになる。だれが何時に開くかに関係なく、件数も質もそろう。
//   1人目になる人は日ごとに替える（同じ人がいつも最初にならないように）。
//
// 動かし方：
//   ・管理者のボタン（リスト管理の「かけるの状態」の窓の「全員の今日の分をそろえる」）＝ POST /api/mccall/today/all
//   ・毎朝8:30 に自動（平日だけ）。設定 mcTodayAllAuto が true のときだけ動く。既定はオフ
//     （自動で回る処理を増やすので、田中さんの許可をもらってからオンにする。2026-11-20 の決まり）
//
// DB だけ読む・書く（AI・SF・有料の API は呼ばない）。今日もうかけた会社は作り直しても今日の分に残る（mcBalesToday rebuild の決まり）。

const AUTO_AT = "08:30";   // 毎朝この時刻を過ぎたら、その日1回だけ作る（JST）

// 1人目になる人を日ごとに替える。day＝"YYYY-MM-DD"、xs＝並べる人。DB を使わないので試験から直接呼べる
export function rotateByDay(xs, day) {
  const a = [...xs]; if (a.length < 2) return a;
  const d = Math.floor(Date.parse(`${day}T00:00:00Z`) / 864e5) || 0;
  const s = ((d % a.length) + a.length) % a.length;
  return [...a.slice(s), ...a.slice(0, s)];
}

// 平日の8:30を過ぎていて、今日まだ作っていないか。now＝Date、off(key, wd)＝休みの日なら true
export function autoDue(now, lastDay, off = () => false) {
  const day = now.toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  const hm = now.toLocaleTimeString("sv-SE", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" });
  const wd = new Date(`${day}T12:00:00+09:00`).getUTCDay();
  return { day, due: hm >= AUTO_AT && lastDay !== day && !off(day, wd) };
}

// その日出勤の人（2026-12-14 福井さん「毎朝、その日出勤の人にアポ率・接続率が均一になるように配って」）。DB を使わないので試験から直接呼べる。
//   people＝[{ email }]、sh＝{ err: シフト表を読めなかった理由, of: メール → その日のシフト（無ければ null。{ type: "off" } は休み）, absent: インサイド画面で休みにしたメール }
//   返り値 { set: 配ってよい人のメール（null＝出勤で絞らない）, note: 画面とログに出す一言 }
//   シフト表を読めない・今日の行が1人も無い（表がまだ入っていない）ときは絞らない。絞ると、出勤している人まで配られず架電が止まるため
export function shiftReceivers(people, sh) {
  if (!sh || sh.err) return { set: null, note: `シフト表を読めなかったので、出勤で絞らずに配りました（${sh && sh.err ? sh.err : "読めませんでした"}）` };
  const em = (p) => String(p.email || "").toLowerCase();
  if (!people.some((p) => sh.of.get(em(p)))) return { set: null, note: "シフト表に今日の行が1人もなかったので、出勤で絞らずに配りました" };
  const set = new Set(people.filter((p) => { const s = sh.of.get(em(p)); return s && s.type !== "off" && !(sh.absent && sh.absent.has(em(p))); }).map(em));
  return { set, note: `今日シフトに入っている ${set.size}人に配りました` };
}

export function registerMcTodayAll(app, d) {
  const { adminOnly, me, getSettings, saveSettings, mcBalesToday, balesMain, todayList, todayOwnerOf, syncToday, roster, flight, syncMemo, todayDay, offDay, fairOnly, fairNote } = d;
  let run = null;          // いま動いている回（Promise）
  let last = null;         // 最後の回の結果（画面に出す）

  async function runAll(by) {
    const t0 = Date.now(), day = todayDay();
    const bm = await balesMain(); if (!bm) throw new Error("リスト管理にまだリストがありません");
    const tid = await todayList(); if (!tid) throw new Error("かけるリストが閉じています");
    const st = await getSettings().catch(() => ({}));
    const stop = new Set(Array.isArray(st.mcHoldStop) ? st.mcHoldStop : []);
    // 名簿の全員のうち、kinbot のアカウントがあり、リスト管理の所有者の名前と結びついている人。管理者が担当を全部外した人（mcHoldStop）は配らない
    const people = [], skipped = [];
    for (const p of await roster()) {
      if (!p.email) { skipped.push({ name: p.name, why: "kinbot のアカウントが見つかりません" }); continue; }
      const owner = await todayOwnerOf(p.email, bm).catch(() => "");
      if (!owner) { skipped.push({ name: p.name, why: "リスト管理の所有者の名前と結びついていません" }); continue; }
      if (stop.has(owner)) { skipped.push({ name: p.name, why: "管理者が担当を外しています" }); continue; }
      people.push({ name: p.name, email: p.email, owner });
    }
    const order = rotateByDay(people, day), done = [];
    //   何人おきかは「配る人」（mccall.js の mcFairOnly。2026-12-14）だけで数える。配らない人まで数えると、配る人の取り分が減って会社が余るため
    const only = fairOnly ? await fairOnly().catch(() => null) : null;
    const gets = order.map((p) => !only || only.has(String(p.email).toLowerCase()));
    const kAt = (i) => Math.max(1, gets.slice(i).filter(Boolean).length);
    for (let i = 0; i < order.length; i++) {
      const p = order[i];
      try {
        //   同じ人の「かける」の読み込みで今日の分を移している途中なら、それを待ってから作る（同じ人の分を2つ同時に書かないため）
        await (flight.get(p.email) || Promise.resolve()).catch(() => {});
        const t = await mcBalesToday(bm.listKey, { col: bm.col, val: p.owner, rebuild: true, fairK: kAt(i) });
        syncMemo.delete(p.email);   // 作り直した中身を、すぐ「かける」に写す
        const s = syncToday(p.email, p.owner, bm, tid); flight.set(p.email, s.finally(() => flight.delete(p.email)));
        await s;
        const I = t || {};   // mcBalesToday は info の中身を上の段に広げて返す（refilled・hold_use・exp）
        done.push({ name: p.name, n: Array.isArray(t && t.keys) ? t.keys.length + (Array.isArray(t.ext) ? t.ext.length : 0) : 0, refilled: Number(I.refilled || 0), hold: I.hold_use != null ? Number(I.hold_use) : null, exp: Number(I.exp || 0), conn: I.conn != null ? Number(I.conn) : null, gets: gets[i], k: kAt(i) });
      } catch (e) {
        console.warn(`[mcTodayAll] ${p.name} のかけるリストを作れませんでした`, e.message);
        done.push({ name: p.name, error: e.message, gets: gets[i] });
      }
    }
    //   note＝だれに配ったか（出勤で絞ったか・絞れなかった理由）。gets が false の人は手持ちとナーチャリングだけで作った（新しくは配っていない）
    const note = fairNote ? String(fairNote() || "") : "";
    const r = { ok: true, day, by, at: new Date().toISOString(), ms: Date.now() - t0, people: done, skipped, note };
    console.log(`[mcTodayAll] 全員のかけるリストをそろえました（${by}）：${done.map((x) => `${x.name} ${x.error ? "失敗" : `${x.n}件（補充 ${x.refilled}）`}`).join("・")}（${r.ms}ms）${note ? `。${note}` : ""}`);
    return r;
  }
  function start(by) {
    if (run) return run;
    run = runAll(by).then((r) => (last = r), (e) => (last = { ok: false, day: todayDay(), by, at: new Date().toISOString(), error: e.message })).finally(() => { run = null; });
    return run;
  }

  // 様子：動いているか・最後の結果・毎朝の自動がオンか
  app.get("/api/mccall/today/all", adminOnly(async (req, res) => {
    const st = await getSettings().catch(() => ({}));
    res.json({ ok: true, running: !!run, last, auto: !!st.mcTodayAllAuto, autoAt: AUTO_AT });
  }));
  // 全員の分をそろえる（管理者）。終わるまで待たずに返し、画面は GET で様子を見る（人数分を順に作るので数十秒かかる）
  app.post("/api/mccall/today/all", adminOnly(async (req, res) => {
    const b = req.body || {};
    if (b.auto != null) {   // 毎朝の自動のオン・オフだけを変える
      await saveSettings({ mcTodayAllAuto: !!b.auto });
      return res.json({ ok: true, auto: !!b.auto });
    }
    if (b.confirm !== true) return res.status(400).json({ error: "確認の窓で「そろえる」を押してください（確定の印 confirm がありません）" });
    const busy = !!run; start(me(req));
    res.json({ ok: true, started: !busy, running: true });
  }));

  // 毎朝8:30（平日）に1回。設定でオンにしたときだけ。再起動しても同じ日に2回作らないよう、作った日を設定に残す
  setInterval(async () => {
    try {
      //   8:30〜12:00 の間だけ設定を読む（ほかの時間は DB も読まない）
      const hm = new Date().toLocaleTimeString("sv-SE", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" });
      if (hm < AUTO_AT || hm >= "12:00") return;
      const st = await getSettings().catch(() => null); if (!st || !st.mcTodayAllAuto) return;
      const off = await offDay().catch(() => () => false);
      const { day, due } = autoDue(new Date(), st.mcTodayAllDay, off); if (!due || run) return;
      await saveSettings({ mcTodayAllDay: day });
      await start("自動（毎朝8:30）");
    } catch (e) { console.warn("[mcTodayAll] 毎朝の自動で作れませんでした", e.message); }
  }, 60e3).unref?.();
}
