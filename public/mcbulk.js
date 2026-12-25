// SHOBO の左の並び「メール一斉配信」「フォーム営業」（2026-12-24 福井さん「ASUMOで実装していた内容を参考にして…SHOBOに新規サイドバーをそれぞれ追加」）
//   流れ：送り先 → 文面 → 確認と送信 → 結果。どちらも同じ作りで、kind（mail / form）だけが違う。数えて決めるのはサーバー（server/mcbulk.js）。
//   実際に送るのは、サーバーの送信フラグが OFF の間は止まっていて、「送ったことにする」記録だけが残る（画面の上にそう出す）。
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const api = async (u, o) => {
    const r = await fetch(u, { credentials: "include", ...(o && o.body ? { method: o.method || "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(o.body) } : o || {}) });
    const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.error || `エラー ${r.status}`); e.j = j; throw e; } return j;
  };
  const hm = (s) => { if (!s) return ""; const d = new Date(s); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  const ST = { draft: "下書き", scheduled: "予約中", running: "送信中", done: "終わり", canceled: "取り消し" };
  const IT = { queued: "送る予定", sent: "送りました", dry: "送ったことにした", failed: "送れなかった", skipped: "外した", unsub: "配信停止" };
  const ICO = {
    mail: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><rect x="3.5" y="5.5" width="17" height="13" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="m5 8 7 5 7-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    form: '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><rect x="4.5" y="3.5" width="15" height="17" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8.5 9h7M8.5 13h7M8.5 16.5h4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  };
  const OKI = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#E3F4EC" stroke="#1d9e75" stroke-width="2"/><path d="m8 12.3 2.8 2.8L16.2 9.5" fill="none" stroke="#0d5b47" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const NGI = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#FDEDE4" stroke="#C4572A" stroke-width="2"/><path d="M12 7.5v5.5M12 16.4v.2" fill="none" stroke="#A2480C" stroke-width="2.4" stroke-linecap="round"/></svg>';
  const RP = { reply: "返信あり", optout: "配信停止の希望", bounce: "不達" };
  const S = {};   // kind ごとの状態

  function st(kind) { return (S[kind] ||= { kind, box: null, state: null, list: [], sel: null, det: null, tab: "to", sources: null, msg: "", busy: false, found: [], pick: [] }); }
  const word = (k) => (k === "mail" ? "メール一斉配信" : "フォーム営業");

  async function load(s, keep) {
    try {
      const [state, list] = await Promise.all([api(`/api/mccall/bulk/state?kind=${s.kind}`), api(`/api/mccall/bulk/campaigns?kind=${s.kind}`)]);
      s.state = state; s.list = list.items;
      if (s.sel && !s.list.some((c) => c.id === s.sel)) s.sel = null;
      if (s.sel) s.det = await api(`/api/mccall/bulk/campaigns/${s.sel}`); else s.det = null;
    } catch (e) { s.msg = e.message; }
    if (!keep) draw(s);
  }

  function banner(s) {
    const t = s.state; if (!t) return "";
    const off = t.sendOn ? "" : `<div class="bk-note warn" role="status"><b>いまは実際には送りません。</b>送信のスイッチが OFF なので、「送ったことにする」記録だけが残り、${s.kind === "mail" ? "メール" : "フォーム"}は1通も外へ出ません。本番で送り始めるのは、オーナーが決めてからです。</div>`;
    const on = t.sendOn ? `<div class="bk-note ok" role="status">実際に送る設定です。1日の上限は ${t.cap}${s.kind === "mail" ? "通" : "件"}（今日は ${t.used}）。</div>` : "";
    return off + on;
  }

  function draw(s) {
    const box = s.box; if (!box) return; const t = s.state;
    if (!t) { box.innerHTML = `<div class="mc-note">${s.msg ? esc(s.msg) : "読み込んでいます…"}</div>`; return; }
    const c = s.det && s.det.item;
    box.innerHTML = `<div class="bk">
      ${banner(s)}
      <div class="bk-top">
        <label class="bk-sel"><span>${word(s.kind)}</span><select data-bk="pick" aria-label="配信を選ぶ"><option value="">配信を選ぶ…</option>${s.list.map((x) => `<option value="${x.id}"${x.id === s.sel ? " selected" : ""}>${esc(x.name)}（${ST[x.status] || x.status}・${x.done}/${x.total}）</option>`).join("")}</select></label>
        ${t.admin ? `<button type="button" class="bk-btn pri" data-bk="new">${ICO[s.kind]}新しく作る</button>` : '<span class="bk-sub">作る・送るのは管理者だけです</span>'}
        ${s.msg ? `<span class="bk-msg" role="status">${esc(s.msg)}</span>` : ""}
      </div>
      ${c ? body(s, c) : `<div class="bk-empty">${s.list.length ? "上で配信を選ぶか、「新しく作る」を押してください。" : "まだ配信がありません。「新しく作る」から始めます。"}</div>`}
    </div>`;
    wire(s);
  }

  function body(s, c) {
    const tabs = [["to", "1 送り先"], ["text", "2 文面"], ["go", "3 確認と送信"], ["res", "4 結果"]];
    return `<div class="bk-box">
      <div class="bk-h"><b>${esc(c.name)}</b><span class="bk-st ${c.status}">${ST[c.status] || c.status}</span>
        ${c.status === "scheduled" || c.status === "running" ? '<button type="button" class="bk-btn" data-bk="cancel">取り消す</button>' : ""}</div>
      <div class="bk-tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" data-bk="tab" data-k="${k}" aria-selected="${s.tab === k}" class="${s.tab === k ? "on" : ""}">${l}</button>`).join("")}</div>
      <div class="bk-pane">${s.tab === "to" ? paneTo(s, c) : s.tab === "text" ? paneText(s, c) : s.tab === "go" ? paneGo(s, c) : paneRes(s, c)}</div></div>`;
  }

  function counts(d) { const k = d.counts || {}; return `<span class="bk-chip">送る予定 ${k.queued || 0}</span><span class="bk-chip">外した ${k.skipped || 0}</span><span class="bk-chip">送った ${k.sent || 0}</span><span class="bk-chip">送ったことにした ${k.dry || 0}</span><span class="bk-chip">失敗 ${k.failed || 0}</span><span class="bk-chip">配信停止 ${k.unsub || 0}</span>`; }

  function paneTo(s, c) {
    const editable = c.status === "draft" && s.state.admin; const src = s.sources;
    const it = s.det.items;
    return `${editable ? `<div class="bk-row">
        <label>グループ（保存した絞り込み）<select data-bk="srcg"><option value="">選ぶ…</option>${(src ? src.groups : []).map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join("")}</select></label>
        <button type="button" class="bk-btn" data-bk="usegroup">この条件で入れる</button>
        <label>リスト（今日かけるリストなど）<select data-bk="srcl"><option value="">選ぶ…</option>${(src ? src.lists : []).map((g) => `<option value="${g.id}">${esc(g.name)}（${g.n}社）</option>`).join("")}</select></label>
        <button type="button" class="bk-btn" data-bk="uselist">この条件で入れる</button></div>
      <div class="bk-row"><label>会社名で探して選ぶ<input type="search" data-bk="find" placeholder="2文字から" autocomplete="off"></label></div>
      <div class="bk-find">${s.found.map((f) => `<label class="bk-pk"><input type="checkbox" data-bk="pk" value="${f.id}"${s.pick.includes(f.id) ? " checked" : ""}><b>${esc(f.company)}</b><small>${esc(f.person || "")}</small></label>`).join("")}
        ${s.pick.length ? `<button type="button" class="bk-btn pri" data-bk="useleads">選んだ ${s.pick.length} 社を入れる</button>` : ""}</div>` : ""}
      <p class="bk-sub">${c.source && c.source.label ? `送り先：${esc(c.source.label)}` : "送り先はまだありません。"}アポ禁・直近3か月以内に断られた会社・配信停止・同じ会社への重ね送りは、自動で外れます（理由が下に出ます）。</p>
      <div class="bk-chips">${counts(s.det)}</div>
      ${s.kind === "form" && c.status === "draft" ? '<div class="bk-row"><button type="button" class="bk-btn" data-bk="probe">フォームを探す（10社ずつ）</button><span class="bk-sub">相手のホームページを数ページ見て、問い合わせフォームの場所と「営業お断り」の記載を調べます（送りません）。</span></div>' : ""}
      ${table(s, it)}`;
  }

  function table(s, items) {
    if (!items.length) return "";
    return `<div class="bk-wrap"><table class="bk-tbl"><thead><tr><th>会社</th><th>${s.kind === "mail" ? "宛先" : "フォーム"}</th><th>状態</th><th>理由・メモ</th></tr></thead><tbody>${items.map((i) => {
      const alt = s.kind === "mail" && i.alt_addr ? `<div class="bk-alt"><span class="bk-src ${i.alt_src === "sf" ? "sf" : "kb"}">${i.alt_src === "sf" ? "SF" : "kinbot"}</span>${esc(i.alt_addr)}${i.status === "queued" && s.det.item.status === "draft" && s.state.admin ? ` <button type="button" class="bk-mini" data-bk="swap" data-i="${i.id}">こちらにする</button>` : ""}</div>` : "";
      const src = s.kind === "mail" && i.to_addr && i.pick_src ? `<span class="bk-src ${i.pick_src === "sf" ? "sf" : "kb"}" title="${i.pick_src === "sf" ? "SF のアドレスを使います" + (i.alt_addr ? "（SF の更新日が新しいため）" : "") : "kinbot のアドレスを使います"}">${i.pick_src === "sf" ? "SF" : "kinbot"}</span>` : "";
      const sfx = s.kind === "mail" && i.sf_checked === false ? '<div class="bk-alt"><span class="bk-src ng">SF 未確認</span>SF を読めなかったので、配信を断る印を確かめられていません</div>' : "";
      const where = s.kind === "mail" ? `${src}${esc(i.to_addr || "")}${alt}${sfx}` : (i.form_url ? `<a href="${esc(i.form_url)}" target="_blank" rel="noopener">${esc(i.form_url.replace(/^https?:\/\//, "").slice(0, 40))}</a>` : "");
      const pr = i.probe ? (i.probe.status === "found" ? "フォーム確認済み" : i.probe.note || "") : (s.kind === "form" && i.status === "queued" ? "未確認" : "");
      return `<tr class="${i.status}"><td>${esc(i.company || "")}</td><td>${where}</td><td><span class="bk-st ${i.status}">${IT[i.status] || i.status}</span>${i.reply ? ` <span class="bk-rp ${i.reply}">${RP[i.reply] || i.reply}</span>` : ""}</td><td>${esc(i.why || pr)}</td></tr>`;
    }).join("")}</tbody></table></div>`;
  }

  function paneText(s, c) {
    const ed = c.status === "draft" && s.state.admin;
    return `<div class="bk-col">
      <label>配信の名前<input data-bk="name" value="${esc(c.name)}" maxlength="60" ${ed ? "" : "disabled"}></label>
      <label>件名<input data-bk="subject" value="${esc(c.subject)}" ${ed ? "" : "disabled"}></label>
      <label>本文<textarea data-bk="bodytx" rows="12" ${ed ? "" : "disabled"}>${esc(c.body)}</textarea></label>
      <p class="bk-sub">差し込み：{会社名} {担当者} {差出人} {差出人の会社名}。${s.kind === "mail" ? "送信者の名前・住所・窓口・配信停止の方法は、送るときに本文の末尾へ自動で付きます。" : "署名は書かないほうが読まれます（入力欄に名前・電話が別にあります）。"}</p>
      ${ed ? '<div class="bk-row"><button type="button" class="bk-btn pri" data-bk="savetext">文面を保存して確かめる</button></div>' : ""}
      <div id="bkPrev" class="bk-prev">${s.prev || ""}</div></div>`;
  }

  function paneGo(s, c) {
    const t = s.state, id = t.identity || {}, mail = s.kind === "mail", n = (s.det.counts || {}).queued || 0;
    const idForm = mail ? `<details class="bk-id" ${t.identityErrors.length ? "open" : ""}><summary>送信者の表示（特定電子メール法で必須）${t.identityErrors.length ? ' <span class="bk-st failed">未設定あり</span>' : ' <span class="bk-st sent">設定済み</span>'}</summary>
        <div class="bk-grid">
        <label>正式名称（登記上の法人名）<input data-id="legalName" value="${esc(id.legalName)}" placeholder="株式会社○○"></label>
        <label>郵便番号<input data-id="postalCode" value="${esc(id.postalCode)}" placeholder="160-0023"></label>
        <label>住所（番地・ビル名まで）<input data-id="address" value="${esc(id.address)}"></label>
        <label>窓口の電話<input data-id="contactPhone" value="${esc(id.contactPhone)}"></label>
        <label>窓口のメール<input data-id="contactEmail" value="${esc(id.contactEmail)}"></label>
        <label>窓口のURL（任意）<input data-id="contactUrl" value="${esc(id.contactUrl)}"></label></div>
        ${t.identityErrors.map((e) => `<p class="bk-err">${esc(e)}</p>`).join("")}${(t.identityWarnings || []).map((e) => `<p class="bk-warn">${esc(e)}</p>`).join("")}
        ${t.admin ? '<button type="button" class="bk-btn" data-bk="saveid">表示を保存</button>' : ""}</details>` : "";
    const optBox = mail ? `<details class="bk-id"><summary>配信停止した宛先（${t.optouts}件・二度と送りません）</summary>
        <p class="bk-sub">受け取った人が本文のリンクで止めると、自動でここに入ります。返信で「配信停止」と来たら、下で登録します。</p>
        <div class="bk-row"><label>アドレス<input data-bk="oaddr" placeholder="name@example.co.jp"></label><label>返信の文（任意）<input data-bk="otext" placeholder="貼ると、停止の依頼か判定します"></label><button type="button" class="bk-btn" data-bk="addopt">配信停止に登録</button></div></details>` : "";
    return `${mail ? '<div id="bkReady" class="bk-rd" role="status">送る前の準備を確かめています…</div>' : ""}${idForm}${optBox}
      <div class="bk-col">
        ${mail ? `<div class="bk-row"><label>試し送信の宛先（社内のアドレスだけ）<input data-bk="testto" placeholder="自分のメール"></label><button type="button" class="bk-btn" data-bk="test">自分に試し送信</button></div>` : ""}
        <p class="bk-sub">送る予定：<b>${n}</b>${mail ? "通" : "件"}　／　間隔 ${t.gapSec}秒　／　1日の上限 ${t.cap}${mail ? "通" : "件"}${s.kind === "form" ? "　／　本物の送信は夜（21:00〜翌7:00）だけ動きます" : ""}</p>
        ${c.status === "draft" && t.admin ? `<div class="bk-row"><label>送る日時<input type="datetime-local" data-bk="at"></label>
          <button type="button" class="bk-btn" data-bk="sched">この日時に予約する</button><button type="button" class="bk-btn pri" data-bk="now">いますぐ送る${t.sendOn ? "" : "（送ったことにする）"}</button></div>` : `<p class="bk-sub">${ST[c.status]}${c.scheduledAt ? `：${hm(c.scheduledAt)}` : ""}</p>`}
      </div>`;
  }

  function paneRes(s, c) {
    const k = s.det.counts || {};
    const rc = s.det.replyCounts || {}; const holds = s.det.holds || []; const mail = s.kind === "mail";
    const reps = mail && c.status !== "draft" ? `<div class="bk-chips"><span class="bk-chip rp">返信あり ${(rc.reply || 0)}</span><span class="bk-chip rp">配信停止の希望 ${rc.optout || 0}</span><span class="bk-chip rp">不達 ${rc.bounce || 0}</span><span class="bk-chip">自動応答 ${rc.auto || 0}（返信には数えません）</span></div>
      <div class="bk-row">${s.state.admin ? '<button type="button" class="bk-btn" data-bk="scanrep">返信を確かめる</button>' : ""}<span class="bk-sub">送ったメールのスレッドと、その不達の知らせだけを読みます（ほかのメールは読みません）。${s.state.replyAuto ? "15分ごとにも自動で読みます。" : "自動では読まず、このボタンで1回読みます。"}配信停止の希望は台帳に入り、届かなかった宛先には次から送りません。</span></div>` : "";
    const hold = holds.length ? `<div class="bk-hold"><b>配信停止かどうか迷う返信（${holds.length}件）</b><span class="bk-sub">確かめるまで、この宛先は次の送信から外れています。</span>${holds.map((h) => `<div class="bk-hr"><div><b>${esc(h.company || "")}</b> <small>${esc(h.addr)}</small><div class="bk-ex">${esc(h.excerpt || h.evidence || "")}</div></div>${s.state.admin ? `<button type="button" class="bk-btn" data-bk="rv" data-id="${h.id}" data-as="optout">配信停止にする</button><button type="button" class="bk-btn" data-bk="rv" data-id="${h.id}" data-as="ok">続けてよい</button>` : ""}</div>`).join("")}</div>` : "";
    return `<div class="bk-chips">${counts(s.det)}</div>
      ${s.det.note && (c.status === "scheduled" || c.status === "running") ? `<div class="bk-note warn" role="status"><b>いま止まっています。</b>${esc(s.det.note)}</div>` : ""}
      ${reps}${hold}
      ${c.status === "draft" ? '<p class="bk-sub">まだ予約していません。</p>' : ""}
      ${(k.dry || 0) > 0 ? '<p class="bk-note warn">「送ったことにした」は、送信のスイッチが OFF のため実際には送っていない記録です。</p>' : ""}
      <p class="bk-sub">${c.startedAt ? `開始 ${hm(c.startedAt)}` : ""} ${c.finishedAt ? `／ 終了 ${hm(c.finishedAt)}` : ""}　送った会社は、架電画面の履歴にも出ます。</p>
      ${table(s, s.det.items.filter((i) => i.status !== "queued" || c.status !== "draft"))}`;
  }

  // 送る前の準備：そろっているか・足りないときの直し方（値は出さない）。足りないときだけ開く
  async function loadReady(s) {
    const el = s.box && s.box.querySelector("#bkReady"); if (!el) return;
    try {
      const r = await api(`/api/mccall/bulk/campaigns/${s.sel}/ready`); const bad = r.items.filter((i) => !i.ok);
      const head = bad.length ? `送る前の準備：あと ${bad.length} 項目${r.blocking ? "（足りないうちは実際には送りません）" : ""}` : `送る前の準備：そろっています（${r.items.length}項目）`;
      el.innerHTML = `<details ${bad.length ? "open" : ""} class="${bad.length ? (r.blocking ? "ng" : "warn") : "ok"}"><summary>${bad.length ? NGI : OKI}<b>${head}</b></summary><ul>${r.items.map((i) => `<li class="${i.level}">${i.ok ? OKI : NGI}<span><b>${esc(i.label)}</b>${i.ok ? "" : `<small>${esc(i.fix)}</small>`}</span></li>`).join("")}</ul></details>`;
    } catch (e) { el.textContent = `準備の状態を読めませんでした：${e.message}`; }
  }

  function wire(s) {
    const box = s.box, $ = (k) => box.querySelector(`[data-bk="${k}"]`);
    const say = (m) => { s.msg = m; const e = box.querySelector(".bk-msg"); if (e) e.textContent = m; else draw(s); };
    const run = async (fn) => { if (s.busy) return; s.busy = true; try { await fn(); } catch (e) { say(e.message); } finally { s.busy = false; } };
    const reload = async (m) => { s.msg = m || ""; await load(s); };
    const cid = () => s.sel;
    $("pick")?.addEventListener("change", (e) => { s.sel = +e.target.value || null; s.tab = "to"; s.prev = ""; s.msg = ""; s.pick = []; s.found = []; load(s); });
    $("new")?.addEventListener("click", () => run(async () => {
      // 名前は日付つきで仮に付け、「2 文面」で直せる（入力の窓を出さずに、1回の操作で作れるように）
      const d = new Date(); const name = `${d.getMonth() + 1}/${d.getDate()} ${word(s.kind)}`;
      const r = await api("/api/mccall/bulk/campaigns", { body: { kind: s.kind, name } }); s.sel = r.item.id; s.tab = "to"; await reload("作りました。次に送り先を選びます（名前は「2 文面」で直せます）");
    }));
    box.querySelectorAll('[data-bk="tab"]').forEach((b) => b.addEventListener("click", async () => {
      s.tab = b.dataset.k; if (s.tab === "to" && !s.sources) s.sources = await api("/api/mccall/bulk/sources").catch(() => null);
      if (s.tab !== "to" && s.sel) s.det = await api(`/api/mccall/bulk/campaigns/${s.sel}`).catch(() => s.det); draw(s);
    }));
    if (s.tab === "to" && !s.sources) api("/api/mccall/bulk/sources").then((x) => { s.sources = x; draw(s); }).catch(() => {});
    const setTargets = (source) => run(async () => { const r = await api(`/api/mccall/bulk/campaigns/${cid()}/targets`, { body: { source } }); await reload(`${r.label}：送る ${r.queued} 社・外した ${r.skipped} 社${Object.keys(r.why).length ? `（${Object.entries(r.why).map(([k, v]) => `${k} ${v}`).join("・")}）` : ""}${r.sf && s.kind === "mail" ? `。SF を確かめました（呼び出し ${r.sf.calls} 回）：SF と違うアドレス ${r.sf.differs} 社・SF で配信を断っている ${r.sf.optedOut} 社${r.sf.failed ? `・読めなかった ${r.sf.failed} 社` : ""}` : ""}`); });
    $("usegroup")?.addEventListener("click", () => { const v = +box.querySelector('[data-bk="srcg"]').value; if (!v) return say("グループを選んでください"); setTargets({ type: "group", id: v }); });
    $("uselist")?.addEventListener("click", () => { const v = +box.querySelector('[data-bk="srcl"]').value; if (!v) return say("リストを選んでください"); setTargets({ type: "list", id: v }); });
    $("useleads")?.addEventListener("click", () => setTargets({ type: "leads", ids: s.pick }));
    let tm; $("find")?.addEventListener("input", (e) => { clearTimeout(tm); const q = e.target.value; tm = setTimeout(async () => { const r = await api(`/api/mccall/bulk/find?q=${encodeURIComponent(q)}`).catch(() => ({ items: [] })); s.found = r.items; const keep = e.target.value; draw(s); const f = box.querySelector('[data-bk="find"]'); if (f) { f.value = keep; f.focus(); } }, 300); });
    box.querySelectorAll('[data-bk="pk"]').forEach((i) => i.addEventListener("change", () => { const v = +i.value; s.pick = i.checked ? [...new Set([...s.pick, v])] : s.pick.filter((x) => x !== v); const keep = box.querySelector('[data-bk="find"]').value; draw(s); const f = box.querySelector('[data-bk="find"]'); if (f) f.value = keep; }));
    $("probe")?.addEventListener("click", () => run(async () => { say("相手のサイトを調べています…（10社で1〜2分）"); const r = await api(`/api/mccall/bulk/campaigns/${cid()}/probe`, { body: {} }); await reload(`調べた ${r.checked} 社：フォームあり ${r.found}・外した ${r.cut}・まだ ${r.rest} 社`); }));
    const saveText = async () => { await api(`/api/mccall/bulk/campaigns/${cid()}`, { method: "PUT", body: { name: $("name").value, subject: $("subject").value, body: $("bodytx").value } }); };
    $("savetext")?.addEventListener("click", () => run(async () => {
      await saveText(); const r = await api(`/api/mccall/bulk/campaigns/${cid()}/preview`, { body: {} });
      s.prev = `<div class="bk-pv"><small>見本（${esc(r.company)} あて）</small><b>${esc(r.subject)}</b><pre>${esc(r.body)}</pre>${r.check.issues.map((i) => `<p class="${i.severity === "error" ? "bk-err" : "bk-warn"}">${esc(i.message)}　→ ${esc(i.fix)}</p>`).join("") || '<p class="bk-ok">文面の検査：問題ありません</p>'}<small>${r.check.bodyChars}文字</small></div>`;
      await reload("文面を保存しました");
    }));
    $("saveid")?.addEventListener("click", () => run(async () => { const b = {}; box.querySelectorAll("[data-id]").forEach((i) => { b[i.dataset.id] = i.value; }); const r = await api("/api/mccall/bulk/identity", { method: "PUT", body: b }); await reload(`保存しました${r.warnings.length ? `（${r.warnings.join("／")}）` : ""}`); }));
    $("test")?.addEventListener("click", () => run(async () => { const to = $("testto").value; const r = await api(`/api/mccall/bulk/campaigns/${cid()}/test`, { body: { to } }); say(`${r.to} に試し送信しました`); }));
    $("addopt")?.addEventListener("click", () => run(async () => {
      const b = { addr: $("oaddr").value, text: $("otext").value };
      try { await api("/api/mccall/bulk/optouts", { body: b }); await reload("配信停止に登録しました"); }
      catch (e) { if (e.j && e.j.needForce && confirm(`${e.message}\nそれでも登録しますか？`)) { await api("/api/mccall/bulk/optouts", { body: { ...b, force: true } }); await reload("配信停止に登録しました"); } else throw e; }
    }));
    box.querySelectorAll('[data-bk="swap"]').forEach((b) => b.addEventListener("click", () => run(async () => { const r = await api(`/api/mccall/bulk/campaigns/${cid()}/items/${b.dataset.i}/swap`, { body: {} }); await reload(`宛先を ${r.to} に替えました`); })));
    $("scanrep")?.addEventListener("click", () => run(async () => {
      say("返信を確かめています…"); const r = await api(`/api/mccall/bulk/campaigns/${cid()}/replies/run`, { body: {} });
      const f = r.found || {}; await reload(r.errs && r.errs.length ? `読めませんでした：${r.errs.map((e) => e.why).join("／")}` : `確かめました：返信 ${f.reply || 0}・配信停止の希望 ${f.optout || 0}・不達 ${f.bounce || 0}・自動応答 ${f.auto || 0}（見た送信 ${r.items}件）`);
    }));
    box.querySelectorAll('[data-bk="rv"]').forEach((b) => b.addEventListener("click", () => run(async () => {
      if (b.dataset.as === "optout" && !confirm("この宛先を配信停止の台帳に入れます。二度と送らなくなります（台帳からは消せません）。よろしいですか？")) return;
      await api(`/api/mccall/bulk/replies/${b.dataset.id}/review`, { body: { as: b.dataset.as } }); await reload(b.dataset.as === "optout" ? "配信停止に登録しました" : "続けて送ってよいことにしました");
    })));
    if (s.tab === "go" && s.kind === "mail" && s.sel) loadReady(s);
    const sched = (body) => run(async () => { const r = await api(`/api/mccall/bulk/campaigns/${cid()}/schedule`, { body }); s.tab = "res"; await reload(r.real ? `予約しました（${r.queued}件）` : `予約しました（${r.queued}件）。送信のスイッチが OFF なので、実際には送らず「送ったことにする」記録だけ残します`); });
    $("sched")?.addEventListener("click", () => { const v = $("at").value; if (!v) return say("送る日時を入れてください"); sched({ at: new Date(v).toISOString() }); });
    $("now")?.addEventListener("click", () => { if (!confirm(s.state.sendOn ? "いますぐ送ります。よろしいですか？（送った分は取り消せません）" : "いますぐ「送ったことにする」記録を残します。実際には送りません。よろしいですか？")) return; sched({ now: true }); });
    $("cancel")?.addEventListener("click", () => run(async () => { if (!confirm("この配信を取り消します。まだ送っていない分は送りません。")) return; await api(`/api/mccall/bulk/campaigns/${cid()}/cancel`, { body: {} }); await reload("取り消しました"); }));
  }

  window.mcBulk = { render(box, kind) { const s = st(kind); s.box = box; s.msg = ""; load(s); } };
})();
