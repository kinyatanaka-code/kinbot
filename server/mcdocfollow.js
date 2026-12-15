// 資料の追いかけ（2026-12-14 福井さん「資料送付後に追いかけができる機能を。見られた・開封の通知を MOCHICALL で。
//   自分が資料送付した企業を追いかけられるようにしたい」）。
//
// MOCHICALL の資料送付は doc-room（会社ごとのルーム）の URL をメールで送っている（2026-11-17〜）。
// doc-room は「だれが・何回・何秒・どのページを見たか」を数えているので、その一覧（/admin/summary?view=list）を kinbot が読み、
// 送った記録（mc_doc_sends）に控えて、送った本人の画面に「見られた」を知らせる。
//
// メール自体の開封（画像を仕込む方式）は使わない：送信の共通部分（google.js）が文字だけのメールしか送れず、
// 画像の開封は Apple のメールが勝手に開いたことにする・Outlook は画像を止める、で当てにならないため。
// 「資料のルームを開いた」＝実際に中身を見た、を開封の合図にする。
//
// ここは DB にも doc-room にも触らない計算だけ（テストで本番の量を測れるように、mccall.js から分けた）。

// ルームの URL を比べるための鍵。送ったときの URL と、doc-room の一覧の URL で ? や末尾の / が違っても同じにする
export function roomKey(u) {
  try { const x = new URL(String(u || "")); return (x.host + x.pathname).replace(/\/+$/, "").toLowerCase(); }
  catch { return ""; }
}

const num = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? n : 0; };
const when = (v) => { if (!v) return null; const t = new Date(v); return isNaN(t) ? null : t.toISOString(); };
const clipT = (v, n) => String(v ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, n);

// いちばん長く見られたところ（「何に興味がありそうか」を電話の前に分かるように）。doc-room の画面と同じ選び方
export function topPage(r) {
  if (r && r.top && r.top.label) return clipT(r.top.label, 80);
  let best = null;
  for (const d of (r && r.documents) || []) {
    const title = clipT(d.title || "資料", 40);
    if (d.kind === "video") { if (num(d.watched_sec) && (!best || num(d.watched_sec) > best.sec)) best = { sec: num(d.watched_sec), label: `${title}（動画）` }; continue; }
    for (const [p, sec] of Object.entries(d.page_sec || {})) if (num(sec) && (!best || num(sec) > best.sec)) best = { sec: num(sec), label: `${title} ${p}ページ` };
  }
  return best ? best.label : "";
}

// doc-room の一覧の1行 → 控えておく値（列の名前は mc_doc_sends の列と同じ）
export function roomStats(r, nowIso) {
  return {
    view_count: num(r.view_count), viewer_count: num(r.viewer_count), total_sec: num(r.total_sec),
    cta_clicks: num(r.cta_clicks), shares: num(r.shares),
    first_view_at: when(r.first_view_at), last_view_at: when(r.last_view_at), booked_at: when(r.booked_at),
    // 資料の中の「予約する」を最後に押した時刻。日程調整の動きとして熱さ（mcheat.js）に入れる（2026-12-15 福井さん
    //   「日程調整検知は doc-room と MOCHICALL からの日程調整 URL の両方で」）
    last_cta_at: when(r.last_cta_at),
    // いま見ている（live）は、見えた時刻だけ残す。見終わったら一覧に出てこないことがあるので、古くなった時刻で「もう見ていない」と分かる
    live_at: r.live ? (when(r.live.at) || nowIso) : null,
    live_page: r.live ? clipT(r.live.page_label, 80) : "",
    top_page: topPage(r),
  };
}
const STAT_COLS = ["view_count", "viewer_count", "total_sec", "cta_clicks", "shares", "first_view_at", "last_view_at", "booked_at", "last_cta_at", "top_page"];

// 一覧の行を、控えてある送付の記録に当てて「変わったものだけ」返す（変わっていない行は書かない＝DB を無駄に書かない）。
//   当て方：送ったときに控えたルームの番号 → URL。どちらにも当たらないルーム（doc-room の画面で作ったもの等）は無視する
function sendIndex(sends) {
  const byRoom = new Map(), byUrl = new Map();
  for (const s of sends) { if (s.room_id) byRoom.set(String(s.room_id), s); const k = roomKey(s.url); if (k) byUrl.set(k, s); }
  return { byRoom, byUrl };
}
export function matchRooms(rooms, sends, nowIso, idx = sendIndex(sends)) {
  const { byRoom, byUrl } = idx;
  const out = [];
  for (const r of rooms || []) {
    if (!r) continue;
    const s = (r.room_id != null && byRoom.get(String(r.room_id))) || byUrl.get(roomKey(r.url));
    if (!s) continue;
    const v = roomStats(r, nowIso);
    const same = (k) => (k.endsWith("_at") ? (when(s[k]) || null) === v[k] : String(s[k] ?? (typeof v[k] === "number" ? 0 : "")) === String(v[k] ?? ""));
    const changed = STAT_COLS.some((k) => !same(k)) || !!v.live_at || (!s.room_id && r.room_id != null);
    if (!changed) continue;
    out.push({ id: s.id, room_id: s.room_id || (r.room_id != null ? String(r.room_id).slice(0, 80) : null), ...v, live_at: v.live_at || when(s.live_at), live_page: v.live_at ? v.live_page : (s.live_page || "") });
  }
  return out;
}
// サーバーで使うのはこちら：1,000 ルームごとにほかの人の頼みへ順番を譲る（10分に1回の全部読みで数千ルームあっても、架電の画面を待たせない）
export async function matchRoomsAsync(rooms, sends, nowIso, size = 1000) {
  const list = rooms || [], out = [];
  // 送付の索引づくりも、1,000 件ごとに譲る（URL を読み解くのが数千件だと重い）
  const idx = { byRoom: new Map(), byUrl: new Map() };
  for (let i = 0; i < sends.length; i += size) {
    const part = sendIndex(sends.slice(i, i + size));
    for (const [k, v] of part.byRoom) idx.byRoom.set(k, v);
    for (const [k, v] of part.byUrl) idx.byUrl.set(k, v);
    await new Promise((r) => setImmediate(r));
  }
  for (let i = 0; i < list.length; i += size) {
    out.push(...matchRooms(list.slice(i, i + size), null, nowIso, idx));
    if (i + size < list.length) await new Promise((r) => setImmediate(r));
  }
  return out;
}

// 「いま見ている」とみなす長さ。doc-room の一覧を読むのは2分に1回なので、それより少し長く
export const LIVE_MS = 4 * 60e3;

// 送付の記録（会社ごとに何回か送っていることもある）を、会社ごとの1行にまとめて、追いかけの順に並べる。
//   段：live（いま見ている）→ hot（見られた・まだかけていない）→ wait（まだ見られていない）→ done（見られた後にかけた・終わった会社）
export function groupFollow(rows, now = Date.now()) {
  const by = new Map();
  for (const r of rows) {
    const k = r.lead_id; let g = by.get(k);
    if (!g) {
      // 架電の結果を「資料送付」で記録すると、次の時刻を選ばなければ会社は終わり（done）になる（mccall.js の記録）。
      //   それは「資料を送って、あとは向こう次第」という意味で、まさにここで追いかける会社なので、終わった会社に数えない
      //   （2026-12-14 本番で確かめたら、送った4社が全部「終わった会社」に入っていた）
      g = { leadId: k, company: r.company || "", person: r.person || "", list: r.list_name || "", attempts: r.attempts || 0, lastAt: r.last_at || null,
        leadDone: (!!r.done && r.last_outcome !== "doc_send") || !!r.dup_of, lastOutcome: r.last_outcome || "", sends: 0, sentAt: null, firstSentAt: null, docName: "", to: "",
        views: 0, viewers: 0, totalSec: 0, cta: 0, shares: 0, booked: false, firstView: null, lastView: null, liveAt: null, livePage: "", topPage: "", sendIds: [] };
      by.set(k, g);
    }
    g.sends++; g.sendIds.push(r.id);
    const sent = when(r.created_at);
    if (!g.sentAt || sent > g.sentAt) { g.sentAt = sent; g.docName = r.doc_name || ""; g.to = r.to_addr || ""; if (r.top_page) g.topPage = r.top_page; }
    if (!g.firstSentAt || sent < g.firstSentAt) g.firstSentAt = sent;
    g.views += num(r.view_count); g.viewers += num(r.viewer_count); g.totalSec += num(r.total_sec); g.cta += num(r.cta_clicks); g.shares += num(r.shares);
    if (r.booked_at) g.booked = true;
    const fv = when(r.first_view_at), lv = when(r.last_view_at), la = when(r.live_at);
    if (fv && (!g.firstView || fv < g.firstView)) g.firstView = fv;
    if (lv && (!g.lastView || lv > g.lastView)) { g.lastView = lv; if (r.top_page) g.topPage = r.top_page; }
    if (la && (!g.liveAt || la > g.liveAt)) { g.liveAt = la; g.livePage = r.live_page || ""; }
  }
  const items = [...by.values()].map((g) => {
    const live = !!g.liveAt && now - Date.parse(g.liveAt) < LIVE_MS;
    if (live && (!g.lastView || g.liveAt > g.lastView)) g.lastView = g.liveAt;
    const viewed = !!g.firstView || g.views > 0 || live;
    // 見られた後にかけたか：会社の最後の架電（だれがかけても）が最後に見られた時刻より後なら「追いかけ済み」
    const calledAfter = viewed && g.lastAt && g.lastView && Date.parse(g.lastAt) >= Date.parse(g.lastView);
    const stage = live ? "live" : g.leadDone || g.booked ? "done" : !viewed ? "wait" : calledAfter ? "done" : "hot";
    const daysSent = g.sentAt ? Math.max(0, Math.floor((now - Date.parse(g.sentAt)) / 86400e3)) : 0;
    return { ...g, live, viewed, stage, daysSent };
  });
  const rank = { live: 0, hot: 1, wait: 2, done: 3 };
  const t = (v) => (v ? Date.parse(v) : 0);
  // 同じ段の中：見られたものは最後に見られた順、まだのものは送った順（古い＝長く放っているものを先に）
  items.sort((a, b) => rank[a.stage] - rank[b.stage] || (a.stage === "wait" ? t(a.sentAt) - t(b.sentAt) : t(b.lastView || b.sentAt) - t(a.lastView || a.sentAt)));
  return items;
}

// 秒 → 「2分10秒」
export function secText(sec) { const n = num(sec); return n >= 60 ? `${Math.floor(n / 60)}分${n % 60 ? `${n % 60}秒` : ""}` : `${n}秒`; }
const jst = (v) => new Date(v).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
// 会社の履歴（タイムライン）の「資料送付」の行に足す1行。まだ doc-room を読めていない古い送付は何も足さない
export function docViewLine(s) {
  if (!s || !s.url) return "";
  if (num(s.view_count) || s.first_view_at) {
    return [`閲覧：${num(s.view_count) || 1}回`, s.first_view_at ? `初回 ${jst(s.first_view_at)}` : "", s.last_view_at ? `最後 ${jst(s.last_view_at)}` : "",
      num(s.total_sec) ? `合計 ${secText(s.total_sec)}` : "", s.top_page ? `いちばん見たところ：${s.top_page}` : "",
      num(s.cta_clicks) ? `予約画面を開いた${s.last_cta_at ? `（${jst(s.last_cta_at)}）` : ""}` : "", s.booked_at ? "予約されました" : "",
      num(s.shares) ? `社内に共有 ${num(s.shares)}回` : ""].filter(Boolean).join("・");
  }
  return s.view_synced_at || s.room_id ? "閲覧：まだ見られていません" : "";
}

// ---- 日程調整の動き（2026-12-15 福井さん「日程調整検知は doc-room と MOCHICALL からの日程調整 URL の両方で検知できるように」）----
// 熱さ（mcheat.js）は MOCHICALL の日程調整 URL（mc_book_links の opened_at / booked_at / open_n）だけを見ていた。
// 資料（doc-room）の中の「予約する」を押したのも同じ「日程を決めようとしている」合図なので、同じ形の行にして一緒に渡す。
//   opened_at：最後に予約画面を開いた時刻（古い控えで時刻が無いときは最後に見た時刻）／booked_at：doc-room で予約まで済んだ時刻
// 会社をまとめて見るところ（今日の分の並び・口コミの並び）で使う SQL。$1＝会社の番号の配列。mc_book_links の読み方（14日）にそろえる
export const DOC_BOOK_SQL = `SELECT lead_id, COALESCE(last_cta_at, last_view_at) AS opened_at, booked_at, cta_clicks AS open_n, 'doc' AS src FROM mc_doc_sends
  WHERE lead_id = ANY($1::int[]) AND (cta_clicks > 0 OR booked_at IS NOT NULL) AND COALESCE(last_cta_at, last_view_at, booked_at) >= now() - interval '14 days'`;
export function docBookRows(sends) {
  const out = [];
  for (const s of sends || []) {
    if (!s || !(num(s.cta_clicks) || s.booked_at)) continue;
    out.push({ src: "doc", opened_at: when(s.last_cta_at) || when(s.last_view_at), booked_at: when(s.booked_at), open_n: num(s.cta_clicks) || 1, lead_id: s.lead_id });
  }
  return out;
}

// ---- 資料のどこを見たか（2026-12-15 福井さん「調布白雲福祉会でどのページを見たのかを取得できてなかった。MOCHICALL 上でも資料のどこを見ているか分かるように」）----
// doc-room の一覧（/admin/summary?view=list）は軽くするため「いちばん長く見た1ページ」しか返さず、
// 冒頭の動画だけ見た・ページの名前が無い、などのときは空になる。ページごとの秒数はルームの詳細（GET /admin/rooms/:id）にあるので、
// 会社を開いたときだけそれを読み、画面で棒にできる形にする（ここは計算だけ。読むのは mccall.js）。
const tagObj = (v) => { if (v && typeof v === "object") return v; try { const o = JSON.parse(v || "{}"); return o && typeof o === "object" ? o : {}; } catch { return {}; } };
// doc-room の画面と同じ名前の付け方（p.3 料金（料金））。名前もタグも無いページは「3ページ」
function pageName(titles, tags, p) {
  const t = clipT(titles[String(p)], 40), g = clipT(tags[String(p)], 20);
  return t ? `p.${p} ${t}${g && !t.includes(g) ? `（${g}）` : ""}` : g ? `p.${p}（${g}）` : `${p}ページ`;
}
export function pageDetail(r) {
  if (!r || typeof r !== "object") return null;
  const docs = [];
  let best = null;
  for (const d of (r.documents || []).slice(0, 20)) {
    const title = clipT(d.title || "資料", 60);
    if (d.kind === "video") {
      const sec = num(d.watched_sec);
      docs.push({ title, kind: "video", sec, reach: d.reach_pct == null ? null : Math.min(100, num(d.reach_pct)), pages: [] });
      if (sec && (!best || sec > best.sec)) best = { sec, label: `${title}（動画）` };
      continue;
    }
    const titles = tagObj(d.page_titles), tags = tagObj(d.page_tags);
    const pages = Object.entries(d.page_sec || {}).map(([p, sec]) => ({ page: num(p), sec: num(sec) }))
      .filter((x) => x.page && x.sec).sort((a, b) => a.page - b.page).slice(0, 300)
      .map((x) => ({ ...x, label: pageName(titles, tags, x.page) }));
    for (const x of pages) if (!best || x.sec > best.sec) best = { sec: x.sec, label: `${title} ${x.label}` };
    docs.push({ title, kind: d.kind || "pdf", sec: num(d.total_sec) || pages.reduce((a, x) => a + x.sec, 0), pageCount: num(d.page_count), maxPage: num(d.max_page),
      reach: d.reach_pct == null ? null : Math.min(100, num(d.reach_pct)), pages });
  }
  // 資料のページではなく、ルームの冒頭の紹介動画（資料に入っていない動画＝pv）を見ていた秒数。
  //   ページの秒数が 0 なのに合計の秒数だけある、という会社（＝調布白雲福祉会のような）の理由がここで分かる
  const pvSec = (r.links || []).reduce((a, l) => a + num(l && l.pv_sec), 0);
  // だれが見たか（送った相手・社内に共有された先）。見ていないリンクは出さない
  const people = (r.links || []).filter((l) => l && num(l.views)).slice(0, 10).map((l) => ({
    who: l.parent_token || l.kind === "shared" ? `共有先${l.label ? `（${clipT(l.label, 30)}）` : ""}` : "送った相手",
    views: num(l.views), sec: num(l.total_sec), last: when(l.last_view_at) }));
  const lv = r.live || r.viewing_now || null;
  return {
    views: num(r.view_count), totalSec: num(r.total_sec), firstView: when(r.first_view_at), lastView: when(r.last_view_at),
    cta: num(r.cta_clicks), lastCta: when(r.last_cta_at), booked: when(r.booked_at), pvSec, docs, people,
    top: best ? best.label : "",
    live: lv ? { at: when(lv.at || lv.since), label: clipT(lv.page_label || "", 80), title: clipT(lv.document_title || "", 60) } : null,
  };
}
