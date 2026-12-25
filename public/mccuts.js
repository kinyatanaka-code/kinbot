// リスト管理の「リストを選ぶ」タブ（前の名前は「切り口で見る」。2026-11-27 福井さん「18の切り口で全件把握」「今かける理由と保存した絞り込み」）
//   MOCHICALL のリード全件を、18の切り口ごとの件数とアポ率で見る。項目を押すと条件に足し、もう一度押すと外す。
//   値の右の「除く」を押すか、Shift か Alt を押しながら押すと「除く」になる。条件どうしは「すべて満たす」か「どれかを満たす」。
//   保存した絞り込みは管理者どうしで共有する（DB に保存）。データがまだ無い切り口は「まだ無い／一部だけ」と出すだけ
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // 中身を変える操作をしたら、リスト管理の読み取りの控え（public/mcsnap.js）を捨てる・読み直させる（2026-12-01 福井さん「表示を0.5秒以内に」）
  // 重い処理（SF 立ち上げの試し・実行など）は夜の窓（21:00〜翌7:00）だけ。業務時間中に人が押したとき（ask）は、理由を見せて「それでも今すぐ」を確かめてから force=1 で押し直す（2026-12-02 福井さん）
  const api = async (u, o = {}) => {
    const { ask, ...opt } = o;
    const r = await fetch(u, { credentials: "include", ...opt }); const j = await r.json().catch(() => ({}));
    if (r.status === 409 && j.night && j.canForce && ask && !/[?&]force=1/.test(u) && confirm(`${j.error}\n\nそれでも今すぐ動かしますか？（架電中の人の画面が重くなることがあります）`)) return api(u + (u.includes("?") ? "&" : "?") + "force=1", opt);
    if (opt.method && window.mcSnap) window.mcSnap.wrote(u, opt.method);
    if (!r.ok) throw new Error(j.error || r.status); return j; };
  const post = (u, b) => api(u, { method: "POST", ask: true, headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  const nf = (n) => Number(n || 0).toLocaleString();
  // 率（分子 ÷ 分母）。分母が0のものは「-」。アポ率＝アポ÷架電、接続率＝担当接続÷架電、接続→アポ＝アポ÷担当接続
  //   （2026-12-01 福井さん「コールからの担当接続率と接続からのアポ率も数字を出して」）。古いサーバーで conn が無いときは「-」
  const rate = (a, b) => (b && a != null ? `${(a / b * 100).toFixed(1)}%` : "-");
  const rates = (x) => `<small class="cn" title="担当接続率：担当者と話せた ${nf(x.conn)} ÷ 架電 ${nf(x.called)}">${rate(x.conn, x.called)}</small><small class="ca" title="接続からのアポ率：アポ ${nf(x.apo)} ÷ 担当者と話せた ${nf(x.conn)}">${rate(x.apo, x.conn)}</small><small title="アポ率：アポ ${nf(x.apo)} ÷ 架電 ${nf(x.called)}">${rate(x.apo, x.called)}</small>`;
  const ST = { ok: "本番で数えられる", part: "一部だけ", none: "まだ無い" };
  const SAVE_ICO = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5h9.5L20 8v11a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19V5a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M8 3.5v5h7v-5M8 20.5v-6h8v6"/></svg>';
  // 条件：inc（含む）・exc（除く）は {切り口: [値]}。このブラウザにだけ覚える（画面を開き直しても続きから）
  //   flowDrop・flowWhy（2026-11-30）：流れの段で「ここで落ちた」会社だけ・落ちた理由を1つに絞る
  //   前の段2・3（MQL・かけられる）は架けるリスト（4）として読む（2026-11-30 にまとめたため。このブラウザに覚えた条件・保存したグループ）
  const flowNo = (v) => { const n = Number(v) || 0; return n === 2 || n === 3 ? 4 : n; };
  const fOf = (v) => ({ inc: v.inc || {}, exc: v.exc || {}, mode: v.mode === "any" ? "any" : "all", q: String(v.q || ""), flow: flowNo(v.flow), flowDrop: !!v.flowDrop, flowWhy: String(v.flowWhy || ""),
    //   充足率（2026-11-30 Item 15）：fillU＝その切り口が未確認の会社だけ・fillCall＝かけるリストの会社だけ（切り口の札の「充足」から入る）
    fillU: String(v.fillU || ""), fillCall: !!v.fillCall,
    //   リスト管理の行（2026-12-01）：そのリストの、列が値に当たる行と同じ会社だけ（すでに MOCHICALL にあった会社も入る）。グループから開いたときに落とさない
    imp: v.imp && v.imp.l ? { l: String(v.imp.l), name: String(v.imp.name || ""), w: Array.isArray(v.imp.w) ? v.imp.w : [] } : null });
  let f = fOf({}), last = null, saved = [], admin = false, seq = 0;
  try { const v = JSON.parse(localStorage.getItem("kb_cuts_f") || "null"); if (v && typeof v === "object") f = fOf(v); } catch {}
  // リード一覧の列と件数（デモの「列を選ぶ」。このブラウザにだけ覚える）。cut:＝切り口の値、ほかは固定の列
  const COL_FIX = { company: "会社名", person: "担当者", phone: "電話", list: "リスト", flow: "流れの段", icp: "ICP スコア", drop: "落ちた理由" };
  const COL_DEF = ["company", "person", "phone", "cut:source", "cut:hot", "cut:lastResult", "flow", "list"];
  let cols = COL_DEF, lim = 50, colOpen = false;
  // 管理者用の手動の処理（Web 調べ・ATS の推定・精度と鮮度・会社の項目と営業時間）は「管理」の1か所にたたむ（2026-12-06 オーナー決定「使われない機能の引き算」）。
  //   開くたびに閉じた状態から。開いている間は、条件を変えて描き直しても開いたままにする
  let admOpen = false;
  try { const v = JSON.parse(localStorage.getItem("kb_cuts_cols") || "null"); if (v && Array.isArray(v.cols) && v.cols.length) cols = v.cols.map(String).slice(0, 40); if ([50, 200, 500].includes(v && v.lim)) lim = v.lim; } catch {}
  const keepCols = () => { try { localStorage.setItem("kb_cuts_cols", JSON.stringify({ cols, lim })); } catch {} };
  const keep = () => { try { localStorage.setItem("kb_cuts_f", JSON.stringify(f)); } catch {} };
  const has = (side, k, v) => ((f[side] || {})[k] || []).includes(v);
  const toggle = (side, k, v) => { const other = side === "inc" ? "exc" : "inc";
    f[other][k] = (f[other][k] || []).filter((x) => x !== v); if (!f[other][k].length) delete f[other][k];
    const a = f[side][k] || []; f[side][k] = a.includes(v) ? a.filter((x) => x !== v) : [...a, v]; if (!f[side][k].length) delete f[side][k]; };
  const nConds = () => Object.values(f.inc).reduce((a, x) => a + x.length, 0) + Object.values(f.exc).reduce((a, x) => a + x.length, 0) + (f.flow ? 1 : 0) + (f.fillU ? 1 : 0) + (f.imp ? 1 : 0);
  //   リスト管理の行の列の見出し（Bales・SF の取り込みの列名 → 画面の言葉）。知らない列は列名のまま
  const IMP_COL = { operatorName: "所有者", leadSource: "リードソース", status: "リード状況", companyName: "会社名", targetName: "担当者名" };
  // 流れの段（流れの帯で押した段。チップと一覧に出す）。キーはサーバーの段の番号（mc_flow_rows.st と同じ）、[画面の番号, 名前]
  //   2026-11-30 福井さん：MQL・かけられる・ICP 該当を「架けるリスト」（4）にまとめた。前の段2・3で保存したグループは架けるリストとして読む（flowNo）
  const FLOW = { 1: [1, "全件統合"], 4: [2, "架けるリスト"], 5: [3, "ICP スコア B 以上"], 6: [4, "アポ獲得条件"], 7: [5, "割り振り済み"] };
  const flowLab = (n) => (FLOW[n] ? `段${FLOW[n][0]}「${FLOW[n][1]}」` : "");

  async function render(root) {
    const my = ++seq;
    //   前に数えた結果があれば、薄くして残したまま数え直す（条件を押すたびに画面が真っ白になって、見ていた場所が分からなくなるため）
    if (last) draw(root, { busy: true }); else root.innerHTML = '<div class="mc-note">会社を数えています…</div>';
    let d; try { [d] = await Promise.all([post("/api/mccall/cuts", { filters: f, limit: lim }), api("/api/mccall/cuts/saved").then((x) => { saved = x.items || []; admin = !!x.admin; }).catch(() => { saved = []; })]); }
    catch (e) { if (my !== seq || !root.isConnected) return; if (last) draw(root, { err: e.message }); else root.innerHTML = `<div class="mc-note">数えられませんでした：${esc(e.message)}　少し待ってから、もう一度タブを押してください。</div>`; return; }
    if (my !== seq || !root.isConnected) return;
    last = d; admin = admin || !!d.admin; draw(root);
  }
  function chipsHtml(d) {
    const lab = Object.fromEntries((d.cuts || []).map((c) => [c.k, c.label]));
    const one = (side) => Object.entries(f[side]).flatMap(([k, vs]) => vs.map((v) => `<span class="ct-chip ${side}">${side === "exc" ? "除く：" : ""}${esc(lab[k] || k)}＝${esc(v)}<button type="button" data-unchip="${side}" data-k="${esc(k)}" data-v="${esc(v)}" aria-label="この条件を外す">×</button></span>`));
    const fl = !f.flow ? "" : f.flowDrop ? `${esc(flowLab(f.flow))}で落ちた会社${f.flowWhy ? `（${esc(f.flowWhy)}）` : ""}` : f.flow === 4 ? "架けるリストの会社" : `${esc(flowLab(f.flow))}まで来た会社`;
    const fu = f.fillU ? [`<span class="ct-chip inc">未確認：${esc(lab[f.fillU] || f.fillU)}${f.fillCall ? "（かけるリスト）" : ""}<button type="button" data-unfill aria-label="この条件を外す">×</button></span>`] : [];
    const im = f.imp ? [`<span class="ct-chip inc" title="このリストの行と同じ会社（すでに MOCHICALL にあった会社も）">リスト管理：${esc(f.imp.name || f.imp.l)}${(f.imp.w || []).length ? `（${f.imp.w.map(([c, vs]) => `${esc(IMP_COL[c] || c)}＝${esc((vs || []).join("・"))}`).join("・")}）` : ""}<button type="button" data-unimp aria-label="この条件を外す">×</button></span>`] : [];
    const xs = [...im, ...fu, ...(f.flow ? [`<span class="ct-chip ${f.flowDrop ? "exc" : "inc"}">流れ：${fl}<button type="button" data-unflow aria-label="この条件を外す">×</button></span>`] : []), ...one("inc"), ...one("exc")];
    return xs.length ? xs.join("") : '<span class="mc-note">条件なし（全件）</span>';
  }
  // ---- リード一覧（列を選べる） ----
  const colName = (d, k) => (k.startsWith("cut:") ? ((d.cuts || []).find((c) => c.k === k.slice(4)) || {}).label || "" : COL_FIX[k] || "");
  //   いまの列（データがまだ無い切り口・消えた切り口の列は出さない）
  const colsNow = (d) => cols.filter((k) => (k.startsWith("cut:") ? (d.cuts || []).some((c) => c.k === k.slice(4) && c.st !== "none") : COL_FIX[k]));
  const flowCell = (r) => { if (r.flow_st == null) return '<span class="mc-note">流れの外</span>';
    const n = Number(r.flow_st); if (n < 4) return '<span class="ct-fst">1</span>架けるリストの外';
    return `<span class="ct-fst">${FLOW[Math.min(6, n)][0]}</span>${esc(FLOW[Math.min(6, n)][1])}${n >= 6 ? "まで" : "で止まり"}`; };
  const cell = (r, k) => k === "company" ? `<td title="${esc(r.company)}">${esc(r.company)}</td>` : k === "person" ? `<td>${esc(r.person)}</td>` : k === "phone" ? `<td>${esc(r.phone)}</td>`
    : k === "list" ? `<td title="${esc(r.list)}">${esc(r.list)}</td>` : k === "flow" ? `<td>${flowCell(r)}</td>` : k === "icp" ? `<td>${r.flow_icp == null ? "" : `${esc(r.flow_icp)}点${r.flow_band ? `（${esc(r.flow_band)}）` : ""}`}</td>`
    : k === "drop" ? `<td title="${esc(r.flow_drop)}">${esc(r.flow_drop)}</td>` : `<td title="${esc((r.x || {})[k.slice(4)])}">${esc((r.x || {})[k.slice(4)])}</td>`;
  function listHtml(d) {
    const cs = colsNow(d);
    return `<div class="ct-tbl"><table><thead><tr>${cs.map((k) => `<th>${esc(colName(d, k))}</th>`).join("")}</tr></thead><tbody>
      ${(d.rows || []).map((r) => `<tr>${cs.map((k) => cell(r, k)).join("")}</tr>`).join("") || `<tr><td colspan="${cs.length || 1}" class="mc-note">当てはまるリードがありません。</td></tr>`}</tbody></table></div>`;
  }
  function colPicker(d) {
    const box = (k) => `<label class="ct-colc"><input type="checkbox" data-col="${esc(k)}" ${cols.includes(k) ? "checked" : ""}>${esc(colName(d, k))}</label>`;
    return `<div class="ct-box ct-cols"><div class="ct-sub">基本</div><div class="ct-colw">${Object.keys(COL_FIX).map(box).join("")}</div>
      <div class="ct-sub">切り口の値</div><div class="ct-colw">${(d.cuts || []).filter((c) => c.st !== "none").map((c) => box(`cut:${c.k}`)).join("")}</div>
      <div class="ct-row" style="margin-top:6px"><button type="button" class="mt-btn ghost" data-colreset>はじめの列に戻す</button><span class="mc-note">流れの段・ICP スコア・落ちた理由は、リスト管理から入った会社だけに出ます</span></div></div>`;
  }
  // ---- 画面（2026-12-25 福井さん「切り口で見るが見にくい。もっと直感的でごちゃつかないように」）----
  //   前は、流れ・充足率・理由・グループ・管理・26枚のカードを1ページに全部並べていて、どこから見ればよいか分からなかった。
  //   いまは「左で切り口を1つ選ぶ → 右にその中身だけ出る」。毎日は使わないもの（流れ・充足率・管理）は「くわしく見る」にたたむ。
  //   前のように全部のカードを見比べたいときは、左の下の「全部を並べて見る」で切り替えられる
  const CATS = [
    { k: "why", label: "今かける理由", cuts: ["intent", "trigger", "when", "followup", "lostNext", "resch", "event"] },
    { k: "co", label: "どんな会社か", cuts: ["gyokai", "gyoshu", "emp", "pref"] },
    { k: "hire", label: "採用のしかた", cuts: ["hires", "segments", "newgrad", "newgradMedia", "mynavi", "competitor", "line"] },
    { k: "call", label: "これまでの架電", cuts: ["lastResult", "last", "stage", "hot", "person", "lost"] },
    { k: "src", label: "リストの出どころ", cuts: ["source", "list"] },
  ];
  //   切り口があとから増えても画面から消えないように、どこにも入れていないものは「そのほか」に出す
  const catsOf = (d) => { const have = new Set((d.cuts || []).map((c) => c.k)), known = new Set(CATS.flatMap((g) => g.cuts));
    const etc = (d.cuts || []).filter((c) => !known.has(c.k)).map((c) => c.k);
    return [...CATS, ...(etc.length ? [{ k: "etc", label: "そのほか", cuts: etc }] : [])].map((g) => ({ ...g, cuts: g.cuts.filter((k) => have.has(k)) })).filter((g) => g.cuts.length); };
  let pick = "gyokai", board = false, moreOpen = false, naming = false, grpOpen = false, composing = false;
  try { pick = localStorage.getItem("kb_cuts_pick") || "gyokai"; board = localStorage.getItem("kb_cuts_board") === "1"; } catch {}
  const setPick = (k) => { pick = k; try { localStorage.setItem("kb_cuts_pick", k); } catch {} };
  const nOf = (k) => (f.inc[k] || []).length + (f.exc[k] || []).length;
  const CARET = '<svg class="cx-ca" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
  const CHECK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const MINUS = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" aria-hidden="true"><path d="M6 12h12"/></svg>';
  const GIVE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19.5c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><path d="M16 9.5h5M18.5 7v5"/></svg>';

  // 左：切り口の目次。開いている分類だけ中の切り口を出す（26個を一度に並べない）
  function navHtml(d, byK) {
    const cats = catsOf(d), cur = cats.find((g) => g.cuts.includes(pick)) || cats[0];
    return `<nav class="cx-nav" aria-label="切り口を選ぶ">${cats.map((g) => { const on = g === cur, n = g.cuts.reduce((a, k) => a + nOf(k), 0);
      return `<div class="cx-g ${on ? "on" : ""}"><button type="button" class="cx-gh" data-cat="${g.k}" aria-expanded="${on}">${CARET}<span>${g.label}</span>${n ? `<em>${n}</em>` : ""}</button>
        ${on ? `<div class="cx-gl">${g.cuts.map((k) => { const c = byK[k]; return `<button type="button" class="${k === pick ? "on" : ""} ${c.st === "none" ? "no" : ""}" data-pick="${esc(k)}" ${k === pick ? 'aria-current="true"' : ""}><span>${esc(c.label)}</span>${nOf(k) ? `<em>${nOf(k)}</em>` : ""}</button>`; }).join("")}</div>` : ""}</div>`; }).join("")}
      <button type="button" class="cx-all" data-board>全部を並べて見る</button></nav>`;
  }
  // 右：選んだ切り口の中身。行を押すと条件に足す（もう一度で外す）・右の「除く」でその値を外す
  function panelHtml(c) {
    if (!c) return '<section class="cx-panel"><div class="ct-empty">左から切り口を選んでください。</div></section>';
    const max = Math.max(1, ...c.items.map((x) => x.n)), none = c.st === "none" && !c.items.some((x) => !x.rest && x.n);
    const cells = (x) => `<em>${nf(x.n)}</em>${rates(x)}`;
    const row = (x) => { if (x.rest) return `<div class="cx-r rest"><div class="cx-v" title="件数の多い順で上に出していないもの"><i></i><span class="nm">${esc(x.label)}</span><span class="b"></span>${cells(x)}</div></div>`;
      const inc = has("inc", c.k, x.v), exc = has("exc", c.k, x.v);
      return `<div class="cx-r ${inc ? "inc" : exc ? "exc" : ""}"><button type="button" class="cx-v" data-k="${esc(c.k)}" data-v="${esc(x.v)}" aria-pressed="${inc}"><i>${inc ? CHECK : exc ? MINUS : ""}</i><span class="nm" title="${esc(x.v)}">${esc(x.v)}</span><span class="b"><u style="width:${(x.n / max * 100).toFixed(1)}%"></u></span>${cells(x)}</button>
        <button type="button" class="cx-x" data-exk="${esc(c.k)}" data-exv="${esc(x.v)}" aria-pressed="${exc}" title="${exc ? "除くのをやめる" : `「${esc(x.v)}」の会社を除く`}">除く</button></div>`; };
    return `<section class="cx-panel" aria-label="${esc(c.label)}"><div class="cx-ph"><h4>${esc(c.label)}</h4>${c.st === "part" ? `<span class="ct-st part">${ST.part}</span>` : ""}${fill.badge(c.k)}<span style="flex:1"></span>
        <details class="cx-src"><summary>データの出どころ</summary><p>${esc(c.src || "")}</p></details></div>
      ${none && !c.items.length ? `<div class="ct-empty">まだデータがありません。${esc(c.st2 || "")}</div>` : !c.items.length ? '<div class="ct-empty">当てはまる会社がありません。ほかの条件を外すと出てきます。</div>'
        : `<div class="cx-hd"><span></span><span>押すと条件に入ります</span><span></span><em>会社</em><small title="担当者と話せた ÷ 架電した会社">接続率</small><small title="アポ獲得 ÷ 担当者と話せた">接続→アポ</small><small title="アポ獲得 ÷ 架電した会社">アポ率</small></div>${c.items.map(row).join("")}`}</section>`;
  }
  // 「すぐ選ぶ」：よく使う条件だけを1行に。0件の値は押しても意味が無いので出さない
  function quickHtml(byK) {
    const q = (k, v, lab) => { const x = ((byK[k] || {}).items || []).find((y) => y.v === v && !y.rest); const on = has("inc", k, v);
      return (x && x.n) || on ? `<button type="button" class="ct-pill ${on ? "inc" : has("exc", k, v) ? "exc" : ""}" data-k="${k}" data-v="${esc(v)}">${lab}${x ? `<em>${nf(x.n)}</em>` : ""}</button>` : ""; };
    return `<div class="cx-quick"><b>すぐ選ぶ</b><button type="button" class="ct-pill ${f.flow === 4 && !f.flowDrop ? "inc" : ""}" data-qflow title="いまかけてよい会社（上の「かけるリストの条件」に合う会社）だけにします">かけるリストの会社</button>
      ${q("intent", "窓が開いている", "採用の動きあり")}${q("intent", "予兆あり", "動きの予兆あり")}${q("when", "今月", "検討時期が今月")}${q("when", "来月", "検討時期が来月")}${q("when", "時期が過ぎた", "検討時期が過ぎた")}
      <details class="cx-grp" data-grpbox ${grpOpen ? "open" : ""}><summary>グループから選ぶ<em>${nf(saved.length)}</em></summary><div class="ct-saved">${saved.length ? saved.map((x) => `<div class="ct-sv"><button type="button" class="go" data-sv="${x.id}" title="このグループの条件にする">${esc(x.name)}<small>${esc(String(x.by_user || "").split("@")[0])}</small></button>${admin ? `<button type="button" class="x" data-svx="${x.id}" title="このグループを消す（リードと割り振りは変わりません）" aria-label="${esc(x.name)} を消す">×</button>` : ""}</div>`).join("") : '<div class="mc-note">まだありません。条件を選んでから「グループにする」を押すと、ここに並びます。</div>'}</div></details></div>`;
  }
  // 前の見え方（全部の切り口をカードで並べる）。見比べたい人のために残す
  function boardHtml(d) {
    const card = (c) => {
      const max = Math.max(1, ...c.items.map((x) => x.n));
      const body = c.st === "none" && !c.items.length ? `<div class="ct-empty">まだデータがありません</div>`
        : c.items.length ? c.items.map((x) => x.rest ? `<div class="ct-v rest" title="件数の多い順で上に出していないもの"><span>${esc(x.label)}</span><em>${nf(x.n)}</em>${rates(x)}</div>`
          : `<button type="button" class="ct-v ${has("inc", c.k, x.v) ? "inc" : has("exc", c.k, x.v) ? "exc" : ""}" data-k="${esc(c.k)}" data-v="${esc(x.v)}" title="${esc(x.v)}：架電 ${nf(x.called)}・担当者と話せた ${nf(x.conn)}・アポ ${nf(x.apo)}（Shift を押しながら押すと除く）"><span>${esc(x.v)}</span><em>${nf(x.n)}</em>${rates(x)}<i style="width:${Math.round(x.n / max * 100)}%"></i></button>`).join("")
        : '<div class="ct-empty">当てはまる会社がありません</div>';
      return `<div class="ct-card"><div class="ct-card-h"><b>${esc(c.label)}</b></div>${c.items.length ? '<div class="ct-vh"><span>値</span><em>会社</em><small>接続率</small><small>接続→アポ</small><small>アポ率</small></div>' : ""}${body}</div>`;
    };
    const byK = Object.fromEntries((d.cuts || []).map((c) => [c.k, c]));
    return `<div class="cx-bh"><button type="button" class="mt-btn ghost" data-board>1つずつ見る</button></div>${catsOf(d).map((g) => `<div class="ct-gh"><h4>${g.label}</h4></div><div class="ct-board rt3">${g.cuts.map((k) => card(byK[k])).join("")}</div>`).join("")}`;
  }

  //   条件の行は、何も選んでいないときも出す（1つ目を押した瞬間に行が増えると、下の画面がずれて続けて押せない）
  function draw(root, o = {}) {
    const d = last; if (!d) return;
    const byK = Object.fromEntries((d.cuts || []).map((c) => [c.k, c]));
    if (!byK[pick]) pick = (catsOf(d)[0] || { cuts: [""] }).cuts[0];
    // 検索欄に入力している途中で描き直しても、続けて打てるように、カーソルの位置を戻す
    const ae = document.activeElement, typing = ae && root.contains(ae) && ae.matches("[data-q],[data-svname]") ? { q: ae.matches("[data-q]"), v: ae.value, s: ae.selectionStart } : null;
    const any = nConds() > 0 || !!f.q, kinds = new Set([...Object.keys(f.inc), ...Object.keys(f.exc)]).size + (f.flow ? 1 : 0) + (f.fillU ? 1 : 0) + (f.imp ? 1 : 0);
    const kpi = (cls, lab, a, b, tip) => `<span class="cx-k ${cls}" title="${tip}"><small>${lab}</small><b>${rate(a, b)}</b></span>`;
    root.innerHTML = `<div class="cx ${o.busy ? "busy" : ""}" aria-busy="${!!o.busy}">
      <div class="cx-top">
        <div class="cx-sum"><span class="cx-n"><small>${any ? "当てはまる会社" : "すべての会社"}</small><b>${nf(d.total)}</b>${any ? `<small>／${nf(d.all)}社</small>` : "<small>社</small>"}</span>
          ${kpi("cn", "接続率", d.conn, d.called, `担当者と話せた ${nf(d.conn)} ÷ 架電した会社 ${nf(d.called)}`)}${kpi("ca", "接続→アポ", d.apo, d.conn, `アポ ${nf(d.apo)} ÷ 担当者と話せた ${nf(d.conn)}`)}${kpi("ap", "アポ率", d.apo, d.called, `アポ ${nf(d.apo)} ÷ 架電した会社 ${nf(d.called)}`)}
          <span class="cx-wait" role="status">${o.busy ? "数え直しています…" : ""}</span><span style="flex:1"></span>
          ${admin ? `<button type="button" class="mt-btn ghost" data-name ${any ? "" : "disabled"} title="${any ? "いまの条件に名前を付けて残します。全体像のグループに並び、あとから配れます" : "先に条件を選んでください"}">${SAVE_ICO}グループにする</button>
          <button type="button" class="mt-btn" data-cutgive ${any ? "" : "disabled"} title="${any ? "いまの条件に当てはまる会社を、インサイドに配ります。配る前に下見を出します" : "先に条件を選んでください"}">${GIVE}インサイドに配る</button>` : ""}</div>
        ${naming && any && admin ? `<div class="cx-name"><input class="ct-inp" data-svname maxlength="60" placeholder="グループの名前（例：製造業・検討時期が今月）" aria-label="グループの名前"><button type="button" class="mt-btn" data-svsave>この名前で残す</button><button type="button" class="mt-btn ghost" data-namex>やめる</button></div>` : ""}
        ${o.err ? `<div class="ct-lerr">数え直せませんでした：${esc(o.err)}　下は前に数えた結果です。少し待ってから、もう一度条件を押してください。</div>` : ""}
        <div class="cx-conds"><span class="cx-cl">選んだ条件</span><div class="ct-chips">${any ? "" : '<span class="mc-note">まだありません。下から選ぶと、当てはまる会社だけに絞ります</span>'}${nConds() ? chipsHtml(d) : ""}${f.q ? `<span class="ct-chip inc">検索：${esc(f.q)}<button type="button" data-unq aria-label="検索をやめる">×</button></span>` : ""}</div>
          ${kinds > 1 ? `<div class="ct-seg"><button type="button" data-mode="all" class="${f.mode !== "any" ? "on" : ""}" title="選んだ条件の全部に当てはまる会社">すべて満たす</button><button type="button" data-mode="any" class="${f.mode === "any" ? "on" : ""}" title="選んだ条件のどれか1つにでも当てはまる会社">どれかを満たす</button></div>` : ""}
          ${any ? '<button type="button" class="cx-clear" data-clear>全部外す</button>' : ""}</div>
      </div>
      ${quickHtml(byK)}
      ${board ? boardHtml(d) : `<div class="cx-main">${navHtml(d, byK)}${panelHtml(byK[pick])}</div>`}
      <div class="cx-lh"><h4>当てはまる会社</h4><span class="mc-note">${d.total > (d.limit || 50) ? `ホットな順に${nf(d.limit || 50)}社を表示（全${nf(d.total)}社）` : `${nf(d.total)}社`}</span><span style="flex:1"></span>
        <input class="ct-inp" type="search" data-q placeholder="会社名・担当者・電話で探す" value="${esc(typing && typing.q ? typing.v : f.q)}" aria-label="会社名・担当者・電話で探す">
        <select class="ct-inp" data-lim aria-label="表に出す件数">${[50, 200, 500].map((n) => `<option value="${n}" ${lim === n ? "selected" : ""}>${n}件ずつ</option>`).join("")}</select>
        <button type="button" class="mt-btn ghost" data-colopen aria-expanded="${colOpen}">${colOpen ? "列を閉じる" : "列を選ぶ"}</button></div>
      ${colOpen ? colPicker(d) : ""}
      ${d.rowsErr ? `<div class="mc-note">一覧を作れませんでした：${esc(d.rowsErr)}　件数と切り口はそのまま使えます。少し待ってから、もう一度タブを押してください。</div>` : listHtml(d)}
      <details class="cx-more" data-more ${moreOpen ? "open" : ""}><summary>${CARET}くわしく見る<small>リードの流れ・データの充足率${admin ? "・管理" : ""}</small></summary>
        <div data-flowbar></div>
        <div class="ct-box fz-box" data-fillbar></div>
        ${admin ? `<details class="ct-box ct-adm" data-adm ${admOpen ? "open" : ""}><summary><b>管理</b><span class="mc-note">手で動かす処理（足りない情報の Web 調べ・利用ATSの推定・リードの精度と鮮度・会社の項目と営業時間・SF にリードを作る・SF の紐づけを直す・SF のレポートからリストを作る）</span></summary>
        <div class="ct-launch" data-cutweb></div><div class="ct-launch" data-atsest></div><div class="ct-launch" data-quality></div><div class="ct-launch" data-factsp></div><div class="ct-launch" data-launch></div><div class="ct-launch" data-linkfix></div><div class="ct-launch" data-sfrep></div></details>` : ""}
      </details></div>`;
    if (typing) { const el = root.querySelector(typing.q ? "[data-q]" : "[data-svname]"); if (el) { if (!typing.q) el.value = typing.v; el.focus({ preventScroll: true }); try { el.setSelectionRange(typing.s, typing.s); } catch {} } }
    wire(root);
  }
  // 「グループから選ぶ」は、外を押したら閉じる
  document.addEventListener("click", (e) => { if (!grpOpen || (e.target.closest && e.target.closest("[data-grpbox]")) || !e.target.isConnected) return; const b = document.querySelector("[data-grpbox]"); if (b) b.open = false; });
  function wire(root) {
    const $1 = (s) => root.querySelector(s), on = (s, fn, ev = "click") => root.querySelectorAll(s).forEach((b) => b.addEventListener(ev, (e) => fn(b, e)));
    const again = () => { keep(); render(root); };
    const redraw = () => { if (root.isConnected) draw(root); };
    on("[data-cat]", (b) => { const g = catsOf(last).find((x) => x.k === b.dataset.cat); if (g && !g.cuts.includes(pick)) { setPick(g.cuts[0]); redraw(); root.querySelector(`[data-pick="${CSS.escape(pick)}"]`)?.focus({ preventScroll: true }); } });
    on("[data-pick]", (b) => { setPick(b.dataset.pick); redraw(); root.querySelector(`[data-pick="${CSS.escape(pick)}"]`)?.focus({ preventScroll: true }); });
    on("[data-board]", () => { board = !board; try { localStorage.setItem("kb_cuts_board", board ? "1" : "0"); } catch {} redraw(); });
    on("[data-k][data-v]:not([data-unchip])", (b, e) => { const { k, v } = b.dataset; toggle(e.shiftKey || e.altKey ? "exc" : has("exc", k, v) ? "exc" : "inc", k, v); again(); });   // 除いている値を押したら、まず除くのをやめる
    on("[data-exk]", (b) => { toggle("exc", b.dataset.exk, b.dataset.exv); again(); });
    on("[data-qflow]", () => { const was = f.flow === 4 && !f.flowDrop; f.flow = was ? 0 : 4; f.flowDrop = false; f.flowWhy = ""; again(); });
    on("[data-unchip]", (b) => { const side = b.dataset.unchip, k = b.dataset.k; f[side][k] = (f[side][k] || []).filter((x) => x !== b.dataset.v); if (!f[side][k].length) delete f[side][k]; again(); });
    on("[data-unflow]", () => { f.flow = 0; f.flowDrop = false; f.flowWhy = ""; again(); });
    on("[data-unfill]", () => { f.fillU = ""; f.fillCall = false; again(); });
    on("[data-unimp]", () => { f.imp = null; again(); });
    on("[data-unq]", () => { f.q = ""; again(); });
    on("[data-mode]", (b) => { if (f.mode === b.dataset.mode) return; f.mode = b.dataset.mode; again(); });
    on("[data-clear]", () => { f = fOf({}); naming = false; again(); });
    on("[data-fillu]", (b) => { f.fillU = b.dataset.fillu; f.fillCall = true; again(); });
    //   検索：変換の途中で描き直すと打ちかけの文字が消えるので、変換が終わってから数える
    const qi = $1("[data-q]"); let tm = null; const find = () => { clearTimeout(tm); tm = setTimeout(() => { if (composing || !qi.isConnected) return; const v = qi.value.trim(); if (v !== f.q) { f.q = v; again(); } }, 500); };
    qi.addEventListener("compositionstart", () => { composing = true; }); qi.addEventListener("compositionend", () => { composing = false; find(); }); qi.addEventListener("input", find);
    on("[data-lim]", (b) => { lim = Number(b.value) || 50; keepCols(); render(root); }, "change");
    on("[data-colopen]", () => { colOpen = !colOpen; redraw(); });
    on("[data-col]", (b) => { const k = b.dataset.col; cols = b.checked ? [...cols.filter((x) => x !== k), k] : cols.filter((x) => x !== k); keepCols(); redraw(); }, "change");
    on("[data-colreset]", () => { cols = COL_DEF; keepCols(); redraw(); });
    on("[data-cutgive]", () => { if (!window.mcFlow) return;
      const g = saved.find((x) => JSON.stringify(fOf(x.filters || {})) === JSON.stringify(f)); window.mcFlow.assign(g ? { group: g.id } : { cuts: f }, () => render(root)); });
    // グループ：選ぶ・残す・消す
    const gb = $1("[data-grpbox]"); gb.addEventListener("toggle", () => { grpOpen = gb.open; });
    on("[data-sv]", (b) => { const x = saved.find((y) => String(y.id) === b.dataset.sv); if (!x) return; f = fOf(x.filters || {}); grpOpen = false; again(); });
    on("[data-svx]", async (b) => { const x = saved.find((y) => String(y.id) === b.dataset.svx); if (!x) return;
      if (!confirm(`グループ「${x.name}」を消しますか？（ほかの人の画面からも消えます。リードと、もう配った担当は変わりません）`)) return;
      try { await api(`/api/mccall/cuts/saved/${encodeURIComponent(x.id)}`, { method: "DELETE" }); render(root); } catch (e) { alert("消せませんでした：" + e.message); } });
    on("[data-name]", () => { naming = true; redraw(); $1("[data-svname]")?.focus(); });
    on("[data-namex]", () => { naming = false; redraw(); });
    const save = async () => { const i = $1("[data-svname]"), nm = i.value.trim(); if (!nm) { i.focus(); return; }
      const btn = $1("[data-svsave]"); btn.disabled = true;
      try { await post("/api/mccall/cuts/saved", { name: nm, filters: f }); naming = false; grpOpen = true; render(root); } catch (er) { btn.disabled = false; alert("保存できませんでした：" + er.message); } };
    on("[data-svsave]", save);
    on("[data-svname]", (i, e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); save(); } }, "keydown");
    // 「くわしく見る」：開いたときにだけ読む・描く（閉じている間は、流れと充足率の通信もしない）
    const more = $1("[data-more]"), adm = $1("[data-adm]");
    const drawAdm = () => { cutweb.draw(adm.querySelector("[data-cutweb]")); atsest.draw(adm.querySelector("[data-atsest]")); quality.draw(adm.querySelector("[data-quality]")); factsp.draw(adm.querySelector("[data-factsp]"));
      launch.draw(adm.querySelector("[data-launch]")); linkfix.draw(adm.querySelector("[data-linkfix]")); sfrep.draw(adm.querySelector("[data-sfrep]")); };
    //   流れの段を押すと、その段まで来た会社で切り口を絞る（2026-11-29 福井さん）
    const drawMore = () => { fill.draw($1("[data-fillbar]"), { redraw });
      if (window.mcFlow) window.mcFlow.bar($1("[data-flowbar]"), { stage: f.flow || 0, drop: f.flowDrop, why: f.flowWhy,
        onStage: (n, x = {}) => { f.flow = n; f.flowDrop = !!(n && x.drop); f.flowWhy = f.flowDrop ? String(x.why || "") : ""; again(); } });
      if (adm && adm.open) drawAdm(); };
    if (more.open) drawMore();
    more.addEventListener("toggle", () => { if (moreOpen === more.open) return; moreOpen = more.open; if (moreOpen) drawMore(); });
    if (adm) adm.addEventListener("toggle", () => { if (admOpen === adm.open) return; admOpen = adm.open; if (admOpen) drawAdm(); });
  }
  // ---- データの充足率と「埋める作業」（2026-11-30 福井さん Item 15「すべての切り口で、かけるリストが情報のある状態に」）----
  //   情報がある＝値が分かっている（分かる）か、確かめた結果「無い」と分かっている（確認済みで無し）。未確認を0にしていく。
  //   未確認は「自動で調べ中」（企業調査・Web 調べ・夜の読み直しを待てば埋まる）と「自動では分からない」（人が確かめる）に分けて出す。
  //   埋める作業：自動では分からない項目が残る会社を1件ずつ出し、会社のサイト・マイナビ・Google 検索を見ながらワンタッチで入れる（だれが何件入れたかを数える）
  const fill = (() => {
    let st = null, busy = false, err = "", view = "", el = null, cb = {}, loaded = false;
    let tOpen = false, tasks = null, tBusy = false, tErr = "", who = [], done = {}, multi = {};
    const pct = (x) => (x == null ? "-" : `${(x * 100).toFixed(1)}%`);
    const KIND = [["k", "分かっている"], ["n", "確認済みで無し"], ["a", "自動で調べ中"], ["u", "自動では分からない"]];
    const sumOf = (o) => { const t = [0, 0, 0, 0]; for (const c of (st && st.cuts) || []) { const b = (o.by || {})[c.k] || [0, 0, 0, 0]; for (let i = 0; i < 4; i++) t[i] += b[i]; } return t; };
    const rateOf = (b) => { const all = b[0] + b[1] + b[2] + b[3]; return all ? (b[0] + b[1]) / all : null; };
    const stack = (b) => { const all = Math.max(1, b[0] + b[1] + b[2] + b[3]); return `<div class="fz-bar" role="img" aria-label="${KIND.map(([, l], i) => `${l} ${nf(b[i])}`).join("・")}">${KIND.map(([k], i) => `<i class="${k}" style="width:${b[i] / all * 100}%"></i>`).join("")}</div>`; };
    //   数え直しは裏で行われ、その間は前に数えた値（building）が返る。数え終わるまで20秒ごとに読み直す（画面を離れたら止める・10回まで）
    let polls = 0, pollT = null;
    async function load(fresh) {
      busy = true; err = ""; paint(); clearTimeout(pollT);
      let building = false;
      try { const j = await api(`/api/mccall/fill/stats${fresh ? "?fresh=1" : ""}`); building = !!(j && j.building); st = j && j.total ? j : st; } catch (e) { err = e.message; }
      busy = false; loaded = true; if (cb.redraw) cb.redraw(); else paint();
      if (building && polls < 10) { polls++; pollT = setTimeout(() => { if (el && el.isConnected) load(false); }, 20e3); } else polls = 0;
    }
    // 切り口の札に出す「充足 xx%・未確認 N件」（押すと、その切り口が未確認のかけるリストの会社を下の一覧に出す）
    function badge(k) {
      if (!st || !st.total) return "";
      const b = (st.total.by || {})[k]; if (!b) return "";
      const un = b[2] + b[3], r = rateOf(b);
      return `<button type="button" class="fz-badge ${un ? "" : "full"}" data-fillu="${esc(k)}" title="かけるリストのうち、分かっている ${nf(b[0])}・確認済みで無し ${nf(b[1])}・自動で調べ中 ${nf(b[2])}・自動では分からない ${nf(b[3])}。押すと未確認の会社だけにします" ${un ? "" : "disabled"}>充足 ${pct(r)}${un ? `<small>未確認 ${nf(un)}</small>` : ""}</button>`;
    }
    function tableHtml(rows, nameOf) {
      return `<div class="ct-tbl"><table><thead><tr><th>${view === "lists" ? "リスト" : "メンバー"}</th><th>会社</th><th>充足率</th><th>自動で調べ中</th><th>自動では分からない</th><th></th></tr></thead><tbody>
        ${rows.map((x) => { const b = sumOf(x); return `<tr><td title="${esc(nameOf(x))}">${esc(nameOf(x))}</td><td>${nf(x.n)}</td><td><b>${pct(x.rate)}</b></td><td>${nf(b[2])}</td><td>${nf(b[3])}</td><td style="min-width:110px">${stack(b)}</td></tr>`; }).join("") || '<tr><td colspan="6" class="mc-note">まだありません。</td></tr>'}</tbody></table></div>`;
    }
    function paint() {
      if (!el || !el.isConnected) return;
      if (!st) { el.innerHTML = `<div class="fz-h"><b>データの充足率</b>${err ? `<span class="ct-lerr">数えられませんでした：${esc(err)}</span><button type="button" class="mt-btn ghost" data-flre>もう一度</button>` : '<span class="mc-note">数えています…</span>'}</div>`;
        el.querySelector("[data-flre]")?.addEventListener("click", () => load(false)); return; }
      const T = sumOf(st.total), D = st.today && st.today.n ? sumOf(st.today) : null;
      const prev = (st.hist || []).find((h) => h.day !== (st.hist[0] || {}).day && h.rate != null);
      el.innerHTML = `<div class="fz-h"><b>データの充足率</b><span class="mc-note">架けるリストの会社${nf(st.total.n)}件 × 切り口 ${nf((st.cuts || []).length)}</span>
          <span class="fz-big">${pct(st.rate)}</span>${D ? `<span class="mc-note">今日の100件 <b class="fz-mid">${pct(st.todayRate)}</b>（${nf(st.today.n)}件）</span>` : ""}
          ${prev ? `<span class="mc-note">${esc(prev.day.slice(5).replace("-", "/"))}は ${pct(prev.rate)}</span>` : ""}<span style="flex:1"></span>
          <div class="ct-seg"><button type="button" data-flv="lists" class="${view === "lists" ? "on" : ""}">リストごと</button><button type="button" data-flv="members" class="${view === "members" ? "on" : ""}">メンバーごと</button></div>
          ${st.admin ? `<button type="button" class="mt-btn ghost" data-flre ${busy ? "disabled" : ""}>${busy ? "数えています…" : "数え直す"}</button>` : ""}
          <button type="button" class="mt-btn" data-fltask aria-expanded="${tOpen}">${tOpen ? "埋める作業を閉じる" : "埋める作業を始める"}</button></div>
        ${stack(T)}
        <div class="fz-leg">${KIND.map(([k, l], i) => `<span><i class="${k}"></i>${l} ${nf(T[i])}</span>`).join("")}<span class="mc-note">（会社×切り口の数。${esc(st.at ? new Date(st.at).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }) : "")} に数えた値${st.building ? "・いま裏で数え直しています" : "・10分ごとに数え直します"}。切り口の「充足」を押すと、その切り口が未確認の会社だけにします）</span></div>
        ${st.partial ? `<div class="mc-note">リスト管理の表が読めなかったので、今日の100件とメンバーごとは数えていません。</div>` : ""}
        ${view === "lists" ? tableHtml(st.lists || [], (x) => x.name) : view === "members" ? tableHtml(st.members || [], (x) => String(x.who || "").split("@")[0]) : ""}
        ${tOpen ? '<div class="fz-task" data-fltaskbox></div>' : ""}`;
      el.querySelectorAll("[data-flv]").forEach((b) => b.addEventListener("click", () => { view = view === b.dataset.flv ? "" : b.dataset.flv; paint(); }));
      el.querySelector("[data-flre]")?.addEventListener("click", () => load(true));
      el.querySelector("[data-fltask]")?.addEventListener("click", () => { tOpen = !tOpen; paint(); if (tOpen && !tasks) loadTasks(); });
      if (tOpen) paintTask();
    }
    // ---- 埋める作業 ----
    async function loadTasks() {
      tBusy = true; tErr = ""; done = {}; multi = {}; paintTask();
      try { const j = await api("/api/mccall/fill/tasks?limit=20"); tasks = j.items || []; who = j.who || []; } catch (e) { tErr = e.message; tasks = tasks || []; }
      tBusy = false; paintTask();
    }
    const cur = () => (tasks || []).find((t) => t.missing.some((m) => !done[`${t.id}:${m.k}`])) || null;
    function ctl(t, m) {
      const id = `${t.id}:${m.k}`, ai = t.ai && t.ai[m.k] != null ? t.ai[m.k] : null;
      const aiBtn = ai != null ? `<button type="button" class="fz-chip fz-ai" data-fa="${esc(m.k)}" data-v="${esc(JSON.stringify(ai))}" title="通話の文字起こしから AI が拾った候補です。確かめてから押してください">候補：${esc(Array.isArray(ai) ? ai.join("・") : ai)}</button>` : "";
      const btn = (v, l = v) => `<button type="button" class="fz-chip" data-fa="${esc(m.k)}" data-v="${esc(JSON.stringify(v))}">${esc(l)}</button>`;
      let body = "";
      if (m.type === "choice") body = m.opts.map((v) => btn(v)).join("");
      else if (m.type === "month" || m.type === "select") body = `<select class="ct-inp" data-fsel="${esc(m.k)}" aria-label="${esc(m.label)}"><option value="">選ぶ</option>${m.opts.map((v) => `<option>${esc(v)}</option>`).join("")}</select>`;
      else if (m.type === "num") body = `<input class="ct-inp" type="number" min="1" max="99999" data-ftxt="${esc(m.k)}" placeholder="人数" style="width:80px" aria-label="${esc(m.label)}"><button type="button" class="mt-btn ghost" data-fput="${esc(m.k)}">入れる</button>${btn(m.none)}`;
      else if (m.type === "multi") { const sel = multi[id] || []; body = m.opts.map((v) => `<button type="button" class="fz-chip" data-fm="${esc(m.k)}" data-v="${esc(v)}" aria-pressed="${sel.includes(v)}">${esc(v)}</button>`).join("")
        + `<button type="button" class="mt-btn ghost" data-fmput="${esc(m.k)}" ${sel.length ? "" : "disabled"}>入れる</button>${btn([m.none], m.none)}`; }
      else body = `<input class="ct-inp" data-ftxt="${esc(m.k)}" maxlength="40" placeholder="${esc(m.label)}" style="width:160px" aria-label="${esc(m.label)}"><button type="button" class="mt-btn ghost" data-fput="${esc(m.k)}">入れる</button>`;
      return `<div class="fz-q"><b>${esc(m.label)}</b><div class="fz-chips">${aiBtn}${body}<button type="button" class="mt-btn ghost fz-skip" data-fskip="${esc(m.k)}" title="確かめたが分からなかった（14日は一覧に出しません）">分からなかった</button></div></div>`;
    }
    function paintTask() {
      const box = el && el.querySelector("[data-fltaskbox]"); if (!box) return;
      const whoHtml = who.length ? `<div class="fz-who"><span class="mc-note">埋めた件数（7日）</span>${who.slice(0, 12).map((w) => `<span>${esc(String(w.who || "").split("@")[0] || "（不明）")} <b>${nf(w.today)}</b><small>今日／${nf(w.week)}</small></span>`).join("")}</div>` : "";
      if (tBusy && !tasks) { box.innerHTML = '<div class="mc-note">未確認が残る会社を探しています…</div>'; return; }
      const t = cur();
      if (!t) { box.innerHTML = `${tErr ? `<div class="ct-lerr">読めませんでした：${esc(tErr)}</div>` : `<div class="mc-note">${tasks && tasks.length ? "この20件は終わりました。" : "自動では分からない項目が残る会社はありません（かけるリストのうち、あなたが入れるリスト）。"}</div>`}
        <div class="ct-row"><button type="button" class="mt-btn" data-fnext ${tBusy ? "disabled" : ""}>次の20件を出す</button></div>${whoHtml}`;
        box.querySelector("[data-fnext]")?.addEventListener("click", () => { tasks = null; loadTasks(); if (cb.redraw) load(true); }); return; }
      const left = (tasks || []).filter((x) => x.missing.some((m) => !done[`${x.id}:${m.k}`])).length;
      const q = encodeURIComponent(t.company);
      const links = [t.site && `<a href="${esc(t.site)}" target="_blank" rel="noopener">会社のサイト</a>`,
        `<a href="${esc(t.mynaviUrl || `https://www.google.com/search?q=${q}+site%3Ajob.mynavi.jp`)}" target="_blank" rel="noopener">マイナビ</a>`,
        `<a href="https://www.google.com/search?q=${q}" target="_blank" rel="noopener">Google 検索</a>`].filter(Boolean).join("");
      box.innerHTML = `<div class="fz-co"><div class="ct-row"><b class="fz-name">${esc(t.company)}</b>${t.today ? '<span class="ct-st ok">今日の100件</span>' : ""}<span class="mc-note">${esc(t.list || "")}${t.phone ? `・${esc(t.phone)}` : ""}</span>
          <span style="flex:1"></span><span class="mc-note">残り ${nf(left)}社</span><button type="button" class="mt-btn ghost" data-fco>この会社は飛ばす</button></div>
        <div class="fz-links">${links}</div>
        ${t.missing.filter((m) => !done[`${t.id}:${m.k}`]).map((m) => ctl(t, m)).join("")}
        ${tErr ? `<div class="ct-lerr">${esc(tErr)}</div>` : ""}</div>${whoHtml}`;
      const send = async (k, body) => {
        tErr = "";
        try { await post(`/api/mccall/leads/${t.id}/fill`, { k, ...body, via: "task" }); done[`${t.id}:${k}`] = true; }
        catch (e) { tErr = `入れられませんでした：${e.message}`; }
        paintTask();
      };
      box.querySelectorAll("[data-fa]").forEach((b) => b.addEventListener("click", () => send(b.dataset.fa, { v: JSON.parse(b.dataset.v) })));
      box.querySelectorAll("[data-fsel]").forEach((s) => s.addEventListener("change", () => { if (s.value) send(s.dataset.fsel, { v: s.value }); }));
      box.querySelectorAll("[data-fput]").forEach((b) => b.addEventListener("click", () => { const i = box.querySelector(`[data-ftxt="${CSS.escape(b.dataset.fput)}"]`); const v = (i && i.value || "").trim(); if (v) send(b.dataset.fput, { v }); else i && i.focus(); }));
      box.querySelectorAll("[data-ftxt]").forEach((i) => i.addEventListener("keydown", (e) => { if (e.key === "Enter" && i.value.trim()) { e.preventDefault(); send(i.dataset.ftxt, { v: i.value.trim() }); } }));
      box.querySelectorAll("[data-fm]").forEach((b) => b.addEventListener("click", () => { const id = `${t.id}:${b.dataset.fm}`, a = multi[id] || []; multi[id] = a.includes(b.dataset.v) ? a.filter((x) => x !== b.dataset.v) : [...a, b.dataset.v]; paintTask(); }));
      box.querySelectorAll("[data-fmput]").forEach((b) => b.addEventListener("click", () => send(b.dataset.fmput, { v: multi[`${t.id}:${b.dataset.fmput}`] || [] })));
      box.querySelectorAll("[data-fskip]").forEach((b) => b.addEventListener("click", () => send(b.dataset.fskip, { skip: true })));
      box.querySelector("[data-fco]")?.addEventListener("click", () => { for (const m of t.missing) done[`${t.id}:${m.k}`] = true; paintTask(); });
    }
    function draw(box, o = {}) { el = box; cb = o; if (!el) return; if (!loaded && !busy) load(false); else paint(); }
    return { draw, badge };
  })();
  // ---- SF にリードを作る（2026-11-29 福井さん・Item 12）：試し → 中身を見て実行 → 進み具合と結果。実行は管理者が1回押すだけ・途中で止められる ----
  //   試し（SF には書かない）は数万件の SF の索引を読むので、押したときだけ作る（サーバーで10分持つ）
  const launch = (() => {
    let plan = null, busy = false, err = "", st = null, timer = null, el = null, open = false;
    const act = (k) => (plan && plan.labels && plan.labels[k]) || k;
    const ORDER = ["create", "link", "need_industry", "review", "acct", "skip_conv", "skip_ban", "skip_test", "need_source", "bad_source", "skip_nocompany"];
    const tone = { create: "ok", link: "ok", need_industry: "part", review: "part", acct: "part" };
    async function load(fresh, ask) {   // ask＝人が「試しを作り直す」を押したとき（開いただけ・終わったあとの読み直しでは聞かない）
      busy = true; err = ""; draw(el);
      try { plan = await api(`/api/mccall/sf-launch/plan${fresh ? "" : "?cached=1"}`, { ask: !!ask }); st = plan.launch || st; }
      catch (e) { err = e.message; }
      busy = false; draw(el); if (st && st.running) poll(); else if (st && st.queue) pollSlow();
    }
    function poll() { clearTimeout(timer); timer = setTimeout(async () => {
      try { st = await api("/api/mccall/sf-launch/status"); } catch {}
      if (el && el.isConnected) { draw(el); if (st && (st.running || (st.link && st.link.running))) poll(); else if (st && st.queue) pollSlow(); else if (plan) load(true); } }, 3000); }
    //   夜に始める控えがある間は、1分ごとに様子を見る（始まったら進み具合に切り替わる。試しは作り直さない）
    function pollSlow() { clearTimeout(timer); timer = setTimeout(async () => {
      try { st = await api("/api/mccall/sf-launch/status"); } catch {}
      if (el && el.isConnected) { draw(el); if (st && st.running) poll(); else if (st && st.queue) pollSlow(); } }, 60000); }
    // 試しをいつ作ったか（日本時間）。何分前か・サーバーの再起動の前に作って残したものかも添える（2026-12-02）
    const planWhen = (p) => { const d = new Date(p.resultAt || p.at); const t = isNaN(d) ? String(p.at || "").slice(0, 16).replace("T", " ") : d.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
      const age = p.resultAgeMin == null ? "" : p.resultAgeMin < 1 ? "・いま作った" : p.resultAgeMin < 90 ? `・${nf(p.resultAgeMin)}分前` : `・${nf(Math.round(p.resultAgeMin / 60))}時間前`;
      return `${t}${age}${p.restored ? "（サーバーの再起動の前に作って残した結果）" : ""}`; };
    // かかった時間（合計と、長かった段階を上から3つ）
    const planTiming = (p) => { const tm = p.timing; if (!tm || tm.totalSec == null) return "";
      const sec = (s) => (s >= 90 ? `${nf(Math.round(s / 6) / 10)}分` : `${nf(Math.round(s))}秒`);
      const top = (tm.phases || []).slice().sort((a, b) => b.sec - a.sec).slice(0, 3).filter((x) => x.sec >= 1).map((x) => `${esc(String(x.phase).replace(/（.*$/, ""))} ${sec(x.sec)}`).join("・");
      return `・作るのに ${sec(tm.totalSec)}${top ? `（${top}）` : ""}`; };
    const curHtml = (c, title) => !c ? "" : `<div class="ct-lr"><b>${esc(title)}</b>：${esc(c.phase || "")}
      ・作った ${nf(c.created)}${c.total ? ` / ${nf(c.total)}` : ""}件・結びつけた ${nf(c.linked)}件・取引先だけ ${nf(c.acct)}件・作れなかった ${nf(c.failed)}件${c.ind ? `・業種：寄せた ${nf(c.ind.mapped)}・そのまま書いた ${nf(c.ind.asis)}・空で作らなかった ${nf(c.ind.empty)}件` : ""}${c.stopped ? "・途中で止めた" : ""}${c.stopWhy ? `（${esc(c.stopWhy)}）` : ""}${c.left ? `・残り ${nf(c.left)}件は次の実行で` : ""}
      ${c.total ? `<div class="bl-bar"><i style="width:${Math.min(100, Math.round((c.created + c.failed) / c.total * 100))}%"></i></div>` : ""}
      ${(c.errors || []).length ? `<details><summary>作れなかった理由（${nf(c.errors.length)}件まで）</summary><ul>${c.errors.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></details>` : ""}${c.error ? `<div class="ct-lerr">${esc(c.error)}</div>` : ""}</div>`;
    function draw(box) {
      if (!box) return; el = box;
      const L = (plan && plan.launch) || {}; const s0 = st || L;
      const head = `<h4>SF にリードを作る<small class="mc-note" style="margin-left:6px">管理者だけ・SF に無い MOCHICALL のリードを SF の「Mochica（リード）」に立ち上げる</small></h4>`;
      if (!open) { box.innerHTML = `${head}<div class="ct-row"><button type="button" class="mt-btn ghost" data-lopen>試しを見る（SF には書きません）</button><span class="mc-note">作る件数・既存に結びつける件数・要確認を数えます（SF の索引を読むので1〜2分かかることがあります）</span></div>${s0.running ? curHtml(s0.cur, "実行中") : s0.queue ? '<div class="mc-note">夜に始める実行の控えがあります（「試しを見る」を開くと、中身と取り消しが出ます）。</div>' : ""}`;
        box.querySelector("[data-lopen]").addEventListener("click", () => { open = true; load(false); }); if (s0.running) poll(); return; }
      if (busy && !plan) { box.innerHTML = `${head}<div class="mc-note">試しを作っています…（SF の Mochica リードと取引先を読んでいます）</div>`; return; }
      if (err && !plan) { box.innerHTML = `${head}<div class="ct-lerr">試しを作れませんでした：${esc(err)}　SF の連携を確かめてから、もう一度押してください。</div><button type="button" class="mt-btn ghost" data-lre>もう一度</button>`;
        box.querySelector("[data-lre]").addEventListener("click", () => load(true, true)); return; }
      const c = plan.count || {}; const nCreate = c.create || 0;
      const rows = ORDER.filter((k) => c[k]).map((k) => `<div class="ct-lc ${tone[k] || ""}"><span>${esc(act(k))}</span><b>${nf(c[k])}</b></div>`).join("");
      const ex = (k) => ((plan.samples || {})[k] || []).map((r) => `<tr><td>${esc(r.company)}</td><td>${esc(r.list)}</td><td>${esc(k === "create" ? [r.fields && r.fields.Industry, r.indBy].filter(Boolean).join("・") : r.hitCompany || "")}</td><td>${esc(k === "create" ? (r.fields && r.fields.LeadSource) || "" : r.why)}</td></tr>`).join("");
      const sample = ["create", "link", "review"].filter((k) => ((plan.samples || {})[k] || []).length).map((k) => `<div class="ct-sub">${esc(act(k))}の見本</div>
        <div class="ct-tbl"><table><thead><tr><th>会社名</th><th>リスト</th><th>${k === "create" ? "業種（寄せ方）" : "SF の会社名"}</th><th>${k === "create" ? "リード元" : "理由"}</th></tr></thead><tbody>${ex(k)}</tbody></table></div>`).join("");
      const inds = plan.industries || [];
      const opt = (sel, cands) => `<option value="">選ぶ</option>${(cands || []).length ? `<optgroup label="候補">${cands.map((v) => `<option${v === sel ? " selected" : ""}>${esc(v)}</option>`).join("")}</optgroup>` : ""}<optgroup label="SF の業種">${inds.map((v) => `<option>${esc(v)}</option>`).join("")}</optgroup>`;
      const need = (plan.needIndustry || []).map((g, i) => `<div class="ct-ln"><div><b>${esc(g.word || "（業種の言葉なし）")}</b><small>${nf(g.n)}件${g.gyokai ? `・業界の見立て ${esc(g.gyokai)}` : ""}・例：${esc((g.examples || []).join("、"))}</small></div>
        <select class="ct-inp" data-nfix="${i}" aria-label="${esc(g.word || "業種の言葉なし")} の SF の業種">${opt("", g.cands)}</select></div>`).join("");
      const by = plan.indBy || {};
      // 業種の決め方の3つの分け（2026-12-05 オーナー決定）：SF に多い値へ寄せた・BALES の言葉をそのまま書いた・空なので作らない。
      //   実行の前に「どの言葉が、SF のどの業種になるか」を確かめられるよう、言葉 → 書く値を多い順に出す
      const H = plan.indHow || null; const HL = (H && H.labels) || {};
      const howLine = H && H.total ? `<div class="mc-note">業種の決め方（${nf(H.total)}件）：SF に多い値へ寄せた <b>${nf(H.mapped)}</b>件・BALES の言葉をそのまま書いた <b>${nf(H.asis)}</b>件・業種が空なので作らない <b>${nf(H.empty)}</b>件${H.undecided ? `・決まらない ${nf(H.undecided)}件` : ""}。</div>
        <details class="ct-ldet"><summary>業種の決め方ごとの見本（言葉 → SF に書く業種。多い順に ${nf(H.top || 20)}種類）</summary>
          ${["mapped", "asis", "undecided"].filter((k) => ((H.samples || {})[k] || []).length).map((k) => `<div class="ct-sub">${esc(HL[k] || k)}（${nf(H[k])}件・${nf((H.kinds || {})[k] || 0)}種類）</div>
            <div class="ct-tbl"><table><thead><tr><th>BALES の業種の言葉</th><th>SF に書く業種</th><th>件数</th></tr></thead><tbody>${H.samples[k].map((r) => `<tr><td>${esc(r.word || "（空）")}</td><td>${esc(r.value || "（決まらない）")}</td><td>${nf(r.n)}</td></tr>`).join("")}</tbody></table></div>`).join("")}</details>` : "";
      // テスト・練習・確認用のリードと見出しの行は SF に作らない（2026-12-05）。外しすぎていないかを実行の前に確かめられるよう、会社名と理由を出す
      const T = plan.testRows || null;
      const testLine = T && T.n ? `<details class="ct-ldet"><summary>テスト・練習・見出しの行なので作らない ${nf(T.n)}件（会社名と理由）</summary>
          <div class="mc-note">会社名が見出しの言葉そのもの（会社名・企業名 など）か、「ロープレ」「確認用」「練習」「ダミー」を含むリードです。「テスト」だけでは外しません。</div>
          <div class="ct-tbl"><table><thead><tr><th>会社名</th><th>リスト</th><th>理由</th><th>件数</th></tr></thead><tbody>${(T.samples || []).map((r) => `<tr><td>${esc(r.company)}</td><td>${esc(r.list)}</td><td>${esc(r.why)}</td><td>${nf(r.n)}</td></tr>`).join("")}</tbody></table></div></details>` : "";
      // リード元の決め方（2026-12-02 オーナー決定）：BALES のリードごとのリード元を SF の選択肢に寄せ、寄せられない・空は「アウトバウンド」
      const S = plan.source || null; const SL = (S && S.labels) || {};
      const srcLine = S && S.total ? `<div class="mc-note">リード元（作る・業種の要確認を合わせた ${nf(S.total)}件）：BALES のリード元から <b>${nf(S.bales)}</b>件・リストやリードの列から ${nf(S.list)}件・「アウトバウンド」にした <b>${nf(S.outbound)}</b>件（寄せられない ${nf(S.outboundUnmapped)}・空 ${nf(S.outboundEmpty)}）。</div>
        <details class="ct-ldet"><summary>リード元の決め方ごとの見本${(S.unmapped || []).length ? `・SF の選択肢に寄せられなかった言葉 ${nf(S.unmapped.length)}種類` : ""}</summary>
          ${Object.entries(S.samples || {}).map(([k, a]) => `<div class="ct-sub">${esc(SL[k] || k)}（${nf((S.by || {})[k] || 0)}件）</div>
            <div class="ct-tbl"><table><thead><tr><th>会社名</th><th>リスト</th><th>元の言葉</th><th>SF に入れるリード元</th></tr></thead><tbody>${a.map((r) => `<tr><td>${esc(r.company)}</td><td>${esc(r.list)}</td><td>${esc(r.raw || "（空）")}</td><td>${esc(r.source)}${r.how ? `<small class="mc-note">（${esc(r.how)}）</small>` : ""}</td></tr>`).join("")}</tbody></table></div>`).join("")}
          ${(S.unmapped || []).length ? `<div class="ct-sub">SF の選択肢に寄せられなかった言葉（多い順。「アウトバウンド」で作ります）</div><div class="mc-note">${S.unmapped.map((x) => `${esc(x.word)} ${nf(x.n)}件`).join("・")}</div>` : ""}</details>` : "";
      const s1 = st || L; const lk = (st && st.link) || {};
      const win = s1.window || L.window || {}; const que = s1.queue || null;
      box.innerHTML = `${head}
        <div class="ct-row"><span class="mc-note">試し：${esc(planWhen(plan))}・対象 ${nf(plan.targets)}件（SF に結びついていない MOCHICALL のリード）${planTiming(plan)}</span><span style="flex:1"></span>
          <button type="button" class="mt-btn ghost" data-lre ${busy || s1.running ? "disabled" : ""}>${busy ? "作り直しています…" : "試しを作り直す"}</button><a class="mt-btn ghost" href="/api/mccall/sf-launch/plan?format=csv" download>全件の CSV</a></div>
        ${plan.resume && plan.resume.note ? `<div class="mc-note">${esc(plan.resume.note)}</div>` : ""}
        <div class="ct-lgrid">${rows || '<div class="mc-note">SF に立ち上げるリードはありません。</div>'}</div>
        ${nCreate ? `<div class="mc-note">作る ${nf(nCreate)}件の業種：${Object.entries(by).map(([k, v]) => `${esc(k)} ${nf(v)}件`).join("・")}。レコードタイプは必ず「Mochica（リード）」${plan.sf && plan.sf.recordType ? "" : '<b class="ct-lerr">（SF に見つからないので作れません）</b>'}。コンバート済み・アプローチ禁止の SF のリードには結びつけません。</div>` : ""}
        ${howLine}
        ${srcLine}
        ${testLine}
        ${need ? `<details class="ct-ldet" ${(plan.needIndustry || []).length <= 6 ? "open" : ""}><summary>${H && H.empty && H.empty === (c.need_industry || 0) ? `業種が空なので作らない ${nf(H.empty)}件（ここで選ぶと作れます）` : `要確認：業種が決まらない ${nf(c.need_industry || 0)}件（業種の言葉ごと）`}</summary>
          <div class="mc-note">SF の業種は必須です。言葉ごとに選ぶと、同じ言葉のリードにまとめて効きます（これから入るリードにも）。AI は使いません。</div>
          <div class="ct-lnl">${need}</div><div class="ct-row"><button type="button" class="mt-btn" data-nsave disabled>選んだ業種を保存して試しを作り直す</button></div></details>` : ""}
        ${sample}
        <div class="ct-lrun">
          <div class="ct-row"><button type="button" class="mt-btn ghost" data-llink ${lk.running || s1.running ? "disabled" : ""}>${lk.running ? "結びつけています…" : "SF とつなぐだけ（SF には書きません）"}</button>
            <span class="mc-note">既存の SF のリード・同じ会社の取引先・コンバート先の取引先に結びつけます（新しくは作りません）${lk.last ? `。前回：リード ${nf(lk.last.lead)}・取引先 ${nf(lk.last.acct)}・コンバート先 ${nf(lk.last.conv)}・要確認 ${nf(lk.last.review)}件をつないだ${lk.last.error ? `（${esc(lk.last.error)}）` : ""}` : ""}</span></div>
          ${s1.running ? curHtml(s1.cur, "実行中") + '<button type="button" class="mt-btn ghost" data-lstop>途中で止める</button>'
            : que ? `<div class="ct-lr"><b>夜に始めます</b>：SF に作るのは ${esc(win.label || "夜 21時〜朝 7時")} の間だけです（昼は架電と SF を取り合わないため）。最大 ${nf(que.max)}件を、窓が開いたら自動で始めます（押した人：${esc(que.by || "")}）。</div>
              <button type="button" class="mt-btn ghost" data-lstop>夜の実行を取り消す</button>${s1.last ? curHtml(s1.last, "前回の実行") : ""}`
            : `${L.on ? `<label class="mc-note">1回で作る上限 <input class="ct-inp" type="number" data-lmax min="1" max="${L.max || 2000}" value="${Math.min(L.def || 300, nCreate || L.def || 300)}" style="width:80px"> 件（SF の API の回数を守るため、1件ずつ間をあけて作ります）</label>
              <button type="button" class="mt-btn" data-lrun ${nCreate || c.link ? "" : "disabled"}>実行する（SF に作る・結びつける）</button>
              <div class="mc-note">SF に作るのは ${esc(win.label || "夜 21時〜朝 7時")} の間だけ進みます。${win.open ? "いまは窓の中なので、押すとすぐ始まります。" : "いま押すと控えておき、夜に自動で始めます（取り消せます）。"}</div>`
              : '<div class="mc-note">実行はまだできません（オーナーの承認後に Railway の環境変数 MCCALL_SF_LAUNCH=1 を入れると、ここに「実行する」が出ます）。試しと CSV はいつでも見られます。</div>'}
             ${s1.last ? curHtml(s1.last, "前回の実行") : ""}`}
        </div>`;
      box.querySelector("[data-lre]")?.addEventListener("click", () => load(true, true));
      const sv = box.querySelector("[data-nsave]");
      box.querySelectorAll("[data-nfix]").forEach((x) => x.addEventListener("change", () => { if (sv) sv.disabled = ![...box.querySelectorAll("[data-nfix]")].some((y) => y.value); }));
      sv?.addEventListener("click", async () => {
        const items = []; box.querySelectorAll("[data-nfix]").forEach((x) => { const g = plan.needIndustry[+x.dataset.nfix]; if (!x.value || !g) return;
          if (g.word) items.push({ word: g.word, industry: x.value }); else for (const id of g.ids || []) items.push({ id, industry: x.value }); });
        if (!items.length) return; sv.disabled = true;
        try { await post("/api/mccall/sf-launch/fix", { items }); load(true); } catch (e) { sv.disabled = false; alert("保存できませんでした：" + e.message); }
      });
      box.querySelector("[data-lrun]")?.addEventListener("click", async (e) => {
        const max = parseInt((box.querySelector("[data-lmax]") || {}).value, 10) || 300;
        if (!confirm(`SF に「Mochica（リード）」を最大 ${nf(Math.min(max, nCreate))}件作り、${nf(c.link || 0)}件を既存の SF のリードに結びつけます。${win.open ? "" : `\n\nいまは昼なので、${win.label || "夜 21時〜朝 7時"} の窓が開いたら自動で始めます（それまでは取り消せます）。`}\n\nSF のリードは取り消せません（作ったリードは SF で消すしかありません）。\n試しの中身（見本・CSV）を確かめましたか？　よければ OK を押してください。`)) return;
        e.currentTarget.disabled = true;
        try { const r = await post("/api/mccall/sf-launch/run", { confirm: "SF に作る", max });
          if (r && r.queued) { st = { ...(st || {}), running: false, queue: r.queue, window: r.window }; draw(el); pollSlow(); }
          else { st = { running: true, cur: { phase: "始めています", created: 0, linked: 0, acct: 0, failed: 0 } }; draw(el); poll(); } }
        catch (er) { alert("実行できませんでした：" + er.message); draw(el); }
      });
      box.querySelector("[data-llink]")?.addEventListener("click", async (e) => {
        if (!confirm("SF に無い MOCHICALL のリードを、既存の SF のリード・取引先に結びつけます（SF には書きません）。よければ OK を押してください。")) return;
        e.currentTarget.disabled = true;
        try { await post("/api/mccall/sf-launch/link", {}); st = { ...(st || {}), link: { running: true, last: lk.last } }; draw(el); poll(); } catch (er) { alert("始められませんでした：" + er.message); draw(el); }
      });
      //   実行中なら止めて様子を見る。夜に始める控えの取り消しなら、状態だけ読み直す（重い試しは作り直さない）
      box.querySelector("[data-lstop]")?.addEventListener("click", async (e) => { e.currentTarget.disabled = true; const wasRun = !!s1.running; try { await post("/api/mccall/sf-launch/stop", {}); } catch {}
        if (wasRun) poll(); else { try { st = await api("/api/mccall/sf-launch/status"); } catch {} draw(el); } });
    }
    return { draw };
  })();
  // ---- SF の紐づけを直す（2026-12-01 福井さん・第3段）：切れている・ずれている・重複している結びつきを見つけて直す。中身は server/mclinkfix.js ----
  //   調べる（SF は読むだけ）→ 自動で直せるもの（電話と会社名が同じ SF のリードが1つに決まる・ID の形がおかしい）は1回押すだけ →
  //   迷うものは1件ずつ「付け替える／外す／このままでよい／重複として止める」を選ぶ。直した回ごとに元に戻せる
  const linkfix = (() => {
    let d = null, busy = false, err = "", el = null, open = false, msg = "";
    const pick = {};   // リードの id → 選んだ動き
    const ACT = { relink: "候補に付け替える", link: "候補に結びつける", unlink: "外す（立ち上げの対象に戻す）", ok: "このままでよい", dup: "重複として止める（あとから入った方）", fixid: "ID を直す", recreate: "SF で同じ会社のリードを探し、無ければ作って付け替える" };
    async function load(fresh) {
      busy = true; err = ""; draw(el);
      try { d = await api(`/api/mccall/sf-link${fresh ? "?fresh=1" : ""}`, { ask: true }); } catch (e) { err = e.message; }   // SF を数十万件読むので、業務時間中は確かめてから
      busy = false; draw(el);
    }
    //   時刻はサーバーが世界標準時（ISO）で返すので、日本時間に直して出す
    const jst = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? new Date(t + 9 * 3600e3).toISOString().slice(0, 16).replace("T", " ") : ""; };
    const sfId = (id) => (id ? `<code title="SF の ID">${esc(String(id).slice(0, 15))}</code>` : "");
    function draw(box) {
      if (!box) return; el = box;
      const head = `<h4>SF の紐づけを直す<small class="mc-note" style="margin-left:6px">管理者だけ・MOCHICALL のリードと SF のリードの結びつきが切れている・ずれている・重複しているものを直す</small></h4>`;
      if (!open) { box.innerHTML = `${head}<div class="ct-row"><button type="button" class="mt-btn ghost" data-kopen>調べる（SF には書きません）</button><span class="mc-note">SF に無いリード・会社が合わないリード・Mochica 以外のリード・2社で同じリード・結びついていないのに SF にあるリードを数えます（SF の索引を読むので1〜2分かかることがあります）</span></div>`;
        box.querySelector("[data-kopen]").addEventListener("click", () => { open = true; load(false); }); return; }
      if (busy && !d) { box.innerHTML = `${head}<div class="mc-note">調べています…（SF の Mochica リードと取引先を読んでいます）</div>`; return; }
      if (err && !d) { box.innerHTML = `${head}<div class="ct-lerr">調べられませんでした：${esc(err)}　SF の連携を確かめてから、もう一度押してください。</div><button type="button" class="mt-btn ghost" data-kre>もう一度</button>`;
        box.querySelector("[data-kre]").addEventListener("click", () => load(true)); return; }
      const L = d.labels || {}; const c = d.count || {};
      const kinds = Object.keys(L).map((k) => ({ k, a: c[`${k}:auto`] || 0, r: c[`${k}:review`] || 0 })).filter((x) => x.a || x.r);
      const review = (d.items || []).filter((x) => !x.auto); const auto = (d.items || []).filter((x) => x.auto);
      const opts = (x) => { const a = []; if (x.to) a.push(x.kind === "unlinked" ? "link" : "relink"); if (x.cur && x.kind !== "dup") a.push("unlink"); if (x.kind === "dup") a.push("dup"); if (x.kind === "converted") a.push("recreate"); a.push("ok");
        return `<select class="ct-inp" data-kpick="${x.id}" aria-label="${esc(x.company)} の直し方"><option value="">選ぶ</option>${a.map((v) => `<option value="${v}"${pick[x.id] === v ? " selected" : ""}>${esc(ACT[v])}</option>`).join("")}</select>`; };
      const runs = (d.runs || []).filter((r) => r.n);
      box.innerHTML = `${head}
        <div class="ct-row"><span class="mc-note">調べた時刻 ${esc(jst(d.at))}・MOCHICALL のリード ${nf(d.leads)}件・SF の Mochica リード ${nf(d.sf && d.sf.leads)}件と取引先 ${nf(d.sf && d.sf.accts)}件で照合</span><span style="flex:1"></span>
          <button type="button" class="mt-btn ghost" data-kre ${busy ? "disabled" : ""}>${busy ? "調べ直しています…" : "調べ直す"}</button></div>
        <div class="ct-lgrid">${kinds.map((x) => `<div class="ct-lc ${x.r ? "part" : "ok"}"><span>${esc(L[x.k])}</span><b>${nf(x.a + x.r)}</b><small style="white-space:nowrap">${x.a ? `自動 ${nf(x.a)}` : ""}${x.a && x.r ? "・" : ""}${x.r ? `要確認 ${nf(x.r)}` : ""}</small></div>`).join("") || '<div class="mc-note">直すものはありません。</div>'}</div>
        ${auto.length ? `<div class="ct-row"><button type="button" class="mt-btn" data-kauto>自動で直せるもの ${nf(auto.length)}件を直す</button><span class="mc-note">電話と会社名が同じ SF の Mochica リードが1つに決まるもの・ID の形がおかしいもの・商談が終わったコンバート済みのリード（同じ会社のコンバートしていないリードへ付け替え、無ければ SF に新しく作ります。1回 200件まで）。コンバート済み・アプローチ禁止のリードには結びつけません。結びつきは元に戻せます（作った SF のリードは残ります）</span></div>
          <details class="ct-ldet"><summary>自動で直す中身（先頭 50件）</summary><div class="ct-tbl"><table><thead><tr><th>会社名</th><th>リスト</th><th>いま</th><th>直し方</th></tr></thead><tbody>${auto.slice(0, 50).map((x) => `<tr><td>${esc(x.company)}</td><td>${esc(x.list)}</td><td>${sfId(x.cur) || "なし"}</td><td>${esc(x.why)}${x.to ? `（${sfId(x.to)}）` : ""}</td></tr>`).join("")}</tbody></table></div></details>` : ""}
        ${review.length ? `<div class="ct-sub">要確認 ${nf(review.length)}件（1件ずつ選んで「選んだものを直す」）${d.more ? `・ほか ${nf(d.more)}件は直したあとに出ます` : ""}</div>
          <div class="ct-tbl"><table><thead><tr><th>会社名</th><th>リスト</th><th>いまの SF</th><th>わけ・候補</th><th>直し方</th></tr></thead><tbody>${review.slice(0, 300).map((x) => `<tr><td>${esc(x.company)}<br><small>${esc(x.phone)}</small></td><td>${esc(x.list)}</td><td>${sfId(x.cur) || "なし"}${x.now ? `<br><small>${esc(x.now.company)}</small>` : ""}</td>
            <td>${esc(x.why)}${x.hit ? `<br><small>候補：${sfId(x.hit.id)} ${esc(x.hit.company)}</small>` : ""}</td><td>${opts(x)}</td></tr>`).join("")}</tbody></table></div>
          <div class="ct-row"><button type="button" class="mt-btn" data-kmanual disabled>選んだものを直す</button><span class="mc-note">付け替える先は、直す前に SF で確かめます（コンバート済み・禁止・Mochica 以外なら直しません）。「外す」と SF にリードを作る区画の対象に戻ります</span></div>` : ""}
        ${msg ? `<div class="mc-note">${esc(msg)}</div>` : ""}
        ${runs.length ? `<details class="ct-ldet"><summary>直した回（元に戻せます）</summary>${runs.map((r) => `<div class="ct-row"><span class="mc-note">${esc(jst(r.at))}・${r.how === "auto" ? "自動" : "選んで"}・${nf(r.n)}件・${esc(String(r.by_user || "").split("@")[0])}${r.undone_at ? "・元に戻した" : ""}</span>${!r.undone_at && r.live ? `<button type="button" class="mt-btn ghost" data-kundo="${r.id}">この回を元に戻す</button>` : ""}</div>`).join("")}</details>` : ""}`;
      box.querySelector("[data-kre]")?.addEventListener("click", () => load(true));
      const mb = box.querySelector("[data-kmanual]");
      const sync = () => { if (mb) mb.disabled = !Object.values(pick).some(Boolean); };
      box.querySelectorAll("[data-kpick]").forEach((s) => s.addEventListener("change", () => { pick[s.dataset.kpick] = s.value; sync(); })); sync();
      box.querySelector("[data-kauto]")?.addEventListener("click", async (e) => {
        const mk = auto.filter((x) => x.action === "recreate").length;
        if (!confirm(`${auto.length}件の結びつきを自動で直します。${mk ? `うち ${mk}件はコンバート済みのリードで、同じ会社のコンバートしていないリードが SF に無ければ新しく作ります（1回 200件まで）。` : "MOCHICALL の中だけで、SF には書きません。"}あとから「この回を元に戻す」で結びつきを戻せます${mk ? "（作った SF のリードは残ります）" : ""}。よろしいですか？`)) return;
        e.currentTarget.disabled = true;
        try { const r = await post("/api/mccall/sf-link/fix", { auto: true }); msg = `直しました：${r.done}件${r.created ? `（SF にリードを新しく作った ${r.created}件）` : ""}${r.skipped ? `・直さなかった ${r.skipped}件${r.left ? `（うち ${r.left}件は1回の上限なので、もう一度押すと続きを直します）` : ""}${(r.errors || []).length ? `：${r.errors.slice(0, 3).join("／")}` : ""}` : ""}`; await load(false); }
        catch (er) { alert("直せませんでした：" + er.message); draw(el); }
      });
      mb?.addEventListener("click", async () => {
        const items = Object.entries(pick).filter(([, v]) => v).map(([id, action]) => { const x = review.find((y) => String(y.id) === String(id)) || {}; return { id: +id, action, to: x.to }; });
        if (!items.length) return; mb.disabled = true;
        try { const r = await post("/api/mccall/sf-link/fix", { items }); for (const k of Object.keys(pick)) delete pick[k]; msg = `直しました：${r.done}件${r.skipped ? `・直さなかった ${r.skipped}件（${(r.errors || []).slice(0, 3).join("／")}）` : ""}`; await load(false); }
        catch (er) { alert("直せませんでした：" + er.message); mb.disabled = false; }
      });
      box.querySelectorAll("[data-kundo]").forEach((b) => b.addEventListener("click", async () => {
        if (!confirm("この回で直した結びつきを、前の値に戻します（そのあと人が変えたものは戻しません）。よろしいですか？")) return; b.disabled = true;
        try { const r = await post("/api/mccall/sf-link/undo", { run: +b.dataset.kundo }); msg = `元に戻しました：${r.ok}件${r.skip ? `（そのあと変わっていた ${r.skip}件はそのまま）` : ""}`; await load(false); } catch (er) { alert("戻せませんでした：" + er.message); b.disabled = false; }
      }));
    }
    return { draw };
  })();
  // ---- SF のレポートからリストを作る（2026-12-01 福井さん・第3段 Item 21）。中身は server/mcsfreport.js ----
  //   レポートの ID か URL を入れて「下見」→ 列の当て方・入る件数・もうある・禁止を見てから「入れる」。
  //   生リード（リスト管理の取り込み1回）と、MOCHICALL の保管のリストができる。リード元の名前を付けると生リードの段に出る
  const sfrep = (() => {
    let el = null, pre = null, err = "", busy = false, st = null, timer = null, open = false, sources = null, input = "", nm = "", src = "";
    const COL = { company: "会社名", phone: "電話", mobile: "携帯", person: "担当者", email: "メール", title: "役職", status: "リード状況", source: "リードソース", owner: "所有者", leadId: "リード ID", acctId: "取引先 ID" };
    async function status() { try { st = await api("/api/mccall/sf-report/status"); } catch {} }
    function poll() { clearTimeout(timer); timer = setTimeout(async () => { await status(); if (el && el.isConnected) { draw(el); if (st && st.running) poll(); } }, 3000); }
    async function preview(fresh) {
      busy = true; err = ""; draw(el);
      try { pre = await post("/api/mccall/sf-report/preview", { report: input, fresh }); if (!nm) nm = pre.name ? `SFレポート：${pre.name}` : ""; } catch (e) { err = e.message; pre = null; }
      busy = false; draw(el);
    }
    const res = (r, title) => !r ? "" : `<div class="ct-lr"><b>${esc(title)}</b>：${esc(r.phase || "")}${r.name ? `・「${esc(r.name)}」` : ""}
      ・生リード ${nf(r.raw)}行・MOCHICALL に入れた ${nf(r.added)}件・同じ会社がもうある ${nf(r.dup)}件・SF のリードがもうある ${nf((r.linked || 0) + (r.known || 0))}件・禁止 ${nf(r.banned)}件${r.autoLinked ? `・SF のリードに結びつけた ${nf(r.autoLinked)}件` : ""}${r.error ? `<div class="ct-lerr">${esc(r.error)}</div>` : ""}${r.linkErr ? `<div class="mc-note">${esc(r.linkErr)}</div>` : ""}</div>`;
    function draw(box) {
      if (!box) return; el = box;
      const head = `<h4>SF のレポートからリストを作る<small class="mc-note" style="margin-left:6px">管理者だけ・レポートの行のリード／取引先を、生リードの取り込みと MOCHICALL の保管のリストに入れる</small></h4>`;
      if (!open) { box.innerHTML = `${head}<div class="ct-row"><button type="button" class="mt-btn ghost" data-ropen>レポートを選ぶ</button><span class="mc-note">SF は読むだけです。重複（電話・会社名・メールなど）とアプローチ禁止は入れません</span></div>${st && st.running ? res(st.cur, "入れている途中") : ""}`;
        box.querySelector("[data-ropen]").addEventListener("click", async () => { open = true; await status(); draw(el); if (st && st.running) poll();
          if (!sources) api("/api/mccall/sf/options").then((j) => { sources = (j.source || []).map((x) => x.v).filter((v) => v && v !== "（なし）"); if (el && el.isConnected) draw(el); }).catch(() => { sources = []; }); }); return; }
      const c = pre && pre.count;
      box.innerHTML = `${head}
        <div class="ct-row"><input class="ct-inp" data-rin style="flex:1;min-width:220px" placeholder="レポートの ID（00O…）か URL" aria-label="SF のレポートの ID か URL" value="${esc(input)}">
          <button type="button" class="mt-btn ghost" data-rpre ${busy ? "disabled" : ""}>${busy ? "読んでいます…" : "下見（SF には書きません）"}</button></div>
        ${err ? `<div class="ct-lerr">${esc(err)}</div>` : ""}
        ${pre ? `<div class="mc-note">レポート「${esc(pre.name)}」（${esc(pre.format)}）${nf(c.rows)}行${pre.sfTotal != null ? `（SF の合計 ${nf(pre.sfTotal)}）` : ""}${pre.truncated ? '<b class="ct-lerr">（全部は読めませんでした。レポートの条件で行を減らしてください）</b>' : ""}</div>
          <div class="ct-lgrid"><div class="ct-lc ok"><span>入る見込み</span><b>${nf(c.add)}</b></div><div class="ct-lc part"><span>同じ会社がもう MOCHICALL にある</span><b>${nf(c.dup)}</b></div><div class="ct-lc part"><span>SF のリードがもう MOCHICALL にある</span><b>${nf(c.linked)}</b></div><div class="ct-lc"><span>アプローチ禁止</span><b>${nf(c.banned)}</b></div><div class="ct-lc"><span>レポートの中で同じ行</span><b>${nf(c.sameInReport)}</b></div><div class="ct-lc"><span>会社名・電話が無い</span><b>${nf(c.bad)}</b></div></div>
          <div class="mc-note">列の当て方：${Object.entries(pre.columns || {}).filter(([, v]) => v).map(([k, v]) => `${esc(COL[k] || k)}＝「${esc(v)}」`).join("・") || "なし"}。リード ID あり ${nf(c.lead)}行・取引先 ID だけ ${nf(c.acct)}行・ID なし ${nf(c.noId)}行（ID なしは、入れたあとに電話と会社名が同じ SF のリードがあれば結びつけます）</div>
          ${(pre.prior || []).length ? `<div class="mc-note" style="color:#B4441F">このレポートは前にも入れています：${pre.prior.map((p) => `「${esc(p.name)}」${nf(p.count)}行`).join("・")}。もう一度入れても、MOCHICALL に同じ会社は増えません（生リードの取り込みは1回分増えます）</div>` : ""}
          <div class="ct-tbl"><table><thead><tr><th>会社名</th><th>電話</th><th>担当者</th><th>SF の ID</th><th>どうなるか</th></tr></thead><tbody>${(pre.samples || []).map((r) => `<tr><td>${esc(r.company)}</td><td>${esc(r.phone)}</td><td>${esc(r.person)}</td><td>${esc(String(r.id || "").slice(0, 15))}</td><td>${esc(r.mark)}</td></tr>`).join("")}</tbody></table></div>
          <div class="ct-row"><label class="mc-note">名前 <input class="ct-inp" data-rname maxlength="100" style="width:260px" value="${esc(nm)}"></label>
            <label class="mc-note">リード元 <input class="ct-inp" data-rsrc maxlength="80" list="ctSfSrc" style="width:180px" placeholder="例：失注リサイクル" value="${esc(src)}"></label>
            <datalist id="ctSfSrc">${(sources || []).map((v) => `<option value="${esc(v)}">`).join("")}</datalist>
            <button type="button" class="mt-btn" data-rgo ${c.add > 0 && !(st && st.running) ? "" : "disabled"}>入れる（${nf(c.add)}件の見込み）</button></div>
          <div class="mc-note">リード元は、生リードの段に出る名前で、行に自分のリードソースが無いリードのリード元になります（SF にリードを作るときにも使うので、SF のリードソースの選択肢から選んでください）。入れ先の MOCHICALL のリストは「保管」で、だれの「かける」にも出ません。</div>` : ""}
        ${st && st.running ? res(st.cur, "入れている途中") : st && st.last ? res(st.last, "前回") : ""}`;
      const inp = box.querySelector("[data-rin]");
      inp.addEventListener("input", () => { input = inp.value; });
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter" && inp.value.trim()) { e.preventDefault(); input = inp.value.trim(); nm = ""; preview(false); } });
      box.querySelector("[data-rpre]").addEventListener("click", () => { input = inp.value.trim(); if (!input) return; nm = ""; preview(true); });
      box.querySelector("[data-rname]")?.addEventListener("input", (e) => { nm = e.target.value; });
      box.querySelector("[data-rsrc]")?.addEventListener("input", (e) => { src = e.target.value; });
      box.querySelector("[data-rgo]")?.addEventListener("click", async (e) => {
        if (!confirm(`SF のレポート「${pre.name}」の行を、生リード「${nm || pre.name}」と MOCHICALL の保管のリストに入れます（入る見込み ${c.add}件）。SF には書きません。よろしいですか？`)) return;
        e.currentTarget.disabled = true;
        try { await post("/api/mccall/sf-report/import", { report: input, name: nm, leadSource: src }); st = { running: true, cur: { phase: "始めています" } }; pre = null; draw(el); poll(); }
        catch (er) { alert("入れられませんでした：" + er.message); draw(el); }
      });
    }
    return { draw };
  })();
  // ---- 足りない情報の Web 調べ（2026-11-30 福井さん「Claude や Gemini に頼らず、ワークフロー的な Web 検索とスクレイピングで切り口の不足情報を」） ----
  //   流れ7段の結果・項目ごとの埋まり具合・今日の数を見せ、管理者が「始める／止める」と「1社だけ試す」を押す。中身は server/mccutweb.js
  const cutweb = (() => {
    let d = null, err = "", busy = false, el = null, tried = null, tryErr = "", open = false;
    try { open = localStorage.getItem("kb_cutweb_open") === "1"; } catch {}
    const FILLED = { pref: "都道府県", gyoshu: "業種", gyokai: "業界", ats: "ATS", line: "LINE", hiring: "採用", headcount: "採用人数", employees: "従業員数" };
    const ST_L = { ok: "できた", none: "分からない", fail: "失敗", skip: "不要" };
    async function load(fresh) { busy = true; err = ""; if (el) draw(el);
      try { d = await api(`/api/mccall/cutweb${fresh ? "?fresh=1" : ""}`); } catch (e) { err = e.message; }
      busy = false; if (el && el.isConnected) draw(el); }
    const stepName = (k) => (((d && d.steps) || []).find((x) => x.k === k) || {}).label || k;
    const roleName = (r) => (r === "top" ? "トップ" : r === "about" ? "会社概要" : "採用");
    const stepsHtml = (steps) => `<ol class="cw-log">${(steps || []).map((s) => `<li class="${esc(s.st)}"><b>${esc(stepName(s.k))}</b><span class="cw-tag ${esc(s.st)}">${esc(ST_L[s.st] || s.st)}</span>${esc(s.why || "")}
      ${(s.pages || []).length ? `<div class="cw-pg">${s.pages.map((p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(roleName(p.role))}</a>${p.ok ? "" : `（${esc(p.err || "読めない")}）`}`).join("・")}</div>` : ""}</li>`).join("")}</ol>`;
    const valHtml = (x) => [x.pref && `${x.pref}${x.city ? `（${x.city.replace(x.pref, "")}）` : ""}`, x.gyoshu || (x.gyokai && `業界：${x.gyokai}`), x.employees && `従業員 ${x.employees}`,
      (x.ats || []).length && `ATS：${x.ats.join("・")}`, x.line && `LINE ${x.line}`, x.hiring, x.headcount && `採用 ${x.headcount}`].filter(Boolean).map(esc).join("／");
    function draw(box) {
      if (!box) return; el = box;
      const head = `<h4>足りない情報の Web 調べ<small class="mc-note" style="margin-left:6px">管理者だけ・AI なし。Web 検索と公式サイトの読み取りで、切り口で「分からない」会社の値を埋める</small></h4>`;
      if (!open) { box.innerHTML = `${head}<div class="ct-row"><button type="button" class="mt-btn ghost" data-cwopen>開く（埋まり具合と流れを見る）</button><span class="mc-note">対象は MOCHICA の全件のリード（閉じたリスト・かけ終わったリードも）の会社です。かけるリストの会社から先に調べます</span></div>`;
        box.querySelector("[data-cwopen]").addEventListener("click", () => { open = true; try { localStorage.setItem("kb_cutweb_open", "1"); } catch {} load(false); }); return; }
      if (!d) { box.innerHTML = `${head}${err ? `<div class="ct-lerr">読めませんでした：${esc(err)}</div><button type="button" class="mt-btn ghost" data-cwre>もう一度</button>` : '<div class="mc-note">数えています…</div>'}`;
        box.querySelector("[data-cwre]")?.addEventListener("click", () => load(true)); if (!err && !busy) load(false); return; }
      const T = d.today || {}, C = d.caps || {};
      const flow = (d.steps || []).map((s, i) => `${i ? '<span class="cw-arrow" aria-hidden="true">›</span>' : ""}<div class="cw-step"><b><span class="ct-no">${i + 1}</span>${esc(s.label)}</b>
        <small>${["ok", "none", "fail", "skip"].filter((k) => s[k]).map((k) => `<span class="cw-tag ${k}">${ST_L[k]} ${nf(s[k])}</span>`).join("") || '<span class="mc-note">まだ</span>'}</small></div>`).join("");
      const rows = (d.fields || []).map((f) => { const all = Math.max(1, f.src + f.web + f.unknown);
        return `<tr><td><b>${esc(f.label)}</b><small class="mc-note" style="display:block">切り口：${esc(f.cuts)}</small></td><td>${nf(f.src)}</td><td class="cw-web">${f.web ? `+${nf(f.web)}` : "0"}</td><td>${nf(f.unknown)}</td>
          <td style="min-width:120px"><div class="cw-bar"><i class="s" style="width:${f.src / all * 100}%"></i><i class="w" style="width:${f.web / all * 100}%"></i></div></td></tr>`; }).join("");
      const srcs = (r) => (((r.data || {}).sources) || []);
      const recent = (d.recent || []).map((r) => `<details class="cw-rc"><summary><b>${esc(r.company)}</b><span class="mc-note">${esc(String(r.at || "").slice(5, 16).replace("T", " "))}</span>
        ${(r.filled || []).length ? (r.filled || []).map((k) => `<span class="cw-tag ok">${esc(FILLED[k] || k)}</span>`).join("") : '<span class="cw-tag none">埋まった値なし</span>'}</summary>
        ${valHtml(r.data || {}) ? `<div class="ct-lr">${valHtml(r.data || {})}</div>` : ""}${stepsHtml(r.steps)}${srcs(r).length ? `<div class="cw-pg">根拠：${srcs(r).map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u.replace(/^https?:\/\//, "").slice(0, 40))}</a>`).join("・")}</div>` : ""}</details>`).join("");
      box.innerHTML = `${head}
        <div class="ct-row"><span class="ct-st ${d.on ? "ok" : "none"}">${d.on ? "自動で調べている" : "止めている"}</span>
          <span class="mc-note">今日 ${nf(T.n)} / ${nf(C.daily)}社・Web 検索 ${nf(T.searched)} / ${nf(C.search)}社・読んだページ ${nf(T.pages)}・調べ済みの会社 ${nf(d.doneCompanies)} / ${nf(d.companies)}社${d.gbiz ? "" : "・gBizINFO の鍵が未設定（住所・業種は公式サイトと検索から）"}</span>
          <span style="flex:1"></span>
          ${d.killed ? `<span class="mc-note">${d.offMsg ? esc(d.offMsg) : "環境変数 MCCALL_CUTWEB=0 で止められています"}</span>` : `<button type="button" class="mt-btn${d.on ? " ghost" : ""}" data-cwsw="${d.on ? 0 : 1}">${d.on ? "止める" : "自動で調べ始める"}</button>`}
          <button type="button" class="mt-btn ghost" data-cwre ${busy ? "disabled" : ""}>${busy ? "読み直しています…" : "読み直す"}</button></div>
        <div class="cw-flow">${flow}</div>
        <div class="ct-tbl"><table><thead><tr><th>項目</th><th>元のデータ・架電・企業調査で分かる</th><th>Web で埋めた</th><th>まだ分からない</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
        <div class="mc-note">件数は MOCHICA の全件のリード（閉じたリスト・かけ終わったリードも入れ、重複は除く）。同じ会社は1回だけ調べ、元のデータや架電で分かっている値は上書きしません。採用の情報は今の募集と確かめたものだけ・競合 ATS は公式サイトからのリンクなので「要確認」です。</div>
        <div class="ct-row"><input class="ct-inp" data-cwname maxlength="80" placeholder="会社名を入れて1社だけ試す" aria-label="試す会社名" style="flex:1;min-width:160px"><button type="button" class="mt-btn ghost" data-cwtry>1社だけ試す</button></div>
        ${tryErr ? `<div class="ct-lerr">${esc(tryErr)}</div>` : ""}
        ${tried ? `<div class="cw-rc open"><b>${esc(tried.company)}</b>　${valHtml(tried.data || {}) || '<span class="mc-note">埋まった値なし</span>'}${stepsHtml(tried.steps)}</div>` : ""}
        ${recent ? `<div class="ct-sub">最近調べた会社</div><div class="cw-recent">${recent}</div>` : ""}
        <div class="ct-row"><button type="button" class="mt-btn ghost" data-cwclose>閉じる</button></div>`;
      box.querySelector("[data-cwre]")?.addEventListener("click", () => load(true));
      box.querySelector("[data-cwclose]")?.addEventListener("click", () => { open = false; try { localStorage.setItem("kb_cutweb_open", "0"); } catch {} draw(el); });
      box.querySelector("[data-cwsw]")?.addEventListener("click", async (e) => { const on = e.currentTarget.dataset.cwsw === "1";
        if (on && !confirm(`MOCHICA の全件のリードの会社を、1日 ${nf(C.daily)}社まで自動で調べ始めます（Web 検索は1日 ${nf(C.search)}社まで・AI は使いません）。\n公式サイトを1社3ページまで読みます。よろしいですか？`)) return;
        e.currentTarget.disabled = true; try { await post("/api/mccall/cutweb/switch", { on }); } catch (er) { alert("切り替えられませんでした：" + er.message); } load(true); });
      box.querySelector("[data-cwtry]")?.addEventListener("click", async (e) => { const nm = box.querySelector("[data-cwname]").value.trim(); if (!nm) { alert("会社名を入れてください。"); return; }
        const b = e.currentTarget; b.disabled = true; b.textContent = "調べています…（最大1分）"; tryErr = "";
        try { tried = await post("/api/mccall/cutweb/try", { company: nm }); } catch (er) { tried = null; tryErr = "試せませんでした：" + er.message; }
        load(true); });
    }
    return { draw };
  })();
  // 利用ATSの推定（2026-11-30 福井さん「ASUMO の利用ATS推定を MOCHICALL に移植」）：管理者だけ。中身は server/mcats.js。
  //   推定の値の内訳・今日の数・最近の会社と根拠を見せ、「始める／止める」と「1社だけ試す」を押す
  const atsest = (() => {
    let d = null, err = "", busy = false, el = null, tried = null, tryErr = "", open = false;
    try { open = localStorage.getItem("kb_atsest_open") === "1"; } catch {}
    async function load(fresh) { busy = true; err = ""; if (el) draw(el);
      try { d = await api(`/api/mccall/ats${fresh ? "?fresh=1" : ""}`); } catch (e) { err = e.message; }
      busy = false; if (el && el.isConnected) draw(el); }
    const tag = (v) => v ? `<span class="cw-tag ok">${esc(v)}</span>` : '<span class="cw-tag none">分からない</span>';
    const link = (u, t) => u ? ` <a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(t || u.replace(/^https?:\/\//, "").slice(0, 40))}</a>` : "";
    const detail = (r) => `<div class="ct-lr">${esc(r.reason || "")}</div><div class="cw-pg">読んだページ ${esc(r.pages ?? 0)}・サイト${link(r.site)}${r.evidence ? `・根拠${link(r.evidence)}` : ""}</div>`;
    const rowHtml = (r) => `<details class="cw-rc"><summary><b>${esc(r.company)}</b><span class="mc-note">${esc(String(r.at || "").slice(5, 16).replace("T", " "))}</span>${tag(r.value)}${r.vendor && r.vendor !== r.value ? `<span class="mc-note">${esc(r.vendor)}</span>` : ""}</summary>${detail(r)}</details>`;
    function draw(box) {
      if (!box) return; el = box;
      const head = `<h4>利用ATSの推定<small class="mc-note" style="margin-left:6px">管理者だけ・AI なし。ASUMO の判定を移したもの。ATS の画面に新卒の証拠がある会社だけ ATS 名を出し、分からない会社は空のままにします</small></h4>`;
      if (!open) { box.innerHTML = `${head}<div class="ct-row"><button type="button" class="mt-btn ghost" data-aeopen>開く（推定の内訳を見る）</button><span class="mc-note">対象は SF の利用中ATS が空の会社のうち、公式サイトが分かる会社です</span></div>`;
        box.querySelector("[data-aeopen]").addEventListener("click", () => { open = true; try { localStorage.setItem("kb_atsest_open", "1"); } catch {} load(false); }); return; }
      if (!d) { box.innerHTML = `${head}${err ? `<div class="ct-lerr">読めませんでした：${esc(err)}</div><button type="button" class="mt-btn ghost" data-aere>もう一度</button>` : '<div class="mc-note">数えています…</div>'}`;
        box.querySelector("[data-aere]")?.addEventListener("click", () => load(true)); if (!err && !busy) load(false); return; }
      const C = d.caps || {};
      const byv = (d.byValue || []).map((x) => `<span class="cw-tag ${x.value === "（分からない）" ? "none" : "ok"}">${esc(x.value)} ${nf(x.n)}</span>`).join("");
      box.innerHTML = `${head}
        <div class="ct-row"><span class="ct-st ${d.on ? "ok" : "none"}">${d.on ? "自動で推定している" : "止めている"}</span>
          <span class="mc-note">今日 ${nf(d.today)} / ${nf(C.daily)}社・読んだ会社 ${nf(d.read)}社（値が出た ${nf(d.valued)}社）・公式サイトが分からない ${nf(d.noSite)}社・全 ${nf(d.companies)}社のうち SF に値あり ${nf(d.sfKnown)}社</span>
          <span style="flex:1"></span>
          ${d.killed ? '<span class="mc-note">環境変数 MCCALL_ATS=0 で止められています</span>' : `<button type="button" class="mt-btn${d.on ? " ghost" : ""}" data-aesw="${d.on ? 0 : 1}">${d.on ? "止める" : "自動で推定し始める"}</button>`}
          <button type="button" class="mt-btn ghost" data-aere ${busy ? "disabled" : ""}>${busy ? "読み直しています…" : "読み直す"}</button></div>
        <div class="ct-row" style="flex-wrap:wrap;gap:4px">${byv || '<span class="mc-note">まだ推定した会社はありません</span>'}</div>
        <div class="mc-note">切り口「競合 ATS の利用」では、ATS 名が出た会社を「競合 ATS を利用中（サイトで推定）」、無し・媒体で管理を「新卒の ATS なし（サイトで推定）」に数えます（SF の値・架電で聞いた値があればそちらが先）。SF には書きません。</div>
        <div class="ct-row"><input class="ct-inp" data-aename maxlength="80" placeholder="会社名を入れて1社だけ試す" aria-label="試す会社名" style="flex:1;min-width:160px"><button type="button" class="mt-btn ghost" data-aetry>1社だけ試す</button></div>
        ${tryErr ? `<div class="ct-lerr">${esc(tryErr)}</div>` : ""}
        ${tried ? `<div class="cw-rc open"><b>${esc(tried.company)}</b>　${tag(tried.value)}${detail(tried)}</div>` : ""}
        ${(d.recent || []).length ? `<div class="ct-sub">最近推定した会社</div><div class="cw-recent">${d.recent.map(rowHtml).join("")}</div>` : ""}
        <div class="ct-row"><button type="button" class="mt-btn ghost" data-aeclose>閉じる</button></div>`;
      box.querySelector("[data-aere]")?.addEventListener("click", () => load(true));
      box.querySelector("[data-aeclose]")?.addEventListener("click", () => { open = false; try { localStorage.setItem("kb_atsest_open", "0"); } catch {} draw(el); });
      box.querySelector("[data-aesw]")?.addEventListener("click", async (e) => { const on = e.currentTarget.dataset.aesw === "1";
        if (on && !confirm(`SF の利用中ATS が空の会社の公式サイトを、1日 ${nf(C.daily)}社まで自動で読み、利用ATSを推定し始めます（1社4ページまで・AI は使いません）。よろしいですか？`)) return;
        e.currentTarget.disabled = true; try { await post("/api/mccall/ats/switch", { on }); } catch (er) { alert("切り替えられませんでした：" + er.message); } load(true); });
      box.querySelector("[data-aetry]")?.addEventListener("click", async (e) => { const nm = box.querySelector("[data-aename]").value.trim(); if (!nm) { alert("会社名を入れてください。"); return; }
        const b = e.currentTarget; b.disabled = true; b.textContent = "読んでいます…（最大2分）"; tryErr = "";
        try { tried = await post("/api/mccall/ats/try", { company: nm }); } catch (er) { tried = null; tryErr = "試せませんでした：" + er.message; }
        load(true); });
    }
    return { draw };
  })();
  // ---- リードの精度と鮮度（2026-12-01 福井さん「ASUMO の自動精査・精度担保・項目別の鮮度を MOCHICALL へ」） ----
  //   全リードを古い順に見直した結果（欠けている項目・おかしな電話番号・項目ごとの鮮度）と、かける順から外している「要確認」のリード。中身は server/mcquality.js
  const quality = (() => {
    let d = null, err = "", busy = false, el = null, open = false;
    try { open = localStorage.getItem("kb_quality_open") === "1"; } catch {}
    const ST = ["fresh", "aging", "stale", "expired", "unknown"];
    async function load(fresh) { busy = true; err = ""; if (el) draw(el);
      try { d = await api(`/api/mccall/quality${fresh ? "?fresh=1" : ""}`); } catch (e) { err = e.message; }
      busy = false; if (el && el.isConnected) draw(el); }
    const when = (v) => (v ? new Date(v).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "まだ");
    function draw(box) {
      if (!box) return; el = box;
      const head = `<h4>リードの精度と鮮度<small class="mc-note" style="margin-left:6px">管理者だけ・AI なし・外にはつながらない。全リードを古い順に見直し、欠けている項目と「いつ確かめた情報か」を採点する</small></h4>`;
      if (!open) { box.innerHTML = `${head}<div class="ct-row"><button type="button" class="mt-btn ghost" data-qaopen>開く（健全さと要確認のリードを見る）</button><span class="mc-note">かけられる番号が無い・会社名が無いリードは「要確認」として、かける順から外します（消しません。直れば自動で戻ります）</span></div>`;
        box.querySelector("[data-qaopen]").addEventListener("click", () => { open = true; try { localStorage.setItem("kb_quality_open", "1"); } catch {} load(false); }); return; }
      if (!d) { box.innerHTML = `${head}${err ? `<div class="ct-lerr">読めませんでした：${esc(err)}</div><button type="button" class="mt-btn ghost" data-qare>もう一度</button>` : '<div class="mc-note">数えています…</div>'}`;
        box.querySelector("[data-qare]")?.addEventListener("click", () => load(true)); if (!err && !busy) load(false); return; }
      const H = d.health || {}, Lb = d.labels || {}, FL = Lb.flags || {}, FR = Lb.fresh || {}, SL = Lb.states || {}, last = d.last || {};
      const tile = (k, v, sub) => `<div class="qa-kpi"><small>${esc(k)}</small><b>${esc(v)}</b>${sub ? `<span>${esc(sub)}</span>` : ""}</div>`;
      const frows = Object.keys(FR).map((k) => { const c = (H.fresh || {})[k] || {}; const all = Math.max(1, ST.reduce((a, s) => a + (c[s] || 0), 0));
        return `<tr><td><b>${esc(FR[k].label)}</b><small class="mc-note" style="display:block">${FR[k].halfLifeDays}日で半分${FR[k].expireDays ? `・${FR[k].expireDays}日で切れる` : ""}</small></td>
          ${ST.map((s) => `<td>${nf(c[s])}</td>`).join("")}
          <td style="min-width:140px"><div class="qa-bar" title="${esc(FR[k].verifiedBy)}">${ST.map((s) => `<i class="${s}" style="width:${(c[s] || 0) / all * 100}%"></i>`).join("")}</div></td></tr>`; }).join("");
      const flags = Object.entries(H.flags || {}).filter(([k]) => FL[k]).sort((a, b) => b[1] - a[1]);
      const days = (d.days || []).map((x) => `<span class="qa-day"><b>${esc(String(x.day).slice(5).replace("-", "/"))}</b>要確認 ${esc(x.heldPct ?? "-")}%・完全さ ${esc(x.avgScore ?? "-")}・鮮度 ${esc(x.avgFresh ?? "-")}</span>`).join("");
      const held = (d.held || []).map((r) => `<tr class="${r.ok_ ? "qa-ok" : ""}"><td><b>${esc(r.company || "（会社名なし）")}</b></td><td>${esc(r.list || "")}</td><td>${esc(r.phone || "")}</td>
        <td>${esc(r.ok_ ? "このままかける（人の判断）" : r.hold_why || "")}</td><td>${esc(when(r.hold_at))}</td>
        <td><button type="button" class="mt-btn ghost" data-qarel="${Number(r.id)}" data-ok="${r.ok_ ? 0 : 1}">${r.ok_ ? "要確認に戻す" : "このままかける"}</button></td></tr>`).join("");
      box.innerHTML = `${head}
        <div class="ct-row"><span class="ct-st ${d.on ? "ok" : "none"}">${d.on ? "自動で見直している" : "止めている"}</span>
          <span class="mc-note">${nf(d.everyMin)}分ごとに ${nf(d.batch)}件ずつ・最後に見直した ${esc(when(last.at))}${last.audited != null ? `（${nf(last.audited)}件・うち要確認 ${nf(last.held)}件・戻した ${nf(last.revived)}件）` : ""}${last.error ? `・前回は失敗：${esc(last.error)}` : ""}</span>
          <span style="flex:1"></span>
          ${d.killed ? '<span class="mc-note">環境変数 MCCALL_QUALITY=0 で止められています</span>' : `<button type="button" class="mt-btn${d.on ? " ghost" : ""}" data-qasw="${d.on ? 0 : 1}">${d.on ? "止める" : "自動で見直し始める"}</button>
          <button type="button" class="mt-btn ghost" data-qarun ${busy || d.running ? "disabled" : ""}>今すぐ1回</button>`}
          <button type="button" class="mt-btn ghost" data-qare ${busy ? "disabled" : ""}>${busy ? "読み直しています…" : "読み直す"}</button></div>
        <div class="qa-kpis">${tile("見直したリード", `${nf(H.audited)} / ${nf(H.total)}`, `${H.auditedPct ?? 0}%`)}
          ${tile("要確認（かける順から外している）", nf(H.heldOpen), `全体 ${nf(H.held)}件・${H.heldPct ?? 0}%${H.released ? `・このままかける ${nf(H.released)}件` : ""}`)}
          ${tile("完全さの平均点", H.avgScore ?? "-", "100点から欠けた項目を引く")}${tile("鮮度の平均点", H.avgFresh ?? "-", "確かめた日が分かる項目だけ")}</div>
        <div class="ct-sub">項目ごとの鮮度<small class="mc-note" style="margin-left:6px">「未確認」＝いつ確かめたか記録が無い（古いのとは別）。半減期は ASUMO の実測をもとにした仮置き</small></div>
        <div class="ct-tbl"><table><thead><tr><th>項目</th>${ST.map((s) => `<th>${esc(SL[s] || s)}</th>`).join("")}<th></th></tr></thead><tbody>${frows}</tbody></table></div>
        <div class="qa-leg">${ST.map((s) => `<span><i class="${s}"></i>${esc(SL[s] || s)}</span>`).join("")}</div>
        ${flags.length ? `<div class="ct-sub">付いている印</div><div class="qa-flags">${flags.map(([k, n]) => `<span class="qa-flag"><b>${nf(n)}</b>${esc(FL[k])}</span>`).join("")}</div>` : ""}
        ${days ? `<div class="ct-sub">日ごとの移り変わり</div><div class="qa-days">${days}</div>` : ""}
        <div class="ct-sub">要確認のリード<small class="mc-note" style="margin-left:6px">開いているリストの終わっていないリード（新しく要確認になった順に60件まで）。番号を足す・会社名を直すと、30分以内に自動で戻ります</small></div>
        ${held ? `<div class="ct-tbl"><table><thead><tr><th>会社</th><th>リスト</th><th>電話</th><th>理由</th><th>要確認になった日時</th><th></th></tr></thead><tbody>${held}</tbody></table></div>` : '<div class="mc-note">いまは要確認のリードはありません。</div>'}
        <div class="mc-note">見直すのは MOCHICA の全件のリード（閉じたリスト・かけ終わったリードも入れ、重複とキャリミキは除く）。リードの会社名・電話・担当者には書き込みません。重複は入れるときの判定、アプローチ禁止はかける直前の判定のままです。</div>
        <div class="ct-row"><button type="button" class="mt-btn ghost" data-qaclose>閉じる</button></div>`;
      box.querySelector("[data-qare]")?.addEventListener("click", () => load(true));
      box.querySelector("[data-qaclose]")?.addEventListener("click", () => { open = false; try { localStorage.setItem("kb_quality_open", "0"); } catch {} draw(el); });
      box.querySelector("[data-qasw]")?.addEventListener("click", async (e) => { const on = e.currentTarget.dataset.qasw === "1";
        if (!on && !confirm("自動の見直しを止めます。要確認のリードも「かける」に戻ります（印と点数は残ります）。よろしいですか？")) return;
        e.currentTarget.disabled = true; try { await post("/api/mccall/quality/switch", { on }); } catch (er) { alert("切り替えられませんでした：" + er.message); } load(true); });
      box.querySelector("[data-qarun]")?.addEventListener("click", async (e) => { const b = e.currentTarget; b.disabled = true; b.textContent = "見直しています…";
        try { await post("/api/mccall/quality/run", {}); } catch (er) { alert("見直せませんでした：" + er.message); } load(true); });
      box.querySelectorAll("[data-qarel]").forEach((b) => b.addEventListener("click", async () => { b.disabled = true;
        try { await post("/api/mccall/quality/release", { leadId: Number(b.dataset.qarel), ok: b.dataset.ok === "1" }); } catch (er) { alert("変えられませんでした：" + er.message); } load(false); }));
    }
    return { draw };
  })();
  // 会社の項目と営業時間（2026-12-01 福井さん・第5段）：管理者だけ。中身は server/mcfacts.js・server/mchours.js。
  //   会社の項目＝従業員数・業種・所在地・採用人数・採用区分・電話の種類などが、どこで分かったか（元のデータ・架電・マイナビ・Web 調べ…）を項目ごとに数える。
  //   営業時間＝聞いた値・Google・公式サイトのどれで分かっているかと、まとめて取る（Google。お金がかかるので既定で止めてある）の見込みの値段
  const factsp = (() => {
    let d = null, h = null, err = "", busy = false, el = null, open = false, msg = "";
    try { open = localStorage.getItem("kb_factsp_open") === "1"; } catch {}
    const BY = [["human", "人が入れた"], ["src", "元のデータ"], ["call", "架電で聞いた"], ["media", "マイナビ"], ["web", "Web 調べ"], ["research", "企業調査"], ["guess", "推定"], ["calc", "番号から"]];
    async function load(fresh) { busy = true; err = ""; if (el) draw(el);
      try { [d, h] = await Promise.all([api(`/api/mccall/facts/stats${fresh ? "?fresh=1" : ""}`), api("/api/mccall/hours")]); } catch (e) { err = e.message; }
      busy = false; if (el && el.isConnected) draw(el); }
    const yen = (n) => `${nf(n)}円`;
    function draw(box) {
      if (!box) return; el = box;
      const head = `<h4>会社の項目と営業時間<small class="mc-note" style="margin-left:6px">管理者だけ・AI なし。いまある値（元のデータ・架電・マイナビの企業ページ・Web 調べ・企業調査）を1つにまとめて、どこで分かったかを数えます</small></h4>`;
      if (!open) { box.innerHTML = `${head}<div class="ct-row"><button type="button" class="mt-btn ghost" data-fpopen>開く（埋まり具合を見る）</button><span class="mc-note">対象はかけるリストの会社です。営業時間をまとめて取る（Google）は、お金がかかるので止めてあります</span></div>`;
        box.querySelector("[data-fpopen]").addEventListener("click", () => { open = true; try { localStorage.setItem("kb_factsp_open", "1"); } catch {} load(false); }); return; }
      if (!d || !h) { box.innerHTML = `${head}${err ? `<div class="ct-lerr">読めませんでした：${esc(err)}</div><button type="button" class="mt-btn ghost" data-fpre>もう一度</button>` : '<div class="mc-note">数えています…</div>'}`;
        box.querySelector("[data-fpre]")?.addEventListener("click", () => load(true)); if (!err && !busy) load(false); return; }
      const all = Math.max(1, d.all);
      const rows = (d.items || []).map((it) => `<tr><td><b>${esc(it.label)}</b></td><td>${it.rate == null ? "—" : `${(it.rate * 100).toFixed(1)}%`}</td>
        <td>${BY.filter(([k]) => it.by[k]).map(([k, t]) => `<span class="cw-tag ok">${esc(t)} ${nf(it.by[k])}</span>`).join("") || '<span class="mc-note">まだ</span>'}</td><td>${nf(it.none)}</td>
        <td style="min-width:120px"><div class="cw-bar"><i class="s" style="width:${it.have / all * 100}%"></i></div></td></tr>`).join("");
      const C = h.counts || {}, K = h.cost || {}, R = h.run || {}, T = h.today || {}, P = h.caps || {};
      const paid = h.enabled;
      box.innerHTML = `${head}
        <div class="ct-row"><span class="mc-note">かけるリストの会社のリード ${nf(d.all)}件${d.partial ? "（BALES の元データは読めなかったので、従業員数は少なめに出ています）" : ""}</span><span style="flex:1"></span>
          <button type="button" class="mt-btn ghost" data-fpre ${busy ? "disabled" : ""}>${busy ? "数え直しています…" : "数え直す"}</button></div>
        <div class="ct-tbl"><table><thead><tr><th>項目</th><th>分かっている</th><th>どこで分かったか</th><th>未取得</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
        <div class="mc-note">従業員数・設立・資本金は、マイナビの企業ページと公式サイトの会社概要から自動で読みます（上の「足りない情報の Web 調べ」が回っていれば増えていきます）。人が入れた値・元のデータ・架電で聞いた値は、自動の値で上書きしません。</div>
        <div class="ct-sub">営業時間（つながる時間）</div>
        <div class="ct-row" style="flex-wrap:wrap;gap:4px"><span class="cw-tag ok">架電で聞いた ${nf(C.call)}</span><span class="cw-tag ok">Google ${nf(C.places)}</span><span class="cw-tag ok">公式サイト ${nf(C.web)}</span><span class="cw-tag none">まだ分からない ${nf(C.unknown)}</span>
          <span class="mc-note">全 ${nf(C.all)}社${C.closedTodo ? `・うち結果が「営業時間外」で分かっていない ${nf(C.closedTodo)}社` : ""}</span></div>
        <div class="mc-note">分かった営業時間は、架電画面の左に出し、自動の掛け直しの時刻を営業時間の中に寄せるのに使います（人が選んだ時刻・相手が指定した時刻は動かしません）。公式サイトの分は Web 調べがついでに読みます（0 円）。</div>
        <div class="ct-row"><span class="ct-st ${paid ? "ok" : "none"}">${paid ? "Google から取れる状態" : "Google からの取得は止めている"}</span>
          <span class="mc-note">見込み：1社 約 ${K.perCompany ? `${K.perCompany[0]}〜${K.perCompany[1]}` : "—"}円（Google を1〜${nf(P.maxQ)}回）・1日の上限 ${nf(P.daily)}社＝最大 約 ${yen(K.perDayMax)}・まだ分からない ${nf(C.todo)}社を全部で 約 ${K.allTodo ? `${yen(K.allTodo[0])}〜${yen(K.allTodo[1])}` : "—"}。今日 ${nf(T.companies)}社・${nf(T.queries)}回（約 ${yen(T.yen)}）</span></div>
        <div class="ct-row"><input class="ct-inp" data-fpn type="number" min="1" max="500" value="50" aria-label="何社調べるか" style="width:90px"><button type="button" class="mt-btn ghost" data-fprun ${R.running ? "disabled" : ""}>${R.running ? `取っています… ${nf(R.done)}/${nf(R.total)}社` : paid ? "営業時間をまとめて取る" : "kincall の控えから写す（0 円）"}</button>
          <span class="mc-note">${paid ? "結果が「営業時間外」だった会社から先に調べます" : `お金のかかる取得は、田中さんの許可のあと Railway に MCCALL_HOURS=1 ${h.keyOn ? "" : "と MOCHICA_PLACES_API_KEY "}を入れると動きます。いまは kincall が前に取った営業時間がある会社だけ写します`}</span></div>
        ${msg ? `<div class="mc-note">${esc(msg)}</div>` : ""}${R.note ? `<div class="ct-lerr">${esc(R.note)}</div>` : ""}
        ${!R.running && R.at ? `<div class="mc-note">前回：${nf(R.done)}/${nf(R.total)}社を見て ${nf(R.found)}社で分かりました（うち kincall の控え ${nf(R.free)}社・Google ${nf(R.queries)}回）</div>` : ""}
        <div class="ct-row"><button type="button" class="mt-btn ghost" data-fpclose>閉じる</button></div>`;
      box.querySelector("[data-fpre]")?.addEventListener("click", () => load(true));
      box.querySelector("[data-fpclose]")?.addEventListener("click", () => { open = false; try { localStorage.setItem("kb_factsp_open", "0"); } catch {} draw(el); });
      box.querySelector("[data-fprun]")?.addEventListener("click", async (e) => {
        const n = Math.max(1, Math.min(500, parseInt(box.querySelector("[data-fpn]").value, 10) || 50));
        const mx = K.perCompany ? Math.round(n * K.perCompany[1]) : 0;
        if (paid && !confirm(`営業時間が分からない会社を ${n}社、Google の地図の情報で調べます。\nお金がかかります：最大で 約 ${nf(mx)}円（1社 約 ${K.perCompany[0]}〜${K.perCompany[1]}円）。今日はあと ${nf(Math.max(0, P.daily - T.companies))}社まで。\nよろしいですか？`)) return;
        e.currentTarget.disabled = true; msg = "";
        try { const r = await post("/api/mccall/hours/run", { limit: n }); msg = r.note || ""; } catch (er) { msg = "始められませんでした：" + er.message; }
        setTimeout(() => load(true), 2500);
      });
      if (R.running) setTimeout(() => { if (el && el.isConnected && open) load(false); }, 5000);
    }
    return { draw };
  })();
  // 段で見るタブのグループのカードから、そのグループの条件で切り口を開く（2026-11-30 福井さん）
  const use = (filters) => { f = fOf(filters || {}); keep(); };
  window.mcCuts = { render, use };
})();
