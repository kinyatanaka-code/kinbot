// リスト管理の「残りの架け先」と、残りの架け先でない会社の没収（2026-12-07 福井さん）
//   ① GET /api/mccall/callsplit（ログインした人）：メンバー別のカードの「かけるリスト」「残りの架け先」を人ごとに。
//      人の画面のかけるリストの内訳（server/db.js mcBalesStages の can・cant）と同じ式で数える（db.js mcBalesCallSplitAll）。
//   ② 没収（管理者だけ）：かけるリストのうち、残りの架け先でない会社（アポ済み・お断り・SF でアーカイブ／リサイクル）の担当を外して未割り振りへ。
//      アポを取った会社・ナーチャリング・追いかけ・今日の分に入っている／今日かけた会社は外さない（db.js mcBalesSeize）。
//      GET ?member=名前 か ?all=1 ＝下見（数えるだけ）。POST {member|all, confirm:true, expect:下見の件数} ＝確定。
//      戻すのも同じ形：GET ?undo=1&member=… ＝戻す下見、POST {undo:true, member|all, confirm:true, expect} ＝戻す。
//      confirm が無い POST は何も変えない（画面の確認の窓を通らずに外さないため）。下見のあとに件数が変わっていたら 409 で止める。
//   人が押したときだけ動く（定期処理は足さない）。AI・有料の API は使わない
import { mcBalesCallSplitAll, mcBalesSeize, mcBalesSeizeUndo, mcMustReport } from "./db.js";
import { balesMemo, balesMemoClear } from "./mcbalescache.js";
import { writeAudit } from "./mcaudit.js";

//   wide（2026-12-08 福井さん）：かけられる会社も含めて抜く（ナーチャリング・追いかけ・アポ・今日かけた会社は残す）。戻すのは今までの没収と同じ「戻す」で戻る
//   must（2026-12-11 福井さん「条件に合わない会社を抜いて配り直す」）：必須の証拠（新卒媒体・従業員100名以上・直近30日のお断り。server/mcmust.js）がそろわない会社だけ抜く。
//     戻すのも同じ「戻す」で戻る。抜いたあとの配り直しは「全員の今日の分をそろえる」（POST /api/mccall/today/all）
//   small（2026-12-15 福井さん「従業員数100名以下を全件、小賀坂から抜いて」）：従業員数が 99名以下と読めた会社を、追いかけ・ナーチャリングでも抜く
//     （残すのはアポを取った会社だけ。従業員数が分からないだけの会社は抜かない）。戻すのも同じ「戻す」
const flag = (v) => v === true || v === 1 || v === "1";
//   gate（2026-12-15 福井さん「絶対に混ざらない」）：関所（db.js mcGateRows）と同じ判定で、かけてはいけない会社だけ抜く。残す会社は must と同じ
const who = (x = {}) => ({ name: String(x.member || "").trim().slice(0, 200), all: flag(x.all), wide: flag(x.wide), must: flag(x.must), small: flag(x.small), gate: flag(x.gate) });

export function registerMcSeize(app, { guard, adminOnly, isAdmin, me }) {
  // メンバー別のカードの数（全員分を1回で。リスト管理の控えに入れ、割り振り・取り込み・没収のあとは数え直す）
  app.get("/api/mccall/callsplit", guard(async (req, res) => {
    const d = await balesMemo("callsplit", () => mcBalesCallSplitAll());
    res.json({ ok: true, admin: !!isAdmin(req), items: d.items || [] });
  }));
  app.get("/api/mccall/seize", adminOnly(async (req, res) => {
    const w = who(req.query);
    if (!w.all && !w.name) return res.status(400).json({ error: "だれの分か（member）か、全員（all=1）を指定してください" });
    res.json({ ok: true, ...(req.query.undo === "1" ? await mcBalesSeizeUndo({ name: w.name, all: w.all, dry: true }) : await mcBalesSeize({ ...w, dry: true })) });
  }));
  // 今日の分の必須の証拠（2026-12-11 福井さん「エビデンス込みで必須項目として配って」。db.js mcMustReport・server/mcmust.js）。
  //   ?member=名前 でその人の1社ずつ、?csv=1 で全員の1社ずつを CSV（Excel で開けるよう BOM 付き）。読むだけ
  app.get("/api/mccall/must", adminOnly(async (req, res) => {
    const csv = req.query.csv === "1";
    const r = await mcMustReport({ member: String(req.query.member || "").trim().slice(0, 200), all: csv, limit: csv ? 50000 : 3000 });
    if (!csv) return res.json({ ok: true, ...r });
    const q = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
    const head = ["担当", "会社名", "判定", "外れた理由", "新卒媒体（証拠）", "媒体の URL", "従業員数", "従業員数の出どころ", "従業員数の URL", "直近30日の断り"];
    const lines = r.rows.map((x) => {
      const g = x.ev.grad, e = x.ev.emp, j = x.ev.rej;
      return [x.who, x.co, x.ok ? "OK" : x.keep ? "残す（今日かけた・約束の掛け直し）" : "外す", x.why.join("・"),
        g ? g.media.map((m) => m.name).join("・") : "", g ? g.media.map((m) => m.url).filter(Boolean).join(" ") : "",
        e ? e.text : "", e ? e.src : "", e ? e.url : "", j ? `${j.at.slice(0, 10)} ${j.how}` : "なし"].map(q).join(",");
    });
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="must_${r.day}.csv"`);
    res.send("﻿" + [head.map(q).join(","), ...lines].join("\r\n"));
  }));
  app.post("/api/mccall/seize", adminOnly(async (req, res) => {
    const b = req.body || {}, w = who(b), undo = b.undo === true;
    if (!w.all && !w.name) return res.status(400).json({ error: "だれの分か（member）か、全員（all:true）を指定してください" });
    if (b.confirm !== true) return res.status(400).json({ error: "先に下見をして、確認の窓で確定してください（確定の印 confirm がありません）" });
    const expect = b.expect == null || b.expect === "" ? null : Number(b.expect);
    if (expect != null && !Number.isFinite(expect)) return res.status(400).json({ error: "下見の件数（expect）が数ではありません" });
    const r = undo ? await mcBalesSeizeUndo({ name: w.name, all: w.all, expect }) : await mcBalesSeize({ ...w, expect, by: me(req) });
    if (r.changed) return res.status(409).json({ ok: false, error: `下見のあとに件数が変わりました（下見 ${expect}件 → いま ${r.n}件）。もう一度下見してから確定してください`, ...r });
    const n = undo ? r.n : r.released;
    if (n) balesMemoClear();   // メンバー別・人の画面の件数を数え直させる
    // 監査ログ：だれが・いつ・何件（送った内容は監査の middleware も残すが、件数は結果を見ないと分からないのでここで残す）
    writeAudit({ actor: req.impersonatorFrom || me(req), asUser: me(req), source: "web", method: "POST", path: req.path,
      action: undo ? "没収した会社を元の担当に戻した（結果）" : w.gate ? "関所の条件外の会社を抜いた（結果）" : w.small ? "従業員99名以下の会社を抜いた（結果）" : w.must ? "必須の証拠がそろわない会社を抜いた（結果）" : w.wide ?"ナーチャリング・追いかけ以外の会社を抜いた（結果）" : "残りの架け先でない会社を没収した（結果）", target: w.all ? "全員" : w.name,
      params: { member: w.name || null, all: w.all, wide: w.wide, must: w.must, small: w.small, gate: w.gate, expect, n, people: (r.people || []).map((x) => ({ name: x.name, n: undo ? x.n : x.released })) }, status: 200, ok: true });
    console.log(`[mcseize] ${undo ? "没収を戻しました" : w.small ? "従業員99名以下の会社を抜きました" : w.must ? "必須の証拠がそろわない会社を抜きました" : w.wide ?"ナーチャリング・追いかけ以外を抜きました" : "没収しました"}：${w.all ? "全員" : w.name} ${n}件 by ${me(req)}`);
    res.json({ ok: true, ...r });
  }));
}
