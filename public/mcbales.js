// SHOBO：Bales のリスト（拡張機能が Bales の画面から取り込んだもの）を見る（2026-11-15 田中さん）
//   2026-11-22 田中さん「もっと見やすく、まずリードの一覧だけ」：表の上の数字（SF・ホット度）は「くわしい数字」にたたむ
//   左：リストのカード（名前・件数・取り込んだ日時・取り込み中の進み具合）／右：選んだリストの会社の表（検索・絞り込み・CSV）
// 「見張り（架電の記録）」のカードは一旦出さない（2026-11-23 田中さん「一旦非表示で」）。取り込み自体は止めていない。また出すときは true に
const SHOW_FEEDS = false;
// 関所で弾いた会社の知らせ（2026-12-15 福井さん「絶対に混ざらない仕組み」）。サーバーが条件外の会社を担当にせず refused で返すので、
//   何社が・なぜ入らなかったかと、どうすればよいかを出す。弾いた会社が無ければ空
const gateMsg = (r) => {
  const rf = Array.isArray(r && r.refused) ? r.refused : []; if (!rf.length) return "";
  const per = new Map(); for (const x of rf) per.set(x.text || x.why, (per.get(x.text || x.why) || 0) + 1);
  const eg = rf.slice(0, 5).map((x) => `・${x.co || "（会社名なし）"}：${x.text || x.why}${x.drop ? `（${x.drop}）` : ""}`).join("\n");
  return [`条件外のため追加できません：${rf.length.toLocaleString()}社`, [...per].map(([w, n]) => `${w} ${n.toLocaleString()}社`).join("・"), eg,
    rf.length > 5 ? `ほか ${(rf.length - 5).toLocaleString()}社` : "", "（かけるリストの条件に合う会社だけが入ります。条件はリスト管理の「条件を直す」で確かめられます）"].filter(Boolean).join("\n");
};
const ASG_ICO = '<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" style="vertical-align:-2px;margin-right:4px"><circle cx="5" cy="5" r="2.4" fill="currentColor"/><circle cx="11.5" cy="5.5" r="2" fill="currentColor" opacity=".7"/><path d="M1.2 13c.4-2.4 2-3.8 3.8-3.8s3.4 1.4 3.8 3.8z" fill="currentColor"/><path d="M8.6 13c.3-1.8 1.4-3 2.9-3s2.6 1.2 2.9 3z" fill="currentColor" opacity=".7"/></svg>';
// リストアポ率の小さな表示（アポ ÷ 架電したリード）（2026-11-23 田中さん「それぞれのリストのアポ率も」→「リストアポ率に名前変えて」）
const apoTxt = (apo, called) => { apo = Number(apo || 0); called = Number(called || 0); return `<span class="bl-apo" title="アポ（最終架電結果がアポ獲得）${apo.toLocaleString()}件 ÷ 架電したリード ${called.toLocaleString()}件">リストアポ率 <b>${called ? (apo / called * 100).toFixed(1) : "0.0"}%</b><small>${apo.toLocaleString()}/${called.toLocaleString()}</small></span>`; };
// 段で見るのカードの3つの率（2026-12-02 福井さん「コールからのアポ率・コールからの接続率・接続からのアポ率を、すべての段で」）。
//   接続＝担当者と話せた（最終架電結果で数える。切り口タブの接続率と同じ決まり）。コール→アポは今までのリストアポ率と同じ数。
//   conn が無い（更新前の控えが返ってきた）ときは、接続の2つを「-」にする（0% と出すと、話せていないように見えるため）
const rate3 = (apo, called, conn) => {
  const nf = (v) => Number(v || 0).toLocaleString(), has = conn != null;
  const pc = (a, b) => (b ? `${(a / b * 100).toFixed(1)}%` : "-");
  apo = Number(apo || 0); called = Number(called || 0); conn = has ? Number(conn) : 0;
  const one = (k, label, a, b, why) => `<span class="${k}" title="${why}"><small>${label}</small><b>${a == null ? "-" : pc(a, b)}</b><i>${a == null ? "" : `${nf(a)}/${nf(b)}`}</i></span>`;
  return `<span class="bl-rt3">${one("ap", "コール→アポ", apo, called, `コールからのアポ率（リストアポ率）：アポ ${nf(apo)}件 ÷ 架電したリード ${nf(called)}件`)}${one("cn", "コール→接続", has ? conn : null, called, has ? `コールからの接続率：担当者と話せた ${nf(conn)}件 ÷ 架電したリード ${nf(called)}件` : "数え直しています。少し待ってページを読み直してください")}${one("ca", "接続→アポ", has ? apo : null, conn, has ? `接続からのアポ率：アポ ${nf(apo)}件 ÷ 担当者と話せた ${nf(conn)}件` : "数え直しています。少し待ってページを読み直してください")}</span>`;
};
// カーソルを乗せたときの小窓（2026-12-22 福井さん「一般表示は件数の数字のみのすっきりとしたシンプルな UI に。カーソルでなぞると今の表記の3つの率が出るように」）。
//   カードの中には今までどおり率（rate3）と補足を書いておき、見た目だけ隠す（mochica.html の .bl-rt3 のところ）。乗せたら、その中身を写して小窓に出す。
//   画面の端やスクロールの枠で切れないよう、カードの中ではなく画面に固定して出す。指で触る画面はカーソルが無いので、隠さず今までどおり出す
(function blHover() {
  if (!window.matchMedia || !window.matchMedia("(hover: hover)").matches) return;
  const HOST = ".bl-srcs-l button, .bl-msrc-l button, .bl-lc:not(.srcs)";
  const MORE = ":scope > small:not(.bl-grp-err):not(.bl-out), :scope > .bl-hov";
  let host = null, pop = null, held = "", timer = 0;
  const leave = () => { clearTimeout(timer); if (pop) pop.hidden = true;
    //   ブラウザの小窓（title）と二重に出ないよう外していた分を戻す。乗せている間に画面の側が書き足していたら、つなげて残す
    if (host && held) host.title = host.title ? `${held}\n${host.title.trim()}` : held;
    host = null; held = ""; };
  const show = () => { if (!host || !host.isConnected) return leave();
    const rt = host.querySelector(".bl-rt3"), more = [...host.querySelectorAll(MORE)].filter((x) => x.textContent.trim());
    if (!pop) { pop = document.createElement("div"); pop.className = "bl-pop"; pop.setAttribute("role", "tooltip"); document.body.appendChild(pop); }
    pop.replaceChildren(); if (rt) pop.append(rt.cloneNode(true));
    for (const x of more) { const c = x.cloneNode(true); c.classList.remove("bl-hov"); c.removeAttribute("data-td"); pop.append(c);
      if (x.classList.contains("bl-lc-td") && x.title) { const s = document.createElement("small"); s.textContent = x.title; pop.append(s); } }
    if (held) { const s = document.createElement("small"); s.className = "tx"; s.textContent = held; pop.append(s); }
    pop.hidden = false;
    const r = host.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
    //   カードの下に出す。入らなければ上、上にも入らなければ画面の下の端にそろえる
    pop.style.top = `${r.bottom + 6 + h <= window.innerHeight - 8 ? r.bottom + 6 : r.top - 6 - h >= 8 ? r.top - 6 - h : Math.max(8, window.innerHeight - h - 8)}px`; };
  const enter = (t) => { const el = t && t.closest ? t.closest(HOST) : null; if (el === host) return; leave();
    if (!el || !(el.querySelector(".bl-rt3") || el.querySelector(":scope > .bl-hov"))) return;
    host = el; held = (el.getAttribute("title") || "").trim(); if (held) el.removeAttribute("title");
    timer = setTimeout(show, 80); };
  document.addEventListener("mouseover", (e) => enter(e.target));
  document.documentElement.addEventListener("mouseleave", leave);
  //   キーボードで移ったときも同じものを出す
  document.addEventListener("focusin", (e) => { if (e.target.matches && e.target.matches(":focus-visible")) enter(e.target); });
  document.addEventListener("focusout", leave);
  document.addEventListener("click", leave, true);
  document.addEventListener("scroll", (e) => { if (!pop || !pop.contains(e.target)) leave(); }, { capture: true, passive: true });
  window.addEventListener("blur", leave);
})();
// ステージ別の箱（サーバーの BALES_STG と同じ印）
// ホット度のカード（すべてのリードの隣）（2026-11-23 田中さん）
// ホット・ウォーム・コールドの件数を1行で（メンバー別のカード用）（2026-11-23 田中さん「各メンバーごとにもホット・ウォーム・コールドを」）
//   カードの幅に収まるよう、言葉は「ホ・ウ・コ」の頭文字だけにして、くわしくはマウスを乗せると出す（2026-11-23 田中さん「はみ出さないように」）
const hotLine = (h) => (h ? `<span class="bl-lc-hot mini bl-hov" title="ホット ${Number(h.hot || 0).toLocaleString()}・ウォーム ${Number(h.warm || 0).toLocaleString()}・コールド ${Number(h.cold || 0).toLocaleString()}"><i class="hot"></i>ホ ${Number(h.hot || 0).toLocaleString()}<i class="warm"></i>ウ ${Number(h.warm || 0).toLocaleString()}<i class="cold"></i>コ ${Number(h.cold || 0).toLocaleString()}</span>` : "");
const HOTS = [["hot", "ホット", "担当者名・ニーズ・検討時期の3つ"], ["warm", "ウォーム", "3つのうち2つ"], ["cold", "コールド", "1つ以下・まだ判定していない"]];
// stg=mcuser（MOCHICA ユーザー）の表の見出し用。STG の箱には出さない
const STG_EXTRA = { mcuser: "MOCHICAユーザー", ng: "アプローチ禁止", pastlost: "過去失注リスト", newlist: "新規リスト", today: "今日かけられる（担当の分）", out: "対象外", followup: "追いかけリスト" };
// リスト管理の5段（2026-11-27 福井さん）：温度とステージは「統合リード」を分けたもの（合計が統合リードと同じ）。サーバーの BALES_TIER と同じ印
const TIER_STG = [["nurture", "ナーチャリング", "コネクト情報獲得・ジャッジ・営業フォロー・資料送付"], ["recycle", "リサイクル", "ステージがリサイクル"], ["archive", "アーカイブ", "ステージがアーカイブ・MOCHICAユーザー・対象外・アプローチ禁止"], ["other", "そのほか", "新規・担当者未接触など（上の3つ以外）"]];
const SRC_NAME = { bales: "BALES", csv: "CSV", sf: "SF", doc: "DOC" };
const PEN = '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 11.6 10.4 4.2l1.4 1.4L4.4 13H3z" fill="currentColor"/><path d="m11.2 3.4 1-1a1 1 0 0 1 1.4 0l0 0a1 1 0 0 1 0 1.4l-1 1z" fill="currentColor" opacity=".7"/></svg>';
// 2026-12-14 福井さん「かけるリストをすべて一つの定義で」：ステージだけで数えた数は「持ち」と呼ぶ。「かけるリスト」は流れの条件を通った会社（server/db.js bCanCall）だけの名前
const STG = [["call", "持ち", "リサイクル・アーカイブ以外（かけるリストの条件で絞る前）"], ["nurture", "ナーチャリング", "ジャッジ・営業フォロー・資料送付"], ["recycle", "リサイクル", "ステージがリサイクル"], ["archive", "アーカイブ", "ステージがアーカイブ・MOCHICAユーザー・対象外・アプローチ禁止"]];
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  //   失敗の返事の中身（e.data）も渡す：「リードを作る」で、当たったアプローチ禁止の相手を窓に出すため（2026-12-08）
  const rawApi = async (u, o = {}) => { const r = await fetch(u, { credentials: "include", ...o }); const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.error || r.status); e.data = j; throw e; } return j; };
  // 読み取りは、このブラウザの控え（public/mcsnap.js）をまず返す（2026-12-01 福井さん「表示をいつも0.5秒以内に」）。
  //   控えが少し古ければ裏で読み直し、答えが変わっていたら、いま出している画面を出し直す（下の softRedraw）。
  //   控えるのは件数と表の1ページだけ。取り込みの進み具合・まとめ読み（5000件）・作り直し（rebuild）は、いつも新しく読む。
  //   割り振り・取り込みなど中身を変える操作（GET 以外）をしたら、控えを全部捨てる（古い数を出さないため）
  const SNAP_RE = /^\/api\/(mochica\/bales\/(lists(\/[^/?]+\/(stages|sources|values|sf-values|today|rows))?|feeds|tiers|members)|mccall\/(readiness|cuts\/groups|today-mode))(\?|$)/;
  const used = new Set();   // いま出している画面が読んだもの（これが変わったときだけ出し直す）
  const api = async (u, o = {}) => {
    const S = window.mcSnap; if (!S) return rawApi(u, o);
    if (o.method && String(o.method).toUpperCase() !== "GET") { S.clear(); try { return await rawApi(u, o); } finally { S.clear(); } }
    if (/[?&]rebuild=1/.test(u)) { try { return await rawApi(u, o); } finally { S.clear(); } }   // 今日かけるリストの作り直しは、読み取りの形でも中身が変わる
    const lim = /[?&]limit=(\d+)/.exec(u);
    if (!SNAP_RE.test(u) || /[?&]fresh=1/.test(u) || (lim && Number(lim[1]) > 200)) return rawApi(u, o);
    used.add(u);
    return S.get(u, { skip: u === "/api/mochica/bales/lists" ? (j) => (j.items || []).some((l) => l.status === "running") : null });
  };
  const dt = (s) => { if (!s) return ""; const d = new Date(s); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  const balesNext = (d = {}) => { const m = new Map(); for (const [k, v] of Object.entries(d || {})) { const r = /^nextActions\.(\d+)\.(.+)$/.exec(k); if (!r) continue; const i = Number(r[1]); if (!m.has(i)) m.set(i, { i }); m.get(i)[r[2]] = v; } const s = (v) => (v == null ? "" : String(v).trim()); const xs = [...m.values()].filter((x) => String(x.isDone) !== "true").sort((a, b) => a.i - b.i).map((x) => { const reservedAt = s(x.reservedAt), p = reservedAt ? Date.parse(reservedAt) : NaN; return { reservedAt, t: Number.isFinite(p) ? p : null, name: s(x.name) || s(x["actionType.name"]) || s(x.actionTypeName), comment: s(x.content) || s(x.comment) || s(x.memo) || s(x.note) || s(x.body) || s(x.text), owner: s(x["owner.name"]) || s(x.ownerName) }; }); const timed = xs.filter((x) => x.t != null).sort((a, b) => a.t - b.t); return timed[0] || xs.find((x) => x.comment || x.name) || null; };
  const nxTextOf = (d) => { const nx = balesNext(d); return nx ? [nx.reservedAt ? fmt(nx.reservedAt) : "", nx.name, nx.comment].filter(Boolean).join(" ") : ""; };
  const nextOfRow = (d, raw) => { const hasD = Object.keys(d || {}).some((k) => k.startsWith("nextActions.")); const b = hasD ? balesNext(d) : null; if (b) return b; const xs = (Array.isArray(raw && raw.nextActions) ? raw.nextActions : []).filter((x) => x && !x.isDone).sort((a, b) => String(a.reservedAt).localeCompare(String(b.reservedAt))); const x = xs[0]; if (!x) return null; return { reservedAt: x.reservedAt || "", name: x.name || (x.actionType && x.actionType.name) || "", comment: x.content || x.comment || x.memo || x.note || "", owner: (x.owner && x.owner.name) || x.ownerName || "" }; };
  // Bales の項目の名前（英語のことが多い）を、わかる言葉にする。合わないものは名前のまま出す
  const LABELS = [[/^nextActions\.\d+\.reservedAt$/i, "次回アクション日時", 5.1], [/^nextActions\.\d+\.(content|comment|memo|note)$/i, "次回アクションコメント", 5.2], [/^nextActions\.\d+\.(name|actionType\.name)$/i, "次回アクション種別", 5.3], [/^nextActions\.\d+\.owner\.name$/i, "次回アクション担当", 5.4], [/^(company|companyName|company_name|corporateName|corporate_name|accountName|account\.name|company\.name|name)$/i, "会社名", 1],
    [/(phone|tel)/i, "電話", 2], [/(^|\.)(owner|assignee|user|staff|charge)(\.name|Name|_name|\.fullName)$/i, "担当", 3], [/status|stage|phase|result/i, "ステータス", 4],
    [/(last).*(call|contact|activity|action)|lastCalled|last_called/i, "最終架電", 5], [/(prefecture|pref|state|都道府県)/i, "都道府県", 6], [/(url|website|site|homepage)/i, "会社URL", 7],
    [/(email|mail)/i, "メール", 8], [/(industry|業種)/i, "業種", 9], [/(employee)/i, "従業員数", 10],
    [/^(fullName|full_name|personName|contactName|lastName)$/i, "名前", 1.5], [/(lastActivity|last_activity)/i, "最終活動日", 4.5], [/(createdAt|created_at)/i, "作成日時", 11]];
  const labelOf = (k) => { const leaf = String(k).split(".").pop(); for (const [re, l] of LABELS) if (re.test(k) || (l !== "会社名" && re.test(leaf))) return l; return k; };   // 「担当.name」を会社名と取り違えない
  // 表示項目：選んだ列はリストごとにこのブラウザに覚える（Bales の「表示項目」と同じ考え方）（2026-11-15）
  const colsKey = (k) => "kb_bales_cols2_" + k;   // 2026-11-16：列を「会社名・電話番号・担当者名…」に決めたので、前に選んだ列はいったん忘れる
  const savedCols = (k) => { try { return JSON.parse(localStorage.getItem(colsKey(k)) || "null"); } catch { return null; } };
  // 2026-12-01 からは、リスト管理の全部の表で1つの並びを使い、ログインした人ごとにサーバーに覚える（public/mccols.js・server/mcprefs.js）。
  //   上の「リストごとにブラウザに覚えた列」は、まだ新しい形で保存していない人の並びとしてだけ使う
  let colPref = null, colPrefP = null;   // colPref：その人の並び（null＝まだ選んでいない＝おすすめの並び）
  //   読めなかったときは、おすすめの並びで表を出し、次に表を開くときに読み直す（表が出ないよりよいので止めない）
  const loadColPref = () => colPrefP || (colPrefP = api("/api/mccall/ui-prefs/bales-cols").then((j) => { colPref = Array.isArray(j.val) && j.val.length ? j.val : null; }).catch(() => { colPrefP = null; }));
  // 値の取り出し：「a.[].b」は配列の全部（a.0.b、a.1.b…）をつなげる。日時は Bales と同じ「11/13 10:31」に
  const valOf = (d, key) => { if (!String(key).includes("[]")) return d[key]; const re = new RegExp("^" + key.split("[]").map((x) => x.replace(/[.*+?^${}()|\\]/g, "\\$&")).join("\\d+") + "$"); return Object.keys(d).filter((k) => re.test(k)).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).map((k) => d[k]).filter((v) => v !== "" && v != null).join("、"); };
  const fmt = (v) => { const t = String(v ?? ""); if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) { const x = new Date(t); if (!isNaN(x)) { const p = (n) => String(n).padStart(2, "0"); return `${p(x.getMonth() + 1)}/${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}`; } } return t; };
  const pickCols = (cols, k, view) => {
    const sv = k && savedCols(k); if (sv && sv.length) return sv.map((x) => typeof x === "string" ? { key: x, label: (view || []).find((v) => v.key === x)?.label || labelOf(x) } : x);
    if (view && view.length) return view.map((v) => ({ key: v.key, label: v.label }));   // Bales の一覧と同じ並び・見出し
    // わかる項目を順に（同じ言葉は1つだけ）→ 足りなければよく埋まっている項目
    const out = [], used = new Set();
    // 同じ言葉に当たる項目が複数あるときは「…name」を選び、色・コード・種類の項目（uranus などの中の印）は後回しにする（2026-11-15 ステータスが uranus と出ていた）
    const rank = (k) => (/(^|\.)name$|Name$/.test(k) ? 0 : 2) + (/(color|colour|code|key|type|icon|theme)$/i.test(k) ? 5 : 0);
    for (const [, l, ord] of LABELS) { const c = (cols || []).filter((x) => labelOf(x.key) === l && !/id$/i.test(x.key)).sort((a, b) => rank(a.key) - rank(b.key))[0]; if (c && !used.has(l)) { out.push({ ...c, label: l, ord }); used.add(l); } }
    out.sort((a, b) => a.ord - b.ord);
    for (const c of cols || []) { if (out.length >= 6) break; if (out.some((x) => x.key === c.key) || /(^|\.)(id|_id|uuid)$/i.test(c.key)) continue; out.push({ ...c, label: labelOf(c.key) }); }
    return out.slice(0, 6);
  };
  const coNorm = window.MCM.coKey;   // 会社名を比べる形は public/mcmodel.js の1か所
  // 同じ人のカードは1枚だけ（2026-12-08 福井さん「ドッペルゲンガー。仕組みとして2つ作れないように」）。
  //   Bales の所有者・名簿・kinbot の担当で、同じ人が「岩浪 大己」「岩浪大己」のように空白の有る無しだけ違って入っている。
  //   カードを作る前に、空白を取った名前が同じものは1つにまとめ、件数・率は足す（どの画面のメンバーのカードもこれを通す）
  const memKey = (s) => String(s ?? "").replace(/\s/g, "");
  const memMerge = (items) => { const mp = new Map();
    for (const it of items || []) { const k = memKey(it.v), c = mp.get(k); if (!c) { mp.set(k, { ...it }); continue; }
      for (const [f, x] of Object.entries(it)) if (f !== "v" && typeof x === "number") c[f] = (Number(c[f]) || 0) + x; }
    return [...mp.values()]; };
  //   名簿（メンバー別に出す人）も、空白だけ違う名前は最初の書き方だけ残す
  const memUniq = (names) => { const seen = new Set(); return (names || []).filter((nm) => { const k = memKey(nm); if (!k || seen.has(k)) return false; seen.add(k); return true; }); };
  let feeds = [], fday = "", wdiag = null, diag = null, lists = [], cur = null, q = "", fcol = "", fval = "", page = 0, poll = null, mtCos = null;
  // メンバー別のカードにまとめた名前 → 元の書き方（「岩浪大己」→「岩浪大己」「岩浪 大己」）（2026-12-08 福井さん「メンバーの画面が今日かける200・かけるリスト300しか出ない」）。
  //   カードは書き方の違う名前を1人に足しているのに、メンバーの画面は1つの書き方だけで数えていて、BALES の所有者の分（「岩浪 大己」）が抜けていた。
  //   メンバーの画面の件数（かけるリスト・内訳・リードソース別）は、ここにある書き方を全部読んで足す
  const memAka = new Map();
  // 画面の形：「リスト管理」の一覧（カード）→ 押すとそのリストの表（2026-11-22 田中さん：ホワイトボードの絵のとおり）
  //   home＝全てのリード・メンバー別・見張りのカード／list＝1つのリスト（メンバーのカードは、そのリストを所有者で絞ったもの）
  let mode = "home", memberF = "", members = null, memPick = null, srcF = "", stgF = "", stgHome = "", retStage = "", memHome = null, retMem = null;   // memHome：メンバーを押して開いた「リードソース別」の画面（{ name, blank }）。retMem：そこから表を開いたときの戻り先   // stgHome：ステージ別の箱を押して開いた「メンバーごと」の画面。retStage：そこから表を開いたときの戻り先   // stgF：ステージ別（nurture・recycle・archive）   // srcF：リードの出どころで絞ったリスト（2026-11-23）
  let hotF = "", hotSort = false, crF = "", sfF = "", apoSort = false;   // apoSort：アポ確率の高い順に並べる（2026-11-27。前の「優先度順」の代わり）
  // 列の見出しからの絞り込み・並べ替え（2026-12-22 福井さん「リスト表示で絞り込みおよび、ソート機能を」）。サーバーの server/mcrowsfs.js と同じ形
  //   cfF：列の鍵 → { op, …, label }。srtF：{ k, dir, label }（ホット順・アポ確率順のチェックとは、どちらか片方だけが効く）
  //   別のリストを開いたとき・一覧へ戻ったときは空にする（前のリストの条件が残って「件数が少ない」と見えるのを防ぐ）
  let cfF = {}, srtF = null;
  let uniF = "", tierF = "";   // 統合リードの表（2026-11-27）：uniF="1" のとき、全部の取り込みを1件にまとめた行を出す。tierF＝ステージの段
  //   段で見るの「メンバーごとに見る」（2026-12-01 福井さん「ナーチャリングと同じ画面を、グループ・温度・かけるリストにも」）
  //   mvHome：開いているメンバーの画面（{ kind: "call"|"hot"|"grp", key, name, call }）。retMv：そこから表を開いたときの戻り先
  //   grpF：グループの表（グループの番号）。gwF：グループの表を担当で絞る（__none__＝担当なし）
  let mvHome = null, retMv = null, grpF = "", gwF = "";
  let homeTab = "tiers"; try { const t = localStorage.getItem("kb_bales_tab"); homeTab = t === "cuts" || t === "ana" || t === "lana" || t === "cana" || t === "meas" ? t : "tiers"; } catch {}   // リスト管理のタブ（全体像／リストを選ぶ／分析＝かけ先分析／リスト分析／コール分析）。このブラウザに覚えるだけ
  //   「分析」の中の4つ。前のタブの名前（k）のまま覚えているので、前に開いていた人もそのまま同じ画面が開く。
  //   はじめは「今日の進み」：ほかの3つは管理者だけの画面なので、だれが開いても中身が出るものを先頭にする
  const ANA_TABS = [
    { k: "ana", label: "今日の進み", q: "配った会社にかけたか", tip: "日ごとに、割り振った会社と、その中でかけた会社・かけ残しを見ます（前の「かけ先分析」。会社の数で数えます）" },
    { k: "meas", label: "施策", q: "どのリストが効いているか", tip: "リスト・グループごとの成績を、ほかや前の期間と比べます。グループを今日に入れる・止めるのもここです（前の「施策分析」・管理者だけ）" },
    { k: "cana", label: "人", q: "だれがどうか・週ごとの動き", tip: "組織全体・個人ごとのコール・接続・アポと、担当接続率の差を見ます。定性面もここです（前の「コール分析」・管理者だけ）" },
    { k: "lana", label: "会社の属性", q: "どんな会社が取れるか", tip: "業界・従業員数などの属性ごとの成績と、お断り理由を見ます（前の「リスト分析」・管理者だけ）" },
  ];
  let anaTab = "ana"; try { const t = ANA_TABS.some((x) => x.k === homeTab) ? homeTab : localStorage.getItem("kb_bales_ana"); if (ANA_TABS.some((x) => x.k === t)) anaTab = t; } catch {}
  //   全体像で畳んだ欄（取り込み・統合リード・温度）。はじめは閉じる（2026-12-09 福井さん「必須ではないものは隠す」「あついリードはなくてもいいかも」）
  const moreOpen = () => { try { return localStorage.getItem("kb_bales_more") === "1"; } catch { return false; } };
  const selRows = new Set();   // 表で選んだリード（割り振り用。表の条件を変えたら空にする）（2026-11-23）   // 所有者・SF の絞り込み（2026-11-22）
  // 架電結果：MOCHICALL（SF）と同じ8つにそろえる（サーバーの BALES_CR と同じ）（2026-11-22 田中さん）。
  //   担当者接触ニーズなし→お断り、資料送付→営業フォロー。空・どれにも当たらないものは「-」（当たらない結果は最終活動コメントの頭に出す）
  const CR = [["受付ブロック", /^\s*受付ブロック\s*$/], ["担当者不在", /^\s*担当者不在\s*$/], ["担当者接触：お断り", /^\s*(担当者接触[:：]?\s*お断り|担当者接触[:：]?\s*ニーズなし)\s*$/], ["担当者接触：アポ獲得", /^\s*担当者接触[:：]?\s*アポ獲得\s*$/], ["担当者接触：営業フォロー", /^\s*(担当者接触[:：]?\s*営業フォロー|資料送付)\s*$/], ["現在使われていない", /^\s*現在使われていない\s*$/], ["コールのみ", /^\s*コールのみ\s*$/], ["問い合わせ", /^\s*問い合わせ\s*$/]];
  const crOf = (v) => { const t = String(v || ""); for (const [k, re] of CR) if (re.test(t)) return k; return "-"; };
  const CR_CLS = { "担当者接触：アポ獲得": "apo", "担当者接触：営業フォロー": "re", "担当者不在": "ab", "担当者接触：お断り": "ng", "受付ブロック": "ng2", "現在使われていない": "ng2", "コールのみ": "no", "問い合わせ": "etc" };
  const crCell = (d) => { const raw = d.callResult || ""; const k = crOf(raw); return k !== "-" ? `<span class="bl-cr ${CR_CLS[k] || "etc"}" title="${esc(raw + (d.lastCalledAt ? `（${fmt(d.lastCalledAt)}）` : ""))}">${esc(k)}</span>` : '<span class="mc-note">-</span>'; };   // ホット度の絞り込み（hot/warm/cold/warm+）と、ホット順に並べるか（2026-11-16）
  const PER = 100;
  // アポ確率（2026-11-27 オーナー「優先度という概念を削除。並びはアポ確率で」）：毎晩学び直した「次にかけたときにアポになる確率」。
  //   押すと「何で上がった・下がったか」が出る（title）。まだ学んでいない行は「－」
  const apoCell = (d) => d.__apo == null ? '<span class="bl-ap none" title="まだ確率がありません（毎晩3時台に付けます）">－</span>'
    : `<span class="bl-ap${d.__apo >= 0.1 ? " hi" : d.__apo >= 0.03 ? " mid" : ""}" title="${esc(["次にかけたときにアポになる確率", ...(d.__apoWhy || []).map((w) => `${w.label}「${w.v}」で${w.up ? "上がった" : "下がった"}（${w.pt > 0 ? "+" : ""}${w.pt}pt）`)].join("\n"))}">${(d.__apo * 100).toFixed(d.__apo < 0.1 ? 1 : 0)}%</span>`;
  // 表の行の印：今日かけるリスト・かけるリストには、ほかのリストから追加した行も並ぶので、その行は「リストの印＋タブ＋行の印」にする（同じ Bales の ID でも別の行のため）
  const selKey = (d) => (d.__l && d.__l !== cur ? `${d.__l}\t${d.__k}` : d.__k);
  const pairOf = (s) => { const i = s.indexOf("\t"); return i >= 0 ? { l: s.slice(0, i), k: s.slice(i + 1) } : { l: cur, k: s }; };
  // ホット度の印：3つ（担当者名・ニーズ・検討時期）のそろい具合。丸の色で、聞けた（緑）・聞けたが無い（灰）・まだ（白）
  const HOT_TXT = { 3: "ホット", 2: "ウォーム" };
  const hotDot = (x, lbl) => { const st = (x || {}).st || ""; const cls = st === "あり" ? "ok" : st === "なし" ? "no" : ""; return `<span class="bl-hd ${cls}" title="${esc(lbl + "：" + (st === "あり" ? "聞けた" : st === "なし" ? "聞けたが無い" : "まだ") + ((x || {}).why ? "（" + x.why + "）" : ""))}">${esc(lbl.slice(0, 1))}</span>`; };
  const hotCell = (h) => { if (!h) return '<span class="mc-note">判定待ち</span>'; const t = window.MCM.hot(h.n); return `<span class="bl-hot ${t.cls}">${t.label}</span><span class="bl-hds">${hotDot(h.name, "担当者名")}${hotDot(h.need, "ニーズ")}${hotDot(h.when, "検討時期")}</span>`; };

  async function load() {
    const root = $("mcBalesView"); if (!root) return;
    // リストと見張りは同時に読む（順に読むと、その分だけ画面が出るのが遅れる）（2026-11-30 福井さん「表示を1秒未満に」）
    try { const [d0, fd] = await Promise.all([api("/api/mochica/bales/lists"), api("/api/mochica/bales/feeds").catch(() => ({ items: [] })), loadColPref()]); lists = d0.items || []; diag = d0.diag || null; feeds = fd.items || []; wdiag = d0.wdiag || null; } catch (e) { root.innerHTML = `<div class="mc-box"><p class="mc-note">読めませんでした：${esc(e.message)}</p></div>`; return; }
    if (!cur || (!lists.some((l) => l.list_key === cur) && !feeds.some((f) => f.feed === cur))) cur = (feeds[0] || {}).feed || (lists.find((l) => l.status !== "running") || lists[0] || {}).list_key || null;
    // MOCHICA の商談がある会社（表の緑の印に使うだけ）は、待たずに先に画面を出す。読めたら、表を開いていれば印を付け直す
    if (!mtCos && window.mcMeetingCompanies) { mtCos = new Map(); window.mcMeetingCompanies().then((cs) => { mtCos = new Map(cs.map((c) => [coNorm(c), c])); if (mtCos.size && mode === "list" && $("blMain") && !feeds.some((f) => f.feed === cur)) detail(); }).catch(() => {}); }
    draw();
    clearTimeout(poll); if (lists.some((l) => l.status === "running") && !$("mcBalesView").closest("[hidden]")) poll = setTimeout(load, 3000);
  }
  // 所有者（kinbot・Bales で、そのリードを持っている人）の列。メンバー別のカードはこの列で絞る
  const ownerCol = (l) => { const v = (l && l.view) || []; const a = v.find((x) => /所有者|オーナー/.test(x.label)); if (a) return a.key;
    const c = ((l && l.cols) || []).find((x) => /(^|\.)owner(\.name|Name|\.fullName)?$/i.test(x.key)); return c ? c.key : ""; };
  const mainList = () => lists.find((l) => l.src !== "csv" && l.src !== "sf" && l.status !== "running") || lists.find((l) => l.status !== "running") || lists[0] || null;
  // 「かけるの状態」のアイコン（人と丸いチェック）
  const READY_ICO = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.6 6.5-5.6 1.4 0 2.7.4 3.7 1.1"/><circle cx="17.5" cy="16.5" r="4.5" fill="#fff"/><path d="m15.6 16.6 1.3 1.3 2.6-2.7"/></svg>';
  // 「かけるの状態・名簿とメール」（2026-11-27 福井さん・オーナー決定：MOCHICALL の「リストの管理」タブをしまったので SHOWIN のメンバー別から開く）。
  //   管理者だけに出す（readiness は管理者でないと 403）。人ごとに何件も数えて重いので、2分は前の答えを使う
  let readyMemo = null, readyDeny = false;
  // 「没収」（残りの架け先でない会社の担当を外す）のアイコン：リストに丸いマイナスの印（2026-12-07 福井さん）。押せるのは管理者だけ（/api/mccall/callsplit の admin で出し分ける）
  const SEIZE_ICO = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="12" height="16" rx="3"/><path d="M7 8.5h5M7 12.5h3"/><circle cx="17.5" cy="16.5" r="4.5" fill="#fff"/><path d="M15.4 16.5h4.2"/></svg>';
  let seizeAdmin = null;
  async function readyData(force) {
    if (readyDeny) return null;
    if (!force && readyMemo && Date.now() - readyMemo.at < 120e3) return readyMemo.j;
    try { const j = await api("/api/mccall/readiness"); readyMemo = { at: Date.now(), j }; return j; }
    catch (e) { if (/403|管理者/.test(String(e.message))) readyDeny = true; return null; }
  }
  function readyWire(root) {
    const b = root.querySelector("[data-ready]"); if (!b || readyDeny) return;
    const badge = (j) => { const stop = (j.items || []).filter((x) => x.level === "stop").length, warn = (j.items || []).filter((x) => x.level === "warn").length;
      const el = b.querySelector("[data-ready-b]"); if (!el) return;
      el.className = `bl-ready-b ${stop ? "stop" : warn ? "warn" : "ok"}`; el.textContent = stop ? `止まっている ${stop}人` : warn ? `要確認 ${warn}人` : "全員OK"; };
    readyData().then((j) => { if (!j || !b.isConnected) return; b.hidden = false; badge(j); });
    b.onclick = async () => {
      const panel = sheet('<div class="mcc-ready" data-ready-box><p class="mc-note">読み込んでいます…</p></div>');
      const box = panel.querySelector("[data-ready-box]");
      if (typeof window.mcCallReady !== "function") { box.innerHTML = '<p class="mc-note">MOCHICALL の画面が読み込めていません。ページを読み直してください。</p>'; return; }
      // 開くときは新しく読む（登録・割り振りのあとにすぐ確かめられるように）
      const j = await readyData(true); const j2 = await window.mcCallReady(box, j || undefined);
      if (j2) { readyMemo = { at: Date.now(), j: j2 }; badge(j2); }
    };
  }
  // 割り振りの優先順位（2026-11-30 福井さん「リスト割り振りの各種優先順位を編集できるUI」）。
  //   BALES からの引き継ぎで渡す順（① 今日かける分の枠の割合は 2026-12-10 にやめた）。だれでも見られ、直せるのは管理者だけ
  const PRIO_ICO = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h10M4 12h7M4 18h4"/><path d="M18 5v14"/><path d="m15 16 3 3 3-3"/></svg>';
  const UP_ICO = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>';
  const DOWN_ICO = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  // 過去の履歴を伏せる人の一覧（2026-12-09 福井さん「リスト管理から変更できるようにして」）。
  //   メンバー別のカードの小さな札だけでは見つけにくく、カードの無い人（所有者のリードが無い人）は決められなかったので、
  //   MOCHICA のメンバー全員を1枚の窓に並べて切り替えられるようにした。変えられるのは管理者だけ（ほかの人は見るだけ）
  const EYE_OFF_ICO = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 8.5 4 9.5 6a12.6 12.6 0 0 1-2.6 3.4M6.6 7.6C4.6 8.9 3.2 10.7 2.5 12c1 2 4.5 6 9.5 6 1.6 0 3-.4 4.3-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  let blindBm = null;   // { admin, map: {メール: {on, by, at}} }。メンバー別の札と一覧の窓で同じものを使う
  function blindWire(root) {
    const b = root.querySelector("[data-blindppl]"); if (!b) return;
    b.onclick = async () => {
      const box = sheet('<div data-blind-box><p class="mc-note">読み込んでいます…</p></div>').querySelector("[data-blind-box]");
      let reps;
      try { [blindBm, reps] = await Promise.all([api("/api/mccall/blind/members"), api("/api/mochica/reps").then((j) => j.items || [])]); }
      catch (er) { box.innerHTML = `<p class="mc-note">読み込めませんでした：${esc(er.message)}。少し待ってからもう一度開いてください。</p>`; return; }
      const bm = blindBm, admin = !!bm.admin;
      // MOCHICA のメンバーを先に、伏せている人はメンバーでなくても出す（外れた人の設定が見えなくならないように）
      const ppl = reps.filter((u) => u.mochica || (bm.map[u.email] && bm.map[u.email].on));
      const nameOf = (em) => ((reps.find((u) => u.email === em) || {}).name) || "管理者";
      const row = (u) => { const c = bm.map[u.email] || { on: false };
        return `<label class="bl-bp-row" style="display:flex;align-items:center;gap:10px;padding:8px 4px;border-bottom:1px solid #E5EEEF">
          <span style="flex:1;min-width:0"><b>${esc(u.name)}</b>${u.intern ? '<small style="color:#5C7377;margin-left:6px">インターン</small>' : ""}${admin && c.by ? `<small style="display:block;color:#5C7377">最後に変えた人：${esc(nameOf(c.by))}（${esc(dt(c.at))}）</small>` : ""}</span>
          ${admin ? `<select data-bpsel="${esc(u.email)}" style="font:inherit;padding:4px 8px;border-radius:8px;border:1px solid ${c.on ? "#1d9e75" : "#C9D6D8"};${c.on ? "color:#0d5b47;font-weight:800" : ""}"><option value="off" ${c.on ? "" : "selected"}>見せる</option><option value="on" ${c.on ? "selected" : ""}>伏せる</option></select>`
            : `<span style="font-weight:800;color:${c.on ? "#0d5b47" : "#5C7377"}">${c.on ? "伏せる" : "見せる"}</span>`}</label>`; };
      box.innerHTML = `<h3 class="bl-sh-t">過去の架電履歴を伏せる人</h3>
        <p class="mc-note" style="line-height:1.8">「伏せる」にした人は、どのリストでも、架電画面にほかの人の架電・メモ・BALES や SF の過去のやりとり・録音が出なくなり、自分の記録だけが出ます（kincall の「履歴を見せないリスト」と同じ）。前回の結果と日時、受付で聞けた担当者名・直通は出ます。記録は消えず、「見せる」に戻せば元どおり出ます。${admin ? "選ぶとすぐ保存します。" : "変えられるのは管理者だけです。"}</p>
        <div>${ppl.map(row).join("") || '<p class="mc-note">MOCHICA のメンバーが見つかりません。</p>'}</div>`;
      box.querySelectorAll("[data-bpsel]").forEach((sel) => sel.addEventListener("change", async () => {
        const email = sel.dataset.bpsel, on = sel.value === "on"; sel.disabled = true;
        try { const r = await api("/api/mccall/blind/member", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, on }) }); bm.map[email] = { on: r.on, by: r.by, at: r.at }; }
        catch (er) { alert("保存できませんでした：" + er.message); sel.value = on ? "off" : "on"; sel.disabled = false; return; }
        sel.disabled = false; sel.style.borderColor = on ? "#1d9e75" : "#C9D6D8"; sel.style.color = on ? "#0d5b47" : ""; sel.style.fontWeight = on ? "800" : "";
        // メンバー別のカードの札もそろえる
        for (const x of root.querySelectorAll("[data-bmm]")) { if ((await repEmail(x.dataset.bmm)) === email) x.textContent = `過去の履歴：${on ? "伏せる" : "見せる"}`; }
      }));
    };
  }
  function prioWire(root) {
    const b = root.querySelector("[data-prio]"); if (!b) return;
    b.onclick = async () => {
      const box = sheet('<div data-prio-box><p class="mc-note">読み込んでいます…</p></div>').querySelector("[data-prio-box]");
      let d; try { d = await api("/api/mccall/alloc-prio"); } catch (er) { box.innerHTML = `<p class="mc-note">読み込めませんでした：${esc(er.message)}。少し待ってからもう一度開いてください。</p>`; return; }
      prioRender(box, d);
    };
  }
  function prioRender(box, d) {
    const ad = !!d.admin, dis = ad ? "" : "disabled";
    // 画面の中で並べ替えている途中の順（保存するまでサーバーには送らない）
    let kinds = d.handover.kinds.slice(), then = d.handover.then.slice();
    const kLab = new Map(d.kinds.map((x) => [x.k, x.label])), tLab = new Map(d.then.map((x) => [x.k, x.label]));
    const orderList = (arr, lab, key) => `<ol class="bl-pr-ol">${arr.map((k, i) => `<li><span class="bl-pr-no">${i + 1}</span><span class="bl-pr-l">${esc(lab.get(k) || k)}</span>${ad ? `<span class="bl-pr-mv"><button type="button" data-mv="${key}:${i}:-1" ${i ? "" : "disabled"} title="1つ上へ" aria-label="1つ上へ">${UP_ICO}</button><button type="button" data-mv="${key}:${i}:1" ${i < arr.length - 1 ? "" : "disabled"} title="1つ下へ" aria-label="1つ下へ">${DOWN_ICO}</button></span>` : ""}</li>`).join("")}</ol>`;
    const draw = () => {
      //   今日かける分の枠の割合（① 選び方ごとの割合・グループの配分）は 2026-12-10 にやめた（福井さん「割り振り枠の概念はなくしてほしい」）。
      //   どう配るかは、直す項目ではなく決まりとして説明だけ出す
      box.innerHTML = `<h3 class="bl-sh-t">割り振りの優先順位</h3>
        <p class="mc-note">${ad ? "直したら「保存する」を押してください。" : "見るだけです（直せるのは管理者だけ）。"}${d.at ? `　最後に直した人：${esc(d.by || "-")}（${esc(new Date(d.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }))}）` : "　いまは決まった初めの値のままです。"}</p>
        <section class="bl-pr-sec"><h4>かけるリストの配り方（全員同じ・直すところはありません）</h4>
          <p class="mc-note">手持ちに件数の上限はありません。未割り振りの会社を「約束の日が来ている → アポ確率が高い → 接続率が高い」の順に並べ、メンバーの間で交互になるように配ります（先に「かける」を開いた人だけがよい会社を取らないように）。かけるリストも同じ順に並びます。</p></section>
        <section class="bl-pr-sec"><h4>BALES からの引き継ぎで渡す順</h4>
          <p class="mc-note">上の種類から先に渡します（件数の上限は無く、全部を所有者へ渡します）。次の引き継ぎ（5分に1回まで）から効きます。</p>
          <div class="bl-pr-2"><div><h5>種類の順</h5>${orderList(kinds, kLab, "k")}</div><div><h5>同じ種類の中の並べ方</h5>${orderList(then, tLab, "t")}</div></div></section>
        ${ad ? `<div class="bl-pr-acts"><button type="button" class="bl-add" data-pdef>初めの値にする</button>${d.hasPrev ? '<button type="button" class="bl-add" data-pundo>1つ前に戻す</button>' : ""}<span style="flex:1"></span><button type="button" class="mt-btn" data-psave>保存する</button></div><p class="mc-note" data-perr></p>` : ""}`;
      if (!ad) return;
      box.querySelectorAll("[data-mv]").forEach((x) => x.addEventListener("click", () => {
        const [key, i, dir] = x.dataset.mv.split(":"), arr = key === "k" ? kinds : then, a = Number(i), c = a + Number(dir);
        if (c < 0 || c >= arr.length) return; [arr[a], arr[c]] = [arr[c], arr[a]]; draw(); }));
      box.querySelector("[data-pdef]").addEventListener("click", () => {
        kinds = d.handoverDef.kinds.slice(); then = d.handoverDef.then.slice();
        draw(); box.querySelector("[data-perr]").textContent = "初めの値を入れました。よければ「保存する」を押してください。"; });
      const send = async (url, init, btn) => {
        btn.disabled = true;
        try { const j = await api(url, init); d = j; kinds = j.handover.kinds.slice(); then = j.handover.then.slice(); draw();
          box.querySelector("[data-perr]").textContent = "保存しました。"; }
        catch (er) { btn.disabled = false; box.querySelector("[data-perr]").textContent = `保存できませんでした：${er.message}`; } };
      const un = box.querySelector("[data-pundo]");
      if (un) un.addEventListener("click", () => send("/api/mccall/alloc-prio/undo", { method: "POST" }, un));
      box.querySelector("[data-psave]").addEventListener("click", (e) => {
        send("/api/mccall/alloc-prio", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ handover: { kinds, then } }) }, e.currentTarget);
      });
    };
    draw();
  }
  const PLUS = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
  // ===== ページの上の帯（ヘッダー）に、会社名で探す・取り込み直す・CSV・SF と結び直す を出す（2026-11-22 田中さん「ヘッダーに移して」）=====
  //   表を描き直しても、探す欄はそのまま（打っている途中で消えない）。
  //   一覧（カード）でも探す欄は出し、2文字以上入れると統合リードの表で探す（2026-12-04「リスト管理で企業検索」）
  const FIND_ICO = '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><circle cx="9" cy="9" r="6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M13.5 13.5 17 17" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  // 統合リードの表を、探す言葉つきで開く（カード一覧・メンバー別・ステージ別のどれからでも同じ）
  function openFind(v) {
    const m0 = mainList();
    if (!m0) { alert("まだ取り込んだリストがありません。右上の「リスト追加」から取り込んでください。"); return; }
    q = String(v || "").trim(); page = 0;
    cur = m0.list_key; mode = "list"; memberF = ""; fcol = ""; fval = ""; crF = ""; sfF = ""; srcF = ""; stgF = "";
    uniF = "1"; tierF = ""; hotF = ""; retMem = null; retStage = ""; stgHome = ""; memHome = null; grpF = ""; gwF = "";
    openList();
  }
  // 一覧・メンバー別・ステージ別のときに出す探す欄（表を開くと headActs に差し替わる）
  function headHomeFind() {
    const h = $("mcHeadList"); if (!h) return;
    h.hidden = false;
    if (h.dataset.k !== "__find__") {
      h.dataset.k = "__find__";
      h.innerHTML = `<label class="mt-find bl-hfind">${FIND_ICO}<input type="search" data-hq placeholder="会社名・名前・電話番号で探す" value="${esc(q)}" autocomplete="off"></label>`;
      let tm = null; const qi = h.querySelector("[data-hq]");
      const run = () => {
        const v = qi.value.trim();
        if (v.length < 2) { if (!v) q = ""; return; }   // 1文字ではまだ探さない（誤って表が開かないように）
        openFind(v);
      };
      qi.addEventListener("input", () => { clearTimeout(tm); tm = setTimeout(run, 400); });
      qi.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { clearTimeout(tm); run(); } });
    } else {
      const qi = h.querySelector("[data-hq]");
      if (qi && document.activeElement !== qi) qi.value = q;
    }
  }
  function headActs(l, csvQ) {
    const h = $("mcHeadList"); if (!h) return;
    if (!l) { headHomeFind(); return; }
    h.hidden = false;
    if (h.dataset.k !== l.list_key) {
      h.dataset.k = l.list_key;
      h.innerHTML = `<label class="mt-find bl-hfind">${FIND_ICO}<input type="search" data-hq placeholder="会社名・名前・電話番号で探す" value="${esc(q)}"></label>
        <a class="mt-btn ghost" href="https://mochica.balescloud.jp/app/lead-list" target="_blank" rel="noopener">取り込み直す ↗</a><a class="mt-btn ghost" data-hcsv href="#">CSV</a><button type="button" class="mt-btn" data-sf></button>`;
      let tm = null; const qi = h.querySelector("[data-hq]");
      qi.addEventListener("input", () => { clearTimeout(tm); tm = setTimeout(() => { q = qi.value.trim(); page = 0; detail(); }, 400); });
      h.querySelector("[data-sf]").addEventListener("click", async (e) => { const b = e.currentTarget; b.disabled = true; b.textContent = "結びつけています…";
        try { await api(`/api/mochica/bales/lists/${encodeURIComponent(cur)}/sf-link`, { method: "POST" }); sfPoll(cur); } catch (er) { b.disabled = false; b.textContent = "SF と結び直す"; alert("始められませんでした：" + er.message); } });
    }
    h.querySelector("[data-hcsv]").setAttribute("href", `/api/mochica/bales/lists/${encodeURIComponent(l.list_key)}/csv?${csvQ}`);
    const sb = h.querySelector("[data-sf]"); if (sb && !sb.disabled) sb.textContent = l.sf_info ? "SF と結び直す" : "SF と結びつける";
  }
  // 一覧へ戻る。ブラウザの「戻る」でも戻れるよう、リストを開くときに履歴を1つ足しておく（2026-11-22 田中さん「戻れるように」）
  function goHome(fromPop) { if (!fromPop && history.state && history.state.blList) { history.back(); return; }
    // ステージ別のメンバーの画面から表を開いていたら、そこへ戻る
    uniF = ""; tierF = ""; grpF = ""; gwF = ""; cfF = {}; srtF = null;
    if (mode === "list" && retMv) { mode = "mview"; mvHome = retMv; retMv = null; hotF = ""; memberF = ""; fcol = ""; fval = ""; q = ""; crF = ""; sfF = ""; srcF = ""; stgF = ""; page = 0; draw(); window.scrollTo(0, 0); return; }
    if (mode === "list" && retMem) { mode = "member"; memHome = retMem; retMem = null; hotF = ""; memberF = ""; fcol = ""; fval = ""; q = ""; crF = ""; sfF = ""; srcF = ""; stgF = ""; page = 0; draw(); window.scrollTo(0, 0); return; }
    if (mode === "list" && retStage) { mode = "stage"; stgHome = retStage; retStage = ""; hotF = ""; memberF = ""; fcol = ""; fval = ""; q = ""; crF = ""; sfF = ""; srcF = ""; stgF = ""; page = 0; draw(); window.scrollTo(0, 0); return; }
    stgHome = ""; retStage = ""; memHome = null; retMem = null; mvHome = null; retMv = null; hotF = ""; mode = "home"; memberF = ""; fcol = ""; fval = ""; q = ""; crF = ""; sfF = ""; srcF = ""; stgF = ""; page = 0; draw(); window.scrollTo(0, 0); }
  function openList() { selRows.clear(); cfF = {}; srtF = null; try { history.pushState({ blList: 1 }, "", location.href); } catch {} draw(); window.scrollTo(0, 0); }
  window.addEventListener("popstate", () => { if (mode === "list" || mode === "stage" || mode === "member" || mode === "mview") goHome(true); });
  function draw() {
    const root = $("mcBalesView"); if (!root) return;
    used.clear(); used.add("/api/mochica/bales/lists"); used.add("/api/mochica/bales/feeds");
    if (mode === "list" && cur && (lists.some((l) => l.list_key === cur) || feeds.some((f) => f.feed === cur))) {
      root.innerHTML = `<div class="bl-one"><div class="bl-main" id="blMain"><button type="button" class="bl-back" data-home>‹ リスト管理に戻る</button><div class="mc-note">読み込んでいます…</div></div></div>`;
      root.querySelector("[data-home]").addEventListener("click", () => goHome());
      if (feeds.some((f) => f.feed === cur)) feedDetail(); else detail();
      return;
    }
    if (mode === "stage" && stgHome) return stageView(root);
    if (mode === "member" && memHome) return memberView(root);
    if (mode === "mview" && mvHome) return mvView(root);
    home(root);
  }
  // ---- グループの段（2026-11-30 福井さん「切り口で作ったリストを保存して段のタブに出す。そのまとまりをグループとし、グループごとに割り振る」） ----
  //   グループ＝切り口タブで名前を付けて保存した条件（mc_cut_saved）。会社を写して持たず、開くたびに条件で数え直す（server/mccuts.js groupStats）。
  //   カードを押すと切り口タブでその条件を開き、「割り振る」はインサイドに配る窓（public/mcflow.js）をグループの条件で開く（管理者だけ）
  let grpFresh = false;
  const GIVE_ICO = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19.5c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><path d="M16 9.5h5M18.5 7v5"/></svg>';
  //   今日かけるリストに入れる（2026-12-01 福井さん「特定のリード（グループ）を指定して、今日かけるリストに配る」）：カレンダーに矢印の印
  const TODAY_ICO = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="3.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/><path d="M9 15.2h6M13 13l2.2 2.2L13 17.4"/></svg>';
  async function grpDraw(root) {
    const box = root.querySelector("[data-grps]"); if (!box) return;
    //   グループを今日かけるリストに入れている様子は別に読む（読めなくてもグループのカードは出す）
    const fresh = grpFresh;
    const pushP = api(`/api/mccall/flow/push${fresh ? "?fresh=1" : ""}`).catch(() => ({ items: [] }));
    let d; try { d = await api(`/api/mccall/cuts/groups${grpFresh ? "?fresh=1" : ""}`); grpFresh = false; }
    catch (e) { if (box.isConnected) box.innerHTML = `<div class="mc-note">グループを数えられませんでした：${esc(e.message)}　少し待ってから、ページを読み直してください。</div>`; return; }
    const pushes = (await pushP).items || [];
    if (!box.isConnected) return;
    //   グループごとに、止めていないもの（無ければ、ここ14日に止めた・かけ終わったいちばん新しいもの）
    const pushOf = (g) => pushes.find((p) => p.group_id === g.id && !p.stop_at) || pushes.find((p) => p.group_id === g.id) || null;
    const pushTxt = (p) => !p ? "" : !p.stop_at
      ? `<div class="bl-grp-push"><span>${TODAY_ICO}かけるリストで優先中（${esc(dt(p.at))} から）：残り <b>${Number(p.left || 0).toLocaleString()}</b>件／${Number(p.n || 0).toLocaleString()}件</span>
          ${(p.per || []).length ? `<span class="bl-grp-who">${p.per.map((o) => `<span>${esc(o.member)} <em>${Number(o.left).toLocaleString()}</em></span>`).join("")}</span>` : ""}
          ${d.admin ? `<button type="button" class="bl-lc-sub stop" data-pushstop="${p.id}" title="次の作り直しからグループを先に入れません。かけるリストを作ってある人は、いつもの選び方で作り直します（配った会社の担当はそのまま）">止める</button>` : ""}</div>`
      : `<small>かけるリストへの優先：${p.stop_by === "かけ終わり" ? "かけ終わりました" : "止めました"}（${esc(dt(p.stop_at))}）</small>`;
    const toCuts = (filters) => { if (window.mcCuts && window.mcCuts.use) window.mcCuts.use(filters); homeTab = "cuts"; try { localStorage.setItem("kb_bales_tab", homeTab); } catch {} home(root); window.scrollTo(0, 0); };
    const lastTxt = (x) => !x ? "" : `<small>前回の割り振り：${esc(dt(x.at))}・${Number(x.n || 0).toLocaleString()}件${x.by_user ? `（${esc(String(x.by_user).split("@")[0])}）` : ""}${x.undone_at ? "・取り消した" : ""}</small>`;
    const card = (g) => `<div class="bl-lc grp" role="button" tabindex="0" data-grp="${g.id}" title="押すと、このグループの条件で「リストを選ぶ」を開きます"><b>${esc(g.name)}</b>
      ${g.err ? `<small class="bl-grp-err">${esc(g.err)}</small>` : `<span class="n">${Number(g.n || 0).toLocaleString()}<small>件</small></span>${rate3(g.apo, g.called, g.conn)}
      <small>配れる会社（リスト管理の行あり）${Number(g.bales || 0).toLocaleString()}件：担当なし <b class="bl-grp-free">${Number(g.free || 0).toLocaleString()}</b>件・担当あり ${Number((g.bales || 0) - (g.free || 0)).toLocaleString()}件</small>
      ${(g.owners || []).length ? `<span class="bl-grp-who bl-hov">${g.owners.map((o) => `<span>${esc(o.who)} <em>${Number(o.n).toLocaleString()}</em></span>`).join("")}</span>` : ""}`}
      ${pushTxt(pushOf(g))}${lastTxt(g.last)}<small>${esc(String(g.by_user || "").split("@")[0])} が ${esc(dt(g.created_at))} に作成</small>
      <span class="bl-grp-acts"><button type="button" class="bl-lc-sub" data-grpgo="${g.id}">条件を見る</button>${g.err ? "" : `<button type="button" class="bl-lc-sub" data-grpmem="${g.id}" title="このグループの会社を、担当のメンバーごとに分けて見ます">メンバーごとに見る</button>`}${d.admin ? `<button type="button" class="bl-lc-sub give" data-grpgive="${g.id}" ${g.free ? "" : "disabled"} title="${g.free ? "このグループの担当のいない会社を、インサイドに配ります（配る前に下見を出します）" : "担当のいない会社がありません"}">${GIVE_ICO}割り振る</button>` : ""}${d.admin ? (() => {
        //   いま入れているグループも押せる（2026-12-02 福井さん「上書きする形ですべて配って」：入れ直すと前の分を止めて置きかえる）
        const live = pushes.some((p) => p.group_id === g.id && !p.stop_at), can = !g.err && g.bales;
        return `<button type="button" class="bl-lc-sub today" data-grppush="${g.id}" ${can ? "" : "disabled"} title="${!g.bales ? "リスト管理の行がある会社がありません" : live ? "入れ直します（いまの分を止めて、グループの会社を全部、かけるリストに上書きで入れ直します。入れる前に下見を出します）" : "このグループの会社を全部、選んだ人のかけるリストに上書きで入れます（かけ終わるまで毎朝。入れる前に下見を出します）"}">${TODAY_ICO}${live ? "入れ直す" : "今日に入れる"}</button>`; })() : ""}</span></div>`;
    const make = `<button type="button" class="bl-lc grp make" data-grpmake><b>${PLUS}グループを作る</b><small>「リストを選ぶ」で条件を選び、名前を付けて「グループにする」を押すと、ここに並びます${d.admin ? "" : "（作るのは管理者だけ）"}</small></button>`;
    box.innerHTML = (d.items || []).map(card).join("") + make;
    const byId = (id) => (d.items || []).find((g) => String(g.id) === String(id));
    box.querySelectorAll("[data-grp]").forEach((el) => { const go = () => { const g = byId(el.dataset.grp); if (g) toCuts(g.filters); };
      el.addEventListener("click", (e) => { if (e.target.closest("[data-grpgive],[data-grppush],[data-pushstop],[data-grpmem]")) return; go(); }); el.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === el) go(); }); });
    box.querySelectorAll("[data-grpgive]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); if (!window.mcFlow) { alert("配る画面を読み込めませんでした。ページを読み直してください。"); return; }
      window.mcFlow.assign({ group: Number(b.dataset.grpgive) }, () => { grpFresh = true; if (root.isConnected && homeTab !== "cuts") grpDraw(root); }); }));
    box.querySelectorAll("[data-grppush]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); if (!window.mcFlow || !window.mcFlow.push) { alert("入れる画面を読み込めませんでした。ページを読み直してください。"); return; }
      window.mcFlow.push(Number(b.dataset.grppush), () => { grpFresh = true; if (root.isConnected && homeTab !== "cuts") grpDraw(root); }); }));
    box.querySelectorAll("[data-pushstop]").forEach((b) => b.addEventListener("click", async (e) => { e.stopPropagation();
      const p = pushes.find((x) => String(x.id) === b.dataset.pushstop);
      if (!confirm(`グループ「${p ? p.name : ""}」をかけるリストの先頭に入れるのをやめますか？\nかけるリストを作ってある人は、いつもの選び方で作り直します（もうかけた会社は残ります）。配った会社の担当はそのままです。`)) return;
      b.disabled = true;
      try { await api("/api/mccall/flow/push/stop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: Number(b.dataset.pushstop) }) }); grpFresh = true; if (root.isConnected && homeTab !== "cuts") grpDraw(root); }
      catch (er) { b.disabled = false; alert("止められませんでした：" + er.message); } }));
    //   メンバーごとに見る（ナーチャリングと同じ画面。2026-12-01 福井さん）
    box.querySelectorAll("[data-grpmem]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); const g = byId(b.dataset.grpmem); if (!g) return;
      mode = "mview"; mvHome = { kind: "grp", key: g.id, name: g.name }; openList(); }));
    box.querySelector("[data-grpmake]")?.addEventListener("click", () => { homeTab = "cuts"; try { localStorage.setItem("kb_bales_tab", homeTab); } catch {} home(root); window.scrollTo(0, 0); });
  }
  async function home(root) {
    headActs(null);
    const run = lists.filter((l) => l.status === "running");
    const m0 = mainList(); const oc = ownerCol(m0);
    const hotTxt = (l) => { const h = l.hot_n || {}; return (h.hot || h.warm) ? `<span class="bl-lc-hot"><i class="hot"></i>ホット ${Number(h.hot || 0).toLocaleString()}<i class="warm"></i>ウォーム ${Number(h.warm || 0).toLocaleString()}</span>` : ""; };
    // タブは3つ（2026-12-25 福井さん「やりたいことが同じものは統合したい」）：今どうなっているか＝全体像／条件で絞って配る＝リストを選ぶ／かけた結果はどうだったか＝分析。
    //   前の「かけ先分析・施策分析・コール分析・リスト分析」は、「分析」の中で問いごとに切り替える（中身は前と同じ）
    const isAna = ANA_TABS.some((x) => x.k === homeTab);
    const tabs = `<div class="bl-tabs" role="tablist"><button type="button" role="tab" data-tab="tiers" aria-selected="${homeTab === "tiers"}" class="${homeTab === "tiers" ? "on" : ""}" title="かけるリストを中心に、リードの流れ・グループ・メンバー別をまとめて見ます">全体像</button><button type="button" role="tab" data-tab="cuts" aria-selected="${homeTab === "cuts"}" class="${homeTab === "cuts" ? "on" : ""}" title="業界・検討時期などの条件で会社を絞り、インサイドに配ったり、グループとして残したりします">リストを選ぶ</button><button type="button" role="tab" data-tab="${anaTab}" aria-selected="${isAna}" class="${isAna ? "on" : ""}" title="かけた結果を、今日の進み・施策・人・会社の属性ごとに見ます">分析</button></div>
      ${isAna ? `<div class="bl-subtabs" role="tablist" aria-label="分析で見ること">${ANA_TABS.map((x) => `<button type="button" role="tab" data-tab="${x.k}" aria-selected="${homeTab === x.k}" class="${homeTab === x.k ? "on" : ""}" title="${esc(x.tip)}"><b>${x.label}</b><small>${x.q}</small></button>`).join("")}</div>${homeTab === "ana" ? "" : '<div data-anabar></div>'}` : ""}`;
    // 生リードのカード（取り込み1回で1枚）。押すとそのリストの表。鉛筆でリードソース名を変えられる
    const rawCard = (l) => `<div class="bl-lc main raw" role="button" tabindex="0" data-l="${esc(l.list_key)}"><span class="bl-src">${esc(SRC_NAME[l.src] || "BALES")}</span><b>${esc(l.name || l.list_key)}</b><span class="n" data-raw-n="${esc(l.list_key)}">${Number(l.count || 0).toLocaleString()}<small>件</small></span>${l.dup_hidden ? `<small>重複 ${Number(l.dup_hidden).toLocaleString()}件をまとめた</small>` : ""}${l.user_hidden ? `<small title="SF の取引先に、商談名に「新規」が付いた受注処理完了の商談があるリード">MOCHICAユーザー ${Number(l.user_hidden).toLocaleString()}件を省いた</small>` : ""}${l.ng_hidden ? `<small>アプローチ禁止 ${Number(l.ng_hidden).toLocaleString()}件を省いた</small>` : ""}${l.out_hidden ? `<small title="従業員数99名以下">対象外 ${Number(l.out_hidden).toLocaleString()}件を省いた</small>` : ""}<span data-apo-l="${esc(l.list_key)}"></span>${l === m0 ? "" : hotTxt(l)}<span class="bl-lsrc"><span>リードソース：<em>${l.lead_source ? esc(l.lead_source) : "未設定"}</em></span><button type="button" data-lsrc="${esc(l.list_key)}" title="この取り込みのリードソース名を変える（自分のリードソースが無いリードに使います）">${PEN}</button></span><small data-lsrc-n="${esc(l.list_key)}"></small><small>${esc(dt(l.done_at || l.run_at))} に取り込み</small></div>`;
    //   番号・説明は無くてもよい（2026-12-09 福井さん「説明文が多い。文章じゃなく図で」：説明はカードの title と上の流れ図に寄せた）
    const tierH = (no, t, d) => `<div class="bl-tier-h">${no ? `<span class="no">${no}</span>` : ""}<h3>${t}</h3>${d ? `<small>${d}</small>` : ""}</div>`;
    // リードの流れ図（2026-12-09 福井さん「段で見るで見たいのは、かけるリストから」「文章じゃなく図で」）：
    //   生リード →（まとめる）→ 統合リード →（条件で外す）→ かけるリスト。件数は下の /tiers の答えで入れる。帯はかけるリストのステージの割合
    const FIG_AR = (lab, k) => `<div class="ar"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 12h14m-5-5 5 5-5 5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg><small>${lab}</small><small data-f="${k}"></small></div>`;
    const fig = m0 ? `<div class="bl-fig" aria-label="リードの流れ">
        <div class="st" title="取り込み（BALES・SF・CSV）の行をそのまま足した数"><small>生リード</small><b data-f="raw">…</b></div>${FIG_AR("まとめる", "merged")}
        <div class="st" title="会社名・電話の末尾10けたが同じものを1社1件にまとめた数"><small>統合リード</small><b data-f="uni">…</b></div>${FIG_AR("条件で外す", "out")}
        <div class="st hero" title="統合リードのうち、架けるリストの条件（かけてはいけない・今は外す・売れる形でない）に当たらない会社"><small>かけるリスト</small><b data-f="call">…</b><span class="bar" data-f="bar"></span><span class="lg" data-f="lg"></span></div></div>` : "";
    root.innerHTML = `<div class="bl-home">
      <div class="bl-home-h"><h2>リスト管理</h2><span class="bl-acts"><span data-fix4></span><button type="button" class="bl-add" data-newlead hidden title="会社を1社ずつ手で入れて、選んだ人のかけるリストに入れます（MOCHICALL の中だけ・SF には作りません。管理者だけ）">${PLUS}リードを作る</button><button type="button" class="bl-add" data-listopen hidden title="ふだんリスト管理を開けない人（インターン生など）に、自分が担当の会社だけを全件見せます（読むだけ。管理者だけ）">${PLUS}リストを見せる人</button><button type="button" class="bl-add" data-addlist>${PLUS}リスト追加</button></span></div>
      <div data-arules></div>
      ${tabs}
      ${homeTab === "cuts" ? '<div data-cuts><div class="mc-note">読み込んでいます…</div></div></div>' : homeTab === "ana" ? '<div data-tana><div class="mc-note">読み込んでいます…</div></div></div>' : homeTab === "lana" ? '<div data-lana><div class="mc-note">読み込んでいます…</div></div></div>' : homeTab === "cana" ? '<div data-cana><div class="mc-note">読み込んでいます…</div></div></div>' : homeTab === "meas" ? '<div data-meas><div class="mc-note">読み込んでいます…</div></div></div>' : `
      ${run.map((l) => `<div class="bl-run"><b>取り込み中</b><small>${esc(l.name)} ・ ${Number(l.got || 0).toLocaleString()}${l.total ? ` / ${Number(l.total).toLocaleString()}` : ""}件</small><div class="bl-bar"><i style="width:${l.total ? Math.min(100, Math.round(l.got / l.total * 100)) : 30}%"></i></div></div>`).join("")}
      ${fig}
      ${tierH(1, "かけるリスト", "")}
      <div class="bl-lgrid bl-callg">${m0 ? '<div class="bl-lc uni call" role="button" tabindex="0" data-ucall title="統合リードのうち、架けるリストの条件（かけてはいけない・今は外す・売れる形でない。上の「条件を直す」で選ぶ）に当たらない会社。流れの段2「架けるリスト」と同じ数"><b>かけるリスト</b><span class="n" data-c="total">…<small>件</small></span><span data-ca="total"></span><small data-c-at></small><button type="button" class="bl-lc-sub" data-mv="call" title="かけるリストを、所有者のメンバーごとに分けて見ます">メンバーごとに見る</button></div>' : ""}
        ${m0 ? TIER_STG.map(([k, l, d]) => `<div class="bl-lc stg ${k}" role="button" tabindex="0" data-tstg="${k}" title="${esc(d)}"><b>${l}</b><span class="n" data-t="s_${k}">…<small>件</small></span><span data-ta="s_${k}"></span><small data-tu="s_${k}"></small>${k !== "other" ? `<button type="button" class="bl-lc-sub" data-stg="${k}" title="主のリスト（${esc(m0.name || "")}）の${l}を、メンバーごとに分けて見ます">メンバーごとに見る</button>` : ""}</div>`).join("") : ""}</div>
      <p class="bl-tsum" data-tsum="s" hidden></p>
      ${tierH(2, "グループ", "")}
      <div class="bl-lgrid" data-grps><div class="mc-note">読み込んでいます…</div></div>
      <div class="bl-home-h sub"><h3>メンバー別</h3><span class="bl-acts"><button type="button" class="bl-add" data-prio title="今日かける200件の枠の割合と、BALES からの引き継ぎで渡す順（直せるのは管理者だけ）">${PRIO_ICO}優先順位</button><button type="button" class="bl-add" data-blindppl title="架電画面で、ほかの人の過去の架電履歴を伏せる人を選びます（kincall の「履歴を見せないリスト」と同じ見え方。変えられるのは管理者だけ）">${EYE_OFF_ICO}履歴を伏せる人</button><button type="button" class="bl-add bl-ready" data-ready hidden title="インサイドの「かける」の状態と、名簿のメールの登録（管理者だけ）">${READY_ICO}かけるの状態<span data-ready-b></span></button><button type="button" class="bl-add seize" data-seize-all hidden title="メンバー別の全員の、持ちのうちアポ済み・お断り・SF の状態の会社（お断り・SF でアーカイブ／リサイクル）の担当を外して未割り振りに戻します。外す前に下見を出します（管理者だけ）">${SEIZE_ICO}没収（全員）</button><button type="button" class="bl-add seize" data-sweep-all hidden title="メンバー別の全員の、かけるリストのうち、ナーチャリング・追いかけ以外の会社（かけられる会社も含む）の担当を外して未割り振りに戻します。アポを取った会社・今日かけた会社は残します。外す前に下見を出し、あとから戻せます（管理者だけ）">${SEIZE_ICO}全部抜く（全員）</button><button type="button" class="bl-add seize" data-must-all hidden title="メンバー別の全員の持ちのうち、必須の証拠（新卒媒体の掲載・従業員100名以上・直近30日にコールで断られていない）がそろわない会社の担当を外して未割り振りに戻します（2026-12-11）。アポ・今日かけた・追いかけ・ナーチャリングは残します。外す前に下見を出し、あとから戻せます。抜いたあとは「全員のかけるリストをそろえる」で配り直します（管理者だけ）">${SEIZE_ICO}条件外を抜く（全員）</button><button type="button" class="bl-add" data-deal-pick hidden title="未割り振りの架けるリストの会社を、選んだメンバーに同じ件数ずつ配ります（アポ確率の高い順に折り返し・同じくらいなら接続率の高い順）。直近にかけた会社は配りません。配ったあとかけるリストを作り直します（管理者だけ）">${ASG_ICO}メンバーを選んで配る</button></span></div>
      <div class="bl-lgrid" data-mems>${oc ? '<div class="mc-note">読み込んでいます…</div>' : '<div class="mc-note">リストに「所有者」の列が無いので、メンバー別に分けられません。</div>'}</div>
      <details class="bl-more" data-more${moreOpen() ? " open" : ""}><summary>取り込み・統合リード・リード温度を見る</summary>
      ${tierH("", "生リード", "")}
      <div class="bl-lgrid" data-rawg>${lists.filter((l) => l.status !== "running").map(rawCard).join("") || '<div class="bl-empty">まだ取り込んだリストがありません。右上の「リスト追加」から、Bales のリストを取り込んでください。</div>'}</div>
      ${tierH("", "統合リード", "")}
      <div class="bl-lgrid" data-unig>${m0 ? '<button type="button" class="bl-lc uni" data-uni title="生リードを会社名・電話の末尾10けたで1件にまとめたもの"><b>統合リード</b><span class="n" data-t="total">…<small>件</small></span><span data-ta="total"></span><small data-t-sub></small><small data-t-hid></small></button>' : ""}</div>
      <div data-cimp hidden></div>
      <div data-srcs hidden></div>
      ${tierH("", "リード温度", "")}
      <div class="bl-lgrid">${m0 ? HOTS.map(([k, l, d]) => `<div class="bl-lc hotc ${k}" role="button" tabindex="0" data-thot="${k}" title="${esc(d)}"><b><i class="bl-hdot ${k}"></i>${l}</b><span class="n" data-t="h_${k}">…<small>件</small></span><span data-ta="h_${k}"></span><small data-tu="h_${k}"></small>${k === "cold" ? "<small data-t-yet></small>" : ""}<button type="button" class="bl-lc-sub" data-mv="hot" data-mvk="${k}" title="${l}を、所有者のメンバーごとに分けて見ます">メンバーごとに見る</button></div>`).join("") : ""}</div>
      <p class="bl-tsum" data-tsum="h" hidden></p></details>
      ${SHOW_FEEDS && feeds.length ? `<div class="bl-home-h sub"><h3>見張り（架電の記録）</h3></div><div class="bl-lgrid">${feeds.map((f) => `<button type="button" class="bl-lc" data-l="${esc(f.feed)}"><b>${esc(f.name || f.feed)}</b><span class="n">${Number(f.total || 0).toLocaleString()}<small>件</small></span><small>${f.last_sync ? `${esc(dt(f.last_sync))} に読んだ（新しい ${f.last_new || 0}件）` : "まだ読んでいません"}</small></button>`).join("")}</div>` : ""}
      ${lists.length ? "" : diagHtml()}</div>`}`;
    readyWire(root); prioWire(root); blindWire(root);
    // 畳んだ欄（取り込み・統合リード・温度）を開いたかを、このブラウザに覚える（2026-12-09 必須でないものは隠す）
    root.querySelector("[data-more]")?.addEventListener("toggle", (e) => { try { localStorage.setItem("kb_bales_more", e.target.open ? "1" : "0"); } catch {} });
    // 「リードを作る」（2026-12-08 福井さん）：管理者だけに出す（作る API は管理者だけ。押せないボタンを見せない）
    { const nl = root.querySelector("[data-newlead]");
      if (nl) (seizeAdmin == null ? api("/api/mccall/callsplit").then((x) => { seizeAdmin = !!x.admin; }).catch(() => {}) : Promise.resolve()).then(() => {
        if (!seizeAdmin || !nl.isConnected) return; nl.hidden = false; nl.onclick = () => newLeadSheet(() => { if (mode === "home") load(); });
        // 「リストを見せる人」（2026-12-09 福井さん）：インターン生などに自分の担当の会社を見せるかを決める窓（中身は public/mcmylist.js）
        const lo = root.querySelector("[data-listopen]"); if (lo && window.mcMyList) { lo.hidden = false; lo.onclick = () => window.mcMyList.sheet(); } }); }
    // 配るリストの条件（2026-12-09 福井さん「常に明示的に大き目で」）：どのタブでも見えるよう、タブの上に出す（中身は public/mcflow.js rules）
    if (window.mcFlow && window.mcFlow.rules) window.mcFlow.rules(root.querySelector("[data-arules]"));
    // 「CSV でまとめて直す」「リストの整理」（管理者だけ。2026-12-01 第4段。中身は public/mcfix.js）
    if (window.mcFix) window.mcFix.wireHome(root.querySelector("[data-fix4]"));
    root.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => { homeTab = b.dataset.tab; if (ANA_TABS.some((x) => x.k === homeTab)) anaTab = homeTab; try { localStorage.setItem("kb_bales_tab", homeTab); localStorage.setItem("kb_bales_ana", anaTab); } catch {} home(root); }));
    root.querySelectorAll("[data-l]").forEach((b) => { const go = () => { cur = b.dataset.l; mode = "list"; memberF = ""; q = ""; fcol = ""; fval = ""; crF = ""; sfF = ""; srcF = ""; stgF = ""; uniF = ""; tierF = ""; page = 0; openList(); };
      b.addEventListener("click", (e) => { if (e.target.closest("[data-lsrc]")) return; go(); }); b.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === b) go(); }); });
    // リードソース名を変える（その取り込みのリードで、自分のリードソースが無いものに使う。MQL のリード元の判定にも使う）
    root.querySelectorAll("[data-lsrc]").forEach((b) => b.addEventListener("click", async (e) => { e.stopPropagation(); const l = lists.find((x) => x.list_key === b.dataset.lsrc); if (!l) return;
      const v = prompt(`「${l.name || l.list_key}」のリードソース名\n（このリストのリードで、リードソースが入っていないものに使います。空にすると外します）`, l.lead_source || ""); if (v == null) return;
      try { const r = await api(`/api/mochica/bales/lists/${encodeURIComponent(l.list_key)}/lead-source`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: v }) }); l.lead_source = r.lead_source || null; home(root); }
      catch (er) { alert("保存できませんでした：" + er.message + "\nもう一度押してください。"); } }));
    root.querySelector("[data-addlist]").addEventListener("click", () => {
      const panel = sheet(`<h3 class="bl-sh-t">リストを追加する</h3>
      <form data-csv-form>
        <h4>BALES標準CSVから追加</h4>
        <p><label>CSVファイル <input required type="file" accept=".csv,text/csv" name="csv"></label></p>
        <p><label>リスト名 <input required maxlength="120" name="listName"></label></p>
        <button type="submit" class="mt-btn">CSVを取り込む</button>
        <p class="mc-note" role="status"></p>
      </form>
      <h4>Salesforceから追加</h4>
      <p class="mc-note">接続先のSFリードを全件照合し、未登録のリードを追加します。</p>
      <button type="button" class="mt-btn" data-sf-import>SFの未登録リードを取り込む</button>
      <p class="mc-note" role="status" data-sf-result></p>
      <h4>Balesの画面から追加</h4>
      <p class="mc-note" style="line-height:1.8">1. Bales の<a href="https://mochica.balescloud.jp/app/lead-list" target="_blank" rel="noopener">リード一覧</a>を開き、取り込みたいリスト（絞り込み）にします。<br>2. 右下の「kinbot に取り込む」→「全部取り込む」を押します。<br>3. 取り込みが終わると、この画面にカードが増えます。</p>
      <p class="mc-note">拡張機能 kinbot-ext（2.2.3 以上）が要ります。</p>`);
      const sfButton = panel.querySelector("[data-sf-import]");
      sfButton.onclick = async () => {
        sfButton.disabled = true;
        const result = panel.querySelector("[data-sf-result]");
        result.textContent = "Salesforceのリードを照合中…";
        try {
          const { checked, count } = await api("/api/mochica/bales/lists/from-sf", { method: "POST" });
          result.textContent = checked.toLocaleString() + "件を照合し、未登録の" + count.toLocaleString() + "件を追加しました。";
          await load();
        } catch (error) { result.textContent = "取り込めませんでした：" + error.message; }
        finally { sfButton.disabled = false; }
      };
      const form = panel.querySelector("form");
      const { csv, listName } = form.elements;
      const status = form.querySelector("[role=status]");
      csv.onchange = () => { listName.value = (csv.files[0]?.name || "").replace(/\.csv$/i, "").slice(0,120); };
      form.onsubmit = async (event) => {
        event.preventDefault();
        const button = form.querySelector("button");
        if (button.disabled) return;
        button.disabled = true;
        status.textContent = "取り込み中…";
        try {
          const result = await api("/api/mochica/bales/lists/csv?name=" + encodeURIComponent(listName.value.trim()), {
            method: "POST", headers: { "Content-Type": "text/csv" }, body: csv.files[0]
          });
          status.textContent = result.count.toLocaleString() + "件を取り込みました。";
          await load();
        } catch (error) { status.textContent = "取り込めませんでした：" + error.message; }
        finally { button.disabled = false; }
      };
    });
    if (homeTab === "cuts") { const el = root.querySelector("[data-cuts]"); if (window.mcCuts && el) window.mcCuts.render(el); else if (el) el.innerHTML = '<div class="mc-note">切り口の画面を読み込めませんでした。ページを読み直してください。</div>'; return; }
    if (homeTab === "ana") { const el = root.querySelector("[data-tana]"); if (window.mcTodayAna && el) window.mcTodayAna.render(el); else if (el) el.innerHTML = '<div class="mc-note">かけ先分析の画面を読み込めませんでした。ページを読み直してください。</div>'; return; }
    // 施策・人・会社の属性は、上に置いた期間とグループの欄を一緒に使う（2026-12-25 福井さん・中身は public/mcanabar.js）。「今日の進み」は1日ごとの画面なので使わない
    const SHARED = { meas: () => window.mcMeasAna, cana: () => window.mcCallStats, lana: () => window.mcListAna }[homeTab];
    if (SHARED) { const body = root.querySelector(`[data-${homeTab}]`);
      if (!window.mcAnaBar) { body.innerHTML = '<div class="mc-note">期間の欄を読み込めませんでした。ページを読み直してください。</div>'; return; }
      window.mcAnaBar.render(root.querySelector("[data-anabar]"), { tab: homeTab, onChange: () => { const m = SHARED(); if (m && body.isConnected) m.render(body); }, toMeas: () => root.querySelector('.bl-subtabs [data-tab="meas"]').click() }); }
    // リスト分析（2026-12-09 福井さん「担当接続の差の中身」「リスト要因」・中身は public/mclistana.js）
    // コール分析（2026-12-18 餌取さん。一度リスト分析の下に出したが「コール分析というタブを新たに作って、そのタブの中に移して」で別のタブにした。中身は public/mccallstats.js）
    if (homeTab === "cana") { const el = root.querySelector("[data-cana]"); if (window.mcCallStats && el) window.mcCallStats.render(el); else if (el) el.innerHTML = '<div class="mc-note">コール分析の画面を読み込めませんでした。ページを読み直してください。</div>'; return; }
    // 施策分析（2026-12-21 福井さん「今かけさせている／いないリストを整理して、ほかと比べた数字の変化を見えるように」・中身は public/mcmeasana.js）
    if (homeTab === "meas") { const el = root.querySelector("[data-meas]"); if (window.mcMeasAna && el) window.mcMeasAna.render(el); else if (el) el.innerHTML = '<div class="mc-note">施策分析の画面を読み込めませんでした。ページを読み直してください。</div>'; return; }
    if (homeTab === "lana") { const el = root.querySelector("[data-lana]"); if (window.mcListAna && el) window.mcListAna.render(el); else if (el) el.innerHTML = '<div class="mc-note">リスト分析の画面を読み込めませんでした。ページを読み直してください。</div>'; return; }
    // 統合リード・温度・ステージの件数（5段）。押すと、その条件の統合リードの表
    const openUni = (o) => { if (!m0) return; cur = m0.list_key; mode = "list"; memberF = ""; fcol = ""; fval = ""; q = ""; crF = ""; sfF = ""; srcF = ""; stgF = ""; uniF = o.uni || "1"; tierF = o.tier || ""; hotF = o.hot || ""; page = 0; openList(); };
    // かけられるリストのうち MOCHICALL に無い行を入れる（2026-11-30 福井さん「約3万件を MOCHICALL に入れて」）。管理者だけに出す（ほかの人は 403 で出さない）
    async function cimpDraw(box) {
      if (!box || !box.isConnected) return;
      let d; try { d = await api("/api/mccall/callable-import"); } catch { box.hidden = true; return; }
      const nf = (v) => Number(v || 0).toLocaleString();
      const res = (x, t) => !x ? "" : `<small>${esc(t)}：${esc(x.phase || "")}・入れた ${nf(x.added)}件・すでに MOCHICALL にある（同じ会社）${nf(x.dup)}件・アプローチ禁止 ${nf(x.banned)}件${x.total ? `（対象 ${nf(x.total)}件）` : ""}${x.error ? `・${esc(x.error)}` : ""}</small>`;
      const c = d.cur, sk = d.skipped || {};
      box.hidden = false;
      box.innerHTML = d.running
        ? `<div class="bl-run"><b>架けるリストを MOCHICALL に入れています</b>${res(c, "いま")}<div class="bl-bar"><i style="width:${c && c.total ? Math.min(100, Math.round(c.done / c.total * 100)) : 10}%"></i></div><span><button type="button" class="bl-duplk" data-cimpstop>途中で止める</button></span></div>`
        : `<div class="bl-run"><b>架けるリストのうち MOCHICALL に入っていない ${nf(d.n)}件</b><small>${(d.missing || []).map((x) => `${esc(x.name || x.list_key)} ${nf(x.n)}件`).join("・") || "すべて入っています"}</small><small>入れ先は元のリストごとの保管のリスト（だれの「かける」にも出ません）。同じ会社がもう MOCHICALL にあるもの・アプローチ禁止は入れません${sk.dup || sk.ban ? `（これまでに外した分：同じ会社が入っている ${nf(sk.dup)}件・アプローチ禁止 ${nf((sk.ban || 0) + (sk.junk || 0))}件）` : ""}。</small>${res(d.last, "前回")}${d.n ? '<span><button type="button" class="bl-duplk" data-cimpgo>MOCHICALL に入れる</button></span>' : ""}</div>`;
      box.querySelector("[data-cimpgo]")?.addEventListener("click", async (e) => {
        if (!confirm(`架けるリストのうち MOCHICALL に無い ${nf(d.n)}件を、MOCHICALL の保管のリストに入れます。
（SF には書きません。数万件だと数十分かかります）`)) return;
        e.currentTarget.disabled = true;
        try { await api("/api/mccall/callable-import", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); } catch (er) { alert("始められませんでした：" + er.message); }
        cimpDraw(box);
      });
      box.querySelector("[data-cimpstop]")?.addEventListener("click", async (e) => { e.currentTarget.disabled = true; try { await api("/api/mccall/callable-import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ stop: true }) }); } catch {} });
      if (d.running) setTimeout(() => cimpDraw(box), 4000);
    }
    let callOk = false;   // 架けるリストを数えられたか（数えられないときは、温度・ステージを統合リードで出して、押した表も統合リードにする）
    //   かけるリストの外で数えたステージ（2026-12-09 福井さん「リサイクル0件はおかしい」）：
    //   架けるリストの条件「アーカイブ・リサイクル」（server/mcicp.js の arch）で外すので、かけるリストの中では必ず0件になる。
    //   かけるリストの中が0件で統合リードにはあるステージは、統合リードの数を出し「かけるリストの外」と印を付ける。押した表も統合リードで開く
    const outStg = new Set();
    //   架けるリスト・温度のカードは中に「メンバーごとに見る」のボタンがあるので、カードは div にして、ボタンを押したときはカードの動きを止める
    const cardGo = (el, fn) => { if (!el) return; el.addEventListener("click", (e) => { if (e.target.closest("[data-mv]")) return; fn(); }); el.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === el) fn(); }); };
    cardGo(root.querySelector("[data-ucall]"), () => openUni({ uni: "mql" }));
    if (m0) cimpDraw(root.querySelector("[data-cimp]"));
    root.querySelector("[data-uni]")?.addEventListener("click", () => openUni({}));
    root.querySelectorAll("[data-thot]").forEach((b) => cardGo(b, () => openUni({ hot: b.dataset.thot, uni: callOk ? "mql" : "1" })));
    //   メンバーごとに見る（ナーチャリングと同じ画面。2026-12-01 福井さん）。温度は、カードの数と同じ集まり（架けるリストを数えられないときは統合リード）で分ける
    root.querySelectorAll("[data-mv]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); if (!m0) return;
      mode = "mview"; mvHome = b.dataset.mv === "hot" ? { kind: "hot", key: b.dataset.mvk, call: callOk } : { kind: "call", key: "", call: true }; openList(); }));
    root.querySelectorAll("[data-tstg]").forEach((b) => { b.addEventListener("click", (e) => { if (e.target.closest("[data-stg]")) return; openUni({ tier: b.dataset.tstg, uni: callOk && !outStg.has(b.dataset.tstg) ? "mql" : "1" }); }); b.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === b) openUni({ tier: b.dataset.tstg, uni: callOk && !outStg.has(b.dataset.tstg) ? "mql" : "1" }); }); });
    if (m0) api("/api/mochica/bales/tiers").then((t) => { if (!root.isConnected) return;
      const put = (k) => { const en = root.querySelector(`[data-t="${k}"]`); if (en) en.innerHTML = `${Number(t[k] || 0).toLocaleString()}<small>件</small>`; const ea = root.querySelector(`[data-ta="${k}"]`); const p = k === "total" ? "" : k + "_"; if (ea) ea.innerHTML = rate3(t[`${p}apo`], t[`${p}called`], t[`${p}conn`]); };
      const ks = [...HOTS.map(([k]) => `h_${k}`), ...TIER_STG.map(([k]) => `s_${k}`)];
      put("total");
      // 温度・ステージは、架けるリストを分けた数（2026-11-30 福井さん「MQL・かけられる・ICP 適合をまとめて架けるリストに。段で見るの総合リードも架けるリストに」）。統合リード全体の数は小さく添える
      const c = t.mql; callOk = !!(c && c.total);
      const cn = root.querySelector('[data-c="total"]'); if (cn) cn.innerHTML = callOk ? `${Number(c.total).toLocaleString()}<small>件</small>` : "—";
      const ca = root.querySelector('[data-ca="total"]'); if (ca && callOk) ca.innerHTML = rate3(c.apo, c.called, c.conn);
      const cat = root.querySelector("[data-c-at]"); if (cat) cat.textContent = callOk ? `統合リードの ${(c.total / Math.max(1, Number(t.total || 0)) * 100).toFixed(1)}%${c.made_at ? `・${dt(c.made_at)} に流れで数えた` : ""}` : "流れの段をまだ数えていません（リード全体マップを開くと数えます）。温度・ステージは統合リードで出しています";
      outStg.clear();
      if (callOk) ks.forEach((k) => {
        const card = root.querySelector(`[data-t="${k}"]`)?.closest(".bl-lc");
        if (k.startsWith("s_") && !Number(c[k] || 0) && Number(t[k] || 0) > 0) {   // かけるリストの外（上の outStg の説明）
          outStg.add(k.slice(2)); put(k); card?.classList.add("out");
          const eu = root.querySelector(`[data-tu="${k}"]`); if (eu) { eu.className = "bl-out"; eu.textContent = "かけるリストの外"; }
          if (card) card.title = `${card.title}\n架けるリストの条件で外しているので、統合リード全体で数えています`; return; }
        const en = root.querySelector(`[data-t="${k}"]`); if (en) en.innerHTML = `${Number(c[k] || 0).toLocaleString()}<small>件</small>`;
        const ea = root.querySelector(`[data-ta="${k}"]`); if (ea) ea.innerHTML = rate3(c[`${k}_apo`], c[`${k}_called`], c[`${k}_conn`]);
        //   統合リード全体の数は文で並べず、カードの title に寄せる（2026-12-09「説明文が多い」）
        if (card) card.title = `${card.title ? card.title + "\n" : ""}統合リード全体では ${Number(t[k] || 0).toLocaleString()}件`; });
      else ks.forEach(put);
      // 流れ図の件数と、かけるリストのステージの帯
      { const f = (k) => root.querySelector(`[data-f="${k}"]`), nn = (v) => Number(v || 0).toLocaleString();
        const set = (k, h) => { const e = f(k); if (e) e.innerHTML = h; };
        set("raw", `${nn(t.raw)}<small>件</small>`); set("uni", `${nn(t.total)}<small>件</small>`); set("merged", Number(t.merged || 0) ? `−${nn(t.merged)}` : "");
        set("call", callOk ? `${nn(c.total)}<small>件</small>` : "—");
        set("out", callOk ? `−${nn(Math.max(0, Number(t.total || 0) - Number(c.total || 0)))}` : "");
        const parts = TIER_STG.map(([k, l]) => [k, l, callOk && !outStg.has(k) ? Number(c[`s_${k}`] || 0) : 0]).filter((x) => x[2] > 0), sum = parts.reduce((a, x) => a + x[2], 0);
        if (sum) { set("bar", parts.map(([k, l, n]) => `<i class="${k}" style="width:${(n / sum * 100).toFixed(2)}%" title="${l} ${nn(n)}件"></i>`).join(""));
          set("lg", parts.map(([k, l, n]) => `<span><i class="${k}"></i>${l} ${(n / sum * 100).toFixed(0)}%</span>`).join("")); }
        else f("bar")?.remove(); }
      const sub = root.querySelector("[data-t-sub]"); if (sub) sub.textContent = `生リード 合計 ${Number(t.raw || 0).toLocaleString()}件から ${Number(t.merged || 0).toLocaleString()}件をまとめた`;
      // DOC から MOCHICALL に入れたリード（2026-11-29 福井さん）：生リードに1リスト1枚。BALES の表を通らないので統合リードの合計には入れず、同じ会社の数を添える
      const rg = root.querySelector("[data-rawg]"); const dc = t.doc;
      if (rg && dc && dc.n) { rg.querySelector(".bl-empty")?.remove();
        rg.insertAdjacentHTML("beforeend", (dc.lists || []).map((l) => `<div class="bl-lc main raw doc" title="DOC（kincall）から MOCHICALL のリスト「${esc(l.name)}」に入れたリード。統合リードの合計には入っていません"><span class="bl-src">DOC</span><b>${esc(l.name)}${l.closed ? "（閉じたリスト）" : ""}</b><span class="n">${Number(l.n || 0).toLocaleString()}<small>件</small></span>${l.called != null ? rate3(l.apo, l.called, l.conn) : ""}${l.at ? `<small>${esc(dt(l.at))} に最後に入れた</small>` : ""}</div>`).join("")
          + `<div class="bl-lc raw doc"><span class="bl-src">DOC</span><b>DOC の合計</b><span class="n">${Number(dc.n).toLocaleString()}<small>件</small></span><small>うち統合リードと同じ会社 ${Number(dc.inUni || 0).toLocaleString()}件（会社名・電話の末尾10けた）</small></div>`); }
      const hid = root.querySelector("[data-t-hid]"); if (hid && t.hid) hid.textContent = `MOCHICAユーザー・アプローチ禁止・対象外 ${Number(t.hid).toLocaleString()}件を含む（ステージではアーカイブ）`;
      const yv = callOk ? t.mql.h_yet : t.h_yet; const yet = root.querySelector("[data-t-yet]"); if (yet && yv) yet.textContent = `うち、まだ判定していない ${Number(yv).toLocaleString()}件（今の決まりでコールドに入れる）`;
      for (const x of t.per || []) { const n = root.querySelector(`[data-raw-n="${CSS.escape(x.list_key)}"]`); if (n) n.innerHTML = `${x.raw.toLocaleString()}<small>件</small>`;
        //   主のリスト以外の取り込みにも3つの率（2026-12-02 福井さん「すべての段で」）。主のリストは今までどおり下の /stages で出す
        const ea = x.list_key !== m0.list_key && x.called != null && root.querySelector(`[data-apo-l="${CSS.escape(x.list_key)}"]`); if (ea) ea.innerHTML = rate3(x.apo, x.called, x.conn);
        const ls = root.querySelector(`[data-lsrc-n="${CSS.escape(x.list_key)}"]`); const l = lists.find((y) => y.list_key === x.list_key); if (ls && l && l.lead_source && x.src_blank) ls.textContent = `リードソースが空の ${x.src_blank.toLocaleString()}件に使っています`; }
      // 合計が統合リードとそろっているかを見せる（そろわないときは理由も）
      const bt = callOk ? t.mql : t, bn = callOk ? "架けるリスト" : "統合リード", all = Number(bt.total || 0);
      //   そろっているときは出さない（2026-12-09「説明文が多い」）。ずれたときだけ知らせる
      const sumLine = (el, sum, what) => { if (!el) return; const ok = sum === all; el.hidden = ok;
        el.className = `bl-tsum ${ok ? "ok" : "ng"}`; el.textContent = ok ? `${what}の合計 ${sum.toLocaleString()}件 ＝ ${bn} ${all.toLocaleString()}件` : `${what}の合計 ${sum.toLocaleString()}件が${bn} ${all.toLocaleString()}件とずれています（数えている間に取り込みが変わった可能性があります。少し待ってページを読み直してください）`; };
      sumLine(root.querySelector('[data-tsum="h"]'), HOTS.reduce((a, [k]) => a + Number(bt[`h_${k}`] || 0), 0), "温度");
      sumLine(root.querySelector('[data-tsum="s"]'), TIER_STG.reduce((a, [k]) => a + Number(bt[`s_${k}`] || 0), 0), "ステージ");
    }).catch((e) => { const el = root.querySelector("[data-t-sub]"); if (el) el.textContent = "件数を数えられませんでした：" + e.message; });
    grpDraw(root);
    // ステージ別の件数と、押したときの表（2026-11-23 田中さん「ナーチャリング、リサイクル、アーカイブの箱を」）
    // 押すと、そのステージをメンバーごとに分けた画面（2026-11-23 田中さん「カードを押すと各メンバーカードが出て、そのステージの件数」）
    root.querySelectorAll("[data-stg]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); if (!m0) return; mode = "stage"; stgHome = b.dataset.stg; openList(); }));
    // 主のリストのカードのリストアポ率（いままでと同じ数え方）
    if (m0) api(`/api/mochica/bales/lists/${encodeURIComponent(m0.list_key)}/stages`).then((d) => { const em = root.querySelector(`[data-apo-l="${CSS.escape(m0.list_key)}"]`); if (em) em.innerHTML = rate3(d.total_apo, d.total_called, d.total_conn); }).catch(() => {});
    // リードの出どころごとのリスト（「すべてのリード」の隣に並べる）（2026-11-23 田中さん「リードのでどころでリスト作って」）
    if (m0) api(`/api/mochica/bales/lists/${encodeURIComponent(m0.list_key)}/sources`).then((d) => {
      const sb = root.querySelector("[data-srcs]"); if (!sb || !root.isConnected) return; const it = d.items || []; if (!it.length) { sb.remove(); return; }
      // 出どころは1枚の「SFリードソース」カードにまとめ、中に出どころと件数を並べる（2026-11-23 田中さん「SFリードソースカードにまとめて」）。押すとその出どころの表
      const grid = root.querySelector("[data-unig]"); const host = grid && grid !== sb ? grid : sb;   // 統合リードの段に並べる（2026-11-27）
      const named = it.filter((v) => v.v !== "-").length;
      host.insertAdjacentHTML("beforeend", `<div class="bl-lc srcs"><div class="bl-srcs-h"><b>SFリードソース</b><small>${named}種類・件数</small></div>
        <div class="bl-srcs-l">${it.map((v) => `<button type="button" data-src="${esc(v.v)}"><span>${esc(v.v === "-" ? "リードソースなし" : v.v)}</span><em>${Number(v.n || 0).toLocaleString()}</em>${rate3(v.apo, v.called, v.conn)}</button>`).join("")}</div>
        <small>${esc(m0.name || "")} から・押すとそのリードの表</small></div>`);
      if (host !== sb) sb.remove();
      host.querySelectorAll("[data-src]").forEach((b) => b.addEventListener("click", () => { cur = m0.list_key; mode = "list"; memberF = ""; fcol = ""; fval = ""; q = ""; crF = ""; sfF = ""; stgF = ""; srcF = b.dataset.src; page = 0; openList(); }));
    }).catch(() => {});
    if (!oc || !m0) return;
    // メンバー別：所有者ごとの件数。表示するメンバーは「リスト追加」で選んだ人（まだ選んでいなければ全員）
    // 未割り振り（所有者がいない）も数える（2026-11-23 田中さん「誰にも割り振られていないものは未割り振りのカードを」）
    const bl = { all: 0, active: 0, nurture: 0 };
    // 3つ（全部・残りの架け先・ナーチャリング）は同時に読む（順に読むと10秒ほど待たせていた）
    const vq = (st) => api(`/api/mochica/bales/lists/${encodeURIComponent(m0.list_key)}/values?col=${encodeURIComponent(oc)}${st ? `&stg=${st}` : ""}&blank=1`).catch(() => ({ items: [], blank: 0 }));
    //   メンバーの名簿も同時に読む（3つを読み終わってから読むと、その分だけ待たせていた）
    const memP = members == null ? api("/api/mochica/bales/members").then((x) => x.members).catch(() => null) : Promise.resolve(members);
    //   残りの架け先とかけるリストの数（全員分を1回で）も同時に読む（2026-12-07）
    const csP = api("/api/mccall/callsplit").catch(() => null);
    // 名前のそろえ（2026-12-08 福井さん「段で見るのメンバー別の数字が嘘」）：Bales の所有者の綴り（「趙」「岩浪 大己」「足立」）と、シフトの名前（「趙彩娟」「岩浪大己」「足立 瞬弥」）が
    //   別々のカードになり、他のリストから配った分の数字も入っていなかった。シフトの名前に前方一致で1つに決まる綴りは、その人のカードに合算する
    const rosP = api("/api/mccall/readiness").then((r) => (r.items || []).filter((x) => x.roster).map((x) => x.name)).catch(() => []);
    //   上の「かけるリスト」のカードと同じ数え方（統合リードのうち架けるリストまで進んだ行）を所有者ごとに（2026-12-10 福井さん「メンバー別を全員足しても、かけるリストの全件と合わない」）。
    //   前はカードの大きい数が「今日かけられる数」で、全件とは別の集まりだった。ここを足せば全件になるようにそろえる
    const tmP = api(`/api/mochica/bales/tiers/members?col=${encodeURIComponent(oc)}&hot=&call=1`).catch(() => null);
    const [d0r, d2r, cs, ros, tm] = await Promise.all([vq(""), vq("nurture"), csP, rosP, tmP]); members = await memP;
    const nz = (x) => String(x || "").replace(/\s/g, ""), canon = (v) => { if (!v) return v; const z = nz(v), c = ros.filter((r) => nz(r).startsWith(z)); return c.length === 1 ? c[0] : v; };
    const mergeItems = (items, keys) => { const mp = new Map(); for (const it of items || []) { const k = canon(it.v), c = mp.get(k) || { v: k }; for (const f of keys) c[f] = (c[f] || 0) + Number(it[f] || 0); mp.set(k, c); } return [...mp.values()]; };
    //   まとめる前の書き方を控える（メンバーの画面で、同じ書き方を全部読んで足すため）
    memAka.clear();
    for (const it of [...(d0r.items || []), ...(d2r.items || []), ...((cs && cs.items) || [])]) { if (!it.v) continue; const k = canon(it.v); if (!memAka.has(k)) memAka.set(k, new Set([k])); memAka.get(k).add(it.v); }
    const NK = ["n", "apo", "called", "conn", "hot", "warm", "cold"];
    const d0 = { ...d0r, items: mergeItems(d0r.items, NK) }, d2 = { ...d2r, items: mergeItems(d2r.items, ["n"]) };
    if (cs) cs.items = mergeItems(cs.items, ["call", "can", "apo", "called", "conn", "oth"]);
    //   かけるリスト（全件と同じ数え方）：人ごとの件数。読めなかったとき（tm が null）は、前の数え方（callN）で出す
    const tmM = new Map(); if (tm) { for (const it of mergeItems(tm.items, ["n"])) tmM.set(nz(it.v), it.n); tmM.set("", Number((tm.blank || {}).n || 0)); }
    const vals = d0.items || []; bl.all = d0.blank || 0; const apoM = new Map(vals.map((v) => [v.v, [v.apo, v.called, v.conn]])); if (cs) for (const x of cs.items || []) apoM.set(x.v, [x.apo, x.called, x.conn]);   // 率は、人の担当の全部（ほかのリストから配った分も）で出す apoM.set("", [d0.blankApo, d0.blankCalled, d0.blankConn]);   // 接続の件数も持つ（接続率・接続からのアポ率を出すため：2026-12-07）。未割り振りの分はサーバーの返事に無ければ「-」
    const hotM = new Map(vals.map((v) => [v.v, { hot: v.hot, warm: v.warm, cold: v.cold }])); hotM.set("", d0.blankHot || null);
    // 残りの架け先（2026-12-07 福井さん「かけるリストの件数と残りの架け先の件数が合わない」）：
    //   前はここだけ主のリストをステージで数えた件数（アポ済み・お断りも入り、ほかのリストから追加した会社は入らない）で、人の画面の「かけるリスト」と合わなかった。
    //   いまは人の画面の「かけるリスト」と同じ集まりのうち、今日かけるリストに入れてよい会社（アポ済み・お断り・SF でアーカイブ／リサイクルを除く）。
    //   かけるリストとの差（かけられない会社）はカードに小さく出す。読めなかったときだけ前の数え方で出す
    const act = new Map(), callN = new Map(), othN = new Map();
    if (cs) { seizeAdmin = !!cs.admin; for (const x of cs.items || []) { act.set(x.v, x.can); callN.set(x.v, x.call); othN.set(x.v, x.oth || 0); } }
    else { const d1 = await vq("active"); for (const v of d1.items || []) act.set(v.v, v.n); act.set("", d1.blank || 0); }
    const tmTxt = (nm) => `${Number(tmM.has(nz(nm)) ? tmM.get(nz(nm)) : (callN.get(nm) || 0)).toLocaleString()}<small>件</small>`;
    //   カードの「かけるリスト」は1つの数だけ出す（2026-12-14 福井さん「かけるリストをすべて一つの定義で数字をそろえて」）。
    //   人の画面・今日の分・配るで使う式（server/db.js bCanCall＝流れの判定を含む）で数えた can を使う。読めなかったときだけ流れの所有者別の数（tmTxt）
    const kakeTxt = (nm) => callN.has(nm) ? `${Number(act.get(nm) || 0).toLocaleString()}<small>件</small>` : tmTxt(nm);
    const cantTxt = (nm) => { if (!callN.has(nm)) return ""; const c = callN.get(nm), k = c - (act.get(nm) || 0);
      return k > 0 ? `<small class="bl-lc-cant" title="持ち（この人が持っていて、リサイクル・アーカイブ以外）${c.toLocaleString()}件のうち、商談の予定がある・SF でアーカイブ／リサイクル・かけるリストの条件外（最近かけた・必須の証拠なしなど）の会社は、かけるリストに入りません">持ち ${c.toLocaleString()}件のうち かけるリスト外 ${k.toLocaleString()}件</small>` : ""; };
    const nur = new Map((d2.items || []).map((v) => [v.v, v.n])); nur.set("", d2.blank || 0);
    if (members == null) { try { members = (await api("/api/mochica/bales/members")).members; } catch { members = null; } }
    const box = root.querySelector("[data-mems]"); if (!box || !root.isConnected) return;
    // 同じ人のカードは1枚だけ（2026-12-08 福井さん「また ドッペルゲンガー。仕組みとして2つ作れないように」）：
    //   名簿に「足立」と「足立瞬弥」のように同じ人が2通りで入っていると、どちらも「足立 瞬弥」に寄せられて2枚になっていた。
    //   寄せたあとの名前（空白を取ったもの）で重なりを落とす。名簿の保存・読み出しでも空白だけ違う名前は1つにしている（server/index.js mcMemberList）
    const seenM = new Set(), onceM = (v) => { const kk = nz(v.v); if (seenM.has(kk)) return false; seenM.add(kk); return true; };
    const shown0 = (Array.isArray(members) && members.length ? members.map((nm) => vals.find((v) => nz(v.v) === nz(canon(nm))) || { v: canon(nm), n: 0 }) : vals).filter(onceM);
    const shown = bl.all ? [...shown0, { v: "", n: bl.all }] : shown0;   // 最後に「未割り振り」（v が空）
    box.innerHTML = shown.length ? shown.map((v) => `<div class="bl-lc mem${v.v ? "" : " none"}" role="button" tabindex="0" data-mem="${esc(v.v)}"><span class="bl-mh"><span class="av">${v.v ? esc(String(v.v).replace(/\s/g, "").slice(0, 1)) : "−"}</span><b>${v.v ? esc(v.v) : "未割り振り"}</b></span><span class="bl-mkv"><span>${v.v ? `<span class="bl-lc-k">かけるリスト</span><span class="n" title="この人が持っている会社のうち、かけるリストの条件（「条件を直す」の条件・最近かけた90日・必須の証拠など）を通った会社の数です。人の画面・今日の分・配るのと同じ数え方です">${kakeTxt(v.v)}</span><small class="bl-lc-usable" style="color:#5C7377">今日かけられる <b data-usable="${esc(v.v)}" title="この人が持っていて、今かけられて、直近90日以内に動きがない会社の数です（アポ済み・お断り・断られて90日以内・飛ばした・次にかける日が先・検討時期待ちを除く）。アポ確率→接続率の高い順に並んでいて、上から順にかけます。かけた会社は直近にかけたことになるので、かけるたびに減ります">…</b></small>` : `<span class="bl-lc-k">かけるリスト</span><span class="n" title="所有者がいない会社のうち、かけるリストの条件を通った会社の数です">${kakeTxt("")}</span>`}</span><span><span class="bl-lc-k nur">ナーチャリング</span><span class="n nur">${Number(nur.get(v.v) || 0).toLocaleString()}<small>件</small></span></span></span>${cantTxt(v.v)}${rate3(...(apoM.get(v.v) || [0, 0, 0]))}<span class="bl-lc-td bl-hov" data-td="${esc(v.v)}">今日かける見込みアポ率<em>…</em></span>${v.v ? `<span class="bl-lc-mode" data-cmm="${esc(v.v)}">コールモード：…</span><span class="bl-lc-mode" data-bmm="${esc(v.v)}">過去の履歴：…</span>` : ""}${hotLine(hotM.get(v.v))}<small>全 ${(Number(v.n || 0) + Number(othN.get(v.v) || 0)).toLocaleString()}件（${esc(m0.name || "")} から${othN.get(v.v) ? `・ほかのリストから ${Number(othN.get(v.v)).toLocaleString()}件` : ""}）</small>${v.v && Array.isArray(members) && members.length ? `<button type="button" class="bl-lc-x" data-mx="${esc(v.v)}" title="メンバー別から外す">×</button>` : ""}</div>`).join("")
      : '<div class="mc-note">所有者の入ったリードがありません。</div>';
    // メンバー別に出していない人の分（名簿に入っていない所有者）：かけるリストの全件と足し算がそろうように、小さく1枚出す
    if (tm) { const sk = new Set(shown.map((v) => nz(v.v))); let rest = 0, rn = 0; for (const [k, n] of tmM) if (k && !sk.has(k) && n > 0) { rest += n; rn++; }
      if (rest > 0) box.insertAdjacentHTML("beforeend", `<div class="bl-lc mem none"><span class="bl-mh"><span class="av">他</span><b>メンバー別に出していない人</b></span><span class="bl-mkv"><span><span class="bl-lc-k">かけるリスト</span><span class="n" title="所有者の名前が、メンバー別に出している人に入っていない会社です。「リスト追加」で選ぶと、その人のカードに出ます">${rest.toLocaleString()}<small>件</small></span><small class="bl-lc-usable" style="color:#5C7377">${rn}人分</small></span></span></div>`); }
    // 没収（全員）：管理者だけに出す。押すと下見の窓（その中で確定する）
    const sza = root.querySelector("[data-seize-all]");
    if (sza && seizeAdmin) { sza.hidden = false; sza.onclick = () => seizeSheet({ all: true }, () => { if (root.isConnected && mode === "home") home(root); }); }
    //   全部抜く・メンバーを選んで配る（2026-12-08 福井さん）。どちらも下見 → 確認 → 確定。管理者だけ
    const swa = root.querySelector("[data-sweep-all]"), dsh = root.querySelector("[data-deal-pick]");
    if (swa && seizeAdmin) { swa.hidden = false; swa.onclick = () => seizeSheet({ all: true, wide: true }, () => { if (root.isConnected && mode === "home") home(root); }); }
    //   条件外を抜く（2026-12-11 福井さん「新卒媒体掲載・従業員数100名以上・直近1か月で断られた企業を除くを、エビデンス込みで必須に」→「条件に合わない会社を抜いて配り直す」）
    const msa = root.querySelector("[data-must-all]");
    if (msa && seizeAdmin) { msa.hidden = false; msa.onclick = () => seizeSheet({ all: true, must: true }, () => { if (root.isConnected && mode === "home") home(root); }); }
    if (dsh && seizeAdmin) { dsh.hidden = false; dsh.onclick = () => {
      if (!window.mcFlow) { alert("配る画面を読み込めませんでした。ページを読み直してください。"); return; }
      window.mcFlow.assign({ stage: 4 }, () => { if (root.isConnected && mode === "home") home(root); }, { choose: true }); }; }
    // 今日かけるリストの見込みアポ率（2026-11-23 田中さん「ここで今日かけるのアポ率も見えたら」）。
    //   その日初めてだと1人ずつリストを作るので、一度に全員分を頼まず1人ずつ順に読む（サーバーを詰まらせないため）
    (async () => { for (const el of box.querySelectorAll("[data-td]")) { if (!el.isConnected) return; const nm = el.dataset.td;
      try { const t = await api(`/api/mochica/bales/lists/${encodeURIComponent(m0.list_key)}/today?col=${encodeURIComponent(oc)}&${nm ? `val=${encodeURIComponent(nm)}` : "blank=1"}`);
        //   未割り振り（t.free）は「配れる会社」の見込み（2026-12-11 福井さん。メンバーと同じ決まりで、配れる会社を全部数えた平均）
        el.innerHTML = `${t.free ? "配れる会社の見込みアポ率" : "今日かける見込みアポ率"}<em>${(Number(t.exp || 0) * 100).toFixed(1)}%</em><small>${Number(t.n || 0).toLocaleString()}件</small>`;
        //   リードソース別の内訳（2026-12-08 福井さん）：多い順に3つを並べ、全部は押す前の吹き出し（title）で見る。過去失注の件数も添える
        const sr = Array.isArray(t.srcs) ? t.srcs : [];
        if (sr.length) { const pl = sr.reduce((a, x) => a + Number(x.pl || 0), 0), all = sr.map((x) => `${x.s}：${x.n}件${x.pl ? `（過去失注 ${x.pl}）` : ""}`).join(" / ");
          el.insertAdjacentHTML("beforeend", `<small class="bl-lc-src" title="${esc("かけるリストのリードソース別：" + all)}">リードソース ${sr.slice(0, 3).map((x) => `${esc(x.s)} ${x.n}`).join("・")}${sr.length > 3 ? ` ほか${sr.length - 3}` : ""}${pl ? `・過去失注 ${pl}` : ""}</small>`); }
        // 手持ちから作っているときは、手持ちの件数と種類ごとの内訳を出す（2026-11-26 福井さん。手持ちの上限は 2026-12-10 になくした）
        const c = Array.isArray(t.cats) ? t.cats : null;
        el.title = c ? `かけるリスト ${Number(t.n || 0)}件（ナーチャリング・ホット ${c[0]}・ウォーム ${c[1]}・コールド ${c[2]}）／手持ち ${Number(t.hold || 0)}件${t.refilled ? `（今日 ${t.refilled}件を未割り振り・SF リードから配った）` : ""}`
          : t.free ? (() => { const o = t.free_out || {};
            return `未割り振りのうち、毎朝の配りで配れる会社 ${Number(t.n || 0).toLocaleString()}件のアポ確率の平均です（メンバーのかけるリストと同じ決まりで数えています）。`
              + `配れない会社は数えていません：BALES の所有者がいる ${Number(o.owned || 0).toLocaleString()}・MQL の外 ${Number(o.mql || 0).toLocaleString()}・従業員数 ${Number(o.emp || 0).toLocaleString()}・直近90日に動きがあった ${Number(o.recent || 0).toLocaleString()}・断られた／次にかける日が先／検討時期待ちなど ${Number(o.out || 0).toLocaleString()}。`
              + `配れる会社は毎朝メンバーに配るので、朝のあとは少なくなります。15分ごとに数え直します`; })()
          : `かけるリスト ${Number(t.n || 0)}件（予定のナーチャリング ${Number(t.due_nurture || 0)}・予定のそのほか ${Number(t.due_other || 0)}・過去失注 ${Number(t.pastlost || 0)}・新規 ${Number(t.newlist || 0)}）`;
        //   手持ちは「今日かけられない会社を除いた数」で出す（2026-12-07）。前の数え方の今日の分は hold_use が無いので hold のまま
        if (c) el.insertAdjacentHTML("beforeend", `<small class="bl-lc-hold">手持ち ${Number(t.hold_use != null ? t.hold_use : t.hold || 0).toLocaleString()}件</small>`);
        //   「残りの架け先」の下に、今日かけられる数（2026-12-07 福井さん「残りの架け先の隣に今日かけられる数」）。
        //   残りの架け先は BALES 側の決まりで数えた件数で、MOCHICALL で断られた・飛ばした・次にかける日が先・検討時期待ちの会社も含む。ここはそれを除いた、今日の分に入れられる会社の数
        const us = box.querySelector(`[data-usable="${CSS.escape(nm)}"]`);
        if (us) { if (t.usable != null) { us.innerHTML = `${Number(t.left != null ? t.left : t.usable).toLocaleString()}<small>件</small>`; us.title = `かけるリストのうち、今日の分に入れられる会社の数です。断られて90日以内・直近90日に活動がある・本人が飛ばした・次にかける日が先・検討時期待ちの会社はかけるリストに入らないので除いています${t.hold_free ? `（いま除いている会社 ${Number(t.hold_free).toLocaleString()}件）` : ""}`; } else us.textContent = "-"; } }
      catch { el.innerHTML = "今日かける見込みアポ率<em>-</em>"; const us = box.querySelector(`[data-usable="${CSS.escape(nm)}"]`); if (us) us.textContent = "-"; } } })();
    // コールモード（架電画面で、結果を入れたら次の会社へ自動で発信）のオン・オフ（2026-12-06 福井さん・オーナー決定）。
    //   かける人は自分では変えられず、架電の管理者がここで人ごとに決める。だれでも見られ、変えられるのは管理者だけ（選び方と同じ形）。
    //   カードの名前（所有者の名前）を kinbot のアカウントに結びつけて、その人のメールで覚える。アカウントが見つからない人は決められない
    (async () => {
      const els = [...box.querySelectorAll("[data-cmm]")]; if (!els.length) return;
      let cm; try { cm = await api("/api/mccall/callmode/members"); } catch { els.forEach((x) => { x.textContent = ""; }); return; }
      for (const x of els) {
        if (!x.isConnected) return;
        const nm = x.dataset.cmm, email = await repEmail(nm);
        const info = () => cm.map[email] || { on: false };
        const show = () => { x.textContent = `コールモード：${email ? (info().on ? "オン" : "オフ") : "—"}`; };
        show();
        if (!email) { x.title = "kinbot のアカウントが見つからないので、コールモードを決められません（名前を kinbot の名前にそろえると決められます）"; continue; }
        if (!cm.admin) { x.title = "架電画面で、結果を入れたら次の会社へ自動で発信するか（変えられるのは管理者だけ）"; continue; }
        x.classList.add("on"); x.setAttribute("role", "button"); x.tabIndex = 0; x.title = "押すと、この人のコールモードのオン・オフを変えられます";
        const open = (e) => { e.stopPropagation(); e.preventDefault();
          const cur = info(); const byName = cur.by ? ((repsMemo || []).find((u) => String(u.email || "").toLowerCase() === cur.by) || {}).name || "管理者" : "";
          const sh = sheet(`<h3 class="bl-sh-t">${esc(nm)} さんのコールモード</h3>
            <p class="mc-note" style="line-height:1.8">オンにすると、この人の架電画面で、結果を記録するか「飛ばす」と、3秒後に次の会社へ自動で発信します。この人が架電画面を開き直すか、画面に戻ってきたときから効きます。</p>
            <div class="bl-mpick"><label><input type="radio" name="cmm" value="on" ${cur.on ? "checked" : ""}><span style="white-space:nowrap">オン</span><small>記録・飛ばすのあと、3秒で自動で発信</small></label><label><input type="radio" name="cmm" value="off" ${cur.on ? "" : "checked"}><span style="white-space:nowrap">オフ</span><small>今までどおり「かける」を押して発信</small></label></div>
            ${byName ? `<p class="mc-note" style="margin-top:8px">最後に変えた人：${esc(byName)}（${esc(dt(cur.at))}）</p>` : ""}
            <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px"><button type="button" class="mt-btn" data-cmsave>保存する</button></div>`);
          sh.querySelector("[data-cmsave]").addEventListener("click", async (ev) => {
            const on = (sh.querySelector("input[name=cmm]:checked") || {}).value === "on"; const btn = ev.currentTarget; btn.disabled = true;
            try { const r = await api("/api/mccall/callmode/member", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, on }) }); cm.map[email] = { on: r.on, by: r.by, at: r.at }; }
            catch (er) { alert("保存できませんでした：" + er.message); btn.disabled = false; return; }
            closeSheet(); show(); });
        };
        x.addEventListener("click", open); x.addEventListener("keydown", (e) => { if (e.key === "Enter") open(e); });
      }
    })();
    // 過去の履歴を伏せる（2026-12-09 福井さん「小賀坂さんの MOCHICALL には架電履歴を出さない。kincall 準拠で」）。
    //   コールモードと同じ形：だれでも見られ、変えられるのは架電の管理者だけ。伏せた人は、どのリストでも架電画面の「これまで」が自分の記録だけになる
    (async () => {
      const els = [...box.querySelectorAll("[data-bmm]")]; if (!els.length) return;
      let bm; try { bm = blindBm = await api("/api/mccall/blind/members"); } catch { els.forEach((x) => { x.textContent = ""; }); return; }
      for (const x of els) {
        if (!x.isConnected) return;
        const nm = x.dataset.bmm, email = await repEmail(nm);
        const info = () => bm.map[email] || { on: false };
        const show = () => { x.textContent = `過去の履歴：${email ? (info().on ? "伏せる" : "見せる") : "—"}`; };
        show();
        if (!email) { x.title = "kinbot のアカウントが見つからないので、決められません（名前を kinbot の名前にそろえると決められます）"; continue; }
        if (!bm.admin) { x.title = "架電画面で、ほかの人の過去の架電履歴を出すか（変えられるのは管理者だけ）"; continue; }
        x.classList.add("on"); x.setAttribute("role", "button"); x.tabIndex = 0; x.title = "押すと、この人に過去の架電履歴を見せるか伏せるかを変えられます";
        const open = (e) => { e.stopPropagation(); e.preventDefault();
          const cur = info(); const byName = cur.by ? ((repsMemo || []).find((u) => String(u.email || "").toLowerCase() === cur.by) || {}).name || "管理者" : "";
          const sh = sheet(`<h3 class="bl-sh-t">${esc(nm)} さんの過去の架電履歴</h3>
            <p class="mc-note" style="line-height:1.8">「伏せる」にすると、この人の架電画面では、どのリストでも、ほかの人の架電・メモ・BALES や SF の過去のやりとり・録音が出なくなり、自分の記録だけが出ます（kincall の「履歴を見せないリスト」と同じ）。前回の結果と日時、受付で聞けた担当者名・直通は出ます。記録は消えず、「見せる」に戻せば元どおり出ます。</p>
            <div class="bl-mpick"><label><input type="radio" name="bmm" value="off" ${cur.on ? "" : "checked"}><span style="white-space:nowrap">見せる</span><small>今までどおり、ほかの人の履歴も出す</small></label><label><input type="radio" name="bmm" value="on" ${cur.on ? "checked" : ""}><span style="white-space:nowrap">伏せる</span><small>自分の記録だけを出す</small></label></div>
            ${byName ? `<p class="mc-note" style="margin-top:8px">最後に変えた人：${esc(byName)}（${esc(dt(cur.at))}）</p>` : ""}
            <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px"><button type="button" class="mt-btn" data-bmsave>保存する</button></div>`);
          sh.querySelector("[data-bmsave]").addEventListener("click", async (ev) => {
            const on = (sh.querySelector("input[name=bmm]:checked") || {}).value === "on"; const btn = ev.currentTarget; btn.disabled = true;
            try { const r = await api("/api/mccall/blind/member", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, on }) }); bm.map[email] = { on: r.on, by: r.by, at: r.at }; }
            catch (er) { alert("保存できませんでした：" + er.message); btn.disabled = false; return; }
            closeSheet(); show(); });
        };
        x.addEventListener("click", open); x.addEventListener("keydown", (e) => { if (e.key === "Enter") open(e); });
      }
    })();
    // メンバーのカードを押すと、その人のリードソース別のカード（2026-11-23 田中さん）
    box.querySelectorAll("[data-mem]").forEach((el) => { const go = () => { mode = "member"; memHome = { name: el.dataset.mem, blank: !el.dataset.mem }; openList(); }; el.addEventListener("click", go); el.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); }); });
    box.querySelectorAll("[data-mx]").forEach((b) => b.addEventListener("click", async (e) => { e.stopPropagation(); members = (members || []).filter((x) => nz(canon(x)) !== nz(b.dataset.mx)); /* 同じ人の別の書き方もまとめて外す（残すと、外したのにカードが残る） */ try { await api("/api/mochica/bales/members", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ members }) }); } catch {} home(root); }));
    // 「メンバー追加」：所有者のなかから、カードにする人を選ぶ（2026-11-22 田中さん「メンバー追加にしてほしい」）
    // 「メンバー追加」のボタンは外した（2026-12-06 オーナー決定「使われない機能の引き算」。メンバーはメンバー管理で足す）。
    //   ボタンが無いので下は動かない。戻すときは、メンバー別の見出しの右にボタン（data-addmem）を足せばよい
    const am = root.querySelector("[data-addmem]");
    if (am) am.onclick = () => {
      const cur0 = new Set(Array.isArray(members) && members.length ? members : vals.map((v) => v.v));
      const sh = sheet(`<h3 class="bl-sh-t">メンバーを追加する</h3>
        <p class="mc-note">カードにする人を選んでください（その人が所有者のリードを、「${esc(m0.name || "")}」から出します）。</p>
        <div class="bl-mpick">${vals.map((v) => `<label><input type="checkbox" value="${esc(v.v)}" ${cur0.has(v.v) ? "checked" : ""}><span>${esc(v.v)}</span><small>${Number(v.n).toLocaleString()}件</small></label>`).join("")}</div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px"><button type="button" class="mt-btn" data-msave>保存する</button></div>`);
      {
        sh.querySelector("[data-msave]").addEventListener("click", async () => { members = [...sh.querySelectorAll(".bl-mpick input:checked")].map((x) => x.value);
          try { await api("/api/mochica/bales/members", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ members }) }); } catch (er) { alert("保存できませんでした：" + er.message); return; }
          closeSheet(); home(root); });
      }
    };
  }
  // メンバー → その人のリードソース別のカード（残りの架け先・ナーチャリング・リストアポ率）。カードを押すと、その人のそのリードソースの表（2026-11-23 田中さん）
  async function memberView(root) {
    headActs(null);
    const m0 = mainList(); const oc = ownerCol(m0); const mh = memHome; const label = mh.blank ? "未割り振り" : mh.name;
    root.innerHTML = `<div class="bl-home"><button type="button" class="bl-back" data-mback>‹ リスト管理に戻る</button>
      <div class="bl-home-h"><h2>${esc(label)}<small style="font-size:12px;font-weight:600;color:#5C7377;margin-left:8px">リードソース別</small></h2>${mh.blank ? "" : `<span class="bl-acts"><button type="button" class="bl-add seize" data-seize hidden title="この人の持ちのうち、アポ済み・お断り・SF の状態の会社（お断り・SF でアーカイブ／リサイクル）の担当を外して未割り振りに戻します。外す前に下見を出します（管理者だけ）">${SEIZE_ICO}没収</button></span>`}</div>
      <div class="bl-lgrid" data-mstg style="margin-bottom:10px"></div>
      <div data-mtband></div>
      <div class="bl-mstg2" data-mstg2 style="margin-bottom:10px"></div>
      <div class="bl-lgrid" data-mhot style="margin-bottom:10px"></div>
            <div class="bl-lgrid" data-msrc><div class="mc-note">読み込んでいます…</div></div></div>`;   // かける・ナーチャリング・リサイクル・アーカイブは SFリードソースの上（2026-11-23 田中さん「下じゃなくて上に」）
    root.querySelector("[data-mback]").addEventListener("click", () => goHome());
    // 没収（管理者だけ）：管理者かどうかはメンバー別のカードを読んだときに分かる。分かっていなければ読む（控えに入っているので軽い）
    const szb = root.querySelector("[data-seize]");
    if (szb) (seizeAdmin == null ? api("/api/mccall/callsplit").then((x) => { seizeAdmin = !!x.admin; }).catch(() => {}) : Promise.resolve()).then(() => {
      if (!seizeAdmin || !szb.isConnected) return; szb.hidden = false;
      szb.onclick = () => seizeSheet({ member: mh.name }, () => { if (root.isConnected && mode === "member" && memHome === mh) memberView(root); }); });
    if (!m0 || !oc) return;
    //   この人の名前の書き方を全部（メンバー別のカードと同じ集まりで数えるため：memAka）。書き方ごとに読んで、件数を足す
    const akaSet = mh.blank ? null : memAka.get(mh.name) || [...memAka.entries()].find(([k]) => k.replace(/\s/g, "") === String(mh.name).replace(/\s/g, ""))?.[1];
    const akas = mh.blank ? [""] : [...new Set([mh.name, ...(akaSet || [])])];
    // かけるリストの内訳の帯（2026-12-07 福井さん「メンバー別を開いた後の画面でも帯を出して」）。readiness は管理者だけ・2分は覚えているので、管理者以外には出ず、開くたびに数え直さない。
    //   読めるまで待たずに、ほかのカードを先に出す。色は管理者の「かけるの状態」の表と同じ（public/mccall.js の mcTodaySrcBand）
    if (!mh.blank) readyData().then((j) => { const h = root.querySelector("[data-mtband]"); if (!j || !h || !h.isConnected || mode !== "member" || memHome !== mh || typeof window.mcTodaySrcBand !== "function") return; h.innerHTML = window.mcTodaySrcBand(j, akas); }).catch(() => {});
    const whoQ = (nm) => (mh.blank ? "blank=1" : `val=${encodeURIComponent(nm)}`);
    const sumNum = (a, b) => { const o = { ...a }; for (const [k, v] of Object.entries(b || {})) if (typeof v === "number") o[k] = (typeof o[k] === "number" ? o[k] : 0) + v; else if (!(k in o)) o[k] = v; return o; };
    let it = []; try {
      const parts = await Promise.all(akas.map((nm) => api(`/api/mochica/bales/lists/${encodeURIComponent(m0.list_key)}/sources?col=${encodeURIComponent(oc)}&${whoQ(nm)}`).then((x) => x.items || [])));
      const mp = new Map(); for (const x of parts.flat()) mp.set(x.v, mp.has(x.v) ? sumNum(mp.get(x.v), x) : { ...x });
      it = [...mp.values()].sort((a, b) => (b.n || 0) - (a.n || 0)); } catch {}
    const box = root.querySelector("[data-msrc]"); if (!box || !root.isConnected || mode !== "member") return;
    // 先頭に「全部」（その人の全リード）。件数は各リードソースの重なりを含まないよう、全部のカードは別に足し上げない（出どころが複数あるリードがあるため）
    // 1枚の「SFリードソース」カードにまとめ、1行ずつ：リードソース・残りの架け先・ナーチャリング・リストアポ率（2026-11-23 田中さん「1枚目みたいにまとめて、ナーチャリングの数は出して」）
    //   表は件数だけ。3つの率（rate3）は行にカーソルを乗せると出る（2026-12-22 福井さん）
    box.innerHTML = it.length ? `<div class="bl-lc srcs msrc"><div class="bl-srcs-h"><b>SFリードソース</b><small>${it.filter((v) => v.v !== "-").length}種類</small></div>
      <div class="bl-msrc-hw">${'<div class="bl-msrc-hd"><span>リードソース</span><span>全件数</span><span>かけるリスト</span><span>ナーチャリング</span></div>'.repeat(2)}</div>
      <div class="bl-msrc-l">${it.map((v) => `<button type="button" data-ms="${esc(v.v)}"><span>${esc(v.v === "-" ? "リードソースなし" : v.v)}</span><em class="all">${Number(v.n || 0).toLocaleString()}</em><em>${Number(v.active || 0).toLocaleString()}</em><em class="nur">${Number(v.nurture || 0).toLocaleString()}</em>${rate3(v.apo, v.called, v.conn)}</button>`).join("")}</div>
      <small>押すとその人のそのリードソースの表・マウスを乗せるとコール→アポ・コール→接続・接続→アポ</small></div>` : '<div class="mc-note">この人のリードがありません。</div>';
    // 上に「かけるリスト・ナーチャリング・リサイクル・アーカイブ」のカード（その人のリードで）（2026-11-23 田中さん）。押すとその表
    const sb = root.querySelector("[data-mstg]");
    Promise.all(akas.map((nm) => api(`/api/mochica/bales/lists/${encodeURIComponent(m0.list_key)}/stages?col=${encodeURIComponent(oc)}&${whoQ(nm)}`))).then((ds) => ds.reduce((a, b) => sumNum(a, b), {})).then((d) => {
      if (!sb || !root.isConnected || mode !== "member") return;
      // ホット・ウォーム・コールドのカード（その人のリードで）。押すとその人のそのホット度の表
      const hb = root.querySelector("[data-mhot]");
      if (hb) { hb.innerHTML = HOTS.map(([k, l2, dsc]) => `<button type="button" class="bl-lc hotc ${k}" data-mhc="${k}"><b><i class="bl-hdot ${k}"></i>${l2}</b><span class="n">${Number(d[`h_${k}`] || 0).toLocaleString()}<small>件</small></span>${rate3(d[`h_${k}_apo`], d[`h_${k}_called`], d[`h_${k}_conn`])}<small>${dsc}</small></button>`).join("");
        hb.querySelectorAll("[data-mhc]").forEach((b) => b.addEventListener("click", () => { cur = m0.list_key; mode = "list"; memberF = label; fcol = oc; fval = mh.blank ? "" : mh.name; q = ""; crF = ""; sfF = ""; srcF = ""; stgF = ""; hotF = b.dataset.mhc; retMem = mh; page = 0; openList(); })); }
      // 並び（2026-11-23 田中さん）：1行目 かけるリスト・ナーチャリング／2行目（新規リスト・過去失注リスト）・リサイクル・アーカイブ
      //   （ ）の2枚はかけるリストの内訳。足すとかけるリストの件数になる（新規の商談が無い会社／ある会社で分けているため）
      const card = ([k, l, dsc]) => `<button type="button" class="bl-lc stg ${k}" data-mst="${k}"><b>${l}</b><span class="n">${Number(d[k] || 0).toLocaleString()}<small>件</small></span>${rate3(d[`${k}_apo`], d[`${k}_called`], d[`${k}_conn`])}<small>${dsc}</small></button>`;
      const S = Object.fromEntries(STG.map((x) => [x[0], x]));
      // かけるリストの左隣に「今日かけるリスト」（2026-11-23 田中さん）。中身は別に読む（初めて開いた日は作るので少し待つ）
      sb.innerHTML = `<button type="button" class="bl-lc stg today" data-mst="today"><b>今日かけられる（上から順にかける）<span class="bl-rb" data-rb title="今のデータで作り直す"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/></svg></span></b><span class="n">…</span><small data-tst>作っています…</small></button>`
        // 追いかけリスト（2026-11-27 福井さん「個々人のリストの中に追いかけリストも」）：BALES の次回アクションか MOCHICALL の掛け直しの約束が残っている会社。
        //   BALES の予定は、予定日が来たら今日かけるリストに必ず入り、時刻がまだ先ならその時刻から「かける」に出る
        + `<button type="button" class="bl-lc stg followup" data-mst="followup" title="BALES の次回アクション・MOCHICALL で決めた掛け直しが残っている会社。予定日が来たらかけるリストに入ります"><b>追いかけリスト</b><span class="n">${Number(d.followup || 0).toLocaleString()}<small>件</small></span></button>`
        + [S.call, S.nurture].map(card).join("");
      const tq = `/api/mochica/bales/lists/${encodeURIComponent(m0.list_key)}/today?col=${encodeURIComponent(oc)}&${mh.blank ? "blank=1" : `val=${encodeURIComponent(mh.name)}`}`;
      const tb = sb.querySelector('[data-mst="today"]');
      const showToday = (t) => { if (!tb || !tb.isConnected) return;
        //   大きい数字は、いまのかけるリストの件数（今日の分から、もう今日かけた会社を引いた数）。毎朝の切り出しはやめたので、今日の分＝この人のかけるリストの全部（2026-12-09 福井さん）
        const left = t.left != null ? Number(t.left) : Number(t.n || 0);
        tb.querySelector(".n").innerHTML = `${left.toLocaleString()}<small>件</small>`;
        tb.title = "この人のかけるリストのうち、今かけられて、直近90日以内にかけていない会社です。アポ確率→接続率の高い順に並んでいて、上から順にかけます。かけた会社は直近にかけたことになるので、かけるたびに減ります";
        tb.querySelector("[data-tst]")?.remove();
        // 内訳（2026-11-23 田中さん「リストの内訳も小さく」）：足すと件数になる4つ。予定＝次回アクション日が今日以前
        // 内訳は1行に1つ（ラベル左・件数右）、ホット度は3つの小さな箱に（2026-11-23 田中さん「この辺も見づらい」：2列に詰めると件数と次のラベルがくっついて読みにくかった）
        //   かけるリストに追加した会社の分は内訳とは別に小さく添える
        const bd = [["予定（ナーチャリング）", t.due_nurture], ["予定（そのほか）", t.due_other], ["過去失注", t.pastlost], ["新規", t.newlist]];
        //   コールドは入れていない（2026-11-23 田中さん）ので、入れなかった件数を小さく添える
        tb.insertAdjacentHTML("beforeend", `<span class="bl-apo bl-hov" title="夜に学んだアポ確率（まだ確率の無い会社は、リードソース・過去失注かどうか・ホット度ごとのアポ率）の平均">見込みアポ率 <b>${(Number(t.exp || 0) * 100).toFixed(1)}%</b><small>今日かけた ${Number(t.called_today || 0).toLocaleString()}・かけるリスト ${Number(t.n || 0).toLocaleString()}件</small></span>`
          + `<span class="bl-tdbd bl-hov" title="予定＝次回アクション日が今日以前">${bd.map(([a, n]) => `<i class="${Number(n || 0) ? "" : "z"}"><span>${a}</span><em>${Number(n || 0).toLocaleString()}</em></i>`).join("")}</span>`
          + `<span class="bl-tdht bl-hov">${HOTS.map(([k, l2]) => `<i class="${k}"><span><b class="bl-hdot ${k}"></b>${l2}</span><em>${Number((t.hot || {})[k] || 0).toLocaleString()}</em></i>`).join("")}</span>`
          + (t.cold_left ? `<small class="bl-tdnote bl-hov">ホット・ウォームを先に入れ、コールドは200件に届かない分だけ足しています（入れていないコールド ${Number(t.cold_left).toLocaleString()}件）</small>` : "")
          + (t.ext_n || t.ext_pool ? `<small class="bl-tdnote bl-hov">ほかのリストから追加した会社 ${Number(t.ext_n || 0).toLocaleString()}件（残り ${Number(Math.max(0, (t.ext_pool || 0) - (t.ext_n || 0))).toLocaleString()}件・1日50件まで）</small>` : "")
          + (t.ext_err ? `<small class="bl-tdnote" style="color:#C43D3D">かけるリストに追加した会社を読めませんでした（${esc(t.ext_err)}）。作り直しの印を押してもう一度試してください</small>` : "")); };
      api(tq).then(showToday).catch(() => { if (tb && tb.isConnected) { tb.querySelector(".n").textContent = "-"; const x = tb.querySelector("[data-tst]"); if (x) x.textContent = "作れませんでした。もう一度開いてください"; } });
      tb?.querySelector("[data-rb]")?.addEventListener("click", (e) => { e.stopPropagation(); if (!confirm("かけるリストを、今のデータで作り直しますか？（並びが入れ替わります。今日かけた会社は残ります）")) return;
        tb.querySelector(".n").textContent = "…"; tb.querySelectorAll(".bl-apo, .bl-tdbd, .bl-tdht, .bl-tdnote, [data-tst]").forEach((x) => x.remove()); tb.insertAdjacentHTML("beforeend", "<small data-tst>作っています…</small>");
        api(tq + "&rebuild=1").then(showToday).catch(() => {}); });
      if (d.added) sb.querySelector('[data-mst="call"]')?.insertAdjacentHTML("beforeend", `<small class="bl-tdnote">ほかのリストから追加した ${Number(d.added).toLocaleString()}件を含む</small>`);
      //   かけるリストの内訳（2026-12-07 福井さん「かけるリストと残りの架け先の件数が合わない」）：残りの架け先＋かけられない会社＝かけるリスト。
      //   メンバー別のカードの「残りの架け先」と、没収の下見の件数も同じ式で数えている（server/db.js mcBalesStages・mcBalesCallSplitAll・mcSeizePlan）
      const nn = (x) => Number(x || 0).toLocaleString();
      if (d.cant != null) sb.querySelector('[data-mst="call"]')?.insertAdjacentHTML("beforeend", `<small class="bl-tdnote" title="かけるリストに入らない会社は、今日の分にも入らず、配ることもありません。管理者は「没収」で SF でアーカイブ／リサイクルの会社の担当を外せます（かけるリストの条件外の会社を抜くのは「条件外を抜く（全員）」）">かけるリスト <b>${nn(d.can)}</b>件・かけるリスト外 ${nn(d.cant)}件${d.cant ? `（SF でアーカイブ／リサイクル ${nn(d.cant_sf)}・かけるリストの条件外（商談の予定ありも含む） ${nn(d.cant_flow)}）` : ""}</small>`);
      const sb2 = root.querySelector("[data-mstg2]");
      if (sb2) sb2.innerHTML = `<div class="bl-mgrp"><span class="bl-mgrp-h">かけるリストの内訳</span><div class="bl-mgrp-in">${[["newlist", "新規リスト", "SF に「新規」の商談が無い会社"], ["pastlost", "過去失注リスト", "SF に「新規」の商談がある会社"]].map(card).join("")}</div></div>${[S.recycle, S.archive].map(card).join("")}`;
      root.querySelectorAll("[data-mst]").forEach((b) => b.addEventListener("click", () => { cur = m0.list_key; mode = "list"; memberF = label; fcol = oc; fval = mh.blank ? "" : mh.name; q = ""; crF = ""; sfF = ""; srcF = ""; stgF = b.dataset.mst; retMem = mh; page = 0; openList(); }));
    }).catch(() => {});
    box.querySelectorAll("[data-ms]").forEach((b) => b.addEventListener("click", () => { cur = m0.list_key; mode = "list"; memberF = label; fcol = oc; fval = mh.blank ? "" : mh.name; q = ""; crF = ""; sfF = ""; stgF = ""; srcF = b.dataset.ms; retMem = mh; page = 0; openList(); }));
  }
  // ===== 残りの架け先でない会社の没収（2026-12-07 福井さん「割り振っているかけるリストのうち、残りの架け先になっていない企業を没収。ナーチャリングと追いかけは対象外」）=====
  //   管理者だけ。下見（件数・内訳・数社の見本）→ 窓の中の確認 → 確定、の順にしか外さない（ブラウザの確認の窓は使わない）。
  //   戻すのも同じ窓から（戻す下見 → 確認 → 戻す）。tg＝{ member: 名前 } か { all: true }。after＝外した・戻したあとに画面を描き直す
  function seizeSheet(tg, after) {
    const must = !!tg.must;   // 条件外を抜く（必須の証拠がそろわない会社。かけられる会社でも抜く。2026-12-11）
    const wide = !!tg.wide || must;   // 全部抜く（ナーチャリング・追いかけ以外。かけられる会社も抜く）。must も「今日の分に入っているだけの会社は抜く」は同じ
    const who = tg.all ? "メンバー別の全員" : `${tg.member} さん`, qs = (tg.all ? "all=1" : `member=${encodeURIComponent(tg.member)}`) + (must ? "&must=1" : wide ? "&wide=1" : ""), body0 = { ...(tg.all ? { all: true } : { member: tg.member }), ...(must ? { must: true } : wide ? { wide: true } : {}) };
    const sh = sheet(`<h3 class="bl-sh-t" style="display:flex;align-items:center;gap:6px;color:#9A3412">${SEIZE_ICO}${esc(who)}の${must ? "条件外を抜く（新卒媒体・従業員100名以上・30日のお断り）" : wide ? "全部抜く（ナーチャリング・追いかけ以外）" : "没収（SF でアーカイブ／リサイクルの会社）"}</h3><div data-sz><p class="mc-note">数えています…</p></div>`);
    const box = sh.querySelector("[data-sz]"), nn = (x) => Number(x || 0).toLocaleString();
    const post = (b) => api("/api/mccall/seize", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body0, ...b, confirm: true }) });
    const btns = (l, r) => `<div style="display:flex;gap:8px;justify-content:space-between;align-items:center;margin-top:14px;flex-wrap:wrap"><span>${l || ""}</span><span style="display:flex;gap:8px">${r}</span></div>`;
    const WHY = { rej: "お断り", sf: "SF でアーカイブ／リサイクル", apo: "アポ済み", can: "かけられる", must: "必須の証拠なし" };
    const err = (e) => `<p class="mc-note" style="color:#B4441F">できませんでした：${esc(e.message)}　少し待ってから、もう一度開いてください。</p>`;
    const preview = async () => {
      box.innerHTML = '<p class="mc-note">数えています…</p>';
      let d; try { d = await api(`/api/mccall/seize?${qs}`); } catch (e) { if (box.isConnected) box.innerHTML = err(e); return; }
      if (!box.isConnected) return;
      const w = d.why || {}, k = d.keep || {}, by = d.by || {};
      const ppl = tg.all ? (d.people || []).filter((x) => (wide ? x.call : x.cant)) : [];
      const smp = tg.all ? [] : d.sample || [];
      box.innerHTML = `<p class="mc-note" style="line-height:1.9">持ち <b>${nn(d.call)}</b>件 ＝ 商談の予定・SF のアーカイブ／リサイクルに当たらない会社 <b>${nn(d.can)}</b>件 ＋ 当たる会社 <b>${nn(d.cant)}</b>件（アポ済み ${nn(w.apo)}・お断り ${nn(w.rej)}・SF でアーカイブ／リサイクル ${nn(w.sf)}）</p>
        <p class="mc-note" style="line-height:1.9">${must ? `かけるリスト ${nn(d.call)}件のうち、必須の証拠がそろわない <b style="color:#9A3412">${nn(d.n)}件</b>（新卒媒体の掲載の証拠なし ${nn((d.mustWhy || {}).evGrad)}・従業員100名以上の証拠なし ${nn((d.mustWhy || {}).evEmp)}・直近30日にコールで断られた ${nn((d.mustWhy || {}).rej30)}。1社で重なることがあります）の担当を外して、未割り振りに戻します。かけるリストに入っていてまだかけていない会社も外すので、外した人のかけるリストは作り直しになります。抜いたあとは「かけるの状態」の「全員のかけるリストをそろえる」で、条件に合う会社を全員に同じ件数ずつ配り直します。<br><a href="/api/mccall/must?csv=1" download style="color:#0d5b47;font-weight:700">かけるリストの証拠の一覧（CSV：会社ごとの新卒媒体と URL・従業員数と出どころ・30日の断り）</a>`
          : wide ? `かけるリスト ${nn(d.call)}件のうち <b style="color:#9A3412">${nn(d.n)}件</b>（かけられる ${nn(by.can)}・お断り ${nn(by.rej)}・SF の状態 ${nn(by.sf)}）の担当を外して、未割り振りに戻します。かけるリストに入っていてまだかけていない会社も外すので、外した人のかけるリストは作り直しになります。`
          : `かけられない ${nn(d.cant)}件のうち <b style="color:#9A3412">${nn(d.n)}件</b>（お断り ${nn(by.rej)}・SF の状態 ${nn(by.sf)}）の担当を外して、未割り振りに戻します。`}<br>
          外さない会社：アポを取った会社 ${nn(k.apo)}・${wide ? "今日かけた会社" : "かけるリストに入っている／今日かけた会社"} ${nn(k.today)}・追いかけ（次回アクション・掛け直しの予定あり）${nn(k.follow)}・ナーチャリング ${nn(k.nurture)}${k.other ? `・数えている間に変わった会社 ${nn(k.other)}` : ""}</p>
        ${ppl.length ? `<div class="mc-note" style="line-height:1.8;max-height:180px;overflow:auto;border:1px solid #E3EEEF;border-radius:10px;padding:6px 10px">${ppl.map((x) => `<div style="display:flex;justify-content:space-between;gap:10px"><span>${esc(x.name)}</span><span>${wide ? `かけるリスト ${nn(x.call)}件` : `かけられない ${nn(x.cant)}件`} → 外す <b>${nn(x.n)}</b>件</span></div>`).join("")}</div>` : ""}
        ${smp.length ? `<p class="mc-note" style="line-height:1.8">外す会社の例：${smp.map((x) => `${esc(x.co || "（会社名なし）")}（${x.mw ? esc(x.mw) : WHY[x.why] || ""}${x.other ? "・ほかのリスト" : ""}）`).join("、")}${d.n > smp.length ? ` ほか ${nn(d.n - smp.length)}件` : ""}</p>` : ""}
        <p class="mc-note" style="line-height:1.8">外すのは担当だけです。リード・架電の記録は消えません。あとから「戻す」で元の担当（渡した印・配った印も）に戻せます。ただし、外したあとにほかの人に配られた会社は戻りません。</p>
        ${btns(`<button type="button" class="mt-btn ghost" data-szundo>前に没収した会社を戻す…</button>`, `<button type="button" class="mt-btn ghost" data-szno>やめる</button><button type="button" class="mt-btn" data-szgo ${d.n ? "" : "disabled"} style="background:#B4441F">${d.n ? `${nn(d.n)}件を${wide ? "抜く" : "没収する"}…` : "没収する会社はありません"}</button>`)}<div data-szc></div>`;
      box.querySelector("[data-szno]").onclick = closeSheet;
      box.querySelector("[data-szundo]").onclick = undoPreview;
      //   確認（窓の中）：もう一度件数を見せて、確定のボタンを押したときだけ外す。下見の件数（expect）を一緒に送り、下見のあとに変わっていたら外さない
      box.querySelector("[data-szgo]").onclick = () => {
        const c = box.querySelector("[data-szc]");
        c.innerHTML = `<div style="margin-top:12px;padding:10px 12px;border:1px solid #F8D7BF;background:#FFF4EC;border-radius:12px"><p class="mc-note" style="margin:0 0 8px;color:#9A3412;font-weight:700">${esc(who)}の ${nn(d.n)}件の担当を外して、未割り振りに戻します。よろしいですか？</p>
          <div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" class="mt-btn ghost" data-szback>戻る</button><button type="button" class="mt-btn" data-szok style="background:#B4441F">外す（${nn(d.n)}件）</button></div></div>`;
        c.querySelector("[data-szback]").onclick = () => { c.innerHTML = ""; };
        c.querySelector("[data-szok]").onclick = async (ev) => { const b = ev.currentTarget; b.disabled = true; b.textContent = "外しています…";
          let r; try { r = await post({ expect: d.n }); }
          catch (e) { c.innerHTML = `<p class="mc-note" style="color:#B4441F;margin-top:10px">${esc(e.message)}</p>${/変わりました/.test(e.message) ? btns("", '<button type="button" class="mt-btn" data-szre>下見し直す</button>') : ""}`; c.querySelector("[data-szre]")?.addEventListener("click", preview); return; }
          if (!box.isConnected) return;
          box.innerHTML = `<p class="mc-note" style="line-height:1.9"><b>${nn(r.released)}件</b>の担当を外して、未割り振りに戻しました。${tg.all ? `（${(r.people || []).filter((x) => x.released).map((x) => `${esc(x.name)} ${nn(x.released)}件`).join("・") || "外した人なし"}）` : ""}<br>戻すときは、この窓をもう一度開いて「前に没収した会社を戻す」を押してください。</p>
            ${btns(`<button type="button" class="mt-btn ghost" data-szundo>戻す…</button>`, '<button type="button" class="mt-btn" data-szclose>閉じる</button>')}`;
          box.querySelector("[data-szundo]").onclick = undoPreview; box.querySelector("[data-szclose]").onclick = closeSheet;
          if (after) after(); };
      };
    };
    //   戻す：下見（戻せる件数・ほかの人に配られて戻せない件数）→ 窓の中の確認 → 戻す
    const undoPreview = async () => {
      box.innerHTML = '<p class="mc-note">数えています…</p>';
      let d; try { d = await api(`/api/mccall/seize?undo=1&${qs}`); } catch (e) { if (box.isConnected) box.innerHTML = err(e); return; }
      if (!box.isConnected) return;
      box.innerHTML = `<p class="mc-note" style="line-height:1.9">没収で外した会社のうち、<b>${nn(d.n)}件</b>を元の担当に戻せます（渡した印・配った印も入れ直します）。${d.gone ? `<br>${nn(d.gone)}件は、外したあとにほかの人に配られたので戻しません。` : ""}</p>
        ${tg.all && (d.people || []).length ? `<div class="mc-note" style="line-height:1.8;max-height:160px;overflow:auto">${d.people.map((x) => `<div>${esc(x.name)}：戻せる ${nn(x.n)}件${x.gone ? `・戻せない ${nn(x.gone)}件` : ""}</div>`).join("")}</div>` : ""}
        ${btns(`<button type="button" class="mt-btn ghost" data-szpv>没収の下見に戻る</button>`, `<button type="button" class="mt-btn" data-szuok ${d.n ? "" : "disabled"}>${d.n ? `${nn(d.n)}件を戻す` : "戻す会社はありません"}</button>`)}`;
      box.querySelector("[data-szpv]").onclick = preview;
      box.querySelector("[data-szuok]").onclick = async (ev) => { const b = ev.currentTarget;
        if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = `もう一度押すと ${nn(d.n)}件を戻します`; return; }   // 窓の中の確認（2回押し）
        b.disabled = true; b.textContent = "戻しています…";
        let r; try { r = await post({ undo: true, expect: d.n }); } catch (e) { box.insertAdjacentHTML("beforeend", `<p class="mc-note" style="color:#B4441F">${esc(e.message)}</p>`); b.disabled = false; b.textContent = "下見し直す"; b.onclick = undoPreview; return; }
        if (!box.isConnected) return;
        box.innerHTML = `<p class="mc-note" style="line-height:1.9"><b>${nn(r.n)}件</b>を元の担当に戻しました。</p>${btns("", '<button type="button" class="mt-btn" data-szclose>閉じる</button>')}`;
        box.querySelector("[data-szclose]").onclick = closeSheet;
        if (after) after(); };
    };
    preview();
  }
  // ===== その人のかけるリストに会社を追加する（2026-11-25 福井さん「個人が持っているリストに特定の企業・リードを追加できるイメージ」）=====
  //   表で選んだ会社（どのリストでも）を、選んだ人のかけるリストに足す。足した会社はその人の担当になり、
  //   メンバーの画面のかけるリスト（件数・表）と今日かけるリストに入る（今日かけるリストは1日50件まで。ホット度の判定が無い取り込んだばかりの会社でも入るように）。
  //   外すのも同じ画面から（選んだ会社をかけるリストから外す）
  async function addSheet() {
    if (!selRows.size) { alert("追加する会社を、表の左のチェックで選んでください（ページをまたいで選べます）"); return; }
    if (members == null) { try { members = (await api("/api/mochica/bales/members")).members; } catch { members = null; } }
    let names = Array.isArray(members) && members.length ? members : [];
    if (!names.length) { const m0 = mainList(), oc = ownerCol(m0); if (m0 && oc) { try { names = ((await api(`/api/mochica/bales/lists/${encodeURIComponent(m0.list_key)}/values?col=${encodeURIComponent(oc)}`)).items || []).map((o) => o.v); } catch {} } }
    names = memUniq(names.filter((v) => v && v !== "-"));   // 同じ人を2回並べない（2026-12-08）
    if (!names.length) { alert("追加できる人がいません。リスト管理の「メンバー追加」で選んでください。"); return; }
    const n = selRows.size, items = [...selRows].map(pairOf);
    // メンバーの画面から開いた表なら、その人を先に選んでおく
    const pre = retMem && !retMem.blank ? names.indexOf(retMem.name) : -1;
    const sh = sheet(`<h3 class="bl-sh-t">かけるリストに追加</h3>
      <p class="mc-note" style="line-height:1.8">選んだ <b>${n.toLocaleString()}社</b> を、選んだ人のかけるリストに足します（その人の担当になります。kinbot の中だけで、Bales の所有者は変えません）。ほかの人に追加していた会社は付け替わります。<br>かけるリストにも入ります（1日50件まで。今日のリストがもうできていれば、かけるリストにも足します）。</p>
      <label class="mc-note" style="display:block;margin:12px 0 4px;font-weight:800">だれのかけるリストに</label><div class="bl-mpick" data-hm>${names.map((nm, i) => `<label><input type="radio" name="blho" value="${i}" ${i === pre ? "checked" : ""}><span>${esc(nm)}</span></label>`).join("")}</div>
      <div style="display:flex;gap:8px;justify-content:space-between;align-items:center;margin-top:14px"><button type="button" class="mt-btn ghost" data-hrm title="この画面で前に追加した会社だけが外れます（Bales の所有者の会社はそのまま）">選んだ会社をかけるリストから外す</button><button type="button" class="mt-btn" data-hgo>追加する</button></div>`);
    sh.querySelector("[data-hgo]").addEventListener("click", async (e) => {
      const btn = e.currentTarget; const pi = (sh.querySelector('input[name="blho"]:checked') || {}).value;
      if (pi == null) { alert("だれのかけるリストに追加するか選んでください"); return; }
      const nm = names[Number(pi)];
      btn.disabled = true; btn.textContent = "追加しています…";
      try { const email = await repEmail(nm);
        const r = await api("/api/mochica/bales/handoff", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ member: nm, email, items }) });
        // 手持ちの上限は 2026-12-10 になくした（サーバーは全部足す）。古いサーバーが over を返したときだけ知らせる
        const ov = Number(r.over || 0), cap = Number(r.cap || 300), miss = n - Number(r.n || 0) - ov;
        const gm = gateMsg(r);
        if (gm && !Number(r.n || 0)) { alert(gm); btn.disabled = false; btn.textContent = "追加する"; return; }
        if (ov && !Number(r.n || 0)) { alert(`${nm} の手持ちは ${Number(r.hold || 0).toLocaleString()}件で、上限 ${cap}件に届いているため追加できませんでした。\n先に手持ちを減らすか、ほかの人に追加してください。`); btn.disabled = false; btn.textContent = "追加する"; return; }
        closeSheet(); selRows.clear();
        alert(`${gm ? `${gm}

` : ""}${nm} のかけるリストに ${Number(r.n || 0).toLocaleString()}社を追加しました。${r.today ? `\nかけるリストにも ${r.today}件を足しました。` : "\nかけるリストには、次に作るとき（明日、または作り直しの印を押したとき）から入ります。"}${ov ? `\n手持ちの上限 ${cap}件に届くため、${ov.toLocaleString()}社は追加しませんでした（見込みアポの高い順に、空きの分だけ足しています）。` : ""}${miss > 0 ? `\n${miss.toLocaleString()}社は、いまの取り込みに無かったので追加できませんでした。` : ""}`);
        detail(); }
      catch (er) { alert("追加できませんでした：" + er.message); btn.disabled = false; btn.textContent = "追加する"; }
    });
    sh.querySelector("[data-hrm]").addEventListener("click", async (e) => {
      if (!confirm(`選んだ ${n.toLocaleString()}社のうち、かけるリストに追加していた会社を外しますか？\n担当が外れ、明日からかけるリストにも入らなくなります（リードは消えません）。`)) return;
      const btn = e.currentTarget; btn.disabled = true;
      try { const r = await api("/api/mochica/bales/handoff/remove", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items }) });
        closeSheet(); selRows.clear(); alert(Number(r.n || 0) ? `外しました（担当を外した ${Number(r.n).toLocaleString()}件）` : "選んだ会社の中に、かけるリストに追加した会社はありませんでした"); detail(); }
      catch (er) { alert("外せませんでした：" + er.message); btn.disabled = false; }
    });
  }
  // ===== リードを作る（2026-12-08 福井さん「リスト管理からリード追加作成」）=====
  //   会社を1社ずつ手で入れて、選んだ人のかけるリストに入れる。作る先は MOCHICALL だけ（SF には作らない）。
  //   生リードの「手で作ったリード」に1行足し、いつもの「かけるリストに追加」と同じく担当にして今日の分にも足す（server/mcleadnew.js）
  async function newLeadSheet(after) {
    if (members == null) { try { members = (await api("/api/mochica/bales/members")).members; } catch { members = null; } }
    const names = (Array.isArray(members) ? members : []).filter((v) => v && v !== "-");
    if (!names.length) { alert("入れる先のメンバーがいません。メンバー管理でメンバーを足してから、もう一度押してください。"); return; }
    const F = [["company", "会社名", true, "株式会社〇〇"], ["phone", "電話番号", false, "03-1234-5678（メールがあれば空でも可）"], ["person", "担当者名"], ["title", "役職"], ["dept", "部署"], ["personalTel", "担当者の電話"],
      ["email", "メール", false, "taro@example.co.jp"], ["url", "会社 URL", false, "https://example.co.jp"], ["industry", "業種"], ["address", "住所", false, "", true], ["leadSource", "リードソース", false, "手入力"]];
    const sh = sheet(`<h3 class="bl-sh-t">リードを作る</h3>
      <p class="mc-note" style="line-height:1.8;margin-top:0">1社ずつ手で入れて、選んだ人のかけるリストに入れます（MOCHICALL の中だけ。SF にはリードを作りません）。<br>もうある会社（会社名と電話などが同じ）は作れません。アプローチ禁止に当たったときは当たった相手を出すので、確かめてから作ってください。作ったリードは、生リードの「手で作ったリード」に入ります。</p>
      <form data-nl novalidate><div class="bl-nl">${F.map(([k, l, req, ph, wide]) => `<label class="${wide ? "wide" : ""}"><span class="lt">${l}${req ? '<span class="req">必須</span>' : ""}</span><input name="${k}" ${req ? "required" : ""} maxlength="${k === "address" || k === "url" ? 300 : k === "company" ? 200 : 100}" placeholder="${esc(ph || "")}" autocomplete="off" ${k === "phone" || k === "personalTel" ? 'inputmode="tel"' : k === "email" ? 'inputmode="email"' : ""}></label>`).join("")}
        <label class="wide">メモ<textarea name="memo" rows="2" maxlength="1000" placeholder="どこで知った会社か・聞いておきたいことなど"></textarea></label></div>
      <label class="mc-note" style="display:block;margin:12px 0 4px;font-weight:800">だれのかけるリストに入れるか<span class="req" style="color:#0d5b47;font-size:11px;margin-left:4px">必須</span></label><div class="bl-mpick" data-nlm>${names.map((nm, i) => `<label><input type="radio" name="blnl" value="${i}"><span>${esc(nm)}</span></label>`).join("")}</div>
      <p class="bl-nl-err" data-nlerr role="alert"></p>
      <div class="bl-nl-ban" data-nlban hidden></div>
      <div style="display:flex;justify-content:flex-end;margin-top:8px"><button type="submit" class="mt-btn" data-nlgo>作って入れる</button></div></form>`);
    const form = sh.querySelector("[data-nl]"), err = sh.querySelector("[data-nlerr]"), go = sh.querySelector("[data-nlgo]"), banBox = sh.querySelector("[data-nlban]");
    setTimeout(() => { const c = form.querySelector('input[name="company"]'); if (c) c.focus(); }, 0);
    // アプローチ禁止に当たったら、当たった相手を見せて、人が確かめたら作る（2026-12-08 福井さん「疑いがあっても確認してOKなら作れて、かけられるように」）。
    //   確かめた種類（ban：禁止の名簿／sheet：企業リストのシート）を覚えて送り直す。会社名・電話を変えたら確かめ直し
    const conf = new Set();
    const banHide = () => { conf.clear(); banBox.hidden = true; banBox.innerHTML = ""; };
    for (const k of ["company", "phone", "personalTel"]) { const el = form.querySelector(`input[name="${k}"]`); if (el) el.addEventListener("input", () => { if (conf.size || !banBox.hidden) banHide(); }); }
    const banShow = (s) => {
      const items = Array.isArray(s.items) ? s.items : [];
      banBox.innerHTML = `<div class="bl-nl-ban-h"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M12 3.5 2.8 19.5h18.4Z" fill="none" stroke="#A8322A" stroke-width="2" stroke-linejoin="round"/><path d="M12 10v4.2" stroke="#A8322A" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="17" r="1.2" fill="#A8322A"/></svg>アプローチ禁止の疑いがあります</div>
        <ul>${items.map((x) => `<li><b>${esc(x.company || "（会社名なし）")}</b><span>${esc(x.source || "")}${x.by ? `・${esc(x.by)}で一致` : ""}${x.reason ? `・理由：${esc(x.reason)}` : ""}</span></li>`).join("")}</ul>
        <p class="mc-note" style="margin:6px 0">入れた会社と別の会社か、禁止が当てはまらないことを確かめてから作ってください。作ると、この会社は MOCHICALL で電話できるようになります（kincall など、ほかでは今までどおり止まります）。</p>
        <label class="bl-nl-ban-ok"><input type="checkbox" data-nlbanck>確かめました。禁止の会社ではありません</label>
        <div style="display:flex;justify-content:flex-end;margin-top:6px"><button type="button" class="mt-btn" data-nlbango disabled>確かめたので作る</button></div>`;
      banBox.hidden = false;
      const ck = banBox.querySelector("[data-nlbanck]"), bg = banBox.querySelector("[data-nlbango]");
      ck.addEventListener("change", () => { bg.disabled = !ck.checked; });
      bg.addEventListener("click", () => { conf.add(s.kind === "sheet" ? "sheet" : "ban"); form.requestSubmit(); });
    };
    form.addEventListener("submit", async (e) => {
      e.preventDefault(); err.textContent = ""; banBox.hidden = true;
      const v = Object.fromEntries([...new FormData(form).entries()].map(([k, x]) => [k, String(x).trim()]));
      if (!v.company) { err.textContent = "会社名を入れてください"; form.company.focus(); return; }
      //   メールがあれば電話は空でもよい（server/mcleadnew.js と同じ決まり）。入れた電話は9けた以上か確かめる
      const pd = String(v.phone || "").replace(/[^0-9０-９]/g, "").length;
      if (pd ? pd < 9 : !v.email) { err.textContent = pd ? "電話番号を入れてください（市外局番から、9けた以上）" : "電話番号かメールアドレスのどちらかを入れてください"; form.phone.focus(); return; }
      const pi = (sh.querySelector('input[name="blnl"]:checked') || {}).value;
      if (pi == null) { err.textContent = "だれのかけるリストに入れるかを選んでください"; return; }
      const nm = names[Number(pi)];
      go.disabled = true; go.textContent = "作っています…";
      try {
        const memberEmail = await repEmail(nm).catch(() => "");
        const r = await api("/api/mccall/lead-new", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...v, blnl: undefined, member: nm, memberEmail, banOk: [...conf] }) });
        closeSheet();
        alert(`「${r.company}」を作り、${nm} さんのかけるリストに入れました。${r.today ? "\nかけるリストにも足しました。" : "\nかけるリストには、次に作るとき（明日、または作り直したとき）から入ります。"}`);
        if (after) after();
      } catch (er) {
        const bs = er.data && er.data.banSuspect;
        if (bs) banShow(bs); else err.textContent = er.message || "作れませんでした。もう一度押してください";
        go.disabled = false; go.textContent = "作って入れる"; }
    });
  }
  // ステージ別 → メンバーごとの件数。メンバーを押すと、その人のそのステージのリードの表
  async function stageView(root) {
    headActs(null);
    const m0 = mainList(); const oc = ownerCol(m0); const st = STG.find(([k]) => k === stgHome) || [stgHome, stgHome, ""];
    root.innerHTML = `<div class="bl-home"><button type="button" class="bl-back" data-sback>‹ リスト管理に戻る</button>
      <div class="bl-home-h"><h2>${esc(st[1])}<small style="font-size:12px;font-weight:600;color:#5C7377;margin-left:8px">メンバー別・${esc(st[2])}</small></h2></div>
      <div class="bl-lgrid" data-stmem><div class="mc-note">読み込んでいます…</div></div></div>`;
    root.querySelector("[data-sback]").addEventListener("click", () => goHome());
    if (!m0) return;
    const k = encodeURIComponent(m0.list_key);
    let tot = 0, vals = [], tApo = [0, 0, 0];
    try { const d = await api(`/api/mochica/bales/lists/${k}/stages`); tot = Number(d[stgHome] || 0); tApo = [d[`${stgHome}_apo`], d[`${stgHome}_called`], d[`${stgHome}_conn`]]; } catch {}
    let blank = 0, bApo = [0, 0, undefined]; try { if (oc) { const d = await api(`/api/mochica/bales/lists/${k}/values?col=${encodeURIComponent(oc)}&stg=${encodeURIComponent(stgHome)}&blank=1`); vals = d.items || []; blank = d.blank || 0; bApo = [d.blankApo, d.blankCalled, d.blankConn]; } } catch {}
    if (members == null) { try { members = (await api("/api/mochica/bales/members")).members; } catch { members = null; } }
    const box = root.querySelector("[data-stmem]"); if (!box || !root.isConnected || mode !== "stage") return;
    // メンバー別で選んだ人がいればその人たち（0件でも出す）、いなければ件数のある人全員
    //   同じ人は1枚だけ（2026-12-08 福井さん「ドッペルゲンガー」）：空白だけ違う名前はまとめて件数を足す（memMerge）
    vals = memMerge(vals);
    const shown = Array.isArray(members) && members.length ? memUniq(members).map((nm) => vals.find((v) => memKey(v.v) === memKey(nm)) || { v: nm, n: 0 }) : vals;
    box.innerHTML = `<button type="button" class="bl-lc main stg ${esc(stgHome)}" data-stall><b>全員</b><span class="n">${tot.toLocaleString()}<small>件</small></span>${rate3(...tApo)}<small>${esc(m0.name || "")} から</small></button>`
      + (shown.length ? shown.map((v) => `<button type="button" class="bl-lc mem stg ${esc(stgHome)}" data-stm="${esc(v.v)}"><span class="av">${esc(String(v.v).replace(/\s/g, "").slice(0, 1))}</span><b>${esc(v.v)}</b><span class="n">${Number(v.n || 0).toLocaleString()}<small>件</small></span>${rate3(v.apo, v.called, v.conn)}<small>${esc(st[1])}</small></button>`).join("")
        : `<div class="mc-note">${oc ? "このステージのリードを持っているメンバーがいません。" : "リストに「所有者」の列が無いので、メンバーに分けられません。"}</div>`)
      // アーカイブの中に「MOCHICAユーザー」のカード（ほかの表・件数からは省いている人たち）（2026-11-23 田中さん）
      + (stgHome === "archive" && m0.user_hidden ? `<button type="button" class="bl-lc mem stg archive mcu" data-stmcu><span class="av">M</span><b>MOCHICAユーザー</b><span class="n">${Number(m0.user_hidden).toLocaleString()}<small>件</small></span><small>SF で商談名に「新規」・受注処理完了</small></button>` : "")
      // アーカイブの中に「対象外」のカード（一旦、従業員数99名以下）（2026-11-23 田中さん）
      + (stgHome === "archive" && m0.out_hidden ? `<button type="button" class="bl-lc mem stg archive mcu" data-stout><span class="av">外</span><b>対象外</b><span class="n">${Number(m0.out_hidden).toLocaleString()}<small>件</small></span><small>従業員数99名以下</small></button>` : "")
      // アーカイブの中に「アプローチ禁止」のカード（シート「②企業リスト_All」の企業名に当たるリード）（2026-11-23 田中さん）
      + (stgHome === "archive" ? `<div class="bl-lc mem stg archive mcu" role="button" tabindex="0" data-stng><span class="av">禁</span><b>アプローチ禁止</b><span class="n">${Number(m0.ng_hidden || 0).toLocaleString()}<small>件</small></span><small>シート「②企業リスト_All」の企業名</small><button type="button" class="bl-duplk" data-ngre style="margin:4px 0 0">シートを読み直す</button></div>` : "")
      + (oc && blank ? `<button type="button" class="bl-lc mem none stg ${esc(stgHome)}" data-stnone><span class="av">−</span><b>未割り振り</b><span class="n">${blank.toLocaleString()}<small>件</small></span>${rate3(...bApo)}<small>${esc(st[1])}・所有者なし</small></button>` : "");
    const open = (who, none) => { cur = m0.list_key; mode = "list"; memberF = none ? "未割り振り" : who; fcol = who || none ? oc : ""; fval = none ? "" : who; q = ""; crF = ""; sfF = ""; srcF = ""; stgF = stgHome; retStage = stgHome; page = 0; openList(); };
    box.querySelector("[data-stall]").addEventListener("click", () => open(""));
    box.querySelectorAll("[data-stm]").forEach((b) => b.addEventListener("click", () => open(b.dataset.stm)));
    const nb = box.querySelector("[data-stnone]"); if (nb) nb.addEventListener("click", () => open("", true));
    const ng = box.querySelector("[data-stng]"); if (ng) ng.addEventListener("click", (e) => { if (e.target.closest("[data-ngre]")) return; cur = m0.list_key; mode = "list"; memberF = ""; fcol = ""; fval = ""; q = ""; crF = ""; sfF = ""; srcF = ""; stgF = "ng"; retStage = stgHome; page = 0; openList(); });
    const ngr = box.querySelector("[data-ngre]"); if (ngr) ngr.addEventListener("click", async (e) => { e.stopPropagation(); ngr.disabled = true; ngr.textContent = "読み直しています…";
      try { const d = await api("/api/mochica/bales/ng/refresh", { method: "POST" }); lists = (await api("/api/mochica/bales/lists")).items || lists; alert(`アプローチ禁止企業 ${d.names}社を読みました。当たったリード：${d.hits}件`); stageView(root); }
      catch (er) { alert(er.message); ngr.disabled = false; ngr.textContent = "シートを読み直す"; } });
    const ou = box.querySelector("[data-stout]"); if (ou) ou.addEventListener("click", () => { cur = m0.list_key; mode = "list"; memberF = ""; fcol = ""; fval = ""; q = ""; crF = ""; sfF = ""; srcF = ""; stgF = "out"; retStage = stgHome; page = 0; openList(); });
    const mu = box.querySelector("[data-stmcu]"); if (mu) mu.addEventListener("click", () => { cur = m0.list_key; mode = "list"; memberF = ""; fcol = ""; fval = ""; q = ""; crF = ""; sfF = ""; srcF = ""; stgF = "mcuser"; retStage = stgHome; page = 0; openList(); });
  }
  // 架けるリスト・温度・グループ → メンバーごとの件数（2026-12-01 福井さん「ナーチャリングのメンバーごとに見るの画面を、グループと温度とかけるリストにも」）。
  //   形はステージ別（stageView）と同じ：全員・メンバー・未割り振りのカード。押すと、その人の分の表（戻るとこの画面へ）。
  //   架けるリスト・温度は所有者（kinbot の割り振り → 無ければ BALES の所有者）、グループはグループのカードと同じ担当（kinbot の割り振り → 無ければ引き継ぎ先）で分ける
  async function mvView(root) {
    headActs(null);
    const mv = mvHome, m0 = mainList(), oc = ownerCol(m0), grp = mv.kind === "grp";
    const H = mv.kind === "hot" ? HOTS.find(([k]) => k === mv.key) || [mv.key, mv.key, ""] : null;
    const title = grp ? mv.name : H ? H[1] : "架けるリスト";
    const base = mv.call ? "架けるリスト" : "統合リード";
    const sub = grp ? "グループ・担当（kinbot で割り振った人 → 無ければ引き継ぎ先）で分けています" : `${H ? `${base}のうち${H[2]}` : "統合リードのうち、架けるリストの会社"}・所有者（kinbot で割り振った人 → 無ければ BALES の所有者）で分けています`;
    const cls = grp ? "grp" : H ? `hotc ${esc(mv.key)}` : "uni call";
    root.innerHTML = `<div class="bl-home"><button type="button" class="bl-back" data-mvback>‹ リスト管理に戻る</button>
      <div class="bl-home-h"><h2>${H ? `<i class="bl-hdot ${esc(mv.key)}" style="margin-right:6px"></i>` : ""}${esc(title)}<small style="font-size:12px;font-weight:600;color:#5C7377;margin-left:8px">メンバー別・${esc(sub)}</small></h2></div>
      <div class="bl-lgrid" data-mvmem><div class="mc-note">読み込んでいます…</div></div></div>`;
    root.querySelector("[data-mvback]").addEventListener("click", () => goHome());
    const box0 = root.querySelector("[data-mvmem]");
    if (!m0) { box0.innerHTML = '<div class="mc-note">まだ取り込んだリストがありません。リスト管理に戻って、リストを取り込んでください。</div>'; return; }
    if (!grp && !oc) { box0.innerHTML = '<div class="mc-note">リストに「所有者」の列が無いので、メンバーに分けられません。</div>'; return; }
    let d; try { d = grp ? await api(`/api/mccall/cuts/groups/${encodeURIComponent(mv.key)}/members`)
      : await api(`/api/mochica/bales/tiers/members?col=${encodeURIComponent(oc)}&hot=${encodeURIComponent(H ? mv.key : "")}&call=${mv.call ? 1 : 0}`); }
    catch (e) { if (box0.isConnected) box0.innerHTML = `<div class="mc-note">メンバーごとに数えられませんでした：${esc(e.message)}　少し待ってから、もう一度開いてください。</div>`; return; }
    if (members == null) { try { members = (await api("/api/mochica/bales/members")).members; } catch { members = null; } }
    const box = root.querySelector("[data-mvmem]"); if (!box || !root.isConnected || mode !== "mview" || mvHome !== mv) return;
    // メンバー別で選んだ人（0件でも出す）＋その人たち以外で件数のある人（合計が全員とそろうように。ステージ別は選んだ人だけ）
    //   同じ人は1枚だけ（2026-12-08 福井さん「ドッペルゲンガー」）：空白だけ違う名前はまとめて件数を足す（memMerge）
    const vals = memMerge(d.items || []), roster = memUniq(Array.isArray(members) && members.length ? members : []), rk = new Set(roster.map(memKey));
    const shown = [...roster.map((nm) => vals.find((v) => memKey(v.v) === memKey(nm)) || { v: nm, n: 0 }), ...vals.filter((v) => !rk.has(memKey(v.v)))];
    const tot = grp ? d.bales || {} : d.total || {}, bl = d.blank || {};
    const lbl = grp ? "グループ" : H ? H[1] : "架けるリスト";
    const allNote = grp ? `グループ全体 ${Number(d.n || 0).toLocaleString()}件${Number(d.n || 0) > Number(tot.n || 0) ? `（リスト管理の行が無い ${(Number(d.n) - Number(tot.n || 0)).toLocaleString()}件は表に出ません）` : ""}` : `${base}から`;
    box.innerHTML = `<button type="button" class="bl-lc main ${cls}" data-mvall><b>全員</b><span class="n">${Number(tot.n || 0).toLocaleString()}<small>件</small></span>${rate3(tot.apo, tot.called, tot.conn)}<small>${esc(allNote)}</small></button>`
      + (shown.length ? shown.map((v) => `<button type="button" class="bl-lc mem ${cls}" data-mvm="${esc(v.v)}"><span class="av">${esc(String(v.v).replace(/\s/g, "").slice(0, 1))}</span><b>${esc(v.v)}</b><span class="n">${Number(v.n || 0).toLocaleString()}<small>件</small></span>${rate3(v.apo, v.called, v.conn)}<small>${esc(lbl)}</small></button>`).join("")
        : `<div class="mc-note">${grp ? "このグループの会社を担当しているメンバーがいません。" : "この中のリードを持っているメンバーがいません。"}</div>`)
      + (Number(bl.n || 0) ? `<button type="button" class="bl-lc mem none ${cls}" data-mvnone><span class="av">−</span><b>未割り振り</b><span class="n">${Number(bl.n).toLocaleString()}<small>件</small></span>${rate3(bl.apo, bl.called, bl.conn)}<small>${esc(lbl)}・${grp ? "担当なし" : "所有者なし"}</small></button>` : "");
    const open = (who, none) => { cur = m0.list_key; mode = "list"; q = ""; crF = ""; sfF = ""; srcF = ""; stgF = ""; tierF = ""; page = 0;
      memberF = none ? "未割り振り" : who;
      if (grp) { grpF = String(mv.key); gwF = none ? "__none__" : who; uniF = ""; hotF = ""; fcol = ""; fval = ""; }
      else { grpF = ""; gwF = ""; uniF = mv.call ? "mql" : "1"; hotF = H ? mv.key : ""; fcol = who || none ? oc : ""; fval = none ? "" : who; }
      retMv = mv; openList(); };
    box.querySelector("[data-mvall]").addEventListener("click", () => open(""));
    box.querySelectorAll("[data-mvm]").forEach((b) => b.addEventListener("click", () => open(b.dataset.mvm)));
    box.querySelector("[data-mvnone]")?.addEventListener("click", () => open("", true));
  }
  // ===== 見張りの1日分：誰が・どこに・何件・どんな結果だったか（2026-11-15 田中さん「インターン生の架電を分析したい」）=====
  const jstDay = (t = Date.now()) => new Date(t + 9 * 3600000).toISOString().slice(0, 10);
  async function feedDetail() {
    const box = $("blMain"); const f = feeds.find((x) => x.feed === cur); if (!box || !f) return; if (!fday) fday = jstDay();
    box.innerHTML = '<div class="mc-note">読み込んでいます…</div>';
    let r; try { r = await api(`/api/mochica/bales/feeds/${encodeURIComponent(cur)}/day?date=${fday}`); } catch (e) { box.innerHTML = `<div class="mc-note">読めませんでした：${esc(e.message)}</div>`; return; }
    if ($("blMain") !== box) return;
    // 見出しの結びつきが無いときは、中身の項目名から見当をつける（会社・担当・結果・日時）
    let view = f.view || [];
    if (!view.length && r.items.length) { const ks = Object.keys(r.items[0]).filter((k) => !/^__/.test(k) && !/(^|\.)(id|_id|uuid|client_id)$/i.test(k));
      const pick = (re) => ks.find((k) => re.test(k)); const guess = [[r.tkey, "日時"], [pick(/user.*name|operator.*name|owner.*name/i), "担当"], [pick(/compan.*name|company/i), "会社名"], [pick(/result.*name|result|status/i), "結果"]].filter(([k]) => k);
      view = guess.map(([key, label]) => ({ key, label })); for (const k of ks) { if (view.length >= 6) break; if (!view.some((v) => v.key === k)) view.push({ key: k, label: labelOf(k) }); } }
    const vk = (re) => (view.find((v) => re.test(v.label)) || {}).key;
    const kWho = vk(/担当|架電者|ユーザー|所有者|オペレーター|コール者|発信者|実施者/), kRes = vk(/結果|ステータス/), kCo = vk(/会社/), kT = r.tkey;
    const it = r.items.map((d) => ({ d, who: kWho ? String(valOf(d, kWho) || "（不明）") : "（不明）", res: kRes ? String(valOf(d, kRes) || "（なし）") : "", co: kCo ? String(valOf(d, kCo) || "") : "", t: kT ? new Date(d[kT]) : null })).sort((a, b) => (b.t || 0) - (a.t || 0));
    const cnt = (arr, k) => { const m = new Map(); for (const x of arr) m.set(x[k], (m.get(x[k]) || 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1]); };
    const people = cnt(it, "who"); const results = kRes ? cnt(it, "res") : [];
    const hm = (t) => (t && !isNaN(t) ? `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}` : "");
    const hours = Array.from({ length: 11 }, (_, i) => 9 + i).map((h) => [h, it.filter((x) => x.t && x.t.getHours() === h).length]); const hmax = Math.max(1, ...hours.map((h) => h[1]));
    const shift = (n) => { const d = new Date(`${fday}T00:00:00+09:00`); d.setTime(d.getTime() + n * 86400000); fday = jstDay(d.getTime()); feedDetail(); };
    const resChips = (arr) => arr.map(([k, n]) => `<span class="bl-rc">${esc(k)} <b>${n}</b></span>`).join("");
    box.innerHTML = `<div class="bl-head"><div><h3>${esc(f.name)}</h3><small>${f.last_sync ? `最後に読んだ：${esc(dt(f.last_sync))}（新しい ${f.last_new || 0}件）・平日10〜19時に10分ごと` : "まだ読んでいません"}${f.src ? ` ・ 読んでいる一覧：${esc(String(f.src).replace(/^https?:\/\/[^/]+/, ""))}` : ""}</small></div>
        <div class="bl-acts"><button type="button" class="mt-btn ghost" data-dd="-1">前の日</button><input type="date" class="bl-date" data-day value="${fday}"><button type="button" class="mt-btn ghost" data-dd="1">次の日</button><button type="button" class="mt-btn ghost" data-dd="0">今日</button><button type="button" class="mt-btn ghost bl-del" data-fdel>外す</button></div></div>
      <div class="bl-mets"><div><small>架電の数</small><b>${it.length.toLocaleString()}</b></div><div><small>架電した人</small><b>${people.length}</b></div><div><small>架電した会社</small><b>${new Set(it.map((x) => x.co).filter(Boolean)).size.toLocaleString()}</b></div><div><small>結果の種類</small><b>${results.length}</b></div><div><small>見張りの全部</small><b>${Number(f.total || 0).toLocaleString()}</b></div></div>
      ${r.sort === "none" ? '<div class="bl-diag">Bales の一覧を「最終架電日時の新しい順」で読めませんでした。今日かけたリードが後ろのページにあると数えられません。Bales のリード一覧で「最終架電日時」の列を押して新しい順に並べ、その画面で見張りを登録し直してください。</div>' : ""}
      ${!kT ? '<div class="bl-diag">時刻の項目が見つからなかったので、kinbot が初めて見た時刻で日を分けています。</div>' : !(f.view || []).length ? `<div class="bl-diag">見出しの結びつきが無いので、項目の名前から見当をつけて出しています（日時＝${esc(kT)}）。</div>` : ""}
      ${results.length ? `<div class="bl-h4">結果</div><div class="bl-rcs">${resChips(results)}</div>` : ""}
      <div class="bl-h4">時間ごと</div><div class="bl-hours">${hours.map(([h, n]) => `<div title="${h}時台 ${n}件"><i style="height:${Math.round((n / hmax) * 60)}px"></i><b>${n || ""}</b><small>${h}時</small></div>`).join("")}</div>
      <div class="bl-h4">人ごと</div><div class="bl-tbl"><table><thead><tr><th>${esc((view.find((v) => v.key === kWho) || {}).label || "担当")}</th><th>架電</th><th>最初</th><th>最後</th>${kRes ? "<th>結果</th>" : ""}</tr></thead><tbody>
        ${people.map(([w, n]) => { const mine = it.filter((x) => x.who === w); const ts = mine.map((x) => x.t).filter((t) => t && !isNaN(t)).sort((a, b) => a - b); return `<tr class="bl-row" data-who="${esc(w)}"><td><b>${esc(w)}</b></td><td>${n}</td><td>${hm(ts[0])}</td><td>${hm(ts[ts.length - 1])}</td>${kRes ? `<td>${resChips(cnt(mine, "res"))}</td>` : ""}</tr>`; }).join("") || `<tr><td colspan="5" class="mc-note">この日の架電はありません。</td></tr>`}</tbody></table></div>
      <div class="bl-h4">架電の一覧<small data-who-f></small></div><div class="bl-tbl"><table><thead><tr><th>時刻</th>${view.map((v) => `<th>${esc(v.label)}</th>`).join("")}</tr></thead><tbody data-list>
        ${it.slice(0, 1000).map((x) => `<tr data-w="${esc(x.who)}"><td>${hm(x.t)}</td>${view.map((v) => `<td title="${esc(valOf(x.d, v.key))}">${esc(fmt(valOf(x.d, v.key)))}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    box.querySelectorAll("[data-dd]").forEach((b) => b.addEventListener("click", () => { const n = Number(b.dataset.dd); if (n === 0) { fday = jstDay(); feedDetail(); } else shift(n); }));
    box.querySelector("[data-day]").addEventListener("change", (e) => { if (e.target.value) { fday = e.target.value; feedDetail(); } });
    box.querySelectorAll("[data-who]").forEach((tr) => tr.addEventListener("click", () => { const w = tr.dataset.who; const on = tr.classList.toggle("on"); box.querySelectorAll("[data-who]").forEach((x) => { if (x !== tr) x.classList.remove("on"); });
      box.querySelectorAll("[data-list] tr").forEach((x) => { x.hidden = on && x.dataset.w !== w; }); box.querySelector("[data-who-f]").textContent = on ? `（${w} だけ）` : ""; }));
    box.querySelector("[data-fdel]").addEventListener("click", async () => { if (!confirm(`見張り「${f.name}」と、kinbot に入った分（${Number(f.total || 0).toLocaleString()}件）を消しますか？（Bales の中身は変わりません。拡張機能の見張りは Bales のパネルで外してください）`)) return; try { await api(`/api/mochica/bales/feeds/${encodeURIComponent(cur)}`, { method: "DELETE" }); cur = null; load(); } catch (e) { alert("消せませんでした：" + e.message); } });
  }
  async function detail() {
    const box = $("blMain"); const l = lists.find((x) => x.list_key === cur); if (!box || !l) return;
    // 所有者で絞る（メンバーのカードから開いたときは、もう所有者で絞っているので出さない）
    const oc = ownerCol(l);
    const ownOpts = !memberF && oc ? api(`/api/mochica/bales/lists/${encodeURIComponent(cur)}/values?col=${encodeURIComponent(oc)}`).then((d) => d.items || []).catch(() => []) : Promise.resolve([]);
    const sfOpts = api(`/api/mochica/bales/lists/${encodeURIComponent(cur)}/sf-values`).catch(() => null);
    await loadColPref();   // 1回目は load() で読み始めているので、ここではほとんど待たない
    const C = window.mcCols || null;
    const cols = pickCols(l.cols, cur, l.view); const coCol = cols.find((c) => c.label === "会社名");
    //   ステータスの絞り込みは、表にステータスの列があるときだけ（自分で選んだ並びがあれば、その中から探す）
    const shown = colPref && C ? C.resolve(colPref, l, labelOf).filter((c) => !C.isVirt(c.key)) : cols;
    const stCol = memberF ? null : shown.find((c) => /ステータス|ステージ/.test(c.label) && !c.key.includes("[]"));   // メンバーで絞っているときは、所有者の絞り込みと重ならないよう出さない
    // ステータスの選択肢は、表と同時に読む（表を読み終わってから読むと、その分だけ待たせていた）
    const stOpts = stCol ? api(`/api/mochica/bales/lists/${encodeURIComponent(cur)}/values?col=${encodeURIComponent(stCol.key)}`).then((d) => d.items || []).catch(() => []) : Promise.resolve([]);
    //   表・CSV・「割り振る」（選ばなければ条件に合う全部）が同じ会社になるよう、下の csvQ にも同じものを付ける
    const sortQ = srtF ? encodeURIComponent(`col:${srtF.dir}:${srtF.k}`) : apoSort ? "apo" : hotSort ? "hot" : "";
    const cfL = Object.entries(cfF).map(([k, f]) => ({ k, op: f.op, v: f.v, from: f.from, to: f.to })), cfQ = cfL.length ? `&cf=${encodeURIComponent(JSON.stringify(cfL))}` : "";
    let r; try { r = await api(`/api/mochica/bales/lists/${encodeURIComponent(cur)}/rows?q=${encodeURIComponent(q)}&col=${encodeURIComponent(fcol)}&val=${encodeURIComponent(fval)}&offset=${page * PER}&limit=${PER}&hot=${encodeURIComponent(hotF)}&sort=${sortQ}&cr=${encodeURIComponent(crF)}&sf=${encodeURIComponent(sfF)}&src=${encodeURIComponent(srcF)}&stg=${encodeURIComponent(stgF)}&uni=${uniF}&tier=${encodeURIComponent(tierF)}&grp=${encodeURIComponent(grpF)}&gw=${encodeURIComponent(gwF)}${cfQ}`); } catch (e) { if ($("blMain") !== box) return;
      box.innerHTML = `<div class="mc-note">読めませんでした：${esc(e.message)}</div>${cfL.length || srtF ? '<button type="button" class="mt-btn ghost" data-cfreset>絞り込み・並べ替えを外して読み直す</button>' : ""}`;
      box.querySelector("[data-cfreset]")?.addEventListener("click", () => { cfF = {}; srtF = null; page = 0; detail(); }); return; }
    if ($("blMain") !== box) return;
    const vals = await stOpts;
    const diff = l.prev_count != null && l.status !== "running" ? l.count - l.prev_count : null;
    const hasMt = (d) => coCol && mtCos && mtCos.get(coNorm(valOf(d, coCol.key)));
    const csvQ = `q=${encodeURIComponent(q)}&col=${encodeURIComponent(fcol)}&val=${encodeURIComponent(fval)}&hot=${encodeURIComponent(hotF)}&sort=${sortQ}&cr=${encodeURIComponent(crF)}&sf=${encodeURIComponent(sfF)}&src=${encodeURIComponent(srcF)}&stg=${encodeURIComponent(stgF)}&uni=${uniF}&tier=${encodeURIComponent(tierF)}&grp=${encodeURIComponent(grpF)}&gw=${encodeURIComponent(gwF)}${cfQ}`;
    const hn = l.hot_n || {}; void hn; void diff;
    const ownList = await ownOpts; const sv = await sfOpts;
    const sfList = sv ? [["open", "商談あり：進行中", sv.open], ["won", "商談あり：受注", sv.won], ["lost", "商談あり：失注", sv.lost], ...(sv.leads || []).map((x) => [`lead:${x.v}`, `リード：${x.v}`, x.n]), ["none", "SF に無い", sv.none]].filter((x) => x[2] > 0 || x[0] === sfF) : [];
    if ($("blMain") !== box) return;
    // 8つに当たらない Bales の結果は「-」にして、最終活動コメントの頭に【結果】で残す（2026-11-22 田中さん）。データは変えず、出すときだけ
    const withCm = (d0) => { const raw = String(d0.callResult || "").trim(); const cm = (cols.find((c) => c.label === "最終活動コメント") || {}).key;
      // 重複をまとめたリードは、まとめた古い架電の記録を足した活動コメントを出す（2026-11-23 田中さん「古い架電記録は活動コメントにまとめて」）
      const d1 = d0.__dupNote && cm && !cm.includes(".") ? { ...d0, [cm]: d0.__dupNote } : d0;
      // 所有者の列は「今の担当」だけを出す（2026-12-22 福井さん「BALES 所有者の表記を一切しない。表示されるのは常に今の所有者情報のみ」）：
      //   MOCHICALL の担当（__mc。架電画面の「探してかける」と同じ順）→ kinbot の割り振り（__as）。
      //   所有者を1つにしたあと（server/mcowner.js）は、正本の所有者（__ow。いなければ空）だけを出す
      const nowOwn = d1.__ow != null ? d1.__ow : d1.__mc || d1.__as || null;
      const d = nowOwn != null && oc ? { ...d1, [oc]: nowOwn } : d1;
      if (!raw || crOf(raw) !== "-" || !cm || cm.includes(".")) return d; return { ...d, [cm]: `【${raw}】${d[cm] ? ` ${d[cm]}` : ""}` }; };
    // 最終架電結果・所有者・SF の絞り込みは、表の列の見出しのボタンから選ぶ（上の行が選択欄だらけで見づらかったため）
    const FIL = {
      cr: { on: crF, opts: [...CR.map(([k]) => [k, k]), ["-", "-（未架電・ほかの結果）"]], set: (v) => { crF = v; } },
      sf: { on: sfF, opts: sfList.map(([v, lb, n]) => [v, `${lb}（${Number(n).toLocaleString()}）`]), set: (v) => { sfF = v; } },
    };
    // 選んだものは「|」でつないで持つ（サーバーも同じ形で受ける）。複数選べる（2026-11-22 田中さん「複数選択できるように」）
    const picked = (k) => (FIL[k].on ? FIL[k].on.split("|") : []);
    const filOf = (c) => (c.key === "__cr" ? "cr" : c.key === "__sf" ? "sf" : "");
    // 並べ替え・絞り込みに使う列の鍵。所有者の列は「今の担当」を出しているので、サーバーにもそう読んでもらう印を付ける
    const sKey = (c) => (oc && c.key === oc ? `__own:${oc}` : c.key);
    const srtNow = srtF || (apoSort ? { k: "__apo", dir: "desc" } : hotSort ? { k: "__hot", dir: "desc" } : null);
    // 列の中身に合わせて、絞り込みの形を選ぶ：数（〜以上・〜以下）・日付（いつから・いつまで）・選ぶ（値の一覧）・文字（含む）
    const kindOf = (c) => {
      if (c.key === "__apo") return "num"; if (oc && c.key === oc) return "pick"; if (c.key === "__nx") return "date";
      if (/日$|日時$|^最終架電$/.test(c.label) || r.rows.some((d) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(valOf(d, c.key) ?? "")))) return "date";
      if (/従業員|人数|資本金|売上/.test(c.label)) return "num";
      return /ステータス|ステージ|業種|業界|都道府県|ソース|種別|タイプ|ランク/.test(c.label) && !c.key.includes("[]") ? "pick" : "text"; };
    const cfText = (f) => f.op === "none" ? "空欄だけ" : f.op === "any" ? "入力ありだけ" : f.op === "has" ? `「${f.v}」を含む` : f.op === "in" ? f.v.join("・") : f.from && f.to ? `${f.from}〜${f.to}` : f.from ? `${f.from}${f.op === "date" ? "から" : "以上"}` : `${f.to}${f.op === "date" ? "まで" : "以下"}`;
    const pickText = (k) => picked(k).map((v) => ((FIL[k].opts.find(([x]) => x === v) || [])[1] || v).replace(/（[\d,]+）$/, "")).join("・");
    const thf = (c, i) => { if (c.key === "__hot" || (memberF && oc && c.key === oc)) return "";   // ホット度は上の選択欄で絞る。メンバーの表は、もう所有者で絞っている
      const k = filOf(c), f = cfF[sKey(c)], on = k ? !!FIL[k].on : !!f;
      return `<button type="button" class="bl-thf${on ? " on" : ""}" data-thf="${i}" aria-label="${esc(c.label)}で絞り込む" title="${on ? `絞り込み中：${esc(k ? pickText(k) : cfText(f))}` : "絞り込む"}"><svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12l-4.6 5.4V13l-2.8 1.4V8.4z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/></svg></button>`; };
    // 見出しの文字を押すと並べ替え：1回目 → 2回目は逆 → 3回目で元の並び。日付・確率・ホット度は、大きい（新しい）順から始める
    const th = (c, i) => { const dir = srtNow && srtNow.k === sKey(c) ? srtNow.dir : "";
      return `<th aria-sort="${dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none"}"><button type="button" class="bl-ths${dir ? " on" : ""}" data-ths="${i}" title="${c.key === "__apo" ? "次にかけたときにアポになる確率（毎晩学び直します）。" : ""}${dir ? (dir === "asc" ? "昇順（小さい・古い順）" : "降順（大きい・新しい順）") + "で並べています。" : ""}押すと並べ替え">${esc(c.label)}<svg width="9" height="12" viewBox="0 0 10 14" aria-hidden="true"><path class="${dir === "asc" ? "on" : ""}" d="M5 1 9 6H1z"/><path class="${dir === "desc" ? "on" : ""}" d="M5 13 1 8h8z"/></svg></button>${thf(c, i)}</th>`; };
    const sortBy = (c) => { const k = sKey(c), first = c.key === "__apo" || c.key === "__hot" || kindOf(c) === "date" ? "desc" : "asc", now = srtNow && srtNow.k === k ? srtNow.dir : "";
      srtF = !now ? { k, dir: first, label: c.label } : now === first ? { k, dir: first === "asc" ? "desc" : "asc", label: c.label } : null;
      apoSort = false; hotSort = false; page = 0; detail(); };
    // 選べる値は、いま開いている表の中で数える（ほかの列の条件は効かせ、その列の条件だけ外す）
    const valQ = (k) => { const o = new URLSearchParams(csvQ); o.set("cf", JSON.stringify(cfL.filter((x) => x.k !== k))); o.set("sort", ""); o.set("vals", k); return o.toString(); };
    const thPop = (btn, c) => {
      document.querySelectorAll(".bl-thpop").forEach((x) => x.remove());
      const k = filOf(c), kind = k ? "" : kindOf(c), ck = sKey(c), f = cfF[ck] || {};
      const pop = document.createElement("div"); pop.className = "bl-thpop";
      const list = (opts, sel) => opts.map(([v, lb]) => `<label><input type="checkbox" value="${esc(v)}" ${sel.has(v) ? "checked" : ""}><span>${esc(lb)}</span></label>`).join("") || '<div class="mc-note">選べるものがありません</div>';
      const range = (type, un) => `<div class="bl-thpop-r"><input type="${type}" data-from ${type === "number" ? 'step="any" min="0"' : ""} value="${esc(f.from || "")}" aria-label="${type === "date" ? "いつから" : "いくつ以上"}"><span>${un || ""}〜</span><input type="${type}" data-to ${type === "number" ? 'step="any" min="0"' : ""} value="${esc(f.to || "")}" aria-label="${type === "date" ? "いつまで" : "いくつ以下"}"><span>${un || ""}</span></div>`;
      const has = `<input type="text" class="bl-thpop-t" data-has placeholder="この文字を含む（「、」でどれか）" value="${esc(f.op === "has" ? f.v : "")}">`;
      pop.innerHTML = `${k ? "" : kind === "num" ? range("number", c.key === "__apo" ? "%" : "") : kind === "date" ? range("date") : has}
        ${k || kind === "pick" ? `<div class="bl-thpop-l" data-list>${k ? list(FIL[k].opts, new Set(picked(k))) : '<div class="mc-note">選べる値を読み込んでいます…</div>'}</div>` : ""}
        ${k ? "" : `<select data-blank aria-label="空欄の扱い"><option value="">空欄：指定しない</option><option value="none" ${f.op === "none" ? "selected" : ""}>空欄だけ</option><option value="any" ${f.op === "any" ? "selected" : ""}>入力ありだけ</option></select>`}
        <div class="bl-thpop-f"><button type="button" data-clr>すべて外す</button><button type="button" class="ok" data-ok>絞り込む</button></div>`;
      document.body.appendChild(pop);
      const place = () => { const b = btn.getBoundingClientRect(); pop.style.top = `${window.scrollY + b.bottom + 6}px`;
        pop.style.left = `${Math.max(8, Math.min(window.scrollX + b.left - 10, window.scrollX + document.documentElement.clientWidth - pop.offsetWidth - 8))}px`; };
      place();
      const el = (s) => pop.querySelector(s), val = (s) => ((el(s) || {}).value || "").trim();
      let ready = kind !== "pick";   // 値の一覧を読み終わる前に閉じたときは、前に選んだ値をそのまま残す
      if (kind === "pick") api(`/api/mochica/bales/lists/${encodeURIComponent(cur)}/rows?${valQ(ck)}`).then((d) => d.items || []).then((items) => {
        const sel = new Set(f.op === "in" ? f.v : []), opts = items.map((x) => [x.v, `${x.v}（${Number(x.n).toLocaleString()}）`]);
        for (const v of sel) if (!opts.some(([x]) => x === v)) opts.unshift([v, v]);
        if (!pop.isConnected) return; el("[data-list]").innerHTML = list(opts, sel); ready = true; place();
      }).catch(() => { if (pop.isConnected) el("[data-list]").innerHTML = '<div class="mc-note">値の一覧を読めませんでした。上の欄に文字を入れて絞り込んでください。</div>'; });
      // いまの入力を条件の形にする。空欄の指定 → 選んだ値 → 文字 の順に、入っているものを1つ使う
      const read = () => {
        const b = val("[data-blank]"); if (b) return { op: b };
        const picks = ready ? [...pop.querySelectorAll("[data-list] input:checked")].map((x) => x.value) : f.op === "in" && !cleared ? f.v : [];
        if (picks.length) return { op: "in", v: picks };
        if (kind === "num" || kind === "date") { let from = val("[data-from]"), to = val("[data-to]"); if (!from && !to) return null;
          if (from && to && (kind === "num" ? Number(from) > Number(to) : from > to)) [from, to] = [to, from];   // 逆に入れても効くように
          return { op: kind, from, to }; }
        const v = val("[data-has]"); return v.replace(/[、,，\s]/g, "") ? { op: "has", v } : null; };
      // チェックを付け外ししてから「絞り込む」で反映。外を押して閉じたときも、変えていれば反映する（押し忘れで効かないのを防ぐ）
      let done = false, cleared = false;
      const close = () => { done = true; document.removeEventListener("click", off); document.removeEventListener("keydown", esck); pop.remove(); };
      const apply = () => { if (done) return;
        if (k) { const v = [...pop.querySelectorAll("input:checked")].map((x) => x.value).join("|"); close(); if (v !== (FIL[k].on || "")) { FIL[k].set(v); page = 0; detail(); } return; }
        const n = read(), sig = (x) => (x && x.op ? JSON.stringify([x.op, x.v || "", x.from || "", x.to || ""]) : ""); close();
        if (sig(n) === sig(cfF[ck])) return;
        if (n) cfF[ck] = { ...n, label: c.label }; else delete cfF[ck];
        page = 0; detail(); };
      const off = (e) => { if (!pop.contains(e.target)) apply(); };
      const esck = (e) => { if (e.key === "Escape") close(); };   // Esc は変えずに閉じる
      el("[data-clr]").addEventListener("click", () => { cleared = true; pop.querySelectorAll("input").forEach((x) => { if (x.type === "checkbox") x.checked = false; else x.value = ""; }); const s = el("[data-blank]"); if (s) s.value = ""; });
      el("[data-ok]").addEventListener("click", apply);
      pop.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing && e.target.matches("input:not([type=checkbox])")) { e.preventDefault(); apply(); } });
      setTimeout(() => { if (!done) { document.addEventListener("click", off); document.addEventListener("keydown", esck); } }, 0);
      (el("[data-has]") || el("[data-from]") || el("input") || el("[data-ok]")).focus({ preventScroll: true });
    };
    // いま効いている絞り込み・並べ替えの札。表に出していない列の条件も見えるようにし、×で1つずつ外せる
    const chips = [...["cr", "sf"].filter((k) => FIL[k].on).map((k) => [`fil:${k}`, `${{ cr: "最終架電結果", sf: "SF" }[k]}：${pickText(k)}`]),
      ...Object.entries(cfF).map(([k, f]) => [`cf:${k}`, `${f.label}：${cfText(f)}`]), ...(srtF ? [["srt", `並び：${srtF.label} ${srtF.dir === "asc" ? "昇順" : "降順"}`]] : [])];
    const chipBar = chips.length ? `<div class="bl-cfs">${chips.map(([k, tx]) => `<button type="button" data-cfx="${esc(k)}" title="${esc(tx)}（押すと外す）"><span>${esc(tx)}</span><svg width="9" height="9" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 2l6 6M8 2 2 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>`).join("")}<button type="button" class="all" data-cfx="all">すべて外す</button></div>` : "";
    // 表の列の並び：その人が「表示項目」で選んだ並び（リスト管理の全部の表で共通・2026-12-01 福井さん）。
    //   選んでいなければおすすめの並び（アポ確率・SF・会社名・電話番号・担当者名・最終活動日・最終架電結果・最終活動コメント・次回アクション・所有者。2026-11-22 田中さんの並び）。
    //   前にこのリストでだけ選んだ列（ブラウザに覚えたもの）があれば、新しく保存するまではそれを使う
    const hasNx = r.rows.some((d) => nxTextOf(d));
    const defCols = C ? C.defaults(pickCols(l.cols, null, l.view), hasNx) : null;
    const mine = C && colPref ? C.resolve(colPref, l, labelOf) : null;
    const tcols = !C ? [{ key: "__apo", label: "アポ確率" }, { key: "__sf", label: "SF" }, ...cols, { key: "__cr", label: "最終架電結果" }]   // 並びの部品が読めなかったときも表は出す
      : mine && mine.length ? mine : savedCols(cur) ? C.legacy(cols, hasNx) : defCols;
    //   商談ありの印・重複の数を付ける列：会社名。会社名を出していなければ、いちばん左の Bales の列
    const coIdx = (() => { const i = coCol ? tcols.findIndex((c) => c.key === coCol.key) : -1; return i >= 0 ? i : tcols.findIndex((c) => !String(c.key).startsWith("__")); })();
    const uniName = uniF === "mql" || uniF === "call" ? "架けるリスト" : "統合リード";
    //   メンバーごとに見る（2026-12-01）から開いたときは、見出しにだれの分かを足す
    const uniTitle = grpF ? `${esc((retMv && retMv.name) || "グループ")} <small style="font-size:12px;font-weight:600">（${memberF ? `${esc(memberF)}・` : ""}グループ）</small>`
      : uniF ? `${esc(tierF ? (TIER_STG.find(([k]) => k === tierF) || [, tierF])[1] : HOTS.some(([k]) => k === hotF) ? HOTS.find(([k]) => k === hotF)[1] : uniName)}${tierF || hotF || memberF ? ` <small style="font-size:12px;font-weight:600">（${memberF ? `${esc(memberF)}・` : ""}${uniName}）</small>` : ""}` : "";
    // 右の方の列を並べ替えても、表が左端へ戻らないように、横の位置を覚えておく
    const keepX = box.dataset.k === cur ? (box.querySelector(".bl-tbl") || {}).scrollLeft || 0 : 0; box.dataset.k = cur;
    box.innerHTML = `<div class="bl-head"><div><button type="button" class="bl-back" data-home2>‹ リスト管理に戻る</button><h3>${uniF || grpF ? uniTitle : memberF ? `${esc(memberF)} のリード <small style="font-size:12px;font-weight:600">（${HOTS.some(([k]) => k === hotF) ? `${esc(HOTS.find(([k]) => k === hotF)[1])}・` : ""}${srcF ? `${esc(srcF === "-" ? "リードソースなし" : srcF)}・` : ""}${stgF ? `${esc((STG.find(([k]) => k === stgF) || [, STG_EXTRA[stgF] || stgF])[1])}・` : ""}${esc(l.name || l.list_key)} から）</small>` : HOTS.some(([k]) => k === hotF) && !srcF && !stgF ? `${esc(HOTS.find(([k]) => k === hotF)[1])} <small style="font-size:12px;font-weight:600">（ホット度・${esc(l.name || l.list_key)} から）</small>` : stgF ? `${esc((STG.find(([k]) => k === stgF) || [, STG_EXTRA[stgF] || stgF])[1])} <small style="font-size:12px;font-weight:600">（ステージ別・${esc(l.name || l.list_key)} から）</small>` : srcF ? `${esc(srcF === "-" ? "リードソースなし" : srcF)} <small style="font-size:12px;font-weight:600">（SFリードソース・${esc(l.name || l.list_key)} から）</small>` : esc(l.name || l.list_key)} <span class="bl-cnt">${Number(r.total || 0).toLocaleString()}件</span></h3><small>${grpF ? "グループの条件に当たる MOCHICALL のリードと結びつく、リスト管理の行です（どのリストの行でも。元のリストの中身は変えていません）　" : uniF ? `全部の取り込みを会社名・電話の末尾10けたで1件にまとめた行${uniF === "mql" || uniF === "call" ? "のうち、架けるリストの会社" : ""}です（元のリストの中身は変えていません）　` : l.dup_hidden ? `重複 ${Number(l.dup_hidden).toLocaleString()}件をまとめて表示中（Bales はそのまま）<button type="button" class="bl-duplk" data-dup="off">元に戻す</button>　` : l.status === "done" && !memberF && !srcF && !stgF ? `<button type="button" class="bl-duplk" data-dup="on">重複をまとめる</button>　` : ""}最後に取り込んだ日時：${l.status === "running" ? "取り込み中" : esc(dt(l.done_at || l.run_at))}${l.error ? ` ・ ${esc(l.error)}` : ""}</small></div>
        </div>
      <div class="bl-sfst" data-sfst></div>
      <div data-cmhit hidden></div>
      <div class="bl-find">${uniF || grpF ? `<button type="button" class="mt-btn bl-asg" data-flowgive title="表の左のチェックで選んだ会社を、インサイドに配ります（配る前に、各人の持ちと今日の200件の下見を出します）">${ASG_ICO}インサイドに配る<span data-selc>${selRows.size ? `（${selRows.size}件）` : ""}</span></button>` : `<button type="button" class="mt-btn bl-asg" data-asg>${ASG_ICO}割り振る<span data-selc>${selRows.size ? `（${selRows.size}件）` : ""}</span></button>`}<button type="button" class="mt-btn ghost" data-colsel>表示項目</button><select data-hot><option value="">ホット度：すべて</option><option value="hot" ${hotF === "hot" ? "selected" : ""}>ホットだけ</option><option value="warm+" ${hotF === "warm+" ? "selected" : ""}>ウォーム以上</option><option value="warm" ${hotF === "warm" ? "selected" : ""}>ウォームだけ</option><option value="cold" ${hotF === "cold" ? "selected" : ""}>コールドだけ</option></select><label class="bl-hsort"><input type="checkbox" data-hsort ${hotSort ? "checked" : ""}>ホット順</label><button type="button" class="mt-btn ghost" data-hob title="表で選んだ会社を、選んだ人のかけるリストに足します（その人の担当になり、かけるリストにも入ります）">かけるリストに追加</button><label class="bl-hsort" title="次にかけたときにアポになる確率の高い順（毎晩学び直します）"><input type="checkbox" data-psort ${apoSort ? "checked" : ""}>アポ確率順</label>${stCol ? `<select data-f><option value="">${esc(stCol.label)}：すべて</option>${vals.map((v) => `<option value="${esc(v.v)}" ${fcol === stCol.key && fval === v.v ? "selected" : ""}>${esc(v.v)}（${v.n}）</option>`).join("")}</select>` : ""}</div>
      ${chipBar}
      ${tcols.length ? `<div class="bl-tbl"><table><thead><tr><th class="bl-ck"><input type="checkbox" data-selall title="このページを全部選ぶ"></th>${tcols.map(th).join("")}</tr></thead><tbody>
        ${r.rows.map(withCm).map((d) => `<tr class="bl-row" data-row="${esc(d.__k)}" data-rl="${esc(d.__l || cur)}"><td class="bl-ck"><input type="checkbox" data-sel="${esc(selKey(d))}" ${selRows.has(selKey(d)) ? "checked" : ""}></td>${tcols.map((c, i) => c.key === "__apo" ? `<td class="bl-prc">${apoCell(d)}</td>` : c.key === "__sf" ? `<td>${sfChip(d.__sf)}</td>` : c.key === "__hot" ? `<td>${hotCell(d.__hot)}</td>` : c.key === "__cr" ? `<td>${crCell(d)}</td>` : c.key === "__nx" ? `<td title="${esc(nxTextOf(d))}">${esc(nxTextOf(d))}</td>` : `<td title="${esc(valOf(d, c.key))}">${i === coIdx && hasMt(d) ? `<button type="button" class="bl-mt" data-co="${esc(hasMt(d))}" title="MOCHICA の会社カードへ"><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="3" fill="#1d9e75"/><rect x="5" y="6" width="2" height="2" rx=".6" fill="#fff"/><rect x="9" y="6" width="2" height="2" rx=".6" fill="#fff"/><rect x="5" y="10" width="6" height="2" rx=".6" fill="#fff"/></svg></button>` : ""}${/^https?:\/\//.test(valOf(d, c.key) || "") ? `<a href="${esc(valOf(d, c.key))}" target="_blank" rel="noopener">${esc(valOf(d, c.key))}</a>` : esc(fmt(valOf(d, c.key)))}${i === coIdx && d.__dupN ? `<span class="bl-dupb" title="重複していた ${d.__dupN}件をこのリードにまとめています">＋${d.__dupN}</span>` : ""}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${tcols.length + 1}" class="mc-note">当てはまる会社がありません。</td></tr>`}
        </tbody></table></div>` : '<div class="mc-note">まだ行がありません。</div>'}
      <div class="bl-pg"><span>${r.total ? `${(page * PER + 1).toLocaleString()}〜${Math.min(r.total, (page + 1) * PER).toLocaleString()} / ${r.total.toLocaleString()}件` : ""}</span>${page > 0 ? '<button type="button" class="mt-btn ghost" data-pg="-1">前へ</button>' : ""}${(page + 1) * PER < r.total ? '<button type="button" class="mt-btn ghost" data-pg="1">次へ</button>' : ""}</div>
      ${coCol ? '<p class="mc-note" style="margin-top:6px">緑の印＝MOCHICA に商談がある会社。押すとその会社カードへ。</p>' : ""}
      <p class="mc-note" style="margin-top:4px">ホット度：「担当者名・ニーズ・検討時期」の3つがそろえばホット、2つでウォーム。ニーズと検討時期は、架電のコメントやカスタム情報の文章（SF と結びついた行は SF の課題感・検討開始時期も）から言葉で読んでいます（ホット度の絞り込みで使えます）。</p>`;
    // 商談ありの数は、今の絞り込みの全件で数える（会社名だけ読む）
    (async () => { const el = box.querySelector("[data-mtn]"); if (!el || !coCol || !mtCos) return; try { let n = 0; for (let off = 0; ; off += 5000) { const a = await api(`/api/mochica/bales/lists/${encodeURIComponent(cur)}/rows?offset=${off}&limit=5000`); n += a.rows.filter((d) => mtCos.get(coNorm(valOf(d, coCol.key)))).length; if (a.rows.length < 5000) break; } el.textContent = n.toLocaleString(); } catch { el.textContent = "—"; } })();
    headActs(l, csvQ);
    cmHits(box, q, r.rows.map((d) => d.companyName));
    // 列の見出しの絞り込み：押すと選択肢が出る（2026-11-22 田中さん「列のところに絞り込みのボタンを」）
    box.querySelectorAll("[data-thf]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); thPop(b, tcols[Number(b.dataset.thf)]); }));
    box.querySelectorAll("[data-ths]").forEach((b) => b.addEventListener("click", () => sortBy(tcols[Number(b.dataset.ths)])));
    box.querySelectorAll("[data-cfx]").forEach((b) => b.addEventListener("click", () => { const k = b.dataset.cfx;
      if (k === "all") { crF = ""; sfF = ""; cfF = {}; srtF = null; } else if (k === "srt") srtF = null; else if (k.startsWith("fil:")) FIL[k.slice(4)].set(""); else delete cfF[k.slice(3)];
      page = 0; detail(); }));
    if (keepX) { const tb = box.querySelector(".bl-tbl"); if (tb) tb.scrollLeft = keepX; }
    const hb2 = box.querySelector("[data-home2]"); if (hb2) hb2.addEventListener("click", () => goHome());
    // 重複のまとめを付ける・外す（kinbot の画面だけ）。外すと元の件数に戻る
    const dp = box.querySelector("[data-dup]"); if (dp) dp.addEventListener("click", async () => { const off = dp.dataset.dup === "off";
      if (off && !confirm("重複のまとめを外して、元の件数で出しますか？（Bales のデータはもともと変えていません）")) return;
      dp.disabled = true; dp.textContent = off ? "外しています…" : "まとめています…";
      try { await api(`/api/mochica/bales/lists/${encodeURIComponent(cur)}/dups/apply`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ off }) }); try { lists = (await api("/api/mochica/bales/lists")).items || lists; } catch {} detail(); }
      catch (e) { alert(`できませんでした：${e.message}`); dp.disabled = false; } });
    const hs = box.querySelector("[data-hot]"); if (hs) hs.addEventListener("change", () => { hotF = hs.value; page = 0; detail(); });
    const hso = box.querySelector("[data-hsort]"); if (hso) hso.addEventListener("change", () => { hotSort = hso.checked; srtF = null; if (hotSort) apoSort = false; page = 0; detail(); });
    // アポ確率の高い順に並べる（2026-11-27。前の優先度の絞り込み・付ける操作はやめた）
    const pso = box.querySelector("[data-psort]"); if (pso) pso.addEventListener("change", () => { apoSort = pso.checked; srtF = null; if (apoSort) hotSort = false; page = 0; detail(); });
    const hob = box.querySelector("[data-hob]"); if (hob) hob.addEventListener("click", () => addSheet());
    box.querySelectorAll("[data-hf]").forEach((b) => b.addEventListener("click", () => { hotF = hotF === b.dataset.hf ? "" : b.dataset.hf; page = 0; detail(); }));
    const fs = box.querySelector("[data-f]"); if (fs) fs.addEventListener("change", () => { fcol = fs.value ? stCol.key : ""; fval = fs.value; page = 0; detail(); });
    box.querySelectorAll("[data-pg]").forEach((b) => b.addEventListener("click", () => { page += Number(b.dataset.pg); detail(); }));
    box.querySelectorAll("[data-co]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); window.mcOpenCompany && window.mcOpenCompany(b.dataset.co); }));
    // 割り振り：行のチェックで選ぶ（行を押すと中身が開くので、チェックの所だけは止める）（2026-11-23 田中さん「各メンバーに割り振る機能を kincall みたいに」）
    const selc = () => { const e = box.querySelector("[data-selc]"); if (e) e.textContent = selRows.size ? `（${selRows.size}件）` : ""; };
    box.querySelectorAll("[data-sel]").forEach((c) => { c.addEventListener("click", (e) => e.stopPropagation()); c.addEventListener("change", () => { c.checked ? selRows.add(c.dataset.sel) : selRows.delete(c.dataset.sel); selc(); }); });
    box.querySelectorAll("td.bl-ck").forEach((td) => td.addEventListener("click", (e) => e.stopPropagation()));
    const sa = box.querySelector("[data-selall]"); if (sa) sa.addEventListener("change", () => { box.querySelectorAll("[data-sel]").forEach((c) => { c.checked = sa.checked; sa.checked ? selRows.add(c.dataset.sel) : selRows.delete(c.dataset.sel); }); selc(); });
    const ab = box.querySelector("[data-asg]"); if (ab) ab.addEventListener("click", () => assignSheet(l, r.total, csvQ, ownList));
    //   統合リードの表で選んだ会社をインサイドに配る（2026-11-29 福井さん。中身は public/mcflow.js・server/mcflow.js）
    box.querySelector("[data-flowgive]")?.addEventListener("click", () => {
      if (!selRows.size) { alert("配る会社を、表の左のチェックで選んでください（ページをまたいで選べます）。段で絞った集合を丸ごと配るときは、「リストを選ぶ」タブの「くわしく見る」→「リードの流れ」から配れます。"); return; }
      if (!window.mcFlow) { alert("配る画面を読み込めませんでした。ページを読み直してください。"); return; }
      window.mcFlow.assign({ items: [...selRows].map(pairOf) }, () => { selRows.clear(); detail(); });
    });
    //   ほかのリストから追加した行（今日かけるリスト・かけるリスト）は、その行のリストで開く
    box.querySelectorAll("[data-row]").forEach((tr) => tr.addEventListener("click", () => leadSheet(lists.find((x) => x.list_key === tr.dataset.rl) || l, tr.dataset.row, r.rows.find((d) => d.__k === tr.dataset.row && (d.__l || cur) === tr.dataset.rl))));
    box.querySelector("[data-colsel]").addEventListener("click", () => colSheet(l, { now: tcols, def: defCols }));
    // SF と結びつける：サーバーで読んで書く（2万件で数分）。進み具合を見せて、終わったら読み直す
    if (sfPolling !== cur) { api(`/api/mochica/bales/lists/${encodeURIComponent(cur)}/sf-link`).then((j) => { if (j.job && j.job.running) sfPoll(cur); }).catch(() => {}); }
  }
  // MOCHICALL のリストにあるのに、この表に出ない会社（2026-12-08 福井さん「ライク株式会社がキャリミキにあるのに出てこない」）。
  //   リスト管理の表は SHOBO に取り込んだ行だけ。MOCHICALL のリスト（元キャリミキなど）にしか無い会社や、
  //   統合リードで電話・会社名がつながって別の会社の行にまとめられた会社は、探しても表に出てこなかった。
  //   はじめはキャリミキのリストだけ探していたが、同じ日にキャリミキを MOCHICA に移した（商材を切り替えた）ので、商材を問わず探す。
  //   表にもう出ている会社は、ここには重ねて出さない。探す先は架電画面の「探してかける」と同じ（/api/mccall/find・DB だけ）。
  //   ほかの人の会社は電話・担当者を伏せたまま返ってくる
  //   2026-12-22 から、ほかのリストにある会社（まだ MOCHICALL のリードになっていない行）も同じ検索で返ってくる（架電画面の検索と同じ会社が出る。server/mcfind.js）
  async function cmHits(box, word, shown, more) {
    const el = box.querySelector("[data-cmhit]"); const v = String(word || "").trim();
    if (!el || v.length < 2) return;
    let j; if (more && more.next == null) j = { ...more.j, items: [] };   // もう全部読んである（「さらに表示」で残りを開くだけ）
    else try { j = await api(`/api/mccall/find?${new URLSearchParams({ q: v, ...(more ? { offset: more.next } : {}) })}`); } catch { return; }   // 出せなくても表はそのまま使える
    if (!el.isConnected || q !== word) return;
    const inTable = new Set((shown || []).map(coNorm).filter(Boolean));
    // 表に出ている会社は重ねない。ただしアプ禁に当たっている会社は、外すボタンがここにしか無いので表にあっても出す（2026-12-09 福井さん「表示されない」）
    const all = [...(more ? more.all : []), ...(j.items || []).filter((r) => !inTable.has(coNorm(r.company)) || (j.admin && (r.bans || []).length))];
    if (!all.length && j.next != null && !(more && more.n >= 5)) return cmHits(box, word, shown, { all, next: j.next, n: (more ? more.n : 0) + 1 });   // 1ページ目が全部、表に出ている会社だったとき
    if (!all.length) { el.innerHTML = ""; el.hidden = true; return; }   // 外したあとに検索し直して、出す会社が無くなったときは古い表示を消す
    const it = more && more.open ? all : all.slice(0, 10);
    const who = (r) => (r.owner === "other" ? `${r.ownerName || "ほかの人"}さんの担当` : r.owner === "mine" ? "あなたの担当" : "担当なし");
    const st = (r) => (r.attempts ? `前回 ${r.outcome || "—"}` : "まだかけていない") + (r.done ? "・かけ終わり" : "");
    el.hidden = false;
    el.innerHTML = `<div class="mc-box" style="margin:8px 0;padding:10px 12px;border-left:3px solid #1d9e75">
      <b style="color:#0d5b47">この表のほかにある会社 ${all.length.toLocaleString()}件${j.next != null ? "以上" : ""}</b>
      <small class="mc-note" style="margin-left:6px">この表には出ていない会社です（ほかのリストの会社・MOCHICALL のリストの会社）。架電画面の「探してかける」でも同じ会社が出ます。</small>
      <ul style="margin:6px 0 0;padding-left:18px">${it.map((r, i) => `<li style="margin:3px 0"><b>${esc(r.company || "（会社名なし）")}</b>${r.ref ? ` <button type="button" class="mt-btn ghost" style="padding:2px 8px;font-size:12px" data-cmopen="${i}" title="この会社の中身を開く">開く</button>` : ""} <small class="mc-note">${esc([r.list, who(r), st(r)].filter(Boolean).join("・"))}</small>${(r.bans || []).length ? `<br><small style="color:#C43D3D;font-weight:700">アプ禁に当たっています：${esc(r.bans.map((h) => `${h.company}（${h.reason || "理由なし"}・${h.source}・${h.by}で一致）`).join("／"))}</small>${j.admin ? ` <button type="button" class="mt-btn ghost" style="padding:2px 8px;font-size:12px" data-cmban="${i}" data-co="${esc(r.company || "")}" title="確かめて、この会社はアプ禁ではないと分かったときだけ押してください（MOCHICALL の中だけで外れます）">アプ禁ではない（外す）</button>` : ""}<br>` : ""}${j.admin && !(r.ref && (r.bans || []).length) ? ` <button type="button" class="mt-btn ghost" style="padding:2px 8px;font-size:12px" data-cmown="${i}">${ASG_ICO}担当を変える</button><span data-cmownbox="${i}"></span>` : ""}</li>`).join("")}</ul>
      ${all.length > it.length || j.next != null ? `<button type="button" class="mt-btn ghost" style="padding:2px 8px;font-size:12px;margin-top:6px" data-cmmore>さらに表示</button>` : ""}
      ${j.admin ? "" : '<small class="mc-note">担当を変えるときは、架電画面の「探してかける」から移行申請をしてください（管理者はここで変えられます）。</small>'}</div>`;
    // アプ禁ではないと確かめた会社を外す（2026-12-08 福井さん「アプ禁なのはライクキッズでライク株式会社ではない」）。
    //   SF の禁止がグループの別の会社の商談で当たることがあるため。外れるのは MOCHICALL の中だけで、今当たっている禁止だけ（server/mctransfer.js）
    el.querySelector("[data-cmmore]")?.addEventListener("click", (e) => { e.currentTarget.disabled = true; e.currentTarget.textContent = "読んでいます…";
      cmHits(box, word, shown, { all, open: true, n: 9, j, next: it.length < all.length ? null : j.next }); });   // まず読んである残りを開き、それも出したら次を読む
    el.querySelectorAll("[data-cmopen]").forEach((b) => b.addEventListener("click", () => { const f = it[+b.dataset.cmopen].ref; leadSheet(lists.find((x) => x.list_key === f.l) || { list_key: f.l }, f.k); }));
    const jpost = (u, body) => api(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    el.querySelectorAll("[data-cmban]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(`「${b.dataset.co}」は、確かめた結果アプ禁ではない会社ですか？\n外すと MOCHICALL でかけられるようになります（kincall は今までどおり止まります。あとで別の禁止が付けばまた止まります）。`)) return;
      b.disabled = true; b.textContent = "外しています…";
      try {
        const f = it[+b.dataset.cmban];   // まだリードになっていない会社は、外すのと同時に MOCHICALL のリードにする
        const r = f.ref ? await jpost("/api/mccall/find/open", { ...f.ref, banOk: true }) : await jpost(`/api/mccall/leads/${encodeURIComponent(f.id)}/ban-ok`, {});
        b.outerHTML = `<small style="color:#0d5b47;font-weight:700">${r.none ? "いまは当たっている禁止がありません" : "アプ禁から外しました（MOCHICALL の中だけ）"}。確かめています…</small>`;
        // 押したあとに検索し直す。赤字が残ったままだと外れたのか分からないので、本当に外れたかを画面で見せる（2026-12-09 福井さん「赤字が消えない」）
        await cmHits(box, word, shown);
        if (el.isConnected && el.querySelector("[data-cmban]")) el.insertAdjacentHTML("afterbegin", '<div style="color:#B4441F;font-weight:700;font-size:12px;margin:6px 0">外したはずですが、まだアプ禁が当たっています。別の禁止（電話・会社名・SF のリードのどれか）が残っているか、外した内容が反映されていません。下の赤字の「何で一致」を見てください。</div>');
      } catch (e) { alert(`外せませんでした：${e.message}`); b.disabled = false; b.textContent = "アプ禁ではない（外す）"; }
    }));
    // 管理者が担当を決める（2026-12-08 福井さん「リスト管理から検索すると所有者変更できない」）。表に行が無い会社なので、表の「割り振る」の代わりにここで付け替える
    el.querySelectorAll("[data-cmown]").forEach((b) => b.addEventListener("click", async () => {
      const id = b.dataset.cmown, slot = el.querySelector(`[data-cmownbox="${id}"]`); if (!slot) return;
      if (slot.innerHTML) { slot.innerHTML = ""; return; }
      let ppl; try { ppl = (await api("/api/mccall/moves/people")).items || []; } catch (e) { alert(`担当の候補を読めませんでした：${e.message}`); return; }
      slot.innerHTML = ` <select data-cmto style="font-size:12px"><option value="">担当にする人を選ぶ</option><option value="__me__">自分</option>${ppl.map((p) => `<option value="${esc(p.email)}">${esc(p.name)}</option>`).join("")}</select> <button type="button" class="mt-btn" style="padding:2px 8px;font-size:12px" data-cmgo>決める</button>`;
      slot.querySelector("[data-cmgo]").addEventListener("click", async (e) => {
        const sel = slot.querySelector("[data-cmto]").value; if (!sel) { alert("担当にする人を選んでください"); return; }
        const go = e.currentTarget; go.disabled = true; go.textContent = "変えています…";
        try {
          const f = it[+id], lid = f.id || (await jpost("/api/mccall/find/open", f.ref)).id;   // まだリードになっていない会社は、先にリードにする
          const r = await jpost("/api/mccall/moves/direct", { leadId: lid, to: sel });
          slot.innerHTML = ` <small style="color:#0d5b47;font-weight:700">${r.same ? "もともとこの人の担当です" : `${esc(r.to)}さんの担当にしました`}</small>`;
          cmHits(box, word, shown);   // 担当の表示を新しくする
        } catch (er) { alert(`変えられませんでした：${er.message}`); go.disabled = false; go.textContent = "決める"; }
      });
    }));
  }
  // SF の結びつきの小さな印（商談の数・いちばん新しい段階。受注は緑、失注は黄色）
  const sfChip = (x) => { if (!x) return ""; if (!x.n) return x.status ? `<span class="bl-sfc">リード：${esc(x.status)}</span>` : ""; return `<span class="bl-sfc ${x.won ? "won" : x.lost ? "lost" : ""}" title="${esc(x.last)}（${esc(x.lastDate)}）">商談${x.n}・${esc(String(x.last).replace(/^\d+\s*[:：]\s*/, "").slice(0, 8))}</span>`; };
  let sfPolling = "";
  async function sfPoll(key) {
    sfPolling = key; let j = null; try { j = (await api(`/api/mochica/bales/lists/${encodeURIComponent(key)}/sf-link`)).job; } catch {}
    const el = document.querySelector("[data-sfst]"); const b = document.querySelector("[data-sf]");
    if (!j) { if (sfPolling === key && el && cur === key && /段階目/.test(el.textContent)) { el.textContent = "SF との結びつけが途中で止まりました（kinbot が再起動したため）。もう一度押してください。"; if (b) { b.disabled = false; b.textContent = "SF と結び直す"; } } sfPolling = ""; return; }
    // 進み具合：全体の％のバー・何段階目か・いまの作業と件数・経過時間（2026-11-15 田中さん「進捗がわかるように」）
    if (el && cur === key) { const sec = Math.round((Date.now() - (j.at || Date.now())) / 1000); const el2 = `${Math.floor(sec / 60)}分${String(sec % 60).padStart(2, "0")}秒`;
      el.innerHTML = j.error ? `SF と結びつけられませんでした：${esc(j.error)}` : j.running ? `<div class="bl-prog"><div class="bl-bar"><i style="width:${j.pct || 1}%"></i></div><b>${j.pct || 0}%</b></div><small>${j.no || 1} / ${j.of || 6} 段階目 ・ ${esc(j.step)} ・ 経過 ${el2}</small>` : "SF と結びつけました。"; }
    if (b && cur === key) { b.disabled = !!j.running; b.textContent = j.running ? "結びつけています…" : "SF と結び直す"; }
    if (j.running) { setTimeout(() => sfPoll(key), 3000); return; }
    sfPolling = ""; if (!j.error) load();
  }
  // ===== 表示項目（2026-12-01 福井さん「SF みたいな表示項目編集」「チェックリストで選択」「ログインした人ごと」）=====
  //   左：選べる項目のチェックリスト（kinbot の列・Bales の一覧の列・そのほか取り込んだ項目）。チェックを付けると「表示する順」の最後に入る
  //   右：表示する順。つまんで動かす・矢印・×で外す。保存すると、リスト管理の全部の表がこの並びになる（その人のアカウントに覚える）
  //   開いたリストに無い項目（ほかのリストにだけある項目）も消さずに残す（別の表では出るため）。「このリストには無い」と添える
  const ICO_UP = '<svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 10.5 8 6l4.5 4.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICO_DN = '<svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 5.5 8 10l4.5-4.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICO_RM = '<svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
  const ICO_GRIP = '<svg width="10" height="14" viewBox="0 0 10 14" aria-hidden="true"><g fill="currentColor"><circle cx="3" cy="3" r="1.3"/><circle cx="7" cy="3" r="1.3"/><circle cx="3" cy="7" r="1.3"/><circle cx="7" cy="7" r="1.3"/><circle cx="3" cy="11" r="1.3"/><circle cx="7" cy="11" r="1.3"/></g></svg>';
  function colSheet(l, ctx) {
    const C = window.mcCols; if (!C) { alert("表示項目の画面を読み込めませんでした。ページを読み直してください。"); return; }
    const ch = C.choices(l, labelOf), find = C.index(ch), byKey = new Map(ch.map((c) => [c.key, c]));
    // isDef：おすすめの並びのまま（保存しても「選んでいない」にしておき、おすすめが変わったらそれに付いていく）
    let order = (colPref || ctx.now || []).map((c) => ({ key: c.key, label: c.label })), isDef = !colPref && !savedCols(l.list_key), dragI = -1;
    const GRP = [["kinbot", "kinbot の項目"], ["view", "Bales の一覧の項目"], ["cols", "そのほか取り込んだ項目（入っている件数）"]];
    const sh = sheet(`<h3>表示項目</h3>
      <p class="mc-note">チェックを付けた項目を表に出します。並びは右の「表示する順」で、つまんで動かすか矢印で変えられます。<b>リスト管理のすべての表で同じ並び</b>になり、あなたのアカウントに覚えます（どのパソコンで開いても同じ）。</p>
      <div class="bl-colw">
        <div class="bl-colc"><input type="search" data-cf placeholder="項目を探す（名前・英字の項目名）" class="bl-cf"><div class="bl-cols" data-cl>${GRP.map(([g, t]) => { const xs = ch.filter((c) => c.grp === g); return xs.length ? `<div class="bl-colg">${t}</div>${xs.map((c) => `<label data-ck="${esc((c.key + " " + c.label).toLowerCase())}"><input type="checkbox" value="${esc(c.key)}"><span><b>${esc(c.label)}</b>${c.note ? `<small>${esc(c.note)}</small>` : c.label !== c.key ? `<small>${esc(c.key)}</small>` : ""}</span>${c.grp === "cols" && c.n != null ? `<small>${Number(c.n).toLocaleString()}件</small>` : ""}</label>`).join("")}` : ""; }).join("")}</div></div>
        <div class="bl-colo"><div class="bl-colo-h">表示する順<small data-cn></small></div><ol class="bl-colol" data-co></ol></div>
      </div>
      <div class="bl-colf"><button type="button" class="mt-btn ghost" data-creset>おすすめの並びに戻す</button><span class="sp"></span><button type="button" class="mt-btn ghost" data-ccancel>やめる</button><button type="button" class="mt-btn" data-csave>保存</button></div>
      <p class="mc-note" data-cmsg role="status"></p>`);
    const msg = (t) => { sh.querySelector("[data-cmsg]").textContent = t || ""; };
    const drawO = () => {
      sh.querySelector("[data-co]").innerHTML = order.map((o, i) => { const c = find(o); const lb = c ? (c.grp === "cols" ? o.label || c.label : c.label) : o.label || o.key;
        return `<li draggable="true" data-i="${i}" class="${c ? "" : "miss"}"><span class="grip" title="つまんで動かす">${ICO_GRIP}</span><span class="lb"><b title="${esc(lb)}">${esc(lb)}</b>${c ? "" : "<small>このリストには無い項目（ほかの表では出ます）</small>"}</span><button type="button" data-mv="-1" title="上へ" aria-label="上へ" ${i ? "" : "disabled"}>${ICO_UP}</button><button type="button" data-mv="1" title="下へ" aria-label="下へ" ${i < order.length - 1 ? "" : "disabled"}>${ICO_DN}</button><button type="button" class="rm" data-rm title="外す" aria-label="外す">${ICO_RM}</button></li>`; }).join("")
        || '<li class="none">表示する項目がありません。左のチェックで選んでください。</li>';
      sh.querySelector("[data-cn]").textContent = `${order.length} / ${C.MAX}項目`;
      const on = new Set(order.map((o) => (find(o) || o).key));
      sh.querySelectorAll("[data-cl] input[type=checkbox]").forEach((x) => { x.checked = on.has(x.value); });
    };
    drawO();
    sh.querySelector("[data-cf]").addEventListener("input", (e) => { const v = e.target.value.trim().toLowerCase(); sh.querySelectorAll("[data-ck]").forEach((x) => { x.hidden = v && !x.dataset.ck.includes(v); }); });
    // チェック：付けたら最後に足す・外したら並びから抜く（上限を超えるときは付けない）
    sh.querySelector("[data-cl]").addEventListener("change", (e) => { const x = e.target; if (!x.matches("input[type=checkbox]")) return; const c = byKey.get(x.value); if (!c) return;
      if (x.checked) { if (order.length >= C.MAX) { x.checked = false; msg(`表示できるのは ${C.MAX}項目までです。ほかの項目を外してから選んでください。`); return; } order.push({ key: c.key, label: c.label }); }
      else order = order.filter((o) => (find(o) || o).key !== c.key);
      isDef = false; msg(""); drawO(); });
    const ol = sh.querySelector("[data-co]");
    ol.addEventListener("click", (e) => { const li = e.target.closest("li[data-i]"); const b = e.target.closest("button"); if (!li || !b) return; const i = Number(li.dataset.i);
      if (b.hasAttribute("data-rm")) order.splice(i, 1); else if (b.dataset.mv) order = C.move(order, i, i + Number(b.dataset.mv)); else return;
      isDef = false; msg(""); drawO(); });
    // つまんで動かす：落とした行の位置へ入れる
    const clearOver = () => ol.querySelectorAll(".over,.drag").forEach((x) => x.classList.remove("over", "drag"));
    ol.addEventListener("dragstart", (e) => { const li = e.target.closest("li[data-i]"); if (!li) return; dragI = Number(li.dataset.i); li.classList.add("drag"); e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setData("text/plain", String(dragI)); } catch {} });
    ol.addEventListener("dragover", (e) => { if (dragI < 0) return; e.preventDefault(); const li = e.target.closest("li[data-i]"); ol.querySelectorAll(".over").forEach((x) => { if (x !== li) x.classList.remove("over"); }); if (li) li.classList.add("over"); });
    ol.addEventListener("drop", (e) => { if (dragI < 0) return; e.preventDefault(); const li = e.target.closest("li[data-i]"); const to = li ? Number(li.dataset.i) : order.length - 1;
      if (to !== dragI) { order = C.move(order, dragI, to); isDef = false; msg(""); } dragI = -1; drawO(); });
    ol.addEventListener("dragend", () => { dragI = -1; clearOver(); });
    sh.querySelector("[data-creset]").addEventListener("click", () => { order = (ctx.def || []).map((c) => ({ key: c.key, label: c.label })); isDef = true; drawO(); msg("おすすめの並びにしました。「保存」を押すと決まります。"); });
    sh.querySelector("[data-ccancel]").addEventListener("click", () => closeSheet());
    sh.querySelector("[data-csave]").addEventListener("click", async (e) => {
      const val = isDef ? null : C.clean(order);
      if (val && !val.length) { msg("表示する項目を1つ以上選んでください。"); return; }
      const b = e.currentTarget; b.disabled = true; msg("保存しています…");
      try {
        const j = await api("/api/mccall/ui-prefs/bales-cols", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ val }) });
        colPref = Array.isArray(j.val) && j.val.length ? j.val : null;
        // 前の「リストごとにブラウザに覚えた列」は、もう使わないので消す（おすすめに戻したのに前の列が出る、を防ぐ）
        try { Object.keys(localStorage).filter((k) => k.startsWith("kb_bales_cols2_")).forEach((k) => localStorage.removeItem(k)); } catch {}
        closeSheet(); detail();
      } catch (er) { b.disabled = false; msg(`保存できませんでした：${er.message}　もう一度「保存」を押してください。`); }
    });
  }
  // ===== 会社まとめ（2026-11-20 福井さん）=====
  //   前は「取り込んだ全部の項目」と「詳しい中身」（Bales の読み先がほぼ 404 で空）を並べていて、ほとんど空白だった。
  //   いまは、会社の情報・商談の状態・先方の担当者・組織・当社側の担当・架電の履歴を、Bales と SF と MOCHICALL から集めて1枚に出す。
  //   値の無い項目は出さない（空欄を並べない）。
  const SFL = "https://ap10.lightning.force.com/lightning/r";
  const LEGAL = /(株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|社会福祉法人|医療法人社団|医療法人財団|医療法人|学校法人|宗教法人|特定非営利活動法人|NPO法人|地方独立行政法人|独立行政法人|国立大学法人|生活協同組合|農業協同組合|協同組合|信用金庫|弁護士法人|税理士法人|監査法人|司法書士法人|行政書士法人|社会保険労務士法人|\(株\)|\(有\))/;
  const legalOf = (s) => { const m = String(s || "").normalize("NFKC").match(LEGAL); return m ? ({ "(株)": "株式会社", "(有)": "有限会社" }[m[1]] || m[1]) : ""; };
  const has = (v) => v !== "" && v != null && v !== false;
  // [見出し, 値, 値が HTML か] の並びを、値のあるものだけ2列で出す
  const kv = (pairs) => { const f = pairs.filter(([, v]) => has(v)); return f.length ? `<div class="bl-kv">${f.map(([k, v, html]) => `<div><small>${esc(k)}</small><span>${html ? v : esc(v)}</span></div>`).join("")}</div>` : ""; };
  const ln = (u) => (u ? `<a href="${esc(/^https?:/i.test(u) ? u : "http://" + u)}" target="_blank" rel="noopener">${esc(u)}</a>` : "");
  const ymd = (s) => { if (!s) return ""; const x = new Date(s); return isNaN(x) ? String(s).slice(0, 10) : `${x.getFullYear()}/${x.getMonth() + 1}/${x.getDate()}`; };
  const ymdhm = (s) => { if (!s) return ""; const x = new Date(s); return isNaN(x) ? String(s) : `${ymd(s)} ${String(x.getHours()).padStart(2, "0")}:${String(x.getMinutes()).padStart(2, "0")}`; };
  const sec = (title, sub, body) => (body ? `<section class="bl-sec bl-co"><div class="bl-st">${esc(title)}${sub ? `<small>${esc(sub)}</small>` : ""}</div>${body}</section>` : "");
  const tbl = (heads, rows) => (rows.length ? `<div class="bl-tbl"><table><thead><tr>${heads.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((c) => `<tr>${c.map((x) => `<td title="${esc(String(x).replace(/<[^>]+>/g, ""))}">${x}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : "");
  const chip = (t, cls = "") => (t ? `<span class="bl-chip ${cls}">${esc(t)}</span>` : "");
  const stageCls = (s) => (/受注|^0[6-8]/.test(s || "") ? "won" : /失注|NG|ロスト/.test(s || "") ? "lost" : "");
  async function leadSheet(l, rid, row) {
    const sh = sheet('<div class="mc-note">読み込んでいます…</div>');
    let r; try { r = await api(`/api/mochica/bales/lists/${encodeURIComponent(l.list_key)}/rows/${encodeURIComponent(rid)}`); } catch (e) { sh.innerHTML = `<div class="mc-note">読めませんでした：${esc(e.message)}</div>`; return; }
    const draw = (c, mts) => { if (!sheetEl || !sheetEl.contains(sh)) return; sh.innerHTML = companyHtml(rid, r, row, c, mts); bindSheet(sh); };
    draw(null, null);
    // SF と MiiTel は後から足す：Bales の分を先に見せて待たせない
    const coName = String((r.data || {}).companyName || "");
    const pc = api(`/api/mochica/bales/lists/${encodeURIComponent(l.list_key)}/rows/${encodeURIComponent(rid)}/company`).catch((e) => ({ sfError: "読めませんでした：" + e.message, calls: [] }));
    const pm = window.mcMeetingsOf && coName ? window.mcMeetingsOf((x) => !!x && coNorm(x) === coNorm(coName)).catch(() => []) : Promise.resolve([]);
    const [c, mts] = await Promise.all([pc, pm]); draw(c, mts);
  }
  function bindSheet(sh) {
    sh.querySelectorAll("[data-openco]").forEach((b) => b.addEventListener("click", () => { const co = b.dataset.openco; closeSheet(); if (window.mcOpenCompany) window.mcOpenCompany(co); }));
  }
  function companyHtml(rid, r, row, c, mts) {
    const raw = r.raw || {}, d = r.data || {}; const B = { ...d, ...raw };
    const L = (c && c.lead) || null, A = (c && c.account) || null; const H = (L && L.hear) || {};
    const pick = (...v) => { const x = v.find(has); return x == null ? "" : x; };
    const name = B.companyName || (L && L.company) || (A && A.name) || "（会社名なし）";
    const legal = legalOf(name);
    const arr = (v) => (Array.isArray(v) ? v : []);
    const tags = arr(raw.freeTags).map((t) => t && t.text).filter(Boolean);
    const srcs = arr(raw.leadSources).map((t) => t && t.name).filter(Boolean);
    const camps = arr(raw.sfCampaigns).map((t) => t && t.name).filter(Boolean);

    const opps = (c && c.opps) || []; const last = opps[0] || null;
    const group = (c && c.group) || [];
    const calls = (c && c.calls) || [];
    // ===== 見出し：会社名と、いまの状態がひと目で分かる札 =====
    const hot = row && row.__hot ? `<span class="bl-hotc">${hotCell(row.__hot)}</span>` : "";
    const head = `<h3>${esc(name)}</h3>
      <div class="bl-chips">${chip(legal, "lg")}${chip(B.lastLeadStageName ? "Bales：" + B.lastLeadStageName : "")}${chip(L && L.status ? "SF リード：" + L.status : "")}${chip(A && A.status ? "取引先：" + A.status : "", stageCls(A && A.status))}${chip(last ? "最新の商談：" + last.stage : "", stageCls(last && last.stage))}${hot}</div>
      <div class="bl-sflinks"><a class="mt-btn ghost" href="https://mochica.balescloud.jp/app/lead-list?callTargetId=${encodeURIComponent(B.callTargetId || rid)}" target="_blank" rel="noopener">Bales ↗</a>${L ? `<a class="mt-btn ghost" href="${SFL}/Lead/${esc(L.id)}/view" target="_blank" rel="noopener">SF のリード ↗</a>` : ""}${A ? `<a class="mt-btn ghost" href="${SFL}/Account/${esc(A.id)}/view" target="_blank" rel="noopener">SF の取引先 ↗</a>` : ""}${mts && mts.length ? `<button type="button" class="mt-btn ghost" data-openco="${esc(mts[0].co)}">MiiTel の商談（${mts.length}件）</button>` : ""}</div>`;
    // ===== 会社の情報 =====
    const info = kv([["会社名", name], ["法人格", legal], ["代表電話", pick(B.companyTel1, A && A.phone, L && L.phone)], ["住所", pick(A && A.addr, B.companyAddress, L && L.addr)],
      ["会社 URL", ln(pick(B.companyUrl, A && A.web, L && L.web)), true], ["業種", pick(A && A.industry, B.businessCategory, L && L.industry)], ["従業員数", pick(A && A.emp, B.numberOfEmployees, L && L.emp)],
      ["法人番号", A && A.corpNo], ["採用ページ", ln(A && A.recruit), true], ["LINE の登録名", A && A.line], ["利用中の ATS", H["利用中ATS"]], ["採用人数", H["採用人数(選択リスト)"]], ["エントリー数", H["エントリー数"]],
      ["今のサービスの更新月", H["現利用サービス更新予定月"]], ["リードの出どころ", [...srcs, L && L.source].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join("、")], ["SF キャンペーン", camps.join("、")], ["タグ", tags.join("、")],
      ["アプローチ禁止", H["アプローチ禁止の種類"]], ["Bales に入った日", ymd(B.createdAt)], ["SF リードの作成日", L && L.created], ["取引先になった日", A && A.since]]);
    // ===== 商談の状態 =====
    const nx = nextOfRow(B, raw);
    const state = kv([["Bales のステージ", B.lastLeadStageName ? `${B.lastLeadStageName}${has(B.lastLeadStageStayDays) ? `（${B.lastLeadStageStayDays}日目）` : ""}` : ""], ["SF リードの状態", L ? `${L.status}${L.converted ? "（コンバート済み）" : ""}` : ""],
      ["取引先の状態", A && A.status], ["最新の商談", last ? `${last.stage}（${last.type ? last.type + "・" : ""}${last.date}）` : ""], ["商談の回数", opps.length ? `${opps.length}件` : ""],
      ["架電の回数", has(B.callResultsCount) ? `${B.callResultsCount}回` : ""], ["最後の架電", B.lastCalledAt ? `${ymdhm(B.lastCalledAt)}　${B.callResult || ""}` : ""], ["最後のコメント", pick(B.lastCalledComment, B.lastActivityComment)],
      ["次にやること", nx ? `${nx.reservedAt ? ymdhm(nx.reservedAt) + "　" : ""}${nx.name || ""}${nx.comment ? (nx.name ? "：" : "") + nx.comment : ""}${nx.owner ? `（${nx.owner}）` : ""}` : ""],
      ["活動予定", [H["活動予定日時"], H["活動予定コメント"]].filter(Boolean).join("　")], ["顧客の現状", H["顧客の現状"]], ["顧客の課題感", H["顧客の課題感"]], ["検討開始時期", H["検討開始時期"]], ["ペンディング理由", H["ペンディング理由"]],
      ["失注した日", H["失注商談失注日"] ? `${H["失注商談失注日"]}${H["失注商談失注前ステージ"] ? `（失注前：${H["失注商談失注前ステージ"]}）` : ""}` : ""],
      ["失注理由", [H["失注商談失注理由大"], H["失注商談失注理由中"], H["失注商談失注理由小"]].filter(Boolean).join(" ／ ")], ["失注理由の詳細", H["失注商談失注理由詳細"]], ["負けた競合", H["失注商談バッティング負け競合"]], ["失注後の次のアクション", H["失注後次回アクション日"]]]);
    const oppT = tbl(["商談日", "商談名", "事業", "段階", "担当", "アポ獲得", "失注理由"], opps.map((o) => [esc(o.date), `<a href="${SFL}/Opportunity/${esc(o.id)}/view" target="_blank" rel="noopener">${esc(o.name)}</a>`, esc(o.type), `<span class="bl-stg ${stageCls(o.stage)}">${esc(o.stage)}</span>`, esc(o.owner), esc(o.apo), esc([o.lost, o.detail].filter(Boolean).join("："))]));
    // ===== 先方の担当者：Bales・SF のリード・同じ会社のほかのリード・取引先責任者を1つの表に（同じ名前は1行にまとめる）=====
    const ppl = []; const nk = (s) => String(s || "").normalize("NFKC").replace(/\s|様|さん/g, "");
    const add = (p) => {
      const k = nk(p.name); const vague = !k || /^(ご?担当者?|採用担当|人事)$/.test(k);
      if (vague && !p.phone && !p.email) return;
      // Bales は名字だけ（志水）、SF はフルネーム（志水 亮介）のことが多いので、片方が片方の頭なら同じ人とみる
      const same = (x) => { const a = nk(x.name); return a === k || (a.length >= 2 && k.length >= 2 && (a.startsWith(k) || k.startsWith(a))); };
      const o = vague ? null : ppl.find(same);
      if (o && k.length > nk(o.name).length) o.name = p.name;   // 長いほう（フルネーム）を残す
      if (o) { for (const f of ["title", "dept", "phone", "email"]) if (!o[f] && p[f]) o[f] = p[f]; if (!o.src.includes(p.src)) o.src.push(p.src); } else ppl.push({ ...p, src: [p.src] });
    };
    add({ name: B.targetName, title: B.position, dept: B.department, phone: pick(B.personalTel, B.companyTel1), email: B.email, src: "Bales" });
    if (L) add({ name: L.name, title: L.title, phone: L.phone || L.mobile, email: L.email, src: "SF リード" });
    for (const o of (c && c.others) || []) add({ name: o.name, title: o.title, phone: o.phone, email: o.email, src: `SF リード（${o.status || "状態なし"}）` });
    for (const o of (c && c.contacts) || []) add({ name: o.name, title: o.title, dept: o.dept, phone: o.phone, email: o.email, src: `取引先責任者${o.biz ? "（" + o.biz + "）" : ""}` });
    const pplT = tbl(["名前", "役職", "部署", "電話", "メール", "出どころ"], ppl.map((p) => [esc(p.name || "（名前なし）"), esc(p.title), esc(p.dept), esc(p.phone), esc(p.email), esc(p.src.join("・"))]));
    // ===== 組織：法人格・従業員数・部署・拠点・同じ法人のほかの事業の取引先 =====
    const depts = [...new Set(ppl.map((p) => p.dept).filter(Boolean))];
    const site = (() => { const m = String(name).normalize("NFKC").replace(LEGAL, " ").trim().match(/\s(\S.*)$/); return m ? m[1] : ""; })();   // 「法人名 ＋ 施設名」の施設名
    const org = kv([["法人格", legal], ["従業員数", pick(A && A.emp, B.numberOfEmployees, L && L.emp)], ["事業所・施設", site], ["わかっている部署", depts.join("、")], ["わかっている役職", [...new Set(ppl.map((p) => p.title).filter(Boolean))].join("、")]]);
    const grpT = group.length > 1 ? tbl(["事業", "取引先名", "状態", "担当"], group.map((g) => [esc(g.biz), `<a href="${SFL}/Account/${esc(g.id)}/view" target="_blank" rel="noopener">${esc(g.name)}</a>`, esc(g.status), esc(g.owner)])) : "";
    // ===== 当社側の担当 =====
    //   BALES の所有者（operatorName）は出さず、表の所有者の列と同じ「今の担当」を出す（2026-12-22 福井さん）
    const nowOwn = (row && row.__ow != null ? row.__ow : row && (row.__mc || (row.__as !== "（未割り振り）" && row.__as))) || "";
    const ours = kv([["所有者", nowOwn || (row && (row.__as || row.__ow != null) ? "いません" : "")], ["次の予定の担当", nx && nx.owner && nx.owner.name !== nowOwn ? nx.owner.name : ""], ["SF リードの所有者", L && L.owner], ["取引先の所有者", A && A.owner],
      ["商談の担当", [...new Set(opps.map((o) => o.owner).filter(Boolean))].join("、")], ["アポを取った人", [...new Set(opps.map((o) => o.apo).filter(Boolean))].join("、")], ["前の失注商談の所有者", H["失注商談所有者"]],
      ["MOCHICALL で掛けた人", [...new Set(calls.map((x) => x.caller).filter(Boolean))].join("、")]]);
    // ===== 架電の履歴（MOCHICALL）と MiiTel の商談 =====
    const callT = tbl(["日時", "掛けた人", "相手", "つながり", "結果", "メモ", "次"], calls.map((x) => [esc(ymdhm(x.created_at)), esc(x.caller), esc(x.person), esc(x.reach), esc([x.outcome, x.reason].filter(Boolean).join("：")), esc(x.memo), esc(ymdhm(x.apo_at || x.next_at))]));
    const mtT = mts && mts.length ? tbl(["日時", "商談", "担当"], mts.slice(0, 20).map((m) => [esc(ymdhm(m.at)), esc(m.title), esc(m.host)])) : "";
    return `${head}${!c ? '<div class="mc-note" style="margin-top:6px">SF を読んでいます…</div>' : ""}${c && c.sfError ? `<div class="bl-diag" style="margin-top:8px">${esc(c.sfError)}</div>` : ""}
      ${sec("会社の情報", "", info)}
      ${sec("商談の状態", opps.length ? `SF の商談 ${opps.length}件` : c ? "SF の商談なし" : "", state + (oppT ? `<div class="bl-h4">商談の一覧</div>${oppT}` : ""))}
      ${sec("先方の担当者", ppl.length ? `${ppl.length}人` : "", pplT)}
      ${sec("組織", group.length > 1 ? `同じ法人の取引先 ${group.length}件` : "", org + (grpT ? `<div class="bl-h4">同じ法人のほかの事業</div>${grpT}` : ""))}
      ${sec("当社側の担当", "", ours)}
      ${sec("架電の履歴（MOCHICALL）", calls.length ? `${calls.length}件` : "", callT)}
      ${sec("MiiTel の商談", mts && mts.length ? `${mts.length}件` : "", mtT)}`;
  }
  let sheetEl = null;
  function sheet(html) { closeSheet(); sheetEl = document.createElement("div"); sheetEl.className = "bl-sheet-bg"; sheetEl.innerHTML = `<div class="bl-sheet"><button type="button" class="bl-x" aria-label="閉じる">×</button><div class="bl-sheet-in">${html}</div></div>`;
    sheetEl.addEventListener("click", (e) => { if (e.target === sheetEl) closeSheet(); }); sheetEl.querySelector(".bl-x").addEventListener("click", closeSheet); document.body.appendChild(sheetEl); return sheetEl.querySelector(".bl-sheet-in"); }
  // 割り振る：選んだリード（選ばなければ、いまの表の条件に合う全部）を、MOCHICALL のかけるリストに入れて、選んだ人で交互に分ける
  // 割り振る：選んだリード（選ばなければ、いまの表の条件に合う全部）を、リスト管理の「メンバー別」にいる人へ交互に分ける（2026-11-23 田中さん）。
  //   kinbot の中の担当にする（メンバー別のカード・所有者の列に出る）。kinbot のアカウントがある人の分は、MOCHICALL のかけるリストにも入れる
  const nmKey = (x) => String(x || "").normalize("NFKC").replace(/[\s　]/g, "").replace(/賴/g, "頼").replace(/[齊齋斎]/g, "斉").replace(/邊|邉/g, "辺").replace(/髙/g, "高").replace(/﨑/g, "崎");
  // 名前から kinbot のアカウントのメールを引く（割り振りと同じ結びつけ方：空白・異体字をそろえ、合わなければ苗字で1人に決まるときだけ）。見つからなければ空
  let repsMemo = null;
  async function repEmail(nm) {
    if (!repsMemo) { try { repsMemo = (await api("/api/mochica/reps")).items || []; } catch { return ""; } }
    const k = nmKey(nm); const hits = k.length >= 2 ? repsMemo.filter((u) => nmKey(u.name).startsWith(k)) : [];
    const u = repsMemo.find((x) => nmKey(x.name) === k) || (hits.length === 1 ? hits[0] : null);
    return u ? String(u.email || "").toLowerCase() : "";
  }
  async function assignSheet(l, total, csvQ, owners = []) {
    const oc = ownerCol(l);
    if (!owners.length && oc) { try { owners = (await api(`/api/mochica/bales/lists/${encodeURIComponent(l.list_key)}/values?col=${encodeURIComponent(oc)}`)).items || []; } catch {} }
    if (members == null) { try { members = (await api("/api/mochica/bales/members")).members; } catch { members = null; } }
    // メンバー別に出している人（「メンバー追加」で選んだ人。選んでいなければ所有者の全員）
    const names = Array.isArray(members) && members.length ? members : owners.map((o) => o.v);
    if (!names.length) { alert("メンバー別にメンバーがいません。リスト管理の「メンバー追加」で選んでください。"); return; }
    // kinbot のアカウントと名前で結びつける（空白・異体字の違いはそろえて比べる）
    let users = []; try { users = (await api("/api/mochica/reps")).items || []; } catch {}
    const uOf = new Map(users.map((u) => [nmKey(u.name), u]));
    // 名前がそのまま合わなければ、苗字だけ（「福井」→「福井聖」）で1人に決まるときだけ結びつける
    const byPrefix = (k) => { const hits = k.length >= 2 ? users.filter((u) => nmKey(u.name).startsWith(k)) : []; return hits.length === 1 ? hits[0] : null; };
    const ppl = names.map((nm) => { const u = uOf.get(nmKey(nm)) || byPrefix(nmKey(nm)); return { name: nm, email: u ? String(u.email).toLowerCase() : "" }; });
    // MOCHICALL のリストに入れる欄は外した（2026-11-23 田中さん「これはいらない」）。割り振りは kinbot の中の担当だけ
    const n = selRows.size || total;
    const sh = sheet(`<h3 class="bl-sh-t">割り振る</h3>
      <p class="mc-note" style="line-height:1.8">${selRows.size ? `選んだ <b>${n.toLocaleString()}件</b>` : `いまの表の条件に合う <b>${n.toLocaleString()}件</b>（選んでいないので全部）`}を、選んだ人で交互に分けます（ホットなリードから順に配るので偏りません）。<br>分けたリードは、その人の担当になります（メンバー別のカード・所有者の列に出ます）。</p>
      <label class="mc-note" style="display:block;margin:12px 0 4px;font-weight:800">分ける人（リスト管理のメンバー別）</label><div class="bl-mpick" data-am>${ppl.map((p, i) => `<label><input type="checkbox" value="${i}"><span>${esc(p.name)}</span>${p.email ? "<small>MOCHICALL にも入る</small>" : ""}</label>`).join("")}</div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px"><button type="button" class="mt-btn" data-ago>割り振る</button></div>`);
    sh.querySelector("[data-ago]").addEventListener("click", async (e) => {
      const btn = e.currentTarget; const pick = [...sh.querySelectorAll("[data-am] input:checked")].map((x) => ppl[Number(x.value)]);
      if (!pick.length) { alert("分ける人を選んでください"); return; }
      btn.disabled = true; btn.textContent = "割り振っています…";
      try {
        // 選んでいなければ、いまの表の条件に合う全部の印を集める
        //   ほかのリストから追加した行（印にタブが入る）は、このリストの割り振りでは動かさない（「かけるリストに追加」で追加し直す）
        let keys = [...selRows].filter((k) => !k.includes("\t"));
        if (selRows.size && !keys.length) throw new Error("選んだのはほかのリストから追加した会社だけです。「かけるリストに追加」で追加し直してください");
        if (!keys.length) for (let off = 0; ; off += 5000) { const a = await api(`/api/mochica/bales/lists/${encodeURIComponent(l.list_key)}/rows?${csvQ}&offset=${off}&limit=5000`); keys.push(...a.rows.map((d) => d.__k)); if (a.rows.length < 5000 || keys.length >= 5000) break; }
        keys = keys.slice(0, 5000);
        const r = await api(`/api/mochica/bales/lists/${encodeURIComponent(l.list_key)}/assign-plan`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rowKeys: keys, people: pick }) });
        // kinbot のアカウントがある人の分は、MOCHICALL のリストにも入れる（その人がかける）
        const listId = Number((sh.querySelector("[data-al]") || {}).value || 0); let mc = { added: 0, moved: 0, banned: 0, dup: 0 };
        if (listId) for (const [email, ks] of Object.entries(r.plan || {})) { const x = await api("/api/mccall/from-bales-assign", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ listKey: l.list_key, rowKeys: ks, listId, members: [email] }) }); for (const k of Object.keys(mc)) mc[k] += x[k] || 0; }
        closeSheet(); selRows.clear();
        alert(`${gateMsg(r) ? `${gateMsg(r)}

` : ""}割り振りました：${r.per.map((p) => `${p.name} ${p.n}件`).join("・")}${listId ? `\nMOCHICALL：新しく入れた ${mc.added}件・付け替え ${mc.moved}件${mc.banned ? `・アプローチ禁止で入れなかった ${mc.banned}件` : ""}${mc.dup ? `・ほかと重なって入れなかった ${mc.dup}件` : ""}` : ""}`);
        detail();
      } catch (er) { alert(`割り振れませんでした：${er.message}`); btn.disabled = false; btn.textContent = "割り振る"; }
    });
  }
  function closeSheet() { if (sheetEl) { sheetEl.remove(); sheetEl = null; } }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(); });
  // 拡張機能から最後に届いた様子：取り込めないときに、どこで止まったかを見る（2026-11-15）
  function diagHtml() {
    if (!diag) return '<div class="bl-diag"><b>拡張機能の様子</b>拡張機能からまだ何も届いていません。kinbot-ext を 2.2.3 に入れ直し、kinbot の画面を一度開いてから、Bales のリード一覧で右下の「kinbot に取り込む」を押してください。ボタンが出ないときは、拡張機能が古いか、入っていません。</div>';
    const why = diag.nohook ? "Bales のページの中で、一覧を読む部分が動いていませんでした（ページを読み込み直すと動きます）。" : diag.cands.length ? `一覧らしいデータが ${diag.cands.length} 個見えています。` : "一覧らしいデータが見つかりませんでした。下の通り道を見て直します。";
    return `<div class="bl-diag"><b>拡張機能の様子</b>${esc(dt(diag.at))} ・ 版 ${esc(diag.ver || "?")} ・ ${esc(diag.href)}<br>${esc(why)}
      ${diag.cands.length ? `<div class="bl-dl">${diag.cands.map((c) => `<div>${esc(c.ep)} … ${c.n}件${c.total != null ? `／全${c.total}` : ""}${c.pager ? `（めくり：${esc(c.pager)}）` : "（めくり方不明）"}<small>${esc(c.keys.join(", "))}</small></div>`).join("")}</div>` : ""}
      ${diag.seen.length ? `<details><summary>見えた通り道（${diag.seen.length}）</summary><div class="bl-dl">${diag.seen.map((x) => `<div>${esc(x.ep)} <small>${x.status || ""} ${esc(x.ct)} ${x.len >= 0 ? x.len + "文字" : ""} ${x.arr >= 0 ? "並び" + x.arr : ""}</small></div>`).join("")}</div></details>` : ""}</div>`;
  }
  // 控えを出したあとで、裏で読み直した答えが前とちがっていたら、いまの画面を出し直す（2026-12-01）。
  //   見ている途中でじゃましないよう、窓（リードの中身・割り振りなど）を開いている間・入力している間・切り口タブを使っている間は待つ。
  //   出し直しても、スクロールの位置（ページと表の中）は元のままにする
  let redrawT = 0;
  function softRedraw() {
    clearTimeout(redrawT);
    const root = $("mcBalesView"); if (!root || root.closest("[hidden]")) return;   // 見えていないときは、次に開いたときに新しい控えで出る
    const ae = document.activeElement;
    const busy = document.querySelector(".bl-sheet-bg, .bl-thpop") || (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && (root.contains(ae) || ($("mcHeadList") && $("mcHeadList").contains(ae))));
    if (busy) { redrawT = setTimeout(softRedraw, 1500); return; }
    if (mode === "home" && homeTab === "cuts") return;   // 切り口タブは自分で読み直す（条件を作っている途中の画面を消さない）
    const y = window.scrollY, inner = [...root.querySelectorAll("*")].filter((el) => el.scrollTop || el.scrollLeft).map((el) => [el.className, el.scrollTop, el.scrollLeft]);
    root.style.minHeight = root.offsetHeight + "px";   // 出し直す一瞬にページが縮んで、スクロールが跳ねないように
    const back = () => requestAnimationFrame(() => { root.style.minHeight = "";
      for (const [cls, top, left] of inner) { const el = cls && [...root.querySelectorAll("*")].find((x) => x.className === cls); if (el) { el.scrollTop = top; el.scrollLeft = left; } }
      if (Math.abs(window.scrollY - y) > 2) window.scrollTo(0, y); });
    load().then(back, back);
  }
  if (window.mcSnap) window.mcSnap.on((urls) => { for (const u of urls) if (used.has(u)) { softRedraw(); return; } });
  window.mcBalesView = load;
})();
