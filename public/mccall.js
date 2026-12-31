// SHOBO の架電画面（MOCHICALL）（2026-11-16 新しく作成。kincall の複製ではない）
//   左＝調べる（会社・番号ごとのつながった実績・受付で聞けたこと・SF）／中央＝操作（発信と2段の結果）／右＝これまで（1本の時系列）
//   キーボードだけで1件を終えられる：1〜9 で選ぶ・Enter で記録して次へ・Backspace で戻る・C で発信・S で飛ばす・Z で元に戻す・? で一覧
//   （2026-11-17 クリックだけにした版を、福井さんの指示でキー操作ありに戻した。クリックでもすべて操作できる）
//   確認はブラウザの小窓（alert/confirm）を使わない。知らせは上の1か所に1件ずつ。
//   2026-11-20 福井さん「架電を阻害する機能や表示は一切削除」：リストの一覧と「次の企業」の先出しをなくし、1社ずつしか見えない。
//   発信してからでないと結果を選べない（飛ばすのはいつでもできる）。つながらない・現アナは押した瞬間に記録して次へ。不在は掛け直す時間を選ぶ（聞けなければ1を押すだけ＝掛け直さない。2026-12-07 自動の掛け直しは廃止）。
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // 中身を変える操作をしたら、リスト管理の読み取りの控え（public/mcsnap.js）を捨てる・読み直させる（2026-12-01 福井さん「表示を0.5秒以内に」）
  const api = async (u, o = {}) => { const r = await fetch(u, { credentials: "include", headers: { "content-type": "application/json" }, ...o }); const j = await r.json().catch(() => ({})); if (o.method && window.mcSnap) window.mcSnap.wrote(u, o.method); if (!r.ok) throw Object.assign(new Error(j.error || `うまくいきませんでした（${r.status}）`), { status: r.status, data: j }); return j; };
  const post = (u, b) => api(u, { method: "POST", body: JSON.stringify(b || {}) });
  const ls = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} }, del(k) { try { localStorage.removeItem(k); } catch {} } };
  // 「飛ばす」は架電リストを完了扱いにはせず、このタブでの架電中だけ候補から外す。
  // sessionStorage なので、画面を読み直しても戻らず、ブラウザのタブを閉じれば次回は改めて検討できる。
  const ss = { get(k) { try { return sessionStorage.getItem(k); } catch { return null; } }, set(k, v) { try { sessionStorage.setItem(k, v); } catch {} } };
  const skippedIds = () => {
    try { return new Set(JSON.parse(ss.get("mcc_skipped_leads") || "[]").map(Number).filter((id) => id > 0)); }
    catch { return new Set(); }
  };
  const saveSkippedIds = (ids) => ss.set("mcc_skipped_leads", JSON.stringify([...ids]));
  // 書きかけのメモは会社ごとにこのパソコンに残す（通話中に別の会社へ移ったり、画面を読み直したりしても消えないように）
  const memoKey = (id) => `mcc_memo_${id}`;
  const digits = (v) => String(v || "").normalize("NFKC").replace(/[^0-9+]/g, "");
  const tm = (d) => { if (!d) return ""; const x = new Date(d); if (isNaN(x)) return String(d).slice(0, 10); return `${x.getMonth() + 1}/${x.getDate()} ${String(x.getHours()).padStart(2, "0")}:${String(x.getMinutes()).padStart(2, "0")}`; };
  const day = (d) => { const x = new Date(d); return isNaN(x) ? String(d).slice(0, 10) : `${x.getFullYear()}/${x.getMonth() + 1}/${x.getDate()}`; };
  const ICO = {
    flame: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3c.5 3 3 4.6 4.5 6.8A6.5 6.5 0 1 1 5.6 14c0-2.4 1.2-4.1 2.7-5.3.1 1.6.8 2.8 2 3.4C10 9 10.8 5.6 12 3z"/><path d="M12 20a2.6 2.6 0 0 1-2.6-2.6c0-1.5 1.2-2.3 2.1-3.4.3 1 .9 1.5 1.6 1.8a2.6 2.6 0 0 1-1.1 4.2z"/></svg>',
    phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/></svg>',
    skip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5l9 7-9 7z"/><path d="M19 5v14"/></svg>',
    help: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6"/><circle cx="12" cy="17" r=".6" fill="currentColor"/></svg>',
    mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M4 7l8 6 8-6"/></svg>',
    cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4M16 3v4M3 10h18M8 14h2M14 14h2M8 17.5h2"/></svg>',
    ban: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 6l-6 6 6 6"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
    person: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 20a8 8 0 0 1 16 0"/></svg>',
    bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>',
    doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M14 3v5h5"/><path d="M8.5 15.5s1.3-2.5 3.5-2.5 3.5 2.5 3.5 2.5-1.3 2.5-3.5 2.5-3.5-2.5-3.5-2.5z"/><circle cx="12" cy="15.5" r=".6" fill="currentColor"/></svg>',
    move: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h13"/><path d="M14 4.5L17.5 8 14 11.5"/><path d="M20 16H7"/><path d="M10 12.5L6.5 16 10 19.5"/></svg>',
    ban: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/></svg>',
  };

  const S = { meta: null, admin: false, tab: "call", lists: [], listId: parseInt(ls.get("mcc_list") || "0", 10) || 0, grp: parseInt(ls.get("mcc_grp") || "0", 10) || 0, queue: [], later: 0, skipped: skippedIds(), skippedInQueue: 0,
    d: null, cache: new Map(), f: null, notices: [], ni: 0, toast: null, busy: false, mounted: false, src: null, reps: null, ldBack: null };
  let memoEl = null;
  const CALL_TOOLS = [["mccWork", "ヒアリングを入力"], ["mccMemoPanel", "架電メモを書く"]];
  const blankForm = () => ({ step: "reach", reach: "", outcome: "", reason: "", hoursAsk: "", apoAt: "", apoMin: "", apoWho: "", nextAt: "", nextLabel: "", noRetry: false, memo: "", gate: { name: "", hours: "", direct: "", biz: "" }, hearing: {}, memoHearing: {}, editedNeed: new Set(), phone: "", dialed: false, dialAt: 0, picks: {}, person: false, talkManual: null, tool: "mccWork", hearingPage: 0 });

  // MOCHICA は Zoom Phone で架電する決まりなので、いつも Zoom アプリで発信する
  // （kinbot の Zoom 連携の状態を読む API は、インターンのアカウントでは開けないため見ない）
  //   番号の整え（「→3」などの書き足しを外す）と、Zoom に渡ったかの見張りは public/mcdial.js。読めていなくても今までどおり発信はできる
  const callHref = (v) => `zoomphonecall://${window.mcDial ? window.mcDial.dialNumber(v) : digits(v)}`;
  // その番号が、いま開いている会社の番号か（代表・リストの番号・追加の番号・担当者の番号のどれか）。
  //   2026-12-09 重大事故：ヒワサキを開いているのに、発信ボタンがトナミ運輸の番号のままで、別の会社にかかった。
  //   会社を開く処理が2つ重なり、遅れて返ってきた前の会社の番号が、次の会社の入力に書き込まれていた。
  //   発信に使う番号は、必ずいま出ている会社の番号に限る（違えば使わない・かけない）
  const ownPhone = (d, v) => { const n = digits(v); return !!(d && n.length >= 9 && (digits(d.lead && d.lead.phone) === n || (d.phones || []).some((p) => digits(p.number) === n))); };
  // コールモード（結果を入れたら次の会社に自動で発信。2026-12-05 福井さん）。中身は public/mccm.js。
  //   そのファイルが読めていなくても架電は今までどおり動くよう、無ければ何もしない呼び方にしておく
  const cm = (fn, ...a) => { const m = window.mcCallMode; return m && typeof m[fn] === "function" ? m[fn](...a) : undefined; };
  // 自動の発信が「会社が無い」で止まったときの1行（くわしい理由は中央の文に出ている）
  function cmEmptyWhy() {
    if (grpOn()) return `施策「${grpName()}」で今かけられる会社が無くなったので、自動の発信を止めました。リストの欄で「かけるリスト」に戻せます`;
    const t = !S.listId && S.today;
    if (t && !Number(t.left || 0)) return `かけるリストのあなたの分（${Number(t.n || 0)}件）をかけ終わったので、自動の発信を止めました`;
    return "いまかけられる会社が無いので、自動の発信を止めました（理由は下に出ています）";
  }

  function mount() {
    const root = $("mcCallView"); if (!root || S.mounted) return; S.mounted = true;
    root.innerHTML = `<div class="mcc">
      <div class="mcc-bar">
        <div class="mcc-tabs" role="tablist" id="mccTabs"></div>
        <select class="mcc-sel" id="mccList" aria-label="かけるリスト"></select>
        <button type="button" class="mcc-rb" id="mccRebuild" hidden title="自分のかけるリストを、今のデータで作り直す" aria-label="自分のかけるリストを作り直す"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/></svg></button>
        <div class="mcc-find" id="mccFind"><input type="search" class="mcc-sel" id="mccFindQ" autocomplete="off" aria-label="会社を探してかける" placeholder="会社名・電話・担当者で探してかける" /><div class="mcc-find-list" id="mccFindList" role="listbox" hidden></div></div>
        <div class="mcc-moves mcc-fu" id="mccFuWrap"><button type="button" class="mcc-btn" id="mccFu" hidden aria-label="追いかけ"></button><div class="mcc-moves-box" id="mccFuBox" hidden></div></div>
        <div class="mcc-moves mcc-df" id="mccDfWrap"><button type="button" class="mcc-btn" id="mccDf" hidden aria-label="資料の追いかけ"></button><div class="mcc-moves-box" id="mccDfBox" hidden></div></div>
        <div class="mcc-moves" id="mccMovesWrap"><button type="button" class="mcc-btn" id="mccMoves" hidden aria-label="移行の申請"></button><div class="mcc-moves-box" id="mccMovesBox" hidden></div></div>
        <div class="mcc-stats" id="mccStats" aria-label="今日の自分の数字"></div>
        <span class="mcc-sp"></span>
        <div class="mcc-cm" id="mccCm" hidden></div>
      </div>
      <div class="mcc-notice" id="mccNotice" role="status" aria-live="polite"></div>
      <div class="mcc-heat" id="mccHeat" role="status" aria-live="polite" hidden></div>
      <div class="mcc-grid" id="mccCall">
        <section class="mcc-col" id="mccLeft" aria-label="会社の情報"></section>
        <section class="mcc-col" id="mccCenter" aria-label="架電と結果の記録"></section>
        <section class="mcc-col right" id="mccRight" aria-label="通話中の作業">
          <div class="mcc-tool-tabs" id="mccToolTabs" role="tablist" aria-label="通話中にすること" hidden>
            ${CALL_TOOLS.map(([id, label]) => `<button type="button" role="tab" id="${id}Tab" aria-controls="${id}">${label}</button>`).join("")}
          </div>
          <div id="mccWork"></div><div id="mccMemoPanel" hidden></div>
          <div id="mccTl" class="mcc-tlbox"></div>
          <button type="button" class="mcc-btn" id="mccHistory" hidden>架電履歴を見る</button>
        </section>
      </div>
      <div class="mcc-admin" id="mccAdmin" hidden></div>
    </div>`;
    // 今日の自分の数字（コール・担当者と話せた・アポ・SF 項目・いまの時間帯）とキー操作は、上のヘッダーに移す（2026-11-23 田中さん「ヘッダーに」）
    //   「キー操作」のボタンは消した（2026-11-30 福井さん。12人に出て4日で一度も押されなかった）。一覧は ? キーと「使い方・機能」から開ける
    { const hd = document.getElementById("mcHeadCall"); if (hd) { const st = $("mccStats"); if (st) hd.appendChild(st); } }
    window.mccKeyHelp = help;   // 使い方のメニュー（mctour.js）の「キー操作の一覧」から開くため
    // コールモードに、この画面の中身を見る・「かける」を押すための入口を渡す（mccm.js はここを通してだけ画面に触る）
    cm("init", {
      lead: () => S.d, form: () => S.f, fresh: () => !!(S.d && S.fresh === S.d.lead.id), inbound: () => !!(S.d && isInbound(S.d.lead.id)),
      phone: () => (S.d && S.f ? (S.f.phone && ownPhone(S.d, S.f.phone) ? S.f.phone : "") || (S.d.phones[0] && S.d.phones[0].number) || "" : ""),
      visible: () => !!visible(), callTab: () => S.tab === "call", emptyWhy: cmEmptyWhy, company: () => (S.d ? S.d.lead.company || "" : ""), toast,
      // 自動の発信も、いまの「かける」ボタンを押すのと同じ道を通す（発信の印・間隔の計測・二重に押さない守りがそのまま効く）
      dial: () => { const a = $("mccDial"); if (!a || !S.f || S.f.dialed || !S.d || String(a.dataset.lead) !== String(S.d.lead.id)) return false; S.f.cmAuto = true; a.click(); return true; },
      redraw: () => { if (S.d && S.f) drawCenter(); else cm("paintSlot"); },
    });
    // 「メールシーケンス」のボタンと窓は外した（2026-12-06 オーナー決定「使われない機能の引き算」。11/27〜12/5 に一度も押されなかった）。
    //   サーバーの /api/mccall/mail-sequences と配信の作り（server/mcmailsequence.js）は残してある
    // 接続前から書いたメモを引き継げるよう、同じ入力欄を中央と右で使う。
    memoEl = document.createElement("div"); memoEl.id = "mccMemoBox";
    const toolTabs = $("mccToolTabs");
    const buttons = [...toolTabs.querySelectorAll("button")];
    buttons.forEach((b, i) => {
      b.addEventListener("click", () => showCallTool(CALL_TOOLS[i][0]));
      b.addEventListener("keydown", (e) => {
        const n = buttons.length;
        const next = { ArrowLeft: (i + n - 1) % n, ArrowRight: (i + 1) % n, Home: 0, End: n - 1 }[e.key];
        if (next == null) return;
        e.preventDefault(); showCallTool(CALL_TOOLS[next][0], true);
      });
    });
    $("mccHistory").addEventListener("click", showCallHistory);
    $("mccCenter").addEventListener("click", (e) => {
      const link = e.target.closest("[data-hearing-jump]");
      if (link) focusHearing(link.dataset.hearingJump);
      if (e.target.closest("[data-hearmail]")) sendHearMail();
    });
    // 「ヒアリングできなかった（メールで聞く）」の切り替え（2026-12-15）。判定と記録のボタンを描き直す
    $("mccCenter").addEventListener("change", (e) => {
      if (e.target.id !== "mccHearByMail" || !S.f) return;
      S.f.hearByMail = e.target.checked; hRefresh();
      $("mccHearByMail")?.focus({ preventScroll: true });
    });
    // テレアポ中は SHOBO の左のサイドバーを細くたたむ（2026-11-23 福井さん）。かける画面を開いている間だけ。
    //   たたんだ間は文字を隠すので、項目の名前は指を置くと出るようにする
    document.querySelectorAll(".sidebar .side-item").forEach((a) => { if (!a.title) a.title = (a.textContent || "").trim(); });
    const pane = document.querySelector('[data-pane="call"]');
    if (pane && window.MutationObserver) new MutationObserver(syncSide).observe(pane, { attributes: true, attributeFilter: ["hidden"] });
    document.addEventListener("keydown", onKey);
    findBox(); movesBox(); fuBox(); dfBox();
    $("mccList").addEventListener("change", () => { pickList($("mccList").value); release(); S.d = null; loadQueue(true); });
    $("mccRebuild").addEventListener("click", rebuildMine);
    window.addEventListener("beforeunload", () => { if (S.d) navigator.sendBeacon && navigator.sendBeacon(`/api/mccall/leads/${S.d.lead.id}/release`); });
  }
  function drawTabs() {
    // 「リード管理」「リストの管理」のタブは一旦しまう（2026-11-23 田中さん「ここ消して」。割り振りは SHOWIN のリスト管理から）。
    //   中身（drawHub・drawLists）は消していないので、hideTab から外せばすぐ戻せる
    //   「部署をまたいだ記録」も外した（2026-11-30 福井さん。使っていたのは1人だけ）。drawCross は残してある
    const hideTab = new Set(["leads", "lists", "cross"]);
    const tabs = [["call", "かける"], ["callbacks", "指定再架電"], ["report", "レポート"]].concat(S.admin ? [["measures", "施策"], ["leads", "リード管理"], ["lists", "リストの管理"], ["cross", "部署をまたいだ記録"]].filter(([k]) => !hideTab.has(k)) : []);
    $("mccTabs").innerHTML = tabs.map(([k, l]) => `<button role="tab" aria-selected="${S.tab === k}" data-t="${k}">${l}</button>`).join("");
    $("mccTabs").querySelectorAll("[data-t]").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.t)));
    if (tabs.length === 1) $("mccTabs").hidden = true;
  }
  function setTab(t) {
    S.tab = t; S.ldBack = null; drawTabs();
    // キー操作の説明は、かける画面のキーだけなので、かける画面にだけ出す（ほかのタブで1段使っていた。2026-11-23 福井さん）
    $("mccCall").hidden = t !== "call"; $("mccAdmin").hidden = t === "call"; $("mccList").hidden = t !== "call"; $("mccFind").hidden = t !== "call"; $("mccMovesWrap").hidden = t !== "call"; showNotice();
    syncSide(); cm("paint");
    if (t === "callbacks") refreshCallbacks();
    if (t === "leads") drawHub(); if (t === "lists") drawLists(); if (t === "cross") drawCross(); if (t === "measures") drawMeasures(); if (t === "report") drawReport();
  }

  async function start() {
    mount();
    try {
      if (!S.meta) { S.meta = await api("/api/mccall/meta"); S.admin = !!S.meta.admin; }
      drawTabs(); setTab(S.tab);
      loadFocus();
      await loadLists(); loadStats();
      if (!S.d) await loadQueue(true);
      // 資料の追いかけも同じ60秒で読む（見えていないタブでは読まない。doc-room を読むのはサーバーが全員で2分に1回までにまとめる）
      if (!S.callbackTimer) { refreshCallbacks(); loadFollowups(); loadDocFollow(); S.callbackTimer = setInterval(() => { refreshCallbacks(); if (!document.hidden) { loadFollowups(); loadDocFollow(); } }, 60000); }
      // 着信の確認は8秒ごと（4秒だと30人で毎秒7回以上サーバーへ届く。電話が鳴ってから取るまでの数秒で間に合う。2026-12-01）
      // perf-ok: 着信が無い人にはサーバーが DB を読まずに返す（inboundMaybe）。架電タブを見ているときだけ回る
      if (!S.inTimer) S.inTimer = setInterval(pollInbound, 8000);
      if (!S.movesTimer) { loadMoves(); S.movesTimer = setInterval(() => { if (!document.hidden) loadMoves(); }, 60000); }
    } catch (e) { $("mccCenter").innerHTML = `<div class="mcc-empty">架電の画面を開けませんでした：${esc(e.message)}<br>少し待ってから、ページを読み込み直してください。</div>`; }
  }
  async function loadLists() {
    const j = await api("/api/mccall/lists"); S.lists = j.items || [];
    if (S.listId > 0 && !S.lists.some((l) => l.id === S.listId && !l.today_src)) S.listId = 0;   // 入れ物の今日かけるリストを選んでいたら外す（選ぶ欄に出さないため）
    if (S.listId === -1 && !S.lists.some(isCm)) S.listId = 0;
    drawListSel();
  }
  // リストの欄で選んだもの。施策（グループ）は「g:番号」、ほかはリストの番号（2026-12-24 福井さん
  //   「かけるリストに入ると混ざって見れないから、施策のグループ別にリスト選択で別に出したい」）。
  //   施策は「かけるリスト」の中身を絞ったものなので、listId は 0 のままにして S.grp で持つ。次に開いたときも同じものを出す
  function pickList(v) {
    const g = /^g:(-?\d+)$/.exec(String(v || ""));
    S.grp = g ? parseInt(g[1], 10) || 0 : 0; S.listId = g ? 0 : parseInt(v, 10) || 0;
    ls.set("mcc_list", String(S.listId)); ls.set("mcc_grp", String(S.grp));
  }
  const grpOn = () => !S.listId && !!S.grp;
  const grpOf = () => ((S.today && S.today.measures) || []).find((x) => x.id === S.grp) || null;
  const grpName = () => (grpOf() || {}).name || "選んだ施策";
  // 今日かけるリストの人は、リストを選ばずリスト管理の今日かけるリストからかける（2026-11-23 福井さん）。そのときは選ぶ欄に今日の分の残りを出すだけ
  // 商材ごとに分けて出す（2026-11-24 福井さん「架け先のリストでキャリアミキサー（キャリミキ）も選べるように」）。
  //   「担当のリストすべて」は MOCHICA だけ。キャリミキは「キャリミキのリストすべて」（値 -1）か1本ずつ選ぶ
  function drawListSel() {
    const sel = $("mccList"), t = S.today;
    const rb = $("mccRebuild"); if (rb) rb.hidden = !t;   // 作り直しの印は、かけるリスト（リスト管理）からかけている人だけに出す
    // トークの無いリストは選んでもかけられないので、選ぶ前に分かるよう印を付ける（2026-11-25 福井さん「困った」）
    const opt = (l) => `<option value="${l.id}" ${l.id === S.listId ? "selected" : ""}>${esc(l.name)}（今かける ${l.now}${l.talks === 0 ? "・トークなし" : ""}）</option>`;
    // 「今日かけるリスト（リスト管理）」は全員の今日の分を入れておく入れ物なので、選ぶ欄には出さない（2026-11-25 福井さん「今日かけるリストが二つある」）。
    //   本人の今日の分は一番上の「今日かけるリスト 残り…」で選ぶ。入れ物を選ぶとほかの人の分ばかりで、かけられる会社が出ない
    const cm = S.lists.filter(isCm), mc = S.lists.filter((l) => !isCm(l) && !l.today_src);
    const cmGroup = cm.length ? `<optgroup label="キャリアミキサー（キャリミキ）"><option value="-1" ${S.listId === -1 ? "selected" : ""}>キャリミキのリストすべて（今かける ${cm.reduce((a, l) => a + l.now, 0)}）</option>${cm.map(opt).join("")}</optgroup>` : "";
    // 今日かけるリストの人は、いちばん上が今日かけるリスト。下の MOCHICA・キャリミキのリストも選べる（2026-11-24 福井さん「リスト選択が止まっていて選べない」）。
    //   前はキャリミキのリストが無いと選ぶ欄ごと止まっていた
    // 施策（管理者が今日に入れたグループ）は、かけるリストの中で先に出る。施策を1つ選ぶと、その施策の会社だけを出す（2026-12-24 福井さん。前は件数を見せるだけで選べなかった）。
    //   かける会社が無い施策も名前は出す（入っていないのか、かけ終わったのかで迷わないように）。選んでいる施策は0件でも選んだままにする
    const zero0 = !S.listId && !S.grp;
    const grpOpt = (x) => { const on = !S.listId && x.id === S.grp, n = Number(x.n || 0), rd = Number(x.redo || 0);
      return `<option value="g:${Number(x.id)}" ${on ? "selected" : ""} ${n || rd || on ? "" : "disabled"}>${esc(x.name)}（${n || rd ? `残り ${n}件${x.more ? "以上" : ""}${rd ? `・掛け直し ${rd}件` : ""}` : "今かける会社なし"}）</option>`; };
    const ms = t && Array.isArray(t.measures) ? t.measures : [];
    if (t) { sel.innerHTML = `<optgroup label="MOCHICA"><option value="0" ${zero0 ? "selected" : ""}>かけるリスト 残り ${Number(t.left ?? t.ready ?? 0)}件／${Number(t.n || 0)}件${Number(t.wait || 0) ? `・掛け直し待ち ${Number(t.wait)}件` : ""}（見込みアポ率 ${(Number(t.exp || 0) * 100).toFixed(1)}%）</option></optgroup>${ms.length ? `<optgroup label="施策だけをかける">${ms.map(grpOpt).join("")}</optgroup>` : ""}${mc.length ? `<optgroup label="MOCHICA のリスト">${mc.map(opt).join("")}</optgroup>` : ""}${cmGroup}`; sel.disabled = false;
      if (grpOn()) { sel.title = `施策「${grpName()}」の会社だけを出しています。ほかの会社の約束の掛け直しは出ないので、終わったら「かけるリスト」に戻してください`; return; }
      sel.title = `リスト管理のかけるリスト（所有者：${t.owner || ""}）。予定のナーチャリング ${Number(t.due_nurture || 0)}・予定のそのほか ${Number(t.due_other || 0)}・過去失注 ${Number(t.pastlost || 0)}・新規 ${Number(t.newlist || 0)}。${ms.length ? `今日の約束 → 施策（${ms.map((x) => `${x.name} ${x.n}件`).join("・")}）→ 前の日までの約束 → 時刻が来た掛け直し の順に出ます` : "時刻が来た掛け直しも先に出ます"}`; return; }
    sel.disabled = false; sel.title = "";
    sel.innerHTML = (cm.length ? `<optgroup label="MOCHICA">` : "") + `<option value="0" ${S.listId === 0 ? "selected" : ""}>担当のリストすべて${cm.length ? "（MOCHICA）" : ""}</option>` + mc.map(opt).join("") + (cm.length ? `</optgroup>${cmGroup}` : "");
  }
  // 自分のかけるリストを作り直す（2026-12-10 福井さん「かけるリストの割り振り直しをインターン生の MOCHICALL 画面からできるように」）。
  //   前は「管理者に作り直しを頼んで」と出すだけだった。作り直せるのは自分の分だけ（server/mccall.js /api/mccall/today/rebuild）
  function rebuildMine() {
    dialog("かけるリストを作り直しますか", "まだかけていない会社を、今のデータで選び直して並べ直します。今日もうかけた会社と、約束した掛け直しは残ります。作り直せるのは自分の分だけで、10分に1回までです。", "作り直す", async () => {
      const r = await post("/api/mccall/today/rebuild");
      toast(`かけるリストを作り直しました（${Number(r.n || 0)}件）`);
      //   いま開いている会社はそのまま（話している途中で消さないため）。次の会社から、作り直したかけるリストの上から出す
      if (S.listId !== 0 || S.grp) pickList("0");
      await loadQueue(!S.d);
    });
  }
  function isCm(l) { return l && l.product === "careermixer"; }
  async function loadStats() {
    try { const j = await api("/api/mccall/stats"); const m = j.me;
      // 今日の数字は3つだけ（項目が多くて「コ/ール」と縦に崩れていた。SF 項目はレポート、時間帯は数字タブで見る。2026-11-23 福井さん）
      // 今日の目標（2026-12-01 第3段）：シフトの時間から決めた目標を「実績/目標」で並べる。シフトが無い日は今までどおり実績だけ
      const g = j.goal; const of = (n) => (g ? `<small>/${esc(n)}</small>` : "");
      const gt = g ? ` title="${esc(`今日の目標（シフト ${g.hours}時間・${g.shift}）
コール ${g.calls}本（1時間${g.rule.perHour}本）・担当者 ${g.person}件（接続率 ${(g.rule.connRate * 100).toFixed(1)}%）・アポ ${g.apo}件（${g.rule.apoHours}時間に1件）・${g.today ? `かけるリスト ${g.today}件` : "かけるリストを上から順に"}`)}"` : "";
      $("mccStats").innerHTML = `<span${gt}><b>${m.calls}</b>${of(g && g.calls)}コール</span><span title="担当者と話せた"><b>${m.person}</b>${of(g && g.person)}話せた</span><span class="apo"><b>${m.apo}</b>${of(g && g.apo)}アポ</span><span class="mcc-pace" id="mccPace"></span>`; S.allStats = j.all;
      S.pace = j.pace ? { ...j.pace, hour: jstHour(), dayCalls: m.calls, dayGoal: g && g.calls > 0 ? g.calls : 0 } : null; paceTick();   // 今日全体の％の元（シフトが無い日は dayGoal=0 で時台の表示のまま）
      S.sf = j.sf || null; drawNotices();
    } catch { $("mccStats").innerHTML = `<span>今日の数字を読めませんでした</span>`; }
  }
  // 2026-12-07 現場の声で、間隔の基準は2分→5分・休憩は30分→10分・「◯時台」は今日全体の目標に対する％（目標が無い日は時台のまま）に変えた。
  // 1時間17コール・間隔5分以内（2026-11-26 福井さん「各メンバーのコール数を徹底できるように」）。
  //   上の数字の横に「この時台のコール数／17」と「記録してから何分たったか」を出し、5分を超えたら赤くする。
  //   間隔は前の記録 → 次の「かける」で、通話中は数えない（話している人を急かさないため）。10分を超えたら休憩として数えない。
  //   数え方は server/mcpace.js と同じ。2分超えが続くと管理者に Chat が届く（サーバー側）
  const jstHour = () => new Date(Date.now() + 9 * 3600e3).getUTCHours();
  const mmss = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
  function paceTick() {
    const el = $("mccPace"), P = S.pace; if (!el || !P) return;
    const h = jstHour(); if (P.hour !== h) { P.hour = h; P.hourCalls = 0; }   // 時が変わったら0から（次の読み直しで正しい数になる）
    const hc = P.hourCalls;
    const left = Math.max(0, P.target - hc), minLeft = 60 - new Date(Date.now() + 9 * 3600e3).getUTCMinutes();
    const t = P.today || {}; const okRate = t.n ? Math.round(t.ok / t.n * 100) : null;
    const hrTitle = `${h}時台のコール ${hc}本（目標 ${P.target}本）${left ? `。あと${left}本・この時台の残り${minLeft}分` : "。目標に届きました"}${okRate != null ? `
今日の間隔：${Math.round(P.gapSec / 60)}分以内 ${t.ok}／${t.n}回（${okRate}%）・中央値 ${mmss(t.med || 0)}` : ""}`;
    let gap = "";
    const since = P.lastAt ? (Date.now() - Date.parse(P.lastAt)) / 1000 : null;
    if (S.f && S.f.dialed) gap = `<i class="call">通話中</i>`;
    else if (since == null || since < 0) gap = "";
    else if (since > P.breakSec) gap = `<i class="rest" title="前の記録から${Math.round(P.breakSec / 60)}分を超えたので、休憩として間隔に数えていません">休憩中</i>`;
    else gap = `<i class="${since > P.gapSec ? "over" : "ok"}" title="前の記録からの時間。${Math.round(P.gapSec / 60)}分以内に次の「かける」を押します">${since > P.gapSec ? `${Math.round(P.gapSec / 60)}分超え ` : "次まで "}${mmss(since)}</i>`;
    const dp = P.dayGoal ? Math.round(P.dayCalls / P.dayGoal * 100) : null;   // 今日全体の目標に対する％（目標が無い日は時台の表示）
    el.innerHTML = dp != null
      ? `<span class="hr ${P.dayCalls >= P.dayGoal ? "done" : ""}" title="${esc(`${hrTitle}
今日 ${P.dayCalls}／${P.dayGoal}コール`)}">今日 <b>${dp}%</b><small>コール ${P.dayCalls}/${P.dayGoal}</small></span>${gap}`
      : `<span class="hr ${hc >= P.target ? "done" : ""}" title="${esc(hrTitle)}"><b>${hc}</b>/${P.target}<small>${h}時台</small></span>${gap}`;
  }
  setInterval(paceTick, 1000);
  async function loadQueue(openFirst) {
    try {
      const j = await api(`/api/mccall/queue${S.listId ? `?list=${S.listId}` : S.grp ? `?grp=${S.grp}` : ""}`); const items = j.items || [];
      // 選んでいた施策がもう無い（かけ終わった・管理者が止めた）ときは、サーバーがいつもの「かけるリスト」を返すので、欄もそちらに戻す
      if (j.grpGone && S.grp) { pickList("0"); toast("選んでいた施策は、かけ終わったか止められました。「かけるリスト」に戻しました"); }
      S.skippedInQueue = items.filter((x) => S.skipped.has(Number(x.id))).length;
      S.queue = items.filter((x) => !S.skipped.has(Number(x.id))); S.later = j.later || 0; S.noTalk = j.noTalk || []; S.noTalkLists = j.noTalkLists || []; S.researching = j.researching || 0; S.why = j.why || null; S.stop = j.stop || "";
      // リストを選んでいる間はサーバーが today を返さない。そこで消すと一番上の「今日かけるリスト」が選べなくなるので、選んでいないときだけ入れ替える
      { const had = !!S.today; if (!S.listId || j.today) S.today = j.today || null; if (had || S.today) drawListSel(); }
      if (openFirst || !S.d) { const f = S.queue.find((x) => !S.d || x.id !== S.d.lead.id); if (f) await open(f.id); else empty(); }
    } catch (e) { setNotice([{ kind: "danger", text: `かける順番を読めませんでした：${e.message}` }]); }
  }
  // 「かける」に会社が出ないときは、なぜか・何をすればよいかを書く（2026-11-23 福井さん「初週を止めずに回す」）。
  //   インターンが「空っぽ」の画面で止まって待つことが無いよう、だれに何を頼めばよいかまで出す
  function adminsText() { const a = ((S.meta && S.meta.admins) || []).filter((x) => !String(x).includes("@"));   // メールアドレスはインターンの画面に出さない
    return a.length ? `管理者（${a.slice(0, 4).join("・")}${a.length > 4 ? " ほか" : ""}）` : "管理者"; }
  function emptyText() {
    const W = S.why || {}; const ask = adminsText();
    if (S.skippedInQueue) return { html: `飛ばした企業を除くと、かける企業はありません。<br>飛ばした企業は、これからも「かける」に出しません。` };
    if (S.stop === "ban") return { retry: 30000, html: `アプローチ禁止の名簿を読めないため、安全のため「かける」を止めています（禁止の会社にかけてしまわないように）。<br>30秒ごとに自動で読み直します。5分たっても直らないときは、${esc(ask)}に知らせてください。` };
    if (!S.lists.length) {
      if (S.admin) return { html: `まだ架電リストがありません。<br><button class="mcc-btn primary" id="mccGoLists" style="margin-top:12px">リストを作る</button>` };
      if (W.kind === "notIntern") return { html: `あなた（kinbot の名前「${esc(W.name || "")}」）は、まだ MOCHICA の架電メンバーと判定されていません。<br>${esc(ask)}に「kinbot の名前を SF の氏名にそろえる」か「メンバー設定で kincall だけ＋事業 MOCHICA にする」を頼んでください。` };
      if (W.kind === "notMember") return { html: `MOCHICA の架電リストはありますが、あなたはどのリストのメンバーにも入っていません。<br>${esc(ask)}に、リストのメンバーに入れてもらってください。` };
      return { html: `まだ担当の架電リストがありません。<br>${esc(ask)}がリストを作ってあなたを入れると、ここに出ます。` };
    }
    if (S.noTalk && S.noTalk.length && !S.researching && !S.later) {
      // 管理者は「リストの管理」へ移らずに、その場でトークを写す・書けるようにする（2026-11-25 福井さん「困った」：BALES から移したリストを出したらここで止まった）
      const tl = S.admin ? (S.noTalkLists || []).slice(0, 3) : [];
      const btns = tl.map((l) => `<div style="margin-top:10px">${tl.length > 1 ? `${esc(l.name)}：` : ""}<button class="mcc-btn primary" data-tcopy="${l.id}">いま使っているトークを写す</button> <button class="mcc-btn" data-twrite="${l.id}">トークを書く</button></div>`).join("");
      return { html: `トーク（売り方）が決まっていないリストはかけられません：${esc(S.noTalk.join("・"))}<br>${S.admin ? (btns ? "ほかのリストで使っているトークを写すか、このリスト用に書いてください。" : "「リストの管理」の「トーク」で書いてください。") : `${esc(ask)}にトークを書いてもらってください。`}${btns}` };
    }
    if (S.researching) return { retry: 8000, html: `企業調査が終わった会社から順に出ます（いま ${S.researching}件 を調べています）。<br>少しすると自動で次の会社が出ます。` };
    // 今日かけるリストの人は、空になった本当の理由（今日の分の残り）と、すぐできること（ほかのリストを選ぶ）を出す（2026-11-25 福井さん）。
    //   前は「残りの119件はほかの人の担当です」と出ていたが、それはほかのインターンの今日の分で、付け直しても直らず、本人も管理者も何をすればよいか分からなかった
    // 検討時期待ち（2026-11-25）：外している理由を黙らずに出す
    const HELD_TXT = "検討時期の2か月前まで待っています（リスト管理の「検討時期待ち」で見られます。情報が1年以上前の会社はかけられます）。";
    if (grpOn()) {
      const lines = [
        W.locked ? "ほかの人が開いている会社があると、出てくるまで10分ほどかかることがあります。" : "",
        S.later ? `この施策で、今日このあと掛け直す企業が <b>${S.later}件</b> あります（時刻が来たら出ます）。` : "",
        "「かけるリスト」に戻すと、ほかの会社をかけられます。",
      ].filter(Boolean);
      return { retry: 60000, html: `施策「${esc(grpName())}」で、今かける企業はありません。<br>${lines.join("<br>")}<br><button class="mcc-btn primary" id="mccGrpBack" style="margin-top:12px">かけるリストに戻す</button> <button class="mcc-btn" id="mccReload" style="margin-top:12px">もう一度読む</button>` };
    }
    const t = !S.listId && S.today;
    if (t) {
      const left = Number(t.left || 0), n = Number(t.n || 0);
      const lines = [
        // 残り＝今日まだかけていない会社（2026-11-25 福井さん）。0なら、今日の分は全部1回ずつかけ終わったということ
        left ? `かけるリストのあなたの分は、まだかけていない会社が 残り <b>${left}件</b>／${n}件 ありますが、いまはどれもかけられません（ほかの人が開いている など）。` : `かけるリストのあなたの分（${n}件）は、全部1回ずつかけ終わりました。`,
        W.locked ? `<b>${W.locked}件</b> はほかの人が開いています（10分たつと戻ります）。` : "",
        t.held ? `<b>${t.held}件</b> は ${HELD_TXT}` : "",
        S.later ? `今日このあと掛け直す企業が <b>${S.later}件</b> あります（時刻が来たら先頭に並びます）。` : "",
        `上の「リスト」でほかのリストを選ぶと、そこからかけられます。${left ? "" : S.admin ? "かけるリストを足すときは「リスト管理」でかけるリストを作り直してください。" : `かけるリストが足りないときは、下の「かけるリストを作り直す」を押してください（自分の分だけ作り直せます）。`}`,
      ].filter(Boolean);
      return { retry: 60000, html: `今かける企業はありません。<br>${lines.join("<br>")}<br><button class="mcc-btn" id="mccReload" style="margin-top:12px">もう一度読む</button>${left ? "" : ` <button class="mcc-btn primary" id="mccRebuildE" style="margin-top:12px">かけるリストを作り直す</button>`}` };
    }
    // ほかの人の今日かけるリストの分は、その人が今日かけるので付け直しを勧めない（2026-11-25 福井さん「困った」：「214件はほかの人の担当。付け直して」と出たが、
    //   中身はインターンの今日の分で、付け直すとその人の今日の分が減ってしまう）
    const tOth = Math.min(Number(W.todayOthers || 0), Number(W.others || 0)), oth = Number(W.others || 0) - tOth;
    const more = [
      tOth ? `<b>${tOth}件</b> は、ほかの人のかけるリストの分です（その人が今日かけるので、付け直さなくてよいです）。` : "",
      oth ? `${tOth ? "そのほかの" : "残りの"} <b>${oth}件</b> はほかの人の担当です。${S.admin ? "「リストの管理」で担当を付け直してください。" : `${esc(ask)}に、担当の付け直しかリードの追加を頼んでください。`}` : "",
      tOth && !oth ? `上の「リスト」でリストを1本選ぶと、そのリストのまだ担当の付いていない会社からかけられます。` : "",
      W.locked ? `<b>${W.locked}件</b> はほかの人が開いています（10分たつと戻ります）。` : "",
      W.held ? `<b>${W.held}件</b> は ${HELD_TXT}` : "",
      S.later ? `今日このあと掛け直す企業が <b>${S.later}件</b> あります（時刻が来たら先頭に並びます）。` : "",
      !W.others && !W.locked && !S.later && !W.held ? `このリストは、今かけられる会社をかけ終わりました。${S.admin ? "リードを足してください。" : `${esc(ask)}にリードを足してもらってください。`}` : "",
    ].filter(Boolean);
    return { retry: W.locked || S.later ? 60000 : 0, html: `今かける企業はありません。<br>${more.join("<br>")}<br><button class="mcc-btn" id="mccReload" style="margin-top:12px">もう一度読む</button>` };
  }
  function empty() {
    S.d = null; S.f = null;
    syncCallTools(); drawHeat();
    $("mccLeft").innerHTML = ""; ["mccWork", "mccTl"].forEach((id) => { $(id).innerHTML = ""; }); if (memoEl) { memoEl.innerHTML = ""; memoEl._f = null; }
    $("mccCenter").classList.remove("mcc-scheduling");
    const t = emptyText();
    $("mccCenter").innerHTML = `<div id="mccCmSlot"></div><div class="mcc-empty">${t.html}</div>`; cm("paintSlot");
    const gb = $("mccGrpBack"); if (gb) gb.addEventListener("click", () => { pickList("0"); drawListSel(); loadQueue(true); });
    const g = $("mccGoLists"); if (g) g.addEventListener("click", () => setTab("lists"));
    clearTimeout(S.waitT); if (t.retry) S.waitT = setTimeout(() => { if (!S.d && S.tab === "call") loadQueue(true); }, t.retry);
    const r = $("mccReload"); if (r) r.addEventListener("click", () => loadQueue(true));
    const rbE = $("mccRebuildE"); if (rbE) rbE.addEventListener("click", rebuildMine);
    $("mccCenter").querySelectorAll("[data-tcopy]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try { const j = await api(`/api/mccall/lists/${b.dataset.tcopy}/talks/copy`, { method: "POST" }); toast(`「${j.from}」のトークを写しました`); await loadLists(); loadQueue(true); }
      catch (e) { toast(e.message); b.disabled = false; }
    }));
    $("mccCenter").querySelectorAll("[data-twrite]").forEach((b) => b.addEventListener("click", () => {
      const id = +b.dataset.twrite; talkDialog(S.lists.find((l) => l.id === id) || { id, name: (S.noTalkLists.find((l) => l.id === id) || {}).name || "" });
    }));
    setNotice([]);
  }

  // ---- 1社を開く（先読みしてあればすぐ出し、裏で最新を読み直す） ----
  async function open(id, callbackId = null) {
    const cached = callbackId ? null : S.cache.get(id);
    // 会社を開き直すたびに、動いている自動発信のカウントダウンは捨てる（別の会社にかけないように）。
    //   S.fresh は「この会社を最新で読み終えた」印。読み終える前・読めなかったときは、自動ではかけない
    cm("opened"); S.fresh = 0;
    // 何回目に開いたかの印。読み終えたときに、もっと後で別の会社を開いていたら、この返事は捨てる
    //   （2026-12-09 重大事故：前の会社の返事が遅れて届き、次の会社の画面に前の会社の番号を書き込んでいた）
    const seq = S.openSeq = (S.openSeq || 0) + 1;
    if (callbackId) S.d = null;
    S.f = blankForm(); S.f.callbackId = callbackId; S.fill = null; S.f.memo = ls.get(memoKey(id)) || "";
    if (cached) { S.d = cached; drawAll(); }
    else { $("mccCenter").innerHTML = `<div class="mcc-empty">読み込んでいます…</div>`; }
    try {
      const d = await api(`/api/mccall/leads/${id}?lock=1${callbackId ? `&callbackId=${callbackId}` : ""}${S.inbound && S.inbound.leadId === id ? `&inbound=${S.inbound.id}` : ""}`); S.cache.delete(id);
      if (seq !== S.openSeq) return;   // もう別の会社を開いている。古い返事で画面と入力を書き換えない
      if (S.d && S.d.lead.id === id && cached) { S.d = d; drawLeft(); drawRight(); drawNotices(); } else { S.d = d; drawAll(); }
      // 読み終える前にもう発信していたら、かけた番号を記録に残すため上書きしない
      if (!S.f.dialed) { S.f.phone = (d.phones[0] && d.phones[0].number) || d.lead.phone || ""; drawCenter(); }   // 発信ボタンを、読み終えた最新の番号で描き直す
      S.fresh = id;
      queueFill(0); if (!S.lst || S.lst.leadId !== id) loadStatus(id);
      loadAsk(id); loadReviews(id); loadNeoen(id);
    } catch (e) { if (seq !== S.openSeq) return; setNotice([{ kind: "danger", text: e.message }]); S.queue = S.queue.filter((x) => x.id !== id); }
    prefetch();
  }
  // 次の企業の中身を、今の通話中に読んでおく（ASUMO 案2：次の企業の準備を今の通話中に）
  async function prefetch() {
    //   中身は読んでおくが、画面には出さない（かけ終わるまで次は見せない＝2026-11-20 福井さん）
    const n = nextItem(); if (!n || S.cache.has(n.id)) return;
    try { S.cache.set(n.id, await api(`/api/mccall/leads/${n.id}`)); } catch {}
  }
  const nextItem = () => S.queue.find((x) => !S.d || x.id !== S.d.lead.id) || null;
  // 新しい企業を開いたら3列とも上から見せる（前の企業でスクロールした位置のままだと「前回」が隠れる）
  function drawAll() { drawLeft(); drawMemo(); drawCenter(); drawRight(); drawNotices(); ["mccLeft", "mccCenter", "mccRight"].forEach((id) => { const e = $(id); if (e) e.scrollTop = 0; }); }

  // ---- 折り返しの着信（2026-11-20 福井さん「折り返しの時は自動でその企業の架電画面が表示される」） ----
  //   Zoom Phone で着信が鳴ると、サーバーがかけてきた番号から会社を探して残す。ここで数秒おきに見て、その会社を開く。
  //   開いていた会社は順番の先頭に戻す（着信の対応が終わったら、続きからかけられるように）
  const isInbound = (leadId) => !!(S.inbound && S.inbound.leadId === leadId);
  async function pollInbound() {
    const pane = document.querySelector('[data-pane="call"]');
    if (S.inPoll || !S.meta || (pane && pane.hidden) || document.hidden) return; S.inPoll = true;
    try {
      const it = (await api("/api/mccall/inbound")).item;
      if (!it || S.inSeen === it.id) return;
      S.inSeen = it.id; post(`/api/mccall/inbound/${it.id}/seen`).catch(() => {});
      if (S.tab !== "call") setTab("call");
      if (!it.lead_id) { setNotice([{ kind: "info", text: `着信：${it.number}（MOCHICA のリードには見つかりませんでした）` }]); return; }
      S.inbound = { id: it.id, leadId: it.lead_id, number: it.number };
      if (S.d && S.d.lead.id === it.lead_id) { drawCenter(); drawTalk(); drawWork(); drawNotices(); return; }
      const cur = S.d;
      if (cur) { release(); S.queue = S.queue.filter((x) => x.id !== cur.lead.id); S.queue.unshift({ id: cur.lead.id, company: cur.lead.company }); }
      await open(it.lead_id);
    } catch {} finally { S.inPoll = false; }
  }

  // ---- 会社を探してかける（2026-11-24 福井さん「検索して架電できるように」） ----
  //   かける順番を待たずに、会社名・電話・担当者で探した会社を開く。いまの会社は、発信していなければ先頭に戻す（記録し終えたら戻ってくる）。
  //   発信したのに記録していない会社からは移らない（記録が抜けるのを防ぐ）
  //   探す先は、その商材のリードすべて（かけ終わった会社も。2026-11-27 福井さん「自分のリスト内ではなく保有総数のリードから」）と、
  //   リスト管理の行すべて（2026-12-22 福井さん「リスト管理と完全一致」）。まだリードになっていない会社は id が無く、開くときにサーバーがリードにする（server/mcfind.js）
  //   ほかの人のリードは電話を伏せて持ち主と「移行申請」だけ出し、自分のリードには「渡す」を出す（中身は server/mctransfer.js）
  function findBox() {
    const q = $("mccFindQ"), list = $("mccFindList"); let tmr = 0, seq = 0, last = [], lastTotal = 0, next = null, capped = false;
    const hide = () => { list.hidden = true; list.innerHTML = ""; };
    const note = (t) => `<div class="mcc-note" style="margin:0;padding:8px 10px">${t}</div>`;
    const OWN = { mine: "あなたのリード", none: "持ち主なし" };
    // まだリードになっていない会社には、画面の中だけの番号（マイナス）を付けておく
    let tmpId = 0;
    const take = (j) => { lastTotal = j.total || 0; next = j.next ?? null; capped = !!j.capped; return (j.items || []).map((r) => (r.id ? r : { ...r, id: --tmpId })); };
    // その番号の会社を、本物のリードにしてから返す（もうリードならそのまま）
    async function real(id) {
      if (id > 0) return last.find((x) => x.id === id) || { id, open: true };
      const r = last.find((x) => x.id === id); if (!r) throw new Error("もう一度探してください");
      return (await post("/api/mccall/find/open", r.ref)).item;
    }
    async function search(more) {
      // 打ったままの文字を送る（全角・半角の両方の形で探すのはサーバー。ここでそろえると、全角でしまってある会社名に当たらない）
      const v = q.value.trim(); const my = ++seq; more = more === true && next != null;
      if (v.normalize("NFKC").trim().length < 2) { hide(); return; }
      if (!more) { list.hidden = false; list.innerHTML = note("探しています…"); }
      // いま選んでいる商材のリードだけ探す（MOCHICA でかけているときにキャリミキの会社が出ないように。2026-11-25）
      const prod = S.listId === -1 || isCm(S.lists.find((l) => l.id === S.listId)) ? "careermixer" : "mochica";
      let j; try { j = await api(`/api/mccall/find?${new URLSearchParams({ q: v, prod, ...(more ? { offset: next } : {}) })}`); }
      catch (e) { if (my === seq) list.innerHTML = note(`探せませんでした：${esc(e.message)}`); return; }
      if (my !== seq) return;
      const top = more ? list.scrollTop : 0;
      if (more) { const got = new Set(last.map((x) => x.id)); last = last.concat(take(j).filter((x) => !got.has(x.id))); } else last = take(j);
      draw(); list.scrollTop = top;
    }
    function draw() {
      list.hidden = false;
      if (!last.length) { list.innerHTML = note(`「${esc(q.value.trim())}」に合う会社がありません。`); return; }
      list.innerHTML = last.map((r) => {
        const ban = r.id < 0 && (r.bans || []).length ? r.bans : null;   // リードになる前の会社の禁止（リードになった会社は、開いた画面で今までどおり止まる）
        const sub = [r.alias ? `「${r.alias}」をまとめたリード` : "", ...(r.open ? [r.person, r.phone, r.list] : [r.list])];
        const st = r.id < 0 ? `${r.outcome ? `前回 ${esc(r.outcome)}` : "まだかけていない"}${r.user ? "・MOCHICA ユーザー" : ""}` : `${r.attempts ? `${esc(fuFreq(r.attempts, r.lastAt))}${r.outcome ? `・前回 ${esc(r.outcome)}` : ""}` : "まだかけていない"}${r.done ? "・かけ終わり" : ""}${r.busy ? "・ほかの人が開いています" : ""}`;
        const own = r.owner === "other" ? `<span class="mcc-own other">${esc(r.ownerName || "ほかの人")}さんのリード</span>` : r.owner === "mine" ? `<span class="mcc-own mine">${OWN.mine}</span>` : "";
        const act = ban ? "" : r.open
          ? (r.owner === "mine" ? `<button type="button" class="mcc-find-act give" data-give="${r.id}" title="このリードをほかの人に渡す（受け取る人が許可したら移ります）">${ICO.move}渡す</button>` : "")
          : r.waitId ? `<button type="button" class="mcc-find-act wait" data-cancel="${r.waitId}" title="申請を取り消す">申請中・取り消す</button>`
            : `<button type="button" class="mcc-find-act ask" data-ask="${r.id}" title="${r.owner === "other" ? "持ち主に移行を申請します。許可されたら、あなたのリードになります" : "あなたのリストにない会社です。管理者に移行を申請します"}">${ICO.move}移行申請</button>`;
        return `<div class="mcc-find-item${r.open ? "" : " locked"}">
          <button type="button" class="mcc-find-row" role="option" ${r.open ? `data-fid="${r.id}"` : `data-lock="${r.id}" aria-disabled="true"`}>
            <b>${esc(r.company || "（会社名なし）")}</b><small>${esc(sub.filter(Boolean).join("・"))}</small><small>${own}${st}</small>${ban ? `<small style="color:#C43D3D;font-weight:700">アプローチ禁止：${esc(ban.map((h) => `${h.reason || "理由なし"}（${h.source}）`).join("／"))}</small>` : ""}</button>${act}</div>`;
      }).join("") + (next != null ? `<div style="padding:8px 10px"><button type="button" class="mcc-btn" data-more>さらに表示（全部で ${lastTotal}件${capped ? "以上" : ""}）</button></div>` : "");
      list.querySelector("[data-more]")?.addEventListener("click", (e) => { e.stopPropagation(); e.currentTarget.disabled = true; e.currentTarget.textContent = "読んでいます…"; search(true); });
      list.querySelectorAll("[data-fid]").forEach((b) => b.addEventListener("click", () => pick(+b.dataset.fid)));
      list.querySelectorAll("[data-lock]").forEach((b) => b.addEventListener("click", () => toast(((last.find((x) => x.id === +b.dataset.lock) || {}).bans || []).length ? "アプローチ禁止の会社なので開けません。かけてよいと確かめられたら、管理者がリスト管理の検索で「アプ禁ではない（外す）」を押すとかけられます" : "ほかの人のリード（またはあなたのリストにない会社）です。かけるには「移行申請」をして、許可をもらってください")));
      list.querySelectorAll("[data-ask]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); form(+b.dataset.ask, "ask"); }));
      list.querySelectorAll("[data-give]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); form(+b.dataset.give, "give"); }));
      list.querySelectorAll("[data-cancel]").forEach((b) => b.addEventListener("click", async (e) => {
        e.stopPropagation();
        try { await post(`/api/mccall/moves/${b.dataset.cancel}/cancel`); toast("申請を取り消しました"); search(); loadMoves(); } catch (er) { toast(er.message); }
      }));
    }
    // 申請の入力（ひと言・渡す相手）。リストの中に出す（画面を止める確認の窓は使わない）
    async function form(id, kind) {
      const r = last.find((x) => x.id === id) || {};
      let ppl = [];
      if (kind === "give") { try { ppl = (await api("/api/mccall/moves/people")).items || []; } catch (e) { toast(e.message); return; } }
      list.innerHTML = `<div class="mcc-move-form">
        <b>${kind === "ask" ? "移行を申請する" : "このリードを渡す"}：${esc(r.company || "")}</b>
        <small>${kind === "ask" ? (r.owner === "other" ? `${esc(r.ownerName || "持ち主")}さんに届きます。許可されたら、あなたのリードになります。` : "あなたのリストにない会社なので、管理者に届きます。") : "受け取る人に届きます。受け取る人が許可したら移ります。"}</small>
        ${kind === "give" ? `<select class="mcc-sel" id="mccMvTo" aria-label="渡す相手"><option value="">渡す相手を選ぶ</option>${ppl.map((p) => `<option value="${esc(p.email)}">${esc(p.name)}</option>`).join("")}</select>` : ""}
        <input class="mcc-sel" id="mccMvNote" maxlength="300" placeholder="ひと言（なくてもよい）" />
        <div class="mcc-move-btns"><button type="button" class="mcc-btn" id="mccMvBack">${ICO.back}戻る</button><button type="button" class="mcc-btn primary" id="mccMvGo">${ICO.move}${kind === "ask" ? "申請する" : "渡す"}</button></div></div>`;
      $("mccMvBack").addEventListener("click", (e) => { e.stopPropagation(); draw(); });
      $("mccMvGo").addEventListener("click", async (e) => {
        e.stopPropagation();
        const to = kind === "give" ? $("mccMvTo").value : "";
        if (kind === "give" && !to) { toast("渡す相手を選んでください"); return; }
        $("mccMvGo").disabled = true;
        try {
          const j = await post("/api/mccall/moves", { leadId: (await real(id)).id, kind, to, note: $("mccMvNote").value });
          toast(j.already ? "同じ申請をもう出しています。返事を待ってください" : kind === "ask" ? `申請しました（${j.approver}さんに届きました）。決まったら Chat で知らせます` : "渡す申請をしました。受け取る人が許可したら移ります");
          hide(); q.value = ""; loadMoves();
        } catch (er) { $("mccMvGo").disabled = false; toast(er.message); }
      });
    }
    async function pick(id) {
      if (S.d && S.d.lead.id === id) { hide(); q.value = ""; return; }
      if (S.d && S.f && S.f.dialed) { toast(`いまの会社（${S.d.lead.company || ""}）に発信しています。結果を記録してから開いてください`); return; }
      if (id < 0) {   // まだリードになっていない会社：リードにしてから開く
        list.innerHTML = note("かけるリストに入れて開いています…");
        let it; try { it = await real(id); } catch (e) { toast(e.message); draw(); return; }
        if (!it.open) { toast(`${it.ownerName ? `${it.ownerName}さん` : "ほかの人"}のリードでした。かけるには「移行申請」をしてください`); search(); return; }
        id = it.id;
        if (S.d && S.d.lead.id === id) { hide(); q.value = ""; return; }
      }
      hide(); q.value = ""; q.blur();
      const cur = S.d;
      if (cur) { release(); S.queue = S.queue.filter((x) => x.id !== cur.lead.id); S.queue.unshift({ id: cur.lead.id, company: cur.lead.company }); }
      S.queue = S.queue.filter((x) => x.id !== id);
      await open(id);
    }
    // 関係のある会社（左の列のリンク）から移る（2026-12-14 段階2）：探す欄と同じ道で、その会社の名前で探す。
    //   開けるリードならそのまま開き、開けないとき（ほかの人のリードなど）は探した結果を出して、移行申請を選べるようにする
    S.findGo = async (name, leadId) => {
      clearTimeout(tmr); q.value = String(name || "").slice(0, 60); await search();
      const hit = last.find((r) => r.id === leadId);
      if (hit && hit.open) await pick(leadId); else q.focus();
    };
    q.addEventListener("input", () => { clearTimeout(tmr); tmr = setTimeout(search, 300); });
    q.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { hide(); q.value = ""; q.blur(); }
      if (e.key === "Enter") { e.preventDefault(); const f = list.querySelector("[data-fid]"); if (f) pick(+f.dataset.fid); }
    });
    document.addEventListener("click", (e) => { if (!e.target.closest("#mccFind")) hide(); });
  }

  // ---- 移行の申請（自分あて＝許可を待っているもの・自分が出したもの）。検索欄の横の札から開く（2026-11-27 福井さん） ----
  //   1分ごとに数を見る（DB を読むだけ。Chat でも知らせているので、すぐ気づけなくても困らない）
  async function loadMoves() {
    const btn = $("mccMoves"); if (!btn) return;
    try { S.moves = await api("/api/mccall/moves"); } catch { return; }
    const n = (S.moves.in || []).length, w = (S.moves.out || []).filter((m) => m.status === "wait").length;
    btn.hidden = !n && !(S.moves.out || []).length;
    btn.classList.toggle("hot", n > 0);
    btn.innerHTML = `${ICO.move}移行の申請${n ? `<b>${n}</b>` : w ? `<small>待ち ${w}</small>` : ""}`;
    if (!$("mccMovesBox").hidden) drawMoves();
  }
  function drawMoves() {
    const box = $("mccMovesBox"), M = S.moves || { in: [], out: [] };
    const ST = { wait: "返事待ち", ok: "移りました", no: "見送り", cancel: "取り消し", void: "閉じました" };
    const when = (t) => (t ? day(t) : "");
    const inH = (M.in || []).map((m) => `<div class="mcc-mv-row">
        <div><b>${esc(m.company)}</b><small>${m.kind === "ask" ? `${esc(m.by)}さんが、${m.from ? `${esc(m.from)}さんの` : "持ち主のいない"}リードを自分に移したい` : `${esc(m.by)}さんが、あなたに渡したい`}（${esc(m.list)}・${esc(when(m.at))}）</small>${m.note ? `<small>ひと言：${esc(m.note)}</small>` : ""}</div>
        <div class="mcc-move-btns"><button type="button" class="mcc-btn" data-mvno="${m.id}">見送る</button><button type="button" class="mcc-btn primary" data-mvok="${m.id}">${m.kind === "ask" ? "許可する" : "受け取る"}</button></div></div>`).join("");
    const outH = (M.out || []).map((m) => `<div class="mcc-mv-row">
        <div><b>${esc(m.company)}</b><small>${m.kind === "ask" ? `移行申請 → ${esc(m.approver)}さん` : `${esc(m.to)}さんに渡す`}・${ST[m.status] || esc(m.status)}（${esc(when(m.decidedAt || m.at))}）</small>${m.answer ? `<small>返事：${esc(m.answer)}</small>` : ""}</div>
        ${m.status === "wait" ? `<div class="mcc-move-btns"><button type="button" class="mcc-btn" data-mvcancel="${m.id}">取り消す</button></div>` : ""}</div>`).join("");
    box.innerHTML = `<h4>あなたが決める申請</h4>${inH || '<p class="mcc-note">いまはありません。</p>'}<h4>あなたが出した申請（7日以内）</h4>${outH || '<p class="mcc-note">いまはありません。</p>'}`;
    const act = async (u, b, msg) => { try { const j = await post(u, b); toast(j.note || msg); await loadMoves(); } catch (e) { toast(e.message); } };
    box.querySelectorAll("[data-mvok]").forEach((b) => b.addEventListener("click", () => { b.disabled = true; act(`/api/mccall/moves/${b.dataset.mvok}/decide`, { ok: true }, "移しました。申請した人に Chat で知らせました"); }));
    box.querySelectorAll("[data-mvno]").forEach((b) => b.addEventListener("click", () => { b.disabled = true; act(`/api/mccall/moves/${b.dataset.mvno}/decide`, { ok: false }, "見送りました"); }));
    box.querySelectorAll("[data-mvcancel]").forEach((b) => b.addEventListener("click", () => { b.disabled = true; act(`/api/mccall/moves/${b.dataset.mvcancel}/cancel`, {}, "取り消しました"); }));
  }
  // ---- 追いかけ（2026-11-30 福井さん「追いかけを早めにかけられるように・1週間前にアラート・赤字で目立たせる・
  //   追いかけ日が過ぎているのに追いかけられていないものは緊急でアラート」） ----
  //   自分が決めた次回の予定のうち、期限を過ぎたもの（緊急）と1週間以内のものを上のボタンに数で出し、押すと一覧から開ける。
  //   「かける」の並びは時刻が来るまで出さないので、早めに状況を確かめたいときはここから先に開く
  const fuWhen = (t) => { const x = new Date(t); return `${x.getMonth() + 1}/${x.getDate()}（${WD[x.getDay()]}）${String(x.getHours()).padStart(2, "0")}:${String(x.getMinutes()).padStart(2, "0")}`; };
  // 期限の言い方：過ぎた日数・今日・あと何日（時刻ちょうどまでの日数でなく、日付で数える。「明日」が「あと1日」になるように）
  function fuLeft(t) {
    const x = new Date(t), d0 = new Date(); d0.setHours(0, 0, 0, 0); const x0 = new Date(x); x0.setHours(0, 0, 0, 0);
    const dd = Math.round((x0 - d0) / 86400e3);
    if (x.getTime() <= Date.now()) return dd < 0 ? `${-dd}日過ぎています` : "今日・時刻を過ぎています";
    return dd === 0 ? "今日" : dd === 1 ? "明日" : `あと${dd}日`;
  }
  // 「N回・前回◯日前」（2026-12-07 福井さん「企業ごとの架電回数と前回架電からの経過時間」）。追いかけの一覧・検索結果で使う。
  //   日付の切れ目で数える（freqHtml と同じ。昨日の23時は、今朝見ても「昨日」）
  function fuFreq(n, lastAt) {
    n = Number(n) || 0;
    if (!n && !lastAt) return "まだかけていない";
    let ago = "";
    if (lastAt && !isNaN(new Date(lastAt))) {
      const x = new Date(lastAt), d0 = new Date(); d0.setHours(0, 0, 0, 0); x.setHours(0, 0, 0, 0);
      const dd = Math.max(0, Math.round((d0 - x) / 86400e3));
      ago = `前回${dd === 0 ? "今日" : dd === 1 ? "昨日" : `${dd}日前`}`;
    }
    return [n ? `${n}回` : "", ago].filter(Boolean).join("・");
  }
  // 追いかけの「高」の印（2026-12-07 福井さん）。一覧の行と、架電画面の「次回の追いかけ」の横に出す小さなトグル。
  //   付けられるのは担当の人と管理者だけ（サーバーも見る）。印は自動では消えない
  const FLAG_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 21V4"/><path d="M6 4h10l-2 4 2 4H6"/></svg>';
  const fuHighBtn = (id, on) => `<button type="button" class="mcc-fuhigh${on ? " on" : ""}" data-fuhigh="${id}" data-on="${on ? 1 : 0}" aria-pressed="${on}" title="${on ? "追いかけの「高」の印を外す" : "追いかけで先にやる印「高」を付ける（自分で外すまで残ります）"}">${FLAG_SVG}高</button>`;
  async function fuHighSet(id, on) {
    try { await api(`/api/mccall/leads/${id}/fu-high`, { method: "POST", body: JSON.stringify({ on }) }); }
    catch (e) { toast(`「高」の印を変えられませんでした：${e.message}`); return; }
    for (const x of (S.fu && S.fu.items) || []) if (x.leadId === id) x.high = on;
    if (S.d && S.d.lead && S.d.lead.id === id) S.d.lead.fu_high_at = on ? new Date().toISOString() : null;
    document.querySelectorAll(`[data-fuhigh="${id}"]`).forEach((b) => { b.outerHTML = fuHighBtn(id, on); });
    const box = $("mccFuBox"); if (box && !box.hidden) drawFollowups();   // 並び（高を先に）も付け直す
  }
  // 音：ブラウザの中で鳴らす（ファイルもライブラリも使わない）。緊急は高い音を3回、1週間前の知らせは低い音を1回
  function fuBeep(urgent) {
    try {
      const A = window.AudioContext || window.webkitAudioContext; if (!A) return;
      const ctx = S.fuAudio || (S.fuAudio = new A()); if (ctx.state === "suspended") ctx.resume().catch(() => {});
      const n = urgent ? 3 : 1;
      for (let i = 0; i < n; i++) {
        const o = ctx.createOscillator(), g = ctx.createGain(), t0 = ctx.currentTime + i * 0.28;
        o.type = "sine"; o.frequency.value = urgent ? 1040 : 660; o.connect(g); g.connect(ctx.destination);
        g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.25, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.22);
        o.start(t0); o.stop(t0 + 0.24);
      }
    } catch {}
  }
  async function loadFollowups() {
    const btn = $("mccFu"); if (!btn) return;
    let j; try { j = await api("/api/mccall/followups"); } catch { return; }
    S.fu = j; const items = j.items || [];
    btn.hidden = !items.length;
    btn.classList.toggle("urgent", j.overdue > 0); btn.classList.toggle("warn", !j.overdue && j.week > 0);
    btn.innerHTML = `${ICO.bell}追いかけ${j.overdue ? `<b>期限切れ ${j.overdue}</b>` : ""}${j.week ? `<em>1週間以内 ${j.week}</em>` : ""}`;
    if (!$("mccFuBox").hidden) drawFollowups();
    fuAlert(items);
    drawNotices();
  }
  // 鳴らすのは、新しく期限を過ぎたもの・新しく1週間以内に入ったものが出たときだけ（同じものでは鳴らし直さない。
  //   毎分鳴ると架電の邪魔になるため）。期限切れが残っているあいだは30分ごとに1回だけ鳴らし直す
  function fuAlert(items) {
    let seen = {}; try { seen = JSON.parse(ls.get("mcc_fu_seen") || "{}") || {}; } catch {}
    const key = (x) => `${x.leadId}@${x.nextAt}`;
    const newOver = items.filter((x) => x.overdue && seen[key(x)] !== "over");
    const newWeek = items.filter((x) => !x.overdue && !seen[key(x)]);
    const next = {}; for (const x of items) next[key(x)] = x.overdue ? "over" : "week";
    ls.set("mcc_fu_seen", JSON.stringify(next));
    const overN = items.filter((x) => x.overdue).length;
    const remind = overN && Date.now() - (S.fuRang || 0) > 30 * 60e3;
    if (newOver.length || (remind && S.fuRang)) {
      fuBeep(true); S.fuRang = Date.now();
      toast(`【緊急】追いかけ日を過ぎて、まだかけていないリードが ${overN}件あります（${newOver[0] ? newOver[0].company : items.find((x) => x.overdue).company}など）。上の「追いかけ」から開いてかけてください`);
    } else if (newWeek.length) {
      fuBeep(false);
      toast(`1週間以内に追いかけるリードが入りました：${newWeek.slice(0, 3).map((x) => `${x.company}（${fuWhen(x.nextAt)}）`).join("・")}${newWeek.length > 3 ? ` ほか${newWeek.length - 3}件` : ""}。早めに状況を確かめるなら、上の「追いかけ」から開けます`);
    }
    if (!S.fuRang && overN) S.fuRang = Date.now();
  }
  function drawFollowups() {
    const box = $("mccFuBox"), items = (S.fu && S.fu.items) || [];
    const row = (x) => `<div class="mcc-mv-row mcc-fu-row${x.overdue ? " over" : ""}">
        <div><b>${esc(x.company || "会社名なし")}</b>${x.person ? `<small>${esc(x.person)}様</small>` : ""}
          <span class="mcc-fu-when">次回 ${esc(fuWhen(x.nextAt))}・${esc(fuLeft(x.nextAt))}</span>
          ${x.memo ? `<small>前回のメモ：${esc(x.memo)}</small>` : ""}<small>${esc(x.list)}・${esc(fuFreq(x.attempts, x.lastAt))}</small></div>
        <div class="mcc-move-btns">${fuHighBtn(x.leadId, x.high)}<button type="button" class="mcc-btn primary" data-fuopen="${x.leadId}">${x.overdue ? "いまかける" : "先に開く"}</button></div></div>`;
    // 同じ段（期限切れ／1週間以内）の中で「高」を先に並べる（sort は安定なので、「高」どうし・そうでないものどうしは次回の早い順のまま）
    const hiFirst = (a, b) => (b.high ? 1 : 0) - (a.high ? 1 : 0);
    const over = items.filter((x) => x.overdue).sort(hiFirst), week = items.filter((x) => !x.overdue).sort(hiFirst);
    box.innerHTML = `<h4 class="over">期限切れ・まだ追いかけていない（${over.length}件）</h4>${over.map(row).join("") || '<p class="mcc-note">ありません。</p>'}
      <h4>1週間以内の追いかけ（${week.length}件）</h4>${week.map(row).join("") || '<p class="mcc-note">ありません。</p>'}
      <p class="mcc-note">自分が決めた次回の予定だけを出しています。かけて記録すると、ここから消えます。</p>`;
    box.querySelectorAll("[data-fuopen]").forEach((b) => b.addEventListener("click", async () => { box.hidden = true; setTab("call"); await open(Number(b.dataset.fuopen)); }));
  }
  function fuBox() {
    const btn = $("mccFu"), box = $("mccFuBox");
    document.addEventListener("click", (e) => { const b = e.target.closest && e.target.closest("[data-fuhigh]"); if (b) { e.stopPropagation(); fuHighSet(Number(b.dataset.fuhigh), b.dataset.on !== "1"); } });
    btn.addEventListener("click", (e) => { e.stopPropagation(); box.hidden = !box.hidden; if (!box.hidden) drawFollowups(); });
    document.addEventListener("click", (e) => { if (!e.target.closest("#mccFuWrap")) box.hidden = true; });
  }
  // ---- 資料の追いかけ（2026-12-14 福井さん「資料送付後に追いかけができる機能・見られた／開封の通知を MOCHICALL で・
  //   自分が資料送付した企業を追いかけられるように」）----
  //   自分が doc-room で送った会社を、いま見ている → 見られた・まだかけていない → まだ見られていない → 見られた後にかけた、の順に出す。
  //   新しく見られたら音とお知らせ（追いかけと同じ出し方）。行の「いまかける」でその会社をかける画面で開く
  const DF_STAGE = { live: "いま資料を見ています", hot: "見られた・まだかけていない", wait: "まだ見られていない", done: "見られた後にかけた・終わった会社" };
  const dfSec = (n) => { n = Number(n) || 0; return n >= 60 ? `${Math.floor(n / 60)}分${n % 60 ? `${n % 60}秒` : ""}` : `${n}秒`; };
  function dfAgo(t) {
    if (!t) return ""; const m = Math.max(0, Math.round((Date.now() - new Date(t).getTime()) / 60e3));
    if (m < 60) return m <= 1 ? "たった今" : `${m}分前`;
    const x = new Date(t), d0 = new Date(); d0.setHours(0, 0, 0, 0); const x0 = new Date(x); x0.setHours(0, 0, 0, 0);
    const dd = Math.round((d0 - x0) / 86400e3), hm = `${String(x.getHours()).padStart(2, "0")}:${String(x.getMinutes()).padStart(2, "0")}`;
    return dd === 0 ? `今日 ${hm}` : dd === 1 ? `昨日 ${hm}` : `${x.getMonth() + 1}/${x.getDate()} ${hm}`;
  }
  async function loadDocFollow() {
    const btn = $("mccDf"); if (!btn) return;
    let j; try { j = await api("/api/mccall/doc-follow"); } catch { return; }
    S.df = j; const items = j.items || [];
    btn.hidden = !items.length;
    btn.classList.toggle("live", j.live > 0); btn.classList.toggle("hot", !j.live && j.hot > 0);
    btn.innerHTML = `${ICO.doc}資料の追いかけ${j.live ? `<b class="live">いま閲覧 ${j.live}</b>` : ""}${j.hot ? `<b>見られた ${j.hot}</b>` : ""}${j.wait ? `<small>未閲覧 ${j.wait}</small>` : ""}`;
    btn.title = j.err || "自分が資料を送った会社の、見られた・まだ見られていないを出します";
    if (!$("mccDfBox").hidden) drawDocFollow();
    dfAlert(items);
  }
  // 鳴らすのは「新しく見られた」ときだけ（同じ閲覧で鳴らし直さない）。初めて開いたとき（覚えが無いとき）は鳴らさずに覚えるだけ
  function dfAlert(items) {
    let seen = null; try { seen = JSON.parse(ls.get("mcc_df_seen") || "null"); } catch {}
    const next = {}; for (const x of items) next[x.leadId] = `${x.views}|${x.cta}|${x.shares}|${x.live ? 1 : 0}`;
    ls.set("mcc_df_seen", JSON.stringify(next));
    if (!seen || typeof seen !== "object") return;
    const old = (x) => String(seen[x.leadId] || "0|0|0|0").split("|").map(Number);
    const fresh = items.filter((x) => { const [v, c, sh, lv] = old(x); return x.views > v || x.cta > c || x.shares > sh || (x.live && !lv); });
    if (!fresh.length) return;
    fuBeep(fresh.some((x) => x.live || x.cta > old(x)[1]));
    const one = (x) => { const [v, c, sh] = old(x);
      const what = x.cta > c ? "予約画面を開きました" : x.shares > sh ? "社内に資料を共有しました" : x.live ? `いま資料を見ています${x.livePage ? `（${x.livePage}）` : ""}` : v ? `資料をもう一度見ました（${x.views}回目）` : "資料を開きました";
      return `${x.company || "会社名なし"}${x.person ? `（${x.person}様）` : ""}が${what}`; };
    toast(`【資料】${fresh.slice(0, 2).map(one).join("／")}${fresh.length > 2 ? ` ほか${fresh.length - 2}社` : ""}。熱いうちに、上の「資料の追いかけ」から開いてかけてください`);
  }
  function drawDocFollow() {
    const box = $("mccDfBox"), j = S.df || {}, items = j.items || [];
    const row = (x) => {
      const seenTxt = x.live ? `いま見ています${x.livePage ? `：${x.livePage}` : ""}`
        : x.viewed ? `${dfAgo(x.lastView)}に見られた・${x.views || 1}回${x.totalSec ? `・合計${dfSec(x.totalSec)}` : ""}` : `送って${x.daysSent ? `${x.daysSent}日` : "今日"}・まだ見られていない`;
      const tags = [x.cta ? '<span class="mcc-df-tag hot">予約画面を開いた</span>' : "", x.shares ? `<span class="mcc-df-tag hot">社内に共有 ${x.shares}</span>` : "",
        x.booked ? '<span class="mcc-df-tag">予約済み</span>' : "", x.viewers > 1 ? `<span class="mcc-df-tag">${x.viewers}人が見た</span>` : ""].join("");
      return `<div class="mcc-mv-row mcc-df-row ${x.stage}">
        <div><b>${esc(x.company || "会社名なし")}</b>${x.person ? `<small>${esc(x.person)}様</small>` : ""}
          <span class="mcc-df-seen">${esc(seenTxt)}</span>${tags ? `<span class="mcc-df-tags">${tags}</span>` : ""}
          ${x.topPage && !x.live ? `<small>いちばん見たところ：${esc(x.topPage)}</small>` : ""}
          <small>${esc(day(x.sentAt))} 送付${x.sends > 1 ? `（${x.sends}回）` : ""}${x.docName ? `・${esc(x.docName)}` : ""}・${esc(fuFreq(x.attempts, x.lastAt))}</small></div>
        <div class="mcc-move-btns"><button type="button" class="mcc-btn" data-dfoff="${x.leadId}" title="この会社を資料の追いかけから外します（送った記録は残ります）">外す</button><button type="button" class="mcc-btn primary" data-dfopen="${x.leadId}">${x.stage === "live" || x.stage === "hot" ? "いまかける" : "開く"}</button></div></div>`;
    };
    const sec = (st) => { const xs = items.filter((x) => x.stage === st); return xs.length || st === "hot" ? `<h4 class="${st}">${DF_STAGE[st]}（${xs.length}件）</h4>${xs.map(row).join("") || '<p class="mcc-note">ありません。</p>'}` : ""; };
    box.innerHTML = `${j.err ? `<p class="mcc-note mcc-df-err">${esc(j.err)}</p>` : ""}${sec("live")}${sec("hot")}${sec("wait")}${sec("done")}
      <p class="mcc-note">あなたが MOCHICALL から資料を送った会社（45日以内）です。見られた数字は doc-room から2分ごとに読みます${j.syncedAt ? `（最後に読めたのは ${esc(dfAgo(j.syncedAt))}）` : ""}。見られた後にかけると「見られた後にかけた」に移ります。</p>`;
    box.querySelectorAll("[data-dfopen]").forEach((b) => b.addEventListener("click", async () => { box.hidden = true; setTab("call"); await open(Number(b.dataset.dfopen)); }));
    box.querySelectorAll("[data-dfoff]").forEach((b) => b.addEventListener("click", async (e) => {
      e.stopPropagation(); b.disabled = true;
      try { await post(`/api/mccall/doc-follow/${b.dataset.dfoff}/off`, { off: true }); toast("資料の追いかけから外しました（送った記録は残っています）"); }
      catch (er) { b.disabled = false; toast(`外せませんでした：${er.message}`); return; }
      S.df.items = (S.df.items || []).filter((x) => String(x.leadId) !== b.dataset.dfoff); drawDocFollow(); loadDocFollow();
    }));
  }
  function dfBox() {
    const btn = $("mccDf"), box = $("mccDfBox");
    btn.addEventListener("click", (e) => { e.stopPropagation(); box.hidden = !box.hidden; if (!box.hidden) drawDocFollow(); });
    document.addEventListener("click", (e) => { if (!e.target.closest("#mccDfWrap")) box.hidden = true; });
  }
  function movesBox() {
    const btn = $("mccMoves"), box = $("mccMovesBox");
    btn.addEventListener("click", (e) => { e.stopPropagation(); box.hidden = !box.hidden; if (!box.hidden) drawMoves(); });
    document.addEventListener("click", (e) => { if (!e.target.closest("#mccMovesWrap")) box.hidden = true; });
  }

  // 自動音声の案内（前の架電の録音から読んだもの）。番号ごとに覚えているので、いまかける番号のものを出す
  const telKey = (v) => { let x = String(v || "").normalize("NFKC").replace(/[^0-9]/g, ""); if (/^81\d{9,10}$/.test(x)) x = "0" + x.slice(2); return x; };
  function ivrHtml(L, ph) {
    const v = L.ivr && L.ivr[telKey(ph)]; if (!v || !v.items || !v.items.length) return "";
    return `<div class="mcc-ivr" aria-label="自動音声の案内"><b>自動音声</b>${v.items.map((x) => `<span><kbd>${esc(x.press)}</kbd>${esc(x.for)}</span>`).join("")}<small>前の録音から（${esc(day(v.at))}）</small></div>`;
  }

  // 企業調査（2026-11-20 福井さん「調べなくても情報がまとまっている状態をすべてのリードで」）。ASUMO の企業調査と同じ項目
  // 調査中で開いた会社は、調べ終わるまで10秒ごとに企業調査だけを読み直す（最大2分。別の会社に移ったらやめる）
  function watchResearch(id) {
    if (S.rWatch === id) return; S.rWatch = id; let n = 0;
    const tick = async () => {
      if (!S.d || S.d.lead.id !== id || S.rWatch !== id || ++n > 12) { if (S.rWatch === id) S.rWatch = null; return; }
      try { const j = await api(`/api/mccall/leads/${id}/research`); if (j.research && S.d && S.d.lead.id === id) { S.d.lead.research = j.research; S.rWatch = null; drawLeft(); return; } } catch {}
      setTimeout(tick, 10000);
    };
    setTimeout(tick, 10000);
  }
  function researchHtml(L) {
    const r = L.research;
    if (!r) { watchResearch(L.id); return `<div class="mcc-research"><h3>企業調査<span class="mcc-badge" style="margin-left:6px">調査中</span></h3><p class="mcc-note">いま調べています。<b>待たずにかけて大丈夫です</b>（調べ終わると、ここに出ます）。</p></div>`; }
    if (r.status === "error") return `<div class="mcc-research"><h3>企業調査</h3><p class="mcc-note">調べられませんでした（${esc(r.error || "理由不明")}）。下の情報を見てかけてください。</p></div>`;
    // 話すときに使う4つだけ見せ、会社の基本はたたむ（2026-11-23 福井さん）。
    //   採用人数はマイナビの採用予定人数と、電話で確かめることは中央の「この1本で確定させること」と重なるので出さない
    const kvs = (o) => `<dl class="mcc-kv">${o.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;
    const rows = [["採用の実態", r.hiring], ["募集職種", r.roles], ["推定採用課題", r.issue]].filter(([, v]) => v);
    const more = [["事業", r.biz], ["求人媒体", r.media], ["従業員", r.employees], ["所在地", r.location], ["設立", r.founded]].filter(([, v]) => v);
    const labels = { formerName: "旧社名", merger: "企業統合", bankruptcy: "倒産" };
    const alerts = (r.corporateSignals || []).filter(s => Object.hasOwn(labels, s.kind) && /^https?:\/\//i.test(s.url)).map(s =>
      // 「出典を確認」を別に付けず、書いてある文言そのものを出典ページへのリンクにする（2026-12-07 現場の声「飛んだ先で見れる情報の文言をハイパーリンクする」）
      `<p><b>${labels[s.kind]}の可能性</b>　<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.evidence)}</a></p>`).join("");
    // 出典は http/https だけ通し、「出典1」ではなく飛んだ先の名前（サイトの名前）をリンクの文言にする
    const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
    const src = (r.sources || []).filter((u) => typeof u === "string" && /^https?:\/\//i.test(u)).slice(0, 3).map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(hostOf(u) || u)}</a>`).join(" ");
    // 説明の文は1行に詰め、くわしくは指を置くと出す（2026-12-06 オーナー決定「左の列のはみ出しを直す」。2〜3行使って左の列を押し出していた）
    return `<div class="mcc-research"><h3>企業調査<small title="Web から調べた参考情報です。採用の情報は今の募集と確かめられたものだけ出します">Web 調べ（${esc(day(r.at))}）</small></h3>
      ${alerts ? `<div class="mcc-hook"><small>架電前に確認</small>${alerts}</div>` : ""}
      ${r.hook ? `<div class="mcc-hook"><small>話の切り口</small>${esc(r.hook)}</div>` : ""}
      ${r.recruitHidden ? `<p class="mcc-note" title="採用の情報（媒体・職種・人数）は、${r.recruitHidden === "stale" ? "調べてから日が経ったので" : "今の募集か確かめる前の調べなので"}出していません。調べ直しが済むと出ます。">採用の情報は調べ直し待ち（${r.recruitHidden === "stale" ? "日が経ったため" : "今の募集か未確認"}）</p>` : ""}
      ${rows.length ? kvs(rows) : r.hook || more.length ? "" : '<p class="mcc-note">Web で分かることはほとんどありませんでした。</p>'}
      ${more.length || src ? `<details class="mcc-more"><summary>事業・従業員・所在地・設立${src ? "・出典" : ""}</summary>${more.length ? kvs(more) : ""}${src ? `<p class="mcc-note">${src}</p>` : ""}</details>` : ""}</div>`;
  }

  // 会社の項目（2026-12-01 福井さん・第5段「会社の項目の自動取得」）：従業員数・業種・所在地・採用人数・採用区分・電話の種類など。
  //   元のデータ・架電・マイナビの企業ページ・Web 調べ・企業調査の値を、サーバーが決まった順に重ねたもの（server/mcfacts.js）。
  //   値の右に出どころを小さく出し、マウスを乗せるとくわしい出どころと日付が出る。どこにも無い項目は「未取得」とまとめる（それらしい値で埋めない）
  const FACT_BY = { human: "人", src: "元データ", call: "架電", media: "マイナビ", web: "Web", research: "企業調査", guess: "推定", calc: "" };
  // 固定電話は札を出さない（2026-12-07 現場の声「初心者がとっつきにくい」）。判定は server/mcfacts.js のまま、画面に出すところだけで外す
  function factsHtml(f, up) {
    if (!f || !Array.isArray(f.items)) return "";
    // 上の企業調査（事業・従業員・所在地・設立）とマイナビ・ヒアリング情報（採用人数・業種）に同じ値があるものは、ここでは出さない（上のほうを残す）
    const r = (up && up.r) || {}, m = (up && up.m) || null; const hireUp = [m && m.plannedHires, ...((up && up.sfv) || []).filter(([k]) => k === "採用人数").map(([, v]) => v)].filter(Boolean);
    const dupUp = (x) => !!x.v && ((x.k === "employees" && r.employees && dupNum(x.v, r.employees)) || (x.k === "location" && r.location && dupSame(x.v, r.location)) || (x.k === "founded" && r.founded && dupSame(x.v, r.founded))
      || (x.k === "gyoshu" && m && m.industry && dupSame(x.v, m.industry)) || (x.k === "hires" && hireUp.some((u) => dupNum(x.v, u))));
    const items = f.items.filter((x) => !(x.k === "phoneKind" && x.v === "固定電話") && !dupUp(x));
    const have = items.filter((x) => x.v), none = items.filter((x) => !x.v);
    const tip = (x) => `${x.src || ""}${x.at ? `（${day(x.at)}）` : ""}${x.note ? `／${x.note}` : ""}`;
    // たたんで出す（2026-12-06 オーナー決定「左の列のはみ出しを直す」）。押すと開き、開いた・閉じたは覚えておく（毎回開き直さなくてよいように）
    return `<details class="mcc-facts" id="mccFacts" ${ls.get("mcc_facts_open") === "1" ? "open" : ""}><summary><b>会社の項目</b><small>${have.length}/${items.length} 項目</small></summary>
      ${have.length ? `<div class="mcc-fc">${have.map((x) => `<span class="by-${esc(x.by)}" title="${esc(tip(x))}"><small>${esc(x.label)}</small>${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.v)}</a>` : esc(x.v)}${FACT_BY[x.by] ? `<em>${esc(FACT_BY[x.by])}</em>` : ""}</span>`).join("")}</div>` : ""}
      ${none.length ? `<p class="mcc-fc-none" title="${esc(none.map((x) => `${x.label}：${x.how || ""}`).join("\n"))}">未取得：${none.map((x) => esc(x.label)).join("・")}</p>` : ""}</details>`;
  }
  // 担当者の印象（2026-12-01 福井さん・第6段）：前に話した人が残した印象を、担当者名のすぐ下に出す（次にかける人が話し方を選べるように）
  function impLineHtml(d) {
    const m = d.imp; if (!m || (!m.text && !m.note)) return "";
    // 文章の印象は選択肢の下に小さく出す（前回の人が書いた一言）
    return `<div class="mcc-impline ${m.mood === "好意的" ? "good" : m.mood === "否定的" ? "bad" : ""}" title="担当者と話した人が残した印象です">${m.text ? `<b>${esc(m.text)}</b>` : ""}<small>${esc(day(m.at))} ${esc(m.who || "")}${m.person ? `（${esc(m.person)}様）` : ""}</small>${m.note ? `<span class="mcc-impnote">${esc(m.note)}</span>` : ""}</div>`;
  }
  const IMP = [["mood", "担当者の印象", ["好意的", "普通", "否定的"]], ["ease", "話しやすさ", ["話しやすい", "普通", "話しにくい"]]];
  // 記録の欄に出す印象のボタン。印象だけを先に出し、話しやすさは「くわしく」で開く（入力を増やしすぎない。押さなくても記録できる）。決裁への近さは 2026-12-07 福井さんの依頼で外した
  function impInHtml() {
    const f = S.f; const v = f.imp || {}; const rows = f.impOpen ? IMP : IMP.slice(0, 1);
    return `<div class="mcc-impin" id="mccImp">${rows.map(([k, label, opts], i) => `<div class="row"><span class="lbl">${esc(label)}</span>${opts.map((o) => `<button type="button" class="mcc-chip" data-imp="${k}" data-v="${esc(o)}" aria-pressed="${v[k] === o}">${esc(o)}</button>`).join("")}${i === 0 && !f.impOpen ? '<button type="button" class="mcc-chip ghost" id="mccImpMore">くわしく</button>' : ""}</div>`).join("")}
      <input class="mcc-impnote-in" id="mccImpNote" maxlength="200" autocomplete="off" placeholder="例：話し方が丁寧、採用に前向き" value="${esc(v.note || "")}" aria-label="担当者の印象（文章）" /></div>`;
  }
  function bindImp() {
    const box = $("mccImp"); if (!box) return;
    const redraw = () => { box.outerHTML = impInHtml(); bindImp(); };
    box.querySelectorAll("[data-imp]").forEach((b) => b.addEventListener("click", () => { const f = S.f; f.imp = f.imp || {}; if (f.imp[b.dataset.imp] === b.dataset.v) delete f.imp[b.dataset.imp]; else f.imp[b.dataset.imp] = b.dataset.v; redraw(); }));
    const m = $("mccImpMore"); if (m) m.addEventListener("click", () => { S.f.impOpen = true; redraw(); });
    // 文章の印象。空にしたら note ごと外す（空の印象を送らないため）。打っている最中は描き直さない
    const nt = $("mccImpNote"); if (nt) nt.addEventListener("input", () => { const f = S.f; f.imp = f.imp || {}; const s = nt.value.trim(); if (s) f.imp.note = nt.value.slice(0, 200); else delete f.imp.note; });
  }
  // 記録のあとから印象を付ける・直す（「これまで」の自分の記録から）
  function impDialog(logId, cur) {
    const v = { ...(cur || {}) };
    const html = () => IMP.map(([k, label, opts]) => `<div class="mcc-impin"><div class="row"><span class="lbl">${esc(label)}</span>${opts.map((o) => `<button type="button" class="mcc-chip" data-imp="${k}" data-v="${esc(o)}" aria-pressed="${v[k] === o}">${esc(o)}</button>`).join("")}</div></div>`).join("");
    const w = dialog("担当者の印象", "次にかける人と FS に見えます。押したものだけ残ります（もう一度押すと外れます）。", "残す", async () => {
      await post(`/api/mccall/logs/${logId}/imp`, { imp: v }); toast("担当者の印象を残しました");
      if (S.d) { S.cache.delete(S.d.lead.id); const id = S.d.lead.id; try { const j = await api(`/api/mccall/leads/${id}`); if (S.d && S.d.lead.id === id) { S.d.imp = j.imp; S.d.timeline = j.timeline; drawLeft(); drawTl(); } } catch { /* 次に開いたときに出る */ } }
    }, `<div data-impd>${html()}</div><input class="mcc-impnote-in" data-impnote maxlength="200" autocomplete="off" placeholder="例：話し方が丁寧、採用に前向き" value="${esc(v.note || "")}" aria-label="担当者の印象（文章）" />`);
    w.querySelector("[data-impnote]").addEventListener("input", (e) => { if (e.target.value.trim()) v.note = e.target.value.slice(0, 200); else delete v.note; });
    const bind =() => w.querySelectorAll("[data-imp]").forEach((b) => b.addEventListener("click", () => { if (v[b.dataset.imp] === b.dataset.v) delete v[b.dataset.imp]; else v[b.dataset.imp] = b.dataset.v; w.querySelector("[data-impd]").innerHTML = html(); bind(); }));
    bind();
  }
  // ひと目で：採用ニーズ・検討時期・前回までの架電（2026-11-18 福井さん「架電時に調べなくても一目でわかるように」）
  //   ニーズと時期は SF の項目＋過去の記録の文から見つけた1文（出どころと日付つき）。無ければ「まだ聞けていない」と聞くことを促す
  // 採用ニーズの抜き出し（server/mcneed.js）：失注理由は1行で目立たせ、採用の数字は「見出し 値」を詰めて並べる（2026-11-26 福井さん「超見にくい」）
  function digHtml(arr) {
    const a = arr || []; const lost = a.find(([k]) => k === "失注理由"); const facts = a.filter(([k]) => k !== "失注理由");
    return [lost ? `<div class="mcc-gl-lost"><small>失注理由</small>${esc(lost[1])}</div>` : "",
      facts.length ? `<div class="mcc-gl-facts">${facts.map(([k, v]) => `<span><small>${esc(k)}</small>${esc(v)}</span>`).join("")}</div>` : ""];
  }
  function glanceHtml(d) {
    const g = d.glance || {}; const up = leftUpper(d);
    const row = (lbl, x, ask) => { x = x || {}; const h = x.hit; const st = (x.kb && x.kb.length) || (x.sf && x.sf.length) || (h && h.st === "あり") ? "ok" : h && h.st === "なし" ? "no" : "yet";
      const body = [x.kb && x.kb.length ? `<div><small>架電で聞いた${x.by ? ` ${esc(day(x.by.at))} ${esc(x.by.who)}` : ""}</small>${x.kb.map(([k, v]) => k === "採用ニーズ" || k === "検討時期" ? esc(v) : `${esc(k.replace("説明会・面接の参加人数", "説明会・面接の参加"))} ${esc(v)}`).join("／")}</div>` : "", ...(x.dig ? digHtml((x.sf || []).filter(([k, v]) => !(k === "失注理由" && up.lost.some((u) => dupText(v, u))))) : (x.sf || []).map(([k, v]) => `<div><small>SF ${esc(k)}</small>${esc(v)}</div>`)),
        h ? `<div><small>${esc(h.src)}${h.at ? ` ${esc(day(h.at))}` : ""}${h.who ? ` ${esc(h.who)}` : ""}${h.st === "なし" ? "（無いと言われた）" : ""}</small>「${esc(h.why)}」</div>` : ""].join("");
      return `<div class="mcc-gl-row ${st}"><b>${lbl}</b><div>${body || `<span class="mcc-gl-yet" title="まだ聞けていません。${ask}">未確認｜${ask}</span>`}</div></div>`; };
    // 前回までの架電は、中央の「前回」と右の「これまで」と同じ中身なので、ここには出さない（2026-11-23 福井さん）
    return `<div class="mcc-glance"><h3>最新のヒアリング情報<button class="mcc-btn mcc-edit" id="mccHearEdit" title="検討時期・採用目標人数・採用ニーズなどを、いま聞いた値に直す（かける前でも直せます）">${ICO.edit}直す</button></h3>
      ${row("採用ニーズ", g.need, "困りごと・人数を聞く")}${row("検討時期", g.when, "いつ頃から考えるか・更新月を聞く")}
      ${newgradHtml(d.newgrad)}${mynaviHtml(d.mynavi)}${atsHtml(d.ats, up.sfv, (d.lead.hearing || {}).ats)}</div>`;
  }
  // 利用ATS（2026-11-30 福井さん）：SF の利用中ATS があればそれ、無ければ公式サイトからの推定（server/mcats.js）。
  //   推定は「ATS の画面に新卒の証拠があった」「応募の受け方から ATS が無いと言い切れた」ときだけ値が出る。分からない会社は行ごと出さない
  //   人がヒアリングで聞いた値（hearing.ats）があれば、それを先に出す。推定は title に残す（2026-12-07 福井さん「何を使っているかを埋められるように」）
  function atsHtml(a, upSf, heard) {
    const hs = atsSplitC(heard);
    if (hs.state && (hs.name || hs.state === "利用していない")) {
      const est = a && a.value ? `${a.sf ? "SF の利用中ATS" : "公式サイトからの推定"}：${a.value}` : "";
      return `<div class="mcc-gl-row ${hs.name ? "ok" : "no"}"><b>利用ATS</b><div title="${esc(est)}"><small>架電で聞いた</small>${esc(hs.name || "使っていない")}</div></div>`;
    }
    if (!a || !a.value) return "";
    // 採用ニーズの行にすでに「利用中ATS」として同じ値が出ているときは、ここでは出さない（上のほうを残す）
    if (a.sf && (upSf || []).some(([k, v]) => /ATS/.test(k) && dupSame(v, a.value))) return "";
    if (a.sf) return `<div class="mcc-gl-row ok"><b>利用ATS</b><div><small>SF の利用中ATS</small>${esc(a.value)}</div></div>`;
    return `<div class="mcc-gl-row ${a.none ? "no" : "ok"}"><b>利用ATS</b><div><small>公式サイトから推定${a.at ? `（${esc(day(a.at))}）` : ""}${a.evidence ? ` <a href="${esc(a.evidence)}" target="_blank" rel="noopener">根拠を開く</a>` : ""}</small>${esc(a.value)}${a.vendor && a.vendor !== a.value ? `（${esc(a.vendor)}）` : ""}<span class="mcc-gl-yet">　推定です。話せたら確かめてください</span></div></div>`;
  }
  // どの元データが読めなかったか（読めなかったのに「記録なし」に見せないため）
  function histNote(d) {
    const h = d.hist || {}; const NAME = { sf: "SF", zoom: "Zoom Phone", bales: "BALES", doc: "DOC", kinbot: "MOCHICA の別リスト" };
    const ng = Object.entries(h).filter(([, v]) => v && (!v.ok || v.err)).map(([k, v]) => `${NAME[k] || k}：${v.err || "読めませんでした"}`);
    // 過去の履歴を伏せるリストは、ほかの人の記録が無いのではなく伏せていると分かるように出す
    //   人ごとに伏せている人（2026-12-09・管理者がメンバー別で決める）には、リストではなく本人の設定だと分かるように出す
    const bl = d.blindMe ? '<p class="mcc-note">過去の架電履歴は伏せる設定です。出ているのはあなたの記録だけです（前回の結果と日時は出ます）。</p>'
      : d.blind ? '<p class="mcc-note">このリストは過去の架電履歴を伏せています。出ているのはあなたの記録だけです。</p>'
      : d.blindSeen ? '<p class="mcc-note">このリストは過去の架電履歴を伏せる設定です（伏せる相手ではないので、あなたには全部見えています）。</p>' : "";
    return bl + (ng.length ? `<div class="mcc-gl-warn">${ng.map(esc).join("<br>")}</div>` : "");
  }
  // 新卒媒体の掲載（2026-11-30 福井さん）。読める新卒媒体の掲載企業の一覧（週1回読み直し）と社名で突き合わせた結果。
  //   見つからないときは「新卒採用をしていない」とは言わない（読めない媒体や、媒体を使わずに採用している会社があるため）
  function newgradHtml(g) {
    if (!g) return "";
    const head = (cls, t) => `<div class="mcc-gl-row ${cls}"><b>新卒採用</b><div>${t}</div></div>`;
    // 1行に詰める（2026-12-06）。言い切らない言い方（見つからず）は残し、くわしい文は指を置くと出す
    if (g.st !== "有") return head("yet", `<span class="mcc-gl-yet" title="${g.note ? `${esc(g.note)}。` : "読める新卒媒体には掲載が見つかりませんでした。"}新卒採用をしていないとは限らないので、話せたら聞いてください">${g.note ? esc(g.note) : "媒体の掲載は見つからず"}｜話せたら聞く</span>`);
    //   エビデンス（その媒体の掲載ページ）を「根拠を開く」と書いたリンクで、媒体ごとに並べる（2026-12-11 福井さん「新卒媒体のエビデンスとなるリンクは左側で表示」）。
    //   前は「26卒」などの文字にだけリンクが付いていて、リンクだと気づけなかった。外のサイトから読んだ値なので http(s) のものだけリンクにする
    const list = (g.media || []).map((m) => `<span class="mcc-mn"><em>${esc(m.name)}</em>${esc(m.grad || "掲載あり")}${/^https?:\/\//i.test(m.url || "") ? ` <a class="mcc-evi" href="${esc(m.url)}" target="_blank" rel="noopener" title="${esc(m.name)}の掲載ページを開く（根拠）">根拠を開く</a>` : ""}</span>`).join("");
    return head("ok", `<div><small>新卒媒体に掲載あり（${(g.media || []).length}媒体・${esc(g.basis || "")}）</small>${list}</div>`);
  }
  // マイナビ（新卒）の掲載（2026-11-18 福井さん）。取込時に Web 検索で調べた結果。
  //   「見つからない」は掲載なしと言い切らない（検索で漏れることがある）。調べられなかったときは理由を出す（黙らない）
  function mynaviHtml(m) {
    if (!m) return "";
    const head = (cls, t) => `<div class="mcc-gl-row ${cls}"><b>マイナビ</b><div>${t}</div></div>`;
    if (m.status === "checking") return head("yet", '<span class="mcc-gl-yet">調べています（少しあとで開き直すと出ます）</span>');
    if (m.status === "error") return head("no", `<span class="mcc-gl-yet">調べられませんでした：${esc(m.error || "")}</span>`);
    if (m.status !== "listed") return head("yet", `<span class="mcc-gl-yet" title="マイナビ（新卒）の掲載は見つかりませんでした${m.note ? `（${esc(m.note)}）` : ""}。掲載していないとは限らないので、話せたら聞いてください">掲載は見つからず｜話せたら聞く</span>`);
    const kv = [["掲載年度", (m.years || []).map((y) => `${y}卒`).join("・")], ["採用予定人数", m.plannedHires], ["職種", (m.jobs || []).join("・")], ["勤務地", m.area], ["プレエントリー", m.preEntry], ["業種", m.industry], ["ひとこと", m.note]].filter(([, v]) => v);
    return head("ok", `<div><small>掲載あり${m.checkedAt ? `（${esc(day(m.checkedAt))} に確認）` : ""}${m.url ? ` <a href="${esc(m.url)}" target="_blank" rel="noopener">ページを開く</a>` : ""}</small>${kv.map(([k, v]) => `<span class="mcc-mn"><em>${esc(k)}</em>${esc(v)}</span>`).join("")}</div>`);
  }
  // アポ確率（2026-11-27 オーナー）：毎晩学び直した「次にかけたときにアポになる確率」と、何で上がった・下がったかの上位3つ
  const apoWhy = (L) => (Array.isArray(L.apo_why) ? L.apo_why : []).slice(0, 3).map((w) => `<span class="${w.up ? "up" : "dn"}">${esc(w.label)}「${esc(w.v)}」${w.pt > 0 ? "+" : ""}${esc(w.pt)}pt</span>`).join("");
  // 判断の札（2026-12-07 インターン「アポ確率を見て何を判断すればいいか分からない」）。
  //   同じリストの会社と比べて札を出す。基準はいまのキュー（S.queue）の確率の平均で、平均の2倍以上＝今日優先、半分未満＝後回しでよい。
  //   全体の率は画面に無いので、同じリストの今の並びから平均を出す。比べる会社が5社未満だと偏るので、札は出さない
  function apoListMean() { const ps = (S.queue || []).filter((x) => x.apo_p != null).map((x) => Number(x.apo_p)); return ps.length < 5 ? null : ps.reduce((a, b) => a + b, 0) / ps.length; }
  function apoBadge(L) { if (L.apo_p == null) return ""; const p = Number(L.apo_p); const m = apoListMean();
    const tag = m == null ? "" : p >= 2 * m ? '<span class="mcc-badge" style="background:rgba(29,158,117,.16);color:#0d5b47;font-weight:700">今日優先</span>' : p < m / 2 ? '<span class="mcc-badge" style="background:#eef0f2;color:#6b7280">後回しでよい</span>' : "";
    return `<span class="mcc-badge apo${p >= 0.1 ? " hi" : ""}" title="同じリストの会社と比べた、アポになりやすさ。高い会社から先にかけると、同じ時間でアポが増えます">アポ確率 ${(p * 100).toFixed(p < 0.1 ? 1 : 0)}%</span>${tag}`; }
  // 取り込んだリスト（展示会の出展企業リストなど）から来た会社の印（2026-12-18 福井さん「小賀坂さんが架電画面でマイナビ 12/22東京会場ということを認識できるように」）。
  //   話し始めに「12/22 の東京会場にご出展の件で」と切り出せるよう、会社名のすぐ下の先頭に濃い緑で出す
  function fromListBadges(ls) {
    if (!Array.isArray(ls) || !ls.length) return "";
    const ico = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;margin-right:4px"><rect x="4" y="3" width="16" height="18" rx="3"/><path d="M8 8h8M8 12h8M8 16h5"/></svg>';
    // 2026-12-18 餌取さん「企業名の右側（直すの右側）に【12 22東京会場 出展企業】というタブを」：
    //   会社名を見た瞬間に「出展企業リストから来た会社」と分かるよう、会社名の行（直すの右）に置く。
    //   文字はリストの名前から、先頭の媒体名（マイナビなど）と末尾の「リスト」を外して【】で囲む（例：マイナビ 12/22東京会場 出展企業リスト → 【12/22東京会場 出展企業】）。
    //   外すと空になる名前は、そのまま出す。元の名前は吹き出しに出す
    const short = (n) => { const t = String(n || "").replace(/^\s*(マイナビ|リクナビ|キャリタス|ONE CAREER|ワンキャリア)\s*/i, "").replace(/\s*リスト\s*$/, "").trim(); return t || String(n || ""); };
    return ls.map((x) => `<span class="mcc-badge" style="background:#0d5b47;color:#fff;font-weight:700;font-size:12px;vertical-align:middle;margin-left:6px" title="取り込んだリスト：${esc(x.name)}（このリストから来た会社です）">${ico}【${esc(short(x.name))}】</span>`).join("");
  }
  function hotBadge(h) { const t = window.MCM.hot(h); return `<span class="mcc-badge ${t.cls}">${t.label}</span>`; }
  // BALES の未完了次回アクションのうち最も早い予約（予約日時がなければコメント付き先頭）を返す
  function balesNext(data = {}) {
    const byIdx = new Map();
    for (const [k, v] of Object.entries(data || {})) {
      const m = /^nextActions\.(\d+)\.(.+)$/.exec(k);
      if (!m) continue;
      const i = Number(m[1]);
      if (!byIdx.has(i)) byIdx.set(i, { i });
      byIdx.get(i)[m[2]] = v;
    }
    const open = [...byIdx.values()].filter((x) => String(x.isDone) !== "true");
    if (!open.length) return null;
    const s = (v) => (v == null ? "" : String(v).trim());
    const items = open.sort((a, b) => a.i - b.i).map((x) => {
      const reservedAt = s(x.reservedAt), parsed = reservedAt ? Date.parse(reservedAt) : NaN;
      return {
        reservedAt,
        t: Number.isFinite(parsed) ? parsed : null,
        name: s(x.name) || s(x["actionType.name"]) || s(x.actionTypeName),
        comment: s(x.content) || s(x.comment) || s(x.memo) || s(x.note) || s(x.body) || s(x.text),
        owner: s(x["owner.name"]) || s(x.ownerName) || s(x["user.name"]) || s(x.userName)
      };
    });
    const timed = items.filter((x) => x.t != null).sort((a, b) => a.t - b.t);
    return timed[0] || items.find((x) => x.comment || x.name) || null;
  }
  // 次回は中央のこの1か所だけに出す（2026-11-30 福井さん「次回が3か所に出て、日付も食い違う」）。
  //   自分たちが記録で決めた次回をいちばんに出す。BALES の次回アクションは、そのあとに誰かがもうかけている（＝済んだ・古い）ものは出さない
  //   （BALES 側で「済み」にしないまま残った 10/15 の予定が、11/26 の再架電より先に出ていた）
  // 印を付けられる人だけにボタンを出す：管理者・担当本人（担当が空のときはサーバーが最後にかけた人かを見て断る）
  const canFuHigh = (L) => !!(S.admin || !L.assigned_to || String(L.assigned_to).toLowerCase() === String((S.meta && S.meta.me) || "").toLowerCase());
  function nxSummaryHtml(d) {
    if (!d || d.blind) return "";
    const L = d.lead || {};
    if (L.next_why === "記録した人が決めた時刻" && L.next_at) {
      const late = Date.parse(L.next_at) <= Date.now(), soon = Date.parse(L.next_at) - Date.now() <= 7 * 86400e3;
      return `<div class="mcc-sum-nx${late ? " over" : soon ? " soon" : ""}"><small>次回の追いかけ</small>${esc(fuWhen(L.next_at))}・${esc(fuLeft(L.next_at))}${canFuHigh(L) ? fuHighBtn(L.id, !!L.fu_high_at) : ""}</div>`;
    }
    const lastCall = Math.max(0, ...(d.timeline || []).filter(isCallTl).map((t) => new Date(t.at).getTime()));
    let nx = balesNext(L.data || {});
    if (nx && nx.t != null && nx.t <= lastCall) nx = null;
    const text = nx && (nx.reservedAt || nx.comment)
      ? [nx.reservedAt ? tm(nx.reservedAt) : "", nx.name, nx.comment].filter(Boolean).join("　")
      : (L.next_why && L.next_why !== "記録した人が決めた時刻" && L.next_why !== "BALES で入れていた次のコールの予定" ? L.next_why : "");
    return text ? `<div class="mcc-sum-nx"><small>次回</small>${esc(text)}</div>` : "";
  }
  // 左の列で同じ値が2か所に出ないようにする（2026-12-07 現場の声「情報の被りがある。重複をはじく」）。
  //   先に目に入る上のほうを残し、下のほうを出さない。空白・全角半角・「株式会社」などの違いはそろえてから比べ、値が違うときは両方残す。
  //   たたんだ欄（会社の項目・BALES）の中にしかない値は消さない（上に同じ値が無ければ残る）
  const dupNz = window.MCM.textKey;   // 言葉を比べる形は public/mcmodel.js の1か所
  const dupSame = (a, b) => { const x = dupNz(a), y = dupNz(b); return !!x && x === y; };
  // 長い文（失注理由など）は、片方がもう片方をそっくり含むときも同じとみなす（短い値では誤ってはじかないよう8文字以上だけ）
  const dupText = (a, b) => { const x = dupNz(a), y = dupNz(b); return !!x && !!y && (x === y || (Math.min(x.length, y.length) >= 8 && (x.includes(y) || y.includes(x)))); };
  // 数（従業員数・人数）は「1,200名」と「1200人」を同じとみなす。数が複数あるときは全部そろったときだけ
  const dupNum = (a, b) => { const f = (v) => (String(v == null ? "" : v).normalize("NFKC").replace(/,/g, "").match(/\d+(\.\d+)?/g) || []).join("-"); const x = f(a), y = f(b); return !!x && x === y; };
  // 上に出している値を集める（glance の SF 行・過去の商談の失注理由・企業調査・マイナビ・採用ニーズの数字）
  function leftUpper(d) {
    const g = d.glance || {}; const sfv = []; for (const x of [g.need, g.when]) if (x && Array.isArray(x.sf)) for (const [k, v] of x.sf) sfv.push([k, v]);
    const opps = (d.sf && Array.isArray(d.sf.opps) ? d.sf.opps : []).filter((o) => o.date || o.stage).slice(0, 3);
    const r = d.lead.research && d.lead.research.status !== "error" ? d.lead.research : null;
    const m = d.mynavi && d.mynavi.status === "listed" ? d.mynavi : null;
    return { sfv, lost: opps.map((o) => o.lost).filter(Boolean), r, m };
  }
  // 関係のある会社（親会社・子会社・本社・支店・グループ。段階2の会社の番号から。2026-12-14 福井さん）。
  //   会社名のすぐ下に、押すとその会社へ移れる小さなボタンを並べる。サーバーは移れる会社（MOCHICALL にリードがある会社）だけを返す。無ければ何も出さない
  //   「電話が同じ」（会社名に共通点が無いので別の会社にした相手。2026-12-14 オーナー決定）は、親子・支店と取り違えないよう、
  //   電話の印つきの見出しで分けて並べ、ボタンに関係の札を付けない（同じ受付にかかる会社、という意味だけを見せる）
  function relHtml(d) {
    const r = d && d.rel; if (!r) return "";
    const fam = Array.isArray(r.items) ? r.items : [], ph = Array.isArray(r.phone) ? r.phone : [];
    if (!fam.length && !ph.length) return "";
    const go = (x, tag, title) => `<button type="button" class="mcc-btn mcc-rel-go" data-rel="${+x.lead_id}" data-rel-name="${esc(x.company)}" title="${esc(title)}">${tag}<b>${esc(x.company)}</b>${ICO.next}</button>`;
    const more = (n) => (n ? `<span class="mcc-rel-more">ほか ${+n}社</span>` : "");
    const a = fam.length ? `<span class="mcc-rel-h">関係のある会社</span>${fam.map((x) => go(x, `<small>${esc(x.label)}</small>`, `${x.label}：${x.company} に移る`)).join("")}${more(r.more)}` : "";
    const b = ph.length ? `<span class="mcc-rel-h mcc-rel-ph">${ICO.phone}電話が同じ</span>${ph.map((x) => go(x, "", `電話番号が同じ別の会社：${x.company} に移る`)).join("")}${more(r.phoneMore)}` : "";
    return `<div class="mcc-rel">${a}${b}</div>`;
  }
  // 持ち主を決めきれない番号（2社以上がこの番号で登録されている）：発信したあと、会社名のすぐ下で、つながった先の会社を1タップで決める（2026-12-24 オーナー）。
  //   決めると、その番号は1社のものとして残り、次からは聞かない。押さなくても、記録も次の会社へも今までどおり進める。
  //   中央（結果・日程）に出すと通話中に押す物が動くので、左の会社名の下に置く。発信する前は出さない
  function drawOwner() {
    const box = $("mccOwner"), d = S.d, f = S.f; if (!box || !d || !f) return;
    const ph = digits(f.phone || (d.phones[0] && d.phones[0].number));
    //   もう決めた番号は、会社を開き直したときも（発信する前でも）出す：次の会社へ進んだあとで押し間違いに気づいても、かけ直さずに戻せるように
    const pre = phase() === "pre", o = (d.phoneOpen || []).find((x) => digits(x.phone) === ph && (x.done || !pre)) || (pre ? (d.phoneOpen || []).find((x) => x.done) : null);
    if (!o) { box.innerHTML = ""; return; }
    const id = d.lead.id, MAX = 4, items = o.all || o.items.length <= MAX + 1 ? o.items : o.items.slice(0, MAX);
    const same = (x) => o.items.some((y) => y !== x && y.name === x.name);   // 同じ社名が2つあるときだけ、県を添えて見分ける
    box.innerHTML = o.done ? `<div class="mcc-telown" role="status"><span class="mcc-telown-ok"><b>${esc(o.done)}</b>の番号にしました</span><button type="button" class="mcc-chip" data-ownundo>元に戻す</button></div>`
      : `<div class="mcc-telown" role="group" aria-label="つながった先の会社"><span class="mcc-telown-q">つながった先は？</span>${items.map((x) => `<button type="button" class="mcc-chip" data-own="${esc(x.corp)}" title="この番号を「${esc(x.name)}」の番号として残す" ${o.busy ? "disabled" : ""} aria-pressed="${o.busy === x.corp}"><b>${esc(x.name)}</b>${same(x) && x.pref ? `<small>${esc(x.pref)}</small>` : ""}</button>`).join("")}${items.length < o.items.length ? `<button type="button" class="mcc-chip" data-ownall>ほか ${o.items.length - items.length}社</button>` : ""}</div>`;
    const send = async (body, ok) => {
      const again = () => { if (S.d && S.d.lead.id === id) drawOwner(); };
      try { const r = await post(`/api/mccall/leads/${id}/phone-owner`, { tel: o.tel, inbound: isInbound(id) ? S.inbound.id : null, callbackId: f.callbackId, ...body }); S.cache.delete(id); ok(r); }
      catch (e) { toast(`番号の会社を残せませんでした：${e.message}`); }
      o.busy = ""; again();
    };
    box.querySelectorAll("[data-own]").forEach((b) => b.addEventListener("click", () => { if (o.busy) return; o.busy = b.dataset.own; drawOwner(); send({ corp: b.dataset.own }, (r) => { o.done = r.name; }); }));
    const un = box.querySelector("[data-ownundo]"); if (un) un.addEventListener("click", () => { un.disabled = true; send({ undo: true }, () => { o.done = ""; if (phase() === "pre") toast("元に戻しました。次にかけたときに、もう一度選べます"); }); });
    const all = box.querySelector("[data-ownall]"); if (all) all.addEventListener("click", () => { o.all = true; drawOwner(); });
  }
  function drawLeft() {
    const d = S.d; if (!d) return; const L = d.lead; const g = L.gate || {};
    const sf = d.sf && d.sf.lead ? d.sf.lead : null; const sum = d.sf && d.sf.sum;
    const up = leftUpper(d); const T0 = S.lst && S.lst.leadId === L.id ? S.lst : null;
    // SF の ID（006…・005… の英数字の並び）は人が読めないので出さない（2026-11-30 福井さん「失注商談の所有者が 0052r… と出る」）
    const isSfId = (v) => /^[0-9a-zA-Z]{15}([0-9a-zA-Z]{3})?$/.test(String(v).trim()) && /\d/.test(v) && /[a-zA-Z]/.test(v);
    const sfRows = sf ? Object.entries(sf).filter(([k, v]) => v && !isSfId(v) && !["id", "name", "company", "created", "converted"].includes(k) && /status|owner|失注|課題|検討|更新|利用|現状/i.test(k))
      // 上の「リードの状況」の選び欄と同じ値の「リードの状態」、上のヒアリング情報・過去の商談と同じ文は出さない
      .filter(([k, v]) => !(k === "status" && T0 && !T0.err && T0.options.length && (dupSame(v, T0.current) || (T0.options.find((o) => o.value === T0.current) || {}).label === v)))
      .filter(([, v]) => !up.sfv.some(([, u]) => dupText(v, u)) && !up.lost.some((u) => dupText(v, u)))
      .slice(0, 8) : [];
    const kv = (o) => o.length ? `<dl class="mcc-kv">${o.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : "";
    const nk = { status: "リードの状態", owner: "SF の所有者" };
    // 次回アクションは中央の「次回」だけに出す（左にも出すと、古い予定と新しい予定が並んで迷う）
    const data = L.data || {};
    const lastCmt = !d.blind ? (data.lastActivityComment || data.lastCalledComment || "") : "";
    // 営業時間：架電で聞いた値が先。無ければ Google・公式サイトで分かった値（サーバーが1つにまとめる。server/mchours.js）
    const hr = d.hours || {}; const bizTx = g.biz || hr.text || "";
    // BALES の最終架電結果（担当者接触：お断り など）と、その日時を先頭に出す（2026-11-30 困ったボタン「ベイルズで断られたのかどうかがわかりづらい」。
    //   前は活動の種類「電話」しか出ていなかった）。履歴を伏せるリストでは出さない
    //   BALES のリードは上の札（balesBadge）に最終架電結果と日付が出るので、欄の中には重ねて出さない（2026-12-06 オーナー決定「左の BALES の欄もたたむ」）
    const onBadge = L.src === "bales";
    const bales = [["最終架電結果", !d.blind && !onBadge ? data.callResult : ""], ["最終架電", !d.blind && !onBadge && data.lastCalledAt ? tm(data.lastCalledAt) : ""],
      ["最終活動", data.lastActivityAt ? tm(data.lastActivityAt) : ""], ["活動の種類", data.lastActivityTypeText], ["最終コメント", lastCmt], ["DOC のリスト", data.list_name], ["DOC の担当", data.assigned_to], ["業種", data.industry]].filter(([, v]) => v)
      // 業種は上の会社の項目・マイナビと同じ値なら出さない。BALES の所有者（operatorName）は出さない（2026-12-22 福井さん「BALES 所有者の表記を一切しない」）
      .filter(([k, v]) => !(k === "業種" && ((up.m && dupSame(v, up.m.industry)) || ((d.facts && d.facts.items) || []).some((x) => x.k === "gyoshu" && dupSame(v, x.v)))));
    // 電話番号は1本だけなら中央の発信ボタンと同じなので出さない（使えない番号のときは、それが分かるよう出す）。
    //   受付で聞けたこと（担当者名・いる時間・直通）は、担当者名の行にまとめる（下に同じ名前をもう一度出して1段使っていた。2026-11-23 福井さん「左と真ん中のスクロールをなくしたい」）
    $("mccLeft").innerHTML = `
      <p class="mcc-co">${esc(L.company || "会社名なし")} <button class="mcc-btn mcc-edit" id="mccEdit" title="会社・担当者・電話・メールを直す">${ICO.edit}直す</button>${fromListBadges(d.fromLists)}</p>
      ${relHtml(d)}
      <div id="mccOwner"></div>
      <div class="mcc-person">${esc(g.name || L.person || "担当者名不明")}${g.name && L.person && g.name !== L.person ? `<small style="color:var(--c-muted);font-weight:600">（リストでは ${esc(L.person)}）</small>` : ""}</div>
      ${impLineHtml(d)}
      ${g.hours || g.direct || bizTx ? `<div class="mcc-gatei">${g.hours ? `<span>いる時間 <b>${esc(g.hours)}</b></span>` : ""}${g.direct ? `<span>直通・内線 <b>${esc(g.direct)}</b></span>` : ""}${bizTx ? `<span title="${esc(g.biz ? "架電で聞いた・自動音声で分かった" : hr.src || "")}">営業時間 <b>${esc(bizTx)}</b>${!g.biz && hr.by ? `<small>（${hr.by === "places" ? "Google" : "公式サイト"}）</small>` : ""}</span>` : ""}</div>` : ""}
      <div class="mcc-badges">${hotBadge(L.hot)}${L.cross_from ? `<span class="mcc-badge doc">${esc(L.cross_from)} から（部署をまたぐ）</span>` : ""}${d.ban ? '<span class="mcc-badge danger">アプローチ禁止</span>' : ""}${balesBadge(d, data)}${sum && sum.n ? `<span class="mcc-badge sf">SF の商談 ${sum.n}件${sum.won ? "・受注あり" : sum.lost ? "・失注あり" : ""}${sum.lastDate ? `（最新 ${esc(day(sum.lastDate))}）` : ""}</span>` : ""}</div>
      ${pastOppsHtml(d)}
      ${neoenHtml(d)}
      ${freqHtml(d)}
      ${statusHtml()}
      ${researchHtml(L)}
      ${reviewsHtml(d)}
      ${contactsHtml(L.info, d, g.name || L.person)}
      ${glanceHtml(d)}
      ${factsHtml(d.facts, up)}
      ${d.phones.length > 1 || (d.phones[0] && d.phones[0].invalid) ? `<h3>電話番号（押すと発信）</h3>
      ${d.phones.map((p, i) => `<a class="mcc-phone ${p.invalid ? "bad" : ""} ${digits(p.number) === digits(S.f && S.f.phone) ? "cur" : ""}" href="${callHref(p.number)}" data-ph="${esc(p.number)}">
        ${i === 0 ? '<span class="mcc-key" aria-hidden="true">C</span>' : ""}<span class="n"><b>${esc(p.number)}</b><small>${esc(p.label)}${p.lastAt ? `・前回 ${esc(p.last)} ${esc(p.lastAt)}` : ""}</small></span>
        <span class="rate">${p.invalid ? "使えない番号" : p.n ? `${p.n}回中 ${p.reached}回つながった` : "まだかけていない"}</span></a>`).join("")}` : ""}
      ${sfRows.length ? `<details class="mcc-facts" id="mccSfBox" ${ls.get("mcc_sf_open") === "1" ? "open" : ""}><summary><b>SF のリード</b><small>${sfRows.length} 項目</small></summary>${kv(sfRows.map(([k, v]) => [nk[k] || k, v]))}</details>` : ""}
      ${L.src === "csv" ? (Object.keys(data).length ? `<details class="mcc-more"><summary>CSV の列（取り込んだままの中身）</summary>${kv(Object.entries(data).slice(0, 30))}</details>` : "") : bales.length ? balesBox(L.src === "doc" ? "DOC のリスト" : "Bales", bales.length, kv(bales)) : ""}`;
    drawOwner();
    $("mccLeft").querySelectorAll("[data-ph]").forEach((a) => a.addEventListener("click", () => { S.f.phone = a.dataset.ph; if (!S.f.dialed) S.f.cm = cm("mark", false); S.f.dialed = true; S.f.dialAt = S.f.dialAt || Date.now(); cm("dialed"); zoomWatch(); loadSlots(); setTimeout(() => { drawLeft(); drawCenter(); drawTalk(); drawWork(); }, 0); }));
    $("mccEdit").addEventListener("click", editDialog);
    { const he = $("mccHearEdit"); if (he) he.addEventListener("click", hearEditDialog); }
    $("mccLeft").querySelectorAll("[data-rel]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); if (S.findGo) S.findGo(b.dataset.relName, +b.dataset.rel); }));
    const st = $("mccLst"); if (st) st.addEventListener("change", () => changeStatus(st.value));
    const sn = $("mccSfNew"); if (sn) sn.addEventListener("click", sfNewDialog);
    const fc = $("mccFacts"); if (fc) fc.addEventListener("toggle", () => ls.set("mcc_facts_open", fc.open ? "1" : "0"));
    const bc = $("mccBalesBox"); if (bc) bc.addEventListener("toggle", () => ls.set("mcc_bales_open", bc.open ? "1" : "0"));
    // SF のリードの欄も、会社の項目・BALES と同じく開いた・閉じたを覚える（2026-12-07 依頼：SF のリードをたためるように）
    const sb = $("mccSfBox"); if (sb) sb.addEventListener("toggle", () => ls.set("mcc_sf_open", sb.open ? "1" : "0"));
    const rb = $("mccRvBox"); if (rb) rb.addEventListener("toggle", () => ls.set("mcc_rv_open", rb.open ? "1" : "0"));
    const nb = $("mccNeoBox"); if (nb) nb.addEventListener("toggle", () => ls.set("mcc_neo_open", nb.open ? "1" : "0"));
    // 口コミのテーマの札：そのテーマの口コミだけを開く・閉じる（描き直さずにその場で）
    if (rb) rb.querySelectorAll("[data-rvt]").forEach((b) => b.addEventListener("click", () => {
      const l = rb.querySelector(`[data-rvl="${b.dataset.rvt}"]`); if (!l) return;
      l.hidden = !l.hidden; b.setAttribute("aria-expanded", l.hidden ? "false" : "true");
    }));
    clampMore($("mccLeft"));   // 過去の商談の長い失注理由に「…全文を読む」を付ける
  }
  // 長いメモを読みやすくする（2026-12-15 福井さん「改行が無くて読みにくい」）。
  //   SF や BALES のメモは1行に詰めて書かれていることが多いので、表示するときだけ区切りで改行する（元の記録は変えない）。
  //   区切るのは、文の終わりの「。」、見出しの記号（【 ■ ● ※ ① など）の前、空白のあとの「・」「1.」（箇条書き）、2つ以上続く空白。
  //   「福井・田中」のような名前の中の「・」は、前に空白が無いので区切らない
  function readable(s) {
    let x = String(s || "").replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "");
    x = x.replace(/[ 　]{2,}/g, "\n");
    x = x.replace(/。(?![」』）)。\n]|$)/g, "。\n");
    x = x.replace(/([^\n])[ 　]*(?=[【■□●◆◇★☆▼▽※]|[①-⑳])/g, "$1\n");
    x = x.replace(/([^\n])[ 　]+(?=(?:・|\d{1,2}[.)．）])\s*\S)/g, "$1\n");
    return x.replace(/\n{3,}/g, "\n\n").trim();
  }
  // 決まった行数で切った長い文に「…全文を読む」を付ける（2026-12-15 福井さん「文字数がオーバーしているものを…で全文読めるように」）。
  //   data-clamp を付けた要素のうち、実際にはみ出しているものだけに付ける（短い文に付けて迷わせない）。
  //   画面に出ていない（高さが0の）ときは、文字数と行数で見積もる。文そのものを押しても開く・たたむ（文字を選んでいるときは動かさない）
  function clampMore(root) {
    if (!root) return;
    requestAnimationFrame(() => root.querySelectorAll("[data-clamp]:not([data-more])").forEach((el) => {
      const tx = el.textContent || "", lines = Number(el.dataset.clamp) || 6;
      const over = el.clientHeight ? el.scrollHeight > el.clientHeight + 2 : tx.length > lines * 22 || tx.split("\n").length > lines;
      if (!over) return;
      el.dataset.more = "1"; el.classList.add("long"); el.title = "押すと全部読めます（もう一度押すとたたみます）";
      const b = document.createElement("button"); b.type = "button"; b.className = "mcc-tmore"; b.textContent = "…全文を読む";
      const tg = () => { const o = el.classList.toggle("open"); b.textContent = o ? "たたむ" : "…全文を読む"; };
      el.addEventListener("click", () => { if (!String(window.getSelection?.() || "")) tg(); });
      b.addEventListener("click", (e) => { e.stopPropagation(); tg(); });
      el.after(b);
    }));
  }
  // 口コミ（2026-12-14 福井さん「テレアポ画面に口コミ表示を追加」）。OpenWork・転職会議・就活会議・Indeed の口コミの要点を、会社×職種で出す。
  //   会社を開いたあとに別に読む（1社の中身の読み込みを重くしない）。口コミが無い会社では何も出さない（左の列を伸ばさない）。
  //   たたんで出し、開いた・閉じたは覚える（会社の項目・BALES と同じ）。この会社の募集職種と同じ職種の口コミを先に並べる
  async function loadReviews(id) {
    try {
      const j = await api(`/api/mccall/leads/${id}/reviews`);
      if (S.d && S.d.lead.id === id) { S.rv = { leadId: id, ...j }; if ((j.items || []).length || Object.keys(j.sources || {}).length) drawLeft(); }
    } catch { S.rv = { leadId: id, items: [] }; }   // 読めなくても架電は止めない（口コミは参考の情報）
  }
  function reviewsHtml(d) {
    const R = S.rv && S.rv.leadId === d.lead.id ? S.rv : null;
    const items = R && Array.isArray(R.items) ? R.items : [];
    const srcs = R ? Object.values(R.sources || {}).filter((s) => s.score != null || s.count) : [];
    if (!items.length && !srcs.length) return "";
    const hits = items.filter((x) => x.match).length;
    const http = (u) => /^https?:\/\//i.test(String(u || ""));
    // サイトの総合評価：文言そのものをサイトの会社ページへのリンクにする（「出典」とは書かない。2026-12-07 現場の声）
    const head = srcs.map((s) => { const t = `${esc(s.name)}${s.score != null ? ` ${(+s.score).toFixed(1)}` : ""}${s.count ? `（${+s.count}件）` : ""}`; return http(s.url) ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${t}</a>` : `<span>${t}</span>`; }).join("");
    const one = (x) => `<li class="${x.match ? "hit" : ""}"><div class="mcc-rv-h"><span class="mcc-rv-s">${esc(x.srcName || x.source)}</span>${x.role ? `<b title="${esc(x.role_cat || "")}">${esc(x.role)}</b>` : ""}${x.rating != null ? `<span class="mcc-rv-r" title="この口コミの評価（5段階）">評価 ${(+x.rating).toFixed(1)}</span>` : ""}<small>${esc([x.topic, x.posted, x.kind === "student" ? "学生の選考" : ""].filter(Boolean).join("・"))}</small></div>
      ${http(x.url) ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.gist)}</a>` : esc(x.gist)}</li>`;
    const li = items.map(one).join("");
    // 要点（2026-12-15 福井さん「口コミがめちゃくちゃ見にくい。テレアポで活用できそうなものに絞り、一目でわかるようにまとめて表示」）。
    //   テーマ（サーバーの digestReviews）ごとに代表の1件だけを1〜2行で並べる。採用の困りごと（赤みの札）が先。
    //   札を押すと、そのテーマの口コミだけをその場で開く。全部の口コミは下の「すべての口コミ」にたたんでおく
    const dg = R && R.digest && Array.isArray(R.digest.themes) ? R.digest : null;
    const byId = new Map(items.map((x) => [x.id, x]));
    //   同じ口コミが2つのテーマの代表になったとき（その口コミしか無いとき）は、1行に札を2つ並べる（同じ文を2行出さない）
    const rows = [];
    if (dg) for (const t of dg.themes) { const id = t.pick != null ? t.pick : t.ids[0]; if (!byId.has(id)) continue;
      const r = rows.find((x) => x.id === id); if (r) r.ts.push(t); else rows.push({ id, ts: [t] }); }
    const dig = rows.map(({ id, ts }) => { const top = byId.get(id);
      const g = http(top.url) ? `<a class="mcc-rv-g" href="${esc(top.url)}" target="_blank" rel="noopener" title="${esc(`${top.srcName || ""}${top.role ? `・${top.role}` : ""}：${top.gist}`)}">${esc(top.gist)}</a>` : `<span class="mcc-rv-g">${esc(top.gist)}</span>`;
      const chips = ts.map((t) => `<button type="button" class="mcc-rv-t ${esc(t.kind)}" data-rvt="${esc(t.k)}" title="${t.n > 1 ? `このテーマの口コミ ${+t.n}件を開く` : "このテーマの口コミは1件です"}">${esc(t.label)}<b>${+t.n}</b></button>`).join("");
      const lists = ts.filter((t) => t.n > 1).map((t) => `<ul class="mcc-rv-list" data-rvl="${esc(t.k)}" hidden>${t.ids.map((i) => byId.get(i)).filter(Boolean).map(one).join("")}</ul>`).join("");
      return `<li><span class="mcc-rv-ts">${chips}</span>${g}${lists}</li>`; }).join("");
    const scores = srcs.filter((s) => s.score != null).map((s) => `${esc(s.name)} ${(+s.score).toFixed(1)}`).join("・");
    const sum = items.length ? (dg ? `要点 ${+dg.used}件／全${items.length}件` : `${items.length}件${hits ? `・募集職種と同じ ${hits}件` : ""}`) : "総合評価だけ";
    const all = li ? (dig ? `<details class="mcc-rv-all"><summary>すべての口コミ ${items.length}件${hits ? `（募集職種と同じ ${hits}件が先）` : ""}</summary>${head ? `<div class="mcc-rv-src">${head}</div>` : ""}<ul class="mcc-rv-list">${li}</ul></details>`
      : `${head ? `<div class="mcc-rv-src">${head}</div>` : ""}<ul class="mcc-rv-list">${li}</ul>`) : (head ? `<div class="mcc-rv-src">${head}</div>` : "");
    // 開いた・閉じたは覚える。要点にしてから短くなったので、はじめは開いて出す
    return `<details class="mcc-facts mcc-rv" id="mccRvBox" ${ls.get("mcc_rv_open") !== "0" ? "open" : ""}><summary><b>口コミ</b><small title="口コミサイトの要点です。元の文は、要点を押すとサイトで読めます">${sum}</small>${scores ? `<span class="mcc-rv-sc" title="サイトの総合評価（5段階）">${scores}</span>` : ""}</summary>
      ${dg && dg.hook ? `<p class="mcc-rv-hook">${esc(dg.hook)}</p>` : ""}${dig ? `<ul class="mcc-rv-dig">${dig}</ul>` : ""}${all}</details>`;
  }
  // ネオキャリアとの接点（NEOEN。2026-12-21 福井さん「架電画面に NEOEN の弊社接触情報を表示」）。
  //   kincall のかけるの会社情報と同じ中身（全社で何回・どの事業部が・いつ会ったか、先方のだれと、社内のだれに聞けるか、取引履歴）を、口コミと同じたたむ欄で出す。
  //   会社を開いたあとに別に読む（1社の中身の読み込みを重くしない）。まだ読めていない会社は、NEOEN を開いている Chrome が読みにいくので、15秒おきに6回まで見直す
  async function loadNeoen(id, again = 0) {
    try {
      const j = await api(`/api/mccall/leads/${id}/neoen`);
      if (!S.d || S.d.lead.id !== id) return;
      S.neo = { leadId: id, item: j.item || null, queued: !!j.queued }; drawLeft();
      if (!j.item && j.queued && again < 6) setTimeout(() => { if (S.d && S.d.lead.id === id) loadNeoen(id, again + 1); }, 15000);
    } catch { if (S.d && S.d.lead.id === id) S.neo = { leadId: id, item: null }; }   // 読めなくても架電は止めない（接点は参考の情報）
  }
  function neoenHtml(d) {
    const N = S.neo && S.neo.leadId === d.lead.id ? S.neo : null;
    if (!N || (!N.item && !N.queued)) return "";
    const it = N.item;
    const box = (sub, body, open) => `<details class="mcc-facts mcc-neo" id="mccNeoBox" ${open ? "open" : ""}><summary><svg class="mcc-neo-i" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="9" r="3"/><circle cx="16" cy="9" r="3"/><path d="M3 19c.8-3 2.8-4.5 5-4.5s4.2 1.5 5 4.5M11 19c.8-3 2.8-4.5 5-4.5s4.2 1.5 5 4.5"/></svg><b>ネオキャリアとの接点</b><small title="NEOEN（全社の接点ナビ）から読んだ、ネオキャリアの各事業部とこの会社の接点です">${sub}</small></summary>${body}</details>`;
    if (!it) return box("NEOEN から読み込み待ち", `<div class="mcc-neo-note">NEOEN を開いている Chrome が読みにいきます。少しすると出ます。</div>`, false);
    const at = it.fetchedAt ? `${esc(String(it.fetchedAt).slice(5, 10).replace("-", "/"))} 時点` : "";
    const tags = (xs, cls = "") => `<div class="mcc-neo-tags">${xs.map((x) => `<span class="${cls}"${x.t ? ` title="${esc(x.t)}"` : ""}>${esc(x.v)}</span>`).join("")}</div>`;
    const dealHtml = (it.deals || []).length ? `<div class="mcc-neo-l">取引履歴</div>${tags(it.deals.map((v) => ({ v })), "deal")}` : "";
    if (it.status === "none") return box(`接点なし${at ? `・${at}` : ""}`, `<div class="mcc-neo-note">NEOEN にこの会社との接点はありません。</div>${dealHtml}`, !!dealHtml && ls.get("mcc_neo_open") !== "0");
    if (it.status === "many") return box("似た名前の会社あり", `<div class="mcc-neo-note">NEOEN に似た名前の会社が ${(it.cands || []).length}社 あり、決めきれませんでした。</div>${(it.cands || []).map((c) => `<div class="mcc-neo-p"><b>${esc(c.name)}</b><span>${esc([c.total != null ? `${c.total}回` : "", c.last ? `最終 ${c.last}` : ""].filter(Boolean).join("・"))}</span></div>`).join("")}`, ls.get("mcc_neo_open") !== "0");
    const stat = (l, v) => `<div class="mcc-neo-s"><span>${l}</span><b>${esc(v == null || v === "" ? "—" : String(v))}</b></div>`;
    const row = (name, sub) => `<div class="mcc-neo-p"><b>${esc(name)}</b><span>${esc(sub)}</span></div>`;
    const sum = [it.total != null ? `${it.total}回` : "", it.last ? `最終 ${it.last}` : "", it.rank ? `優先度 ${it.rank}` : ""].filter(Boolean).join("・") || at;
    const body =
      `<div class="mcc-neo-stats">${stat("接点", it.total != null ? `${it.total}回` : "")}${stat("事業部", it.units)}${stat("最後に会った日", it.last)}</div>` +
      (it.rank ? `<div class="mcc-neo-sub">優先度 <b>${esc(it.rank)}</b>${it.rankText ? `（${esc(it.rankText)}）` : ""}</div>` : "") +
      ((it.first || it.industry) ? `<div class="mcc-neo-sub">${esc([it.first ? `初めて会った日 ${it.first}` : "", it.industry].filter(Boolean).join("・"))}</div>` : "") +
      ((it.contacts || []).length ? `<div class="mcc-neo-l">先方で会っていた人</div>${it.contacts.map((c) => row(c.name, [c.guess ? "件名からの推定" : c.n ? `${c.n}回` : "", c.last ? `最終 ${c.last}` : ""].filter(Boolean).join("・"))).join("")}` : "") +
      ((it.unitTags || []).length ? `<div class="mcc-neo-l">会っている事業部</div>${tags([...it.unitTags.map((u) => ({ v: `${u.k}${u.n ? ` ${u.n}回` : ""}`, t: u.full })), ...(it.unitMore ? [{ v: `+${it.unitMore}` }] : [])])}` : "") +
      ((it.people || []).length ? `<div class="mcc-neo-l">社内で聞ける人</div>${it.people.map((x) => row(x.name, x.top ? "一番よく会っている人" : [x.unit, `${x.n}回`, x.last ? `最終 ${x.last}` : ""].filter(Boolean).join("・"))).join("")}` : "") +
      ((it.history || []).length ? `<div class="mcc-neo-l">最近の接点</div>${it.history.map((h) => row(h.date, [h.unit, h.name].filter(Boolean).join("・"))).join("")}` : "") +
      dealHtml + (at ? `<div class="mcc-neo-at">NEOEN・${at}</div>` : "");
    // 開いた・閉じたは覚える。接点がある会社は話のきっかけになるので、はじめは開いて出す
    return box(esc(sum), body, ls.get("mcc_neo_open") !== "0");
  }
  // BALES（DOC）の欄もたたんで出す（2026-12-06 オーナー決定。電話番号が複数ある会社・BALES の項目が多い会社で左の列がはみ出していたため）。
  //   会社の項目と同じ形：閉じた状態で出し、押すと開く。開いた・閉じたは覚えておく
  function balesBox(title, n, body) {
    return `<details class="mcc-facts" id="mccBalesBox" ${ls.get("mcc_bales_open") === "1" ? "open" : ""}><summary><b>${esc(title)}</b><small>${n} 項目</small></summary>${body}</details>`;
  }
  // BALES の最終架電結果の札（2026-11-30 困ったボタン「ベイルズで断られたのかどうかがわかりづらい」）。
  //   断り・受付ブロック・使われていない番号は赤、アポ獲得は緑、そのほか（不在など）は灰色。履歴を伏せるリストでは出さない
  function balesBadge(d, data) {
    const r = String((data && data.callResult) || "").trim();
    if (!r || d.blind || d.lead.src !== "bales") return "";
    const cls = /お断り|ニーズなし|受付ブロック|現在使われていない/.test(r) ? "danger" : /アポ獲得/.test(r) ? "apo" : "";
    const at = data.lastCalledAt ? `（${day(data.lastCalledAt)}）` : "";
    return `<span class="mcc-badge ${cls}" title="BALES の最終架電結果">BALES：${esc(r.replace(/^担当者接触[:：]\s*/, ""))}${esc(at)}</span>`;
  }
  // 過去の商談（2026-11-30 困ったボタン「今年の6月や9月にアポを取った企業が出る」→ 福井さん「過去失注は出したまま、失注理由を見やすい画面に」）。
  //   過去失注の会社は、失注から半年以内ほど前に並ぶ（アポ確率が高い）ので、かける人が「アポ済みなのになぜ？」と迷わないよう、
  //   いつアポを取り・いつ・なぜ失注したかを左の上にまとめて出す。新しい商談から3件まで
  function pastOppsHtml(d) {
    const os = (d.sf && Array.isArray(d.sf.opps) ? d.sf.opps : []).filter((o) => o.date || o.stage).slice(0, 3);
    if (!os.length) return "";
    const isId = (v) => /^[0-9a-zA-Z]{15}([0-9a-zA-Z]{3})?$/.test(String(v).trim()) && /\d/.test(v) && /[a-zA-Z]/.test(v);
    const rows = os.map((o) => {
      const lost = /失注/.test(o.stage), won = /受注/.test(o.stage) || /^0[6-8]/.test(o.stage);
      const st = o.stage.replace(/^\d+[:：]\s*/, "");
      const end = lost ? `失注${o.close ? ` ${esc(day(o.close))}` : ""}` : won ? `受注${o.close ? ` ${esc(day(o.close))}` : ""}` : esc(st || "進行中");
      return `<div class="mcc-opp ${lost ? "lost" : won ? "won" : ""}">
        <div class="mcc-opp-h"><span>商談 ${o.date ? esc(day(o.date)) : "日付不明"}</span><b>→ ${end}</b>${o.owner && !isId(o.owner) ? `<small title="この商談を担当していた人（SF の商談の所有者）">当時の担当 ${esc(o.owner)}${o.biz ? `<span class="mcc-biz ${o.biz === "DOC" ? "doc" : "mo"}" title="${o.biz === "DOC" ? "DOC 事業部の商談（所有者のメンバー管理の事業）" : "MO 事業部の商談（所有者のメンバー管理の事業）"}">${o.biz === "DOC" ? "DOC事業部" : "MO事業部"}</span>` : ""}</small>` : lost ? "<small>当時の担当 SF に書かれていません</small>" : ""}</div>
        ${(() => {
          // そのとき打ち合わせした先方（企業側）の担当者。SF の商談の「取引先責任者の役割」（主の担当者が先頭）。失注なのに無いときは、聞き直せるよう空だと分かる形で出す
          const cs = Array.isArray(o.contacts) ? o.contacts : [];
          if (cs.length) return `<div class="mcc-opp-c" title="この商談で打ち合わせした先方の担当者（SF の商談の取引先責任者の役割）"><small>先方の担当者</small>${cs.map((c) => `${esc(c.name)}${c.title ? `<span class="mcc-opp-t">${esc(c.title)}</span>` : ""}`).join("、")}</div>`;
          return lost ? '<div class="mcc-opp-c none"><small>先方の担当者</small>SF に書かれていません</div>' : "";
        })()}
        ${o.lost ? `<div class="mcc-gl-lost"><small>失注理由</small>${esc(o.lost)}</div>` : lost ? '<div class="mcc-gl-lost"><small>失注理由</small>SF に書かれていません</div>' : ""}
        ${o.detail ? `<p class="mcc-opp-d" data-clamp="3">${esc(readable(o.detail))}</p>` : ""}</div>`;
    }).join("");
    const lostN = os.filter((o) => /失注/.test(o.stage)).length;
    return `<div class="mcc-opps"><h3>過去の商談${lostN ? `<small>過去失注：前の失注理由をふまえて話す</small>` : ""}</h3>${rows}</div>`;
  }
  // 架電回数と架電頻度（2026-11-26 福井さん「架電時に架電回数と架電頻度が一目でわかるように」）。
  //   かけすぎ（同じ日に何度も）・空きすぎ（久しぶり）を、発信する前に気づけるようにする。
  //   回数・間隔は「これまで」の時系列から架電だけを拾って数える（MOCHICALL・BALES・DOC・Zoom・SF の架電。メール・資料送付・商談は数えない）。
  //   通算は、リードに数えてある回数（BALES から持ってきた回数を含む）のほうが多ければそちらを出す。伏せたリストは本人の分だけ（時系列も本人の分だけなので、そろう）
  const NOT_CALL_KB = /^(資料送付|ヒアリングのメール|問い合わせフォーム)/;
  const NOT_CALL_BALES = /メール|mail|配信|B2BMA|Integration|次回アクション|商談|予定|最終活動|^活動$/i;
  const isCallTl = (t) => {
    if (!t || !t.at || isNaN(new Date(t.at))) return false;
    if (t.src === "kinbot") return !NOT_CALL_KB.test(t.title || "");
    if (t.src === "DOC" || t.src === "Zoom") return true;
    if (t.src === "SF") return /^架電：/.test(t.title || "");
    if (t.src === "Bales") return !NOT_CALL_BALES.test(`${t.title || ""} ${t.who || ""}`);
    return false;
  };
  function freqHtml(d) {
    const DAY = 864e5, now = new Date(), today0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const ats = (d.timeline || []).filter(isCallTl).map((t) => new Date(t.at).getTime()).filter((x) => x <= now.getTime() + 60e3).sort((a, b) => b - a);
    const total = Math.max(ats.length, d.blind ? 0 : (d.lead.attempts || 0));
    // 何日前か（夏時間は無いが、日付の切れ目で数えるため丸める）
    const dayOf = (ms) => { const x = new Date(ms); x.setHours(0, 0, 0, 0); return Math.round((today0 - x.getTime()) / DAY); };
    const todayN = ats.filter((x) => x >= today0).length;
    const n30 = ats.filter((x) => dayOf(x) < 30).length;
    const lastAgo = ats.length ? dayOf(ats[0]) : null;
    // 平均の間隔は、かけた日（同じ日の何本かは1日と数える）どうしの間をならす
    const days = [...new Set(ats.map(dayOf))].sort((a, b) => a - b);
    const gap = days.length >= 2 ? Math.round((days[days.length - 1] - days[0]) / (days.length - 1) * 10) / 10 : null;
    const ago = lastAgo == null ? "—" : lastAgo === 0 ? "今日" : lastAgo === 1 ? "昨日" : `${lastAgo}日前`;
    const warn = todayN >= 2 ? `今日すでに${todayN}回かけています` : lastAgo != null && lastAgo >= 30 ? `${lastAgo}日ぶりの架電です` : "";
    // 直近30日を1日1マスで並べる（左が30日前・右が今日）。濃いほどその日にたくさんかけている
    const per = new Array(30).fill(0); for (const x of ats) { const k = dayOf(x); if (k >= 0 && k < 30) per[29 - k]++; }
    const cells = per.map((n, i) => { const dt = new Date(today0 - (29 - i) * DAY); return `<i class="l${Math.min(n, 3)}" title="${dt.getMonth() + 1}/${dt.getDate()}（${WD[dt.getDay()]}） ${n ? `${n}回` : "かけていない"}"></i>`; }).join("");
    return `<div class="mcc-freq" id="mccFreq" aria-label="架電回数と架電頻度">
      <div class="mcc-freq-n"><b>${total + 1}</b><small>回目の架電</small></div>
      <dl class="mcc-freq-kv"><div><dt>通算</dt><dd>${total}回</dd></div><div><dt>直近30日</dt><dd>${n30}回</dd></div><div><dt>前回</dt><dd>${esc(ago)}</dd></div><div><dt>平均</dt><dd>${gap == null ? "—" : `${gap}日おき`}</dd></div></dl>
      <div class="mcc-freq-bar" aria-hidden="true">${cells}</div>
      <div class="mcc-freq-ax"><span>30日前</span><span>今日</span></div>
      ${warn ? `<div class="mcc-freq-warn">${esc(warn)}</div>` : ""}</div>`;
  }
  // リードの状況（SF の Lead.Status）を架電中に変える（2026-11-23 福井さん「リードのリードステージを変更できるように」）。
  //   選択肢は SF の選択リストをそのまま出す。開いた会社ごとに1回だけ読み、選んだらすぐ SF に書く（記録ボタンとは別）
  function statusHtml() {
    const d = S.d; const T = S.lst && S.lst.leadId === d.lead.id ? S.lst : null;
    if (!T) return `<div class="mcc-lst"><span>リードの状況</span><small>読み込んでいます…</small></div>`;
    if (T.err) return `<div class="mcc-lst"><span>リードの状況</span><small class="err">SF から読めませんでした（${esc(T.err)}）</small></div>`;
    // SF のリードと結びついていない会社は、その場で SF のリードを作れる（2026-11-24 福井さん）
    //   結びついていないときは、言葉を短くしてボタンと1行に並べる（長い文は指を置くと出る。2026-12-06 オーナー決定「左の列のはみ出しを直す」）
    if (!T.options.length) return T.note ? `<div class="mcc-lst"><span>リードの状況</span>${T.unlinked ? `<small title="${esc(T.note)}">SF と未連携</small>` : `<small>${esc(T.note)}</small>`}${T.unlinked ?'<button class="mcc-btn primary" id="mccSfNew" title="SF に MOCHICA のリードを作るか、もうあるリードと結びつけます">SF リードを作る</button>' : ""}</div>` : "";
    // 選べるのは基本の7つ（01〜05・89・99）だけ。今の値が古い名前（「NEW」など）なら「旧」と付けて先頭に出し、どの段階にあたるかを添える（2026-11-24 福井さん）
    const cur = T.options.find((o) => o.value === T.current);
    const opts = cur || !T.current ? T.options : [{ value: T.current, label: `旧：${T.current}` }, ...T.options];
    const lg = !cur && T.current ? T.legacy : null;
    const note = cur ? cur.desc : lg ? (lg.label ? `古い名前の値です（${lg.label} にあたる）。選び直すと基本の7つの名前で入ります` : "基本の7つにない古い値です。選び直すと基本の7つの名前で入ります") : "";
    return `<label class="mcc-lst"><span>リードの状況</span><select class="mcc-sel" id="mccLst" ${T.converted || T.busy ? "disabled" : ""} title="${T.converted ? "コンバート済みのリードなので変えられません" : esc(T.options.map((o) => `${o.label}：${o.desc || ""}`).join("\n"))}">
      ${T.current ? "" : '<option value="" selected>（空）</option>'}${opts.map((o) => `<option value="${esc(o.value)}" ${o.value === T.current ? "selected" : ""}>${esc(o.label)}</option>`).join("")}</select>${note ? `<small class="mcc-lst-d">${esc(note)}</small>` : ""}</label>`;
  }
  async function loadStatus(id) {
    try { const j = await api(`/api/mccall/leads/${id}/sf-status${isInbound(id) ? `?inbound=${S.inbound.id}` : ""}`); S.lst = { leadId: id, options: j.options || [], current: j.current || "", note: j.note || "", converted: !!j.converted, legacy: j.legacy || null, unlinked: !!j.unlinked }; }
    catch (e) { S.lst = { leadId: id, options: [], err: String(e.message).slice(0, 60) }; }
    if (S.d && S.d.lead.id === id) drawLeft();
  }
  async function changeStatus(v) {
    const T = S.lst; const id = S.d.lead.id; if (!T || T.leadId !== id || v === T.current) return;
    T.busy = true; drawLeft();
    try {
      const j = await post(`/api/mccall/leads/${id}/sf-status`, { status: v, inbound: isInbound(id) ? S.inbound.id : null });
      if (j.need) { T.busy = false; if (S.d && S.d.lead.id === id) drawLeft(); stageNeedDialog(id, v, j); return; }
      statusDone(T, j);
    }
    catch (e) { toast(`リードの状況を変えられませんでした：${e.message}`); }
    T.busy = false; if (S.d && S.d.lead.id === id) drawLeft();
  }
  // 変えられたときの知らせ。SF の決まりで要る項目を埋めたときは、何を入れたかも出す（黙って SF の中身を変えないように）
  function statusDone(T, j) {
    T.current = j.current;
    const f = (j.filled || []).map((x) => `${x.label}＝${String(x.value).slice(0, 20)}${x.src ? `（${x.src}）` : ""}`);
    toast(`SF のリードの状況を「${j.current}」にしました${j.prev ? `（前は「${j.prev}」）` : ""}${f.length ? `。SF の決まりで要る項目を埋めました：${f.join("、")}` : ""}`);
  }
  // SF の入力規則で要る項目のうち、架電の記録・会社の情報で埋められなかったものだけを聞く（2026-12-01 福井さん）。
  //   自動で決めた値も並べて、違っていたら直せるようにする。「入れて変える」で項目と状況を一緒に SF に書く
  function stageNeedDialog(id, v, j, prev = {}) {
    const T = S.lst; const label = ((T && T.options) || []).find((o) => o.value === v)?.label || v;
    const input = (n, i) => {
      const nm = `name="f${i}" data-api="${esc(n.api)}" data-type="${esc(n.type)}"`;
      if (n.type === "picklist") return `<select class="mcc-sel" ${nm}><option value="">選んでください</option>${n.options.map((o) => `<option value="${esc(o.value)}" ${o.value === n.value ? "selected" : ""}>${esc(o.label)}</option>`).join("")}</select>`;
      if (n.type === "multipicklist") { const on = new Set(String(n.value || "").split(";")); return `<div ${nm} style="display:flex;flex-wrap:wrap;gap:4px 10px;font-weight:600">${n.options.map((o) => `<label style="display:flex;gap:4px;align-items:center"><input type="checkbox" value="${esc(o.value)}" ${on.has(o.value) ? "checked" : ""} style="width:auto" />${esc(o.label)}</label>`).join("")}</div>`; }
      if (n.type === "textarea") return `<textarea rows="2" ${nm}>${esc(n.value)}</textarea>`;
      const t = n.type === "date" ? "date" : n.type === "datetime" ? "datetime-local" : ["double", "int", "percent", "currency"].includes(n.type) ? "number" : n.type === "email" ? "email" : n.type === "url" ? "url" : n.type === "phone" ? "tel" : "text";
      return `<input type="${t}" ${nm} value="${esc(n.type === "datetime" ? String(n.value || "").slice(0, 16) : n.value)}" ${n.length ? `maxlength="${n.length}"` : ""} />`;
    };
    const rows = j.need.map((n, i) => `<label class="mcc-field">${esc(n.label)}${n.src ? `<small style="font-weight:600">${esc(n.src)}から自動で入れました。違っていたら直してください</small>` : ""}${input(n, i)}${n.why ? `<small style="font-weight:600;color:var(--c-muted)">SF の決まり：${esc(n.why)}</small>` : ""}</label>`).join("");
    dialog(`「${label}」にするには入力が要ります`, "SF の決まり（入力規則）で、この項目が空だとリードの状況を変えられません。架電の記録と会社の情報で埋められなかった項目を入れてください。入れた値は状況と一緒に SF のリードに書きます。", "入れて変える", async (w) => {
      const fills = { ...prev };   // 前の窓で入れた値も一緒に送る（送らないと、また同じ項目で断られるため）
      for (const el of w.querySelectorAll("[data-api]")) {
        const val = el.dataset.type === "multipicklist" ? [...el.querySelectorAll("input:checked")].map((c) => c.value).join(";") : el.value.trim();
        if (!val) throw new Error(`「${el.closest(".mcc-field").firstChild.textContent}」を入れてください`);
        fills[el.dataset.api] = el.dataset.type === "datetime" ? new Date(val).toISOString() : val;
      }
      const r = await post(`/api/mccall/leads/${id}/sf-status`, { status: v, fills, inbound: isInbound(id) ? S.inbound.id : null });
      // 埋めたあとに別の決まりが出たら、その項目をもう一度聞く
      if (r.need) { setTimeout(() => stageNeedDialog(id, v, r, fills), 0); return; }
      if (S.lst && S.lst.leadId === id) { statusDone(S.lst, r); if (S.d && S.d.lead.id === id) drawLeft(); }
    }, `<div style="display:grid;gap:10px;margin-top:10px">${rows}</div>`);
  }
  // SF のリードを作る・結びつける（2026-11-24 福井さん）。重複を作らないよう、SF に同じ会社の MOCHICA のリードがあれば先に見せる
  async function sfNewDialog() {
    if (!S.d) return; const L = S.d.lead; const id = L.id; const ib = isInbound(id) ? S.inbound.id : null;
    let j; try { j = await api(`/api/mccall/leads/${id}/sf-create${ib ? `?inbound=${ib}` : ""}`); } catch (e) { toast(`SF を確かめられませんでした：${e.message}`); return; }
    const F = j.fields || {}; const cs = j.cands || [];
    const done = async (r) => {
      S.cache.delete(id); S.lst = null;
      const d = await api(`/api/mccall/leads/${id}`); if (S.d && S.d.lead.id === id) { S.d = d; drawLeft(); drawNotices(); }
      loadStatus(id); toast(r.made ? "SF に MOCHICA のリードを作って結びつけました" : "SF のリードと結びつけました");
    };
    const candHtml = cs.length ? `<div class="mcc-note" style="margin-top:10px"><b>SF に似た MOCHICA のリードがあります。同じ会社なら「結びつける」を押してください（重複を作らないため）</b></div>
      <div style="display:grid;gap:6px;margin-top:6px">${cs.map((c) => `<div class="mcc-erow" style="align-items:center"><div style="flex:1;min-width:0"><b>${esc(c.company)}</b>${c.samePhone ? ' <small style="color:#0d5b47">電話が同じ</small>' : ""}<br><small>${esc([c.person, c.phone, c.status, c.owner ? `持ち主 ${c.owner}` : "", c.last ? `最後の活動 ${c.last}` : ""].filter(Boolean).join("・"))}${c.converted ? "・コンバート済み" : ""}${c.ban ? `・アプローチ禁止（${esc(c.ban)}）` : ""}</small></div>${c.converted || c.ban ? "<small>結びつけられません</small>" : `<button class="mcc-btn" data-link="${esc(c.id)}">結びつける</button>`}</div>`).join("")}</div>` : "";
    const w = dialog(`SF リードを作る：${L.company || ""}`, "SF に MOCHICA のリード（レコードタイプ「Mochica（リード）」）を作り、この会社と結びつけます。結びつけると、リードの状況を変えられ、記録が SF の活動にも残ります。", "SF に作る", async (w) => {
      const v = (s) => w.querySelector(s).value.trim();
      const r = await post(`/api/mccall/leads/${id}/sf-create`, { inbound: ib, fields: { company: v("#mccNCo"), person: v("#mccNPe"), phone: v("#mccNPh"), email: v("#mccNMa"), web: v("#mccNWeb"), industry: v("#mccNInd") } });
      await done(r);
    }, `${j.candErr ? `<p class="mcc-note" style="color:#B4441F">${esc(j.candErr)}</p>` : ""}${candHtml}<div style="display:grid;gap:8px;margin-top:12px">
      <label class="mcc-field">会社名<input id="mccNCo" value="${esc(F.company)}" /></label>
      <label class="mcc-field">担当者名（空なら「ご担当者」で作ります）<input id="mccNPe" value="${esc(F.person)}" /></label>
      <label class="mcc-field">電話<input id="mccNPh" inputmode="tel" value="${esc(F.phone)}" /></label>
      <label class="mcc-field">メール<input id="mccNMa" type="email" value="${esc(F.email || ((S.d.mails || [])[0] || {}).addr || "")}" /></label>
      <label class="mcc-field">Web ページ<input id="mccNWeb" type="url" value="${esc(F.web)}" /></label>
      <label class="mcc-field">業種（SF で必須）<select id="mccNInd" class="mcc-sel"><option value="">選んでください</option>${(j.industries || []).map((o) => `<option value="${esc(o.value)}">${esc(o.label || o.value)}</option>`).join("")}</select><small id="mccNIndNote" style="color:var(--c-muted)">業種を調べています…</small></label></div>`);
    const indSel = w.querySelector("#mccNInd"), indNote = w.querySelector("#mccNIndNote");
    const guessIndustry = async () => {
      const company = w.querySelector("#mccNCo")?.value.trim() || "";
      const website = w.querySelector("#mccNWeb")?.value.trim() || "";
      if (!company || !indSel || indSel.value) return;
      try {
        const q = new URLSearchParams({ company, website });
        const g = await api(`/api/salesforce/industry-guess?${q}`);
        if (indSel.value) return;
        if (g.industry && !indSel.value && [...indSel.options].some((o) => o.value === g.industry)) {
          indSel.value = g.industry;
          indNote.textContent = `業種は${g.from || "見立て"}から「${g.industry}」を選びました${g.reason ? `（${g.reason}）` : ""}。違っていたら直してください。`;
        } else indNote.textContent = "業種を特定できませんでした。選んでください。";
      } catch { indNote.textContent = ""; }
    };
    guessIndustry();
    w.querySelectorAll("[data-link]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try { const r = await post(`/api/mccall/leads/${id}/sf-create`, { inbound: ib, link: b.dataset.link }); w.remove(); S.dlg = null; await done(r); }
      catch (e) { b.disabled = false; toast(`結びつけられませんでした：${e.message}`); }
    }));
  }
  // MOCHICALL で足した担当者とメール（2026-11-18 福井さん「会社・担当者情報の編集と複数番号」）
  //   メールは MOCHICALL で直した値だけでなく、SF のリードの今の Email・BALES/DOC/CSV の中身も出す（サーバーの mcmail.js で集めた d.mails。
  //   2026-11-24 浦田空調工業：SF にメールがあるのに出ていなかった）。どこから来たメールかを横に添える。足した担当者のメールは名前の横に出す
  function contactsHtml(info, d = {}, top = "") {
    const I = info || {}; const cs = I.contacts || [];
    const ms = (d.mails || []).filter((m) => m.src !== "contact");
    // 上の担当者名と同じ名前は繰り返さない（肩書き・メールが付いているときは、それだけ出す）。上のメール欄と同じアドレスも出さない
    const cOk = (c) => !(dupSame(c.name, top) && !c.role && !c.email);
    if (!cs.length && !ms.length && !d.mailErr && !I.web && !I.corp) return "";
    return `<div class="mcc-contacts">${ms.map((m) => `<div><small>メール</small>${esc(m.addr)}<span>${esc(m.label)}</span></div>`).join("")}${d.mailErr && !ms.some((m) => m.src === "sf") ? `<div style="color:var(--c-warn)"><small>メール</small>${esc(d.mailErr)}</div>` : ""}${I.web ? `<div><small>Web</small><a href="${esc(/^https?:/i.test(I.web) ? I.web : `https://${I.web}`)}" target="_blank" rel="noopener">${esc(I.web)}</a></div>` : ""}${I.corp ? `<div><small>法人番号</small>${esc(I.corp)}</div>` : ""}${cs.map((c) => ({ ...c, email: c.email && ms.some((m) => dupSame(m.addr, c.email)) ? "" : c.email })).filter(cOk).map((c) => `<div>${dupSame(c.name, top) ? "" : `<b>${esc(c.name || "名前なし")}</b>`}${c.role ? `<small>${esc(c.role)}</small>` : ""}${c.email ? `<span>${esc(c.email)}</span>` : ""}</div>`).join("")}</div>`;
  }
  // 会社・担当者の情報を直す。番号と担当者は行を足して増やせる（BALES と同じく1社に何人・何本でも持てるように）
  function editDialog() {
    if (!S.d) return; const L = S.d.lead; const I = L.info || {};
    const phRow = (p = {}) => `<div class="mcc-erow" data-row="ph"><input placeholder="名前（例：人事部直通）" value="${esc(p.label || "")}" data-k="label" /><input placeholder="電話番号" inputmode="tel" value="${esc(p.number || "")}" data-k="number" /><button class="mcc-btn" data-del title="この行を消す">消す</button></div>`;
    const ctRow = (c = {}) => `<div class="mcc-erow four" data-row="ct"><input placeholder="名前" value="${esc(c.name || "")}" data-k="name" /><input placeholder="部署・役職" value="${esc(c.role || "")}" data-k="role" /><input placeholder="電話" inputmode="tel" value="${esc(c.phone || "")}" data-k="phone" /><input placeholder="メール" type="email" value="${esc(c.email || "")}" data-k="email" /><button class="mcc-btn" data-del title="この行を消す">消す</button></div>`;
    const w = dialog(`情報を直す：${L.company || ""}`, "kinbot の架電リストの情報を直します（Bales・SF の元のデータは変わりません）。直した番号はすぐ左の「電話番号」に出ます。", "保存する", async (w) => {
      const v = (id) => w.querySelector(id).value.trim();
      const rows = (k) => [...w.querySelectorAll(`[data-row="${k}"]`)].map((r) => Object.fromEntries([...r.querySelectorAll("[data-k]")].map((i) => [i.dataset.k, i.value.trim()])));
      const save = async (extra = {}) => {
        await api(`/api/mccall/leads/${L.id}`, { method: "PATCH", body: JSON.stringify({ company: v("#mccECo"), person: v("#mccEPe"), phone: v("#mccEPh"), email: v("#mccEMa"), web: v("#mccEWeb"), corp: v("#mccECorp"), phones: rows("ph"), contacts: rows("ct"), ...extra }) });
        S.cache.delete(L.id); const d = await api(`/api/mccall/leads/${L.id}`);
        if (S.d && S.d.lead.id === L.id) { S.d = d; drawLeft(); drawNotices(); }
      };
      w.querySelector(".mcc-dupfix")?.remove();
      const pend = []; // 消すと決めた元のリード（ほかにも重複があったときに、まとめて送る）
      try { await save(); toast("情報を直しました"); }
      catch (e) {
        const dup = e.data && e.data.dup; if (!dup) throw e;
        w.querySelector("[data-ok]").disabled = false;   // 窓を開いたままにするので、保存ボタンを押せる状態に戻す
        showDup(e, dup);
        return false;
      }
      function showDup(e, dup) {
        w.querySelector(".mcc-dupfix")?.remove();
        // 重複したとき（2026-11-25 福井さん）：同じ会社なら、SF のつなぎ先を元のリードのものに変えて、元のリードを SHOBO から消して保存できるようにする
        const sfNote = dup.sf ? (dup.mySf && dup.mySf !== dup.sf ? `SF のつなぎ先を ${dup.mySf} から、元のリードの ${dup.sf} に変えます。` : `SF のつなぎ先を、元のリードの ${dup.sf} にします。`) : "元のリードは SF とつながっていないので、SF のつなぎ先はこのままです。";
        const box = Object.assign(document.createElement("div"), { className: "mcc-note mcc-dupfix" });
        box.style.cssText = "margin-top:10px;padding:10px;border:1px solid #B4441F;border-radius:10px;color:#B4441F";
        box.innerHTML = `<b>${esc(e.message)}</b><br><span style="color:var(--c-text,#222)">${pend.length ? `選んだ ${pend.length} 件のほかにも重複がありました。` : ""}同じ会社なら、元のリード「${esc(dup.company)}」${dup.list ? `（リスト「${esc(dup.list)}」）` : ""}をこちらにまとめて保存できます。${esc(sfNote)}元のリードの架電の記録はこちらへ移し、元のリードは SHOBO から消します（SF のリードは消えません。元に戻せません）。</span>
          <div style="margin-top:8px"><button class="mcc-btn" data-dupfix>SF のつなぎ先を変えて、元のリードを消して保存</button></div>`;
        w.querySelector(".row").before(box);
        const fb = box.querySelector("[data-dupfix]");
        fb.addEventListener("click", async () => {
          fb.disabled = true;
          try { await save({ replaceDup: [...pend, dup.id] }); w.remove(); S.dlg = null; toast("元のリードをまとめて消し、情報を直しました"); }
          catch (e2) {
            fb.disabled = false;
            if (e2.data && e2.data.dup && e2.data.dup.id !== dup.id && pend.length < 4) { pend.push(dup.id); showDup(e2, e2.data.dup); }
            else toast(`保存できませんでした：${e2.message}`);
          }
        });
      }
    }, `<div style="display:grid;gap:8px;margin-top:12px">
      <label class="mcc-field">会社名<input id="mccECo" value="${esc(L.company || "")}" /></label>
      <label class="mcc-field">担当者名（リスト上の）<input id="mccEPe" value="${esc(L.person || "")}" /></label>
      <label class="mcc-field">代表電話<input id="mccEPh" inputmode="tel" value="${esc(L.phone || "")}" /></label>
      <label class="mcc-field">メール（資料を送るときの宛先に入ります）<input id="mccEMa" type="email" value="${esc(I.email || "")}" /></label>
      <label class="mcc-field">Web ページ<input id="mccEWeb" type="url" placeholder="https://" value="${esc(I.web || "")}" /></label>
      <label class="mcc-field">法人番号（13桁）<input id="mccECorp" inputmode="numeric" value="${esc(I.corp || "")}" /></label>
      <p class="mcc-note">会社名が同じで、電話番号・メール・Web ページ・法人番号のどれかがほかのリードと同じだと、重複になるので保存できません。</p>
      <div class="mcc-field">ほかの電話番号<div id="mccEPhs">${(I.phones || []).map(phRow).join("")}</div><button class="mcc-btn" id="mccEPhAdd" style="justify-self:start">番号を足す</button></div>
      <div class="mcc-field">ほかの担当者<div id="mccECts">${(I.contacts || []).map(ctRow).join("")}</div><button class="mcc-btn" id="mccECtAdd" style="justify-self:start">担当者を足す</button></div></div>`);
    const bindDel = () => w.querySelectorAll("[data-del]").forEach((b) => { b.onclick = () => b.closest(".mcc-erow").remove(); });
    w.querySelector("#mccEPhAdd").addEventListener("click", () => { w.querySelector("#mccEPhs").insertAdjacentHTML("beforeend", phRow()); bindDel(); });
    w.querySelector("#mccECtAdd").addEventListener("click", () => { w.querySelector("#mccECts").insertAdjacentHTML("beforeend", ctRow()); bindDel(); });
    bindDel();
  }

  // 採用の情報を直す（2026-12-22 福井さん「架電時に採用目標人数や検討時期などを編集して新しく更新できるように」）。
  //   右のヒアリング欄は担当者につながってからしか出ないので、受付で聞いたときや、かける前に気づいたときもここで直せるようにする。
  //   保存先は右のヒアリング欄と同じ（mc_call_leads.hearing）。直した欄は「この通話で手で直した欄」になり、架電メモの値で上書きされない
  function hearEditDialog() {
    if (!S.d || !S.f) return; const L = S.d.lead; const H = { ...(L.hearing || {}), ...(S.f.hearing || {}) };
    const MONTHS = [...Array.from({ length: 12 }, (_, i) => `${i + 1}月`), "未定"];
    const C = needOpts(); const np = needParse(H.need);
    const mSel = (id, k) => `<select id="${id}" class="mcc-sel"><option value="">${H[k] ? `今のまま（${esc(H[k])}）` : "選ぶ"}</option>${MONTHS.map((m) => `<option${m === H[k] ? " selected" : ""}>${m}</option>`).join("")}</select>`;
    const num = (id, k) => `<input id="${id}" type="number" min="0" max="99999" inputmode="numeric" value="${H[k] != null && H[k] !== "" ? esc(H[k]) : ""}" placeholder="人数" />`;
    const chips = (part) => `<div class="mcc-chips" data-hepart="${part}">${(C[part] || []).map((x) => `<button type="button" class="mcc-chip" data-v="${esc(x)}" aria-pressed="${np[part].includes(x)}">${esc(x)}</button>`).join("")}</div>`;
    const w = dialog(`採用の情報を直す：${L.company || ""}`, "いま聞いた値に直します。空にした欄は今の値のままです。保存すると左の「最新のヒアリング情報」とヒアリング欄にすぐ出ます（SF へは記録したときに書きます）。", "保存する", async (w) => {
      const v = (id) => w.querySelector(id).value.trim();
      const want = { when: v("#mccHeWhen"), start28: v("#mccHeS28"), target: v("#mccHeTarget"), hired: v("#mccHeHired"), contact: v("#mccHeContact") };
      const pick = (part) => [...w.querySelectorAll(`[data-hepart="${part}"] [aria-pressed="true"]`)].map((b) => b.dataset.v);
      const pains = pick("pains"), who = pick("who");
      if (pains.length || who.length) want.need = needText({ pains, who, other: pains.includes("その他") ? np.other : "" });
      const changed = Object.fromEntries(Object.entries(want).filter(([k, x]) => x !== "" && String(x) !== String(H[k] ?? "")));
      if (!Object.keys(changed).length) { toast("変わったところはありません"); return; }
      const j = await post(`/api/mccall/leads/${L.id}/hearing`, { ...changed, callbackId: S.f.callbackId, inbound: isInbound(L.id) ? S.inbound.id : null });
      if (!S.d || S.d.lead.id !== L.id) return;
      L.hearing = j.hearing; S.cache.delete(L.id);
      // この通話で手で直した欄として覚える（右のヒアリング欄にも同じ値を出し、記録のときにメモで上書きしない）
      for (const [k, x] of Object.entries(changed)) { S.f.hearing[k] = x; (S.f.hand ||= new Set()).add(k); }
      if (changed.need) { S.f.editedNeed.add("pains"); S.f.editedNeed.add("who"); }
      toast("採用の情報を直しました");
      try { const d = await api(`/api/mccall/leads/${L.id}`); if (S.d && S.d.lead.id === L.id) { S.d.glance = d.glance; S.d.lead.hearing = d.lead.hearing; } } catch { /* 左の欄は次に開いたときに新しくなる */ }
      drawLeft(); drawWork(); hRefresh(); queueMemoFx(0);
    }, `<div class="mcc-hedit">
      <label class="mcc-field">検討時期${mSel("mccHeWhen", "when")}</label>
      <label class="mcc-field">28卒の選考開始${mSel("mccHeS28", "start28")}</label>
      <label class="mcc-field">採用目標人数（27卒）${num("mccHeTarget", "target")}</label>
      <label class="mcc-field">内定承諾人数${num("mccHeHired", "hired")}</label>
      <label class="mcc-field">接触人数${num("mccHeContact", "contact")}</label>
      <div class="mcc-field mcc-hedit-wide">採用の困りごと${chips("pains")}</div>
      <div class="mcc-field mcc-hedit-wide">ほしい人${chips("who")}</div></div>`);
    w.querySelectorAll("[data-hepart] .mcc-chip").forEach((b) => b.addEventListener("click", () => {
      const on = b.getAttribute("aria-pressed") !== "true";
      // 「特に困っていない」はほかの困りごとと一緒に選べない（ヒアリング欄と同じ）
      if (on && b.closest("[data-hepart='pains']")) b.parentElement.querySelectorAll(".mcc-chip").forEach((o) => { if ((b.dataset.v === "特に困っていない") !== (o.dataset.v === "特に困っていない")) o.setAttribute("aria-pressed", "false"); });
      b.setAttribute("aria-pressed", String(on));
    }));
  }

  // 中央：発信 → 到達の段階 → 中身。選ぶたびに同じ場所で入れ替わる（一度に聞くのは1つ）
  function choicesFor() {
    const f = S.f, R = S.meta.reach;
    // 1段目に結果の10個を直に並べる。言葉は SF の「活動の結果」・kincall・Bales と同じ（2026-11-23 福井さん「選択肢はこの10個に」）。
    //   担当者と話せたかを先に聞く段はなくした（結果の言葉に「担当者接触」が入っているので、1回押せば決まる）。
    //   つながらない・不在・営業時間外は押した瞬間に記録して次へ（メモは書かない。2026-11-20 福井さん）
    //   担当者につながったあとは、担当者と話せたときの4つ（お断り・アポ獲得・営業フォロー・資料送付）だけにする（下に日程の候補を出す場所を空けるため）
    if (f.step === "reach") return resList();
    if (f.step === "outcome") return Object.entries(R[f.reach].outcomes).map(([k, l]) => ({ k, label: l, cls: k === "apo" ? "good" : k === "reject" || k === "invalid" ? "bad" : "" }));
    if (f.step === "reason") return S.meta.rejectReasons.map((r) => ({ k: r, label: r }));
    // 受付の断り文句：押すと記録して次へ（メモは押す前に書いておけば一緒に残る）。その他はメモに書いてから記録
    if (f.step === "greason") return (S.meta.gateReasons || []).map((r) => ({ k: r, label: r, cls: r === "その他" ? "" : "bad" }));
    // 不在のときは、いちばん上に「聞けず（掛け直さない）」を置く（これまでどおり1を押すだけで記録して次へ進めるように）。
    //   いる時間を聞けたときは、上の「午前・昼・午後・夕方」のボタンを押す（アポ施策①。数字キーは今のままにして、押し間違えを増やさない）
    //   2026-12-07 福井さん「不在の時の自動追いかけ設定を廃止」：聞けず＝次の時刻は入れない（今日はもう出ず、別の日の並びに戻る）。キーの k は今のまま "auto"
    if (f.step === "when") {
      return [...(f.outcome === "absent" ? [{ k: "auto", label: "聞けず（掛け直さない）", sub: "今日はもう出ません" }] : []), ...whenChoices()];
    }
    return [];
  }
  // 1段目の結果の一覧（プルダウンと数字キーで同じ並び）
  //   アプローチ禁止・窓口一本化は受付でも担当者でも言われるので、担当者と話しているときは person: に付け替えて出す
  function resList() {
    const R = S.meta.reach, pp = phase() === "person";
    return REACH_KEYS.filter(([k]) => !pp || k.startsWith("person:") || BOTH_REACH.has(k.split(":")[1]) || k === "none:redial")
      .map(([k0, sub, cls]) => { const o = k0.split(":")[1]; const r = pp && BOTH_REACH.has(o) ? "person" : k0.split(":")[0]; const k = `${r}:${o}`; return { k, label: (R[r] && R[r].outcomes[o]) || o, sub, cls }; });
  }
  function whenChoices() {
    const now = new Date(); const at = (h, m, addDays = 0) => { const x = new Date(now); x.setDate(x.getDate() + addDays); x.setHours(h, m, 0, 0); return x; };
    const add = (min) => new Date(now.getTime() + min * 60e3);
    return [["30分後", add(30)], ["1時間後", add(60)], ["2時間後", add(120)], ["明日の午前", at(10, 0, 1)], ["明日の午後", at(14, 0, 1)]].map(([l, d]) => ({ k: d.toISOString(), label: l, sub: tm(d) }));
  }
  function laterChips() {
    const now = new Date(); const at = (h, m, addDays) => { const x = new Date(now); x.setDate(x.getDate() + addDays); x.setHours(h, m, 0, 0); return x; };
    return [["明日の午前", at(10, 0, 1)], ["明日の午後", at(14, 0, 1)], ["来週", at(10, 0, 7)], ["1か月後", at(10, 0, 30)]];
  }
  // 自動で掛け直す結果。元はサーバー（server/mcconst.js の AUTO_RETRY）で、/api/mccall/meta の autoRetry で受け取る（2026-12-10 写しをやめた）。
  //   meta をまだ読めていないときだけ、下の控え（前と同じ5つ）を使う
  const AUTO0 = new Set(["no_answer", "busy", "voicemail", "absent", "closed"]);
  const AUTO = { has: (o) => (S.meta && Array.isArray(S.meta.autoRetry) ? S.meta.autoRetry.includes(o) : AUTO0.has(o)) };
  // 押した瞬間に記録して次の会社へ進む結果（コールのみ・現在使われておりません）。
  //   担当者不在は 2026-11-23 福井さん「再架電の時間を手動で指定できるように」で、時間を選ぶ段をはさむ（自動の掛け直しは1を押すだけ）。
  //   受付ブロックは断り文句を選ぶ段へ（押すと記録して次へ）。営業時間外は営業時間を残せるよう Enter で記録する
  const INSTANT = new Set(["no_answer", "busy", "voicemail", "invalid"]);
  // 1段目の10個（並びは福井さんの挙げた順）。記録の値（到達:結果）は今までのものを使う。問い合わせは受付で言われることが多いので受付まで、資料送付は担当者と話せたに数える
  const REACH_KEYS = [["gate:blocked", "断り文句を選ぶ", "bad"], ["gate:absent", "いる時間を押すと記録して次へ"], ["person:reject", "理由を選ぶ", "bad"], ["person:apo", "日時を選ぶ", "good"],
    ["person:follow", ""], ["none:invalid", "押すと記録して次へ", "bad"], ["none:no_answer", "押すと記録して次へ（自動で掛け直し）"], ["gate:inquiry", "HP のフォームから送る"],
    ["person:doc_send", "メールで資料を送る"], ["none:closed", "営業時間を残して記録（ほかの時間に掛け直し）"],
    // 2026-11-27 福井さん：アプローチ禁止・窓口一本化。選ぶと禁止申請のボタンが出る（フォームの「禁止の種類」を合わせて開く）。どちらもお断りと同じく終わり
    ["gate:ban", "禁止申請を送って記録", "bad"], ["gate:single", "禁止申請（窓口一本化）を送って記録", "bad"],
    // 2026-12-09 福井さん：再架電＝記録しても次の会社へ進まず、この会社の画面にとどまる（切れた・別の番号ですぐかけ直すとき）。担当者と話しているときも出す
    ["none:redial", "記録して、この会社にとどまる"]];
  const BOTH_REACH = new Set(["ban", "single"]);
  function ready() {
    const f = S.f; if (!f.outcome) return false;
    if ((f.outcome === "reject" || f.outcome === "blocked") && !f.reason) return false;
    if (f.outcome === "apo" && !f.apoAt) return false;
    if (f.outcome === "apo") {
      const check = apoCheckC();
      if (check.block.length || check.budgetBlocked) return false;
    }
    if (f.callbackSource === "customer" && ["gate","person"].includes(f.reach) && f.outcome !== "apo" && !f.nextAt) return false;
    if (f.nextAt && ["gate","person"].includes(f.reach) && f.outcome !== "apo" &&
      (!f.callbackSource || (f.callbackSource === "customer" && f.outcome !== "absent" && !f.customerQuote?.trim()))) return false;
    if (f.outcome === "callback_req" && !f.nextAt) return false;
    // 営業時間外は、自動の候補では掛け直しの時刻が相手の営業時間の外になりやすいので、時刻を手で入れるまで記録させない（2026-12-07 福井さん「営業時間外は手入力させる」）
    if (f.outcome === "closed" && !f.nextAt) return false;
    return true;
  }
  function crumb() {
    const f = S.f, R = S.meta.reach; const p = [];
    // 結果の言葉に到達の段階が入っている（担当者接触：〜）ので、到達の段階は重ねて出さない
    if (f.outcome) p.push(R[f.reach].outcomes[f.outcome]); if (f.reason) p.push(f.reason);
    return p.join(" › ");
  }
  function nextText() {
    const f = S.f;
    if (f.outcome === "redial") return "記録しても<b>次の会社へ進まず</b>、この会社のまま、もう一度かけられます";
    if (f.nextAt) return `次は <b>${esc(tm(f.nextAt))}</b> に掛け直し（${esc(f.nextLabel || "選んだ時刻")}）`;
    if (f.outcome === "closed") return "営業時間外です。掛け直す時刻を、下の欄に入れてください";
    if (AUTO.has(f.outcome) && !f.noRetry) {
      const c = S.d.cadence;
      if (c && c.next && c.next.parked) return `これで${c.streak + 1}回続けて届きません。<b>いったん休ませて ${esc(day(c.next.at))} ごろに再開</b>します`;
      //   今回聞いた「いる時間」は、まだサーバーの見立てに入っていないので、その時間に掛け直すとだけ出す
      if (f.gate.hours) return `次は <b>掛け直し</b>（聞いたいる時間に）`;
      //   不在の自動の掛け直しは廃止（2026-12-07）。サーバーが次の時刻を返すのは、いる時間を聞けたとき・8回続けて届かないときだけ（上の休ませは別に出す）
      if (c && c.next && c.next.at) return `次は <b>${esc(tm(c.next.at))}</b> に掛け直し<small>（${esc(c.next.why || "")}）</small>`;
      return `<b>次の掛け直しは入れません</b>（今日はもう出ません。${c ? `${c.streak + 1}/${c.max}回目。` : ""}掛け直すなら時刻を選んでください）`;
    }
    const dn = defaultNextText(f); if (dn) return dn;
    //   受付ブロックは終わりにせず、30日後に前回と違う時間帯で掛け直す（2026-12-09 福井さん。server/mccadence.js の BLOCK.days・nextAfterBlock と同じ決まり）
    if (f.outcome === "blocked" && !f.noRetry) return `次は <b>30日後</b>（${esc(day(Date.now() + 30 * 86400e3))}ごろ）に、前回と違う時間帯で掛け直し`;
    if (["invalid", "apo", "reject", "blocked", "ban", "single"].includes(f.outcome)) return "この会社は、このリストではこれで終わりです";
    return "次の掛け直しはありません";
  }
  // 担当者と話せたのに時刻を選ばなかったとき、サーバーが入れる既定の日時（server/mccadence.js の nextAfterTalk と同じ決まり）を記録の前に見せる（アポ施策③）
  //   正確な時刻はサーバーが決めるので、ここでは日付と考え方だけを出す。手で選んだ時刻・相手が指定した日時があれば、そちらが優先
  function bizDaysLater(n) { const x = new Date(); for (let i = 0; i < n; i++) { x.setDate(x.getDate() + 1); while ([0, 6].includes(x.getDay())) x.setDate(x.getDate() + 1); } return x; }
  function defaultNextText(f) {
    if (f.reach !== "person" || f.nextAt) return "";
    const A = S.meta.after || { followDays: 2, docDays: 2, laterDays: 90 }; const h = Math.min(17, Math.max(9, new Date().getHours()));
    const md = (d) => `${d.getMonth() + 1}/${d.getDate()}（${WD[d.getDay()]}）`;
    const chip = "";
    if (f.outcome === "follow") return `次は <b>${md(bizDaysLater(A.followDays))} ${h}時台</b> に掛け直し（${A.followDays}営業日後・いま話せた時間帯）${chip}`;
    if (f.outcome === "doc_send") return `次は <b>${md(bizDaysLater(A.docDays))} ${h}時台</b> に掛け直し（資料を送って${A.docDays}営業日後）${chip}`;
    if (f.outcome === "reject" && (S.meta.pauseReasons || []).includes(f.reason)) {
      // 検討時期は ④選考開始時期と㉖予算検討時期の、今から見て先に来るほう（サーバーと同じ）
      const cur = new Date().getMonth() + 1; const mo = (x) => { const m = parseInt(String(x || "").replace(/[^0-9]/g, ""), 10); return /月$/.test(String(x || "").trim()) && m >= 1 && m <= 12 ? m : 0; };
      const ms = [mo(hv("when")), mo(hv("budgetWhen"))].filter(Boolean).sort((a, b) => (a - cur + 12) % 12 - (b - cur + 12) % 12); const m = ms[0] || 0;
      return m && m !== cur ? `終わりにせず、<b>検討時期（${m}月）の前に再開</b>します（それまで休ませます）` : `終わりにせず、<b>${A.laterDays}日後に再開</b>します（それまで休ませます）`;
    }
    return "";
  }
  // 不在のときの「いる時間」のボタン（アポ施策①）。押すと受付で聞けたいる時間として残し、その時間に掛け直す形で記録して次へ
  const BANDS = ["午前", "昼", "午後", "夕方"];
  function bandsHtml() {
    const prevH = (S.d.lead.gate && S.d.lead.gate.hours) || "";
    return `<div class="mcc-bands" aria-label="受付で聞けたいる時間"><div class="row">${BANDS.map((h) => `<button class="mcc-choice" data-band="${h}" aria-pressed="${h === prevH}">${h}${h === prevH ? "<small>前回も</small>" : ""}</button>`).join("")}</div></div>`;
  }
  function pickBand(h) {
    const f = S.f; if (!BANDS.includes(h) || f.outcome !== "absent") return;
    f.hoursAsk = h; f.gate.hours = h; f.nextAt = ""; f.nextLabel = ""; drawCenter(); record(true);
  }
  // この1本で確定させること（MOCHICA 科学化：1本の勝ち負けは「アポが取れたか」ではなく「何を確定できたか」で見る。不在でも担当者名・いる時間が取れれば前進）
  //   ひと目での空欄から作る。聞くことを増やしすぎないよう3つまで。届いていない回数が増えたら、電話以外の接点（資料送付）も勧める
  function planHtml(d) {
    const L = d.lead, g = d.glance || {}, gate = L.gate || {}, c = d.cadence || {};
    const has = (x) => x && ((x.kb && x.kb.length) || (x.sf && x.sf.length) || (x.hit && x.hit.st === "あり"));
    const goals = [];
    if (!(gate.name || L.person)) goals.push("担当者の名前");
    if (!has(g.when)) goals.push("検討時期");
    if (!has(g.need)) goals.push("採用で困っていること");
    if (!gate.hours) goals.push("担当者のいる時間");
    const lines = [];
    if (goals.length) lines.push(`<b>この1本で確定させること</b>：${goals.slice(0, 3).map(esc).join("・")}`);
    if (c.streak) lines.push(`担当者に届いていない回数：<b>${c.streak}回続き</b>（上限${c.max}回）`);
    if (c.parked) lines.push("一度休ませてから再開した会社です。前回までと時期が変わっている可能性があります");
    // リサイクル（89）の2週間ルール（2026-12-01 第2段）：復活した会社は、前回から時期・状況が変わっている前提で話す
    if (c.recycle && c.recycle.revived) lines.push(`<b>${esc(c.recycle.text)}</b>`);
    if (c.recycle && c.recycle.holding) lines.push(`リサイクル（89）で寝かせている会社です（${esc(day(c.recycle.since))}から2週間は「かける」に出しません${c.recycle.why ? `・${esc(c.recycle.why)}` : ""}）`);
    return lines.length ? `<div class="mcc-plan">${lines.map((x) => `<div>${x}</div>`).join("")}</div>` : "";
  }
  // いまの通話の段階（2026-11-23 福井さん「アポ獲得を押してからでは日程が遅い。担当者に繋がった時点で」「トークの表示タイミングを最適化」）
  //   pre＝発信前／gate＝発信した（受付と話す）／person＝担当者につながった。
  //   トークの段階・右の「聞けたこと」の欄・日程の候補は、この段階に合わせて自動で切り替わる
  const phase = () => { const f = S.f; if (!f || !S.d) return "pre"; if (f.person || f.reach === "person") return "person"; return f.dialed || isInbound(S.d.lead.id) ? "gate" : "pre"; };
  function connect(on) {
    const f = S.f; if (!f || !S.d) return;
    f.person = on; f.talkManual = null; if (on) loadSlots();
    // 担当者につながったら、受付の段階で選んでいた結果は外す（プルダウンには担当者と話せたときの4つしか出なくなるため）
    if (on && f.outcome && f.reach !== "person") Object.assign(f, { callbackSource:"", customerQuote:"", reach: "", outcome: "", reason: "", nextAt: "", nextLabel: "", noRetry: false, step: "reach" });
    drawCenter(); drawTalk(); drawWork();
  }
  //   担当者につながったら「前回」と「この1本で確定させること」は隠す（発信前に読むもの。右の「これまで」と「聞けたこと」に同じ中身がある）。
  //   空いた場所に結果の4つと日程の候補を出し、中央をスクロールせずに使えるようにする
  // 架電中に意識すること（2026-12-07 福井さん「トークスクリプトの代わりに、真ん中の画面の上に常に出す」）
  //   文言は管理者が決める。読むのは画面を開いたときの1回だけ（会社を変えても読み直さない）。管理者にだけ鉛筆を出す。
  //   書き換え中の文字は、会社が切り替わって描き直されても消えないように S.focusEdit に覚えておく
  const FOCUS_ICO = { pencil: ICO.edit };
  function focusHtml() {
    const fc = S.focus || { text: "" }; const editing = S.admin && S.focusEdit != null;
    if (editing) return `<div class="mcc-focus editing"><textarea id="mccFocusTa" rows="3" maxlength="300" placeholder="架電中に意識すること（300字・3行まで）。空にして保存すると帯が消えます">${esc(S.focusEdit)}</textarea>
      <div class="mcc-focus-act"><span class="mcc-note" id="mccFocusMsg"></span><button class="mcc-btn" id="mccFocusCancel">やめる</button><button class="mcc-btn primary" id="mccFocusSave">保存</button></div></div>`;
    if (!fc.text) return S.admin ? `<div class="mcc-focus-add"><button class="mcc-focus-pen" id="mccFocusEdit" title="架電中に意識することを書く">${FOCUS_ICO.pencil}<span>意識することを書く</span></button></div>` : "";   // 空のときは帯を出さず、その場所はトークスクリプトにする。管理者が書けなくならないよう小さな鉛筆だけ出す（2026-12-07 福井さん）
    return `<div class="mcc-focus"><div class="mcc-focus-body"><small>架電中に意識すること</small>${esc(fc.text).replace(/\n/g, "<br>")}</div>${S.admin ? `<button class="mcc-focus-pen" id="mccFocusEdit" title="書き換える">${FOCUS_ICO.pencil}</button>` : ""}</div>`;
  }
  function bindFocus() {
    const eb = $("mccFocusEdit"); if (eb) eb.addEventListener("click", () => { S.focusEdit = (S.focus && S.focus.text) || ""; drawCenter(); const t = $("mccFocusTa"); if (t) t.focus(); });
    const ta = $("mccFocusTa"); if (!ta) return;
    ta.addEventListener("input", () => { S.focusEdit = ta.value; });
    $("mccFocusCancel").addEventListener("click", () => { S.focusEdit = null; drawCenter(); });
    $("mccFocusSave").addEventListener("click", async () => {
      const msg = $("mccFocusMsg"); const b = $("mccFocusSave"); b.disabled = true;
      try { const r = await api("/api/mccall/focus", { method: "PUT", body: JSON.stringify({ text: ta.value }) }); S.focus = { text: r.text }; S.focusEdit = null; drawCenter(); }
      catch (e) { b.disabled = false; if (msg) msg.textContent = e.message; }
    });
  }
  async function loadFocus() {
    if (S.focus !== undefined) return;
    S.focus = null;   // 読んでいる間にもう一度呼ばれても、読み直さない
    try { const r = await api("/api/mccall/focus"); S.focus = { text: r.text || "" }; if (S.d) drawCenter(); } catch { S.focus = { text: "" }; }
  }

  function drawCenter() {
    const d = S.d; if (!d) return; const f = S.f; const L = d.lead;
    const cs = choicesFor(); const P = phase();
    // 入力に残った番号が、いまの会社の番号でなければ捨てる（別の会社にかけないため。2026-12-09 重大事故）
    if (f.phone && !ownPhone(d, f.phone)) f.phone = "";
    const ph = f.phone || (d.phones[0] && d.phones[0].number) || "";
    // 日程の候補は担当者につながった時点から出す（結果を選ぶ前から、空いている日を言えるように）。
    //   結果を「検討」などにしたあとも出したままにする（話の途中で「来週なら」と言われても、すぐ空きを答えられるように。2026-12-01 福井さん）
    const showSlots = P === "person";
    // 接続後は、日程と結果を中央に残し、通話中の作業は右のタブから開く。
    const stepLine = P === "person" ? `<button class="mcc-btn" id="mccBack" style="height:28px;padding:0 8px" aria-keyshortcuts="Backspace">${ICO.back}戻る</button><span class="crumb">担当者と話しています</span>`
      : `<button class="mcc-btn primary mcc-connect" id="mccConnect" aria-keyshortcuts="T">${ICO.person}担当者につながった<span class="mcc-key" style="background:rgba(255,255,255,.18);color:#fff;border-color:transparent">T</span></button>`;
    //   担当者につながったあとは、この行を発信の行（mcc-callrow）の中に入れる（1段ぶん詰めて、日程表と結果を 1440×900 に収める。2026-12-06 オーナー決定）
    // 発信してからでないと結果を選べない（かけずに記録して次へ進めないように）。折り返しの着信のときは発信しなくてよい
    //   発信したあとは発信ボタンと「飛ばす」を出さない（もう要らず、場所を取るため。2026-11-23 福井さん）
    const canPick = f.dialed || isInbound(L.id);
    const cur = f.outcome ? `${f.reach}:${f.outcome}` : "";
    const rs = resList(); const reasons = S.meta.rejectReasons || [];
    // 書いている途中のメモは、描き直したあとも同じ場所にカーソルを戻す
    // トークは真ん中の列を作り直すたびに消えるので、読んでいた位置を先に覚えておき、作り直した直後に drawTalk で戻す
    { const tk = $("mccTalkText"); S.talkKeep = tk ? { text: tk.textContent, top: tk.scrollTop } : null; }
    const act = document.activeElement; const memoFocus = memoEl && act && memoEl.contains(act) ? act : null;
    const caret = memoFocus && memoFocus.selectionStart != null ? [memoFocus.selectionStart, memoFocus.selectionEnd] : null;
    $("mccCenter").innerHTML = `
      ${focusHtml()}<div id="mccTalk"></div>
      ${P === "person" ? "" : `<div class="mcc-sum"><small>前回</small>${d.summary ? esc(d.lead && d.lead.next_why === "記録した人が決めた時刻" && d.lead.next_at ? String(d.summary).replace(/ → [^→]*に再架電$/, "") : d.summary) : d.blind ? "このリストは過去の履歴を伏せています（あなたの記録はまだありません）" : "この会社に kinbot から架電した記録はまだありません"}${nxSummaryHtml(d)}</div>`}
      ${P === "person" ? "" : planHtml(d)}
      <div class="mcc-callrow">
        ${f.dialed ? `<a class="mcc-dialed" id="mccRedial" data-lead="${L.id}" href="${callHref(ph)}" title="切れたときは、2回押すともう一度かけます">${ICO.phone}<span>${esc(ph)} に発信しました</span></a>` : ph ? `<a class="mcc-btn primary big" href="${callHref(ph)}" id="mccDial" data-lead="${L.id}" aria-keyshortcuts="C" title="C で発信">${ICO.phone}${esc(ph)} にかける<span class="mcc-key" style="background:rgba(255,255,255,.18);color:#fff;border-color:transparent">C</span></a>` : `<span class="mcc-note">電話番号がありません</span>`}
        ${f.dialed ? `<button class="mcc-hang" id="mccHang" title="Ctrl+Shift+E で切る（Zoom の電話を切るキー）。押すと、MOCHICALL を開いたまま切れるようにする設定のしかたを出します">${ICO.phone}切る</button><button class="mcc-hang mcc-nozoom" id="mccNoZoom" title="Zoom が開かない・発信されないときに押します。すぐにかけ直せます">Zoom が開かない</button>` : `<button class="mcc-btn" id="mccSkip" aria-keyshortcuts="S" title="S で飛ばす">${ICO.skip}飛ばす<span class="mcc-key">S</span></button>`}
        <button class="mcc-btn" id="mccDoc">${ICO.mail}資料を送る</button>
        <button class="mcc-btn" id="mccBook" title="空いている日時の URL をメールで送り、お客様に選んでもらう">${ICO.cal}日程調整を送る</button>
        ${P === "person" ? stepLine : ""}
      </div>
      ${ivrHtml(L, ph)}
      <div id="mccCmSlot"></div>
      <div id="mccZoomSlot"></div>
      ${canPick && P !== "person" ? `<div class="mcc-step">${stepLine}</div>` : ""}
      ${showSlots ? slotsHtml() : ""}
      <div class="mcc-rec" aria-label="架電結果">
        <div class="mcc-resrow">
          <label class="mcc-field">架電結果<select class="mcc-sel" id="mccRes" ${canPick ? "" : "disabled"} title="数字キー 1〜0 でも選べます">
            <option value="">${canPick ? "結果を選んでください" : "発信すると選べます"}</option>
            ${rs.map((c, i) => `<option value="${esc(c.k)}" ${c.k === cur ? "selected" : ""}>${i < 10 ? `${(i + 1) % 10}. ` : ""}${esc(c.label)}</option>`).join("")}</select></label>
          ${f.outcome === "reject" ? `<label class="mcc-field">断りの理由<select class="mcc-sel" id="mccReason"><option value="">理由を選んでください</option>${reasons.map((r, i) => `<option value="${esc(r)}" ${r === f.reason ? "selected" : ""}>${(i + 1) % 10}. ${esc(r)}</option>`).join("")}</select></label>` : ""}
          ${f.outcome === "apo" ? `<label class="mcc-field mcc-apo-in">アポの日時<input type="datetime-local" id="mccApo" value="${esc(f.apoAt)}" /></label>
            <label class="mcc-field">商談の長さ<select class="mcc-sel" id="mccApoMin" title="カレンダーの予定・先方への案内メール・担当 FS への知らせが、この長さで出ます。「標準」は担当 FS のいつもの長さです">${apoMinOpts(f.apoMin)}</select></label>` : ""}
        </div>
        ${f.outcome === "closed" ? bizHtml() : ""}
        ${f.step === "when" && f.outcome === "absent" ? bandsHtml() : ""}
        ${(f.step === "greason" || f.step === "when") && cs.length ? `<div class="mcc-choices ${cs.length > 4 ? "two" : ""}">${cs.map((c, i) => `<button class="mcc-choice ${c.cls || ""}" data-c="${esc(c.k)}" data-l="${esc(c.label)}" aria-keyshortcuts="${i + 1}"><span class="mcc-key">${i + 1}</span><span>${esc(c.label)}${c.sub ? `<small>${esc(c.sub)}</small>` : ""}</span></button>`).join("")}</div>` : ""}
        ${f.step === "when" ? whenManualHtml(f) : ""}
        ${f.outcome === "apo" && f.apoWho ? `<p id="mccApoWho" class="mcc-note${f.apoOther ? " mcc-warn-tx" : ""}">担当になる FS：${esc(String(f.apoWho).split("・")[0])}${f.apoOther ? "（他チーム）" : ""}</p>` : ""}
        ${f.outcome === "apo" ? `<div id="mccApoNeed">${apoNeedHtml()}</div>` : ""}
        ${f.outcome === "doc_send" ? `<div class="mcc-next"><button class="mcc-chip" id="mccDocNow">DocRoomの資料とメールを確認</button></div>` : ""}
        ${f.outcome === "ban" || f.outcome === "single" ? `<div class="mcc-next">${f.banSent ? `チームの社員にアポ禁の申請依頼を<b>送りました</b>。` : `まだ社員に申請依頼を出していません。<button class="mcc-chip" id="mccBanNow" style="color:#b42318" title="先方に「もう連絡しないで」と言われたとき：チームの社員にアポ禁の申請を依頼する（承認されるまでは今までどおりかけられる。二重に送らないよう、送った後はこの表示になる）">${ICO.ban}社員に申請依頼</button>`}</div>` : ""}
        ${f.outcome === "inquiry" ? `<div class="mcc-next">${f.formSent ? `問い合わせフォームから<b>${esc(f.formSent)}</b>。` : "問い合わせフォームからは、まだ送っていません。"}<button class="mcc-chip" id="mccFormNow">${f.formSent ? "もう一度開く" : "フォームから送る"}</button></div>` : ""}
        ${f.step === "ready" ? `<div class="mcc-next" id="mccNextTx"><span id="mccNextMsg">${nextText()}</span>${AUTO.has(f.outcome) && f.outcome !== "closed" && !f.noRetry && f.gate.hours ? ` <button class="mcc-chip" id="mccNoRetry" ${f.nextAt ? "hidden" : ""}>掛け直しをやめる</button>` : ""}</div>
          ${f.outcome !== "callback_req" && f.outcome !== "closed" && f.outcome !== "redial" ? `<div class="mcc-chips">${laterChips().map(([l, dd]) => `<button class="mcc-chip" data-later="${dd.toISOString()}" data-ll="${esc(l)}" aria-pressed="${f.nextAt === dd.toISOString()}">${esc(l)}</button>`).join("")}${f.nextAt ? `<button class="mcc-chip" data-later="">時刻を外す</button>` : ""}</div>` : ""}
          ${f.outcome !== "apo" && f.outcome !== "redial" ? whenManualHtml(f) : ""}` : ""}
        ${P === "person" ? "" : '<div id="mccMemoSlot"></div>'}
        ${P === "person" ? '<div id="mccAsk"></div>' : ""}
        ${f.reach === "person" && f.outcome ? impInHtml() : ""}
        <div id="mccFill"></div>
        <div class="mcc-foot"><button class="mcc-btn primary big" id="mccRec" ${ready() ? "" : "disabled"} aria-keyshortcuts="Enter">${f.outcome === "redial" ? "記録してこの会社にとどまる" : "記録して次へ"}<span class="mcc-key" style="background:rgba(255,255,255,.18);color:#fff;border-color:transparent">Enter</span></button>
          <span class="hint" id="mccHint">${footHint()}</span></div>
      </div>`;
    if (P === "person") {
      if (memoEl.parentElement !== $("mccMemoPanel")) $("mccMemoPanel").append(memoEl);
    } else $("mccMemoSlot").replaceWith(memoEl);
    syncCallTools(); drawTalk(); paintZoom(); cm("paintSlot");   // コールモードのカウントダウン・止まった理由の1行（発信ボタンのすぐ下）
    if (memoFocus && !memoEl.closest("[hidden]")) { memoFocus.focus(); if (caret) memoFocus.setSelectionRange(caret[0], caret[1]); }
    // コールモード中は、入力の要らない結果（コールのみ・現在使われておりません）をプルダウンで選んだら、そのまま記録して次へ（2026-12-05 福井さん）。
    //   矢印キーで動かしただけのときは今までどおり記録しない（マウス・タップで選んだときだけ。うっかり次の会社へ進まないように）
    const rsel = $("mccRes"); if (rsel) { let byKey = false; rsel.addEventListener("keydown", () => { byKey = true; }); rsel.addEventListener("pointerdown", () => { byKey = false; });
      rsel.addEventListener("change", () => pickResult(rsel.value, rsel.selectedOptions[0] ? rsel.selectedOptions[0].textContent.replace(/^\d\. /, "") : "", !byKey && cm("on") === true)); }
    bindBiz();
    const rsn = $("mccReason"); if (rsn) rsn.addEventListener("change", () => { S.f.reason = rsn.value; S.f.step = rsn.value ? "ready" : "reason"; drawCenter(); queueFill(); });
    const c = $("mccCenter");
    c.querySelectorAll("[data-c]").forEach((b) => b.addEventListener("click", () => choose(b.dataset.c, b.dataset.l)));
    c.querySelectorAll("[data-band]").forEach((b) => b.addEventListener("click", () => pickBand(b.dataset.band)));
    const bk = $("mccBack"); if (bk) bk.addEventListener("click", back);
    const sk = $("mccSkip"); if (sk) sk.addEventListener("click", skip);
    $("mccDoc").addEventListener("click", sendDoc);
    const bkm = $("mccBook"); if (bkm) bkm.addEventListener("click", sendBook);
    const dn = $("mccDocNow"); if (dn) dn.addEventListener("click", sendDoc);
    const fn = $("mccFormNow"); if (fn) fn.addEventListener("click", sendForm);
    // 架電結果の「禁止」は、本人が全社フォームを送るのではなく、チームの社員に申請を依頼する（2026-12-07 福井さん）。窓口一本化は、メモの頭にその旨を付ける
    const bn = $("mccBanNow"); if (bn) bn.addEventListener("click", () => banRequestDialog({ reason: "先方から断り", memoHead: S.f && S.f.outcome === "single" ? "窓口一本化：" : "" }));
    const cn = $("mccConnect"); if (cn) cn.addEventListener("click", () => connect(true));
    bindFocus();
    if (showSlots) bindSlots($("mccSlots"));
    if (showSlots && (!S.slots || (S.slotsKind || "") !== slotKey())) loadSlots();
    $("mccRec").addEventListener("click", record);
    // 発信したら受付の段階へ。日程の候補もこの時点で裏で読んでおく（担当者につながったらすぐ出せるように）
    //   もう発信しているのに押されたとき（描き直す前の一瞬に、手の「かける」と自動の発信が重なったとき）は、2本目をかけない（2026-12-05 コールモード）
    //   押した瞬間に、ボタンの会社・番号が、いま出ている会社のものかを確かめる。違えば発信を止めて描き直す（2026-12-09 重大事故：別の会社にかかった）
    const wrongCo = (a) => !S.d || !S.f || String(S.d.lead.id) !== String(a.dataset.lead) || !ownPhone(S.d, ph);
    const stopWrong = (e) => { e.preventDefault(); e.stopImmediatePropagation(); toast("画面の切り替わり中だったので、発信を止めました。会社名と番号を確かめて、もう一度「かける」を押してください"); setTimeout(() => { drawLeft(); drawCenter(); }, 0); };
    const dial = $("mccDial"); if (dial) dial.addEventListener("click", (e) => { if (wrongCo(dial)) { stopWrong(e); return; } if (S.f.dialed) { e.preventDefault(); return; } S.f.phone = ph; if (!S.f.dialed) { S.f.dialed = true; S.f.dialAt = Date.now(); S.f.cm = cm("mark", !!S.f.cmAuto); cm("dialed"); zoomWatch(); paceTick(); S.f.talkManual = null; loadSlots(); setTimeout(() => { drawCenter(); drawTalk(); drawWork(); }, 0); } });
    // 発信ずみの表示は、1回押しただけではかけない（話している最中にうっかり押すと、もう1本かかってしまったため）。
    // 1回目で「もう一度押すとかけ直します」に変え、4秒以内にもう一度押したときだけかけ直す。
    const redial = $("mccRedial"); if (redial) { let armT = 0; redial.addEventListener("click", (e) => {
      if (wrongCo(redial)) { stopWrong(e); return; }
      if (redial.classList.contains("armed")) { clearTimeout(armT); redial.classList.remove("armed"); zoomWatch(); return; }
      e.preventDefault(); redial.classList.add("armed"); const lbl = redial.querySelector("span"), was = lbl.textContent;
      lbl.textContent = "切れていたら、もう一度押すとかけ直します";
      armT = setTimeout(() => { redial.classList.remove("armed"); lbl.textContent = was; }, 4000);
    }); }
    const hang = $("mccHang"); if (hang) hang.addEventListener("click", () => hangHelp(false));
    const nz = $("mccNoZoom"); if (nz) nz.addEventListener("click", () => { if (window.mcDial) window.mcDial.cancel(); S.f.zoomMiss = S.f.zoomMiss ? "" : "hand"; paintZoom(); });
    const am = $("mccApoMin"); if (am) am.addEventListener("change", () => changeApoMin(am.value));
    const apo = $("mccApo"); if (apo) { apo.addEventListener("input", () => {
      S.f.apoAt = apo.value; S.f.apoWho = ""; S.f.apoOther = false;
      $("mccApoWho")?.remove();
      c.querySelectorAll("[data-slot]").forEach((b) => b.setAttribute("aria-pressed", String(apo.value === toLocalInput(b.dataset.slot))));
      const times = $("mccSlotTime");
      if (times) times.selectedIndex = 0;
      refreshFoot();
    }); apo.addEventListener("keydown", (e) => { if (e.key === "Enter" && ready()) { e.preventDefault(); record(); } }); if (!memoFocus) setTimeout(() => apo.focus(), 0); }
    // 欄のどこを押してもカレンダーが開くようにする（2026-11-26 福井さん「追いかけ時間はすべてカレンダーから選べるように」。
    //   Chrome は右端の小さな印を押さないと開かないため。開けないブラウザでは今までどおり手で打てる）
    const source = $("mccCallbackSource");
    if (source) {
      // 不在のときは「相手の言葉」の欄を出さない（2026-12-01 福井さん）。欄が無くても動くようにしておく
      const quote = $("mccCallbackQuote");
      // 2択のチップ（2026-12-07 福井さん「日時を指定した人の UI をきれいに」）。値は今までどおり f.callbackSource の "self"/"customer"
      source.querySelectorAll("[data-cbsrc]").forEach((b) => b.addEventListener("click", () => {
        const v = b.dataset.cbsrc; f.callbackSource = v; f.customerQuote = "";
        source.querySelectorAll("[data-cbsrc]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        if (quote) { quote.value = ""; $("mccQuoteLabel").hidden = v !== "customer"; } refreshFoot();
      }));
      if (quote) quote.oninput = e => { f.customerQuote = e.target.value; refreshFoot(); };
    }
    const fho = $("mccFuHighOpt");
    if (fho) fho.addEventListener("click", () => { const on = !fuHighOn(f); f.fuHigh = on; fho.classList.toggle("on", on); fho.setAttribute("aria-pressed", String(on)); });
    const na = $("mccNextAt"); if (na) { na.addEventListener("click", () => { try { na.showPicker && na.showPicker(); } catch { /* 開けないときは手入力のまま */ } }); na.addEventListener("input", () => pickManual(na.value)); na.addEventListener("keydown", (e) => { if (e.key === "Enter" && S.f.nextAt && ready()) { e.preventDefault(); record(); } }); }
    const nr = $("mccNoRetry"); if (nr) nr.addEventListener("click", () => { S.f.noRetry = true; drawCenter(); });
    c.querySelectorAll("[data-later]").forEach((b) => b.addEventListener("click", () => { S.f.nextAt = b.dataset.later; S.f.nextLabel = b.dataset.ll || ""; S.f.noRetry = !b.dataset.later ? S.f.noRetry : false; drawCenter(); }));
    drawFill(); queueFill(); drawAsk(); bindImp(); drawOwner();
  }
  // ---- 足りない情報を聞く（2026-11-30 福井さん Item 15「架電画面で足りないものを聞く」）----
  //   開いた会社の未確認の項目のうち、アポに効く順に最大2問だけを、担当者につながったら中央に出す（入力を増やしすぎない「引き算」）。
  //   押すとその場で保存し、ヒアリングにも入る（SF には記録のときに今までの流れで書く）。聞けなければ何もしなくてよい。
  //   数字キーは架電結果に使っているので、ここはワンタッチのボタンだけにする
  async function loadAsk(id) {
    S.ask = { id, items: [], done: {}, multi: {} };
    try { const j = await api(`/api/mccall/leads/${id}/fill-ask`); if (S.ask && S.ask.id === id) { S.ask.items = j.items || []; drawAsk(); } } catch { /* 聞けなくても架電は続けられる */ }
  }
  function drawAsk() {
    const box = $("mccAsk"); if (!box) return;
    // アポ獲得を選んだあとは出さない（すぐ下の「アポに必要なヒアリング」と聞くことが重なり、中央がはみ出すため。2026-12-06 オーナー決定「3列ともスクロールなし」）。
    //   結果をほかに変えると、また出る（聞けた分は消えない）
    if (S.f && S.f.outcome === "apo") { box.innerHTML = ""; return; }
    const a = S.ask; const items = a && S.d && a.id === S.d.lead.id ? a.items.filter((it) => !a.done[it.k]) : [];
    if (!items.length) { box.innerHTML = a && Object.keys(a.done).length ? '<p class="mcc-note mcc-ask-ok">聞けたことを入れました</p>' : ""; return; }
    const chip = (k, v, l = v, pressed = false) => `<button type="button" class="mcc-chip" data-ask="${esc(k)}" data-v="${esc(JSON.stringify(v))}" aria-pressed="${pressed}">${esc(l)}</button>`;
    const ctl = (it) => {
      const ai = it.ai != null ? `<button type="button" class="mcc-chip mcc-ask-ai" data-ask="${esc(it.k)}" data-v="${esc(JSON.stringify(it.ai))}" title="前の通話の文字起こしから拾った候補です。確かめてから押してください">候補：${esc(Array.isArray(it.ai) ? it.ai.join("・") : it.ai)}</button>` : "";
      if (it.type === "choice") return ai + it.opts.map((v) => chip(it.k, v)).join("");
      if (it.type === "month") return ai + `<select class="mcc-sel mcc-ask-sel" data-asksel="${esc(it.k)}" aria-label="${esc(it.label)}"><option value="">月を選ぶ</option>${it.opts.map((v) => `<option>${esc(v)}</option>`).join("")}</select>`;
      if (it.type === "num") return ai + `<input class="mcc-sel mcc-ask-num" type="number" min="1" max="99999" data-asknum="${esc(it.k)}" placeholder="人数" aria-label="${esc(it.label)}"><button type="button" class="mcc-chip" data-askput="${esc(it.k)}">入れる</button>${chip(it.k, it.none)}`;
      if (it.type === "multi") { const sel = a.multi[it.k] || [];
        return ai + it.opts.map((v) => `<button type="button" class="mcc-chip" data-askm="${esc(it.k)}" data-v="${esc(v)}" aria-pressed="${sel.includes(v)}">${esc(v)}</button>`).join("")
          + `<button type="button" class="mcc-chip" data-askmput="${esc(it.k)}" ${sel.length ? "" : "disabled"}>入れる</button>${chip(it.k, [it.none], it.none)}`; }
      return "";
    };
    box.innerHTML = `<div class="mcc-ask" aria-label="足りない情報">
      ${items.map((it) => `<div class="mcc-ask-q"><span>${esc(it.q || it.label)}</span><div class="mcc-chips">${ctl(it)}</div></div>`).join("")}</div>`;
    const id = a.id;
    const send = async (k, v) => {
      try { const j = await post(`/api/mccall/leads/${id}/fill`, { k, v, via: "call" }); if (S.d && S.d.lead.id === id && j.hearing) { S.d.lead.hearing = j.hearing; S.cache.delete(id); if (S.f) (S.f.hand ||= new Set()).add(k); } a.done[k] = true; drawAsk(); }
      catch (e) { toast(`入れられませんでした：${e.message}`); }
    };
    box.querySelectorAll("[data-ask]").forEach((b) => b.addEventListener("click", () => send(b.dataset.ask, JSON.parse(b.dataset.v))));
    box.querySelectorAll("[data-asksel]").forEach((s) => s.addEventListener("change", () => { if (s.value) send(s.dataset.asksel, s.value); }));
    box.querySelectorAll("[data-askput]").forEach((b) => b.addEventListener("click", () => { const i = box.querySelector(`[data-asknum="${CSS.escape(b.dataset.askput)}"]`); if (i && i.value) send(b.dataset.askput, i.value); else i && i.focus(); }));
    box.querySelectorAll("[data-asknum]").forEach((i) => i.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); if (i.value) send(i.dataset.asknum, i.value); } }));
    box.querySelectorAll("[data-askm]").forEach((b) => b.addEventListener("click", () => { const k = b.dataset.askm, x = a.multi[k] || []; a.multi[k] = x.includes(b.dataset.v) ? x.filter((y) => y !== b.dataset.v) : [...x, b.dataset.v]; drawAsk(); }));
    box.querySelectorAll("[data-askmput]").forEach((b) => b.addEventListener("click", () => send(b.dataset.askmput, a.multi[b.dataset.askmput] || [])));
  }
  // タブや架電結果を変えても書いたメモが残るよう、会社が変わったときだけ作り直す。
  function drawMemo() {
    const box = memoEl; if (!box) return;
    if (!S.d || !S.f) { box.innerHTML = ""; box._f = null; return; }
    if (box._f === S.f && box.querySelector("#mccMemo")) return;
    box._f = S.f;
    box.innerHTML = `<label class="mcc-field mcc-memo" title="Ctrl+Enter で記録">架電メモ<textarea id="mccMemo" placeholder="話したこと、次に確認すること（例：6月から検討・27卒は5名採用予定・担当者メール：yamada@example.jp）">${esc(S.f.memo)}</textarea></label>
      <div class="mcc-memofx" id="mccMemoFx" hidden aria-live="polite"></div>`;
    const m = box.querySelector("#mccMemo");
    if (S.f.memo) queueMemoFx(0);
    m.addEventListener("input", () => {
      S.f.memo = m.value;
      // 書きかけは会社ごとに残す（記録する前に別の会社へ移っても、戻ったら続きから書ける）
      const id = S.d && S.d.lead.id; if (id) { if (m.value) ls.set(memoKey(id), m.value); else ls.del(memoKey(id)); }
      const values = readHearingMemo(m.value);
      if (JSON.stringify(values) !== JSON.stringify(S.f.memoHearing)) {
        S.f.memoHearing = values;
        if (phase() === "person") { drawWork(); hRefresh(); }
      }
      queueFill(); queueMemoFx();
    });
  }
  // 架電メモから会社の情報が変わるところの下書き（2026-12-22 福井さん）。書くのは記録したときで、ここは何が変わるかを見せるだけ。
  //   読み方はサーバー（server/mcmemofacts.js）の1か所。打つのが止まってから0.7秒後に1回だけ聞く（打つたびには呼ばない）
  let memoFxTimer = 0;
  function queueMemoFx(ms = 700) { clearTimeout(memoFxTimer); memoFxTimer = setTimeout(loadMemoFx, ms); }
  async function loadMemoFx() {
    const box = $("mccMemoFx"); if (!box || !S.d || !S.f) return;
    const L = S.d.lead, memo = S.f.memo || "", hand = handList();
    if (!memo.trim()) { box.hidden = true; box.innerHTML = ""; box._sig = ""; return; }
    const sig = `${L.id}|${hand.join(",")}|${memo}`; if (box._sig === sig) return; box._sig = sig;
    try {
      const j = await post(`/api/mccall/leads/${L.id}/memo-facts/preview`, { memo, hearHand: hand, callbackId: S.f.callbackId, inbound: isInbound(L.id) ? S.inbound.id : null });
      if (!S.d || S.d.lead.id !== L.id || box._sig !== sig) return;
      const ch = j.changes || []; const cut = (v) => (String(v).length > 28 ? `${String(v).slice(0, 27)}…` : String(v));
      box.hidden = !ch.length;
      box.innerHTML = ch.length ? `<b>記録すると会社の情報を更新</b>${ch.map((c) => `<span title="メモの「${esc(c.why)}」から読みました">${esc(c.label)}：${c.from ? `<s>${esc(cut(c.from))}</s>→` : ""}<em>${esc(cut(c.to))}</em></span>`).join("")}` : "";
    } catch { box.hidden = true; }
  }
  // 右の「聞けたこと」の欄：受付と話している間は受付で聞けたこと、担当者につながったらヒアリング（2026-11-23 福井さん）。
  //   今まで中央で結果を選んだあとに出ていたので、不在（押した瞬間に記録）では担当者名・いる時間を入れる場所がなかった
  function drawWork() {
    const box = $("mccWork"); if (!box) return;
    const P = phase(); if (!S.d || !S.f || P === "pre") { box.innerHTML = ""; return; }
    const f = S.f, L = S.d.lead;
    box.innerHTML = P === "person" ? hearingHtml()
      : `<h3>受付で聞けたこと<small>欄を離れると保存</small></h3><div class="mcc-gateform" aria-label="受付で聞けたこと">
        <label class="mcc-field">担当者の名前<input id="mccGName" value="${esc(f.gate.name || (L.gate && L.gate.name) || "")}" autocomplete="off" /></label>
        <label class="mcc-field">直通・内線<input id="mccGDirect" value="${esc(f.gate.direct || (L.gate && L.gate.direct) || "")}" autocomplete="off" inputmode="tel" /></label></div>`;
    // 「いる時間」の午前・昼・午後・夕方ボタンは消した（2026-11-30 福井さん。7人に出て4日で一度も押されなかった）。
    //   前に入れた「いる時間」は消さず、左の担当者の下にそのまま出る
    // ヒアリング：選ぶ項目は押すだけ。書く項目は欄を離れたら保存（記録を押す前に別の会社へ移っても消えないように）
    box.querySelectorAll("[data-hn]").forEach((b, i) => b.addEventListener("click", () => {
      toggleNeed(b.dataset.hn, b.dataset.v); saveHearing(); queueFill(); drawWork(); hRefresh();
      box.querySelectorAll("[data-hn]")[i]?.focus({ preventScroll: true });
    }));
    box.querySelectorAll("[data-hk]").forEach((i) => { const k = i.dataset.hk; i.addEventListener("input", () => { S.f.hearing[k] = i.value; queueFill(); hRefresh(); }); i.addEventListener("blur", saveHearing); });
    // 「その他」の自由記入：「／」は区切りに使うので入れさせない。40字で切る（画面の maxlength と同じ）
    box.querySelectorAll("[data-hother]").forEach((i) => i.addEventListener("input", () => {
      const p = needParse(hv("need")); p.other = i.value.replace(/[／]/g, "").slice(0, 40); S.f.editedNeed.add("pains");
      S.f.hearing.need = needText(p); queueFill(); hRefresh();
    }));
    box.querySelectorAll("[data-hother]").forEach((i) => i.addEventListener("blur", saveHearing));
    box.querySelectorAll("[data-hselect]").forEach((select) => select.addEventListener("change", () => {
      const k = select.dataset.hselect;
      // 採用管理ツール：「利用している」のままなら選んだツール名を残す。「利用していない」にしたら名前は消える
      S.f.hearing[k] = k === "ats" ? atsJoinC({ state: select.value, name: atsSplitC(hv("ats")).name }) : select.value;
      saveHearing(); queueFill(); atsRedraw(); hRefresh();
    }));
    bindAts();
    const hb = box.querySelector("#mccHMail"); if (hb) hb.addEventListener("click", sendHearMail);
    // 受付で聞けたことは、欄を離れたら自動で保存（「保存」ボタンを押し忘れて消えることがないように）
    [["mccGName", "name"], ["mccGDirect", "direct"]].forEach(([id, k]) => { const i = $(id); if (!i) return; i.addEventListener("input", () => { S.f.gate[k] = i.value; queueFill(); }); i.addEventListener("blur", saveGate); });
  }
  // SF に入る項目（2026-11-20 福井さん「ASUMO のように架電内容から自動でリード情報を埋める」）：
  //   書いた内容（ヒアリング・受付で聞けたこと・断り理由・メモ）から、SF のリードに入る項目を記録の前に下書きとして見せる。
  //   空の項目を埋めるもの・ヒアリング欄で選んだ値は最初からチェック、メモから読んだ書き換えや担当者・メールの書き換えは人がチェックしたときだけ入る。
  //   入った数は「レポート」でリストへの貢献として数える（アポが取れなくても評価できるように）
  let fillTimer = null;
  function queueFill(ms = 600) { clearTimeout(fillTimer); fillTimer = setTimeout(loadFill, ms); }
  async function loadFill() {
    if (!S.d || !S.f) return; const L = S.d.lead; const f = S.f;
    const gate = { name: f.gate.name || (L.gate && L.gate.name) || "", direct: f.gate.direct || (L.gate && L.gate.direct) || "" };
    const body = { reach: f.reach, outcome: f.outcome, reason: f.reason, memo: f.memo, gate, hearing: f.reach === "person" ? hearingBody() : null };
    const sig = JSON.stringify(body); if (S.fill && S.fill.leadId === L.id && S.fill.sig === sig) return;
    S.fill = { ...(S.fill && S.fill.leadId === L.id ? S.fill : { plan: [], note: "" }), leadId: L.id, sig };
    try { const j = await post(`/api/mccall/leads/${L.id}/sf-fill/preview`, body); if (!S.d || S.d.lead.id !== L.id || S.fill.sig !== sig) return; S.fill = { leadId: L.id, sig, plan: j.plan || [], note: j.note || "" }; }
    catch (e) { if (S.fill && S.fill.sig === sig) S.fill = { leadId: L.id, sig, plan: [], note: `SF に入る項目を出せませんでした：${e.message}` }; }
    drawFill();
  }
  const FILL_KIND = { new: ["新規", "new"], update: ["更新", "upd"], add: ["追記", "add"], same: ["SF と同じ", "same"] };
  const fillOn = (p) => (Object.prototype.hasOwnProperty.call(S.f.picks, p.api) ? S.f.picks[p.api] : p.on);
  function drawFill() {
    const box = $("mccFill"); if (!box || !S.f) return;
    // 結果を選ぶまでは出さない（通話中にメモの下へ割り込んで、トークを押し下げないように）
    if (S.f.step === "reach") { box.innerHTML = ""; return; }
    const F = S.fill && S.d && S.fill.leadId === S.d.lead.id ? S.fill : null;
    // 人の判断が要る行（最初はチェックが外れている＝メモから読んだ書き換え・担当者やメールの書き換え）があるときだけ出す。
    //   ほかの行は、いま押したばかりの値をもう一度見せているだけで、記録を下へ押し下げていた（2026-11-23 福井さん）。出さなくても記録すると入る
    //   アポのヒアリングで SF と違う担当者・メールを書き換える行（sure）は、最初からチェックが入るが、SF の今の値と並べて見せる（外すこともできる。2026-11-30）
    const ask = F ? F.plan.filter((p) => p.kind !== "same" && (!p.on || (p.sure && p.kind === "update"))) : [];
    if (!F || (!ask.length && !/できませんでした/.test(F.note || ""))) { box.innerHTML = ""; return; }
    const auto = F.plan.filter((p) => p.kind !== "same" && p.on && fillOn(p) && !ask.includes(p)).length;
    box.innerHTML = `<div class="mcc-fill" aria-label="SF に入れるか選ぶ項目">
      <div class="mcc-fill-h"><b>SF に入れるか選んでください</b><small>チェックした項目だけ SF のリードに入ります${auto ? `（ほかの ${auto}項目は自動で入ります）` : ""}</small></div>
      ${F.note ? `<p class="mcc-note">${esc(F.note)}</p>` : ""}
      ${ask.map((p) => { const [kl, kc] = FILL_KIND[p.kind] || [p.kind, ""]; const same = p.kind === "same";
        return `<label class="mcc-fill-r ${kc}" title="読み取ったところ：${esc(p.why)}"><input type="checkbox" data-fill="${esc(p.api)}" ${same ? "disabled" : fillOn(p) ? "checked" : ""} />
          <span class="k">${esc(p.label)}</span><span class="v">${esc(p.value)}${p.kind === "update" && p.cur ? `<small>今の SF：${esc(p.cur)}</small>` : ""}</span><span class="mcc-fill-b ${kc}">${kl}</span></label>`; }).join("")}
    </div>`;
    box.querySelectorAll("[data-fill]").forEach((c) => c.addEventListener("change", () => { S.f.picks[c.dataset.fill] = c.checked; drawFill(); }));
  }
  // ヒアリング（2026-11-23 福井さん「必須ヒアリングを埋めないとアポを取れないように」）：ASUMO の28項目（担当者の基本3・必須7・追加18）。
  //   項目・選択肢・出し分けはサーバー（server/mchearing.js）から meta.hearItems で受け取る（画面とサーバーで食い違わないように）。
  //   前に聞いた値を最初から入れておき、変わったところだけ直せばよいようにする。担当者の名前・メール・電話は、
  //   ヒアリング欄が空なら受付で聞いた名前・会社の情報・かけた番号を入れておく（同じことを2回打たなくてよいように）
  // 前の型の項目（group:"old"）は画面で聞かない（2026-12-01 福井さん「カレンダーのヒヤリングの型にそろえて」）。値はサーバーに残る
  const HI = () => ((S.meta && S.meta.hearItems) || []).filter((x) => x.group !== "old");
  const HIk = (k) => HI().find((x) => x.k === k) || null;
  const KANJI = /[㐀-鿿豈-﫿々]/;
  const MAILRE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
  const PLACEHOLDER = /^(ご?担当者?様?|採用(ご)?担当(者)?様?|人事(ご)?担当(者)?様?|不明|なし|\[\[Unknown\]\]|unknown)$/i;
  const realNm = (v) => { const s = String(v || "").trim(); return s && !PLACEHOLDER.test(s) ? s : ""; };
  const MEMO_LABELS = {
    name: ["担当者名", "担当者", "採用担当"], mail: ["担当者メールアドレス", "メールアドレス", "メール", "連絡先メール"],
    tel: ["担当者の直通", "担当者の電話番号", "直通電話", "直通", "担当者携帯"],
    contact: ["説明会・面接の参加人数", "説明会参加人数", "説明会参加", "接触"], target: ["採用目標人数", "採用目標", "採用予定人数"],
    hired: ["内定承諾数", "内定承諾", "採用実績人数", "採用実績"],
    when: ["検討開始時期", "検討時期"],
    start28: ["28卒の選考開始時期", "次卒の選考開始", "選考開始予定時期", "選考開始時期", "選考開始", "選考時期"],
    source28: ["28卒の母集団形成", "母集団形成手法", "母集団形成の方法", "母集団形成"],
    line: ["LINEの利用", "LINE"], ats: ["採用管理ツール", "ATS"], atsRenew: ["ATSの更新時期", "更新時期"],
    need_pains: ["27卒の課題", "採用課題", "困りごと", "課題"],
  };
  const memoMail = (v) => /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(v) && !/@(?:neo-career|neocareer|c-career)\./i.test(v);
  function memoFieldValue(it, raw) {
    const v = raw.trim();
    if (!v) return null;
    if (it.type === "mail") {
      const address = v.replace(/\s*です$/, "");
      return memoMail(address) ? address : null;
    }
    if (it.type === "tel") {
      const digits = v.replace(/[-\s()]/g, "");
      return /^(?:0\d{9,10}|\+81\d{9,10})$/.test(digits) ? v : null;
    }
    if (it.k === "name") {
      const name = v.replace(/\s*です$/, "").replace(/\s*(?:様|さん)$/, "");
      if (/(?:不明|不在|未確認|未定|確認中|聞けず|後日|拒否|異動|退職|変更|予定)/.test(name)) return null;
      return /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー・ ]{1,16}$/u.test(name) && KANJI.test(name) && realNm(name) ? name : null;
    }
    if (it.type === "num") {
      const match = /^(?:約\s*)?(\d{1,6}|\d{1,3}(?:,\d{3}){1,2})\s*(?:人|名|回)?$/.exec(v);
      const number = match ? Number(match[1].replace(/,/g, "")) : NaN;
      return number < 1e6 ? String(number) : null;
    }
    if (it.type === "month") {
      if (/^(?:未定|まだ未定)$/.test(v)) return "未定";
      const month = Number(/^(\d{1,2})月(?:から|に開始|開始|予定)?$/.exec(v)?.[1]);
      return month >= 1 && month <= 12 ? `${month}月` : null;
    }
    if (it.type === "choice") {
      if (it.k === "budget3m" && /^(?:あり|有り|有|ある)$/.test(v)) return it.opts[0];
      if (it.k === "budget3m" && /^(?:なし|無し|無|ない|無い)$/.test(v)) return it.opts[1];
      return it.opts.find((o) => o.normalize("NFKC") === v) || null;
    }
    if (it.type === "need") {
      const opts = needOpts()[it.part] || [];
      const aliases = opts.map((option) => [option.normalize("NFKC"), option]);
      if (opts.includes("パート・アルバイト")) aliases.push(["パート", "パート・アルバイト"], ["アルバイト", "パート・アルバイト"]);
      if (opts.includes("高卒")) aliases.push(["高校", "高卒"]);
      aliases.sort(([a], [b]) => b.length - a.length);
      const picked = new Set();
      let rest = v;
      while (rest) {
        const choice = aliases.find(([label]) => rest.startsWith(label) && /^(?:\s*[・、/]|$)/.test(rest.slice(label.length)));
        if (!choice) return null;
        const [label, option] = choice;
        picked.add(option);
        rest = rest.slice(label.length).replace(/^\s*[・、/]\s*/, "");
      }
      return picked.size > 1 && picked.has("特に困っていない") ? null : opts.filter((o) => picked.has(o));
    }
    const limit = it.type === "long" ? 1000 : 200;
    return v.length <= limit ? v : null;
  }
  function readHearingMemo(memo) {
    const labels = HI().flatMap((it) => [it.label, ...(MEMO_LABELS[it.k] || [])].map((label) => [label.normalize("NFKC"), it]));
    labels.sort(([a], [b]) => b.length - a.length);
    const found = new Map();
    const add = (key, value) => {
      if (found.has(key) && JSON.stringify(found.get(key)) !== JSON.stringify(value)) found.set(key, null);
      else found.set(key, value);
    };
    // ラベルのある記述と単独のメールだけを拾い、同じ項目に別の値があれば入力を見送る。
    for (const line of memo.split(/[\r\n。；;]|、(?=\s*[^、：:\r\n]{2,24}[：:])/)) {
      const text = line.trim().replace(/^[・•\-①-⑳㉑-㉖]\s*/, "").normalize("NFKC");
      if (memoMail(text)) { add("mail", text); continue; }
      const field = labels.find(([label]) => text.startsWith(label) && /^(?:\s*[:=]|は|\s|\d)/.test(text.slice(label.length)));
      if (!field) continue;
      const [label, it] = field;
      const raw = text.slice(label.length).replace(/^(?:\s*[:=]\s*|は\s*|\s+)/, "");
      add(it.k, memoFieldValue(it, raw));
    }
    return Object.fromEntries([...found].filter(([, value]) => value != null));
  }
  function hDefault(k) {
    const L = S.d && S.d.lead; if (!L || !S.f) return ""; const I = L.info || {};
    // 名前は、今日受付で聞いた名前 → SF のリードの今の担当者 → 元のデータの担当者の順（元のデータは古いことが多く、SF と違う名前が入っていた。2026-11-30）
    if (k === "name") return realNm(S.f.gate.name || (L.gate && L.gate.name)) || realNm(S.d.sfNow && S.d.sfNow.person) || realNm(L.person);
    // ヒアリング欄が空なら、左の欄と同じ順のメール（MOCHICALL で直した値 → SF → 元のデータ）の先頭を入れておく
    if (k === "mail") return (((S.d && S.d.mails) || []).find((m) => m.src !== "hear") || {}).addr || I.email || ((I.contacts || []).find((c) => c.email) || {}).email || "";
    if (k === "tel") return S.f.phone || L.phone || "";
    return "";
  }
  const storedHearing = (k) => {
    const value = S.f.hearing[k] || S.d?.lead.hearing?.[k];
    return value != null && value !== "" ? String(value) : hDefault(k);
  };
  // 架電メモに書いた値は、前に入っていた値より新しいので上書きする（2026-12-22 福井さん「メモで上書き」）。この通話で手で直した欄だけはメモより先
  const memoValue = (k) => !Object.hasOwn(S.f.hearing, k) ? S.f.memoHearing[k] || "" : "";
  const hv = (k) => k === "need" ? hearingNeed() : memoValue(k) || storedHearing(k) || "";
  // この通話で手で入れた・直した欄（記録のときに送り、サーバーがメモで上書きしないようにする）。
  //   ヒアリング欄は欄を離れると保存されるので、サーバーは「前の値と違うか」では手で直したかを見分けられない
  const handList = () => [...new Set([...Object.keys(S.f.hearing || {}), ...(S.f.editedNeed && S.f.editedNeed.size ? ["need"] : []), ...(S.f.hand || [])])];
  // 採用管理ツールの値は「利用している：HRMOS」の形（server/mchearing.js の atsSplit と同じ。名前は「／」を除いて20字まで）
  const atsSplitC = (v) => { const m = /^(利用している|利用していない)(?:：(.*))?$/.exec(String(v || "").trim()); return m ? { state: m[1], name: m[1] === "利用している" ? String(m[2] || "").replace(/[／\s]+/g, " ").trim().slice(0, 20) : "" } : { state: "", name: "" }; };
  const atsJoinC = (a) => a.state === "利用している" && a.name ? `利用している：${a.name}` : a.state || "";
  function atsNameHtml(it) {
    const a = atsSplitC(hv("ats")); if (a.state !== "利用している") return "";
    const names = it.names || []; const other = !!a.name && !names.includes(a.name);
    const chips = names.map((n) => `<button type="button" class="mcc-chip" data-atsn="${esc(n)}" aria-pressed="${a.name === n}">${esc(n)}</button>`).join("");
    return `${chips}<button type="button" class="mcc-chip" data-atsn="その他" aria-pressed="${other || a.name === "その他"}">その他</button>`
      + (other || a.name === "その他" ? `<label class="mcc-field mch-atsother">ツール名（20字まで）<input type="text" maxlength="20" data-atsother value="${esc(other ? a.name : "")}" autocomplete="off"></label>` : "");
  }
  function hShown(it) { const s = it.show; if (!s) return true; const v = hv(s.k); if (s.lt != null) return v !== "" && Number(v) < s.lt; return v === s.eq || v.startsWith(s.eq + "："); }
  // 聞けたか（サーバーの valueText と同じ見方。前に自由に書いた採用ニーズの文は課題感に数える）
  function hFilled(it) {
    if (it.type !== "need") return hv(it.k) !== "";
    const p = needParse(hv("need")); return it.part === "who" ? p.who.length > 0 : p.pains.length > 0 || (!!hv("need") && !p.who.length);
  }
  // アポにしてよいか（サーバーの apoCheck と同じ決まり。サーバーでも同じことを確かめて断る）
  function apoCheckC() {
    const block = [], warn = [];
    const name = realNm(hv("name")) || realNm(hDefault("name"));
    if (!name || !KANJI.test(name)) block.push({ key: "name", label: name ? "担当者名（漢字で）" : "担当者名" });
    if (!MAILRE.test(hv("mail").trim())) block.push({ key: "mail", label: "メールアドレス" });
    if (hv("tel").normalize("NFKC").replace(/[^0-9]/g, "").length < 9) block.push({ key: "tel", label: "電話番号" });
    // 「ヒアリングできなかった（メールで聞く）」を選んだアポは、必須の7項目を問わない（2026-12-15 福井さん。サーバーの apoCheck の byMail と同じ）
    if (!(S.f && S.f.hearByMail)) for (const it of HI()) if (it.group === "req" && hShown(it) && !hFilled(it)) block.push({ key: it.k, label: it.label });
    // 予算が無いときに止める決まり・優先課題の知らせは、2026-12-01 の型で聞かなくなったのでやめた（サーバーの apoCheck と同じ）
    const budgetBlocked = "";
    return { block, warn, budgetBlocked };
  }
  // ヒアリング欄の担当者氏名・メールが SF のリードと違うときの一言（2026-11-30 福井さん「アポとるときに担当者とメールアドレスが SF と違う場合がある」）。
  //   違うまま気づかずにアポにしないよう、SF の今の値を並べて出す。アポにすると SF の方を書き換える（SF に入るか選ぶ欄でチェックを外せる）
  const sq = (v) => String(v || "").normalize("NFKC").replace(/[\s様]/g, "").toLowerCase();
  function sfDiff(k) {
    const n = S.d && S.d.sfNow; if (!n || (k !== "name" && k !== "mail")) return "";
    const sv = k === "name" ? n.person : n.email, v = k === "name" ? realNm(hv("name")) : hv("mail").trim();
    if (!sv || !v) return "";
    const same = k === "name" ? sq(sv).startsWith(sq(v)) || sq(v).startsWith(sq(sv)) : sq(sv) === sq(v);
    return same ? "" : `SF と違います（SF：${sv}）`;
  }
  function hFieldHtml(it) {
    const req = it.group === "basic" || it.group === "req"; const lab = `${it.no ? `<span class="no">${esc(it.no)}</span>` : ""}${esc(it.label)}${req ? '<span class="mch-req">必須</span>' : ""}`;
    const tip = it.hint ? ` title="${esc(it.hint)}"` : "";
    const labelId = `mccHLabel-${esc(it.k)}`;
    const fromMemo = it.type === "need" ? memoNeed(it.part) : memoValue(it.k);
    const row = (inner, cls = "") => `<div class="mch-row ${cls}" data-hrow="${esc(it.k)}"${hShown(it) ? "" : " hidden"}${tip}><div><div class="mch-l" id="${labelId}">${lab}</div><small class="mch-from-memo"${fromMemo ? "" : " hidden"}>メモから入力</small>${it.k === "name" || it.k === "mail" ? `<small class="mch-sfdiff" data-sfdiff="${esc(it.k)}"${sfDiff(it.k) ? "" : " hidden"}>${esc(sfDiff(it.k))}</small>` : ""}</div><div class="mch-v">${inner}</div></div>`;
    const labelled = `aria-labelledby="${labelId}"`;
    if (it.type === "need") return row(`<div role="group" ${labelled}>${needChips(it.part)}</div>`);
    if (it.type === "choice" || it.type === "month") {
      const opts = it.type === "month" ? [...Array.from({ length: 12 }, (_, i) => `${i + 1}月`), "未定"] : it.opts;
      const v = it.names ? atsSplitC(hv(it.k)).state || hv(it.k) : hv(it.k);   // 採用管理ツールは「利用している：HRMOS」でも選択は「利用している」
      const nameBox = it.names ? `<div class="mch-atsname" data-atsname>${atsNameHtml(it)}</div>` : "";
      return row(`<select class="mcc-sel" data-hselect="${esc(it.k)}" ${labelled}><option value="" disabled ${opts.includes(v) ? "" : "selected"}>${esc(v || "選択してください")}</option>${opts.map((o) => `<option value="${esc(o)}" ${v === o ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>${nameBox}`);
    }
    if (it.type === "long") return row(`<textarea data-hk="${esc(it.k)}" ${labelled} placeholder="${esc(it.hint || "")}">${esc(hv(it.k))}</textarea>`);
    const t = it.type === "num" ? ' inputmode="numeric"' : it.type === "tel" ? ' inputmode="tel"' : it.type === "mail" ? ' type="email"' : "";
    return row(`<input data-hk="${esc(it.k)}" ${labelled} value="${esc(hv(it.k))}"${t} autocomplete="off" placeholder="${esc(it.unit || it.hint || "")}" />`, it.type === "num" ? "num" : "");
  }
  function hStatHtml() {
    const ck = apoCheckC();
    // 予算が無いときは「あと何項目」ではなく、アポにしない理由をそのまま出す（埋めればよい話ではないため）
    return `<div class="mch-stat ${ck.block.length || ck.budgetBlocked ? "ng" : "ok"}">${ck.budgetBlocked ? `<small>${esc(ck.budgetBlocked)}</small>` : ""}${ck.block.length ? `アポに必要な項目は <b>あと ${ck.block.length} 件</b>` : ck.budgetBlocked ? "" : "<b>アポに必要な項目がそろいました</b>"}</div>
      ${ck.warn.map((w) => `<p class="mch-warn">${esc(w)}</p>`).join("")}`;
  }
  // ページはカレンダーに書く型の見出し（server/mchearing.js の HEAR_SECS）の順にまとめる（2026-12-01 福井さん）
  const inSec = (...ks) => (it) => ks.includes(it.sec);
  const HEARING_PAGES = [
    ["基本情報・27卒採用状況（必須）", inSec("basic", "y27")],
    ["検討時期・28卒（できれば）", inSec("when", "y28")],
    ["LINE・ATS・経緯・担当者情報（任意）", inSec("tool", "why", "who")],
  ];
  function hearingHtml() {
    return `<div id="mccHStat" aria-live="polite">${hStatHtml()}</div>
      <div class="mcc-gateform mcc-hearing mch" aria-label="ヒアリング">
        ${HEARING_PAGES.map(([label, includes], i) => `<div data-hpage="${i}"><h4 class="mch-sechead">${label}</h4>${HI().filter(includes).map(hFieldHtml).join("")}</div>`).join("")}
        <button class="mcc-btn" id="mccHMail" type="button">${ICO.mail}聞けなかったことをメールで聞く</button>
      </div>`;
  }
  // 2026-12-07 福井さん：ヒアリングは全項目を縦1列に並べてスクロールにした。ページ切り替えはなく、該当の項目までスクロールして入力欄にフォーカスする
  function focusHearing(key) {
    showCallTool("mccWork");
    const row = $("mccWork").querySelector(`[data-hrow="${CSS.escape(key)}"]`);
    if (!row || row.hidden) return;
    row.scrollIntoView({ block: "center" });
    row.querySelector("input, select, textarea, button")?.focus({ preventScroll: true });
  }
  // 入力のたびに描き直すと書いている欄から抜けてしまうので、出し分けとアポの判定だけを差し替える
  // 採用管理ツール名のチップ（押すと名前が入る・もう一度押すと外れる）。「その他」は横に20字までの自由記入
  function atsRedraw() { const it = HIk("ats"), b = it && $("mccWork") && $("mccWork").querySelector("[data-atsname]"); if (b) { b.innerHTML = atsNameHtml(it); bindAts(); } }
  function bindAts() {
    const box = $("mccWork"); if (!box) return;
    const put = (name) => { S.f.hearing.ats = atsJoinC({ state: "利用している", name }); };
    box.querySelectorAll("[data-atsn]").forEach((b) => b.addEventListener("click", () => {
      const cur = atsSplitC(hv("ats")).name; const n = b.dataset.atsn;
      put(cur === n ? "" : n); saveHearing(); queueFill(); atsRedraw(); hRefresh();
      box.querySelector(`[data-atsn="${n}"]`)?.focus({ preventScroll: true });
    }));
    box.querySelectorAll("[data-atsother]").forEach((i) => {
      i.addEventListener("input", () => { put(i.value.replace(/[／]/g, "").slice(0, 20).trim() || "その他"); queueFill(); hRefresh(); });
      i.addEventListener("blur", saveHearing);
    });
  }
  function hRefresh() {
    const box = $("mccWork"); if (box) box.querySelectorAll("[data-hrow]").forEach((r) => {
      const it = HIk(r.dataset.hrow); if (!it) return;
      r.hidden = !hShown(it);
      r.querySelector(".mch-from-memo").hidden = !(it.type === "need" ? memoNeed(it.part) : memoValue(it.k));
      const sd = r.querySelector("[data-sfdiff]"); if (sd) { const t = sfDiff(it.k); sd.textContent = t; sd.hidden = !t; }
    });
    const st = $("mccHStat"); if (st) st.innerHTML = hStatHtml();
    const an = $("mccApoNeed"); if (an) an.innerHTML = apoNeedHtml();
    refreshFoot();
  }
  // 電話でヒアリングできなかったときの選択（2026-12-15 福井さん「アポとるときにヒヤリングできずメールでヒヤリングの選択肢を選べるように」）。
  //   必須の7項目がまだ空いているとき（か、もう選んでいるとき）だけ出す。選ぶと必須の7項目を空のまま記録でき、予定には「メールで確認中」と出る
  function byMailHtml() {
    const miss = HI().some((it) => it.group === "req" && hShown(it) && !hFilled(it));
    if (S.f.reach !== "person" || !(miss || S.f.hearByMail)) return "";
    return `<label class="mch-bymail"><input type="checkbox" id="mccHearByMail" ${S.f.hearByMail ? "checked" : ""}> ヒアリングできなかった（メールで聞く）</label>
      ${S.f.hearByMail ? `<p class="mcc-note">必須のヒアリングが空でもアポにできます。記録の前に、先方へヒアリングのメールを送ってください。返信が来たら、アポの予定に自動で入ります。</p>
      <button type="button" class="mcc-btn" data-hearmail>${ICO.mail}ヒアリングのメールを送る</button>` : ""}`;
  }
  function apoNeedHtml() {
    if (!S.f || S.f.outcome !== "apo") return "";
    const ck = apoCheckC(); const bm = byMailHtml();
    if (!ck.block.length && !ck.budgetBlocked) return bm ? `<div class="mch-stat ok">${bm}</div>` : "";
    return `<div class="mch-stat ng">${bm}
      <button type="button" id="mccGoHearing" class="mcc-btn" data-hearing-jump="${esc(ck.block[0]?.key || "budget3m")}">アポに必要なヒアリングを入力</button>
      ${ck.budgetBlocked ? `<small>${esc(ck.budgetBlocked)}</small>` : ""}
      <div class="mch-missing">${ck.block.map(({ key, label }) => `<button type="button" class="mcc-btn" data-hearing-jump="${esc(key)}">${esc(label)}</button>`).join("")}</div>
    </div>`;
  }
  // 採用ニーズは選ぶだけ（2026-11-23 福井さん「採用ニーズを選択肢に」）。選択肢はサーバー（NEED_CHOICES）から受け取る。
  //   値は「困りごと：〜／ほしい人：〜」の文にして今までと同じ欄に入れる（SF の顧客の課題感にもこの文で入る）。
  //   前に自由に書いた文で選択肢に当たらないものは、消さずに下に見せる（選び直すと置き換わる）
  const needOpts = () => (S.meta && S.meta.needChoices) || { pains: [], who: [] };
  // 「その他」は「その他：〈書いた文〉」で持つ（2026-12-07 課題に「その他」を足した。文は「／」の手前まで）
  const needParse = (v) => { const t = String(v || ""); const C = needOpts(); const o = /その他：([^／]*)/.exec(t); return { pains: C.pains.filter((x) => t.includes(x)), who: C.who.filter((x) => t.includes(x)), other: o && t.includes("その他") ? o[1].trim() : "" }; };
  const needText = (p) => [p.pains.length && `困りごと：${p.pains.map((x) => (x === "その他" && p.other ? `その他：${p.other}` : x)).join("・")}`, p.who.length && `ほしい人：${p.who.join("・")}`].filter(Boolean).join("／");
  // ⑥ 採用対象＝ほしい人、⑦ 課題感＝困りごと。前に自由に書いた文で選択肢に当たらないものは、消さずに課題感の下に見せる
  function needChips(part) {
    const C = needOpts(); const cur = hv("need"); const p = needParse(cur); const arr = C[part] || [];
    const free = part === "pains" && cur && !p.pains.length && !p.who.length ? `<p class="mcc-note">前に書いた採用ニーズ：${esc(cur)}（選ぶと置き換わります）</p>` : "";
    // 「その他」を選んだときだけ、横に短い自由記入（40字まで）を出す。欄を離れたら保存する
    const other = part === "pains" && p.pains.includes("その他") ? `<label class="mcc-field">その他の困りごと（40字まで）<input type="text" maxlength="40" data-hother value="${esc(p.other)}" autocomplete="off"></label>` : "";
    return `<div class="mcc-chips">${arr.map((x) => `<button class="mcc-chip" data-hn="${part}" data-v="${esc(x)}" aria-pressed="${p[part].includes(x)}">${esc(x)}</button>`).join("")}</div>${other}${free}`;
  }
  function toggleNeed(k, v) {
    const p = needParse(storedHearing("need")); const NONE = "特に困っていない";
    p[k] = needParse(hv("need"))[k];
    p.other = needParse(hv("need")).other;
    S.f.editedNeed.add(k);
    p[k] = p[k].includes(v) ? p[k].filter((x) => x !== v) : [...p[k], v];
    // 「特に困っていない」とほかの困りごとは一緒に選べない（あとで数えるときに食い違わないように）
    if (k === "pains" && v === NONE && p.pains.includes(NONE)) p.pains = [NONE];
    else if (k === "pains") p.pains = p.pains.filter((x) => x !== NONE);
    // 「その他」を外したら、書いた文も消す
    if (!p.pains.includes("その他")) p.other = "";
    // 並びは選択肢の順にそろえる（押した順で文が変わり、同じ中身が別の値に見えないように）
    const C = needOpts(); p.pains = C.pains.filter((x) => p.pains.includes(x)); p.who = C.who.filter((x) => p.who.includes(x));
    S.f.hearing.need = needText(p);
  }
  function memoNeed(part) {
    const key = part === "who" ? "need_who" : "need_pains";
    if (S.f.editedNeed.has(part)) return null;
    const stored = storedHearing("need"), parts = needParse(stored);
    // メモに書いた困りごと・ほしい人は前の選択より新しいので置きかえる（2026-12-22）。
    //   前に自由に書いた文（選択肢に当たらない）は、困りごとがメモから読めたときだけ置きかえる（server/mcmemofacts.js と同じ決まり）
    if (part === "who" && stored && !parts.who.length && !parts.pains.length && !(S.f.memoHearing.need_pains || []).length) return null;
    const v = S.f.memoHearing[key]; return v && v.length ? v : null;
  }
  function hearingNeed() {
    const stored = storedHearing("need"), who = memoNeed("who"), pains = memoNeed("pains");
    if (!who && !pains) return stored;
    const parts = needParse(stored);
    return needText({ who: who || parts.who, pains: pains || parts.pains, other: pains ? "" : parts.other });
  }
  function hearingBody(includeMemo = true) {
    const value = includeMemo ? hv : storedHearing;
    const h = {};
    for (const it of HI()) if (it.type !== "need") h[it.k] = value(it.k);
    h.need = value("need");
    return h;
  }
  async function saveHearing() {
    if (!S.d) return; const L = S.d.lead; const h = hearingBody(false);
    if (!Object.values(h).some((v) => v !== "" && v != null)) return;
    try { const j = await post(`/api/mccall/leads/${L.id}/hearing`, { ...h, callbackId:S.f.callbackId, inbound: isInbound(L.id) ? S.inbound.id : null }); L.hearing = j.hearing; S.cache.delete(L.id); } catch (e) { setNotice([{ kind: "danger", text: `ヒアリングを保存できませんでした：${e.message}` }]); }
  }
  function refreshFoot() { const b = $("mccRec"); if (b) b.disabled = !ready(); const h = $("mccHint"); if (h) h.textContent = footHint(); }
  function footHint() {
    const f = S.f; if (!f || !S.d) return ""; const canPick = f.dialed || isInbound(S.d.lead.id);
    if (ready() || !canPick || (f.step === "when" && f.outcome === "absent" && !f.nextAt)) return "";
    if (f.outcome === "closed" && !f.nextAt) return "掛け直しの時刻を入れてください";
    if (f.outcome === "apo" && !f.apoAt) return "日時を入れてください";
    // どれが足りないかを1行で出す（2026-12-07 現場の声：アポに必要な担当者名・メール・採用目標人数・内定承諾人数を入れさせたい。
    //   必須の判定は apoCheckC＝サーバーの apoCheck と同じなので、足りない項目の名前をそのまま並べる）
    if (f.outcome === "apo") { const m = apoCheckC().block.map((x) => x.label); return m.length ? `アポに必要：${m.join("・")}` : "必須のヒアリングを埋めると記録できます"; }
    if (f.step === "when") return "時間を選ぶか、日時を指定してください";
    if (f.step === "greason") return "断り文句を選んでください";
    return f.step === "reason" ? "断りの理由を選んでください" : "結果を選んでください";
  }
  // 掛け直す日時を手で指定する（2026-11-23 福井さん：担当者が不在のとき、受付で聞いた戻り時間などに合わせて掛け直せるように）
  //   過去の日時は入れない（すぐ順番が回ってきてしまうため）。指定したら Enter でそのまま記録できる
  function whenManualHtml(f) {
    const v = f.nextAt && f.nextLabel === MANUAL ? toLocalInput(f.nextAt) : "";
    return `<div class="mcc-gateform" style="margin-top:12px"><label class="mcc-field full">日時を指定して掛け直す<input type="datetime-local" id="mccNextAt" min="${toLocalInput(new Date().toISOString())}" step="300" value="${esc(v)}" /></label>
      ${["gate","person"].includes(f.reach) ? `<div class="mcc-field full mcc-cbsrc-row"><span class="mcc-cbsrc-lb">日時を決めたのは</span><div class="mcc-seg" id="mccCallbackSource" role="group" aria-label="日時を決めたのは"><button type="button" class="mcc-seg-b" data-cbsrc="self" aria-pressed="${f.callbackSource==="self"}">自分の提案</button><button type="button" class="mcc-seg-b" data-cbsrc="customer" aria-pressed="${f.callbackSource==="customer"}">相手の指定</button></div></div>${f.outcome === "absent" ? "" : `<label class="mcc-field full" id="mccQuoteLabel" ${f.callbackSource==="customer"?"":"hidden"}>日時を指定した相手の言葉<input id="mccCallbackQuote" maxlength="400" value="${esc(f.customerQuote || "")}" placeholder="例：木曜の15時にもう一度お電話ください"></label>`}` : ""}
      ${fuHighOptHtml(f)}
      <p class="mcc-note full" id="mccNextNote">${manualNote(f)}</p></div>`;
  }
  // 担当者不在の追いかけ指定時に「追いかけ優先度：高」を選べるチップ（2026-12-07 福井さん）。
  //   押しても描き直さない（入力中の日時を消さないため）。記録に成功したあとで印を付ける（record）。印は自分で外すまで残るので、ここでオフにしても既存の印は外さない
  const fuHighOn = (f) => f.fuHigh ?? !!(S.d && S.d.lead && S.d.lead.fu_high_at);
  function fuHighOptHtml(f) {
    if (f.outcome !== "absent" || !S.d || !canFuHigh(S.d.lead)) return "";
    const on = fuHighOn(f);
    return `<div class="mcc-field full mcc-cbsrc-row"><span class="mcc-cbsrc-lb">追いかけ優先度</span><button type="button" class="mcc-fuhi-chip${on ? " on" : ""}" id="mccFuHighOpt" aria-pressed="${on}" title="押すと、この追いかけに「高」の印を付けます（記録したあとに付き、自分で外すまで残ります）">${FLAG_SVG}高にする</button></div>`;
  }
  const MANUAL = "指定した日時";
  const manualNote = (f) => (f.nextAt && f.nextLabel === MANUAL ? `次は <b>${esc(tm(f.nextAt))}</b> に掛け直します`
    : "");
  function pickManual(val) {
    const f = S.f; const d = val ? new Date(val) : null; const note = $("mccNextNote");
    if (!d || isNaN(d)) { if (f.nextLabel === MANUAL) { f.nextAt = ""; f.nextLabel = ""; } }
    else if (d.getTime() < Date.now() - 60e3) { f.nextAt = ""; f.nextLabel = ""; refreshFoot(); syncNextTx(); if (note) note.innerHTML = "過去の日時は選べません。これから先の日時を入れてください"; return; }
    else { f.nextAt = d.toISOString(); f.nextLabel = MANUAL; f.noRetry = false; }
    refreshFoot(); if (note) note.innerHTML = manualNote(f);
    syncNextTx();
  }
  // 記録の前の段（明日の午前などの候補の下）でカレンダーから選んだとき、画面を描き直さずに「次は〜」と候補の押し具合だけ合わせる
  //   （描き直すと日時を打っている途中の欄が消えるため）
  function syncNextTx() {
    const f = S.f; const m = $("mccNextMsg"); if (!m) return;
    m.innerHTML = nextText();
    const nr = $("mccNoRetry"); if (nr) nr.hidden = !!f.nextAt;
    $("mccCenter").querySelectorAll("[data-later]").forEach((b) => { if (b.dataset.later) b.setAttribute("aria-pressed", String(f.nextAt === b.dataset.later)); });
  }
  async function saveGate() {
    if (!S.d) return; const L = S.d.lead; const g = { name: S.f.gate.name || (L.gate && L.gate.name) || "", hours: S.f.gate.hours || (L.gate && L.gate.hours) || "", direct: S.f.gate.direct || (L.gate && L.gate.direct) || "", biz: S.f.gate.biz || (L.gate && L.gate.biz) || "" };
    if (!g.name && !g.hours && !g.direct && !g.biz) return;
    try { const j = await post(`/api/mccall/leads/${L.id}/gate`, g); L.gate = j.gate; drawLeft(); } catch (e) { setNotice([{ kind: "danger", text: `受付で聞けたことを保存できませんでした：${e.message}` }]); }
  }
  // instant＝不在など「押した瞬間に記録して次へ」を効かせるか。数字キーでは効かせ、プルダウンでは効かせない
  //   （プルダウンは矢印キーで動かしただけでも選ばれるので、うっかり記録して次の会社へ進まないように。記録は Enter かボタンで）
  function choose(k, label, instant = true) {
    const f = S.f;
    if (f.step === "reach") {
      const [r, o] = k.split(":"); f.reach = r; f.outcome = o; if (INSTANT.has(o) && instant) { drawCenter(); record(true); return; }
      f.step = o === "reject" ? "reason" : o === "apo" ? "apo" : o === "callback_req" || o === "absent" ? "when" : o === "blocked" ? "greason" : "ready";
      if (r === "person") { f.person = true; f.talkManual = null; if (o === "apo") loadSlots(); }
    }
    else if (f.step === "outcome") { f.outcome = k; f.step = k === "reject" ? "reason" : k === "callback_req" ? "when" : k === "apo" ? "apo" : "ready"; }
    else if (f.step === "reason") { f.reason = k; f.step = "ready"; }
    else if (f.step === "greason") { f.reason = k; if (k !== "その他") { drawCenter(); record(true); return; } f.step = "ready"; drawCenter(); drawTalk(); drawWork(); const m = $("mccMemo"); if (m) m.focus(); return; }
    else if (f.step === "when") {
      if (k === "auto") { f.nextAt = ""; f.nextLabel = ""; f.hoursAsk = "聞けず"; drawCenter(); record(true); return; }
      f.nextAt = k; f.nextLabel = label; f.step = "ready";
    }
    drawCenter(); drawTalk(); drawWork();
  }
  // 営業時間のヒアリング（営業時間外のとき）。よくある形は押すだけで入り、違うときは書き直せる。欄を離れたら保存
  const BIZ_PRESETS = ["平日 9:00〜18:00", "平日 9:00〜17:00", "平日 10:00〜19:00", "平日 8:30〜17:30", "土日祝も営業"];
  const bizNow = () => S.f.gate.biz || (S.d.lead.gate && S.d.lead.gate.biz) || "";
  function bizHtml() {
    const v = bizNow();
    return `<div class="mcc-biz"><label class="mcc-field">営業時間<input id="mccBiz" value="${esc(v)}" placeholder="例：平日 9:00〜18:00（12〜13時は昼休み）" autocomplete="off" /></label>
      <div class="mcc-chips">${BIZ_PRESETS.map((p) => `<button class="mcc-chip" data-biz="${esc(p)}" aria-pressed="${v === p}">${esc(p)}</button>`).join("")}</div></div>`;
  }
  function bindBiz() {
    const i = $("mccBiz"); if (!i) return;
    i.addEventListener("input", () => { S.f.gate.biz = i.value; });
    i.addEventListener("blur", saveGate);
    i.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && ready()) { e.preventDefault(); saveGate(); record(); } });
    $("mccCenter").querySelectorAll("[data-biz]").forEach((b) => b.addEventListener("click", () => { S.f.gate.biz = b.dataset.biz; saveGate(); drawCenter(); }));
  }
  // プルダウンで結果を選び直したら、前に選んだ結果の続き（理由・日時・掛け直し）を消してから選んだことにする
  //   instant＝コールモード中にマウス・タップで選んだとき（入力の要らない結果は、そのまま記録して次へ）
  function pickResult(k, label, instant = false) {
    Object.assign(S.f, { callbackSource:"", customerQuote:"", reach: "", outcome: "", reason: "", apoAt: "", apoMin: "", apoWho: "", nextAt: "", nextLabel: "", noRetry: false, step: "reach" });
    if (k) return choose(k, label, instant);
    drawCenter(); drawTalk(); drawWork(); queueFill();
  }
  function back() {
    const f = S.f;
    // 結果は1段目で決まるので、戻ると1段目へ。断りの理由を選んだあとだけ、理由を選ぶところへ戻る。
    //   担当者につながった状態の1段目で戻ると、受付の段階（10個の結果）へ戻る
    if (f.step === "reach") { if (!f.person) return; f.person = false; f.talkManual = null; }
    else if (f.step === "ready" && f.outcome === "reject") { f.reason = ""; f.step = "reason"; }
    else Object.assign(f, { callbackSource:"", customerQuote:"", reach: "", outcome: "", reason: "", apoAt: "", apoMin: "", apoWho: "", nextAt: "", noRetry: false, step: "reach", talkManual: null });
    drawCenter(); drawTalk(); drawWork();
  }

  // ---- アポのおすすめ日時（MOCHICA のクローザーの空きから）（2026-11-17）----
  //   一度読んだら5分は使い回す（会社ごとに読み直すとカレンダーを何度も読んで遅くなるため）
  const toLocalInput = (iso) => { const d = new Date(iso); const p2 = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`; };
  //   顧客リスト（CS）の会社は、FS ではなく山田・山下の空きで出す（2026-12-01）。どちらの空きかで控えを分ける
  const slotKind = () => (S.d && S.d.lead && S.d.lead.src === "cust" ? "cs" : "");
  //   商談の長さを選んだら、その長さがまるごと空いている枠だけを出す（控えも長さごとに分ける）（2026-12-24 福井さん）
  const APO_MINS = [30, 45, 60, 90, 120];   // server/mccall.js の APO_MINS と同じ
  const apoMinOpts = (v) => `<option value="">標準（ふだん60分）</option>${APO_MINS.map((m) => `<option value="${m}"${String(v) === String(m) ? " selected" : ""}>${m}分</option>`).join("")}`;
  const apoMinNow = () => (S.f && S.f.apoMin) || "";
  const slotKey = () => `${slotKind()}|${apoMinNow()}`;
  const slotLen = () => (apoMinNow() && apoMinNow() !== "60" ? `${apoMinNow()}分枠` : "1時間枠");
  const slotQ = (sep) => { const q = [slotKind() && `lead=${encodeURIComponent(S.d.lead.id)}`, apoMinNow() && `minutes=${apoMinNow()}`].filter(Boolean).join("&"); return q ? sep + q : ""; };
  // 長さを変えたら空きを読み直す。選んでいた日時は残し、FS の名前は長さが変わると空いていないことがあるので消す（担当は記録のときにサーバーが選ぶ）
  function changeApoMin(v) {
    const f = S.f; f.apoMin = v; f.apoWho = ""; f.apoOther = false; f.dayOut = null;
    drawCenter();   // 見出しの枠の長さも変わる。2週間の表は、控えの長さが違えばここで読み直す
    if (f.slotDay) loadSlotDay(f.slotDay);
    $("mccApoMin")?.focus();
  }
  async function loadSlots() {
    if (S.slotsAt && Date.now() - S.slotsAt < 5 * 60e3 && S.slots && S.slotsKind === slotKey()) return;
    const pending = S.slots = { loading: true }; S.slotsKind = slotKey(); drawSlotsBox();
    let o;
    try { o = await api(`/api/mccall/slots${slotQ("?")}`); }
    catch (e) { o = { error: e.message }; }
    if (S.slots !== pending) return;   // 読んでいる間に長さを変えたら、前の長さの空きは出さない
    S.slots = o; if (!o.error) S.slotsAt = Date.now();
    drawSlotsBox();
  }
  // 日付を切り替えても、別の日の空きや読み込み中の結果が表示されないようにする
  async function loadSlotDay(date) {
    const f = S.f;
    f.slotDay = date;
    f.dayOut = null;
    S.dayCache = S.dayCache || new Map();
    const ck = `${slotKey()}|${date}`;
    const hit = date && S.dayCache.get(ck);
    if (hit && Date.now() - hit.at < 5 * 60e3) f.dayOut = hit.d;
    drawSlotTimes();
    if (!date || f.dayOut) return;
    const pending = f.dayOut = { loading: true };
    let d;
    try {
      d = await api(`/api/mccall/slots/day?date=${encodeURIComponent(date)}${slotQ("&")}`);
    } catch (e) { d = { error: e.message }; }
    if (f !== S.f || f.dayOut !== pending) return;
    if (!d.error) S.dayCache.set(ck, { at: Date.now(), d });
    f.dayOut = d;
    drawSlotTimes();
  }
  const p2 = (n) => String(n).padStart(2, "0");
  const ymdLocal = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const slotUnreadHtml = (o) => o?.unread?.length
    ? `<p class="mcc-slot-status" title="${esc(o.unread.join("・"))}">カレンダー未確認 ${o.unread.length}人（空きに含めていません）</p>` : "";

  // 2週間の空きの一覧表（2026-12-01 福井さん「空き日程をもう少し俯瞰で大きく見やすく」）
  //   横に日付（2週間の平日）、縦に時刻（10〜17時の1時間枠）。数字は空いている FS の人数で、多いほど濃い緑。
  //   おすすめの3枠だけだと、お客様に「ほかの日は？」と聞かれたときに答えられないため、全部を一目で見せる。
  //   big＝「大きく見る」の窓の中。枠の中に空いている人の名前まで出す
  function slotGridHtml(o, big) {
    const days = o.grid || [];
    const picks = new Set((o.slots || []).map((x) => x.at));
    const max = Math.max(1, ...days.flatMap((d) => d.cells.map((c) => c.freeN || 0)));
    const hours = (days[0]?.cells || []).map((c) => new Date(c.at).getHours());
    // 週の区切り（月曜の前にすき間）。カレンダーと同じ見え方にして「来週の火曜」を探しやすくする
    const wkOf = (d, i) => (i && d.dow === "月" ? " wk" : "");
    const head = days.map((d, i) => `<div class="mcc-sg-day${wkOf(d, i)}"><b>${esc(d.md)}</b><small>${esc(d.dow)}</small></div>`).join("");
    const rows = hours.map((h, r) => `<div class="mcc-sg-hr${h === 12 ? " noon" : ""}">${h}時</div>${days.map((d, i) => {
      const x = d.cells[r]; const wk = wkOf(d, i);
      if (!x || !x.freeN) return `<div class="mcc-sg-cell none${wk}" aria-hidden="true"></div>`;
      const who = (x.free || []).join("・");
      const lv = Math.min(3, Math.ceil((x.freeN / max) * 3));
      const sel = S.f.apoAt === toLocalInput(x.at);
      const label = `${x.md}（${x.dow}）${x.time} 空き：${who}${x.otherTeam ? "（他チーム）" : ""}`;
      return `<button type="button" class="mcc-sg-cell lv${lv}${wk}" aria-pressed="${sel}" data-slot="${esc(x.at)}" data-who="${esc(who)}" data-other="${x.otherTeam ? "1" : ""}" title="${esc(label)}" aria-label="${esc(label)}">
        ${picks.has(x.at) ? '<i class="mcc-sg-pick" aria-hidden="true"></i>' : ""}<b>${x.freeN}</b>${big ? `<small>${esc(who)}</small>` : ""}</button>`;
    }).join("")}`).join("");
    return `<div class="mcc-sg${big ? " big" : ""}" style="--n:${days.length}"><div class="mcc-sg-corner"></div>${head}${rows}</div>
      <p class="mcc-sg-legend"><span><i class="mcc-sg-sw lv3"></i>数字＝空いている FS の人数（濃いほど多い）</span><span><i class="mcc-sg-pick" aria-hidden="true"></i>おすすめ</span><span><i class="mcc-sg-sw other"></i>点線＝他チームだけ空き</span></p>${slotUnreadHtml(o)}`;
  }

  // 一覧表を大きな窓で開く（名前まで見て選びたいとき）。枠を押すと窓を閉じてアポの日時に入る
  function openSlotBig() {
    const o = S.slots; if (!o || !o.grid) return;
    const w = document.createElement("div"); w.className = "mcc-dlg"; w.setAttribute("role", "dialog"); w.setAttribute("aria-modal", "true"); w.setAttribute("aria-label", "2週間の空き");
    w.innerHTML = `<div class="mcc-sg-wrap"><div class="mcc-slot-head"><h2>2週間の空き <small>${slotLen()}・明日から</small></h2><button type="button" class="mcc-btn" data-x>閉じる</button></div>${slotGridHtml(o, true)}</div>`;
    const prev = S.dlg; w._prev = prev; document.body.appendChild(w); S.dlg = w;
    const close = () => { w.remove(); S.dlg = prev && document.body.contains(prev) ? prev : null; };
    w.querySelector("[data-x]").addEventListener("click", close);
    w.addEventListener("click", (e) => { if (e.target === w) close(); });
    w.querySelectorAll("[data-slot]").forEach((b) => b.addEventListener("click", () => { close(); chooseSlot(b.dataset.slot, b.dataset.who, b.dataset.other); }));
    setTimeout(() => w.querySelector("[data-x]").focus(), 0);
  }

  function slotBestHtml() {
    const o = S.slots;
    if (!o || o.loading) return '<p class="mcc-slot-status" role="status">空きを読み込み中…</p>';
    if (o.error) return `<p class="mcc-slot-status mcc-slot-error" role="status">空きを読めませんでした：${esc(o.error)}</p>`;
    if (o.grid && o.grid.some((d) => d.cells.some((c) => c.freeN))) return slotGridHtml(o, false);
    if (!o.slots.length) return `<p class="mcc-slot-status">${esc(o.reason || "2週間のうちに空いている枠がありません")}</p>${slotUnreadHtml(o)}`;
    // 同じ日に自チームの空きがあれば、その時間を候補にする
    const preferred = new Map();
    for (const x of o.slots) {
      if (!preferred.has(x.md) || (preferred.get(x.md).otherTeam && !x.otherTeam)) preferred.set(x.md, x);
    }
    const slots = [...preferred.values()].slice(0, 3);
    return `<div class="mcc-slot-grid">${slots.map((x) => {
      const selected = S.f.apoAt === toLocalInput(x.at);
      const who = esc((x.free || []).join("・"));
      return `<button type="button" class="mcc-slot" aria-pressed="${selected}" data-slot="${esc(x.at)}" data-who="${who}" data-other="${x.otherTeam ? "1" : ""}" title="${who}">
        <span class="mcc-slot-when"><span>${esc(x.md)}（${esc(x.dow)}）</span><span>${esc(x.time)}</span></span>
        <span class="mcc-slot-free">空き ${x.freeN}人${x.otherTeam ? "・他チーム" : ""}</span></button>`;
    }).join("")}</div>${slotUnreadHtml(o)}`;
  }

  function slotOtherHtml() {
    const today = new Date();
    const last = new Date(today.getFullYear(), today.getMonth() + 4, 0);
    return `<div class="mcc-slot-fields">
      <label class="mcc-field">日付<input type="date" id="mccSlotDay" value="${esc(S.f.slotDay || "")}" min="${ymdLocal(today)}" max="${ymdLocal(last)}" /></label>
      <div id="mccSlotTimes">${slotTimesHtml()}</div>
    </div>`;
  }

  function slotTimesHtml() {
    const { slotDay, dayOut: o, apoAt } = S.f;
    const slots = o?.slots || [];
    const selected = slots.find((x) => apoAt === toLocalInput(x.at));
    const hint = !slotDay ? "日付を選択" : !o || o.loading ? "読み込み中…" : o.error ? "取得できませんでした" : slots.length ? "時刻を選択" : "空きなし";
    return `<label class="mcc-field">時刻<select class="mcc-sel" id="mccSlotTime"${slots.length ? "" : " disabled"}>
      <option value="" disabled${selected ? "" : " selected"}>${hint}</option>${slots.map((x) => `<option value="${esc(x.at)}" data-who="${esc((x.free || []).join("・"))}" data-other="${x.otherTeam ? "1" : ""}"${x === selected ? " selected" : ""}>${esc(x.time)}（空き ${x.freeN}人${x.otherTeam ? "・他チーム" : ""}）</option>`).join("")}
      </select></label><div role="status">${o?.error ? `<p class="mcc-slot-status mcc-slot-error">${esc(o.error)}</p>` : o?.reason ? `<p class="mcc-slot-status">${esc(o.reason)}</p>` : ""}${slotUnreadHtml(o)}</div>`;
  }

  function slotMode() { return S.f.slotTab === "other" ? "other" : "best"; }

  function slotsHtml() {
    const mode = slotMode();
    return `<section id="mccSlots" aria-labelledby="mccSlotTitle">
      <div class="mcc-slot-head"><h3 id="mccSlotTitle">空き日程 <small>${slotLen()}</small></h3>
        <div class="mcc-slot-tabs" role="group" aria-label="日程の探し方"><button type="button" data-stab="best" aria-pressed="${mode === "best"}">2週間</button><button type="button" data-stab="other" aria-pressed="${mode === "other"}">他の日程</button><button type="button" id="mccSlotBig" class="mcc-slot-big" title="名前まで見える大きな表で開く">${ICO.cal}大きく見る</button></div>
      </div>
      <div id="mccSlotBody">${mode === "best" ? slotBestHtml() : slotOtherHtml()}</div>
    </section>`;
  }

  function chooseSlot(at, who, other) {
    S.f.apoAt = toLocalInput(at);
    S.f.apoWho = who || "";
    S.f.apoOther = other === "1";
    // ほかの結果（検討など）を選んでいても、枠を選んだらアポに切り替える（日程が決まった＝アポが取れたため）
    if (S.f.outcome !== "apo") {
      Object.assign(S.f, { reach: "person", outcome: "apo", step: "apo", reason: "", nextAt: "", nextLabel: "", noRetry: false, person: true, talkManual: null });
      drawTalk(); drawWork();
    }
    drawCenter();
  }

  function bindSlotTime() {
    $("mccSlotTime")?.addEventListener("change", (e) => {
      const option = e.target.selectedOptions[0];
      if (option?.value) chooseSlot(option.value, option.dataset.who, option.dataset.other);
    });
  }

  function drawSlotTimes() {
    const times = $("mccSlotTimes");
    if (!times) return;
    times.innerHTML = slotTimesHtml();
    bindSlotTime();
  }

  function bindSlotBody() {
    $("mccSlotBody").querySelectorAll("[data-slot]").forEach((b) => b.addEventListener("click", () => chooseSlot(b.dataset.slot, b.dataset.who, b.dataset.other)));
    $("mccSlotDay")?.addEventListener("change", (e) => {
      const date = e.target;
      loadSlotDay(date.validity.valid ? date.value : "");
      if (!date.validity.valid) date.reportValidity();
    });
    bindSlotTime();
  }

  function bindSlots(panel) {
    $("mccSlotBig")?.addEventListener("click", () => { if (S.slots && S.slots.grid) openSlotBig(); else loadSlots(); });
    const modes = panel.querySelectorAll("[data-stab]");
    modes.forEach((button) => button.addEventListener("click", () => {
      if (slotMode() === button.dataset.stab) return;
      S.f.slotTab = button.dataset.stab;
      modes.forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
      $("mccSlotBody").innerHTML = slotMode() === "best" ? slotBestHtml() : slotOtherHtml();
      bindSlotBody();
    }));
    bindSlotBody();
  }

  // 空きの取得中に書いたメモや、選びかけの日付のフォーカスを保つ
  function drawSlotsBox() {
    const body = $("mccSlotBody");
    if (!body || slotMode() !== "best") return;
    body.innerHTML = slotBestHtml();
    bindSlotBody();
  }

  // ---- 資料送付（2026-11-17）：確かめてから、本人の Gmail で送る ----
  async function sendDoc() {
    if (!S.d) return; const L = S.d.lead;
    let pv;
    try { pv = await post(`/api/mccall/leads/${L.id}/doc/preview`, {}); } catch (e) { setNotice([{ kind: "danger", text: `資料を送る準備ができませんでした：${e.message}` }]); return; }
    const w = dialog(`資料を送る：${pv.company}`, pv.google ? "中身を確かめてから「送る」を押してください。あなたの Gmail から送ります。" : "あなたの Google 連携がまだなので送れません。設定 → 外部連携 → Google でつないでください。", "送る", async (w) => {
      const v = (id) => w.querySelector(id).value;
      const r = await post(`/api/mccall/leads/${L.id}/doc/send`, { to: v("#mccDTo").trim(), cc: v("#mccDCc").trim(), subject: v("#mccDSub").trim(), body: v("#mccDBody"), docId: v("#mccDDoc") });
      toast(`資料を ${r.to} に送りました${r.sf ? `（${r.sf}）` : ""}`);
      S.cache.delete(L.id); try { const d = await api(`/api/mccall/leads/${L.id}`); if (S.d && S.d.lead.id === L.id) { S.d = d; drawRight(); } } catch {}
    }, `<div style="display:grid;gap:8px;margin-top:12px">
        <label class="mcc-field">資料<select class="mcc-sel" id="mccDDoc" style="max-width:none">${pv.docs.map((d) => `<option value="${esc(d.id)}"${d.id === pv.docId ? "selected" : ""}>${esc(d.name)}</option>`).join("")}</select></label>
        ${pv.warn ? `<p class="mcc-note" style="color:var(--c-warn)">${esc(pv.warn)}</p>` : ""}
        <label class="mcc-field">宛先<input id="mccDTo" type="email" value="${esc(pv.to)}" autocomplete="off" /></label>
        <div class="mcc-field">所属チームの社員（必須CC）<span>${esc(pv.teamCc.join(", "))}</span></div>
        <label class="mcc-field">追加CC（任意）<input id="mccDCc" value="${esc(pv.cc)}" autocomplete="off" /></label>
        ${pv.google ? "" : '<a href="/auth/google" target="_blank" rel="noopener">自分のGoogleアカウントを連携する</a><p class="mcc-note">連携後、この画面を開き直してください。</p>'}
        <label class="mcc-field">件名<input id="mccDSub" value="${esc(pv.subject)}" /></label>
        <label class="mcc-field">本文<textarea id="mccDBody" style="min-height:200px">${esc(pv.body)}</textarea></label>
        <div><button class="mcc-btn" id="mccDSig" type="button">自分の署名・名乗り</button></div>
        <p class="mcc-note">本文の {URL} には、「送る」を押したときに doc-room でこの会社用に作るルームの URL が入ります（だれがいつ開いたかは doc-room で分かります）。</p></div>`);
    if (!pv.google) { const ok = w.querySelector("[data-ok]"); ok.disabled = true; }
    // 署名・名乗りを直したら本文を作り直す（自分で書き換えた本文は残す）
    w.querySelector("#mccDSig").addEventListener("click", () => senderDialog(async () => {
      const n = await post(`/api/mccall/leads/${L.id}/doc/preview`, { docId: w.querySelector("#mccDDoc").value }).catch(() => null); if (!n || !document.body.contains(w)) return;
      if (w.querySelector("#mccDBody").value === pv.body) w.querySelector("#mccDBody").value = n.body; pv = n;
    }));
    // 資料を変えたら、件名・本文を作り直す（宛先と CC は書いたまま残す）
    w.querySelector("#mccDDoc").addEventListener("change", async (e) => {
      const select = e.target;
      const ok = w.querySelector("[data-ok]");
      select.disabled = true;
      ok.disabled = true;
      try { const n = await post(`/api/mccall/leads/${L.id}/doc/preview`, { docId: select.value }); pv = n;
        w.querySelector("#mccDSub").value = n.subject; w.querySelector("#mccDBody").value = n.body;
      } catch (err) { select.value = pv.docId; toast(`資料を切り替えられませんでした：${err.message}`); }
      finally { select.disabled = false; ok.disabled = !pv.google; }
    });
  }

  // ---- 日程調整メール（2026-11-27 福井さん「メール経由で空き日程がわかる URL を作って、メールアポを取れるように」）----
  //   MOCHICA の FS のカレンダーの空きを出す URL を、あなたの Gmail で送る。お客様が時間を選ぶと、あなたのアポとして記録し、
  //   電話のアポと同じく担当 FS を決めて予定を入れ、Chat で知らせる。ほかの方法で送りたいときは「URL だけ作ってコピー」
  // 「いまお客様に出せる空き」の文。担当 FS を指定したときは、その人のカレンダーからと書く
  function bookSlotsText(pv) {
    const who = pv.fs ? "指定した FS のカレンダーから" : "MOCHICA の FS のカレンダーから";
    return pv.slots ? `いまお客様に出せる空き：<b>${esc(pv.slots)}枠</b>（${who}。明日から2週間・平日10〜18時・お昼を除く・1時間）`
      : `いまお客様に出せる空きがありません${pv.why ? `（${esc(pv.why)}）` : ""}。送っても、お客様は時間を選べません`;
  }
  async function sendBook() {
    if (!S.d) return; const L = S.d.lead;
    let pv;
    try { pv = await post(`/api/mccall/leads/${L.id}/book-mail/preview`, {}); } catch (e) { setNotice([{ kind: "danger", text: `日程調整のメールの準備ができませんでした：${e.message}` }]); return; }
    const w = dialog(`日程調整を送る：${pv.company}`, pv.google ? "中身を確かめてから「送る」を押してください。あなたの Gmail から送ります。" : "あなたの Google 連携がまだなので送れません。設定 → 外部連携 → Google でつないでください（URL だけ作ることはできます）。", "送る", async (w) => {
      const v = (id) => w.querySelector(id).value;
      const r = await post(`/api/mccall/leads/${L.id}/book-mail/send`, { to: v("#mccBkTo").trim(), cc: v("#mccBkCc").trim(), subject: v("#mccBkSub").trim(), body: v("#mccBkBody"), fs: v("#mccBkFs") });
      toast(`日程調整のメールを ${r.to} に送りました${r.sf ? `（${r.sf}）` : ""}`);
      S.cache.delete(L.id); try { const d = await api(`/api/mccall/leads/${L.id}`); if (S.d && S.d.lead.id === L.id) { S.d = d; drawRight(); } } catch {}
    }, `<div style="display:grid;gap:8px;margin-top:12px">
        <label class="mcc-field">担当 FS（指定すると、その人の空きだけをお客様に出し、予約もその人に入ります）<select id="mccBkFs"><option value="">指定しない（FS 全員の空きから決める）</option>${(pv.closers || []).map((c) => `<option value="${esc(c.email)}">${esc(c.name)}${c.team ? `（${esc(c.team)}）` : ""}</option>`).join("")}</select></label>
        <p class="mcc-note" id="mccBkSlots" style="${pv.slots ? "" : "color:var(--c-warn)"}">${bookSlotsText(pv)}</p>
        ${pv.last ? `<p class="mcc-note" style="color:var(--c-warn)">この会社には ${esc(day(pv.last.sent_at))} に日程調整のメールを送っています（${pv.last.booked_at ? "予約済み" : pv.last.opened_at ? "開かれた・まだ予約なし" : "まだ開かれていません"}）。</p>` : ""}
        ${pv.warn ? `<p class="mcc-note" style="color:var(--c-warn)">${esc(pv.warn)}</p>` : ""}
        <label class="mcc-field">宛先<input id="mccBkTo" type="email" value="${esc(pv.to)}" autocomplete="off" /></label>
        <label class="mcc-field">CC（なくてよい）<input id="mccBkCc" value="" autocomplete="off" /></label>
        <label class="mcc-field">件名<input id="mccBkSub" value="${esc(pv.subject)}" /></label>
        <label class="mcc-field">本文<textarea id="mccBkBody" style="min-height:220px">${esc(pv.body)}</textarea></label>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="mcc-btn" id="mccBkSig" type="button">自分の署名・名乗り</button><button class="mcc-btn" id="mccBkLink" type="button">URL だけ作ってコピー</button></div>
        <input id="mccBkUrl" readonly hidden style="font-size:12px" />
        <p class="mcc-note">本文の {URL} には、「送る」を押したときにこの会社用に作る URL が入ります。お客様が時間を選ぶと、あなたのアポとして記録し、電話のアポと同じく担当 FS に予定を入れて Chat で知らせます（必須のヒアリングは確かめません）。URL が開かれたときも1回だけ Chat で知らせます。</p></div>`);
    if (!pv.google) w.querySelector("[data-ok]").disabled = true;
    // 担当 FS を選び直したら、その人の空きの数を読み直す（本文・宛先は書いたまま残す）
    w.querySelector("#mccBkFs").addEventListener("change", async (e) => {
      const sel = e.target; sel.disabled = true;
      try { const n = await post(`/api/mccall/leads/${L.id}/book-mail/preview`, { fs: sel.value });
        const p = w.querySelector("#mccBkSlots"); p.innerHTML = bookSlotsText(n); p.style.color = n.slots ? "" : "var(--c-warn)";
      } catch (err) { toast(`空きを読めませんでした：${err.message}`); sel.value = ""; }
      finally { sel.disabled = false; }
    });
    w.querySelector("#mccBkSig").addEventListener("click", () => senderDialog(async () => {
      const n = await post(`/api/mccall/leads/${L.id}/book-mail/preview`, {}).catch(() => null); if (!n || !document.body.contains(w)) return;
      if (w.querySelector("#mccBkBody").value === pv.body) w.querySelector("#mccBkBody").value = n.body; pv = n;
    }));
    w.querySelector("#mccBkLink").addEventListener("click", async (e) => {
      const b = e.currentTarget; b.disabled = true;
      try {
        const r = await post(`/api/mccall/leads/${L.id}/book-link`, { fs: w.querySelector("#mccBkFs").value });
        const box = w.querySelector("#mccBkUrl"); box.hidden = false; box.value = r.url; box.select();
        try { await navigator.clipboard.writeText(r.url); toast("日程調整の URL をコピーしました"); } catch { toast("URL を作りました。下の欄からコピーしてください"); }
      } catch (err) { toast(`URL を作れませんでした：${err.message}`); }
      finally { b.disabled = false; }
    });
  }

  // ---- 自分の日程調整 URL（2026-12-24 福井さん「各個人の日程調整URL作成する機能」）----
  //   1人に1つの、ずっと使える URL。会社ごとの「日程調整を送る」と違い、署名などに貼ってどの会社にも渡せる。管理者はほかの人の分も作れる
  //   架電中には使わないので、架電画面のボタンはやめて、設定の画面（mochica.html の mcBookMeBox）に置く（2026-12-25 福井さん）
  async function bookMe(box, who = "") {
    let v;
    try { v = who ? await post("/api/mccall/book-me/view", { email: who }) : await api("/api/mccall/book-me"); } catch (e) {
      // 前の人の中身が残っていると、選んだ人の設定と取り違えるので、欄ごと入れ替える
      box.innerHTML = `<p class="mcc-note" style="color:var(--c-danger)">日程調整 URL を読めませんでした：${esc(e.message)}</p><button class="mcc-btn" type="button" data-again>読み直す</button>`;
      box.querySelector("[data-again]").addEventListener("click", () => bookMe(box, who)); return;
    }
    const p = v.page, o = p || { minutes: 60, from: 10, to: 18, closed: false };
    const hours = (sel) => Array.from({ length: 14 }, (_, i) => i + 8).map((h) => `<option value="${h}"${h === sel ? " selected" : ""}>${h}時</option>`).join("");
    const when = (d) => new Date(d).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" });
    const list = v.people.some((x) => x.email === v.owner) ? v.people : [{ email: v.owner, name: v.name }, ...v.people];
    box.innerHTML = `<p class="mcc-note">Google カレンダーの空きをお客様に見せて、日時を選んでもらう URL です。1人に1つで、何社にでも同じものを渡せます。</p>
        ${v.people.length ? `<label class="mcc-field">だれの URL か（管理者だけ選べます）<select id="mccBmWho">${list.map((x) => `<option value="${esc(x.email)}"${x.email === v.owner ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>` : ""}
        ${p ? `<label class="mcc-field">URL${p.closed ? "（いま受付を止めています）" : ""}<input id="mccBmUrl" readonly style="box-sizing:border-box;width:100%" value="${esc(p.url)}" /></label>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="mcc-btn" id="mccBmCopy" type="button">URL をコピー</button><a class="mcc-btn" href="${esc(p.url)}" target="_blank" rel="noopener">お客様の画面を見る</a></div>` : ""}
        ${v.google ? "" : '<p class="mcc-note" style="color:var(--c-warn)">Google 連携がまだなので使えません。本人が 設定 → 外部連携 → Google でつないでください。</p>'}
        ${v.room ? "" : '<p class="mcc-note" style="color:var(--c-warn)">会議室の URL が未登録です（設定 → 登録リンク）。登録するまで、予約したお客様への URL の案内メールは自動で送られません。</p>'}
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <label class="mcc-field">長さ<select id="mccBmMin">${v.mins.map((m) => `<option value="${m}"${m === o.minutes ? " selected" : ""}>${m}分</option>`).join("")}</select></label>
          <label class="mcc-field">受付の始まり<select id="mccBmFrom">${hours(o.from)}</select></label>
          <label class="mcc-field">受付の終わり<select id="mccBmTo">${hours(o.to)}</select></label></div>
        <label style="display:flex;gap:6px;align-items:center;font-size:13px"><input type="checkbox" id="mccBmOn" style="width:auto"${o.closed ? "" : " checked"} />予約を受け付ける</label>
        <p class="mcc-note">出すのは明日から1か月の平日です。お昼（12〜13時）・祝日・予定のある時間は出ません。予約が入ると、カレンダーに予定を作って招待を送り、会議室の URL を書いた案内メールも「MOCHICA 日程調整システム」の名前でお客様へ自動で送ります（アドレスはこの人の Gmail なので、返信もこの人に届きます）。結果は Chat と下の「最近の予約」で分かります。アポの記録には自動で入らないので、アポにするときは会社を開いて記録してください。</p>
        ${v.guests.length ? `<div class="mcc-field">最近の予約<ul style="margin:4px 0 0;padding-left:18px">${v.guests.map((g) => `<li>${esc(when(g.at))}　${esc(g.company)}／${esc(g.name)}様（${esc(g.email)}）${g.mail_at ? "　URL の案内メール：送信済み" : g.mail_err ? `<br><span style="color:var(--c-danger)">URL の案内メールを送れていません：${esc(g.mail_err)}</span>` : ""}</li>`).join("")}</ul></div>` : ""}
        <p class="mcc-note" id="mccBmErr" role="alert" style="color:var(--c-danger)" hidden></p>
        <div><button class="mcc-btn primary" id="mccBmSave" type="button"${v.google ? "" : " disabled"}>${p ? "設定を保存" : "URL を作る"}</button></div>`;
    const w = box, save = w.querySelector("#mccBmSave");
    save.addEventListener("click", async () => {
      const n = (id) => Number(w.querySelector(id).value), er = w.querySelector("#mccBmErr");
      save.disabled = true; er.hidden = true;
      try {
        await post("/api/mccall/book-me", { email: v.owner, minutes: n("#mccBmMin"), from: n("#mccBmFrom"), to: n("#mccBmTo"), closed: !w.querySelector("#mccBmOn").checked });
        toast(p ? "設定を保存しました" : "日程調整の URL を作りました");
        await bookMe(box, v.owner);   // 作った URL をその場でコピーできるよう、描き直す
      } catch (e) { er.textContent = e.message; er.hidden = false; save.disabled = false; }
    });
    const c = w.querySelector("#mccBmCopy");
    if (c) c.addEventListener("click", async () => { try { await navigator.clipboard.writeText(p.url); toast("日程調整の URL をコピーしました"); } catch { w.querySelector("#mccBmUrl").select(); toast("コピーできませんでした。選ばれている URL をコピーしてください"); } });
    const s = w.querySelector("#mccBmWho"); if (s) s.addEventListener("change", () => { s.disabled = true; save.disabled = true; bookMe(box, s.value); });   // 読んでいる間に、前の人の設定を保存させない
  }
  { // 設定の画面の欄。開いたときに読む（開かない人に Google の確かめなどの待ち時間をかけない）
    const d = $("mcBookMe");
    if (d) d.addEventListener("toggle", () => { if (d.open) bookMe($("mcBookMeBox")); });
  }

  // ---- ヒアリングのメール（2026-11-23 福井さん「メールヒアリングできるように」）----
  //   電話で聞ききれなかった項目を、担当者にメールで聞く（あなたの Gmail から送る）。最初は、必須でまだ聞けていない項目にチェック。
  //   聞く項目を変えたら本文を作り直す（宛先・CC・件名は書いたまま残す）。答えが返ってきたら、右のヒアリング欄に入れる
  async function sendHearMail() {
    if (!S.d) return; const L = S.d.lead;
    await saveHearing();   // 書いたばかりのヒアリングも「聞けた」に数えてから、聞く項目を選ぶ
    let pv;
    try { pv = await post(`/api/mccall/leads/${L.id}/hear-mail/preview`, {}); } catch (e) { setNotice([{ kind: "danger", text: `ヒアリングのメールの準備ができませんでした：${e.message}` }]); return; }
    const keysOf = (w) => [...w.querySelectorAll("[data-hmk]:checked")].map((c) => c.dataset.hmk);
    const w = dialog(`ヒアリングをメールで聞く：${pv.company}`, pv.google ? "聞く項目と本文を確かめてから「送る」を押してください。あなたの Gmail から送ります。" : "あなたの Google 連携がまだなので送れません。設定 → 外部連携 → Google でつないでください。", "送る", async (w) => {
      const v = (id) => w.querySelector(id).value;
      const keys = keysOf(w); if (!keys.length) throw new Error("聞く項目を1つ以上選んでください");
      const r = await post(`/api/mccall/leads/${L.id}/hear-mail/send`, { to: v("#mccHMTo").trim(), cc: v("#mccHMCc").trim(), subject: v("#mccHMSub").trim(), body: v("#mccHMBody"), keys });
      toast(`ヒアリングのメールを ${r.to} に送りました${r.sf ? `（${r.sf}）` : ""}`);
      S.cache.delete(L.id); try { const d = await api(`/api/mccall/leads/${L.id}`); if (S.d && S.d.lead.id === L.id) { S.d = d; drawRight(); } } catch {}
    }, `<div style="display:grid;gap:8px;margin-top:12px">
        ${pv.last ? `<p class="mcc-note" style="color:var(--c-warn)">この会社には ${esc(day(pv.last))} にヒアリングのメールを送っています。</p>` : ""}
        ${pv.warn ? `<p class="mcc-note" style="color:var(--c-warn)">${esc(pv.warn)}</p>` : ""}
        <label class="mcc-field">宛先<input id="mccHMTo" type="email" value="${esc(pv.to)}" autocomplete="off" /></label>
        <label class="mcc-field">CC（なくてよい）<input id="mccHMCc" value="" autocomplete="off" /></label>
        <div class="mcc-field">聞く項目<small style="font-weight:400">聞けている項目は「聞けた」と出ます</small><div class="mch-mailkeys">${pv.items.map((it) => `<label><input type="checkbox" data-hmk="${esc(it.k)}" ${pv.keys.includes(it.k) ? "checked" : ""} />${it.no ? `${esc(it.no)} ` : ""}${esc(it.label)}${it.group === "basic" || it.group === "req" ? '<span class="mch-req">必須</span>' : ""}${it.heard ? "<small>聞けた</small>" : ""}</label>`).join("")}</div></div>
        <label class="mcc-field">件名<input id="mccHMSub" value="${esc(pv.subject)}" /></label>
        <label class="mcc-field">本文<textarea id="mccHMBody" style="min-height:220px">${esc(pv.body)}</textarea></label>
        <div><button class="mcc-btn" id="mccHMSig" type="button">自分の署名・名乗り</button></div></div>`);
    if (!pv.google) w.querySelector("[data-ok]").disabled = true;
    w.querySelector("#mccHMSig").addEventListener("click", () => senderDialog(async () => {
      const n = await post(`/api/mccall/leads/${L.id}/hear-mail/preview`, { keys: keysOf(w) }).catch(() => null); if (!n || !document.body.contains(w)) return;
      w.querySelector("#mccHMBody").value = n.body;
    }));
    w.querySelectorAll("[data-hmk]").forEach((c) => c.addEventListener("change", async () => {
      try { const n = await post(`/api/mccall/leads/${L.id}/hear-mail/preview`, { keys: keysOf(w) }); w.querySelector("#mccHMBody").value = n.body; }
      catch (err) { toast(`本文を作り直せませんでした：${err.message}`); }
    }));
  }

  // ---- 問い合わせフォーム（2026-11-20 福井さん）：会社の HP の問い合わせフォームに、サーバーのブラウザで入力して送る ----
  //   まず本文を出し、裏でフォームを探して「どの欄に何を入れるか」を見せる。確かめてから「送る」。
  //   ロボット確認があるフォーム・何を入れるか分からない必須の欄があるフォームは送らない（理由を出し、開いて手で送れるようにする）
  async function sendForm() {
    if (!S.d) return; const L = S.d.lead;
    let pv;
    try { pv = await post(`/api/mccall/leads/${L.id}/form/preview`, { scan: false }); } catch (e) { setNotice([{ kind: "danger", text: `問い合わせフォームの準備ができませんでした：${e.message}` }]); return; }
    let again = false, found = false;
    const w = dialog(`問い合わせフォームから送る：${pv.company}`, "サーバーのブラウザが相手のフォームに入力して送ります。どの欄に何を入れるかを確かめてから「送る」を押してください。", "送る", async (w) => {
      const v = (id) => w.querySelector(id).value;
      // 送るのはサーバーのブラウザで相手のページを開いて入力・確認画面・送信と進むので、1〜2分かかる。
      //   押したあと何も出ないと「止まった」と思われるので、ボタンに進み具合を出す（2026-11-25 福井さん「送信ボタンを押して止まった」）
      const okBtn = w.querySelector("[data-ok]"); const okLabel = okBtn.textContent; const t0 = Date.now();
      const tick = () => { okBtn.textContent = `送っています…（${Math.round((Date.now() - t0) / 1000)}秒・2分ほどかかることがあります）`; };
      tick(); const iv = setInterval(tick, 1000);
      try {
        const r = await post(`/api/mccall/leads/${L.id}/form/send`, { url: v("#mccFUrl").trim(), kana: v("#mccFKana").trim(), subject: v("#mccFSub").trim(), body: v("#mccFBody"), answers: answersOf(), again });
        S.f.formSent = r.status === "sent" ? "送りました" : "送信を押しました（届いたかは相手のページで確かめてください）";
        toast(`問い合わせフォームから${r.status === "sent" ? "送りました" : "送信を押しました（完了の文言は見つかりませんでした）"}${r.sf ? `（${r.sf}）` : ""}`);
        S.cache.delete(L.id); try { const d = await api(`/api/mccall/leads/${L.id}`); if (S.d && S.d.lead.id === L.id) { S.d = d; drawRight(); } } catch {}
        if (S.d && S.d.lead.id === L.id) drawCenter();
      } catch (e) {
        clearInterval(iv); okBtn.textContent = okLabel;
        // 30日のうちに送っている会社：もう一度押せば送る
        if (e.status === 409 && e.data && e.data.dup) { again = true; okBtn.textContent = "それでも送る"; }
        throw e;
      } finally { clearInterval(iv); }
    }, `<div style="display:grid;gap:8px;margin-top:12px">
        <p class="mcc-note" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">名乗り：<b id="mccFNanori">${esc(pv.nanori || "")}</b>${pv.from && pv.from.tel ? `<span>電話：${esc(pv.from.tel)}</span>` : ""}<button class="mcc-btn" id="mccFSig" type="button">自分の署名・名乗り</button></p>
        ${pv.ready ? "" : `<p class="mcc-note" id="mccFNotReady" style="color:var(--c-warn)">あなたの電話番号が分からないので、まだ送れません。「自分の署名・名乗り」で、電話番号の入った署名を入れてください。</p>`}
        ${pv.last ? `<p class="mcc-note" style="color:var(--c-warn)">この会社には ${esc(day(pv.last.created_at))} に問い合わせフォームから送っています。</p>` : ""}
        <label class="mcc-field">問い合わせページ（空なら会社の Web ページから探します）<span style="display:flex;gap:6px"><input id="mccFUrl" type="url" value="${esc(pv.url || "")}" placeholder="https://" autocomplete="off" style="flex:1" /><button class="mcc-btn" id="mccFScanBtn" type="button">調べ直す</button></span></label>
        <div id="mccFScan" class="mcc-note"></div>
        <label class="mcc-field">あなたの名前のフリガナ（フォームで聞かれたときに入ります。次からは覚えています）<input id="mccFKana" value="${esc(pv.kana || "")}" placeholder="例：フクイ ショウ" autocomplete="off" /></label>
        <label class="mcc-field">件名（件名の欄があるときだけ入ります）<input id="mccFSub" value="${esc(pv.subject)}" /></label>
        <label class="mcc-field">本文<textarea id="mccFBody" style="min-height:200px">${esc(pv.body)}</textarea></label></div>`);
    const ok = w.querySelector("[data-ok]"); const box = w.querySelector("#mccFScan");
    // 自動で決められない必須の欄（クイズ・選ぶ欄など）は、ここで人が答える（2026-11-25 福井さん「フォーム送信自動化をもっと完成度上げて」）。
    //   フリガナは上の「フリガナ」の欄で答える。全部埋まるまで「送る」は押せない
    let ask = [];
    const answersOf = () => { const a = {}; w.querySelectorAll("[data-ans]").forEach((i) => { if (i.value.trim()) a[i.dataset.ans] = i.value.trim(); }); return a; };
    const answered = () => ask.every((q) => q.kana ? !!w.querySelector("#mccFKana").value.trim() : !!(answersOf()[q.key]));
    const sync = () => { ok.disabled = !pv.ready || !found || !answered(); };
    const scan = async () => {
      found = false; sync();
      box.innerHTML = "フォームを探しています…（20〜40秒ほどかかります）";
      try {
        const keep = answersOf();
        const r = await post(`/api/mccall/leads/${L.id}/form/preview`, { url: w.querySelector("#mccFUrl").value.trim(), kana: w.querySelector("#mccFKana").value.trim(), subject: w.querySelector("#mccFSub").value, body: w.querySelector("#mccFBody").value, answers: keep });
        if (!document.body.contains(w)) return;
        if (r.url) w.querySelector("#mccFUrl").value = r.url;
        found = !!r.found || !!r.askable; ask = r.askable ? (r.ask || []) : [];
        const rows = (r.plan || []).map((p) => `<tr><th style="text-align:left;font-weight:600;padding:2px 8px 2px 0">${esc(p.label)}</th><td>${esc(p.value)}</td></tr>`).join("");
        const qs = ask.map((q) => q.kana ? `<div class="mcc-field">${esc(q.label)}：上の「あなたの名前のフリガナ」を入れてください</div>`
          : `<label class="mcc-field">${esc(q.label)}${q.hint ? `<small style="font-weight:400">${esc(q.hint)}</small>` : ""}${q.opts && q.opts.length
            ? `<select class="mcc-sel" data-ans="${esc(q.key)}" style="max-width:none"><option value="">選んでください</option>${q.opts.map((o) => `<option${keep[q.key] === o ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>`
            : `<input data-ans="${esc(q.key)}" value="${esc(keep[q.key] || "")}" autocomplete="off" />`}</label>`).join("");
        box.innerHTML = `${r.found ? `<b style="color:var(--c-ok,#0d5b47)">フォームが見つかりました。</b>この内容で入れます：` : r.askable ? `<b style="color:var(--c-warn)">フォームが見つかりました。次の欄だけ答えを入れてください。</b>` : `<b style="color:#B4441F">${esc(r.error || "フォームが見つかりませんでした")}</b>`}
          ${r.warn ? `<div style="color:var(--c-warn)">${esc(r.warn)}</div>` : ""}
          ${qs ? `<div style="display:grid;gap:6px;margin:6px 0;padding:8px;border:1px solid var(--c-warn);border-radius:8px">${qs}</div>` : ""}
          ${rows ? `<table style="margin-top:4px;font-size:12px">${rows}</table>` : ""}
          ${r.url && !r.found ? `<div><a href="${esc(r.url)}" target="_blank" rel="noopener">相手のページを開いて手で送る</a></div>` : ""}`;
        box.querySelectorAll("[data-ans]").forEach((i) => i.addEventListener(i.tagName === "SELECT" ? "change" : "input", sync));
      } catch (e) { if (document.body.contains(w)) box.innerHTML = `<b style="color:#B4441F">フォームを調べられませんでした：${esc(e.message)}</b>`; }
      sync();
    };
    w.querySelector("#mccFKana").addEventListener("input", sync);
    w.querySelector("#mccFScanBtn").addEventListener("click", scan);
    // 署名・名乗りを直したら、本文を作り直す（自分で直した本文は消してしまうので、ひな形のままのときだけ）
    w.querySelector("#mccFSig").addEventListener("click", () => senderDialog(async () => {
      const n = await post(`/api/mccall/leads/${L.id}/form/preview`, { scan: false }).catch(() => null); if (!n || !document.body.contains(w)) return;
      if (w.querySelector("#mccFBody").value === pv.body) w.querySelector("#mccFBody").value = n.body;
      w.querySelector("#mccFNanori").textContent = n.nanori || ""; if (!w.querySelector("#mccFKana").value.trim()) w.querySelector("#mccFKana").value = n.kana || "";
      pv = { ...pv, ready: n.ready, nanori: n.nanori, body: n.body }; const nr = w.querySelector("#mccFNotReady"); if (nr) nr.hidden = !!n.ready; sync();
    }));
    sync(); scan();
  }
  // ---- 自分の署名・名乗り（2026-11-25 福井さん）：メールの最後の署名と、「株式会社ネオキャリアの福井です」の名字。本人ごとに覚える ----
  //   署名の会社名・電話・住所は、問い合わせフォームの欄にも入る（管理者のひな形が空のとき）
  async function senderDialog(onSaved) {
    let s; try { s = await api("/api/mccall/my-sender"); } catch (e) { toast(e.message); return; }
    dialog("自分の署名・名乗り", "メール・問い合わせフォームの名乗り（「株式会社ネオキャリアの福井です」）と、メールの最後に付く署名です。あなただけの設定です。", "保存する", async (w) => {
      const r = await api("/api/mccall/my-sender", { method: "PUT", body: JSON.stringify({ sei: w.querySelector("#mccSgSei").value.trim(), kana: w.querySelector("#mccSgKana").value.trim(), sig: w.querySelector("#mccSgSig").value,
        romaji: w.querySelector("#mccSgRo").value.trim(), mobile: w.querySelector("#mccSgMb").value.trim() }) });
      toast(`保存しました（名乗り：${r.nanori}）`);
      if (onSaved) onSaved();
    }, `<div style="display:grid;gap:8px;margin-top:12px">
      <label class="mcc-field">名字（名乗りに使います。例：福井）<input id="mccSgSei" value="${esc(s.sei || "")}" autocomplete="off" /></label>
      <label class="mcc-field">名前のフリガナ（フォームで聞かれたときに入ります）<input id="mccSgKana" value="${esc(s.kana || "")}" placeholder="例：フクイ ショウ" autocomplete="off" /></label>
      <label class="mcc-field">ローマ字の名前（アポの案内メールの署名に入ります。名・姓の順。空ならフリガナから作ります）<input id="mccSgRo" value="${esc(s.romaji || "")}" placeholder="${esc(s.romajiAuto ? `自動：${s.romajiAuto}` : "例：Sho Fukui")}" autocomplete="off" /></label>
      <label class="mcc-field">携帯電話（アポの案内メールの署名に入ります。空なら部署の電話だけ）<input id="mccSgMb" value="${esc(s.mobile || "")}" placeholder="例：080-1234-5678" inputmode="tel" autocomplete="off" /></label>
      <label class="mcc-field">署名${s.own ? "" : '<small style="font-weight:400">いまは自動で作った署名です。直して保存すると、こちらが使われます</small>'}<textarea id="mccSgSig" style="min-height:240px;font-family:inherit">${esc(s.sig || "")}</textarea></label></div>`);
  }
  // ---- アポの当日の案内メール（2026-12-01 福井さん「アポ獲得者の Gmail から自動送信」）----
  //   見本（自分が取ったアポとして作る）を見て、自分あてにテスト送信できる。
  //   送り方はいつも「取った人の Gmail から自動で送る」（2026-12-03 福井さん「FS に下書きを作成する必要はありません」で切り替えをなくした）
  // FS ごとの会議室 URL の欄（管理者にだけサーバーが rooms を返す）。未登録の FS を上に出して、すぐ気づけるようにする
  function roomsHtml(rooms) {
    if (!rooms || !rooms.length) return "";
    const list = [...rooms].sort((a, b) => (a.url ? 1 : 0) - (b.url ? 1 : 0));
    return `<div class="mcc-field">FS の会議室 URL（設定 → 登録リンク）<p class="mcc-note" style="margin:2px 0 6px">これが無い FS のアポは、案内メールを送れません。FS から聞いた Zoom の URL を入れてください（カレンダーの招待からコピーした URL でも大丈夫です）。</p>
      <div style="display:grid;gap:6px">${list.map((r) => `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
        <span style="min-width:7em;font-weight:700;${r.url ? "" : "color:#B4441F"}">${esc(r.name)}${r.url ? "" : "（未登録）"}</span>
        <input class="mcc-sel" data-amroomv="${esc(r.email)}" value="${esc(r.url || "")}" placeholder="https://us02web.zoom.us/j/…" autocomplete="off" style="flex:1;min-width:200px;max-width:none" />
        <button type="button" class="mca-sfb" data-amroom="${esc(r.email)}">入れる</button></div>`).join("")}</div></div>`;
  }
  // メンバーごとの名乗り（管理者だけ。2026-12-03「フォーマット厳守」）：姓・ローマ字・携帯が欠けている人は案内メールを送れないので、
  //   足りない人を上に赤で出して、その場で入れられるようにする（入れる先は本人の「自分の署名・名乗り」と同じ）
  // どこから来た値か（2026-12-07）：MOCHICALL＝ここで入れた値／メンバー管理＝メンバー管理の値／自動＝フリガナや署名から作った値。
  //   MOCHICALL とメンバー管理の両方に入っていて食い違う人は印を付ける（直すのは今までどおり、この画面の MOCHICALL の欄）
  const FROM_LABEL = { mochicall: "MOCHICALL", member: "メンバー管理", auto: "自動" };
  function fromHtml(label, from, conflict, memVal) {
    if (!from && !conflict) return "";
    return `<span style="margin-right:10px">${label}：${from ? `<span style="padding:0 6px;border-radius:8px;background:${from === "mochicall" ? "#E1F5EE" : from === "member" ? "#E6F1FB" : "#F1EFE8"};color:#0d5b47">${FROM_LABEL[from]}</span>` : ""}${conflict ? `<b style="color:#B4441F;margin-left:6px">メンバー管理と食い違い（${esc(memVal)}）</b>` : ""}</span>`;
  }
  function peopleHtml(people) {
    if (!people || !people.length) return "";
    return `<div class="mcc-field">メンバーの名乗り（案内メールの名乗り・担当の紹介・署名に入ります）<p class="mcc-note" style="margin:2px 0 6px">足りない人がいると、その人が取った・担当するアポの案内メールは送られません。姓は名前の頭の部分（例：森康晴 → 森）、ローマ字は「名　姓」（例：Yasuharu Mori）です。</p>
      <div style="display:grid;gap:8px">${people.map((p) => `<div style="display:grid;gap:4px;border:1px solid ${p.miss.length ? "#F0C9BC" : "var(--c-line,#d0ddd8)"};border-radius:8px;padding:6px 8px">
        <div style="font-weight:700;${p.miss.length ? "color:#B4441F" : ""}">${esc(p.name)}${p.fs ? "（FS）" : ""}${p.miss.length ? `<small style="font-weight:400">　足りない：${esc(p.miss.map((x) => x.replace(/^.*さんの/, "")).join("・"))}</small>` : ""}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
          <input class="mcc-sel" data-mpsei="${esc(p.email)}" value="${esc(p.sei)}" placeholder="姓" autocomplete="off" style="width:6em" />
          <input class="mcc-sel" data-mpro="${esc(p.email)}" value="${esc(p.romaji)}" placeholder="ローマ字（名 姓）" autocomplete="off" style="flex:1;min-width:150px;max-width:none" />
          <input class="mcc-sel" data-mpmb="${esc(p.email)}" value="${esc(p.mobile)}" placeholder="携帯 080-…" inputmode="tel" autocomplete="off" style="width:10em" />
          <button type="button" class="mca-sfb" data-mpsave="${esc(p.email)}">入れる</button></div>
        ${p.from ? `<div style="font-size:11px;color:var(--c-sub,#5f6f69)">${fromHtml("ローマ字", p.from.romaji, p.conflict && p.conflict.romaji, p.memberRomaji)}${fromHtml("携帯", p.from.mobile, p.conflict && p.conflict.mobile, p.memberMobile)}</div>` : ""}</div>`).join("")}</div></div>`;
  }
  async function apoMailDialog(fsEmail = "") {
    let c; try { c = await api(`/api/mccall/apo-mail-settings${fsEmail ? `?fs=${encodeURIComponent(fsEmail)}` : ""}`); } catch (e) { toast(e.message); return; }
    const sm = c.sample || {};
    const w = dialog("アポの案内メール", "アポを記録した直後に、アポを取った人の Gmail から先方へ当日の案内（担当 FS の Zoom の URL）を自動で送り、担当 FS を CC に入れます。送れないとき（Google 連携が無い・FS の会議室 URL が無い・宛先が無い）は送らずに、アポを取った人の Gmail に下書きを作ります。", "閉じる", async () => {}, `<div style="display:grid;gap:8px;margin-top:12px">
      <label class="mcc-field">見本の担当 FS<select class="mcc-sel" id="mccAmFs" style="max-width:none">${(sm.fsList || []).map((f) => `<option value="${esc(f.email)}"${f.email === (sm.fs && sm.fs.email) ? " selected" : ""}>${esc(f.name)}</option>`).join("")}</select></label>
      <p class="mcc-note">見本：あなたが「テスト株式会社 テスト様」のアポを取ったときに、あなたの Gmail から送られる中身です。署名の名前・ローマ字・携帯は「自分の署名・名乗り」で直せます。${sm.noMochica ? "" : '<b style="color:var(--c-warn)">本文に MOCHICA が入っています</b>'}</p>
      ${(sm.missing || []).length ? `<p class="mcc-note" style="color:#B4441F;font-weight:700">型どおりに作るための情報が足りないので、このままでは送られません：${esc(sm.missing.join("・"))}</p>` : ""}
      <div class="mcc-field">件名<div style="border:1px solid var(--c-line,#d0ddd8);border-radius:8px;padding:8px">${esc(sm.subject || "")}</div></div>
      <div class="mcc-field">本文<pre style="white-space:pre-wrap;border:1px solid var(--c-line,#d0ddd8);border-radius:8px;padding:8px;margin:0;max-height:320px;overflow:auto;font-family:inherit;font-size:13px">${esc(sm.bodyText || "")}</pre></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="mcc-btn" id="mccAmSig">自分の署名・名乗り</button>
        <button type="button" class="mcc-btn" id="mccAmTest"${c.google ? "" : " disabled"}>自分あてにテスト送信</button>${c.google ? "" : '<span class="mcc-note">Google 連携が無いので送れません</span>'}</div>
      ${roomsHtml(c.rooms)}${peopleHtml(c.people)}</div>`);
    w.querySelectorAll("[data-mpsave]").forEach((b) => b.addEventListener("click", async () => {
      const e = b.dataset.mpsave, v = (k) => (w.querySelector(`input[data-${k}="${e}"]`) || {}).value || ""; b.disabled = true;
      try {
        const r = await api("/api/mccall/mail-person", { method: "PUT", body: JSON.stringify({ email: e, sei: v("mpsei"), romaji: v("mpro"), mobile: v("mpmb") }) });
        toast(r.miss && r.miss.length ? `入れました（まだ足りない：${r.miss.join("・")}）` : "入れました。この人の案内メールは型どおりに送れます"); reopen();
      } catch (err) { toast(err.message); b.disabled = false; }
    }));
    // FS の会議室 URL（管理者だけ。2026-12-03）：URL が無い FS のアポは案内メールを送れないので、FS から聞いた URL を代わりに入れる
    w.querySelectorAll("[data-amroom]").forEach((b) => b.addEventListener("click", async () => {
      const inp = w.querySelector(`input[data-amroomv="${b.dataset.amroom}"]`); b.disabled = true;
      try { await api("/api/mccall/fs-room", { method: "PUT", body: JSON.stringify({ email: b.dataset.amroom, url: inp.value }) }); toast("会議室 URL を入れました"); reopen(); }
      catch (err) { toast(err.message); b.disabled = false; }
    }));
    const reopen = () => { const fs = w.querySelector("#mccAmFs").value; w.querySelector("[data-x]").click(); apoMailDialog(fs); };
    w.querySelector("#mccAmFs").addEventListener("change", reopen);
    w.querySelector("#mccAmSig").addEventListener("click", () => senderDialog(reopen));
    w.querySelector("#mccAmTest").addEventListener("click", async (e) => {
      e.target.disabled = true;
      try { const r = await post("/api/mccall/apo-mail-test", { fs: w.querySelector("#mccAmFs").value }); toast(`${r.to} にテスト送信しました（件名の頭に【テスト】）`); }
      catch (err) { toast(`テスト送信できませんでした：${err.message}`); }
      e.target.disabled = false;
    });
  }

  // アポ禁の申請（2026-12-07 福井さん「アポ禁申請依頼を社員に出せるように」）。
  //   インターン生が理由とメモを送ると、チームの社員に Chat で URL が届く。承認されたときだけ、アポ禁の名簿に入る（server/mcban.js）
  const BAN_REQ_REASONS = ["先方から断り", "取引NG", "競合", "その他"];
  // opt は架電結果から開いたときの初期値（理由の初期値・メモの頭に付ける言葉）。申請が通ったら、同じ会社を開いている架電結果の欄を「送りました」にする（二重送信を防ぐ）
  function banRequestDialog(opt = {}) {
    if (!S.d) return; const L = S.d.lead;
    const w = dialog(`アポ禁の申請：${L.company || ""}`, "チームの社員に、アポ禁（アプローチ禁止）にしてよいか確かめてもらいます。承認されるまで、この会社には今までどおりかけられます。",
      "申請する", async (w) => {
        const reason = w.querySelector("[data-br]").value, memo = w.querySelector("[data-bm]").value.trim();
        if (!reason) throw new Error("理由を選んでください");
        const j = await post("/api/mccall/ban-requests", { leadId: L.id, reason, memo });
        toast(`「${L.company || ""}」のアポ禁を申請しました。${j.told || j.warn || ""}`);
        if (S.f && S.d && S.d.lead === L) { S.f.banSent = true; drawCenter(); }   // ほかの会社に移っていたら触らない
      }, `<div style="display:grid;gap:8px;margin-top:12px">
        <label class="mcc-field">理由 <b style="color:#b42318">*</b><select class="mcc-sel" style="max-width:none;width:100%" data-br><option value="">選んでください</option>${BAN_REQ_REASONS.map((o) => `<option${opt.reason === o ? " selected" : ""}>${esc(o)}</option>`).join("")}</select></label>
        <label class="mcc-field">相手の言葉・メモ（200字まで）<textarea data-bm maxlength="200" placeholder="どう言われたか（例：受付で「今後一切の営業電話はお断り」と言われた）">${esc((opt.memoHead || "") + ((S.f && S.f.memo) || ""))}</textarea></label></div>`);
    return w;
  }
  // Chat の URL（#call/ban/申請番号）から開く：申請の中身を見て、承認・却下できる（申請した人は見るだけ）
  window.mcBanOpen = async function (id) {
    let j; try { j = await api(`/api/mccall/ban-requests/${encodeURIComponent(id)}`); } catch (e) { toast(e.message); return; }
    const r = j.item, st = { pending: "申請中", approved: "承認済み", rejected: "却下済み" }[r.status] || r.status;
    const body = `<div class="mcc-note" style="display:grid;gap:4px;margin-top:8px"><div><b>${esc(r.company)}</b>${r.phone ? `（${esc(r.phone)}）` : ""}</div><div>理由：${esc(r.reason)}</div>
      ${r.memo ? `<div>相手の言葉・メモ：${esc(r.memo)}</div>` : ""}<div>申請した人：${esc(r.requesterName)}${r.team ? `（${esc(r.team)}チーム）` : ""}</div>
      <div>状態：<b>${esc(st)}</b>${r.decidedBy ? `（${esc(r.decidedBy)}さん）` : ""}${r.note ? `　${esc(r.note)}` : ""}</div></div>`;
    if (!j.canDecide) { dialog("アポ禁の申請", "", "閉じる", () => {}, body).querySelector("[data-x]").hidden = true; return; }
    const w = dialog("アポ禁の申請", "承認すると、この会社はアポ禁（アプローチ禁止）の名簿に入り、MOCHICALL からかけられなくなります。", "承認する", async (w) => {
      const o = await post(`/api/mccall/ban-requests/${r.id}/decide`, { decision: "approve", note: w.querySelector("[data-bn]").value.trim() });
      toast(`承認しました。${o.told || ""}`);
    }, `${body}<label class="mcc-field" style="margin-top:8px">却下するときの理由（任意）<input data-bn maxlength="200" autocomplete="off" /></label>`);
    const rej = document.createElement("button"); rej.className = "mcc-btn"; rej.textContent = "却下する";
    rej.addEventListener("click", async () => { rej.disabled = true; try { const o = await post(`/api/mccall/ban-requests/${r.id}/decide`, { decision: "reject", note: w.querySelector("[data-bn]").value.trim() }); toast(`却下しました。${o.told || ""}`); w.remove(); S.dlg = null; } catch (e) { rej.disabled = false; toast(e.message); } });
    w.querySelector("[data-ok]").before(rej);
  };
  // 「禁止ではない」の確認依頼（2026-12-09 福井さん「アプローチ禁止ではないのにかけられない。社員が確認して許可するフローを」）。
  //   名前・電話が同じだけの別の会社が禁止の名簿に当たることがある。理由を書いて頼むと、チームの社員に Chat で URL が届き、
  //   社員が当たっている禁止を見比べて許可すると、この会社は MOCHICALL からかけられるようになる（server/mcban.js）
  const banHitsHtml = (bs) => (bs || []).map((h) => `<li><b>${esc(h.company || "（会社名なし）")}</b>　<small>${esc([h.source, h.by ? `${h.by}で一致` : "", h.reason].filter(Boolean).join("・"))}</small></li>`).join("");
  function banOkRequestDialog() {
    if (!S.d) return; const L = S.d.lead;
    return dialog(`禁止ではないと確認を頼む：${L.company || ""}`, "チームの社員に、この会社が本当にアプローチ禁止か確かめてもらいます。許可されるまでは、今までどおりかけられません。",
      "確認を頼む", async (w) => {
        const memo = w.querySelector("[data-bom]").value.trim();
        if (!memo) throw new Error("なぜ禁止ではないと思うかを書いてください");
        const j = await post("/api/mccall/ban-ok-requests", { leadId: L.id, memo });
        // 管理者は自分で許可できるので、Chat の URL を待たずに、そのまま許可・却下の窓を開く（2026-12-15 福井さん「管理者の OK が出たら突破できるように」）
        if (S.admin && j.id) { setTimeout(() => window.mcBanOkOpen(j.id), 0); return; }
        toast(`「${L.company || ""}」の確認を頼みました。${j.told || j.warn || ""}`);
      }, `<label class="mcc-field" style="margin-top:12px">なぜ禁止ではないと思うか <b style="color:#b42318">*</b>（200字まで）<textarea data-bom maxlength="200" placeholder="例：禁止になっているのはグループの別の会社（ライクキッズ）で、この会社（ライク株式会社）ではない"></textarea></label>`);
  }
  // Chat の URL（#call/banok/番号）から開く：当たっている禁止を見比べて、許可・却下できる（頼んだ人は見るだけ）
  window.mcBanOkOpen = async function (id) {
    let j; try { j = await api(`/api/mccall/ban-ok-requests/${encodeURIComponent(id)}`); } catch (e) { toast(e.message); return; }
    const r = j.item, st = { pending: "確認待ち", approved: "許可済み", rejected: "却下済み" }[r.status] || r.status;
    const hits = j.now || r.bans;
    const body = `<div class="mcc-note" style="display:grid;gap:4px;margin-top:8px"><div><b>${esc(r.company)}</b>${r.phone ? `（${esc(r.phone)}）` : ""}</div>
      <div>禁止ではないと思う理由：${esc(r.memo)}</div><div>頼んだ人：${esc(r.requesterName)}${r.team ? `（${esc(r.team)}チーム）` : ""}</div>
      <div>${j.now ? "いま当たっている禁止" : "頼んだときに当たっていた禁止"}：${hits.length ? `<ul style="margin:4px 0 0 1.2em;padding:0">${banHitsHtml(hits)}</ul>` : "（いまは当たっていません）"}</div>
      <div>状態：<b>${esc(st)}</b>${r.decidedBy ? `（${esc(r.decidedBy)}さん）` : ""}${r.note ? `　${esc(r.note)}` : ""}</div></div>`;
    if (!j.canDecide) { dialog("禁止ではないの確認依頼", "", "閉じる", () => {}, body).querySelector("[data-x]").hidden = true; return; }
    const w = dialog("禁止ではないの確認依頼", "当たっている禁止の会社と、この会社が別の会社か確かめてください。許可すると、いま当たっている禁止はこの会社には効かなくなり、MOCHICALL からかけられます（kincall など、ほかの画面は今までどおり止まります）。", "許可する", async (w) => {
      const o = await post(`/api/mccall/ban-ok-requests/${r.id}/decide`, { decision: "approve", note: w.querySelector("[data-bon]").value.trim() });
      toast(`許可しました。${o.told || ""}`);
    }, `${body}<label class="mcc-field" style="margin-top:8px">ひとこと（任意。却下のときは理由を書くと伝わります）<input data-bon maxlength="200" autocomplete="off" /></label>`);
    const rej = document.createElement("button"); rej.className = "mcc-btn"; rej.textContent = "却下する（禁止のまま）";
    rej.addEventListener("click", async () => { rej.disabled = true; try { const o = await post(`/api/mccall/ban-ok-requests/${r.id}/decide`, { decision: "reject", note: w.querySelector("[data-bon]").value.trim() }); toast(`却下しました。${o.told || ""}`); w.remove(); S.dlg = null; } catch (e) { rej.disabled = false; toast(e.message); } });
    w.querySelector("[data-ok]").before(rej);
  };

  //   oneTap＝結果を押した瞬間の記録（コールのみ・不在のいる時間・受付の断り文句）。ボタン・Enter から呼ばれたときは true にならない。
  //   コールモード中は、このあと次の会社へ自動で発信する。押した瞬間の記録のときは、取り消せるよう最低3秒は待つ（public/mccm.js）
  async function record(oneTap) {
    if (!S.d || !ready() || S.busy) return; S.busy = true;
    const f = S.f; const L = S.d.lead; const company = L.company;
    const gate = { name: f.gate.name || (L.gate && L.gate.name) || "", hours: f.gate.hours || (L.gate && L.gate.hours) || "", direct: f.gate.direct || (L.gate && L.gate.direct) || "", biz: f.gate.biz || (L.gate && L.gate.biz) || "" };
    const body = { reach: f.reach, outcome: f.outcome, reason: f.reason, apoWho: f.outcome === "apo" ? f.apoWho : "", memo: f.memo, phone: f.phone || L.phone, gate, noRetry: f.noRetry, hearing: f.reach === "person" ? hearingBody() : null, hearHand: handList(), hearByMail: f.outcome === "apo" && f.reach === "person" && !!f.hearByMail,
      callbackId: f.callbackId, callbackSource: f.nextAt && ["gate","person"].includes(f.reach) && f.outcome !== "apo" ? f.callbackSource : "", customerQuote: f.customerQuote, nextAt: f.outcome === "redial" ? new Date().toISOString() : f.nextAt || null, apoAt: f.apoAt ? new Date(f.apoAt).toISOString() : null, apoMin: f.outcome === "apo" && f.apoMin ? Number(f.apoMin) : null,
      // 不在のときの「いる時間」（アポ施策①）。時刻を選ばずに Enter で記録したときも「聞けず」として数える
      hoursAsk: f.outcome === "absent" ? f.hoursAsk || (f.nextAt ? "指定" : "聞けず") : "",
      // 担当者の印象（担当者と話せたときだけ・任意。押していなければ送らない）
      imp: f.reach === "person" && f.imp && Object.keys(f.imp).length ? f.imp : null,
      talkId: S.d.talk ? S.d.talk.id : null, dialAt: f.dialAt || null, inbound: isInbound(L.id) ? S.inbound.id : null, sfPick: f.picks,
      // コールモード中の架電だったか（効き目をレポートで比べるため）。発信したときの値。発信していない記録（折り返しの着信）は、いまのオン・オフ
      callMode: f.cm ?? cm("mark", false) ?? null };
    try {
      const j = await post(`/api/mccall/leads/${L.id}/log`, body);
      ls.del(memoKey(L.id));   // 記録に入ったので書きかけは消す
      // 不在の追いかけで「高」を選んでいたら、記録が通ったあとに印を付ける（失敗しても記録は成功のまま。fuHighSet が知らせる）
      if (f.outcome === "absent" && f.nextAt && f.fuHigh && !L.fu_high_at && canFuHigh(L)) fuHighSet(L.id, true);
      const what = crumb();
      S.queue = S.queue.filter((x) => x.id !== L.id); if (isInbound(L.id)) S.inbound = null;
      const ap = j.apo, apoTx = ap && ap.fs ? ` → ${ap.fs.name}さん${ap.fs.other ? "（他チーム）" : ""}に渡しました${ap.fsCal && ap.notified ? "（予定・知らせ済み）" : ""}${ap.mail && ap.mail.sent ? "・先方に案内メールを送りました" : ""}` : "";
      toast(`記録しました：${company} ${what}${apoTx}${j.nextAt ? ` → ${tm(j.nextAt)} に掛け直し` : ""}`, { undo: j.logId });
      // アポの警告（FS に知らせが届かない など）は、次の会社を開いても消えないように持っておく（drawNotices で上に出す）
      if (ap && ap.warn && ap.warn.length) { S.apoWarn = { at: Date.now(), items: ap.warn.map((t) => `${company}のアポ：${t}`) }; drawNotices(); }
      if (S.pace) { S.pace.lastAt = new Date().toISOString(); S.pace.hourCalls++; paceTick(); }   // 記録した瞬間から次の発信までを数え始める（読み直しを待たない）
      loadStats(); S.busy = false;
      setTimeout(loadStats, 8000);   // SF への書き込みは記録のあとで行うので、少し待って書けたかを確かめ直す
      // 次の会社を開いたあとも、記録のたびに読み直す（今日かけるリストの「残り」をすぐ減らすため。
      //   前は順番が5件を切るまで読み直さず、数字が古いままだった。2026-11-25 福井さん）
      // 再架電は次の会社へ進まず、同じ会社を開き直して、もう一度「かける」を押せるようにする。コールモードでも自動ではかけない（押す人が番号を選び直せるように）
      if (f.outcome === "redial") { S.cache.delete(L.id); await open(L.id); loadQueue(false); return; }
      const n = nextItem(); if (n) { await open(n.id); loadQueue(false); } else { S.d = null; await loadQueue(true); }
      cm("next", n ? n.id : 0, oneTap === true);   // コールモード中なら、開いた会社へ自動で発信（オフなら何もしない）
    } catch (e) {
      S.busy = false;
      // アプローチ禁止で止まったときは、その場で確認を頼めるようにする（開いたときは禁止に当たっていなかった会社でも、記録の時に当たることがある）。
      //   社員か管理者が許可すると例外に入り、もう一度「記録」を押せば通る（2026-12-15 福井さん）
      const banAct = e.data && e.data.ban && S.d ? { label: S.admin ? "禁止ではないと確認して許可する" : "禁止ではないと確認を頼む", fn: async () => { banOkRequestDialog(); } } : null;
      // 記録できない会社（アーカイブ・禁止など）にかけてしまったときに、先へ進めなくならないようにする（2026-12-21 福井さん「松尾建築のようなアーカイブ企業」）。
      //   発信したあとは「飛ばす」ボタンを出さない作りなので、記録に失敗したときだけ、知らせの帯と S キーから飛ばせるようにする
      const skipAct = S.d ? { label: "飛ばして次へ（S）", fn: skip } : null; S.recFail = S.d ? S.d.lead.id : null;
      const acts = banAct ? { act: banAct, ...(skipAct ? { act2: skipAct } : {}) } : skipAct ? { act: skipAct } : {};
      setNotice([{ kind: "danger", text: `記録できませんでした：${e.message}${banAct ? "。禁止ではないときは、確認を頼んで許可されたら、もう一度記録してください" : ""}${skipAct ? "。記録できない会社は「飛ばして次へ」で次の会社へ進めます" : ""}`, ...acts }]);
    }
  }
  async function skip() {
    // 飛ばしたことをサーバーにも残す（レポートの「飛ばした」に数えるため。開いていた印もここで外れる）
    if (!S.d) return; const id = S.d.lead.id; post(`/api/mccall/leads/${id}/skip`).catch(() => {}); if (isInbound(id)) S.inbound = null;
    S.skipped.add(id); saveSkippedIds(S.skipped);
    S.queue = S.queue.filter((x) => x.id !== id);
    const n = nextItem(); if (n && n.id !== id) await open(n.id);
    else { S.d = null; await loadQueue(true); }
    cm("next", n && n.id !== id ? n.id : 0, false);   // コールモード中は「飛ばす」のあとも次の会社へ自動で発信
  }
  function release() { if (S.d) post(`/api/mccall/leads/${S.d.lead.id}/release`).catch(() => {}); }
  async function undo(logId) {
    try { const j = await post(`/api/mccall/logs/${logId}/undo`); toast(`取り消しました${j.sf ? `（${j.sf}）` : ""}`); loadStats(); release(); S.cache.delete(j.leadId); await open(j.leadId); }
    catch (e) { toast(`取り消せませんでした：${e.message}`); }
  }

  // これまでの日ごとの見出し・時刻（main 2026-11-23 福井さん「過去のメモが見にくい」）。WD は曜日（main では定義が抜けていた）
  const WD = "日月火水木金土";
  const dayHead = (d) => { const x = new Date(d); if (isNaN(x)) return String(d).slice(0, 10); const y = x.getFullYear() !== new Date().getFullYear() ? `${x.getFullYear()}/` : ""; return `${y}${x.getMonth() + 1}/${x.getDate()}（${WD[x.getDay()]}）`; };
  const hhmm = (d) => { const x = new Date(d); return isNaN(x) ? "" : `${String(x.getHours()).padStart(2, "0")}:${String(x.getMinutes()).padStart(2, "0")}`; };
  function syncCallTools() {
    const connected = phase() === "person";
    const right = $("mccRight");
    if (connected && !right.classList.contains("connected")) S.f.tool = "mccWork";
    right.classList.toggle("connected", connected);
    $("mccToolTabs").hidden = $("mccHistory").hidden = !connected;
    $("mccTl").hidden = connected;
    for (const [id] of CALL_TOOLS) {
      const panel = $(id), tab = $(id + "Tab");
      const active = connected && S.f.tool === id;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      panel.hidden = connected ? !active : id === "mccMemoPanel";
      if (connected) {
        panel.setAttribute("role", "tabpanel");
        panel.setAttribute("aria-labelledby", tab.id);
        panel.tabIndex = 0;
      } else {
        panel.removeAttribute("role"); panel.removeAttribute("aria-labelledby"); panel.removeAttribute("tabindex");
      }
    }
  }
  function showCallTool(id, focus = false) {
    if (phase() !== "person") return;
    S.f.tool = id;
    syncCallTools();
    if (focus) $(id + "Tab").focus();
  }
  function showCallHistory() {
    if (!S.d) return;
    const w = dialog(`架電履歴（${S.d.timeline.length}件）`, "", "閉じる", () => {}, '<div data-history></div>');
    w.querySelector("[data-x]").remove();
    drawTl(w.querySelector("[data-history]"), () => { w.remove(); S.dlg = null; });
  }
  function drawRight() { drawTalk(); drawWork(); drawTl(); }
  function drawTalk() {
    const box = $("mccTalk"); if (!box) return; const d = S.d; if (!d) { box.innerHTML = ""; return; }
    const previous = $("mccTalkText"); const keep = S.talkKeep; S.talkKeep = null;   // 真ん中の列が作り直された直後は、作り直す前に覚えた位置を使う
    const prevText = previous ? previous.textContent : keep ? keep.text : null, prevTop = previous ? previous.scrollTop : keep ? keep.top : 0;
    box.innerHTML = scriptHtml(d);
    const sc = $("mccScript"); if (sc) sc.addEventListener("toggle", () => ls.set("mcc_script_open", sc.open ? "1" : "0"));
    box.querySelectorAll("[data-tst]").forEach((b) => b.addEventListener("click", () => setTalkStage(Number(b.dataset.tst))));
    box.querySelector("[data-tkedit]")?.addEventListener("click", () => editTalkHere(d.lead));
    // 「前のページ／次のページ」は外した（2026-12-06 オーナー決定。一度も押されなかった）。長いトークは枠の中で縦に読む。
    //   同じトークを描き直したときは、読んでいた位置に戻す（結果を選ぶたびに先頭へ戻らないように）
    const book = $("mccTalkText"); if (book && prevText === book.textContent) book.scrollTop = prevTop;
  }
  // 架電画面からトークを直す。保存したら、いま開いている会社をすぐ新しいトークで出し直す（次の会社を待たずに確かめられるように）
  function editTalkHere(L) {
    const l = S.lists.find((x) => x.id === L.list_id) || { id: L.list_id, name: L.list || "このリスト" };
    talkDialog(l, async () => {
      try {
        const d = await api(`/api/mccall/leads/${L.id}`);
        if (S.d && S.d.lead.id === L.id) { S.d = d; drawTalk(); }
        toast("トークを保存しました（この会社から新しいトークで出しています）");
      } catch (e) { toast(`トークは保存しましたが、表示を読み直せませんでした：${e.message}（次に開く会社から使います）`); }
    });
  }
  const REC_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#1d9e75" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;margin-right:3px"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4.5" height="6.5" rx="2"/><rect x="16.5" y="14" width="4.5" height="6.5" rx="2"/></svg>';
  // ---- 資料のどこを見たか（2026-12-15 福井さん「調布白雲福祉会でどのページを見たのか取れていなかった。MOCHICALL 上でも資料のどこを見ているか分かるように」）----
  //   送った資料（doc-room）のページごとの見た秒数を、履歴の上に棒で出す。電話の前に「どこに興味がありそうか」が分かるように。
  //   会社を開いた後に別に読む（doc-room を待って会社を開くのを遅くしない）。同じ会社は2分は読み直さない（サーバーも2分控える）
  const DP = new Map();   // リードの番号 → { at, j }
  const DP_ICO = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#1d9e75" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M14 3v5h5"/><path d="M9 17v-2M12 17v-4M15 17v-6"/></svg>';
  function loadDocPages(d) {
    if (!d || !d.docRooms) return;
    const id = d.lead.id, c = DP.get(id);
    if (c && (c.busy || Date.now() - c.at < 120e3)) return;
    DP.set(id, { ...(c || {}), busy: true });
    api(`/api/mccall/leads/${id}/doc-pages`).catch((e) => ({ items: [], err: `資料のどこを見たかを読めませんでした（${e.message}）` }))
      .then((j) => { DP.set(id, { at: Date.now(), j }); if (S.d && S.d.lead.id === id) { const el = $("mccTl") && $("mccTl").querySelector("[data-dp]"); if (el) el.outerHTML = docPagesBox(S.d); } });
  }
  function docPagesBox(d) {
    if (!d || !d.docRooms) return "";
    const c = DP.get(d.lead.id), j = c && c.j;
    if (!j) return '<div class="mcc-dp" data-dp><p class="mcc-note">送った資料のどこを見たかを読み込んでいます…</p></div>';
    if (!(j.items || []).length) return j.err ? `<div class="mcc-dp" data-dp><p class="mcc-note">${esc(j.err)}</p></div>` : '<div data-dp hidden></div>';
    return `<div class="mcc-dp" data-dp>${j.items.map(dpItem).join("")}${j.err ? `<p class="mcc-note">${esc(j.err)}</p>` : ""}</div>`;
  }
  function dpItem(x) {
    const head = `<div class="mcc-dp-h">${DP_ICO}<b>資料のどこを見たか</b><small>${esc(x.docName || "資料")}・${esc(x.who || "")} ${esc(day(x.sentAt))} 送付</small></div>`;
    if (!x.views) return `<div class="mcc-dp-one">${head}<p class="mcc-note">まだ見られていません。</p></div>`;
    const sum = [`${x.views}回`, x.totalSec ? `合計 ${dfSec(x.totalSec)}` : "", x.lastView ? `最後 ${dfAgo(x.lastView)}` : "",
      x.cta ? `予約画面を開いた${x.lastCta ? `（${dfAgo(x.lastCta)}）` : ""}` : "", x.booked ? "予約済み" : ""].filter(Boolean).join("・");
    const live = x.live && x.live.at && Date.now() - Date.parse(x.live.at) < 4 * 60e3 ? `<div class="mcc-dp-live">いま見ています${x.live.label ? `：${esc(x.live.label)}` : ""}</div>` : "";
    // 棒の長さは、その資料でいちばん長く見たページを 100 にする（どこが長いかを見比べやすいように）
    const bar = (label, sec, max, top) => `<div class="mcc-dp-row${top ? " top" : ""}"><span class="l" title="${esc(label)}">${esc(label)}</span><span class="b"><i style="width:${Math.max(4, Math.round((sec / (max || 1)) * 100))}%"></i></span><span class="s">${esc(dfSec(sec))}</span></div>`;
    const rows = [];
    if (x.pvSec) rows.push(bar("最初の紹介動画", x.pvSec, x.pvSec, false));
    for (const doc of x.docs || []) {
      if (doc.kind === "video") { if (doc.sec) rows.push(bar(`${doc.title}（動画${doc.reach != null ? `・${doc.reach}%まで` : ""}）`, doc.sec, doc.sec, false)); continue; }
      // 紹介動画だけ見て、資料のページは開いていない（調布白雲福祉会の形）と分かるように、何も見ていない資料も1行出す
      if (!(doc.pages || []).length) { rows.push(`<div class="mcc-dp-doc">${esc(doc.title)}<small>ページは見られていません${doc.pageCount ? `（全${doc.pageCount}ページ）` : ""}</small></div>`); continue; }
      const max = Math.max(...doc.pages.map((p) => p.sec));
      rows.push(`<div class="mcc-dp-doc">${esc(doc.title)}<small>${doc.pageCount ? `${doc.maxPage || 0}／${doc.pageCount}ページまで` : ""}</small></div>`);
      for (const p of doc.pages) rows.push(bar(p.label, p.sec, max, p.sec === max));
    }
    const who = (x.people || []).length > 1 ? `<small class="mcc-dp-who">見た人：${x.people.map((p) => `${esc(p.who)} ${p.views}回`).join("・")}</small>` : "";
    const none = rows.length ? "" : '<p class="mcc-note">ページごとの記録がありません（開いてすぐ閉じた・画面を見ていなかった、などのときは数えられません）。</p>';
    return `<div class="mcc-dp-one">${head}<div class="mcc-dp-sum">${esc(sum)}</div>${live}${rows.join("")}${none}${who}</div>`;
  }
  function drawTl(box = $("mccTl"), closeHistory) {
    const d = S.d; if (!d || !box) return;
    // 「メモのあるものだけ」で、メモの無い記録（応答なしなど）をたためる（選んだ状態は覚えておく）
    //   メール配信（SF の B2BMA 連携・BALES のメール活動、本文がメールの形のもの）は本文があってもメモではないので外す
    //   （2026-11-25 福井さん「メモのあるものだけにしたときにメール配信は除く」。見分け方はサーバーの mchist.js の spokenText と同じ）
    const memoOnly = ls.get("mcc_tl_memo") === "1";
    const isMail = (t) => (t.src !== "kinbot" && /メール|mail|配信|B2BMA|Integration/i.test(`${t.title || ""} ${t.who || ""}`)) || /配信停止|%%unsubscribe%%|^\s*(件名|本文|TO|FROM)\s*[:：]/mi.test(t.text || "");
    const tl = slimTl(d.timeline);
    const gs = tlGroups(memoOnly ? tl.filter((t) => t.text && !isMail(t)) : tl);
    const when = (t) => (t.src === "SF" && !t.timed ? "" : hhmm(t.at));
    let lastDay = "";
    const rows = gs.map(({ t, n, last }, i) => {
      const h = dayHead(t.at); const dh = h !== lastDay ? `<div class="mcc-tday">${esc(h)}</div>` : ""; lastDay = h;
      return `${dh}<div class="mcc-ti ${esc(t.src)}"><div class="h"><span class="tm">${n > 1 ? `${esc(when(last))}〜${esc(when(t))}` : esc(when(t))}</span><span class="who">${esc(t.who || "")}</span><b>${esc(t.title)}${n > 1 ? `×${n}` : ""}</b>${t.biz ? `<span class="mcc-biz ${t.biz === "DOC" ? "doc" : "mo"}" title="${t.biz === "DOC" ? "DOC 事業部（kincall）の架電・活動" : "MO 事業部（MOCHICA）の架電・活動"}">${t.biz === "DOC" ? "DOC事業部" : "MO事業部"}</span>` : ""}<span class="src">${esc(t.src)}</span>${t.cross ? '<span class="mcc-badge doc">部署をまたぐ</span>' : ""}</div>
        ${t.text && n === 1 ? `<div class="t" data-ti="${i}" data-clamp="6">${esc(readable(t.text))}</div>` : ""}${t.rec ? ` <button data-rec="${t.logId}" class="mcc-recb">${REC_ICON}録音・文字起こし</button>` : ""}${t.impOk && n === 1 ? ` <button data-impb="${t.logId}">${t.imp ? "印象を直す" : "印象を付ける"}</button>` : ""}${t.apoEv ? ` <button data-apoev="${t.logId}">予定を直す</button>` : ""}${t.canEdit && t.logId && window.mcFix ? ` <button data-logedit="${t.logId}">記録を直す${t.edited ? "（直した記録）" : ""}</button>` : ""}${t.mine ? ` <button data-undo="${t.logId}">この記録を取り消す</button>` : ""}</div>`;
    }).join("");
    // これまでは残りの高さの中でスクロールする（メモとトークを読むのにスクロールが要らないように）
    box.innerHTML = `${closeHistory ? "" : `<div class="mcc-tlh"><h3>これまで（${tl.length}件）</h3>${tl.length ? `<button class="mcc-chip" id="mccTlMemo" aria-pressed="${memoOnly}">メモのあるものだけ</button>` : ""}</div>`}${histNote(d)}${closeHistory ? "" : docPagesBox(d)}
      ${rows ? `<div class="mcc-tl">${rows}</div>` : `<p class="mcc-note">${d.timeline.length ? "メモのある記録はまだありません。" : "まだやりとりの記録はありません。"}</p>`}`;
    const mo = box.querySelector("#mccTlMemo"); if (mo) mo.addEventListener("click", () => { ls.set("mcc_tl_memo", memoOnly ? "0" : "1"); drawTl(box, closeHistory); });
    if (!closeHistory) loadDocPages(d);
    // 長いメモは、メモそのものを押すと開く・たたむ。はみ出しているものだけに「…全文を読む」も付ける
    //   （2026-12-06 に「全部見る」を外したが、押せると気づかれなかったため、2026-12-15 福井さんの依頼で、はみ出したものだけに戻した）
    clampMore(box);
    box.querySelectorAll("[data-undo]").forEach((b) => b.addEventListener("click", () => {
      closeHistory?.();
      dialog("この記録を取り消しますか", "SF に書いた活動も消します。取り消すと、この会社は記録する前の状態に戻ります。", "取り消す", () => undo(b.dataset.undo));
    }));
    box.querySelectorAll("[data-apoev]").forEach((b) => b.addEventListener("click", () => { closeHistory?.(); editApoEvent(b.dataset.apoev); }));
    // 記録を後から直す（2026-12-01 第4段）。いま書いている途中の入力を消さないよう、画面は開き直さずに知らせだけ出す
    box.querySelectorAll("[data-logedit]").forEach((b) => b.addEventListener("click", () => { closeHistory?.();
      window.mcFix.editLog(b.dataset.logedit, { onDone: (r) => { loadStats(); if (r && r.leadId) S.cache.delete(r.leadId); toast("記録を直しました（「これまで」は、この会社を開き直すと新しくなります）"); } }); }));
    box.querySelectorAll("[data-rec]").forEach((b) => b.addEventListener("click", () => recDialog(b.dataset.rec)));
    box.querySelectorAll("[data-impb]").forEach((b) => b.addEventListener("click", () => { closeHistory?.(); const t = (S.d.timeline || []).find((x) => String(x.logId) === b.dataset.impb); impDialog(b.dataset.impb, t && t.imp); }));
  }
  // 過去の架電の録音と文字起こし（2026-11-29 福井さん「過去架電の録音と文字起こしを見れるように」）
  //   録音は Zoom Phone のもの、文字起こしも Zoom が作ったものをそのまま出す（AI は呼ばない）。文字起こしの行を押すと、その場所から再生する
  const mss = (sec) => { const n = Math.max(0, Math.floor(sec || 0)); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`; };
  //   info：レポートの一覧から開くとき（S.d は今かけている会社なので、そこから題名を作れない）の題名とファイル名
  function recDialog(logId, info) {
    const t = !info && S.d && S.d.timeline.find((x) => String(x.logId) === String(logId));
    const title = info ? info.title : t ? `${dayHead(t.at)} ${hhmm(t.at)}　${t.who || ""}　${t.title || ""}` : "";
    const name = info ? info.name : `${(S.d && S.d.lead && S.d.lead.company) || "通話"}_${t ? `${dayHead(t.at)}${hhmm(t.at)}`.replace(/[（）:/]/g, "") : logId}`;
    const w = dialog("通話の録音と文字起こし", title, "閉じる", () => {}, `<div class="mcc-recv">
      <audio controls preload="metadata" src="/api/mccall/logs/${encodeURIComponent(logId)}/audio"></audio>
      <p class="mcc-note"><a href="/api/mccall/logs/${encodeURIComponent(logId)}/audio?download=1&name=${encodeURIComponent(name)}">録音をダウンロード</a><span data-aerr></span></p>
      <div class="mcc-rec-tr" data-tr><p class="mcc-note">文字起こしを読み込んでいます…</p></div></div>`);
    w.firstElementChild.classList.add("wide");
    w.querySelector("[data-x]").remove();
    const au = w.querySelector("audio"), tr = w.querySelector("[data-tr]");
    // 窓を閉じたら再生も止める（窓を消しても音だけ鳴り続けないように）
    new MutationObserver((_, o) => { if (!document.body.contains(w)) { au.pause(); au.removeAttribute("src"); au.load(); o.disconnect(); } }).observe(document.body, { childList: true });
    au.addEventListener("error", () => { w.querySelector("[data-aerr]").textContent = "　録音を読めませんでした（Zoom から消えたか、連携が切れています）"; });
    api(`/api/mccall/logs/${encodeURIComponent(logId)}/transcript`).then((j) => {
      if (!j.ok) { tr.innerHTML = `<p class="mcc-note">${esc(j.error || "読めませんでした")}</p>`; return; }
      if (!j.lines.length) { tr.innerHTML = `<p class="mcc-note">${esc(j.note || "文字起こしはありません")}</p>`; return; }
      tr.innerHTML = j.lines.map((x, i) => `<div class="ln" data-i="${i}">${x.t != null ? `<button data-t="${x.t}" title="ここから再生">${mss(x.t)}</button>` : "<span></span>"}<div><b>${esc(/^\+?[\d\s()-]{7,}$/.test(x.who || "") ? `相手（${x.who}）` : x.who || "")}</b>${esc(x.text)}</div></div>`).join("");
      // 全文をコピー（2026-12-07）：「話者（時刻）：本文」を1行ずつ改行でつなぐ。番号だけの話者は画面と同じく「相手（番号）」にそろえる
      //   文字が無いときはこの行まで来ないので、ボタンも出ない。コピーできなかったときは、手で選んでコピーする方法を出す
      const cpRow = document.createElement("div"); cpRow.className = "mcc-rec-cp";
      cpRow.innerHTML = '<button type="button" class="mcc-btn" data-trcopy>全文をコピー</button><span class="mcc-note" data-trmsg></span>';
      tr.before(cpRow);
      cpRow.querySelector("[data-trcopy]").addEventListener("click", async () => {
        const b = cpRow.querySelector("[data-trcopy]"), msg = cpRow.querySelector("[data-trmsg]");
        const txt = j.lines.filter((x) => String(x.text || "").trim()).map((x) => {
          const who = /^\+?[\d\s()-]{7,}$/.test(x.who || "") ? `相手（${x.who}）` : x.who || "";
          const tm = x.t != null ? mss(x.t) : "";
          const pre = who ? `${who}${tm ? `（${tm}）` : ""}：` : tm ? `（${tm}）：` : "";
          return pre + String(x.text);
        }).join("\n");
        try { await navigator.clipboard.writeText(txt); msg.textContent = ""; b.textContent = "コピーしました"; setTimeout(() => (b.textContent = "全文をコピー"), 1500); }
        catch { msg.textContent = "　コピーできませんでした。文字を選んで Ctrl+C でコピーしてください"; }
      });
      tr.querySelectorAll("[data-t]").forEach((b) => b.addEventListener("click", () => { au.currentTime = Number(b.dataset.t); au.play().catch(() => {}); }));
      // 再生している場所の行に色を付ける（どこを話しているかを追えるように）
      const ts = j.lines.map((x) => x.t);
      let cur = -1;
      au.addEventListener("timeupdate", () => {
        let k = -1; for (let i = 0; i < ts.length; i++) if (ts[i] != null && ts[i] <= au.currentTime + 0.3) k = i;
        if (k === cur) return;
        tr.querySelector(".ln.on")?.classList.remove("on");
        const el = k >= 0 && tr.querySelector(`.ln[data-i="${k}"]`);
        if (el) { el.classList.add("on"); if (!au.paused) el.scrollIntoView({ block: "nearest" }); }
        cur = k;
      });
    }).catch((e) => { tr.innerHTML = `<p class="mcc-note">文字起こしを読めませんでした：${esc(e.message)}（録音は上で聞けます）</p>`; });
  }
  // アポの予定をあとから直す（2026-11-26 福井さん）。カレンダーの今の中身を読んで窓に出し、保存するとアポ獲得者と FS の両方の予定を同じ中身に書き換える
  //   opt.start・opt.replyId・opt.reply：アポイントのタブで先方の返信（日程変更のご連絡）から開いたとき。日時に返信の候補を入れ、返信の本文を上に出す（2026-12-03 福井さん）
  async function editApoEvent(logId, onDone, opt = {}) {
    let ev;
    try { ev = await api(`/api/mccall/logs/${logId}/apo-event`); } catch (e) { toast(`予定を開けませんでした：${e.message}`); return; }
    const mins = Math.max(15, Math.round((new Date(ev.end) - new Date(ev.start)) / 60e3) || 60);
    const rq = opt.reply ? `<div class="mca-rpq"><small>先方の返信</small>${esc(String(opt.reply).slice(0, 400))}</div>` : "";
    const w = dialog(opt.replyId ? "先方のご連絡で日程を変える" : "アポの予定を直す", `保存すると、${ev.where.join("・")}のカレンダーの予定を書き換えます（先方には何も送りません）。日時を変えたときは、担当の FS に Chat で知らせます。`, "保存する", async (w) => {
      const v = (s) => w.querySelector(s).value;
      if (!v("#mccAeAt")) throw new Error("日時を入れてください");
      const r = await post(`/api/mccall/logs/${logId}/apo-event`, { summary: v("#mccAeSum").trim(), start: new Date(v("#mccAeAt")).toISOString(), minutes: v("#mccAeMin"), description: v("#mccAeBody"), ...(opt.replyId ? { replyId: opt.replyId } : {}) });
      toast(`予定を直しました（${r.done.join("・")}）${r.fail.length ? `。直せなかった予定：${r.fail.join("・")}` : ""}${r.told ? `。${r.told}` : ""}`);
      if (onDone) onDone();   // アポイントの一覧から直したときは、一覧を読み直す
      if (r.moved && S.d) { const id = S.d.lead.id; S.cache.delete(id); try { const d = await api(`/api/mccall/leads/${id}`); if (S.d && S.d.lead.id === id) { S.d = d; drawRight(); } } catch {} }
    }, `${rq}<div style="display:grid;gap:8px;margin-top:12px">
        <label class="mcc-field">予定名<input id="mccAeSum" value="${esc(ev.summary)}" /></label>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><label class="mcc-field" style="flex:1;min-width:200px">日時${opt.start ? `<small style="color:#1d9e75">（返信に書かれた日時を入れました。今は ${esc(dayHead(ev.start))} ${esc(hhmm(ev.start))}）</small>` : ""}<input id="mccAeAt" type="datetime-local" value="${esc(toLocalInput(opt.start || ev.start))}" /></label>
        <label class="mcc-field">長さ<select class="mcc-sel" id="mccAeMin">${[30, 45, 60, 90, 120].concat([30, 45, 60, 90, 120].includes(mins) ? [] : [mins]).map((m) => `<option value="${m}"${m === mins ? " selected" : ""}>${m}分</option>`).join("")}</select></label></div>
        <label class="mcc-field">本文<textarea id="mccAeBody" style="min-height:320px">${esc(ev.description)}</textarea></label></div>`);
    w.firstElementChild.classList.add("wide");
  }
  // 履歴を短くする（2026-11-30 福井さん「MOCHICALL がごちゃごちゃして見にくい」）。表示だけを変え、S.d.timeline（回数の数え方）はそのまま。
  //   1) SF の「活動：日付__名前」は、開始・終了の時刻・接続状況・BALES の URL まで本文に入っていて1件が10行近くあった。
  //      題名を「コール結果」、本文を「コールメモ」だけにし、時刻は開始時刻を出す
  //   2) 同じ架電が BALES（や kinbot）と SF の両方から届いて2件並んでいた。前後2分以内に SF 以外の架電があれば SF のほうを消し、
  //      残すほうの題名が「コール」だけなら SF のコール結果を借りる（何が起きたかが分かるように）
  const SF_CALL_FIELD = (txt, label) => { const m = new RegExp(`^${label}\\s*[:：]\\s*(.*)$`, "m").exec(txt); return m ? m[1].trim() : ""; };
  function slimSfTl(t) {
    if (t.src !== "SF") return t;
    const txt = String(t.text || "");
    if (/^架電：\d{4}-\d{2}-\d{2}_([^_]+)_/.test(t.title || "")) return { ...t, title: `架電：${/^架電：\d{4}-\d{2}-\d{2}_([^_]+)_/.exec(t.title)[1]}` };
    if (!/コール開始日時\s*[:：]/.test(txt)) return t;
    const start = SF_CALL_FIELD(txt, "コール開始日時"), res = SF_CALL_FIELD(txt, "コール結果") || SF_CALL_FIELD(txt, "接続状況") || "コール";
    const lines = txt.split(/\r?\n/), i = lines.findIndex((x) => /^コールメモ\s*[:：]/.test(x.trim()));
    const memo = i < 0 ? "" : lines.slice(i + 1).filter((x) => !/BALES CLOUD|^https?:\/\//i.test(x.trim())).join("\n").trim();
    const at = /^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}/.test(start) ? new Date(`${start.replace(" ", "T").replace(/T(\d):/, "T0$1:")}:00+09:00`) : null;
    return { ...t, title: res, text: memo, ...(at && !isNaN(at) ? { at: at.toISOString(), timed: true } : {}), sfCall: true };
  }
  function slimTl(tl) {
    const xs = (tl || []).map((t) => (t.src === "SF" ? slimSfTl(t) : { ...t }));   // 写しを作る（題名を借りても元の記録は変えない）
    const other = xs.filter((t) => t.src !== "SF" && isCallTl(t));
    const out = [];
    for (const t of xs) {
      if (t.sfCall && t.timed) {
        const ms = new Date(t.at).getTime();
        const twin = other.find((o) => Math.abs(new Date(o.at).getTime() - ms) <= 2 * 60e3);
        if (twin) { if (/^コール$/.test(twin.title || "") && t.title !== "コール") twin.title = t.title; if (!twin.text && t.text) twin.text = t.text; continue; }
      }
      out.push(t);
    }
    return out;
  }
  // 続いた「応答なし」などは「応答なし×4」の1行にまとめる（同じ行が並んで、中身のある記録が下に隠れていた。2026-11-23 福井さん）。
  //   まとめるのは、届かなかった結果で、本文が自動で足した「次回 〇/〇」だけのもの。並びは新しい順なので、t が最新・last が最古
  const NOREACH = /^(発信：|着信：)?(応答なし|話し中|留守電|不在|担当者が不在|担当者不在|コールのみ|営業時間外)/;
  const plainTl = (t) => NOREACH.test(t.title || "") && !String(t.text || "").split("\n").some((x) => x && !/^次回 /.test(x));
  function tlGroups(tl) {
    const out = [];
    for (const t of tl || []) {
      const g = out[out.length - 1];
      if (g && plainTl(t) && plainTl(g.t) && g.t.title === t.title && g.t.src === t.src && !t.mine) { g.n++; g.last = t; }
      else out.push({ t, n: 1, last: t });
    }
    return out;
  }
  // トークスクリプト（2026-11-18 福井さん）。リストごとに管理者が書く。{会社名} {担当者} はこの会社のものに差し替える。
  //   開いた・閉じたは覚えておく（毎回開き直さなくてよいように）
  function scriptHtml(d) {
    const connected = phase() === "person";
    const L = d.lead;
    // 管理者は架電画面からそのままトークを直せる（2026-11-25 福井さん「トークスクリプトを架電画面から編集できるように」）。
    //   書き込みは「リストの管理」と同じ API（管理者だけ）なので、版・A/B の仕組みもそのまま
    const edit = S.admin && L.list_id ? '<button type="button" class="mcc-btn mcc-tkedit" data-tkedit>トークを直す</button>' : "";
    if (!d.script) return connected || edit ? `<p class="mcc-note">このリストにはスクリプトが設定されていません。${edit}</p>` : ""; const person = (L.gate && L.gate.name) || L.person || "ご担当者";
    const txt = d.script.replace(/\{会社名\}/g, L.company || "御社").replace(/\{担当者\}/g, person);
    const t = d.talk; const head = t ? `トーク ${esc(t.label)}（第${t.ver}版${t.n > 1 ? "・A/B で比べています" : ""}）` : "トークスクリプト";
    // 段階に分けて書いてあれば、いまの段階の分だけ出す（2026-11-23 福井さん「各段階で必要なトークスクリプトのみ表示」）。
    //   段階は通話の進み具合で自動で切り替わる（talkStage）。上のボタンか ← → キーで手でも変えられる。分けていないトークは今までどおり全部出す
    const sp = splitTalk(txt); const st = talkStage();
    const body = !sp.has ? txt : [st === 0 ? sp.common : "", sp.parts[st]].filter((x) => x.trim()).join("\n\n") || "（この段階のトークはまだ書かれていません）";
    const tabs = sp.has ? `<div class="mcc-stg" role="tablist" aria-label="トークの段階">${TALK_STAGES.map((x, i) => `<button role="tab" data-tst="${i}" aria-selected="${i === st}"${sp.parts[i].trim() || (i === 0 && sp.common.trim()) ? "" : ' class="empty"'}>${esc(x)}</button>`).join("")}</div>` : "";
    if (connected) return `<div class="mcc-script-reader"><h3>${head}${edit}</h3>${tabs}<div id="mccTalkText" class="mcc-script-text" tabindex="0">${esc(body)}</div></div>`;
    return `<details class="mcc-script" id="mccScript" ${ls.get("mcc_script_open") === "0" ? "" : "open"}><summary>${head}</summary>${edit ? `<div class="mcc-tkedit-row">${edit}</div>` : ""}${tabs}<div class="body">${esc(body)}</div></details>`;
  }
  // トークの段階（2026-11-23 福井さん）。管理者は「リストの管理」のトークで段階ごとの欄に書く。
  //   保存するときは「■受付」のような見出しの行でつないだ1本の文にする（A/B・版の仕組みはそのまま使えるように）
  // 段階の名前を「受付／採用担当者（ヒヤリング）／採用担当者（アポ取り）」に変えた（2026-11-26 福井さん）。
  //   前の名前（■架電→受付 など）で保存したトークもそのまま同じ段階に読めるよう、古い見出しも受け付ける
  const TALK_STAGES = ["受付", "採用担当者（ヒヤリング）", "採用担当者（アポ取り）"];
  const OLD_STAGES = ["架電→受付", "受付→採用担当者", "採用担当者→アポ"];
  const STAGE_RE = /^\s*[■【\[［]?\s*(架電|受付|採用担当者)\s*(?:→|->|⇒|＞|>)\s*(受付|採用担当者|アポ)\s*[】\]］]?\s*$/;
  // 新しい見出しは「受付」だけの行が本文に紛れても見出しと取り違えないよう、■や【】が付いた行だけにする
  const STAGE_NEW_RE = /^\s*[■【\[［]\s*(受付|採用担当者\s*[（(]\s*(?:ヒヤリング|ヒアリング)\s*[）)]|採用担当者\s*[（(]\s*アポ取り\s*[）)])\s*[】\]］]?\s*$/;
  function stageOf(line) {
    const m = line.match(STAGE_RE); if (m) return OLD_STAGES.indexOf(`${m[1]}→${m[2]}`);
    const n = line.match(STAGE_NEW_RE); if (!n) return -1;
    return n[1] === "受付" ? 0 : /アポ取り/.test(n[1]) ? 2 : 1;
  }
  function splitTalk(text) {
    const out = { has: false, common: "", parts: ["", "", ""] }; let cur = -1; const buf = { "-1": [], 0: [], 1: [], 2: [] };
    for (const line of String(text || "").split(/\r?\n/)) {
      const i = stageOf(line); const m = i >= 0;
      if (m && i >= 0) { cur = i; out.has = true; continue; }
      buf[cur].push(line);
    }
    const trim = (a) => a.join("\n").trim();
    out.common = trim(buf[-1]); out.parts = [0, 1, 2].map((i) => trim(buf[i]));
    return out;
  }
  const joinTalk = (common, parts) => [common.trim(), ...parts.map((x, i) => (x.trim() ? `■${TALK_STAGES[i]}\n${x.trim()}` : ""))].filter(Boolean).join("\n\n");
  // トークの段階は通話の進み具合に合わせる（2026-11-23 福井さん「トークスクリプトの表示タイミングを最適化」）：
  //   発信前・受付と話している間＝「受付」／担当者につながった＝「採用担当者（ヒヤリング）」／アポ獲得を選んだ・日程を押した＝「採用担当者（アポ取り）」。
  //   手で切り替えたら、次に段階が進むまではその段階のまま
  function talkStage() {
    const f = S.f; if (!f) return 0; if (f.talkManual != null) return f.talkManual;
    if (f.outcome === "apo") return 2;
    return phase() === "person" ? 1 : 0;
  }
  function setTalkStage(i) { if (!S.f || !S.d) return; S.f.talkManual = Math.max(0, Math.min(2, i)); drawTalk(); }
  // ---- 知らせ：大事な順に1件だけ。ほかは「ほか N件」で順に見る ----
  // 熱いリードの帯（2026-12-01 福井さん「めちゃくちゃ熱いリードが来た時に熱いリードだってわかるような架電画面にして」）。
  //   点はサーバー（server/mcheat.js）で決める。5点以上＝激アツ、3点以上＝アツい。普段のリードには何も出さない（熱いリードを埋もれさせないため）。
  //   相手からの折り返しの着信は画面でしか分からないので、ここで3点足す
  function drawHeat() {
    const el = $("mccHeat"), grid = $("mccCall"); if (!el) return;
    const d = S.d; const h0 = d && d.heat;
    const why = h0 ? h0.why.slice() : []; let pts = h0 ? h0.pts : 0;
    const ok = d && !d.ban && !d.lead.dup_of;   // かけてはいけないリードには出さない
    if (ok && isInbound(d.lead.id)) { why.unshift({ k: "inbound-call", label: "相手から折り返しの電話", pt: 3 }); pts += 3; }
    const lv = ok ? (pts >= 5 ? "max" : pts >= 3 ? "hot" : null) : null;
    if (grid) { grid.classList.toggle("heat-max", lv === "max"); grid.classList.toggle("heat-hot", lv === "hot"); }
    if (!lv) { el.hidden = true; el.className = "mcc-heat"; el.innerHTML = ""; S.heatId = null; return; }
    const tip = (h0 && h0.tip) || (why[0] && why[0].k === "inbound-call" ? "相手から折り返してきています。かけてくれたお礼から入る" : "");
    // 同じリードで描き直すたびに光らせない（開いたときに1回だけ。読み直しで途中で止めないよう、同じリードなら印を残す）
    const pop = S.heatId !== d.lead.id || el.classList.contains("pop"); S.heatId = d.lead.id;
    el.className = `mcc-heat ${lv}${pop ? " pop" : ""}`; el.hidden = false;
    el.innerHTML = `<span class="mcc-heat-ico" aria-hidden="true">${ICO.flame}</span>
      <div class="mcc-heat-main"><b class="mcc-heat-lv">${lv === "max" ? "激アツ" : "アツい"}</b><span class="mcc-heat-sub">${lv === "max" ? "いちばん熱いリードです。先に準備してからかける" : "熱いリードです"}</span></div>
      <div class="mcc-heat-why">${why.slice(0, 4).map((w) => `<span class="${w.pt >= 3 ? "big" : ""}">${esc(w.label)}</span>`).join("")}</div>
      ${tip ? `<div class="mcc-heat-tip"><small>話し方</small>${esc(tip)}</div>` : ""}`;
  }
  function drawNotices() {
    drawHeat();
    const d = S.d; const ns = [];
    if (d) {
      if (isInbound(d.lead.id)) ns.push({ kind: "doc", text: `折り返しの着信です（${S.inbound.number}）。発信しなくても、そのまま結果を記録できます` });
      if (d.lead.dup_of) ns.push({ kind: "danger", text: "重複で止めたリードです（ほかのリードと会社名が同じで、電話・メール・Web ページ・法人番号のどれかも同じ）。かけずに「飛ばす」を押し、管理者に知らせてください" });
      // 禁止ではないと思うときは、その場で社員に確かめてもらえるようにする（2026-12-09 福井さん。許可されたらかけられる）
      if (d.ban) ns.push({ kind: "danger", text: `アプローチ禁止の会社です（${d.ban.reason || "理由の記録なし"}）。かけずに「飛ばす」を押してください。禁止ではないと思うときは、社員に確認を頼めます`,
        act: { label: "禁止ではないと確認を頼む", fn: async () => { banOkRequestDialog(); } } });
    }
    // 知らせは、止まって確かめる必要があるもの（SF に書けていない・アプローチ禁止・重複）と折り返しの着信だけにする。
    //   DOC から持ってきた・掛け直しの時刻が来た・SF と結びついていない などは眺めるだけなので出さない（2026-11-23 福井さん）
    // SF に書けなかった記録は黙らせない（MOCHICA のルール5）。いちばん上に出し、その場で書き直せるようにする
    const sf = S.sf;
    if (sf && sf.fail) ns.unshift({ kind: "danger", text: `今日の記録 ${sf.fail}件が SF に書けていません${sf.lastErr ? `（${sf.lastErr}）` : ""}。kinbot には残っています`,
      act: { label: "SF に書き直す", fn: async () => { const r = await post("/api/mccall/sf-retry"); toast(r.left ? `${r.tried - r.left}件書けました。${r.left}件はまだ書けません。続くときは管理者に知らせてください` : `${r.tried}件を SF に書きました`); await loadStats(); } } });
    // 理由も出し、その場で書き直せるようにする（2026-11-30 茂永さんの困ったボタン：理由が見えず、書き直すボタンも無かった）。
    //   今は担当者・メール・ATS なども書くので、項目名は並べず「リードの項目」とだけ書く
    if (sf && sf.leadErr) ns.unshift({ kind: "danger", text: `今日の記録 ${sf.leadErr}件が SF のリードの項目に書けていません${sf.lastLeadErr ? `（${sf.lastLeadErr}）` : ""}。活動の本文と kinbot には残っています。書き直しても続くときは、この文のまま管理者に知らせてください`,
      act: { label: "SF に書き直す", fn: async () => { const r = await post("/api/mccall/sf-retry"); toast(r.left ? `${r.tried - r.left}件書けました。${r.left}件はまだ書けません${r.err ? `（${r.err}）` : ""}` : `${r.tried}件を SF に書きました`); await loadStats(); } } });
    // SF に書けていない知らせは、文を押すと1件ずつの直す画面を開く（2026-11-30 福井さん）
    for (const n of ns) if (/SF (?:のリードの項目)?に書けていません/.test(n.text)) n.go = sfFixView;
    // 追いかけ日を過ぎて、まだかけていないもの（2026-11-30 福井さん「緊急でアラート」）。時刻が来ただけのものは今までどおり出さない
    const fo = ((S.fu && S.fu.items) || []).filter((x) => x.overdue && !(d && d.lead && d.lead.id === x.leadId));
    if (fo.length) ns.push({ kind: "danger", text: `【緊急】追いかけ日を過ぎて、まだかけていないリードが ${fo.length}件あります（いちばん古いもの：${fo[0].company}・${fuWhen(fo[0].nextAt)}）`,
      act: { label: "いちばん古いものを開く", fn: async () => { await open(fo[0].leadId); } } });
    // アポのあとの警告は30分、または「確認した」を押すまで、いちばん上に出す
    if (S.apoWarn && Date.now() - S.apoWarn.at < 30 * 60e3) ns.unshift(...S.apoWarn.items.map((text) => ({ kind: "warn", text, act: { label: "確認した", fn: async () => { S.apoWarn = null; drawNotices(); } } })));
    setNotice(ns);
  }
  function setNotice(ns) {
    S.notices = ns || []; S.ni = 0; showNotice();
  }
  function showNotice() {
    const el = $("mccNotice"); if (!el) return; const n = S.notices[S.ni];
    // 知らせが無いときは帯ごと隠す（「お知らせはありません」が常に1段使っていた。2026-11-23 福井さん）
    el.hidden = !n || S.tab !== "call";
    if (!n) { el.className = "mcc-notice"; el.innerHTML = ""; return; }
    el.className = `mcc-notice ${n.kind}`;
    el.innerHTML = `${n.go ? `<span class="tx go" role="button" tabindex="0" title="押すと直す画面を開きます：${esc(n.text)}">${esc(n.text)}</span>` : `<span class="tx" title="${esc(n.text)}">${esc(n.text)}</span>`}${n.act ? `<button data-na>${esc(n.act.label)}</button>` : ""}${n.act2 ? `<button data-na2>${esc(n.act2.label)}</button>` : ""}${S.notices.length > 1 ? `<button data-nn>ほか ${S.notices.length - 1}件</button>` : ""}`;
    const a = el.querySelector("[data-na]"); if (a) a.addEventListener("click", () => n.act.fn().catch((e) => toast(e.message)));
    //   2つ目のボタン（禁止の確認を頼む＋飛ばして次へ のように、選べる道が2つあるとき）
    const a2 = el.querySelector("[data-na2]"); if (a2) a2.addEventListener("click", () => n.act2.fn().catch((e) => toast(e.message)));
    const nn = el.querySelector("[data-nn]"); if (nn) nn.addEventListener("click", () => { S.ni = (S.ni + 1) % S.notices.length; showNotice(); });
    const g = el.querySelector(".tx.go"); if (g) { const run = () => Promise.resolve(n.go()).catch((e) => toast(e.message)); g.addEventListener("click", run); g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); run(); } }); }
  }
  // ---- SF に書けていない記録を直す画面（知らせの文を押すと開く） ----
  //   件数と最後の理由だけでは、どの会社のどの項目かが分からず、だれも直せなかった（2026-11-30 福井さん）。
  //   1件ずつ「会社・時刻・何が書けなかったか・理由・どうすればいいか」を出し、SF で開く・書き直す・管理者に知らせる文を写す、をここでできるようにする
  function sfHint(kind, err) {
    const e = String(err || "");
    if (!e) return kind === "activity" ? "まだ SF に送っている途中かもしれません。少し待ってから「まとめて書き直す」を押してください" : "「まとめて書き直す」を押してください";
    if (/INSUFFICIENT_ACCESS|INVALID_SESSION|unauthorized|権限|つなが|連携|ログイン/i.test(e)) return "SF とのつながり（ログイン・権限）で止まっています。設定で SF につなぎ直してから書き直してください。続くときは管理者に知らせてください";
    if (/ENTITY_IS_DELETED|NOT_FOUND|ENTITY_IS_LOCKED|削除/i.test(e)) return "SF のリードが消されたか、承認などでロックされています。書き直しでは直らないので、管理者に知らせてください";
    if (/RESTRICTED_PICKLIST|bad value for restricted picklist|選択リスト/i.test(e)) return "SF の選択肢に無い値を入れようとしました。SF で開いて、その項目を選択肢から選んでください";
    if (/STRING_TOO_LONG|too long|長すぎ/i.test(e)) return "SF の項目に入る長さを超えています。SF で開いて、その項目に短く書いてください";
    if (/FIELD_CUSTOM_VALIDATION_EXCEPTION|入力規則/i.test(e)) return "SF の入力ルールで止められました。SF で開いて、理由に出ている項目を直してから書き直してください";
    if (/DUPLICATE/i.test(e)) return "SF の重複ルールで止められました。SF で同じ会社のリードを確かめ、管理者に知らせてください";
    if (/INVALID_EMAIL|email/i.test(e)) return "メールアドレスの形が正しくありません。SF で開いて、正しいメールに直してください";
    return "「まとめて書き直す」を押してください。それでも残るときは「管理者に知らせる文を写す」で写して、管理者に送ってください";
  }
  async function sfFixView() {
    let items = [];
    const hm = (t) => new Date(t).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tokyo" });
    const what = (k) => (k === "activity" ? "活動（架電の記録）" : "リードの項目");
    const report = () => [`MOCHICALL：今日の記録 ${items.length}件が SF に書けていません`, ...items.map((x) => `・${hm(x.at)} ${x.company}／${what(x.kind)}／${x.err || "理由の記録なし"}${x.sfUrl ? `／${x.sfUrl}` : ""}`)].join("\n");
    const w = dialog("SF に書けていない記録を直す", "今日あなたが記録したもののうち、SF に書けていないものです。中身は kinbot に残っています。理由ごとの直し方に沿って直し、最後に「まとめて書き直す」を押してください。", "まとめて書き直す", async () => {
      const r = await post("/api/mccall/sf-retry");
      toast(r.left ? `${r.tried - r.left}件書けました。${r.left}件はまだ書けません` : `${r.tried}件を SF に書きました`);
      await loadStats(); await draw(); w.querySelector("[data-ok]").disabled = false; return items.length ? false : undefined;
    }, `<div class="mcc-sffix" data-list><p class="mcc-note">読み込んでいます…</p></div><div class="mcc-sffix-copy"><button class="mcc-btn" data-copy>管理者に知らせる文を写す</button></div>`);
    const box = w.querySelector("[data-list]");
    w.querySelector("[data-copy]").addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(report()); toast("写しました。管理者に貼り付けて送ってください"); } catch { toast("写せませんでした。画面の文をそのまま管理者に送ってください"); }
    });
    async function draw() {
      items = (await api("/api/mccall/sf-fails")).items || [];
      if (!items.length) { box.innerHTML = `<p class="mcc-note">SF に書けていない記録はありません。</p>`; return; }
      box.innerHTML = items.map((x, i) => `<div class="it"><div class="hd"><b>${esc(x.company)}</b><span>${esc(hm(x.at))}・${esc(what(x.kind))}が書けていません</span></div>
        ${x.err ? `<div class="er">理由：${esc(x.err)}</div>` : ""}<div class="hi">${esc(sfHint(x.kind, x.err))}</div>
        <div class="ac">${x.sfUrl ? `<a class="mcc-btn" href="${esc(x.sfUrl)}" target="_blank" rel="noopener">SF で開く</a>` : ""}<button class="mcc-btn" data-open="${i}">この会社を開く</button></div></div>`).join("");
      box.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", async () => { const x = items[+b.dataset.open]; if (S.f && S.f.dialed) { toast("いまの通話を記録してから開いてください"); return; } w.querySelector("[data-x]").click(); await open(x.leadId); }));
    }
    try { await draw(); } catch (e) { box.innerHTML = `<p class="mcc-note" style="color:#B4441F">一覧を読めませんでした（${esc(e.message)}）。少し待ってから開き直してください</p>`; }
  }

  // ---- 画面の下の短い知らせ（元に戻す付き）。画面を押し下げない ----
  function toast(text, o = {}) {
    if (S.toast) S.toast.remove(); clearTimeout(S.toastT);
    const t = document.createElement("div"); t.className = "mcc-toast"; t.setAttribute("role", "status");
    t.innerHTML = `<span>${esc(text)}</span>${o.undo ? `<button data-u aria-keyshortcuts="Z">元に戻す（Z）</button>` : ""}`;
    document.body.appendChild(t); S.toast = t; S.toastUndo = o.undo || null;
    const u = t.querySelector("[data-u]"); if (u) u.addEventListener("click", () => { t.remove(); S.toast = null; undo(o.undo); });
    S.toastT = setTimeout(() => { t.remove(); if (S.toast === t) { S.toast = null; S.toastUndo = null; } }, o.undo ? 12000 : 5000);
  }
  // 画面の中の確認（ブラウザの confirm は使わない）
  function dialog(title, body, okLabel, onOk, extra = "") {
    const w = document.createElement("div"); w.className = "mcc-dlg"; w.setAttribute("role", "dialog"); w.setAttribute("aria-modal", "true");
    w.innerHTML = `<div><h2>${esc(title)}</h2><p class="mcc-note">${esc(body)}</p>${extra}<div class="row"><button class="mcc-btn" data-x>やめる</button><button class="mcc-btn primary" data-ok>${esc(okLabel)}</button></div></div>`;
    // 窓の上に窓を開いたとき（フォームの窓から「自分の署名・名乗り」など）、上の窓を閉じたら下の窓に戻す（キー操作が下の窓の裏で動かないように）
    const prev = S.dlg; w._prev = prev; document.body.appendChild(w); S.dlg = w;
    const close = () => { w.remove(); S.dlg = prev && document.body.contains(prev) ? prev : null; };
    w.querySelector("[data-x]").addEventListener("click", close);
    w.addEventListener("click", (e) => { if (e.target === w) close(); });
    w.querySelector("[data-ok]").addEventListener("click", async () => { const b = w.querySelector("[data-ok]"); b.disabled = true; try { const r = await onOk(w); if (r !== false) close(); } catch (e) { b.disabled = false; const p = w.querySelector(".err") || Object.assign(document.createElement("p"), { className: "mcc-note err" }); p.style.color = "#B4441F"; p.textContent = e.message; w.querySelector(".row").before(p); } });
    setTimeout(() => { const i = w.querySelector("input,textarea,select"); (i || w.querySelector("[data-ok]")).focus(); }, 0);
    return w;
  }
  function help() {
    dialog("キー操作", "", "閉じる", () => {}, `<div class="mcc-help"><dl>
      <dt><kbd>1</kbd>〜<kbd>9</kbd>・<kbd>0</kbd></dt><dd>いま出ている選択肢を選ぶ（発信してから。0 は10番目。コールのみ・現在使われておりませんは押すとすぐ記録して次へ。担当者不在は掛け直す時間を選ぶ（1 なら自動）。受付ブロックは断り文句を選ぶと記録して次へ。営業時間外は営業時間を残して Enter）</dd><dt><kbd>Enter</kbd></dt><dd>記録して次の企業へ</dd>
      <dt><kbd>Backspace</kbd></dt><dd>ひとつ前の選択に戻る</dd><dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>トークの段階を手で切り替える（ふだんは通話の進み具合で自動で切り替わる）</dd><dt><kbd>C</kbd></dt><dd>選んでいる番号に発信</dd>
      <dt><kbd>T</kbd></dt><dd>担当者につながった（トークが担当者向けに変わり、日程の候補が出る）</dd>
      <dt><kbd>S</kbd></dt><dd>この企業を飛ばす（このタブを閉じるまで再表示しない。発信する前だけ）</dd><dt><kbd>Z</kbd></dt><dd>いま記録したものを元に戻す</dd>
      <dt><kbd>Ctrl</kbd>+<kbd>Enter</kbd></dt><dd>メモを書いている途中でも記録する</dd><dt><kbd>Esc</kbd></dt><dd>入力欄から出る・窓を閉じる</dd>
      <dt><kbd>Space</kbd>・<kbd>Esc</kbd></dt><dd>コールモードのカウントダウン中：Space で今すぐかける・Esc で止める（右上が「コールモード：オン」の人だけ。オン・オフは管理者がリスト管理で決める）</dd>
      <dt><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd></dt><dd>電話を切る（Zoom のキー。Zoom の設定で「グローバル」にしておくと、MOCHICALL を開いたまま切れる）</dd></dl></div>`);
  }
  // 電話を切る（2026-12-02 森さん「電話切るボタンほしい」）。
  //   MOCHICALL は zoomphonecall:// で Zoom アプリに発信を渡しているだけで、Zoom はブラウザから通話を切る仕組みを出していない
  //   （API も埋め込みも「いまは無い」と Zoom の回答。埋め込みは 2026-11-07 に外した）。
  //   そこで Zoom 自身の「通話を終了」キー（Ctrl+Shift+E）をグローバルにしてもらい、MOCHICALL を開いたまま切れるようにする。
  //   keyFromPage＝そのキーがこの画面に届いた＝Zoom がキーを受け取っていない（設定がまだ）ので、それを先に伝える。
  // Zoom に渡らなかったときの1行（2026-12-24 福井さん「たまに Zoom とつながらなくなる」）。
  //   前は「発信しました」と出たまま、かけ直しも2回押しだった。ここからは1回押すだけでかけ直せる（渡っていないので、2本かかる心配が無い）。
  //   zoomMiss："auto"＝画面が気づいた／"hand"＝本人が「Zoom が開かない」を押した。中央を描き直すと結果の入力がずれるので、この1行だけを描く
  function zoomWatch() {
    const f = S.f; if (!f || !window.mcDial) return; f.zoomMiss = "";
    window.mcDial.watch(() => { if (S.f === f && f.dialed && !f.person && !f.outcome) { f.zoomMiss = "auto"; paintZoom(); } });
  }
  function paintZoom() {
    const el = $("mccZoomSlot"); if (!el) return; const f = S.f; const ph = f && f.phone;
    if (!f || !f.dialed || !f.zoomMiss || !S.d || !ownPhone(S.d, ph)) { el.innerHTML = ""; el.className = ""; return; }
    el.className = "mcc-cmline stop mcc-zoomline";
    el.innerHTML = `<span class="ic">${ICO.phone}</span><span class="tx" role="status">${f.zoomMiss === "auto" ? "Zoom が開いていないようです。電話が始まっていなければ、かけ直してください" : "電話が始まっていなければ、かけ直してください"}</span>
      <a class="mcc-chip" id="mccZoomAgain" data-lead="${S.d.lead.id}" href="${callHref(ph)}">${ICO.phone}もう一度かける</a><button type="button" class="mcc-chip" id="mccZoomShut">閉じる</button>
      <details><summary>くり返し開かないとき</summary><ol>
        <li>「Zoom を開きますか？」が出ていたら、「常に許可」にチェックを入れて開く</li>
        <li>Zoom アプリを開き、サインインしていて「電話」のタブがあるかを見る</li>
        <li>それでもだめなら、Zoom を終了して開き直す（画面右下の Zoom のアイコンを右クリック →「終了」）</li></ol></details>`;
    const again = $("mccZoomAgain");
    again.addEventListener("click", (e) => {
      // 会社が切り替わる一瞬に押されても、別の会社にかけない（2026-12-09 の事故と同じ守り）
      if (!S.d || S.f !== f || String(S.d.lead.id) !== again.dataset.lead || !ownPhone(S.d, ph)) { e.preventDefault(); return; }
      zoomWatch(); setTimeout(paintZoom, 0);
    });
    $("mccZoomShut").addEventListener("click", () => { f.zoomMiss = ""; paintZoom(); });
  }
  function hangHelp(keyFromPage) {
    const lead = keyFromPage ? "いまの Ctrl+Shift+E は Zoom に届いていません（Zoom の設定がまだのようです）。下の設定を1回すると、次からはこのキーで切れます。"
      : "MOCHICALL から Zoom の通話を直接は切れません（Zoom がその仕組みを出していないため）。かわりに、Zoom の設定を1回するだけで、MOCHICALL を開いたまま Ctrl+Shift+E で切れるようになります。";
    dialog("電話を切る", lead, "閉じる", () => {}, `<div class="mcc-help"><ol class="mcc-hang-steps">
      <li>Zoom アプリを開き、右上の自分のアイコン →「設定」</li>
      <li>左の一覧から「キーボードショートカット」</li>
      <li>「電話」の欄の「通話を終了」（英語の表示では End Current Call）の行で、「グローバルショートカットを有効にする」にチェック</li>
      <li>これで MOCHICALL を開いたまま <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd> で切れます（Zoom でキーを変えた人は、そのキー）</li></ol></div>`);
  }

  function syncSide() { document.body.classList.toggle("mcc-calling", !!visible()); if (window.mcSideSync) window.mcSideSync(); }
  function visible() { const p = document.querySelector('[data-pane="call"]'); return p && !p.hidden && S.tab === "call"; }
  function onKey(e) {
    if (S.dlg) { if (e.key === "Escape") { const t = S.dlg; t.remove(); S.dlg = t._prev && document.body.contains(t._prev) ? t._prev : null; } return; }
    if (e.defaultPrevented || !visible() || !S.d || !S.f) return;
    // Zoom の「通話を終了」キーがグローバルなら Zoom が先に受け取り、この画面には来ない。来た＝設定がまだなので、設定のしかたを出す（発信してからだけ）
    if (S.f.dialed && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === "KeyE") { e.preventDefault(); hangHelp(true); return; }
    const tag = (e.target && e.target.tagName) || ""; const typing = /INPUT|TEXTAREA|SELECT/.test(tag);
    if (typing) {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (ready()) record(); }
      else if (e.key === "Escape") e.target.blur();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Enter" && e.target.closest?.("#mccSlots button, #mccRight button, #mccRight summary, #mccAsk button, [data-hearing-jump]")) return;
    // 数字キーはプルダウンの番号どおりに選ぶ（不在など押した瞬間に記録するものは、今までどおり記録して次へ）
    if (/^[0-9]$/.test(e.key)) { if (!(S.f.dialed || isInbound(S.d.lead.id))) return; const c = choicesFor()[e.key === "0" ? 9 : Number(e.key) - 1]; if (c) { e.preventDefault(); choose(c.k, c.label); } return; }
    if (e.key === "Enter") { e.preventDefault(); if (ready()) record(); return; }
    if (e.key === "Backspace") { e.preventDefault(); if (S.f.step !== "reach" || S.f.person) back(); return; }
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") { if ($("mccTalk") && $("mccTalk").querySelector("[data-tst]")) { e.preventDefault(); setTalkStage(talkStage() + (e.key === "ArrowRight" ? 1 : -1)); } return; }
    const k = e.key.toLowerCase();
    if (k === "c") { const a = $("mccDial"); if (a) { e.preventDefault(); a.click(); } }
    else if (k === "t" && $("mccConnect")) { e.preventDefault(); connect(true); }
    else if (k === "s" && ($("mccSkip") || (S.recFail && S.d && S.recFail === S.d.lead.id))) { e.preventDefault(); skip(); }   // 記録に失敗した会社は発信後でも S で飛ばせる（2026-12-21）
    else if (k === "z" && S.toastUndo) { e.preventDefault(); const id = S.toastUndo; if (S.toast) S.toast.remove(); S.toast = null; S.toastUndo = null; undo(id); }
    else if (e.key === "?") { e.preventDefault(); help(); }
  }

  // ---- 管理者：インサイドの「かける」の状態（2026-11-23 福井さん「初週を止めずに回す」）----
  //   名簿のインサイド8名と MOCHICA のインターンについて、「かける」に会社が出るか・出ないなら何が足りないかを1行ずつ出す。
  //   止まっている人（赤）・もうすぐ無くなる人（橙）を上に並べ、朝いちばんに見れば詰まりが分かるようにする
  //   2026-11-27 福井さん（オーナー決定）：「リストの管理」タブをしまったので、SHOWIN のリスト管理（メンバー別の右上）から開く。
  //   描くのはここだけ（SHOWIN 側は入れ物を渡すだけ）にして、同じ表を2か所で作り分けないようにする
  // ---- 管理者：今日の目標と朝の通知（2026-12-01 福井さん・第3段）。中身は server/mcgoal.js ----
  //   シフト表の今日の時間から1人ずつの目標（コール・担当者・アポ・今日の分）を出し、いまの実績と並べる。
  //   決め方（1時間のコール数・接続率・アポ1件あたりの時間）と、朝の Chat の送り先・時刻をここで変えられる。下見と「自分に試しで送る」も
  async function drawGoal(el) {
    if (!el) return;
    let j; try { j = await api("/api/mccall/goal"); } catch (e) { el.innerHTML = `<h2>今日の目標</h2><p class="mcc-note">読めませんでした：${esc(e.message)}</p>`; return; }
    const R = j.rule || {}, c = j.cfg || {}; const hm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
    const cell = (a, g) => (g == null ? `${Number(a || 0)}` : `<b>${Number(a || 0)}</b><small>/${esc(g)}</small>`);
    const rows = (j.rows || []).slice().sort((a, b) => (b.goal ? 1 : 0) - (a.goal ? 1 : 0) || String(a.teamLabel).localeCompare(String(b.teamLabel), "ja"));
    el.innerHTML = `<h2>今日の目標<small class="mcc-note" style="margin-left:8px">シフト × 1時間${esc(R.perHour)}本・接続率 ${((R.connRate || 0) * 100).toFixed(1)}%（${esc(R.connFrom || "")}）・${esc(R.apoHours)}時間に1アポ・${R.todayN ? `かけるリスト ${esc(R.todayN)}件` : "かけるリストを上から順に"}</small></h2>
      ${j.shErr ? `<p class="mcc-note" style="color:#B4441F">${esc(j.shErr)}</p>` : ""}
      <table class="mcc-tbl"><thead><tr><th>名前</th><th>チーム</th><th class="num">シフト</th><th class="num">コール</th><th class="num">担当者</th><th class="num">アポ</th><th class="num" title="記録の間隔が5分以内だった割合">5分以内</th></tr></thead><tbody>
      ${rows.map((r) => { const g = r.goal, a = r.actual || {}; return `<tr><td>${esc(r.name)}</td><td>${esc(r.teamLabel)}</td><td class="num">${g ? `${esc(g.hours)}h<br><small>${esc(r.shift.type)}</small>` : `<small>${r.shift && r.shift.type === "off" ? "休み" : "シフトなし"}</small>`}</td>
        <td class="num">${cell(a.calls, g && g.calls)}</td><td class="num">${cell(a.person, g && g.person)}</td><td class="num">${cell(a.apo, g && g.apo)}</td><td class="num">${a.gap && a.gap.n ? `${Math.round(a.gap.ok / a.gap.n * 100)}%` : "-"}</td></tr>`; }).join("")}</tbody></table>
      <details class="mcc-more"><summary>目標の決め方と朝の通知（${c.on ? `平日 ${hm(c.at)} に送る${j.sent ? `・最後に送った日 ${esc(j.sent)}` : ""}` : "送らない"}）</summary>
        <div class="mcc-note">空にすると既定に戻ります（1時間のコール数＝17・接続率＝直近30日の実績・アポ1件あたり＝シフト表の「アポ目標時間」）。</div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:6px 0">
          <label class="mcc-note">1時間のコール数 <input data-g="perHour" type="number" min="1" max="60" style="width:60px" value="${c.perHour ?? ""}" placeholder="17"></label>
          <label class="mcc-note">接続率(%) <input data-g="connRate" type="number" min="0.1" max="90" step="0.1" style="width:70px" value="${c.connRate != null ? (c.connRate * 100).toFixed(1) : ""}" placeholder="実績"></label>
          <label class="mcc-note">アポ1件あたり(時間) <input data-g="apoHours" type="number" min="0.5" max="40" step="0.5" style="width:60px" value="${c.apoHours ?? ""}" placeholder="表"></label>
          <label class="mcc-note">送る時刻 <input data-g="at" type="time" style="width:90px" value="${hm(c.at || 570).padStart(5, "0")}"></label>
          <label class="mcc-note"><input data-g="on" type="checkbox" ${c.on ? "checked" : ""}> 朝の通知を送る</label>
          <label class="mcc-note"><input data-g="personal" type="checkbox" ${c.personal ? "checked" : ""}> 本人にも1対1で送る</label>
          <label class="mcc-note"><input data-g="eveningOn" type="checkbox" ${c.eveningOn ? "checked" : ""}> 夕方に実績と目標の比べをチームへ送る</label>
          <label class="mcc-note">夕方に送る時刻 <input data-g="eveningAt" type="time" style="width:90px" value="${hm(c.eveningAt || 1110).padStart(5, "0")}"></label>
        </div>
        <div class="mcc-note">チームの知らせの送り先（選ばなければ見張りの送り先＝管理者に1対1）：${(j.targets || []).map((t) => `<label style="margin-right:8px"><input type="checkbox" data-gto="${esc(t.id)}" ${(c.to || []).includes(t.id) ? "checked" : ""}> ${esc(t.name)}</label>`).join("") || "Chat の通知先がありません"}</div>
        <div style="display:flex;gap:8px;margin-top:6px"><button type="button" class="mcc-btn primary" data-gsave>保存する</button><button type="button" class="mcc-btn" data-gpre>朝の通知を下見</button><button type="button" class="mcc-btn" data-gpre2>夕方の通知を下見</button><button type="button" class="mcc-btn" data-gme>自分に試しで送る</button></div>
        <pre data-gout class="mcc-note" style="white-space:pre-wrap;max-height:320px;overflow:auto"></pre>
        ${(j.log || []).length ? `<div class="mcc-note">送った記録：${j.log.map((x) => `${esc(x.day)} 本人 ${x.sent}人${x.failed.length ? `（送れなかった ${x.failed.length}人）` : ""}`).join("・")}</div>` : ""}
      </details>`;
    const out = el.querySelector("[data-gout]");
    el.querySelector("[data-gsave]").addEventListener("click", async (e) => {
      const v = (k) => el.querySelector(`[data-g="${k}"]`); e.currentTarget.disabled = true;
      try { await post("/api/mccall/goal/config", { perHour: v("perHour").value, connRate: v("connRate").value, apoHours: v("apoHours").value, at: v("at").value, on: v("on").checked, personal: v("personal").checked, eveningOn: v("eveningOn").checked, eveningAt: v("eveningAt").value,
          to: [...el.querySelectorAll("[data-gto]")].filter((x) => x.checked).map((x) => x.dataset.gto) }); toast("保存しました"); drawGoal(el); }
      catch (er) { out.textContent = "保存できませんでした：" + er.message; e.currentTarget.disabled = false; }
    });
    el.querySelector("[data-gpre]").addEventListener("click", async () => {
      out.textContent = "作っています…";
      try { const r = await post("/api/mccall/goal/send", {}); out.textContent = `【チームあて】
${r.team}

${(r.people || []).filter((p) => p.send).map((p) => `【${p.name}さんあて】
${p.text}`).join(String.fromCharCode(10, 10))}`; }
      catch (er) { out.textContent = "下見を作れませんでした：" + er.message; }
    });
    el.querySelector("[data-gpre2]").addEventListener("click", async () => {
      out.textContent = "作っています…";
      try { const r = await api("/api/mccall/goal/evening-preview"); out.textContent = `【夕方・チームあて】\n${r.team}`; }
      catch (er) { out.textContent = "下見を作れませんでした：" + er.message; }
    });
    el.querySelector("[data-gme]").addEventListener("click", async (e) => {
      e.currentTarget.disabled = true;
      try { const r = await post("/api/mccall/goal/send", { send: "me" }); toast(r.ok ? "自分の Chat に送りました" : `送れませんでした：${r.reason || "kinbot の Chat アプリに話しかけてから、もう一度押してください"}`); }
      catch (er) { toast("送れませんでした：" + er.message); }
      e.currentTarget.disabled = false;
    });
  }
  // かけるリストの内訳の帯の部品（管理者の「かけるの状態」と、リスト管理のメンバー別の画面で同じ色・同じ見た目にするため、ここにまとめた）
  function srcKit(items) {
    // 今日の分の内訳の帯（2026-12-07 福井さん「各メンバーの今日の200が、どこからのリードが何件か、帯で比率が一目で分かるように」）。
    //   色は人をまたいで同じ（全員の合計が多い順に色を割り当てる）ので、人どうしを見比べられる。色が尽きた分は灰色の「そのほか」にまとめる
    const SRC_PAL = ["#0B6E78", "#E0A526", "#4C8BD6", "#1d9e75", "#D9663B", "#8A6FD1", "#C75B9B"], SRC_REST = "#B8C4C7";
    const srcTot = new Map(); for (const x of items) for (const s of ((x.today && x.today.srcs) || [])) if (s.v !== "そのほか") srcTot.set(s.v, (srcTot.get(s.v) || 0) + s.n);
    const srcRank = [...srcTot.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), "ja")).map((e) => e[0]);
    const colorOf = (v) => { const i = srcRank.indexOf(v); return i >= 0 && i < SRC_PAL.length ? SRC_PAL[i] : SRC_REST; };
    const srcCell = (x) => {
      const t = x.today; if (!x.email || !t || !t.inCall || !(t.srcs || []).length) return '<span class="mcc-note">-</span>';
      const tot = t.srcs.reduce((s, y) => s + y.n, 0) || 1;
      // 色が同じ（灰色）の小さな塊は1つの帯にまとめ、マウスを乗せると中身が出る
      const segs = []; for (const s of t.srcs) { const c = s.v === "そのほか" ? SRC_REST : colorOf(s.v); const last = segs[segs.length - 1];
        if (c === SRC_REST && last && last.c === SRC_REST) { last.n += s.n; last.names.push(s); } else segs.push({ c, n: s.n, names: [s] }); }
      const label = (g) => g.c === SRC_REST ? `そのほか：${g.names.map((s) => `${s.v === "そのほか" ? "ほか" : s.v} ${s.n}件`).join("・")}` : g.names[0].v;
      const pct = (n) => Math.round((n / tot) * 100);
      return `<div class="mcc-srcband" role="img" aria-label="かけるリスト ${tot}件の内訳：${esc(segs.map((g) => `${label(g)} ${g.n}件`).join("、"))}">${segs.map((g) =>
        `<span style="flex:${g.n} 1 0;background:${g.c}" title="${esc(label(g))}：${g.n}件（${pct(g.n)}％）">${g.n / tot >= 0.12 ? `<b>${g.n}</b>` : ""}</span>`).join("")}</div>`;
    };
    const srcRestN = srcRank.slice(SRC_PAL.length).reduce((s, v) => s + srcTot.get(v), 0) + items.reduce((s, x) => s + (((x.today && x.today.srcs) || []).find((y) => y.v === "そのほか") || { n: 0 }).n, 0);
    const srcLegend = srcRank.length ? `<div class="mcc-srcleg">${srcRank.slice(0, SRC_PAL.length).map((v, i) => `<span><i style="background:${SRC_PAL[i]}"></i>${esc(v)}<small>${srcTot.get(v)}件</small></span>`).join("")}${srcRestN ? `<span><i style="background:${SRC_REST}"></i>そのほか<small>${srcRestN}件</small></span>` : ""}</div>` : "";
    return { srcCell, srcLegend, colorOf };
  }
  // メンバー別の画面から：その人（所有者の名前 owner）のかけるリストの帯と、ソースごとの件数・％（2026-12-07 福井さん「メンバー別を開いた後の画面でも帯を出して」）。
  //   色は全員の合計順で決める（管理者の表と同じ色）。その人の分がまだ無いときは空を返し、何も出さない
  window.mcTodaySrcBand = (j, owners) => {
    const items = (j && j.items) || [], norm = (v) => String(v || "").replace(/[\s　]+/g, "");
    const want = new Set([].concat(owners).map(norm).filter(Boolean));
    const x = items.find((y) => y.owner && want.has(norm(y.owner))); if (!x) return "";
    const t = x.today; if (!t || !t.inCall || !(t.srcs || []).length) return "";
    const { srcCell, colorOf } = srcKit(items), tot = t.srcs.reduce((a, y) => a + y.n, 0) || 1;
    return `<div class="bl-lc mcc-srcmem"><b>かけるリストの内訳（リードソース別）</b><small>${Number(tot)}件（かけ終わった会社も含む）</small>${srcCell({ ...x, email: x.email || "-" })}
      <div class="mcc-srcleg">${t.srcs.map((g) => `<span><i style="background:${colorOf(g.v)}"></i>${esc(g.v)}<small>${Number(g.n)}件・${Math.round(g.n / tot * 100)}％</small></span>`).join("")}</div></div>`;
  };
  let readyBox = null;
  async function drawReady(el, pre) {
    const box = el || (readyBox && readyBox.isConnected ? readyBox : $("mccReady")); if (!box || !box.isConnected) return null; readyBox = box;
    let j = pre; if (!j) try { j = await api("/api/mccall/readiness"); } catch (e) { box.innerHTML = `<h2>インサイドの「かける」の状態</h2><p class="mcc-note">読めませんでした：${esc(e.message)}</p>`; return null; }
    const rank = { stop: 0, warn: 1, ok: 2 }; const items = (j.items || []).slice().sort((a, b) => rank[a.level] - rank[b.level]);
    const bad = items.filter((x) => x.level === "stop").length;
    const R = j.research || {};
    // 今日の分の欄：今日かけるリストから出す人は「残り／今日の分」と手持ち。そうでない人は「-」（担当のリストすべてから出る）
    const todayCell = (x) => { const t = x.today; if (!x.email || !t) return "-"; if (!t.made) return '<small>まだ作っていない</small>';
      //   押さなくても、理由別の内訳が title で見える（「残りが多いのに出ない」を数で説明するため。2026-12-07）
      const au = t.audit && t.audit.why ? Object.entries(t.audit.why).filter(([k, v]) => v > 0 && k !== "callable").map(([k, v]) => `${({ done: "今日もうかけた", wait: "掛け直し待ち", later: "次にかける日が先", skip: "本人が飛ばした", when: "検討時期待ち", hide: "出さない会社", locked: "ほかの人が開いている", ban: "アポ禁", owner: "所有者がほかの人", same: "同じ会社名をかけた", out: "対象外" })[k] || k} ${v}`).join("・") : "";
      return `<span title="${esc(au ? `いまかけられる ${Number(t.left)}件。出ない内訳：${au}` : "")}">${t.inCall ? `${Number(t.left)}／${Number(t.inCall)}` : `${Number(t.n)}<small>（未）</small>`}</span>${t.hold != null ? `<br><small>手持ち ${Number(t.hold)}</small>` : ""}`; };
    const { srcCell, srcLegend } = srcKit(items);
    box.innerHTML = `<h2>インサイドの「かける」の状態${bad ? `<span class="mcc-badge danger" style="margin-left:8px">止まっている人 ${bad}人</span>` : '<span class="mcc-badge" style="margin-left:8px">全員かけられます</span>'}</h2>
      <div class="mcc-allbar" data-all></div>
      ${j.banOk ? "" : '<p class="mcc-note" style="color:#B4441F;font-weight:700">アプローチ禁止の名簿が読めないため、全員の「かける」が止まっています。</p>'}
      ${(j.orphans || []).length ? `<p class="mcc-note">BALES の所有者のうち、kinbot のだれとも名前が合わない人：${(j.orphans || []).map((o) => `${esc(o.name)}（${Number(o.n || 0)}件）`).join("・")}。この人たちのかけるリストは、だれの「かける」にも出ません（インターンでない人はそのままで大丈夫です）。</p>` : ""}
      <table class="mcc-tbl"><thead><tr><th>名前</th><th class="num" title="かけるリストの残り（今日まだかけていない会社）／全件">かけるリスト</th><th title="かけるリスト（かけ終わった会社も含む）が、どのリードソースからのリードか。色は人をまたいで同じ。マウスを乗せると件数と％が出ます">かけるリストの内訳（リードソース別）</th><th class="num">今かけられる</th><th>状態</th></tr></thead><tbody>
      ${items.map((x) => `<tr><td>${esc(x.name)}${x.email ? "" : '<small style="color:var(--c-muted)">（アカウントなし）</small>'}</td><td class="num">${todayCell(x)}</td><td class="mcc-srccell">${srcCell(x)}</td><td class="num">${x.email ? `${Number(x.now)}${x.nowMore ? "+" : ""}` : "-"}</td>
        <td><span class="mcc-badge ${x.level === "stop" ? "danger" : x.level === "warn" ? "warm" : "doc"}">${x.level === "stop" ? "止まっている" : x.noEmail ? "メール未登録" : x.level === "warn" ? "要確認" : "かけられる"}</span> ${esc(x.msg)}</td></tr>`).join("")}</tbody></table>
      ${srcLegend}
      <p class="mcc-note">今かけられる＝いま本人が「かける」を開いたときに出る会社の数（掛け直しの時刻が来ていない・検討時期待ち・ほかの人の担当・BALES の所有者がほかの人の会社は数えません）。企業調査：今日 ${R.today || 0}件（上限 ${R.daily || 0}件）${R.gate ? "。調べ終わった会社を先に出し、足りないときは調査中の会社も出します" : "。いまは調べ終わるのを待たずに出しています"}。</p>
      <div data-goal></div><div data-people></div>`;
    drawGoal(box.querySelector("[data-goal]"));
    drawPeople(box.querySelector("[data-people]"));
    drawAllBar(box.querySelector("[data-all]"));
    return j;
  }
  // 全員の今日の分をそろえる（2026-12-10 福井さん「すべてのインターン生に割り振られたリストのリードの均等化」）。
  //   本人が「かける」を開いたときだけ作る作り方では、開いていない人に配られなかったので、管理者が全員分をまとめて作れるようにした。
  //   毎朝8:30の自動は、田中さんの許可が出るまでオフ（自動で回る処理が増えるため）。決まりは server/mctodayall.js
  const ALL_ICO = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="7" r="2.5"/><circle cx="18" cy="7" r="2.5"/><circle cx="12" cy="17" r="2.5"/><path d="M8.5 8.5 10.5 15M15.5 8.5 13.5 15M8.5 7h7"/></svg>';
  async function drawAllBar(el) {
    if (!el) return;
    let j; try { j = await api("/api/mccall/today/all"); } catch (e) { el.innerHTML = `<p class="mcc-note">全員のかけるリストの様子を読めませんでした：${esc(e.message)}</p>`; return; }
    const L = j.last, at = (x) => new Date(x).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    const lastTxt = j.running ? "全員のかけるリストをそろえています…（1人ずつ順に作るので、1〜2分かかります）"
      : !L ? "まだそろえていません（かけるリストは、本人が「かける」を開いたときに1人ずつ作られています）"
      : L.ok === false ? `${at(L.at)} にそろえられませんでした：${L.error}`
      //   人ごとに件数・見込みアポ・接続率（2026-12-14 福井さん「出勤している人でアポ率・接続率が均一に」）。gets が false の人は出勤でない（新しくは配らず手持ちだけ）
      : `${at(L.at)} にそろえました（${L.by}）${L.note ? `。${L.note}` : ""}：${(L.people || []).map((p) => p.error ? `${p.name} 失敗` : `${p.name} ${p.n}件${p.n ? `（見込みアポ ${(p.exp * 100).toFixed(2)}%${p.conn != null ? `・接続率 ${Math.round(p.conn * 100)}%` : ""}）` : ""}${p.gets === false ? "［配らない：手持ちだけ］" : ""}`).join("・")}${(L.skipped || []).length ? `。配らなかった人：${L.skipped.map((p) => `${p.name}（${p.why}）`).join("・")}` : ""}`;
    el.innerHTML = `<button type="button" class="mcc-btn primary" data-all-go ${j.running ? "disabled" : ""} title="インターン生全員のかけるリストを作り直し、今日シフトに入っている人に、未割り振りのリードを上から1件ずつ交互に配ります">${ALL_ICO}全員のかけるリストをそろえる</button>
      <label class="mcc-allauto" title="平日の毎朝${esc(j.autoAt)}に、全員のかけるリストを自動でそろえます。自動で回る処理が増えるので、田中さんの許可が出てからオンにしてください"><input type="checkbox" data-all-auto ${j.auto ? "checked" : ""}> 毎朝${esc(j.autoAt)}に自動でそろえる（平日）</label>
      <p class="mcc-note">${esc(lastTxt)}</p>`;
    if (j.running) { setTimeout(async () => { if (!el.isConnected) return; const r = await api("/api/mccall/today/all").catch(() => null); if (r && !r.running) drawReady(); else drawAllBar(el); }, 4000); return; }
    el.querySelector("[data-all-go]").addEventListener("click", () => dialog("全員のかけるリストをそろえる",
      "インターン生全員のかけるリストを作り直し、今日シフトに入っている人に、未割り振りのリードを上（アポ確率・接続率の高い順）から1件ずつ交互に配って、件数と見込みアポ・接続率をそろえます。ナーチャリングは持っている人から動かしません。今日もうかけた会社はかけるリストに残ります。かけている途中の人は、まだかけていない会社の並びが変わります。",
      "そろえる", async () => { await api("/api/mccall/today/all", { method: "POST", body: JSON.stringify({ confirm: true }) }); toast("全員のかけるリストをそろえ始めました"); drawAllBar(el); }));
    el.querySelector("[data-all-auto]").addEventListener("change", async (e) => {
      const on = e.target.checked;
      try { await api("/api/mccall/today/all", { method: "POST", body: JSON.stringify({ auto: on }) }); toast(on ? `毎朝${j.autoAt}に自動でそろえます` : "毎朝の自動をやめました"); }
      catch (err) { e.target.checked = !on; toast(`変えられませんでした：${err.message}`); }
    });
  }
  // 名簿とメール（2026-11-23 福井さん決定「本人をメールで登録する」）：名簿の1行ずつに kinbot のログインのメールを結びつける。
  //   判定はメールが最優先で、未登録の人だけ名前で補う。未登録の行は、名前で当たった人を最初から選んでおく（確かめて「登録」を押すだけ）
  async function drawPeople(box) {
    if (!box) return;
    let j; try { j = await api("/api/mccall/people"); } catch (e) { box.innerHTML = `<p class="mcc-note">名簿とメールを読めませんでした：${esc(e.message)}</p>`; return; }
    const miss = j.rows.filter((r) => !r.email);
    const opts = (sel) => `<option value="">（未登録）</option>` + j.users.map((u) => `<option value="${esc(u.email)}" ${u.email === sel ? "selected" : ""}>${esc(u.name)}（${esc(u.email)}）</option>`).join("");
    box.innerHTML = `<details class="mcc-people" ${miss.length ? "open" : ""}><summary>名簿とメール${miss.length ? `<span class="mcc-badge warm" style="margin-left:8px">未登録 ${miss.length}件</span>` : '<span class="mcc-badge doc" style="margin-left:8px">全員登録ずみ</span>'}</summary>
      <p class="mcc-note">インサイド・営業（FS）・架電の管理者は、ここに登録したメールで決まります（名前より先）。未登録の人だけ名前で判定します。候補（名前で当たった人）は選んであるので、確かめて「登録」を押してください。</p>
      <table class="mcc-tbl"><thead><tr><th>種類</th><th>名簿の名前</th><th>kinbot のアカウント</th><th></th></tr></thead><tbody>
      ${j.rows.map((r, i) => `<tr><td>${esc(r.kindLabel)}</td><td>${esc(r.label)}${r.email ? "" : '<small style="color:var(--c-warn)"> 未登録</small>'}</td>
        <td><select class="mcc-sel" data-pp="${i}" style="width:100%;max-width:none">${opts(r.email || r.guess)}</select></td>
        <td><button class="mcc-btn" data-ps="${i}">${r.email ? "直す" : "登録"}</button></td></tr>`).join("")}</tbody></table></details>`;
    box.querySelectorAll("[data-ps]").forEach((b) => b.addEventListener("click", async () => {
      const r = j.rows[+b.dataset.ps]; const email = box.querySelector(`[data-pp="${b.dataset.ps}"]`).value;
      b.disabled = true;
      try { await api("/api/mccall/people", { method: "PUT", body: JSON.stringify({ kind: r.kind, key: r.key, email }) }); toast(email ? `${r.label} を ${email} で登録しました` : `${r.label} の登録を外しました`); drawReady(); }
      catch (e) { b.disabled = false; toast(`登録できませんでした：${e.message}`); }
    }));
  }
  // SHOWIN のリスト管理から呼ぶ入口（el＝入れ物、pre＝もう読んだ readiness の答え）
  window.mcCallReady = drawReady;
  // ---- 管理者：リストの管理 ----
  async function drawLists() {
    const box = $("mccAdmin"); box.innerHTML = `<div class="mcc-card">読み込んでいます…</div>`; S.ldBack = null;
    try {
      await loadLists(); await loadStats();
      const all = S.allStats || [];
      box.innerHTML = `<div class="mcc-card" id="mccReady"><h2>インサイドの「かける」の状態</h2><p class="mcc-note">読み込んでいます…</p></div>
        <div class="mcc-card"><h2>架電リスト</h2>
          <p class="mcc-note">ここで作ったリストは MOCHICA だけのものです。DOC の kincall のリストとは混ざりません。メンバーを選ばないと、MOCHICA のメンバー全員がかけられます。</p>
          <p class="mcc-note">リストを管理できる人：${esc(((S.meta && S.meta.admins) || []).join("・") || "（田中さん・kinbot の管理者だけ）")}</p>
          <div style="margin:12px 0"><button class="mcc-btn primary" id="mccNew">新しいリストを作る</button> <button class="mcc-btn" id="mccTpl">資料送付のひな形</button> <button class="mcc-btn" id="mccFTpl">問い合わせフォームのひな形</button> <button class="mcc-btn" id="mccAmTpl">アポの案内メール</button></div>
          ${S.lists.length ? `<table class="mcc-tbl"><thead><tr><th>リスト</th><th>メンバー</th><th class="num">残り</th><th class="num">今かける</th><th class="num">DOC から</th><th></th></tr></thead><tbody>
            ${S.lists.map((l) => `<tr><td><b>${esc(l.name)}</b><br><button class="mcc-btn" data-prod="${l.id}" title="押すと商材を切り替えます">商材：${isCm(l) ? "キャリミキ" : "MOCHICA"}</button> <button class="mcc-btn" data-blind="${l.id}" aria-pressed="${!!l.hide_history}" title="押すと切り替えます。伏せると、架電画面の「これまで」にはかける本人の記録だけが出ます（前回の結果・日時はそのまま）">過去の履歴：${blindText(l)}</button></td><td>${l.members && l.members.length ? `${l.members.length}人` : "MOCHICA 全員"}</td><td class="num">${l.open} / ${l.total}</td><td class="num">${l.now}</td><td class="num">${l.cross || ""}</td>
              <td style="white-space:nowrap"><button class="mcc-btn primary" data-add="${l.id}">リードを足す</button> <button class="mcc-btn" data-mem="${l.id}">メンバー</button> <button class="mcc-btn ${l.talks ? "" : "danger"}" data-scr="${l.id}" title="${l.talks ? `トーク ${l.talks}本` : "トークが無いのでかけられません"}">${l.talks ? `トーク（${l.talks}本）` : "トークを書く"}</button> <button class="mcc-btn primary" data-leads="${l.id}">割り振る・移す</button> <button class="mcc-btn danger" data-close="${l.id}">閉じる</button></td></tr>`).join("")}</tbody></table>` : '<p class="mcc-note">まだリストがありません。</p>'}
        </div>
        <div class="mcc-card" id="mccTalkMap"></div>
        <div class="mcc-card" id="mccStock"></div>
        <div class="mcc-card" id="mccDups" hidden></div>
        <div class="mcc-card" id="mccJunk" hidden></div>
        <div class="mcc-card"><h2>今日の数字（全員）</h2>${all.length ? `<table class="mcc-tbl"><thead><tr><th>名前</th><th class="num">コール</th><th class="num">担当者と話せた</th><th class="num">アポ</th><th class="num">部署をまたいだ架電</th></tr></thead><tbody>${all.map((r) => `<tr><td>${esc(r.name)}</td><td class="num">${r.calls}</td><td class="num">${r.person}</td><td class="num">${r.apo}</td><td class="num">${r.cross}</td></tr>`).join("")}</tbody></table>` : '<p class="mcc-note">今日はまだ記録がありません。</p>'}</div>`;
      drawReady();
      $("mccNew").addEventListener("click", () => listDialog());
      drawDups(); drawJunk();
      $("mccTpl").addEventListener("click", tplDialog); $("mccFTpl").addEventListener("click", formTplDialog); $("mccAmTpl").addEventListener("click", () => apoMailDialog());
      box.querySelectorAll("[data-scr]").forEach((b) => b.addEventListener("click", () => talkDialog(S.lists.find((l) => l.id === +b.dataset.scr))));
      box.querySelectorAll("[data-prod]").forEach((b) => b.addEventListener("click", async () => {
        const l = S.lists.find((x) => x.id === +b.dataset.prod); if (!l) return;
        try { await api(`/api/mccall/lists/${l.id}`, { method: "PATCH", body: JSON.stringify({ product: isCm(l) ? "mochica" : "careermixer" }) }); drawLists(); }
        catch (e) { toast(`商材を切り替えられませんでした：${e.message}`); }
      }));
      box.querySelectorAll("[data-blind]").forEach((b) => b.addEventListener("click", async () => {
        const l = S.lists.find((x) => x.id === +b.dataset.blind); if (!l) return;
        try { await api(`/api/mccall/lists/${l.id}`, { method: "PATCH", body: JSON.stringify({ hide_history: !l.hide_history }) }); toast(l.hide_history ? "過去の履歴を見せるようにしました" : "過去の履歴を伏せるようにしました"); drawLists(); }
        catch (e) { toast(`切り替えられませんでした：${e.message}`); }
      }));
      box.querySelectorAll("[data-mem]").forEach((b) => b.addEventListener("click", () => listDialog(S.lists.find((l) => l.id === +b.dataset.mem))));
      box.querySelectorAll("[data-add]").forEach((b) => b.addEventListener("click", () => addDialog(+b.dataset.add)));
      drawStock(); drawTalkMap();
      box.querySelectorAll("[data-leads]").forEach((b) => b.addEventListener("click", () => drawLeads(S.lists.find((l) => l.id === +b.dataset.leads))));
      box.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => dialog("このリストを閉じますか", "閉じると、だれの「かける」にも出なくなります。記録は消えません。", "閉じる", async () => { await api(`/api/mccall/lists/${b.dataset.close}`, { method: "PATCH", body: JSON.stringify({ closed: true }) }); drawLists(); })));
    } catch (e) { box.innerHTML = `<div class="mcc-card">読めませんでした：${esc(e.message)}</div>`; }
  }
  // 資料送付のひな形（MOCHICA 専用。DOC の資料送付の設定とは別）（2026-11-17）
  async function tplDialog() {
    let c; try { c = await api("/api/mccall/doc-settings"); } catch (e) { toast(e.message); return; }
    dialog("資料送付のひな形（MOCHICA）", "差し込み：{担当者} {会社名} {名乗り}（例：株式会社ネオキャリアの福井） {名字} {差出人} {資料名} {URL} {署名}。{署名} を書かなければ最後に自動で付きます（署名は送る人が「自分の署名・名乗り」で入れたもの）。DOC の資料送付の設定は変わりません。", "保存する", async (w) => {
      const v = (id) => w.querySelector(id).value;
      await api("/api/mccall/doc-settings", { method: "PUT", body: JSON.stringify({ subject: v("#mccTSub"), body: v("#mccTBody"), defaultDocId: v("#mccTDoc"), cc: v("#mccTCc") }) });
      toast("資料送付のひな形を保存しました");
    }, `<div style="display:grid;gap:8px;margin-top:12px">
      ${c.docErr ? `<p class="mcc-note" style="color:var(--c-warn)">doc-room の資料一覧を読めませんでした：${esc(c.docErr)}</p>` : ""}
      <label class="mcc-field">いつも使う資料（doc-room に登録した資料）<select class="mcc-sel" id="mccTDoc" style="max-width:none"><option value="">（いちばん上の資料）</option>${c.docs.map((d) => `<option value="${esc(d.id)}"${String(d.id) === String(c.defaultDocId) ? "selected" : ""}>${esc(d.name)}</option>`).join("")}</select></label>
      <label class="mcc-field">チーム社員以外の既定CC（任意）<input id="mccTCc" value="${esc(c.cc)}" autocomplete="off" /></label>
      <label class="mcc-field">件名<input id="mccTSub" value="${esc(c.subject)}" /></label>
      <label class="mcc-field">本文<textarea id="mccTBody" style="min-height:200px">${esc(c.body)}</textarea></label></div>`);
  }
  // 問い合わせフォームのひな形（MOCHICA 共通の差出人の情報と本文）（2026-11-20）。名前とメールは送る本人のものが入る
  async function formTplDialog() {
    let c; try { c = await api("/api/mccall/form-settings"); } catch (e) { toast(e.message); return; }
    const F = [["company", "差出人の会社名（空なら署名から・それも無ければ株式会社ネオキャリア）"], ["companyKana", "会社名のフリガナ"], ["dept", "部署（空なら署名から）"], ["tel", "電話番号（空なら送る人の署名の携帯・電話）"], ["zip", "郵便番号（空なら署名から）"], ["addr", "住所（都道府県から。空なら署名から）"], ["site", "Web ページ（空なら署名から）"], ["subject", "件名"]];
    dialog("問い合わせフォームのひな形（MOCHICA）", "差し込み：{会社名} {担当者} {名乗り}（例：株式会社ネオキャリアの福井） {名字} {差出人} {差出人の会社名} {電話} {メール}。名前・メール・署名は送る人のものが入ります。", "保存する", async (w) => {
      const b = { body: w.querySelector("#mccFTBody").value }; for (const [k] of F) b[k] = w.querySelector(`[data-ft="${k}"]`).value;
      await api("/api/mccall/form-settings", { method: "PUT", body: JSON.stringify(b) });
      toast("問い合わせフォームのひな形を保存しました");
    }, `<div style="display:grid;gap:8px;margin-top:12px">
      ${F.map(([k, l]) => `<label class="mcc-field">${esc(l)}<input data-ft="${k}" value="${esc(c[k] || "")}" autocomplete="off" /></label>`).join("")}
      <label class="mcc-field">本文<textarea id="mccFTBody" style="min-height:200px">${esc(c.body)}</textarea></label></div>`);
  }
  // 重複で止めたリード（2026-11-18）：決まりができる前から入っていた重複。消さずに止めてあるので、ここで見て決める
  async function drawDups() {
    const box = $("mccDups"); if (!box) return;
    let j; try { j = await api("/api/mccall/dups"); } catch (e) { box.hidden = false; box.innerHTML = `<h2>重複で止めたリード</h2><p class="mcc-note">読めませんでした：${esc(e.message)}</p>`; return; }
    if (!j.items.length) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = `<h2>重複で止めたリード（${j.items.length}件）</h2>
      <p class="mcc-note">会社名が同じで、電話番号・メールアドレス・Web ページ・法人番号のどれかも先に入っていたリードと同じだったので、かける順番から外しています（消してはいません）。本当に別の会社（同じ代表番号のグループ会社など）なら「別の会社として残す」を押すと、かけられるようになります。</p>
      <div class="mcc-tblwrap"><table class="mcc-tbl"><thead><tr><th>止めたリード</th><th>リスト</th><th>先に入っていたリード</th><th>そのリスト・状態</th><th></th></tr></thead><tbody>
      ${j.items.map((r) => `<tr><td><b>${esc(r.company || "")}</b><small> ${esc(r.phone || "")}</small></td><td>${esc(r.list || "")}</td><td>${esc(r.ocompany || "")}<small> ${esc(r.ophone || "")}</small></td><td>${esc(r.olist || "")}${r.odone ? "（終わり）" : ""}${r.oout ? `<small> ${esc(r.oout)}</small>` : ""}</td><td><button class="mcc-btn" data-notdup="${r.id}">別の会社として残す</button></td></tr>`).join("")}</tbody></table></div>`;
    box.querySelectorAll("[data-notdup]").forEach((b) => b.addEventListener("click", () => dialog("別の会社として残しますか", "このリードを、先に入っていたリードとは別の会社としてかけられるようにします。同じ会社に2人がかけることにならないか確かめてから押してください。", "残す", async () => { await post(`/api/mccall/leads/${b.dataset.notdup}/not-dup`); toast("別の会社として残しました"); drawLists(); })));
  }
  // 会社名ではないリード（2026-11-26 福井さん「テスト山田・ロープレ練習のようなものをリードから消して」）。
  //   見つかったときだけ出す。本物の会社が混ざっていないか一覧で確かめ、残したいものはチェックを外してから消す
  async function drawJunk() {
    const box = $("mccJunk"); if (!box) return;
    let j; try { j = await api("/api/mccall/junk-leads"); } catch (e) { box.hidden = false; box.innerHTML = `<h2>会社名ではないリード</h2><p class="mcc-note">読めませんでした：${esc(e.message)}</p>`; return; }
    if (!j.items.length) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = `<h2>会社名ではないリード（${j.items.length}件）</h2>
      <p class="mcc-note">「テスト」「ロープレ」「練習」などが入っていて、株式会社などの付かない名前です。ロープレや確かめのために作ったものなら、チェックしたまま「選んだリードを消す」を押してください。本物の会社なら、チェックを外してから押します。消すのは MOCHICALL のリードだけで、架電の記録・Salesforce・BALES のデータは残ります。</p>
      <div class="mcc-tblwrap"><table class="mcc-tbl"><thead><tr><th></th><th>名前</th><th>リスト</th><th>担当</th><th class="num">架電</th></tr></thead><tbody>
      ${j.items.map((r) => `<tr><td><input type="checkbox" data-junk="${r.id}" checked aria-label="「${esc(r.company || "")}」を消す" /></td><td><b>${esc(r.company || "")}</b><small> ${esc(r.person || "")} ${esc(r.phone || "")}</small></td><td>${esc(r.list || "")}</td><td>${esc(r.assigned_to || "")}</td><td class="num">${r.attempts || 0}</td></tr>`).join("")}</tbody></table></div>
      <div style="margin-top:8px"><button class="mcc-btn" id="mccJunkDel">選んだリードを消す</button></div>`;
    $("mccJunkDel").addEventListener("click", () => {
      const ids = [...box.querySelectorAll("[data-junk]:checked")].map((x) => +x.dataset.junk);
      if (!ids.length) { toast("消すリードを選んでください"); return; }
      dialog(`${ids.length}件のリードを消しますか`, "消したリードは元に戻せません（架電の記録は残ります）。同じ名前のものを取り込み直しても、もう入りません。", "消す", async () => {
        const r = await post("/api/mccall/junk-leads/delete", { ids });
        toast(`${r.deleted}件のリードを消しました${r.skipped && r.skipped.length ? `（いまかけている ${r.skipped.length}件は残しました）` : ""}`);
        drawJunk(); drawLists();
      });
    });
  }
  // リスト×トークの対応表（2026-11-25 福井さん）。どのリストのどの欄（A/B/C）に、どのトークが入っているかを並べて見せ、
  //   欄ごとに「ほかのリストのトークを使う」「外す」を選べる。写すと新しい版になるので、前の版の数字は施策に残る。
  //   同じ中身のトークには同じ番号の印を付ける（どのリストが同じトークで動いているか分かるように）
  async function drawTalkMap() {
    const box = $("mccTalkMap"); if (!box) return;
    let j; try { j = await api("/api/mccall/talk-map"); } catch (e) { box.innerHTML = `<h2>リストとトークの対応</h2><p class="mcc-note">読めませんでした：${esc(e.message)}</p>`; return; }
    if (!j.lists.length) { box.hidden = true; return; }
    box.hidden = false;
    const at = new Map(j.talks.map((t) => [`${t.listId}:${t.label}`, t]));
    const name = new Map(j.lists.map((l) => [l.id, l.name]));
    const optsFor = (l, lb, cur) => `<option value="">${cur ? "（このまま）" : "（なし）"}</option>${cur ? '<option value="-">この欄を外す</option>' : ""}`
      + j.talks.filter((t) => !(t.listId === l.id && t.label === lb)).map((t) => `<option value="${t.id}">「${esc(name.get(t.listId) || "")}」のトーク ${t.label}（第${t.ver}版）${cur && t.same && t.same === cur.same ? "＝いまと同じ" : ""}</option>`).join("");
    const cell = (l, lb) => { const t = at.get(`${l.id}:${lb}`);
      return `<td style="min-width:200px">${t ? `<div>${t.same ? `<span class="mcc-badge doc" title="同じ番号のトークは中身が同じです">同じトーク ${t.same}</span> ` : ""}<small style="color:var(--c-muted)">第${t.ver}版・${t.chars}字</small></div><div style="font-size:12px;margin:2px 0 6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:260px" title="${esc(t.head)}">${esc(t.head)}</div>` : '<div><small style="color:var(--c-muted)">なし</small></div>'}
        <select class="mcc-sel" data-tm="${l.id}" data-tml="${lb}" style="width:100%" aria-label="「${esc(l.name)}」のトーク ${lb} を変える">${optsFor(l, lb, t)}</select></td>`; };
    box.innerHTML = `<h2>リストとトークの対応</h2>
      <p class="mcc-note">どのリストに、どのトークを使っているかの一覧です。欄の下で、ほかのリストのトークを選ぶと、そのトークを写して差し替えます（新しい版になり、前の版の数字は施策のタブに残ります）。写したあとで片方を直しても、もう片方は変わりません。トークの中身を直すときは、リストの「トーク」ボタンから。</p>
      <div class="mcc-tblwrap"><table class="mcc-tbl"><thead><tr><th>リスト</th>${j.labels.map((lb) => `<th>トーク ${lb}</th>`).join("")}</tr></thead><tbody>
      ${j.lists.map((l) => `<tr><td><b>${esc(l.name)}</b>${l.stock ? '<br><small style="color:var(--c-muted)">保管</small>' : ""}${j.labels.some((lb) => at.has(`${l.id}:${lb}`)) ? "" : '<br><span class="mcc-badge danger">トークが無いのでかけられません</span>'}</td>${j.labels.map((lb) => cell(l, lb)).join("")}</tr>`).join("")}</tbody></table></div>`;
    box.querySelectorAll("[data-tm]").forEach((sel) => sel.addEventListener("change", () => {
      const v = sel.value; if (!v) return; sel.value = "";   // やめたときに選んだままにならないよう、先に戻しておく
      const to = +sel.dataset.tm; const lb = sel.dataset.tml; const src = j.talks.find((t) => String(t.id) === v);
      const title = v === "-" ? `「${name.get(to)}」のトーク ${lb} を外しますか` : `「${name.get(to)}」のトーク ${lb} を差し替えますか`;
      const body = v === "-" ? "外すと、このリストの会社にはこのトークが出なくなります（これまでの記録と数字は残ります）。" : `「${name.get(src.listId)}」のトーク ${src.label}（第${src.ver}版）を写します。いまの中身は前の版として残ります。`;
      dialog(title, body, v === "-" ? "外す" : "差し替える", async () => {
        await api("/api/mccall/talk-map", { method: "PUT", body: JSON.stringify({ to, label: lb, from: v === "-" ? null : +v }) });
        S.cache.clear(); toast(v === "-" ? `トーク ${lb} を外しました` : `トーク ${lb} を差し替えました（次に開く会社から使います）`); drawLists();
      });
    }));
  }
  // トーク（売り方）。リスト（売り先）とセットで1つの施策（2026-11-20 福井さん）。
  //   A/B/C の3本まで書ける。2本以上あると会社ごとに1本を決めて比べる。直すと新しい版になり、前の版の数字は「施策」に残る
  //   onSaved：架電画面から開いたときは、リストの管理を描き直すかわりに、いま開いている会社のトークを読み直す
  async function talkDialog(l, onSaved) {
    let j; try { j = await api(`/api/mccall/lists/${l.id}/talks`); } catch (e) { toast(e.message); return; }
    const cur = new Map(j.talks.map((t) => [t.label, t]));
    const hist = (lb) => j.history.filter((h) => h.label === lb).map((h) => `第${h.ver}版${h.active ? "（使用中）" : ""} ${h.calls}コール`).join("・");
    // 段階ごとに欄を分ける（2026-11-23 福井さん）。架電中は、いまの段階の欄に書いた分だけが出る。
    //   前に段階を分けずに書いたトークは「段階に分けていない分」の欄に残す（架電中は「受付」の段階で出る）。中身を段階の欄へ移せば分かれる
    const PH = ["株式会社ネオキャリアの〇〇と申します。採用ご担当の{担当者}様はいらっしゃいますか。（断られたら）新卒採用のご案内で、1分ほどで終わります。", "{担当者}様、突然のお電話失礼いたします。（今の採用の状況を聞く：採用人数・使っている媒体・困りごと）", "（事例を伝えて）一度15分ほどお時間をいただけませんか。〇日と〇日でしたらどちらがご都合よろしいでしょうか。"];
    const pane = (lb, i) => { const sp = splitTalk((cur.get(lb) || {}).body || ""); const legacy = sp.has ? sp.common : [sp.common, ...sp.parts].join("\n").trim();
      return `<div class="mcc-field" data-tkp="${lb}" style="margin-top:8px;gap:8px" ${i ? "hidden" : ""}><span>トーク ${lb}${hist(lb) ? `<small style="font-weight:600;color:var(--c-muted)">　${esc(hist(lb))}</small>` : ""}${i ? '<small style="font-weight:600;color:var(--c-muted)">（比べたいときだけ書く。空なら使いません）</small>' : ""}</span>
        ${TALK_STAGES.map((st, k) => `<label class="mcc-field">${k + 1}. ${esc(st)}<textarea data-tk="${lb}" data-st="${k}" style="min-height:96px" placeholder="${esc(PH[k])}">${esc(sp.parts[k])}</textarea></label>`).join("")}
        ${legacy ? `<label class="mcc-field">段階に分けていない分（前に書いたトーク。上の欄へ移すと段階ごとに出ます）<textarea data-tk="${lb}" data-st="c" style="min-height:96px">${esc(legacy)}</textarea></label>` : ""}</div>`; };
    const bodyOf = (w, lb) => { const v = (k) => { const e = w.querySelector(`[data-tk="${lb}"][data-st="${k}"]`); return e ? e.value : ""; }; return joinTalk(v("c"), [0, 1, 2].map(v)); };
    const w = dialog(`「${l.name}」のトーク`, "トークが1本も無いリストはかけられません（売り先と売り方はセット）。架電中は、段階（受付／採用担当者（ヒヤリング）／採用担当者（アポ取り））ごとに、その段階の欄に書いた分だけが出ます。2本以上書くと、会社ごとにどれか1本に決まり、施策のタブでアポ率を比べられます。{会社名} {担当者} はその会社のものに差し替わります。", "保存する", async (w) => {
      const talks = j.labels.map((lb) => ({ label: lb, body: bodyOf(w, lb) }));
      if (!talks.some((t) => t.body.trim())) throw new Error("トークを1本は書いてください（トークが無いとこのリストはかけられません）");
      await api(`/api/mccall/lists/${l.id}/talks`, { method: "PUT", body: JSON.stringify({ talks }) });
      S.cache.clear();
      if (onSaved) await onSaved(); else { toast("トークを保存しました（次に開く会社から使います）"); drawLists(); }
      // 「かける」でトークが無くて止まっていたなら、書いたらすぐかけられるよう読み直す（2026-11-25）
      if (S.tab === "call" && !S.d) loadLists().then(() => loadQueue(true)).catch(() => {});
    }, `<div class="mcc-chips" style="margin-top:12px" role="tablist">${j.labels.map((lb, i) => `<button class="mcc-chip" data-tkt="${lb}" aria-pressed="${i === 0}">トーク ${lb}${cur.has(lb) ? "" : "（なし）"}</button>`).join("")}</div>
      ${j.labels.map(pane).join("")}`);
    w.querySelectorAll("[data-tkt]").forEach((b) => b.addEventListener("click", () => {
      w.querySelectorAll("[data-tkt]").forEach((x) => x.setAttribute("aria-pressed", x === b ? "true" : "false"));
      w.querySelectorAll("[data-tkp]").forEach((p) => { p.hidden = p.dataset.tkp !== b.dataset.tkt; });
    }));
  }

  // ---- 施策（リスト×トーク×版）（2026-11-20 福井さん「どんなリストにどんなトークで行くのか」を科学できるように） ----
  //   消化率＝リストの会社のうち一度でもかけた割合。トーク実施率＝録音から読んだ「決めたトークを話せた割合」（担当者と話せた通話だけ）
  const MS = { from: "", to: "" };
  async function drawMeasures() {
    const box = $("mccAdmin");
    if (!MS.from) { const n = new Date(); MS.to = ymd(n); MS.from = ymd(new Date(n.getTime() - 29 * 86400e3)); }
    box.innerHTML = `<div class="mcc-card"><h2>施策（売り先×売り方）</h2>
      <p class="mcc-note">施策はリスト（売り先）とトーク（売り方）の組み合わせです。トークを直すと新しい版になり、版ごとに数字を分けて出します。</p>
      <div style="margin:8px 0"><button class="mcc-btn" id="mccMTpl">資料送付のひな形・いつも使う資料</button> <button class="mcc-btn" id="mccMFTpl">問い合わせフォームのひな形</button> <button class="mcc-btn" id="mccMAmTpl">アポの案内メール</button></div>
      <div class="mcc-filters"><input type="date" class="mcc-sel" id="mccMf" value="${MS.from}" /><span>〜</span><input type="date" class="mcc-sel" id="mccMt" value="${MS.to}" /></div>
      <div id="mccMres"><p class="mcc-note">読み込んでいます…</p></div></div>
      <div class="mcc-card" id="mccApoChk"></div>
      <div class="mcc-card" id="mccBlind"></div>`;
    drawApoCheck(); drawBlind();   // 2026-11-30 レポートから移した（レポートは個人のふり返りだけにしたため）
    // 「リストの管理」タブをしまってから、ひな形を開く場所が無くなっていた（2026-11-23 福井さん「いつも使う資料を MOCHICA参考資料にして」）。
    //   売り方（施策）の画面から開けるようにする
    $("mccMTpl").addEventListener("click", tplDialog); $("mccMFTpl").addEventListener("click", formTplDialog); $("mccMAmTpl").addEventListener("click", () => apoMailDialog());
    const go = () => { MS.from = $("mccMf").value; MS.to = $("mccMt").value; drawMeasures(); };
    ["mccMf", "mccMt"].forEach((id) => $(id).addEventListener("change", go));
    let j; try { j = await api(`/api/mccall/measures?${new URLSearchParams({ from: MS.from, to: MS.to })}`); }
    catch (e) { $("mccMres").innerHTML = `<p class="mcc-note">読めませんでした：${esc(e.message)}</p>`; return; }
    const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : "—");
    const best = (ts) => { const ok = ts.filter((t) => t.active && t.calls >= 30); if (ok.length < 2) return null; return ok.reduce((a, b) => (b.apo / b.calls > a.apo / a.calls ? b : a)).talkId; };
    const R = j.research || {};
    $("mccMres").innerHTML = (j.items.length ? j.items.map((l) => { const b = best(l.talks); return `<div class="mcc-measure">
        <h3>${esc(l.name)}</h3>
        <div class="mcc-kpis"><div><small>消化率</small><b>${pct(l.touched, l.total)}</b><small>${l.touched} / ${l.total}社</small></div><div><small>企業調査ずみ</small><b>${pct(l.researched, l.total)}</b><small>${l.researched}社</small></div></div>
        <div class="mcc-tblwrap"><table class="mcc-tbl"><thead><tr><th>トーク</th><th class="num">コール</th><th class="num">会社数</th><th class="num">担当者と話せた</th><th class="num">アポ</th><th class="num">アポ率（コール）</th><th class="num">アポ率（担当者）</th><th class="num">断られた</th><th class="num">トーク実施率</th></tr></thead><tbody>
        ${l.talks.map((t) => `<tr class="${t.talkId && t.talkId === b ? "best" : ""}"><td>${t.label ? `<b>${esc(t.label)}</b> 第${t.ver}版${t.active ? "" : "<small>（前の版）</small>"}${t.talkId && t.talkId === b ? "<small>　いちばんアポ率が高い</small>" : ""}` : "<small>トークの記録なし（前の架電）</small>"}</td>
          <td class="num">${t.calls}</td><td class="num">${t.leads}</td><td class="num">${t.person}<small> ${pct(t.person, t.calls)}</small></td><td class="num apo">${t.apo}</td><td class="num">${pct(t.apo, t.calls)}</td><td class="num">${pct(t.apo, t.person)}</td><td class="num">${t.reject}</td>
          <td class="num">${t.adherence != null ? `${t.adherence}%<small> ${t.adhN}件</small>` : "—"}</td></tr>`).join("")}</tbody></table></div></div>`; }).join("")
      : '<p class="mcc-note">この期間の架電はありません。</p>') +
      `<p class="mcc-note" style="margin-top:12px">トーク実施率は、Zoom Phone の録音がある通話のうち担当者と話せたものから AI が読んでいます（録音が無い通話は数えません）。比べるときは、どちらのトークも30コール以上になってから見てください。</p>
       <p class="mcc-note">企業調査：今日 ${R.today || 0}件 / 1日の上限 ${R.daily || 0}件${R.gate === false ? "（いまは調べ終わる前の会社も出しています）" : ""}</p>`;
  }

  // ---- 過去の履歴を見せないリスト（2026-12-01 福井さん・第6段）----
  //   切り替えは「リストの管理」タブにあったが、そのタブをしまってから（11/23）押す場所が無かったので、施策の画面に置く。
  //   見せる／全員に伏せる／インターンだけに伏せる（新人向け。社員・FS には見える）。管理者にはいつも見える。決まりは server/mcblind.js
  const blindText = (l) => (!l.hide_history ? "見せる" : l.hide_scope === "intern" ? "インターンだけに伏せる" : "全員に伏せる");
  async function drawBlind() {
    const box = $("mccBlind"); if (!box) return;
    try { await loadLists(); } catch (e) { box.innerHTML = `<h2>過去の履歴を見せないリスト</h2><p class="mcc-note">リストを読めませんでした：${esc(e.message)}</p>`; return; }
    const ls2 = (S.lists || []).filter((l) => !l.stock);
    const val = (l) => (!l.hide_history ? "show" : l.hide_scope === "intern" ? "intern" : "all");
    box.innerHTML = `<h2>過去の履歴を見せないリスト</h2>
      <p class="mcc-note">伏せたリストでは、架電画面の「これまで」・録音・担当者の印象が、かける本人の分だけになります（前の人の記録に引っぱられずにかけるため）。前回の結果と日時・受付で聞けた担当者名・ヒアリングの値はそのまま出ます。管理者にはいつも全部見えます。アポの担当 FS は、伏せたリストでもそのアポの録音を聞けます。記録は消えません。</p>
      ${ls2.length ? `<table class="mcc-tbl"><thead><tr><th>リスト</th><th>過去の履歴</th></tr></thead><tbody>${ls2.map((l) => `<tr><td><b>${esc(l.name)}</b></td>
        <td><select class="mcc-sel" data-blindsel="${l.id}" aria-label="${esc(l.name)} の過去の履歴">${[["show", "見せる"], ["all", "全員に伏せる"], ["intern", "インターンだけに伏せる（社員・FS には見せる）"]].map(([k, t]) => `<option value="${k}" ${val(l) === k ? "selected" : ""}>${t}</option>`).join("")}</select></td></tr>`).join("")}</tbody></table>` : '<p class="mcc-note">かけるリストがまだありません。</p>'}`;
    box.querySelectorAll("[data-blindsel]").forEach((sel) => sel.addEventListener("change", async () => {
      const v = sel.value; sel.disabled = true;
      try { await api(`/api/mccall/lists/${sel.dataset.blindsel}`, { method: "PATCH", body: JSON.stringify({ hide_history: v !== "show", hide_scope: v === "intern" ? "intern" : "all" }) });
        S.cache.clear(); toast(v === "show" ? "過去の履歴を見せるようにしました" : v === "intern" ? "インターンだけに伏せるようにしました" : "全員に伏せるようにしました（管理者には見えます）"); }
      catch (e) { toast(`切り替えられませんでした：${e.message}`); }
      drawBlind();
    }));
  }

  // ---- レポート（2026-11-18 福井さん。期間・人・リスト・日ごと）----
  //   2026-11-30 福井さん「インターン生が個人の架電を振り返るためのレポート。個人の架電内容の事実表示。数字（タブ）は削除」
  //   → レポートは「1人ぶんの架電を1本ずつ、そのまま並べる」画面にした。目安との比較・順位・前の期間との差は出さない（事実だけ）。
  //     上に件数の合計、その下に1日のタイムライン、いちばん下に架電の一覧（会社・結果・聞けたこと・メモ・録音）。
  //     名簿全員のコール数と追いかけ約束完遂率は、期間・リストに合わせて集計する。
  //   user＝管理者が見る人のメール（空なら自分）。people＝選ぶ欄に出す人（前に読んだ答えから取っておく）
  const RP = { from: "", to: "", list: "", user: "", people: [], filter: "all", j: null };
  //   "all"＝チーム全体（2026-12-01 福井さん「レポートの表示をチーム全体でも」。管理者だけ）
  const repWhoOpts = () => `<option value="">人：自分</option><option value="all" ${RP.user === "all" ? "selected" : ""}>人：チーム全体</option>${(RP.teams || [{ key: "餌取", name: "餌取チーム" }, { key: "斎藤", name: "齊藤チーム" }]).map((t) => `<option value="team:${esc(t.key)}" ${RP.user === "team:" + t.key ? "selected" : ""}>人：${esc(t.name)}</option>`).join("")}${(RP.user && RP.user !== "all" && !RP.user.startsWith("team:") &&!RP.people.some((m) => m.key === RP.user) ? [{ key: RP.user, name: RP.user }] : []).concat(RP.people)
    .map((m) => `<option value="${esc(m.key)}" ${RP.user === m.key ? "selected" : ""}>${esc(m.name)}</option>`).join("")}`;
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  let callbackRefresh = 0;
  let callbackDays = 7;
  // 自分の指定再架電の時刻が来たら、どのタブにいても音と知らせで伝える（2026-12-22 福井さん「指定再架電をちゃんと動く仕組みに」。
  //   以前はタブの見出しの数字だけで、指定再架電のタブを開いていないと時刻が来たことに気づけなかった）。同じ約束では1回だけ鳴らす
  function cbAlert(items) {
    const mine = items.filter(p => p.mine && !p.attempt && ["今かける","期限超過"].includes(p.status));
    S.cbRang = S.cbRang || new Set();
    const fresh = mine.filter(p => !S.cbRang.has(p.id));
    mine.forEach(p => S.cbRang.add(p.id));
    if (!fresh.length) return;
    fuBeep(true);
    toast(`相手が指定した再架電の時刻です：${fresh.slice(0, 3).map(p => `${p.company || "会社"}（${tm(p.next_at)}）`).join("・")}${fresh.length > 3 ? ` ほか${fresh.length - 3}件` : ""}。「指定再架電」タブの「架電画面へ」からかけてください`);
  }
  async function refreshCallbacks() {
    const sequence = ++callbackRefresh;
    try {
      const {items} = await api("/api/mccall/callbacks");
      if (sequence !== callbackRefresh) return;
      const urgent = items.filter(p => ["今かける","期限超過","未割当"].includes(p.status));
      const tab = $("mccTabs").querySelector('[data-t="callbacks"]');
      if (tab) tab.textContent = "指定再架電" + (urgent.length ? `（要対応 ${urgent.length}）` : "");
      cbAlert(items);
      if (S.tab !== "callbacks") return;
      const box = $("mccAdmin");
      const today = new Date(Date.now()+9*3600000).toISOString().slice(0,10);
      const since = Date.parse(today+"T00:00:00+09:00")-(callbackDays-1)*86400000;
      const due = items.filter(p=>p.eligible && (!callbackDays || Date.parse(p.next_at)>=since)), met = due.filter(p=>p.onTime).length;
      const groups = [
        ["未割当", "担当者を決める", "管理者がシフトと名簿を確認し、勤務できる人を確保してください。", "warm"],
        ["期限超過", "すぐにかけ直す", "指定時刻から15分を過ぎています。勤務中の担当者が発信してください。", "danger"],
        ["今かける", "今かける", "担当者は架電画面から発信し、結果を記録してください。", "ok"],
        ["予定", "これからの予定", "担当者は相手の指定時刻に発信してください。", "ok"],
        ["発信照合待ち", "発信履歴を確認する", "管理者がZoomの発信者・番号・時刻を確認してください。", "sf"],
        ["完了", "発信済み", "", "doc"],
      ];
      const sections = groups.map(([status, title, hint, tone]) => {
        const entries = items.filter(p => status === "完了" ? p.actual_at || p.status === "発信済み（照合なし）" : p.status === status);
        if (!entries.length) return "";
        return `<section class="mcc-card">
          <div class="mcc-chead"><h2>${title}（${entries.length}件）</h2>
            ${status !== title && status !== "完了" ? `<span class="mcc-badge ${tone}">${status}</span>` : ""}</div>
          ${hint ? `<p class="mcc-note">${hint}</p>` : ""}
          <ul class="mcc-cb-list">${entries.map(p => {
            const canCall = p.mine && !p.attempt && p.company && Date.parse(p.next_at) <= Date.now();
            return `<li><time>${esc(tm(p.next_at))}</time>
              <div><b>${esc(p.company || "登録解除済み")}</b>${p.customer_quote ? `<small>「${esc(p.customer_quote)}」</small>` : ""}</div>
              <div class="mcc-cb-owner">${p.ownerName ? `担当 · ${esc(p.ownerName)}` : ""}${p.offHours ? `<small>指定時刻はシフトの外（この日の出勤者）</small>` : ""}
                ${status === "完了" ? `<small>${esc(p.status)}</small>` : ""}
                ${canCall ? `<button class="mcc-btn primary" data-cb="${p.id}" data-lead="${p.lead_id}">架電画面へ</button>` : ""}</div></li>`;
          }).join("")}</ul></section>`;
      }).join("");
      box.innerHTML = `<section class="mcc-card">
        <div class="mcc-chead"><h2>相手指定の再架電</h2><span class="mcc-sp"></span><button class="mcc-chip" id="mccCbRefresh">更新</button></div>
        <p class="mcc-purpose"><span class="mcc-tag ok">${S.admin ? "管理者" : "かける人"}</span>${S.admin ?
          "始業時・休憩後に、担当が決まっていない約束と、発信が遅れている案件を確認します。" :
          "始業時・休憩後に自分の予定を確認し、相手が指定した時刻にかけ直します。"}</p>
        ${items.some(p=>p.sheetError) ? '<p class="mcc-note" role="alert">シフトを取得できません。管理者がシフト連携を確認してください。</p>' : ""}
        </section>
        <div class="mcc-cb-layout"><div class="mcc-stack">${sections || '<section class="mcc-card"><h2>再架電の予定</h2><p class="mcc-note">相手から日時を指定された案件はありません。</p></section>'}</div>
        <aside class="mcc-card"><h2>${S.admin ? "チーム" : "自分"}の期限内発信率</h2>
          <label class="mcc-filters">集計期間 <select class="mcc-sel" id="mccCbDays">${[[1,"今日"],[7,"直近7日"],[30,"直近30日"],[0,"導入後累計"]].map(([n,l])=>`<option value="${n}" ${callbackDays===n?"selected":""}>${l}</option>`).join("")}</select></label>
          <div class="mcc-cb-rate"><strong>${due.length ? (100 * met / due.length).toFixed(1) + "%" : "対象なし"}</strong><span>目標 100%</span></div>
          <p class="mcc-note">期限内発信　${met} / ${due.length}件<br>実発信済み　${due.filter(p=>p.actual_at).length} / ${due.length}件（遅延を含む）</p>
          <details><summary>集計のしかた</summary><p class="mcc-note">指定時刻から15分が経過した案件が対象です。指定時刻から15分が経つまでに発信し、Zoom発信履歴と照合できれば、不在でも達成です。</p></details>
        </aside></div>`;
      $("mccCbDays").onchange = e=>{callbackDays = Number(e.target.value);refreshCallbacks();};
      $("mccCbRefresh").onclick = refreshCallbacks;
      box.querySelectorAll("[data-cb]").forEach(b=>b.onclick=async()=>{setTab("call"); await open(Number(b.dataset.lead),Number(b.dataset.cb));});
    } catch(e) { if (S.tab==="callbacks") $("mccAdmin").textContent = "指定再架電を読み込めませんでした：" + e.message; }
  }
  async function drawReport() {
    const box = $("mccAdmin");
    const n = new Date(), ago = (k) => ymd(new Date(n.getTime() - k * 86400e3));
    if (!RP.from) { RP.from = ago(0); RP.to = ago(0); }   // ふり返りは「今日」から（その日の終わりに見る想定）
    const team = S.admin && (RP.user === "all" || RP.user.startsWith("team:"));   // team:餌取 のようにチームで絞る場合も、1本ずつに「だれが」を付ける
    const whoName = team ? (RP.user === "all" ? "チーム全体" : (((RP.teams || []).find((t) => "team:" + t.key === RP.user) || {}).name || RP.user.slice(5) + "チーム")) : RP.user ? ((RP.people.find((m) => m.key === RP.user) || {}).name || RP.user) : "自分";
    const pre = (l, f, t) => `<button class="mcc-chip" data-pre="${f}|${t}" aria-pressed="${RP.from === f && RP.to === t}">${l}</button>`;
    box.innerHTML = `<div class="mcc-card"><h2>レポート（${esc(whoName)}）</h2>
      <p class="mcc-purpose"><span class="mcc-tag ok">ふり返り</span></p>
      <div class="mcc-filters">
        <input type="date" class="mcc-sel" id="mccRf" value="${RP.from}" aria-label="いつから" /><span>〜</span><input type="date" class="mcc-sel" id="mccRt" value="${RP.to}" aria-label="いつまで" />
        <div class="mcc-chips">${pre("今日", ago(0), ago(0))}${pre("昨日", ago(1), ago(1))}${pre("7日", ago(6), ago(0))}${pre("今月", ymd(new Date(n.getFullYear(), n.getMonth(), 1)), ago(0))}${pre("先週", ymd(new Date(n.getFullYear(), n.getMonth(), n.getDate() - ((n.getDay() + 6) % 7) - 7)), ymd(new Date(n.getFullYear(), n.getMonth(), n.getDate() - ((n.getDay() + 6) % 7) - 1)))}${pre("先月", ymd(new Date(n.getFullYear(), n.getMonth() - 1, 1)), ymd(new Date(n.getFullYear(), n.getMonth(), 0)))}</div>
        ${S.admin ? `<select class="mcc-sel" id="mccRu" aria-label="人">${repWhoOpts()}</select>` : ""}
        <select class="mcc-sel" id="mccRl" aria-label="リスト"><option value="">リスト：すべて</option>${S.lists.map((l) => `<option value="${l.id}" ${String(RP.list) === String(l.id) ? "selected" : ""}>${esc(l.name)}</option>`).join("")}</select>
      </div><div id="mccRfn"><p class="mcc-note">読み込んでいます…</p></div></div>
      <section class="mcc-card" id="mccRteam" hidden></section>
      <div class="mcc-card" id="mccRtl"></div>
      <div class="mcc-card" id="mccRcalls" hidden></div>`;
    const go = () => { RP.from = $("mccRf").value; RP.to = $("mccRt").value; RP.list = $("mccRl").value; if ($("mccRu")) RP.user = $("mccRu").value; drawReport(); };
    ["mccRf", "mccRt", "mccRl", "mccRu"].forEach((id) => { if ($(id)) $(id).addEventListener("change", go); });
    box.querySelectorAll("[data-pre]").forEach((b) => b.addEventListener("click", () => { [RP.from, RP.to] = b.dataset.pre.split("|"); drawReport(); }));
    // タイムラインは見ている人の1日（管理者がほかの人を選んだらその人・チーム全体なら全員を1人1行）
    RP.tlWho = S.admin ? (team ? "" : RP.user || String((S.meta && S.meta.me) || "").toLowerCase()) : "";
    if (!RP.tlDay || RP.tlDay < RP.from || RP.tlDay > RP.to) RP.tlDay = RP.to;
    drawTimeline();
    const want = [RP.from, RP.to, RP.list, RP.user].join("|");
    let j; try { j = await api(`/api/mccall/report/calls?${new URLSearchParams({ from: RP.from, to: RP.to, list: RP.list, user: RP.user })}`); }
    catch (e) { if ($("mccRfn")) $("mccRfn").innerHTML = `<p class="mcc-note">読めませんでした：${esc(e.message)}</p>`; return; }
    if (want !== [RP.from, RP.to, RP.list, RP.user].join("|")) return;   // 読んでいる間に条件を変えた
    RP.j = j;
    // 人を選ぶ欄は、読んだ答えの人で作り直す（最初に開いたときは「自分」しか無いため）
    if (S.admin && Array.isArray(j.people)) {
      RP.people = j.people;
      if (Array.isArray(j.teams)) RP.teams = j.teams;
      if ($("mccRu")) $("mccRu").innerHTML = repWhoOpts();
      if (RP.user && j.whoName) { const h = box.querySelector(".mcc-card h2"); if (h) h.textContent = `レポート（${j.whoName}）`; }
    }
    if (S.tab === "report" && $("mccRteam")) renderInternReport(j.interns || []);
    renderReport();
  }
  function renderInternReport(rows) {
    const card = $("mccRteam");
    const total = { name: "全員合計", calls: 0, due: 0, completed: 0 };
    for (const row of rows) {
      total.calls += row.calls;
      total.due += row.due;
      total.completed += row.completed;
    }
    const line = (r) => `<tr><th scope="row">${esc(r.name)}</th><td>${r.calls}本</td>
      <td>${r.due ? (100 * r.completed / r.due).toFixed(1) + "%" : "対象なし"}</td><td>${r.completed} / ${r.due}件</td></tr>`;
    card.innerHTML = `<h2>インターン全員の架電実績</h2>
      <table class="mcc-apot"><thead><tr><th>名前</th><th>コール数</th><th>追いかけ約束完遂率</th><th>完遂 / 対象</th></tr></thead>
      <tbody>${rows.map(line).join("")}</tbody><tfoot>${line(total)}</tfoot></table>`;
    card.hidden = false;
  }
  // 一覧の絞り込み（結果の種類）。上の件数の合計と同じ切り分け
  //   「飛ばした」は架電ではない（電話をかけていない）ので、件数の合計や率には入れず、一覧にだけ並べる（2026-11-30 福井さん）
  const RFILTER = [["all", "すべて"], ["person", "担当者と話せた"], ["apo", "アポ"], ["reject", "お断り"], ["gate", "受付まで"], ["none", "つながらない"], ["skip", "飛ばした"]];
  const rfOk = (x, f) => f === "all" || (f === "skip" ? !!x._skip : !x._skip && (f === "apo" || f === "reject" ? x.outcome === f : x.reach === f));
  // 読んだ中身を描く。絞り込みを変えるだけのときは、読み直さずにここだけ呼ぶ
  function renderReport() {
    const j = RP.j; if (!j || !$("mccRfn") || S.tab !== "report") return;   // 読んでいる間に別のタブへ移っていたら描かない
    const it = j.items || [];
    // 数はサーバーが全件で数えたもの（totals）を使う。一覧は新しいほうから1,000本までなので、
    //   チーム全体の1日（数千本）を一覧から数えると足りなくなる（2026-12-01）。totals が無い古い答えのときだけ一覧から数える
    const T = j.totals || null;
    const cnt = (f) => (T && f in T ? T[f] : it.filter((x) => rfOk(x, f)).length), oc = (o) => (T && o in T ? T[o] : it.filter((x) => x.outcome === o).length);
    const nCall = T ? T.calls : it.length;
    const box = (l, v, sub, cls, vs, tip) => `<div class="${cls || ""}"${tip ? ` title="${tip}"` : ""}><small>${l}</small><b>${v}</b>${sub ? `<small>${sub}</small>` : ""}${vs || ""}</div>`;
    // 前の期間（直前の同じ長さ）との比べ（2026-12-07 福井さん「過去の自分と比べる」）。数はサーバーが同じ式で数えた prevTotals。
    //   増えたら緑・減ったら控えめな灰色。お断り・不在は増減のよし悪しを決めつけないので色は付けず、符号だけ出す
    const PT = j.prevTotals || null;
    const vsLine = (cur, prev, text, diffText, neutral) => {
      const d = cur - prev, sign = d > 0 ? "+" : d < 0 ? "−" : "±", cl = neutral || d === 0 ? "" : d > 0 ? "up" : "dn";
      return `<small class="mcc-vs" title="直前の同じ長さの期間との比べ">前の期間 ${text}${diffText == null ? "" : `<i class="${cl}">（${sign}${diffText(Math.abs(d))}）</i>`}</small>`;
    };
    const vsN = (cur, f, neutral) => (PT && f in PT ? vsLine(cur, PT[f], PT[f], (x) => x, neutral) : "");
    // 率はポイント差。前の期間の分母が0（率が出せない）ときは差を出さず、前の期間の率を「—」にする
    const vsR = (a, b, fa, fb) => {
      if (!PT) return "";
      const pa = PT[fa], pb = PT[fb];
      if (!pb) return `<small class="mcc-vs">前の期間 —</small>`;
      const cur = b ? (a / b) * 100 : 0, prev = (pa / pb) * 100;
      return vsLine(Math.round(cur * 10) / 10, Math.round(prev * 10) / 10, `${prev.toFixed(1)}%`, b ? (x) => `${x.toFixed(1)}pt` : null);
    };
    const firms = T ? T.firms : new Set(it.map((x) => x.company).filter(Boolean)).size;
    // 率は、ここに出している数どうしで割る（2026-11-30 福井さん「コールからの担当者接続率・接続からのアポ率を％で」）。
    //   担当者接続率＝担当者と話せた÷コール、接続からのアポ率＝アポ÷担当者と話せた。0で割るときは「—」
    const nPerson = cnt("person"), nApo = cnt("apo");
    const rate = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : "—");
    // 不在の記録のうち、その1本で受付から「いる時間」を聞けた割合（アポ施策①。午前・昼・午後・夕方を押した記録）
    const nAbs = oc("absent"), nHrs = T ? T.absentHrs : it.filter((x) => x.outcome === "absent" && ["午前", "昼", "午後", "夕方", "指定"].includes(x.hoursAsk)).length;
    const nReach = T ? T.reached : it.filter((x) => x.reach && x.reach !== "none").length;
    // コールモードあり／なしの比べ（2026-12-05 福井さん「効き目を測る」）。数え方はサーバー（server/mcpace.js の modeStats）
    const cmLine = (() => {
      const c = j.callmode; if (!c || !(c.on.calls + c.off.calls)) return "";
      const one = (s) => (s.calls ? `1時間あたり <b>${esc(s.perHour)}</b>コール・間隔の中央値 <b>${s.gap.med == null ? "—" : mmss(s.gap.med)}</b><small>（${s.calls}本・間隔 ${s.gap.n}回）</small>` : "<small>この期間はまだありません</small>");
      return `<p class="mcc-note mcc-cmrep" title="1つの時（人・日・時）のコールの半分以上がコールモード中なら「あり」の時として数えます。間隔＝前の記録から次の「かける」まで（10分より空いたものは休憩として数えません）。リストの絞り込みはかけていません">コールモード <b>あり</b>：${one(c.on)}　／　<b>なし</b>：${one(c.off)}</p>`;
    })();
    // チーム別の小さな表（チーム全体のときだけ。2026-12-07 福井さん）。率は上の箱と同じ割り方
    const teamTbl = j.teamTable ? `<table class="mcc-apot" aria-label="チーム別"><thead><tr><th>チーム別</th><th>コール</th><th>つながった</th><th>担当者接続率</th><th>アポ</th><th>接続からのアポ率</th><th>日程打診</th><th title="コールのうち、担当者が不在だった数と割合（上の箱と同じ割り方）">担当者不在</th></tr></thead><tbody>${j.teamTable.map((t) => `<tr><th scope="row">${esc(t.name)}</th><td>${t.calls}</td><td>${t.reached}</td><td>${rate(t.person, t.calls)}</td><td>${t.apo}</td><td>${rate(t.apo, t.person)}</td><td>${t.sched}</td><td>${t.absent == null ? "—" : `${t.absent}（${rate(t.absent, t.calls)}）`}</td></tr>`).join("")}</tbody></table>` : "";
    $("mccRfn").innerHTML = `<div class="mcc-kpis">${box("コール", `${nCall}${!T && j.more ? "+" : ""}`, `${firms}社`, "", vsN(nCall, "calls"))}${box("つながった", nReach, "", "", vsN(nReach, "reached"))}${box("担当者と話せた", nPerson, "", "", vsN(nPerson, "person"))}${box("担当者接続率", rate(nPerson, nCall), `${nPerson} / ${nCall}コール`, "rate", vsR(nPerson, nCall, "person", "calls"))}${box("アポ", nApo, "", "apo", vsN(nApo, "apo"))}${box("接続からのアポ率", rate(nApo, nPerson), `${nApo} / ${nPerson}人`, "rate apo", vsR(nApo, nPerson, "apo", "person"))}${box("日程打診", cnt("sched"), `担当者と話せた件数の${rate(cnt("sched"), nPerson)}`, "", vsN(cnt("sched"), "sched"))}${box("資料送付", oc("doc_send"), "", "", vsN(oc("doc_send"), "doc_send"))}${box("フォロー", oc("follow"), "", "", vsN(oc("follow"), "follow"))}${box("お断り", cnt("reject"), "", "", vsN(cnt("reject"), "reject", true))}${box("担当者不在", nAbs, `コールの${rate(nAbs, nCall)}・${nAbs} / ${nCall}コール`, "rate", vsN(nAbs, "absent", true))}${nAbs ? box("不在でいる時間を聞けた", rate(nHrs, nAbs), `${nHrs} / ${nAbs}件`, "rate", vsR(nHrs, nAbs, "absentHrs", "absent"), "不在の記録のうち、いる時間の帯（午前・昼・午後・夕方）を押した、または掛け直しの時刻を自分で選んだ記録の割合。「聞けず（自動で掛け直し）」は数えません") : ""}${box("飛ばした", j.skipped || 0, "社")}</div>${teamTbl}${cmLine}
      ${j.more ? `<p class="mcc-note">${T ? "上の数は全部の架電で数えています。下の一覧は" : ""}1,000本を超えたので、新しいほうから1,000本だけ並べています。${T ? "古い分を見たいときは、期間を短くするか、人・リストで絞ってください。" : "期間を短くしてください。"}</p>` : ""}`;
    const card = $("mccRcalls"); card.hidden = false;
    const sk = (j.skips || []).map((x) => ({ ...x, _skip: true }));
    if (!it.length && !sk.length) { card.innerHTML = `<h2>架電の一覧</h2><p class="mcc-note">この期間の架電の記録はありません。</p>`; return; }
    // 飛ばした会社も、かけた電話と同じ時間の並び（新しいほうが上）に混ぜる
    const all = it.concat(sk).sort((a, b) => new Date(b.at) - new Date(a.at));
    const list = all.filter((x) => rfOk(x, RP.filter));
    // 日ごとにまとめる（新しい日が上）
    const days = []; for (const x of list) { const d = dayHead(x.at); const last = days[days.length - 1]; if (last && last.d === d) last.xs.push(x); else days.push({ d, xs: [x] }); }
    const tagOf = (x) => (x.outcome === "apo" ? "good" : x.reach === "person" ? "ok" : x.reach === "gate" ? "gate" : "none");
    const line = (l, v) => (v ? `<div class="mcc-rc-l"><span>${l}</span><div>${v}</div></div>` : "");
    // チーム全体のときだけ、だれがかけたか（飛ばしたか）を時刻の横に出す
    const byTag = (x) => (x.by ? `<small class="mcc-rc-list">${esc(x.by)}</small>` : "");
    const skipRow = (x) => `<div class="mcc-rc skip">
      <div class="mcc-rc-h"><span class="mcc-rc-t">${hhmm(x.at)}</span>${byTag(x)}<b>${esc(x.company || "（会社名なし）")}</b>${x.person ? `<small>${esc(x.person)}</small>` : ""}${x.list ? `<small class="mcc-rc-list">${esc(x.list)}</small>` : ""}</div>
      <div class="mcc-rc-r"><span class="mcc-tag none">飛ばした</span><span>電話をかけずに次の会社へ進みました</span></div></div>`;
    const row = (x) => x._skip ? skipRow(x) : `<div class="mcc-rc ${x.outcome === "apo" ? "apo" : ""}">
      <div class="mcc-rc-h"><span class="mcc-rc-t">${hhmm(x.at)}</span>${byTag(x)}<b>${esc(x.company || "（会社名なし）")}</b>${x.person ? `<small>${esc(x.person)}</small>` : ""}${x.list ? `<small class="mcc-rc-list">${esc(x.list)}</small>` : ""}
        <span class="mcc-sp"></span>${x.edited && window.mcFix ? window.mcFix.editedTag(x.edited) : ""}${x.dur ? `<small>通話 ${mss(x.dur)}</small>` : ""}${x.rec ? `<button class="mcc-chip mcc-recb" data-rrec="${x.id}">${REC_ICON}録音・文字起こし</button>` : ""}${window.mcFix ? window.mcFix.editBtn(x.id) : ""}</div>
      <div class="mcc-rc-r"><span class="mcc-tag ${tagOf(x)}">${esc(x.reachLabel || "—")}</span><span>${esc(x.outcomeLabel)}${x.reason ? `（${esc(x.reason)}）` : ""}</span>${x.sched ? `<span class="mcc-tag ok" title="日程を持ちかけた通話（通話の判定。無い記録はメモの言葉）">日程打診</span>` : ""}${x.cross ? "<small>部署をまたいだ架電</small>" : ""}</div>
      ${line("受付で聞けたこと", esc(x.gate))}${line("聞けたこと", (x.hearing || []).map((h) => `<span class="mcc-rc-hr">${esc(h)}</span>`).join(""))}${line("メモ", x.memo ? esc(x.memo).replace(/\n/g, "<br>") : "")}${line("次回", esc(x.next))}${line("アポ", esc(x.apo))}</div>`;
    card.innerHTML = `<div class="mcc-chead"><h2>架電の一覧</h2>
        <div class="mcc-chips" role="group" aria-label="結果で絞る">${RFILTER.map(([v, l]) => `<button class="mcc-chip" data-rf="${v}" aria-pressed="${RP.filter === v}">${l}<small> ${v === "all" ? (T ? nCall + (j.skipped || 0) : all.length) : v === "skip" ? (T ? j.skipped || 0 : sk.length) : cnt(v)}</small></button>`).join("")}</div></div>
      ${list.length ? days.map((g) => { const ns = g.xs.filter((x) => x._skip).length, nc = g.xs.length - ns;
        return `<h3 class="mcc-rc-day">${esc(g.d)}<small>${nc ? `${nc}本` : ""}${nc && ns ? "・" : ""}${ns ? `飛ばした ${ns}社` : ""}</small></h3>${g.xs.map(row).join("")}`; }).join("") : '<p class="mcc-note">この絞り込みに当てはまる架電はありません。</p>'}
      <p class="mcc-note" style="margin-top:8px">MOCHICALL で記録した架電だけです（Bales で記録した過去の架電・取り消した記録は入りません）。「飛ばした」は架電中に「飛ばす」を押した会社で、同じ会社を何度飛ばしても1社として、最後に飛ばした時刻に出します。録音は Zoom Phone のもので、記録してから5分ほどで結びつきます。</p>`;
    card.querySelectorAll("[data-rf]").forEach((b) => b.addEventListener("click", () => { RP.filter = b.dataset.rf; renderReport(); }));
    // 記録を後から直す（2026-12-01 第4段）。直したら読み直して、数字と一覧に出す
    card.querySelectorAll("[data-mfx-edit]").forEach((b) => b.addEventListener("click", () => window.mcFix.editLog(b.dataset.mfxEdit, { onDone: () => { loadStats(); drawReport(); } })));
    card.querySelectorAll("[data-rrec]").forEach((b) => b.addEventListener("click", () => {
      const x = it.find((y) => String(y.id) === b.dataset.rrec) || {};
      recDialog(b.dataset.rrec, { title: `${dayHead(x.at)} ${hhmm(x.at)}　${x.company || ""}　${x.outcomeLabel || ""}`, name: `${x.company || "通話"}_${`${dayHead(x.at)}${hhmm(x.at)}`.replace(/[（）:/]/g, "")}` });
    }));
  }

  // ---- アポ確率の当たり具合（管理者だけ。2026-11-27 オーナー「確率が当たっているかを、学び直すたびに過去の分で確かめて見られるように」） ----
  //   古い 8 割で学び、新しい 2 割に出した確率の帯ごとに、実際のアポ率を並べる（予測10%帯なら実際も10%前後なら当たっている）。
  //   「画面に出していた確率で」は、その日に「かける」に出していた確率で実際どうだったか（学び直す前の数字なので、いちばん正直）
  async function drawApoCheck() {
    const box = $("mccApoChk"); if (!box) return;
    let j; try { j = await api("/api/mccall/apo/model"); } catch (e) { box.innerHTML = `<h2>アポ確率の当たり具合</h2><p class="mcc-note">読めませんでした：${esc(e.message)}</p>`; return; }
    const pct = (v, d = 1) => (v == null ? "－" : `${(v * 100).toFixed(d)}%`);
    const tbl = (bins) => `<table class="mcc-apot"><thead><tr><th>予測の帯</th><th>架電</th><th>アポ</th><th>予測の平均</th><th>実際のアポ率</th></tr></thead><tbody>${(bins || []).map((b) =>
      `<tr><td>${pct(b.lo, 0)}〜${b.hi >= 1 ? "" : pct(b.hi, 0)}</td><td>${b.n.toLocaleString()}</td><td>${b.apo}</td><td>${pct(b.pred)}</td><td><b>${b.n ? pct(b.act) : "－"}</b></td></tr>`).join("")}</tbody></table>`;
    const bt = j.check && j.check.backtest, lv = j.check && j.check.live;
    // ---- アポ予測の寄与率（2026-12-09 福井さん「DBに記録した最新の重みでアポ予想・画面を直す」）----
    //   DB（settings）に記録した、BALES の日付つきスナップショットで学んで期間を分けて確かめた寄与率。
    //   MOCHICALL で学べたアポはまだ十数件で重みが毎晩揺れるので、こちらを主に見る（予想の重みの出発点にも使っている）。
    //   期間のどちらでも正の切り口が「安定して効く」切り口。期間で入れ替わるものは偶然かもしれない
    const ct = j.contrib, cws = ct && Array.isArray(ct.windows) ? ct.windows.filter((w) => w && Array.isArray(w.cuts)) : [];
    const md = (s, back) => { const d = new Date(`${s}T00:00:00+09:00`); if (back) d.setDate(d.getDate() - 1); return `${d.getMonth() + 1}/${d.getDate()}`; };
    const meanShare = (key) => { let a = 0, n = 0; for (const w of cws) { const c = w.cuts.find((x) => x.key === key); if (c && c.share != null) { a += c.share * w.appointments; n += w.appointments; } } return n ? a / n : null; };
    const cCell = (w, key) => { const c = w.cuts.find((x) => x.key === key);
      if (!c || c.share == null) return `<td style="color:#8a9aa0">推定なし</td>`;
      const ci = Array.isArray(c.ci95) ? `・信頼区間（95%）${c.ci95[0].toFixed(2)}〜${c.ci95[1].toFixed(2)}` : "";
      return `<td title="${esc(`1000件あたりの損失の改善 ${c.logLossGainPer1000 == null ? "－" : c.logLossGainPer1000.toFixed(2)}${ci}（0をまたぐなら偶然かもしれません）`)}"><span style="display:inline-block;height:8px;width:${Math.max(1, Math.round(c.share * 100))}px;background:${c.share > 0 ? "#1d9e75" : "#c9d6d2"};border-radius:4px;vertical-align:middle"></span> ${(c.share * 100).toFixed(0)}%</td>`; };
    const contribHtml = cws.length ? (() => {
      const keys = cws[0].cuts.map((c) => ({ key: c.key, label: c.label })), known = keys.filter((k) => meanShare(k.key) != null).sort((a, b) => meanShare(b.key) - meanShare(a.key)), none = keys.filter((k) => meanShare(k.key) == null);
      return `<h3>アポ予測の寄与率（BALES の日付つきスナップショットで学び、期間を分けて確かめたもの）</h3>
        <table class="mcc-apot"><thead><tr><th>切り口</th>${cws.map((w) => `<th>${md(w.from)}〜${md(w.until, 1)}<br><small>リード ${w.leads.toLocaleString()}・アポ ${w.appointments}・AUC ${Number(w.auc).toFixed(2)}</small></th>`).join("")}</tr></thead>
        <tbody>${known.map((k) => `<tr><td>${esc(k.label)}</td>${cws.map((w) => cCell(w, k.key)).join("")}</tr>`).join("")}</tbody></table>
        <p class="mcc-note">その切り口を抜いたときに予測がどれだけ悪くなるかの割合（正の分だけで合計100%）。<b>どの期間でも高い</b>切り口が安定して効いています。期間で入れ替わるものは偶然かもしれません。0% は「効かない」か「ほかの切り口と同じ情報」です。${none.length ? `推定なし（スナップショットに値が無い）：${esc(none.map((k) => k.label).join("・"))}。` : ""}記録 ${esc(ct.cutSnapshotDate || "")}</p>`; })() : `<p class="mcc-note">アポ予測の寄与率はまだ登録されていません（管理者の API /api/mccall/cuts/apo-prediction-contributions で登録します）。</p>`;
    const pr = j.prior, lamTxt = pr ? `${Math.round((pr.lam || 0) * 100)}%` : "";
    box.innerHTML = `<div class="mcc-chead"><h2>アポ確率の当たり具合</h2><span class="mcc-sp"></span><button class="mcc-chip" id="mccApoRun" title="夜を待たずに学び直します（数分かかります）">今すぐ学び直す</button></div>
      ${!j.model && j.note ? `<p class="mcc-note">${esc(j.note)}</p>` : `<p class="mcc-note">学んだ日時 ${esc(new Date(j.made_at).toLocaleString("ja-JP"))}・架電 ${Number(j.n || 0).toLocaleString()}件（アポ ${j.pos}件・全体 ${pct(j.base)}）${j.cost ? `・かかった時間 ${Math.round((j.cost.ms || 0) / 1000)}秒・SF ${j.cost.sf_calls || 0}回` : ""}</p>${j.cost && j.cost.skipped ? `<p class="mcc-note">${esc(j.cost.skipped)}</p>` : ""}
      ${bt && bt.ok ? `<h3>過去の分で確かめた（古い8割で学び、新しい2割 ${bt.test.n.toLocaleString()}件を当てた）</h3>${tbl(bt.bins)}<p class="mcc-note">並びのよさ（AUC）${bt.auc ?? "－"}（0.5＝でたらめ・1＝完全）／ ずれ（ブライアスコア）${bt.brier}（全体の率だけで当てたとき ${bt.brier_base}。小さいほどよい）</p>` : `<p class="mcc-note">${esc((bt && bt.why) || "まだ確かめられていません")}</p>`}
      ${lv && lv.n ? `<h3>画面に出していた確率で（${lv.n.toLocaleString()}件）</h3>${tbl(lv.bins)}` : ""}
      ${contribHtml}
      ${(j.feats || []).length ? `<h3>いま予想に使っている重み（大きい順）</h3><div class="mcc-apof">${j.feats.map((f) => `<span title="${esc(`${f.wp != null ? `寄与率からの出発点 ${f.wp.toFixed(2)}・` : ""}${f.wl != null ? `MOCHICALL で学んだ重み ${f.wl.toFixed(2)}・` : ""}値ごとの件数　` + f.values.slice(0, 8).map((v) => `${v.v}：${v.n}件中 ${v.apo}件`).join(" / "))}">${esc(f.label)} <b>${f.w.toFixed(2)}</b></span>`).join("")}</div>
        <p class="mcc-note">${pr ? `重みは、寄与率からの出発点と MOCHICALL で学んだ重みをまぜたものです。学んだアポが ${j.pos} 件のあいだは学んだ重みを ${lamTxt} だけ使い（100 件で学んだ重みだけ）、寄与率に値が無い切り口（インテントなど）は学んだ重みを ${lamTxt} に弱めています。` : "寄与率が登録されていないので、MOCHICALL で学んだ重みだけを使っています。"}${(j.pos || 0) < 30 ? "学んだアポが少ないので、並びは参考値です。" : ""}</p>` : ""}`}`;
    const rb = $("mccApoRun"); if (rb) rb.addEventListener("click", async () => { rb.disabled = true; try { await api("/api/mccall/apo/run", { method: "POST" }); rb.textContent = "学び直しています…（数分後に開き直してください）"; } catch (e) { alert(`学び直せませんでした：${e.message}`); rb.disabled = false; } });
  }

  // ---- 1日のタイムライン（2026-11-26 福井さん「PC時間分析レポートの1日のタイムラインみたいな表示を MOCHICALL のレポートに」） ----
  //   横が時刻。「かける」を押してから記録するまで（通話と記録）と、記録してから次の「かける」までの間隔を色の帯で並べる。
  //   全員を見るときは1人1行（だれの手が止まっているかを見比べる）、1人を見るときは中身ごとに1行（PC時間分析と同じ形で、その人の1日をふり返る）。
  //   日を変えてもレポート全体は読み直さず、ここだけ読み直す。「前の日／次の日」の矢印は外した（2026-12-06 オーナー決定。一度も押されなかった）。日は日付の欄で選ぶ
  async function drawTimeline() {
    const box = $("mccRtl"); if (!box) return;
    const day = RP.tlDay;
    const head = (body) => `<div class="mcc-chead"><h2>1日のタイムライン</h2>
        <div class="mcc-chips"><input type="date" class="mcc-sel" id="mccTlDay" value="${day}" aria-label="見る日" /></div>
        <span class="mcc-sp"></span><span id="mccTlWho"></span></div>${body}`;
    box.innerHTML = head(`<p class="mcc-note">読み込んでいます…</p>`);
    const bind = () => {
      const d = $("mccTlDay"); if (d) d.addEventListener("change", () => { if (d.value) { RP.tlDay = d.value; drawTimeline(); } });
    };
    bind();
    let t; try { t = await api(`/api/mccall/report/timeline?day=${encodeURIComponent(day)}`); }
    catch (e) { box.innerHTML = head(`<p class="mcc-note">読めませんでした：${esc(e.message)}</p>`); bind(); return; }
    if (RP.tlDay !== day || !$("mccRtl")) return;   // 読んでいる間に日を変えた・タブを移った
    const GAP = t.gapSec || 300, BRK = t.breakSec || 600;
    // 管理者が1人を選んだら、その人だけ（中身ごとの行）にする。いない人を選んだままなら全員に戻す
    const rows = S.admin && !RP.tlWho ? t.rows : t.rows.filter((r) => !S.admin || r.key === RP.tlWho);
    const whoSel = S.admin && t.rows.length ? `<select class="mcc-sel" id="mccTlSel" aria-label="だれを見るか"><option value="">全員（1人1行）</option>${t.rows.map((r) => `<option value="${esc(r.key)}" ${RP.tlWho === r.key ? "selected" : ""}>${esc(r.label)}</option>`).join("")}</select>` : "";
    if (!rows.length || !rows.some((r) => r.calls.length || r.skips.length)) {
      box.innerHTML = head(`<p class="mcc-note">この日の架電の記録はありません。</p>`); bind(); return;
    }
    // 1本ずつを「かける→記録」「間隔」に分ける。かけた時刻が無い記録（11/26 より前・折り返しの着信など）は記録した時刻の印だけにする
    const parse = (r) => {
      const segs = []; let prevT = null;
      for (const c of r.calls) {
        const d = c.d && c.d <= c.t && c.t - c.d < 2 * 3600e3 ? c.d : null;
        if (d) segs.push({ k: "call", a: d, b: c.t, c }); else segs.push({ k: "mark", a: c.t, b: c.t, c });
        if (d && prevT != null && d >= prevT) { const g = (d - prevT) / 1000; segs.push({ k: g > BRK ? "brk" : g > GAP ? "over" : "ok", a: prevT, b: d }); }
        prevT = c.t;
      }
      for (const s of r.skips) segs.push({ k: "skip", a: s, b: s });
      return segs;
    };
    const all = rows.map((r) => ({ r, segs: parse(r) }));
    const times = all.flatMap((x) => x.segs.flatMap((s) => [s.a, s.b]));
    const base = t.from;   // その日の 0:00（日本時間）
    const hLo = Math.min(9, Math.floor((Math.min(...times) - base) / 3600e3));
    const hHi = Math.max(19, Math.ceil((Math.max(...times) - base) / 3600e3));
    const t0 = base + hLo * 3600e3, span = (hHi - hLo) * 3600e3;
    const X = (ms) => ((ms - t0) / span * 100).toFixed(3);
    const W = (a, b) => (Math.max(b - a, 0) / span * 100).toFixed(3);
    const hm = (ms) => { const x = new Date(ms); return `${x.getHours()}:${String(x.getMinutes()).padStart(2, "0")}`; };
    const what = (c) => [c.r === "person" ? "担当者と話せた" : c.r && c.r !== "none" ? "つながった" : "つながらなかった", c.o === "apo" ? "アポ" : ""].filter(Boolean).join("・");
    const KIND = { call: "かける→記録", ok: `間隔 ${mmss(GAP)} 以内`, over: `間隔 ${mmss(GAP)} 超え`, brk: `休憩（${Math.round(BRK / 60)}分より空いた）`, skip: "飛ばした" };
    const tip = (s) => s.k === "call" ? `${hm(s.a)} かける → ${hm(s.b)} 記録（${mmss((s.b - s.a) / 1000)}）${what(s.c)}`
      : s.k === "mark" ? `${hm(s.a)} 記録（かけた時刻なし）${what(s.c)}`
      : s.k === "skip" ? `${hm(s.a)} 飛ばした` : `${hm(s.a)} 記録 → ${hm(s.b)} かける（${mmss((s.b - s.a) / 1000)}）`;
    const bar = (s) => `<i class="tml-${s.k}" style="left:${X(s.a)}%;width:${W(s.a, s.b)}%" title="${esc(tip(s))}"></i>`;
    // 担当者と話せた（▼）・アポ（★）の印。どちらも記録した時刻に付ける
    const pins = (segs) => segs.filter((s) => (s.k === "call" || s.k === "mark") && (s.c.r === "person" || s.c.o === "apo"))
      .map((s) => `<b class="tml-pin ${s.c.o === "apo" ? "apo" : ""}" style="left:${X(s.b)}%" title="${esc(tip(s))}">${s.c.o === "apo" ? "★" : "▼"}</b>`).join("");
    const grid = Array.from({ length: hHi - hLo + 1 }, (_, i) => `<u style="left:${(i / (hHi - hLo) * 100).toFixed(3)}%"></u>`).join("");
    const axis = `<div class="mcc-tml-row axis"><span></span><div class="mcc-tml-trk">${Array.from({ length: hHi - hLo + 1 }, (_, i) => `<em style="left:${(i / (hHi - hLo) * 100).toFixed(3)}%">${hLo + i}:00</em>`).join("")}</div></div>`;
    const sum = (segs, k) => segs.filter((s) => s.k === k).reduce((a, s) => a + (s.b - s.a), 0);
    const hmLen = (ms) => { const m = Math.round(ms / 60e3); return m >= 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : `${m}分`; };
    // 時間の使い方の円グラフ（2026-12-08 福井さん「1日のタイムラインを円グラフで％見れる図解を」）
    //   帯だけだと「通話と記録」「次をかけるまでの間隔」「休憩」のどれが長いかを目で比べにくいので、割合（％）で見せる。
    //   全員を見ているときは全員分を足した割合。かけた時刻の無い記録（印だけ）・飛ばしたは長さが無いので数えない
    const pie = () => {
      const parts = [["call", "#0d5b47"], ["ok", "#5DCAA5"], ["over", "#f0a43a"], ["brk", "#dfe6e8"]]
        .map(([k, col]) => ({ k, col, ms: all.reduce((a, x) => a + sum(x.segs, k), 0) })).filter((p) => p.ms > 0);
      const tot = parts.reduce((a, p) => a + p.ms, 0); if (!tot) return "";
      // 四捨五入だと合計が 99% や 101% になるので、端数の大きい順に1%ずつ足して合計を100にそろえる
      const raw = parts.map((p) => p.ms / tot * 100); const pct = raw.map(Math.floor);
      raw.map((v, i) => [v - pct[i], i]).sort((a, b) => b[0] - a[0]).slice(0, 100 - pct.reduce((a, v) => a + v, 0)).forEach(([, i]) => pct[i]++);
      // 円周を100にすると、％をそのまま線の長さに使える。12時の位置から時計回りに並べる
      let cum = 0;
      const arcs = parts.map((p, i) => { const v = raw[i]; const off = ((25 - cum) % 100 + 100) % 100; cum += v;
        return `<circle r="15.915" cx="21" cy="21" fill="none" stroke="${p.col}" stroke-width="6" stroke-dasharray="${v.toFixed(3)} ${(100 - v).toFixed(3)}" stroke-dashoffset="${off.toFixed(3)}"><title>${esc(KIND[p.k])}：${pct[i]}%（${hmLen(p.ms)}）</title></circle>`; }).join("");
      const ci = parts.findIndex((p) => p.k === "call");
      return `<div class="mcc-tml-pie"><svg viewBox="0 0 42 42" role="img" aria-label="1日の時間の使い方の割合">${arcs}
          <text x="21" y="21" class="v">${ci < 0 ? 0 : pct[ci]}%</text><text x="21" y="26.5" class="l">かける→記録</text></svg>
        <ul>${parts.map((p, i) => `<li><span><i style="background:${p.col}"></i>${esc(KIND[p.k])}</span><b>${pct[i]}%</b><small>${hmLen(p.ms)}</small></li>`).join("")}
          <li class="tot"><span>${S.admin && !RP.tlWho ? "全員の合計" : "合計"}</span><b></b><small>${hmLen(tot)}</small></li></ul></div>`;
    };
    let body;
    if (S.admin && !RP.tlWho) {
      // 全員：1人1行。名前を押すとその人の中身ごとの表示へ
      body = all.map(({ r, segs }) => `<div class="mcc-tml-row"><span><button class="mcc-tml-name" data-tlw="${esc(r.key)}" title="${esc(r.label)}さんの1日を中身ごとに見る">${esc(r.label)}</button><small>${r.calls.length}本</small></span>
        <div class="mcc-tml-trk">${grid}${segs.filter((s) => s.k !== "brk").map(bar).join("")}${pins(segs)}</div></div>`).join("");
    } else {
      // 1人：中身ごとに1行（PC時間分析のタイムラインと同じ形）。薄い帯＝続けてかけていたまとまり（休憩で区切る）
      const { r, segs } = all[0];
      const sess = []; for (const c of r.calls) { const a = c.d && c.d <= c.t ? c.d : c.t; const last = sess[sess.length - 1];
        if (last && a - last.b <= BRK * 1000) last.b = Math.max(last.b, c.t); else sess.push({ a, b: c.t }); }
      const band = sess.map((s) => `<i class="tml-sess" style="left:${X(s.a)}%;width:${W(s.a, s.b)}%"></i>`).join("");
      const line = (k, inner) => `<div class="mcc-tml-row"><span>${KIND[k] || k}</span><div class="mcc-tml-trk">${grid}${band}${inner}</div></div>`;
      const callRow = segs.filter((s) => s.k === "call" || s.k === "mark").map(bar).join("") + pins(segs);
      const rest = ["ok", "over", "brk", "skip"].filter((k) => segs.some((s) => s.k === k));
      const first = Math.min(...segs.map((s) => s.a)), lastT = Math.max(...segs.map((s) => s.b));
      body = `<p class="mcc-note">${esc(r.label)}：${hm(first)} 〜 ${hm(lastT)}・<b>${r.calls.length}本</b>・続けてかけていた時間 <b>${hmLen(sess.reduce((a, s) => a + s.b - s.a, 0))}</b>・かける→記録 ${hmLen(sum(segs, "call"))}・間隔 ${hmLen(sum(segs, "ok") + sum(segs, "over"))}（うち ${mmss(GAP)} 超え ${segs.filter((s) => s.k === "over").length}回）・休憩 ${hmLen(sum(segs, "brk"))}</p>`
        + line("call", callRow) + rest.map((k) => line(k, segs.filter((s) => s.k === k).map(bar).join(""))).join("");
    }
    box.innerHTML = head(`${pie()}<div class="mcc-tml">${body}${axis}</div>
      <p class="mcc-note" style="margin-top:8px"><span class="mcc-tml-key"><i class="tml-call"></i>かける→記録</span><span class="mcc-tml-key"><i class="tml-ok"></i>間隔 ${mmss(GAP)} 以内</span><span class="mcc-tml-key"><i class="tml-over"></i>間隔 ${mmss(GAP)} 超え</span>${S.admin && !RP.tlWho ? "" : `<span class="mcc-tml-key"><i class="tml-brk"></i>休憩</span><span class="mcc-tml-key"><i class="tml-sess"></i>続けてかけていたまとまり</span>`}<span class="mcc-tml-key"><i class="tml-skip"></i>飛ばした</span><span class="mcc-tml-key"><b class="tml-pin">▼</b>担当者と話せた</span><span class="mcc-tml-key"><b class="tml-pin apo">★</b>アポ</span></p>`);
    bind();
    const who = $("mccTlWho"); if (who) who.innerHTML = whoSel;
    const sel = $("mccTlSel"); if (sel) sel.addEventListener("change", () => { RP.tlWho = sel.value; drawTimeline(); });
    box.querySelectorAll("[data-tlw]").forEach((b) => b.addEventListener("click", () => { RP.tlWho = b.dataset.tlw; drawTimeline(); }));
  }
  async function listDialog(l) {
    let reps = []; try { reps = (await api("/api/mochica/reps")).items || []; } catch {}
    const sel = new Set((l && l.members) || []);
    const w = dialog(l ? `「${l.name}」のメンバー` : "新しいリスト", l ? "かけられる人を選びます。だれも選ばないと MOCHICA のメンバー全員です。" : "名前を付けて、かけられる人を選びます。リードはあとで Bales・CSV・DOC から足します。", l ? "保存する" : "作る", async (w) => {
      const name = w.querySelector("#mccLName") ? w.querySelector("#mccLName").value.trim() : l.name;
      const members = [...w.querySelectorAll("[data-m][aria-pressed=true]")].map((b) => b.dataset.m);
      if (!name) throw new Error("リストの名前を入れてください");
      if (l) await api(`/api/mccall/lists/${l.id}`, { method: "PATCH", body: JSON.stringify({ members }) }); else await post("/api/mccall/lists", { name, members, product: w.querySelector("#mccLProd").value });
      drawLists();
    }, `${l ? "" : `<label class="mcc-field" style="margin-top:12px">リストの名前<input id="mccLName" autocomplete="off" /></label>
      <label class="mcc-field" style="margin-top:8px">商材<select class="mcc-sel" id="mccLProd" style="max-width:none"><option value="mochica">MOCHICA</option><option value="careermixer">キャリアミキサー（キャリミキ）</option></select></label>`}
      <div class="mcc-field" style="margin-top:12px">メンバー（MOCHICA の人が先に並びます）<div class="mcc-members">${reps.map((r) => `<button class="mcc-chip" data-m="${esc(r.email)}" aria-pressed="${sel.has(r.email)}">${esc(r.name)}${r.intern ? "（インターン）" : r.mochica ? "" : "（MOCHICA 以外）"}</button>`).join("")}</div></div>`);
    w.querySelectorAll("[data-m]").forEach((b) => b.addEventListener("click", () => b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") === "true" ? "false" : "true")));
  }
  function importDone(text, r) {
    if (!r.dup && !r.nokey) { toast(text); return; }
    const noKey = r.nokey ? `${r.dup ? "また、" : ""}会社名が無い、または電話番号・メール・Web ページ・法人番号がどれも無い ${r.nokey}件は、重複かどうか判定できないまま入れました（「情報を直す」で足すと判定されます）。` : "";
    dialog("取り込みました", `${text}。${r.dup ? `リードの重複は作らない決まりなので、会社名が同じで、電話番号・メールアドレス・Web ページ・法人番号のどれかも同じ MOCHICA のリード（終わったもの・閉じたリストも含む）がある ${r.dup}件は入れていません。` : ""}${noKey}`, "閉じる", () => {},
      r.examples && r.examples.length ? `<p class="mcc-note" style="margin-top:8px">例：</p><ul class="mcc-note">${r.examples.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");
  }
  async function balesDialog(listId) {
    let bl = []; try { bl = ((await api("/api/mochica/bales/lists")).items || []).filter((x) => x.status !== "running"); } catch {}
    dialog("Bales のリストから足す", "ホットな順に足します。ほかの開いている MOCHICA のリストに入っているリードと、アプローチ禁止の会社は足しません。", "足す", async (w) => {
      const r = await post(`/api/mccall/lists/${listId}/from-bales`, { listKey: w.querySelector("#mccBl").value, hot: w.querySelector("#mccBh").value, limit: w.querySelector("#mccBn").value });
      importDone(`${r.added}件 足しました${r.banned ? `・アプローチ禁止 ${r.banned}件は外しました` : ""}${r.bad ? `・会社名も電話番号も無い ${r.bad}件は読めませんでした` : ""}`, r); drawLists();
    }, bl.length ? `<label class="mcc-field" style="margin-top:12px">Bales のリスト<select class="mcc-sel" id="mccBl" style="max-width:none">${bl.map((x) => `<option value="${esc(x.list_key)}">${esc(x.name || x.list_key)}（${Number(x.count || 0).toLocaleString()}件）</option>`).join("")}</select></label>
      <label class="mcc-field" style="margin-top:8px">どれを足すか<select class="mcc-sel" id="mccBh" style="max-width:none"><option value="">すべて（ホットな順）</option><option value="warm+">ウォーム以上だけ</option><option value="hot">ホットだけ</option></select></label>
      <label class="mcc-field" style="margin-top:8px">件数（最大 5000）<input id="mccBn" type="number" min="1" max="5000" value="300" /></label>`
      : '<p class="mcc-note" style="margin-top:12px">Bales のリストがまだありません。「リスト（Bales Cloud）」で取り込んでください。</p>');
  }
  // CSV から足す（2026-11-18、2026-11-19 福井さん：形式がそろっていない CSV も自動で整えて取り込む）。
  // 列は「見出しの名前」→「中身の形（電話番号らしい・リードIDらしい…）」の順で見分ける。
  // どの列を何として読むか・どう整えるかは取り込む前の画面で変えられ、変えた対応はこのパソコンに覚えて次から自動で当てる。
  const CSV_FIELDS = [
    { k: "company", label: "会社名", re: /^(会社名|企業名|社名|法人名|会社|取引先名|取引先|顧客名|company|companyname|account|accountname)$/i,
      loose: /会社|企業|社名|法人|取引先|顧客|店舗|施設|company|account/i, fmts: [["corp", "（株）㈱ などを「株式会社」にそろえる"], ["raw", "そのまま"]] },
    { k: "phone", label: "電話番号", re: /^(電話番号|電話|代表電話|代表番号|tel|phone|電話番号1|companytel1|phonenumber|連絡先)$/i,
      loose: /電話|tel|phone/i, fmts: [["digits", "数字だけにする（消えた先頭の 0 も補う）"], ["half", "半角にするだけ（ハイフンは残す）"]] },
    { k: "person", label: "担当者名", re: /^(担当者名|担当者|氏名|名前|person|name|contact|targetname|取引先責任者|責任者)$/i,
      loose: /担当|氏名|名前|責任者|contact/i, fmts: [["space", "空白をそろえる"], ["raw", "そのまま"]] },
    { k: "sfLeadId", label: "リードID", re: /^(リードid|sfリードid|salesforceid|leadid|sfid|id)$/i,
      loose: /リードid|leadid/i, fmts: [["raw", "そのまま"]] },
  ];
  // 中身の形で見分けるための目印（見出しが無い・名前が違う CSV のため）
  const CSV_LOOKS = {
    phone: (v) => /^[\d\-‐ー－()（）+\s]+$/.test(v) && /^\d{9,11}$/.test(v.normalize("NFKC").replace(/\D/g, "").replace(/^81/, "0")),
    sfLeadId: (v) => /^00Q[0-9A-Za-z]{12,15}$/.test(v),
    company: (v) => /株式会社|有限会社|合同会社|合資会社|\(株\)|（株）|㈱|\(有\)|（有）|㈲|法人|組合|協会/.test(v),
  };
  const CSV_STORE = "mccCsvMap";
  const csvNorm = (h) => String(h || "").normalize("NFKC").replace(/[\s_\-()（）・]/g, "").toLowerCase();
  function csvMem() { try { return JSON.parse(localStorage.getItem(CSV_STORE) || "{}") || {}; } catch { return {}; } }
  function csvMemSave(m) { try { localStorage.setItem(CSV_STORE, JSON.stringify(m)); } catch {} }
  // 値の整え方。ここを変えれば整え方の種類を増やせる
  const CSV_FMT = {
    raw: (v) => v.trim(),
    half: (v) => v.normalize("NFKC").trim(),
    space: (v) => v.normalize("NFKC").replace(/\s+/g, " ").trim(),
    corp: (v) => v.normalize("NFKC").replace(/\s+/g, " ").trim()
      .replace(/\(株\)/g, "株式会社").replace(/\(有\)/g, "有限会社").replace(/\(合\)/g, "合同会社").replace(/\(社\)/g, "社団法人").replace(/\(財\)/g, "財団法人"),
    digits: (v) => {
      let d = v.normalize("NFKC").replace(/\D/g, "");
      if (/^81\d{9,10}$/.test(d)) d = "0" + d.slice(2);   // +81 で始まる国際表記
      if (/^[1-9]\d{8,9}$/.test(d)) d = "0" + d;          // Excel で先頭の 0 が消えたもの
      return d;
    },
  };
  function parseCsv(text) {
    const sep = (text.split(/\r?\n/, 1)[0] || "").includes("\t") ? "\t" : ",";
    const rows = []; let row = [], cell = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
      if (ch === '"') q = true;
      else if (ch === sep) { row.push(cell); cell = ""; }
      else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
      else cell += ch;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some(Boolean));
  }
  async function readCsvFile(file) {
    const buf = await file.arrayBuffer();
    // UTF-8 として正しく読めなければ Shift_JIS（Excel の既定）で読み直す
    try { return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^﻿/, ""); }
    catch { try { return new TextDecoder("shift_jis").decode(buf); } catch { return new TextDecoder().decode(buf); } }
  }
  // 自動の見当：見出しの名前（覚えた名前 → 決まった名前）→ 中身の形
  function csvGuess(table) {
    const mem = csvMem(); const alias = mem.alias || {};
    const head = table[0].map(csvNorm);
    const map = {}; const used = new Set();
    for (const f of CSV_FIELDS) {
      const mine = (alias[f.k] || []);
      let i = head.findIndex((h, j) => !used.has(j) && h && mine.includes(h));
      if (i < 0) i = head.findIndex((h, j) => !used.has(j) && f.re.test(h));
      if (i >= 0) { map[f.k] = i; used.add(i); }
    }
    // 1行目そのものが電話番号・リードID・会社名に見えるなら、見出しの無い CSV とみなす（見出しで当てた分は捨てる）
    const hasHead = !table[0].some((c) => CSV_LOOKS.phone(c) || CSV_LOOKS.sfLeadId(c) || CSV_LOOKS.company(c));
    if (!hasHead) { for (const k of Object.keys(map)) delete map[k]; used.clear(); }
    // 名前が完全には一致しないとき（「顧客名称」「ご担当者」など）は、名前の一部で当てる。メール・FAX の列は電話や担当者に当てない
    for (const f of CSV_FIELDS) {
      if (!hasHead || map[f.k] != null) continue;
      const i = head.findIndex((h, j) => !used.has(j) && h && f.loose.test(h) && !/mail|メール|fax|ファックス|かな|カナ|ふりがな|フリガナ|部署|役職/i.test(h));
      if (i >= 0) { map[f.k] = i; used.add(i); }
    }
    const sample = (hasHead ? table.slice(1) : table).slice(0, 50);
    for (const k of ["sfLeadId", "phone", "company"]) {
      if (map[k] != null) continue;
      let best = -1, bestR = 0;
      for (let j = 0; j < table[0].length; j++) {
        if (used.has(j)) continue;
        const vals = sample.map((r) => r[j] || "").filter(Boolean); if (!vals.length) continue;
        const r = vals.filter(CSV_LOOKS[k]).length / vals.length;
        if (r > bestR) { bestR = r; best = j; }
      }
      if (best >= 0 && bestR >= 0.6) { map[k] = best; used.add(best); }
    }
    // 見出しが無く、会社名も形で見分けられないときは kincall と同じ「会社名・担当者名・電話番号」の順とみなす
    if (!hasHead && map.company == null && !used.has(0)) { map.company = 0; used.add(0); }
    if (!hasHead && map.person == null && !used.has(1) && table[0].length > 1) map.person = 1;
    const fmt = {}; for (const f of CSV_FIELDS) fmt[f.k] = (mem.fmt && f.fmts.some(([v]) => v === mem.fmt[f.k])) ? mem.fmt[f.k] : f.fmts[0][0];
    return { map, hasHead, fmt };
  }
  function csvToLeads(table, st) {
    const body = st.hasHead ? table.slice(1) : table;
    const used = new Set(Object.values(st.map).filter((i) => i != null));
    const get = (r, k) => st.map[k] != null ? CSV_FMT[st.fmt[k]](String(r[st.map[k]] || "")) : "";
    return body.map((r) => {
      const extra = {}; if (st.hasHead) table[0].forEach((h, i) => { if (!used.has(i) && h && r[i]) extra[h] = r[i]; });
      return { company: get(r, "company"), phone: get(r, "phone"), person: get(r, "person"), sfLeadId: get(r, "sfLeadId"), extra };
    }).filter((x) => x.company || x.phone);
  }
  // 取り込んだときの対応を覚える：見出しの名前をその項目の呼び名として足し、整え方も次の既定にする
  function csvRemember(table, st) {
    const mem = csvMem(); mem.alias = mem.alias || {}; mem.fmt = { ...st.fmt };
    if (st.hasHead) for (const f of CSV_FIELDS) {
      const i = st.map[f.k]; if (i == null) continue;
      const h = csvNorm(table[0][i]); if (!h || f.re.test(h)) continue;   // 決まった名前は覚えなくても当たる
      for (const k of Object.keys(mem.alias)) mem.alias[k] = mem.alias[k].filter((x) => x !== h);
      mem.alias[f.k] = [...(mem.alias[f.k] || []), h].slice(-30);
    }
    csvMemSave(mem);
  }
  function csvDialog(listId) {
    let table = null, st = null;
    const w = dialog("CSV から足す", "1行1社。列の並びや見出しの名前、電話番号の書き方がそろっていなくても、自動で見分けて整えます。読み方は下で変えられ、変えた対応はこのパソコンが覚えて次から自動で当てます。使わない列は詳細に残ります。ほかの開いている MOCHICA のリストにある番号と、アプローチ禁止の会社は足しません。", "足す", async () => {
      if (!table || !st) throw new Error("CSV ファイルを選んでください");
      if (st.map.company == null && st.map.phone == null) throw new Error("「会社名」か「電話番号」に使う列を選んでください");
      const leads = csvToLeads(table, st);
      if (!leads.length) throw new Error("読める行がありません（会社名も電話番号も空です）");
      if (leads.length > 5000) throw new Error(`一度に足せるのは 5000件までです（${leads.length}件あります）。分けて読み込んでください`);
      const r = await post(`/api/mccall/lists/${listId}/from-csv`, { rows: leads });
      csvRemember(table, st);
      importDone(`${r.added}件 足しました${r.banned ? `・アプローチ禁止 ${r.banned}件は外しました` : ""}${r.bad ? `・会社名も電話番号も無い ${r.bad}件は読めませんでした` : ""}${r.nolead ? `。うち ${r.nolead}件は SF のリードIDが無いため、架電結果は SF に書かれません` : ""}${r.sfPhone ? `。電話番号の無い行のうち ${r.sfPhone}件は SF から番号を補いました` : ""}${r.nophone ? `。${r.nophone}件は電話番号が見つからないまま入れました（架電画面の「直す」で入れてください）` : ""}${r.sfError ? `。SF に届かず電話番号を補えませんでした（${r.sfError}）` : ""}`, r);
      drawLists();
    }, `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:12px"><button type="button" class="mcc-btn" id="mccCsvTpl"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#1d9e75" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 20h14"/></svg>テンプレート（CSV）をダウンロード</button>
        <span class="mcc-note" style="margin:0">「会社名」か「電話番号」のどちらかは必須。ほかの列は空でかまいません</span></div>
      <label class="mcc-field" style="margin-top:12px">CSV ファイル<input type="file" id="mccCsvF" accept=".csv,.tsv,.txt,text/csv" /></label><div id="mccCsvM"></div><p class="mcc-note" id="mccCsvP" style="margin-top:6px"></p>`);
    // テンプレート：見出しだけの CSV（2026-11-30 福井さん「取り込み CSV のテンプレートを作って」）
    //   見本の行を入れると、消し忘れたまま架空の会社が取り込まれるので、見出しだけにする。
    //   見出しは、取り込みでそのまま当たる名前（CSV_FIELDS の re）と、割り振りの条件で読む名前（server/mcseg.js の segOf）にそろえる。
    //   Excel で開いても文字化けしないよう、先頭に BOM を付けた UTF-8 にする（読むときは BOM を外している）
    w.querySelector("#mccCsvTpl").addEventListener("click", () => {
      const head = ["会社名", "電話番号", "担当者名", "リードID", "リードソース", "業種", "住所", "ステージ", "検討開始時期", "更新月", "利用中ATS", "課題感", "従業員数", "役職", "メールアドレス", "Webサイト"];
      const url = URL.createObjectURL(new Blob(["﻿" + head.join(",") + "\r\n"], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a"); a.href = url; a.download = "MOCHICALL取り込みテンプレート.csv";
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    const box = w.querySelector("#mccCsvM"), p = w.querySelector("#mccCsvP");
    const colName = (i) => st.hasHead ? (table[0][i] || `${i + 1}列目`) : `${i + 1}列目`;
    const firstVal = (i) => { const r = (st.hasHead ? table[1] : table[0]) || []; return r[i] || ""; };
    function preview() {
      const leads = csvToLeads(table, st);
      const miss = st.map.phone == null ? "。電話番号の列が選ばれていません" : "";
      const ex = leads.slice(0, 3);
      p.innerHTML = `${leads.length}件 読めます${esc(miss)}${ex.length ? `<table class="mcc-tbl" style="margin-top:6px"><thead><tr>${CSV_FIELDS.map((f) => `<th>${esc(f.label)}</th>`).join("")}</tr></thead><tbody>${ex.map((x) => `<tr>${CSV_FIELDS.map((f) => `<td>${esc(x[f.k] || "")}</td>`).join("")}</tr>`).join("")}</tbody></table>` : ""}`;
    }
    function draw() {
      const n = Math.max(...table.slice(0, 20).map((r) => r.length));
      box.innerHTML = `<div class="mcc-field" style="margin-top:10px">読み方（取り込み元の列 → 取り込み先の項目・整え方）</div>
        <label class="mcc-note" style="display:flex;gap:6px;align-items:center;margin:4px 0"><input type="checkbox" id="mccCsvH" ${st.hasHead ? "checked" : ""} />1行目は見出し</label>
        <table class="mcc-tbl"><thead><tr><th>取り込み先</th><th>取り込み元の列</th><th>整え方</th></tr></thead><tbody>
        ${CSV_FIELDS.map((f) => `<tr><td>${esc(f.label)}</td>
          <td><select class="mcc-sel" data-cm="${f.k}" style="max-width:none"><option value="">（使わない）</option>${Array.from({ length: n }, (_, i) => `<option value="${i}" ${st.map[f.k] === i ? "selected" : ""}>${esc(colName(i))}${firstVal(i) ? `（例：${esc(String(firstVal(i)).slice(0, 20))}）` : ""}</option>`).join("")}</select></td>
          <td>${f.fmts.length > 1 ? `<select class="mcc-sel" data-cf="${f.k}" style="max-width:none">${f.fmts.map(([v, l]) => `<option value="${v}" ${st.fmt[f.k] === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>` : `<span class="mcc-note">${esc(f.fmts[0][1])}</span>`}</td></tr>`).join("")}
        </tbody></table>
        <button type="button" class="mcc-btn" id="mccCsvReset" style="margin-top:6px">覚えた読み方を消す</button>`;
      box.querySelector("#mccCsvH").addEventListener("change", (e) => { st.hasHead = e.target.checked; draw(); });
      box.querySelectorAll("[data-cm]").forEach((s) => s.addEventListener("change", () => {
        const k = s.dataset.cm, v = s.value === "" ? null : +s.value;
        // 同じ列を2つの項目に当てないよう、ほかの項目から外す
        if (v != null) for (const kk of Object.keys(st.map)) if (kk !== k && st.map[kk] === v) delete st.map[kk];
        if (v == null) delete st.map[k]; else st.map[k] = v;
        draw();
      }));
      box.querySelectorAll("[data-cf]").forEach((s) => s.addEventListener("change", () => { st.fmt[s.dataset.cf] = s.value; preview(); }));
      box.querySelector("#mccCsvReset").addEventListener("click", () => { csvMemSave({}); st = csvGuess(table); draw(); toast("覚えた読み方を消しました"); });
      preview();
    }
    w.querySelector("#mccCsvF").addEventListener("change", async (e) => {
      const f = e.target.files[0]; table = null; st = null; box.innerHTML = ""; p.textContent = ""; if (!f) return;
      try {
        table = parseCsv(await readCsvFile(f));
        if (!table.length) { table = null; p.textContent = "中身が空です"; return; }
        st = csvGuess(table); draw();
      } catch (err) { p.textContent = `読めませんでした：${err.message}`; }
    });
  }
  async function docDialog(listId) {
    let dl = []; try { dl = (await api("/api/mccall/doc/lists")).items || []; } catch (e) { toast(e.message); return; }
    dialog("DOC のリストから持ってくる（部署をまたぐ）", "DOC の kincall のリストのリード（まだ終わっていないもの）を、このリストに写します。DOC 側のリストは変えません。持ってきたことは「部署をまたいだ記録」に、だれが・いつ・なぜ と一緒に残ります。", "持ってくる", async (w) => {
      const reason = w.querySelector("#mccDr").value.trim(); if (!reason) throw new Error("部署をまたぐ理由を入れてください");
      const r = await post(`/api/mccall/lists/${listId}/from-doc`, { docListId: w.querySelector("#mccDl").value, reason });
      importDone(`DOC から ${r.added}件 持ってきました${r.banned ? `（アプローチ禁止 ${r.banned}件は外しました）` : ""}`, r); drawLists();
    }, `<label class="mcc-field" style="margin-top:12px">DOC のリスト<select class="mcc-sel" id="mccDl" style="max-width:none">${dl.map((x) => `<option value="${x.id}">${esc(x.name)}（残り ${x.open}件）</option>`).join("")}</select></label>
      <label class="mcc-field" style="margin-top:8px">理由（必須）<textarea id="mccDr" placeholder="例：DOC で失注した企業に MOCHICA を提案するため"></textarea></label>`);
  }
  // リードの割り振り・他のリストへ移す（2026-11-17 福井さん。kincall で多く使われていた2つを MOCHICA にも）
  // 選んだものだけが対象。割り振りだけは、選ばなければリストの残り全部を分ける（kincall の「複数人に分ける」と同じ使い方）。
  // back：戻る先（リード管理から開いたときはリード管理へ戻す。中で配り直したあとも同じ戻り先を使う）
  async function drawLeads(l, back) {
    if (!l) return;
    if (back) S.ldBack = back;
    const goBack = S.ldBack || drawLists;
    const box = $("mccAdmin"); box.innerHTML = `<div class="mcc-card">読み込んでいます…</div>`;
    let j, reps = [];
    try { [j, reps] = await Promise.all([api(`/api/mccall/lists/${l.id}/leads`), api("/api/mochica/reps").then((r) => r.items || []).catch(() => [])]); }
    catch (e) { box.innerHTML = `<div class="mcc-card">読めませんでした：${esc(e.message)}</div>`; return; }
    // 配れる人＝このリストのメンバー（決まっていなければ MOCHICA の人）。それ以外に配ると、その人の「かける」にリストが出ない
    const mem = (l.members || []).map((x) => String(x).toLowerCase());
    const who = mem.length ? reps.filter((r) => mem.includes(String(r.email).toLowerCase())) : reps.filter((r) => r.mochica);
    const others = S.lists.filter((x) => x.id !== l.id);
    const sel = new Set();
    box.innerHTML = `<div class="mcc-card">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><button class="mcc-btn" id="mccLdBack">${ICO.back}${S.ldBack ? "リード管理へ" : "リストの一覧へ"}</button><h2 style="margin:0">「${esc(l.name)}」のリード</h2><span class="mcc-note" style="margin:0">残り ${j.total}件${j.total > j.items.length ? `（上から ${j.items.length}件を表示）` : ""}</span></div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:12px 0"><span class="mcc-note" id="mccLdN" style="margin:0">選んでいません（割り振りは残り全部が対象）</span>
          <button class="mcc-btn primary" id="mccLdAssign">複数人に分ける</button><button class="mcc-btn primary" id="mccLdSeg">条件で割り振る</button><button class="mcc-btn" id="mccLdMove" ${others.length ? "" : 'disabled title="ほかに開いているリストがありません"'}>選んだリードを他のリストへ移す</button></div>
        ${j.items.length ? `<table class="mcc-tbl"><thead><tr><th><input type="checkbox" id="mccLdAll" aria-label="全部選ぶ" /></th><th>会社</th><th>担当者</th><th>温度</th><th class="num">回数</th><th>前回</th><th>割り振り</th></tr></thead><tbody>
          ${j.items.map((r) => `<tr><td><input type="checkbox" data-ld="${r.id}" aria-label="${esc(r.company || "")}を選ぶ" /></td><td>${esc(r.company || "")}</td><td>${esc(r.person || "")}</td><td>${hotBadge(r.hot)}</td><td class="num">${r.attempts || 0}</td><td>${esc(r.outcome || "")}</td><td>${esc(r.assigned || "")}</td></tr>`).join("")}</tbody></table>` : '<p class="mcc-note">終わっていないリードがありません。</p>'}</div>`;
    const cnt = () => { $("mccLdN").textContent = sel.size ? `${sel.size}件 選んでいます` : "選んでいません（割り振りは残り全部が対象）"; };
    box.querySelectorAll("[data-ld]").forEach((c) => c.addEventListener("change", () => { c.checked ? sel.add(+c.dataset.ld) : sel.delete(+c.dataset.ld); cnt(); }));
    const all = $("mccLdAll"); if (all) all.addEventListener("change", () => { box.querySelectorAll("[data-ld]").forEach((c) => { c.checked = all.checked; all.checked ? sel.add(+c.dataset.ld) : sel.delete(+c.dataset.ld); }); cnt(); });
    $("mccLdBack").addEventListener("click", () => goBack());
    $("mccLdAssign").addEventListener("click", () => {
      const n = sel.size || j.total;
      const w = dialog("複数人に分ける", `${sel.size ? "選んだ" : "残り全部の"} ${n}件を、選んだ人で均等に分けます（ホットなリードが偏らないよう交互に配ります）。だれも選ばずに進むと、割り振りを外して全員がかけられる状態に戻します。`, "分ける", async (w) => {
        const members = [...w.querySelectorAll("[data-m][aria-pressed=true]")].map((b) => b.dataset.m);
        const r = await post(`/api/mccall/lists/${l.id}/assign`, { members, leadIds: [...sel] });
        toast(r.per && r.per.length ? `${r.assigned}件を分けました：${r.per.map((p) => `${p.name} ${p.n}件`).join("・")}` : `${r.cleared}件の割り振りを外しました`);
        drawLeads(l);
      }, who.length ? `<div class="mcc-field" style="margin-top:12px">分ける人<div class="mcc-members">${who.map((r) => `<button class="mcc-chip" data-m="${esc(r.email)}" aria-pressed="false">${esc(r.name)}${r.intern ? "（インターン）" : ""}</button>`).join("")}</div></div>`
        : '<p class="mcc-note" style="margin-top:12px">配れる人がいません。先に「メンバー」でこのリストのメンバーを選んでください。</p>');
      w.querySelectorAll("[data-m]").forEach((b) => b.addEventListener("click", () => b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") === "true" ? "false" : "true")));
    });
    $("mccLdSeg").addEventListener("click", () => segAssign(l, who));
    $("mccLdMove").addEventListener("click", () => {
      if (!sel.size) { toast("移すリードを、左のチェックで選んでください"); return; }
      dialog("選んだリードを他のリストへ移す", `${sel.size}件を移します。移したリードの割り振りは外れます（移し先のメンバーがかけます）。これまでの架電の記録は消えません。移し先に同じリードがあるものは移しません。`, "移す", async (w) => {
        const r = await post(`/api/mccall/lists/${l.id}/move`, { toListId: w.querySelector("#mccLdTo").value, leadIds: [...sel] });
        toast(`${r.moved}件 移しました${r.skipped ? `（移し先に同じリードがある ${r.skipped}件は移していません）` : ""}`);
        await loadLists(); drawLeads(S.lists.find((x) => x.id === l.id) || l);
      }, `<label class="mcc-field" style="margin-top:12px">移し先のリスト<select class="mcc-sel" id="mccLdTo" style="max-width:none">${others.map((x) => `<option value="${x.id}">${esc(x.name)}（残り ${x.open}件）</option>`).join("")}</select></label>`);
    });
  }
  // 条件の選び方（2026-11-19 福井さん「SHOBO のリスト管理を kinbot 準拠で」）。「条件で割り振る」と「SHOBO から足す」で同じものを使う。
  //   2026-11-20 福井さん：ASUMO /teleapo の絞り込み条件にそろえた（キーワード・すべて／どれか・架電回数と採用人数の範囲・隠す・並べ替え・CSV）。
  //   選ぶたびにその場で数え直す。同じ項目の中は「どれか」、項目どうしは「すべて」（切り替えで「どれか」）に当てはまるもの。
  //   選んだ条件はこの端末に残す（開き直しても同じ条件から始められるように。「クリア」で既定に戻す）
  //   o.url：数える API、o.body()：数えるときに一緒に送るもの、o.after(s)：数え終わったあとの処理（試算など）
  const SEG_KEY = "shobo_seg_filters";
  const SEG_ORDER = ["origin", "list", "source", "stage", "gyokai", "category", "gyoshu", "roles", "pref", "city", "owner", "research", "phone", "competitor", "due", "followup",
    "hireSource", "lastResult", "decline", "last", "hot", "conds", "segments", "pains", "budget", "renewal", "lost", "mql"];
  const SEG_SCALAR = ["q", "mode", "callsMin", "callsMax", "hireMin", "hireMax", "hideDnc", "hideTouched", "hideSfTouched", "sort", "dir"];
  function segPicker(w, o) {
    let saved = {}; try { saved = JSON.parse(localStorage.getItem(SEG_KEY) || "{}") || {}; } catch {}
    const f = { conds: [] };
    for (const k of [...SEG_ORDER, ...SEG_SCALAR]) if (saved[k] != null) f[k] = saved[k];
    if (!Array.isArray(f.conds)) f.conds = [];
    let seq = 0, timer = 0, last = null;
    const openSet = new Set(["origin", "source"]);   // 開いている項目は、数え直したあとも開いたままにする
    const save = () => { try { localStorage.setItem(SEG_KEY, JSON.stringify(f)); } catch {} };
    const ctl = w.querySelector("#mcsCtl");
    const num = (id, ph) => `<input type="number" id="${id}" min="0" max="99999" placeholder="${ph}" style="width:64px" />`;
    ctl.innerHTML = `
      <input class="mcc-sel" id="mcsQ" style="max-width:none;width:100%" autocomplete="off" placeholder="会社名・担当者・電話・業種・所在地・企業調査・架電メモで探す" />
      <div style="display:flex;gap:10px 14px;align-items:center;flex-wrap:wrap;margin-top:8px">
        <label class="mcc-note" style="margin:0">項目どうしは <select class="mcc-sel" id="mcsMode" style="height:30px"><option value="all">すべてに当てはまる</option><option value="any">どれかに当てはまる</option></select></label>
        <label class="mcc-note" style="margin:0">架電回数 ${num("mcsCMin", "下限")} 〜 ${num("mcsCMax", "上限")} 回</label>
        <label class="mcc-note" style="margin:0">採用人数 ${num("mcsHMin", "下限")} 〜 ${num("mcsHMax", "上限")} 名</label>
        <span class="mcc-chips" id="mcsHPre">${[["〜5名", "", 5], ["6名以上", 6, ""], ["11名以上", 11, ""], ["31名以上", 31, ""]].map(([t, a, b]) => `<button type="button" class="mcc-chip" data-hmin="${a}" data-hmax="${b}" style="height:26px">${t}</button>`).join("")}</span>
      </div>
      <div style="display:flex;gap:6px 14px;align-items:center;flex-wrap:wrap;margin-top:8px">
        <label class="mcc-note" style="margin:0"><input type="checkbox" id="mcsDnc" /> アプローチ禁止を隠す</label>
        <label class="mcc-note" style="margin:0"><input type="checkbox" id="mcsTouched" /> 接触履歴ありを隠す</label>
        <label class="mcc-note" style="margin:0"><input type="checkbox" id="mcsSf" /> 直近14日に SF で他の人が接触した会社を隠す</label>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px">
        <label class="mcc-note" style="margin:0">並べ替え <select class="mcc-sel" id="mcsSort" style="height:30px"><option value="default">既定（追いかけの超過 → ホット → 最後にかけた日が古い順）</option></select></label>
        <button type="button" class="mcc-btn" id="mcsDir" style="height:30px" title="昇順・降順を切り替える"></button>
        <button type="button" class="mcc-btn" id="mcsCsv" style="height:30px" title="いまの条件と並び順のまま、合うリードを CSV に書き出す">CSV</button>
        <button type="button" class="mcc-btn" id="mcsClr" style="height:30px" title="条件と並び順を既定に戻す">クリア</button>
      </div>
      <div class="mcc-chips" id="mcsAct" style="margin-top:8px"></div>`;
    const $c = (s) => ctl.querySelector(s);
    const NUMS = [["#mcsCMin", "callsMin"], ["#mcsCMax", "callsMax"], ["#mcsHMin", "hireMin"], ["#mcsHMax", "hireMax"]];
    const CHECKS = [["#mcsDnc", "hideDnc"], ["#mcsTouched", "hideTouched"], ["#mcsSf", "hideSfTouched"]];
    function fillCtl() {
      $c("#mcsQ").value = f.q || ""; $c("#mcsMode").value = f.mode === "any" ? "any" : "all";
      for (const [s, k] of NUMS) $c(s).value = f[k] ?? "";
      for (const [s, k] of CHECKS) $c(s).checked = !!f[k];
      $c("#mcsSort").value = f.sort || "default";
      const dflt = !f.sort || f.sort === "default"; $c("#mcsDir").disabled = dflt;
      $c("#mcsDir").textContent = dflt ? "順：既定" : f.dir === "desc" ? "降順" : f.dir === "asc" ? "昇順" : "順：おすすめ";
    }
    $c("#mcsQ").addEventListener("input", (e) => { f.q = e.target.value; later(); });
    $c("#mcsMode").addEventListener("change", (e) => { f.mode = e.target.value; later(); });
    for (const [s, k] of NUMS) $c(s).addEventListener("input", (e) => { f[k] = e.target.value === "" ? "" : Math.max(0, parseInt(e.target.value, 10) || 0); later(); });
    for (const [s, k] of CHECKS) $c(s).addEventListener("change", (e) => { f[k] = e.target.checked; later(); });
    $c("#mcsHPre").addEventListener("click", (e) => { const b = e.target.closest("[data-hmin]"); if (!b) return;
      f.hireMin = b.dataset.hmin === "" ? "" : +b.dataset.hmin; f.hireMax = b.dataset.hmax === "" ? "" : +b.dataset.hmax; fillCtl(); later(); });
    $c("#mcsSort").addEventListener("change", (e) => { f.sort = e.target.value; f.dir = ""; fillCtl(); later(); });
    $c("#mcsDir").addEventListener("click", () => { f.dir = f.dir === "asc" ? "desc" : "asc"; fillCtl(); later(); });
    $c("#mcsClr").addEventListener("click", () => { for (const k of Object.keys(f)) delete f[k]; f.conds = []; fillCtl(); later(); });
    $c("#mcsCsv").addEventListener("click", async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = "書き出しています…";
      try {
        const r = await post(o.url, { ...(o.body ? o.body() : {}), filters: f, csv: true });
        const head = ["会社名", "担当者", "電話", "架電回数", "次アクション期限", "最終架電", ...Object.values(r.labels)];
        const keys = Object.keys(r.labels);
        const cell = (v) => { const s = String(v ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
        const lines = [head, ...r.rows.map((x) => [x.company, x.person, x.phone, x.attempts, x.next_at ? tm(x.next_at) : "", x.last_ts ? tm(x.last_ts) : "", ...keys.map((k) => x[k])])].map((a) => a.map(cell).join(","));
        const url = URL.createObjectURL(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv" }));
        const a = document.createElement("a"); a.href = url; a.download = `SHOBO_条件に合うリード_${new Date().toISOString().slice(0, 10)}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
        toast(`${r.rows.length.toLocaleString()}件を書き出しました${r.rows.length >= 20000 ? "（2万件で打ち切りました。条件を絞ってください）" : ""}`);
      } catch (err) { toast(`書き出せませんでした：${err.message}`); }
      finally { b.disabled = false; b.textContent = "CSV"; }
    });
    // 選んでいる条件をチップで並べる（畳んだ項目の中で何を選んでいるか見えるように）。押すとその条件だけ外す
    function drawActive(s) {
      const items = [];
      const lbl = (k) => (k === "conds" ? "ホットの条件" : (s.dims[k] && s.dims[k].label) || k);
      for (const k of SEG_ORDER) for (const v of (Array.isArray(f[k]) ? f[k] : [])) {
        const it = k === "conds" ? (s.conds || []).find((c) => c.k === v) : ((s.dims[k] || {}).items || []).find((x) => x.v === v);
        items.push([`a:${k}:${v}`, `${lbl(k)}：${(it && it.label) || v}`]);
      }
      if (f.q) items.push(["s:q", `キーワード：${f.q}`]);
      const rng = (a, b, u) => `${a !== "" && a != null ? a : ""}〜${b !== "" && b != null ? b : ""}${u}`;
      if ((f.callsMin ?? "") !== "" || (f.callsMax ?? "") !== "") items.push(["r:calls", `架電回数：${rng(f.callsMin, f.callsMax, "回")}`]);
      if ((f.hireMin ?? "") !== "" || (f.hireMax ?? "") !== "") items.push(["r:hire", `採用人数：${rng(f.hireMin, f.hireMax, "名")}`]);
      if (f.hideDnc) items.push(["s:hideDnc", `アプローチ禁止を隠す${s.banned != null ? `（${s.banned}件）` : ""}`]);
      if (f.hideTouched) items.push(["s:hideTouched", "接触履歴ありを隠す"]);
      if (f.hideSfTouched) items.push(["s:hideSfTouched", "SF で他の人が接触した会社を隠す"]);
      $c("#mcsAct").innerHTML = items.length ? `<span class="mcc-note" style="margin:0;align-self:center">かけている条件 ${items.length}つ${f.mode === "any" ? "（どれかに当てはまる）" : ""}</span>` +
        items.map(([id, t]) => `<button type="button" class="mcc-chip" aria-pressed="true" data-off="${esc(id)}" style="height:26px" title="この条件を外す">${esc(t)} ×</button>`).join("") : "";
      $c("#mcsAct").querySelectorAll("[data-off]").forEach((b) => b.addEventListener("click", () => {
        const [t, k, ...rest] = b.dataset.off.split(":"); const v = rest.join(":");
        if (t === "a") { f[k] = (f[k] || []).filter((x) => x !== v); if (k === "pref") dropCities(); }
        else if (t === "r") { f[`${k}Min`] = ""; f[`${k}Max`] = ""; } else f[k] = k === "q" ? "" : false;
        fillCtl(); later();
      }));
    }
    // 都道府県を外したら、その県の市区町村の選択も外す
    const dropCities = () => { const ps = f.pref || []; f.city = (f.city || []).filter((c) => ps.some((p) => c.startsWith(p))); };
    async function refresh() {
      const my = ++seq; save();
      try {
        const s = await post(o.url, { ...(o.body ? o.body() : {}), filters: f });
        if (my !== seq || !w.isConnected) return;
        last = s;
        const sel = $c("#mcsSort"); if (s.sorts && sel.options.length <= 1) { sel.innerHTML = s.sorts.map((x) => `<option value="${esc(x.k)}">${esc(x.label)}</option>`).join(""); fillCtl(); }
        w.querySelector("#mcsSum").textContent = `条件に合うリード ${s.matched}件（まだ割り振っていない ${s.free}件）${s.prefByTel ? `　※都道府県のうち ${s.prefByTel}件は住所が無いため電話番号の市外局番から推し量っています` : ""}`;
        const chip = (k, v, n, on, label = v) => `<button class="mcc-chip" data-k="${k}" data-v="${esc(v)}" aria-pressed="${on}">${esc(label)} <small style="opacity:.75">${n}</small></button>`;
        const sec = (k, label, inner, cnt) => `<details data-sec="${k}" ${openSet.has(k) ? "open" : ""} style="border-top:1px solid var(--c-line);padding:8px 0"><summary style="cursor:pointer;font-weight:700;font-size:13px">${esc(label)}${cnt ? `<span class="mcc-badge" style="margin-left:6px">${cnt}つ選択</span>` : ""}</summary><div class="mcc-chips" style="margin-top:8px;max-height:180px;overflow:auto">${inner}</div></details>`;
        let html = "";
        for (const k of SEG_ORDER) {
          if (k === "conds") { html += sec("conds", "ホットの条件（そろっているもの）", s.conds.map((c) => chip("conds", c.k, c.n, f.conds.includes(c.k), c.label)).join(""), f.conds.length); continue; }
          const d = s.dims[k]; if (!d) continue; const sl = f[k] || [];
          if (d.needs && !(f[d.needs] || []).length) continue;   // 市区町村は、都道府県を選んだときだけ出す
          // 選んだのに件数が0になった値も、外せるように残す
          const items = [...d.items, ...sl.filter((v) => !d.items.some((x) => x.v === v)).map((v) => ({ v, n: 0 }))];
          html += sec(k, d.label, items.length ? items.map((x) => chip(k, x.v, x.n, sl.includes(x.v), x.label || x.v)).join("") : '<span class="mcc-note">ありません</span>', sl.length);
        }
        const box = w.querySelector("#mcsDims"); box.innerHTML = html;
        box.querySelectorAll("details").forEach((d) => d.addEventListener("toggle", () => { d.open ? openSet.add(d.dataset.sec) : openSet.delete(d.dataset.sec); }));
        box.querySelectorAll("[data-k]").forEach((b) => b.addEventListener("click", () => {
          const k = b.dataset.k, v = b.dataset.v; const a = f[k] || (f[k] = []);
          const i = a.indexOf(v); i >= 0 ? a.splice(i, 1) : a.push(v); b.setAttribute("aria-pressed", i >= 0 ? "false" : "true");
          if (k === "pref") { dropCities(); if (f.pref.length) openSet.add("city"); }
          later();
        }));
        drawActive(s);
        if (o.after) await o.after(s);
      } catch (e) { if (my === seq && w.isConnected) w.querySelector("#mcsSum").textContent = `数えられませんでした：${e.message}`; }
    }
    const later = () => { clearTimeout(timer); timer = setTimeout(refresh, 250); };
    fillCtl(); refresh();
    return { filters: f, later };
  }
  const SEG_HTML = `<div id="mcsCtl" style="margin-top:10px"></div><p class="mcc-note" id="mcsSum" style="font-weight:700;color:var(--c-deep);margin-top:8px">数えています…</p><div id="mcsDims"></div>`;

  // 条件で割り振る：絞ったリードを、選んだ人に 1人 N件ずつ（追いかけの超過 → ホット → 最後にかけた日が古い順に交互に）配る。
  //   まだ割り振っていないものだけを配るのが既定（今の担当を上書きしないため）。配る前に「だれに何件」を見せる
  function segAssign(l, who) {
    let pk = null;
    const chosen = () => [...w.querySelectorAll("[data-m][aria-pressed=true]")].map((b) => b.dataset.m);
    const body = (members, dryRun) => ({ filters: pk.filters, members, per: parseInt(w.querySelector("#mcsPer").value, 10) || 0, onlyFree: w.querySelector("#mcsFree").checked, dryRun });
    const w = dialog("条件で割り振る", "条件を選ぶと、合うリードの数がすぐに変わります。同じ項目の中は「どれか」、項目どうしは「すべて」に当てはまるものを配ります。追いかけの超過（予定の時刻を過ぎてまだかけていない会社）→ ホット → 最後にかけた日が古い順に、選んだ人へ交互に配ります。並べ替えを変えても、追いかけの超過は先に配ります。", "割り振る", async () => {
      const members = chosen(); if (!members.length) throw new Error("配る人を選んでください");
      const r = await post(`/api/mccall/lists/${l.id}/assign`, body(members, false));
      toast(`${r.assigned}件を割り振りました：${r.per.map((p) => `${p.name} ${p.n}件`).join("・")}`);
      drawLeads(l);
    }, `${SEG_HTML}
      <div class="mcc-field" style="margin-top:12px">配る人${who.length ? `<div class="mcc-members">${who.map((r) => `<button class="mcc-chip" data-m="${esc(r.email)}" aria-pressed="false">${esc(r.name)}${r.intern ? "（インターン）" : ""}</button>`).join("")}</div>` : '<p class="mcc-note">配れる人がいません。先に「メンバー」でこのリストのメンバーを選んでください。</p>'}</div>
      <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:12px"><label class="mcc-note" style="margin:0">1人あたり <input type="number" id="mcsPer" min="0" max="5000" placeholder="全部" style="width:80px" /> 件（空なら合うものを全部、均等に）</label>
        <label class="mcc-note" style="margin:0"><input type="checkbox" id="mcsFree" checked /> まだ割り振っていないものだけ</label></div>
      <p class="mcc-note" id="mcsPlan" style="margin-top:8px"></p>`);
    pk = segPicker(w, { url: `/api/mccall/lists/${l.id}/segments`, after: async () => {
      const pe = w.querySelector("#mcsPlan");
      if (!chosen().length) { pe.textContent = "配る人を選ぶと、だれに何件配るかがここに出ます。"; return; }
      const plan = await post(`/api/mccall/lists/${l.id}/assign`, body(chosen(), true));
      pe.textContent = plan.assigned ? `配る予定：${plan.per.map((p) => `${p.name} ${p.n}件`).join("・")}（合計 ${plan.assigned}件）` : "条件に合う、配れるリードがありません。";
    } });
    w.querySelectorAll("[data-m]").forEach((b) => b.addEventListener("click", () => { b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") === "true" ? "false" : "true"); pk.later(); }));
    w.querySelector("#mcsPer").addEventListener("input", pk.later); w.querySelector("#mcsFree").addEventListener("change", pk.later);
  }

  // ---- リードを足す（2026-11-19 福井さん「SF・BALES・SHOBO からリードを追加できる形式」） ----
  //   リストの行のボタンを1つにまとめ（画面の中央は10個前後まで＝ルール7）、ここで足し方を選ぶ
  function addDialog(listId) {
    const l = S.lists.find((x) => x.id === listId) || { id: listId, name: "" };
    const OPTS = [["type", "種類を選んで足す（SHOBO にあるリードから）", "BALES から移した保管のリストなどにあるリードを、取り込み元・リードソースごとの件数を見て選び、足す件数と担当まで決める（kincall の「ソースから配る」と同じ）"],
      ["sf", "SF から", "SF の MOCHICA のリード（コンバート前）を、ステータス・リードソース・失注の有無・最後の活動で絞って足す"],
      ["bales", "BALES から", "BALES のリスト（拡張機能で取り込んだもの）から足す。BALES は解約予定なので、移したリストは「SHOBO から」で使う"],
      ["shobo", "SHOBO から", "SHOBO のほかのリスト（BALES から移した保管のリストなど）から、条件に合うリードをこのリストへ移す"],
      ["csv", "CSV から", "CSV のファイルを読み込んで足す"], ["doc", "DOC から（部署をまたぐ）", "DOC の kincall のリストから写す。理由を残す"]];
    const w = dialog(`「${l.name}」にリードを足す`, "どこから足すかを選んでください。どこから足しても、MOCHICA 全体で同じ会社は1件だけです（電話・会社名・メールのどれかが同じなら入れません）。", "閉じる", () => {},
      `<div style="display:grid;gap:8px;margin-top:12px">${OPTS.map(([k, t, d]) => `<button class="mcc-btn" data-src="${k}" style="height:auto;padding:10px 12px;text-align:left;display:block"><b>${esc(t)}</b><br><small class="mcc-note" style="margin:0">${esc(d)}</small></button>`).join("")}</div>`);
    w.querySelectorAll("[data-src]").forEach((b) => b.addEventListener("click", () => {
      w.remove(); S.dlg = null;
      ({ type: (id) => giveDialog({ toList: id, pickTypes: true }), sf: sfDialog, bales: balesDialog, shobo: shoboDialog, csv: csvDialog, doc: docDialog })[b.dataset.src](listId);
    }));
  }
  // SF から足す：選んだ条件の件数を SF に聞いてから足す（SF は読むだけ）
  async function sfDialog(listId) {
    let o; try { o = await api("/api/mccall/sf/options"); } catch (e) { toast(`SF を読めませんでした：${e.message}`); return; }
    const f = { status: [], source: [] }; let timer = 0, seq = 0;
    const chips = (k, items) => `<div class="mcc-chips" style="margin-top:6px;max-height:150px;overflow:auto">${items.map((x) => `<button class="mcc-chip" data-k="${k}" data-v="${esc(x.v)}" aria-pressed="false">${esc(x.v)} <small style="opacity:.75">${x.n}</small></button>`).join("")}</div>`;
    const body = () => ({ filters: { ...f, lostOnly: w.querySelector("#mcfLost").checked, idleDays: parseInt(w.querySelector("#mcfIdle").value, 10) || 0, q: w.querySelector("#mcfQ").value },
      limit: parseInt(w.querySelector("#mcfLim").value, 10) || 300 });
    const w = dialog("SF から足す", `SF の MOCHICA のリード（コンバート前・アプローチ禁止の種類が入っていないもの）${o.total.toLocaleString()}件から選びます。最後の活動が古いものから足します。SF は書き換えません。`, "足す", async () => {
      const r = await post(`/api/mccall/lists/${listId}/from-sf`, body());
      toast(`SF から ${r.added}件 足しました${r.dup ? `（すでに SHOBO にある ${r.dup}件は入れていません）` : ""}${r.banned ? `・アプローチ禁止 ${r.banned}件` : ""}`);
      if (r.examples && r.examples.length) console.info("[SHOBO] 重複で入れなかった例", r.examples);
      await loadLists(); drawLists();
    }, `<p class="mcc-note" id="mcfSum" style="font-weight:700;color:var(--c-deep);margin-top:12px">数えています…</p>
      <div class="mcc-field" style="margin-top:8px">ステータス（選ばなければすべて）${chips("status", o.status)}</div>
      <div class="mcc-field" style="margin-top:8px">リードソース（選ばなければすべて）${chips("source", o.source)}</div>
      <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:12px">
        <label class="mcc-note" style="margin:0"><input type="checkbox" id="mcfLost" /> 過去に失注したものだけ</label>
        <label class="mcc-note" style="margin:0">最後の活動が <input type="number" id="mcfIdle" min="0" max="3650" placeholder="0" style="width:64px" /> 日より前</label>
        <label class="mcc-note" style="margin:0">会社名に <input id="mcfQ" style="width:120px" autocomplete="off" /></label>
        <label class="mcc-note" style="margin:0">いちどに <input type="number" id="mcfLim" min="1" max="5000" value="300" style="width:72px" /> 件まで</label></div>`);
    async function count() {
      const my = ++seq;
      try { const r = await post(`/api/mccall/lists/${listId}/from-sf`, { ...body(), dryRun: true }); if (my === seq && w.isConnected) w.querySelector("#mcfSum").textContent = `条件に合う SF のリード ${r.total.toLocaleString()}件（足すのは ${r.taking.toLocaleString()}件まで。すでに SHOBO にある会社は入れません）`; }
      catch (e) { if (my === seq && w.isConnected) w.querySelector("#mcfSum").textContent = `数えられませんでした：${e.message}`; }
    }
    const later = () => { clearTimeout(timer); timer = setTimeout(count, 400); };
    w.querySelectorAll("[data-k]").forEach((b) => b.addEventListener("click", () => { const a = f[b.dataset.k]; const i = a.indexOf(b.dataset.v); i >= 0 ? a.splice(i, 1) : a.push(b.dataset.v); b.setAttribute("aria-pressed", i >= 0 ? "false" : "true"); later(); }));
    ["#mcfLost", "#mcfIdle", "#mcfQ", "#mcfLim"].forEach((s) => w.querySelector(s).addEventListener("input", later));
    count();
  }
  // SHOBO から足す：ほかのリスト（BALES から移した保管のリストなど）から、条件に合うリードをこのリストへ移す
  function shoboDialog(listId) {
    let pk = null;
    const body = (dryRun) => ({ filters: pk.filters, limit: parseInt(w.querySelector("#mcpLim").value, 10) || 300, onlyFree: w.querySelector("#mcpFree").checked, dryRun });
    const w = dialog("SHOBO から足す", "SHOBO のほかのリスト（BALES から移した保管のリストも含む）から、条件に合うリードをこのリストへ移します。追いかけの超過 → ホット → 最後にかけた日が古い順です。いま架電中のリードは動かしません。架電の記録はそのまま残ります。", "移す", async () => {
      const r = await post(`/api/mccall/lists/${listId}/from-shobo`, body(false));
      toast(`${r.moved}件をこのリストへ移しました（条件に合う ${r.matched}件のうち）`);
      await loadLists(); drawLists();
    }, `${SEG_HTML}
      <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:12px"><label class="mcc-note" style="margin:0">いちどに <input type="number" id="mcpLim" min="1" max="20000" value="300" style="width:80px" /> 件まで</label>
        <label class="mcc-note" style="margin:0"><input type="checkbox" id="mcpFree" checked /> まだ割り振っていないものだけ</label></div>
      <p class="mcc-note" id="mcpPlan" style="margin-top:8px"></p>`);
    pk = segPicker(w, { url: `/api/mccall/lists/${listId}/segments`, body: () => ({ pool: true }), after: async () => {
      const r = await post(`/api/mccall/lists/${listId}/from-shobo`, body(true));
      w.querySelector("#mcpPlan").textContent = r.moving ? `移す予定：${r.moving.toLocaleString()}件` : "条件に合う、移せるリードがありません。";
    } });
    w.querySelector("#mcpLim").addEventListener("input", pk.later); w.querySelector("#mcpFree").addEventListener("change", pk.later);
  }
  // 保管のリスト（BALES から移したものなど）と、BALES の移行の様子（2026-11-19）
  async function drawStock() {
    const box = $("mccStock"); if (!box) return;
    let st, mg;
    try { [st, mg] = await Promise.all([api("/api/mccall/lists?stock=1"), api("/api/mccall/bales/migrate")]); }
    catch (e) { box.innerHTML = `<h2>保管のリスト</h2><p class="mcc-note">読めませんでした：${esc(e.message)}</p>`; return; }
    const stock = (st.items || []).filter((l) => l.stock); const last = mg.last;
    const plan = mg.plan.lists || [];
    box.innerHTML = `<h2>保管のリスト（BALES から移したもの）</h2>
      <p class="mcc-note">BALES のリストは、SHOBO の保管のリストへ移します（BALES を解約しても、会社・次の掛け直しの予定・かけた回数・BALES での架電の履歴が残ります）。保管のリストはだれの「かける」にも出ません。各リストの「リードを足す → SHOBO から」で条件を付けて持ってくるか、「かける対象にする」で出してください。</p>
      <p class="mcc-note" style="font-weight:700">${mg.running ? "いま移しています…（数分かかります）" : last ? (last.error ? `前回の移行は失敗しました（${esc(last.error)}）` : `前回の移行：${esc(tm(last.at))}・${esc(last.by || "")}・${last.added.toLocaleString()}件を移しました${last.empty && last.empty.length ? `（行が0件の BALES のリスト：${esc(last.empty.join("・"))}）` : ""}`) : "まだ移していません（デプロイの2分後に自動で1回移します）"}
        ${last && last.lists ? `<br><small>${last.lists.map((x) => `${esc(x.list)}：行${x.rows}・移した${x.added || 0}・すでにあった${x.dup || 0}${x.banned ? `・禁止${x.banned}` : ""}`).join("／")}</small>` : `<br><small>BALES のリスト ${plan.length}個・行 ${plan.reduce((a, x) => a + x.rows, 0).toLocaleString()}件</small>`}</p>
      <div style="margin:8px 0"><button class="mcc-btn" id="mccMig" ${mg.running ? "disabled" : ""}>${last ? "もう一度移す（増えた分だけ）" : "BALES のリストを移す"}</button></div>
      ${stock.length ? `<table class="mcc-tbl"><thead><tr><th>リスト</th><th class="num">残り</th><th></th></tr></thead><tbody>${stock.map((l) => `<tr><td><b>${esc(l.name)}</b></td><td class="num">${l.open} / ${l.total}</td>
        <td style="white-space:nowrap"><button class="mcc-btn" data-sleads="${l.id}">中を見る・割り振る</button> <button class="mcc-btn primary" data-unstock="${l.id}">かける対象にする</button></td></tr>`).join("")}</tbody></table>` : ""}`;
    $("mccMig").addEventListener("click", () => dialog("BALES のリストを SHOBO へ移しますか", "BALES のリスト1つにつき、SHOBO の保管のリストを1つ作って入れます。すでに SHOBO にある会社は入れないので、何度押しても増えません。数分かかります。", "移す", async () => {
      await post("/api/mccall/bales/migrate", {}); toast("移し始めました。終わったらこの画面に件数が出ます"); setTimeout(drawStock, 1500);
    }));
    box.querySelectorAll("[data-sleads]").forEach((b) => b.addEventListener("click", () => drawLeads(stock.find((l) => l.id === +b.dataset.sleads))));
    box.querySelectorAll("[data-unstock]").forEach((b) => b.addEventListener("click", () => { const l = stock.find((x) => x.id === +b.dataset.unstock);
      dialog(`「${l.name}」をかける対象にしますか`, `残り ${l.open}件が、メンバー（決めていなければ MOCHICA 全員）の「かける」に出るようになります。件数が多いときは、先に「中を見る・割り振る」で担当を決めるか、ほかのリストへ「SHOBO から」で必要な分だけ持っていくのがおすすめです。`, "かける対象にする", async () => {
        const j = await api(`/api/mccall/lists/${l.id}`, { method: "PATCH", body: JSON.stringify({ stock: false }) }); toast(j.talkFrom ? `かける対象にしました（トークは「${j.talkFrom}」から写しました）` : "かける対象にしました"); drawLists(); }); }));
  }
  // ---- リード管理（2026-11-20 福井さん「リードの種類がそれぞれ今何件あって、誰にどれだけ割り振っているのか分からない。kincall 準拠で」） ----
  //   kincall のリスト管理の「リスト」タブ（人ごとの残り）＝メンバー別、「ソース」タブ（ソースごとの件数・担当別・アポ率・メンバーに配る）＝種類別。
  //   種類＝取り込み元（SF・BALES・SHOBO（CSV）・DOC）× リードソース。アポ率は MOCHICALL で記録した架電だけ（Bales で記録した過去の架電は入らない）
  const LH = { view: ls.get("mcc_lhv") === "type" ? "type" : "member", sel: "all", lv: ls.get("mcc_lhl") === "list" ? "list" : "member", who: "" };
  const nf = (v) => Number(v || 0).toLocaleString();
  const pctOf = (o) => (o && o.calls ? `${((o.apos / o.calls) * 100).toFixed(1)}%` : "—");
  // アポ率の色：2%以上・0.5%以上・それ未満（kincall のソースのタブと同じ区切り）
  const rcls = (o) => { if (!o || !o.calls) return ""; const v = (o.apos / o.calls) * 100; return v >= 2 ? "g" : v >= 0.5 ? "y" : "r"; };
  const PAL = ["#0E9AA7", "#5DCAA5", "#85B7EB", "#AFA9EC", "#F0997B", "#FAC775", "#97C459", "#E58FB5"];
  const ORG_C = { SF: "#2563A8", BALES: "#A2480C", "SHOBO（CSV）": "#0B6E78", DOC: "#1d9e75" };
  async function loadHub() {
    const [d, reps] = await Promise.all([api("/api/mccall/sources"), api("/api/mochica/reps").then((r) => r.items || []).catch(() => [])]);
    S.src = d; S.reps = reps; return d;
  }
  const whoName = (e) => (!e ? "未割り当て" : (S.src && S.src.names[e]) || ((S.reps || []).find((r) => r.email === e) || {}).name || e);
  const srcName = (k) => k.slice(k.indexOf("|") + 1);
  const typeTitle = (k) => `${k.slice(0, k.indexOf("|"))} › ${srcName(k)}`;
  // 選んでいるもの（all／o:取り込み元／s:取り込み元|リードソース）に、種類 k が入るか
  const inSel = (sel, k) => sel === "all" || (sel.startsWith("o:") ? k.startsWith(`${sel.slice(2)}|`) : sel === `s:${k}`);
  function selObj(d, sel) {
    if (sel === "all") return { ...d.all, rt: d.rates.all, title: "すべてのリード" };
    if (sel.startsWith("o:")) { const o = d.origins.find((x) => x.key === sel.slice(2)); return o && { ...o, rt: d.rates.byOrigin[o.key], title: `${o.key} から足したリード` }; }
    const t = d.types.find((x) => `s:${x.key}` === sel); return t && { ...t, rt: d.rates.byType[t.key], title: `${t.origin} › ${t.source}` };
  }
  // 選んでいる種類が入っているリスト（種類×リストを足し合わせる）
  function selLists(d, sel) {
    const m = new Map();
    for (const x of d.typeLists) {
      if (!inSel(sel, x.type)) continue;
      const o = m.get(x.id) || { id: x.id, name: x.name, stock: x.stock, n: 0, untouched: 0, dist: 0, by: {}, calls: 0, apos: 0 };
      o.n += x.n; o.untouched += x.untouched; o.dist += x.dist; for (const [e, v] of Object.entries(x.by)) o.by[e] = (o.by[e] || 0) + v;
      const r = d.rates.byList[`${x.type}#${x.id}`]; if (r) { o.calls += r.calls; o.apos += r.apos; }
      m.set(x.id, o);
    }
    return [...m.values()].sort((a, b) => (a.stock - b.stock) || b.n - a.n);
  }
  async function drawHub() {
    const box = $("mccAdmin"); if (!S.src) box.innerHTML = `<div class="mcc-card">リードを数えています…</div>`;
    let d; try { d = await loadHub(); } catch (e) { box.innerHTML = `<div class="mcc-card">リードを数えられませんでした：${esc(e.message)}<br>少し待ってから、もう一度「リード管理」を押してください。</div>`; return; }
    if (S.tab !== "leads") return;
    const A = d.all;
    box.innerHTML = `<div class="mcc-card">
      <div class="mch-top"><h2>リード管理</h2>
        <div class="mch-seg" role="tablist" aria-label="見せ方">${[["member", "メンバー別"], ["type", "種類別"]].map(([k, l]) => `<button role="tab" data-v="${k}" aria-selected="${LH.view === k}">${l}</button>`).join("")}</div>
        <span class="mcc-sp"></span><button class="mcc-btn" id="mchReload">読み直す</button><button class="mcc-btn primary" id="mchGive">種類を選んで配る</button></div>
      <div class="mcc-kpis">
        <div><small>かける対象のリード</small><b>${nf(A.n)}</b></div>
        <div><small>割り振り済み</small><b>${nf(A.n - A.free)}</b></div>
        <div><small>未割り当て（リストのメンバー全員がかけられる）</small><b>${nf(A.free)}</b></div>
        <div><small>まだかけていない</small><b>${nf(A.untouched)}</b></div>
        <div><small>保管（だれの「かける」にも出ない）</small><b>${nf(A.stock)}</b></div>
        <div class="apo"><small>アポ率（直近3か月）</small><b>${pctOf(d.rates.all)}</b></div>
      </div>
      ${d.pending ? `<p class="mcc-note mch-warn">種類をまだ計算していないリードが ${nf(d.pending)}件あり、いまは「不明」に数えています。裏で計算を続けているので、少したってから「読み直す」を押すと正しい種類に移ります。</p>` : ""}
      <p class="mcc-note">数えているのは閉じていないリストの、終わっていないリードです（重複で止めたものは入れません）。アポ率は MOCHICALL で記録した架電だけで、Bales で記録した過去の架電は入りません。</p>
      <div id="mchBody" style="margin-top:12px"></div></div>`;
    box.querySelectorAll(".mch-top [data-v]").forEach((b) => b.addEventListener("click", () => { LH.view = b.dataset.v; ls.set("mcc_lhv", LH.view); drawHub(); }));
    $("mchReload").addEventListener("click", () => { S.src = null; drawHub(); });
    $("mchGive").addEventListener("click", () => giveDialog({ pickTypes: true }));
    if (LH.view === "type") drawHubType(d); else drawHubMember(d);
  }

  // メンバー別（kincall の「リスト」タブの人のカード）：人ごとに、担当しているリードの数・今かけられる数・種類の内訳・アポ率
  function drawHubMember(d) {
    const body = $("mchBody"); if (!body) return;
    const reps = S.reps || []; const byE = new Map(d.members.map((m) => [m.email, m]));
    // 並べる人：MOCHICA のメンバー（0件の人も「まだ配っていない」と分かるように出す）＋担当を持っているほかの人
    const ppl = new Map();
    for (const r of reps) if (r.mochica) ppl.set(r.email, { email: r.email, name: r.name, intern: !!r.intern, mochica: true });
    for (const m of d.members) if (!ppl.has(m.email)) { const r = reps.find((x) => x.email === m.email) || {}; ppl.set(m.email, { email: m.email, name: r.name || whoName(m.email), intern: !!r.intern, mochica: !!r.mochica }); }
    const color = new Map(d.types.map((t, i) => [t.key, PAL[i % PAL.length]]));
    const nOf = (e) => (byE.get(e) || {}).n || 0;
    const card = (p) => {
      const m = byE.get(p.email) || { n: 0, now: 0, untouched: 0, stock: 0, hidden: 0, byType: {} };
      const rt = d.rates.all.mem[p.email];
      const ts = Object.entries(m.byType).sort((a, b) => b[1] - a[1]);
      const bar = ts.map(([k, v]) => `<span style="width:${(v / Math.max(1, m.n)) * 100}%;background:${color.get(k)}" title="${esc(typeTitle(k))} ${nf(v)}件"></span>`).join("");
      const warn = [m.stock ? `保管のリストの担当 ${nf(m.stock)}件` : "", m.hidden ? `リストのメンバー外 ${nf(m.hidden)}件` : ""].filter(Boolean).join("・");
      return `<button class="mch-card${LH.who === p.email ? " on" : ""}${m.n ? "" : " zero"}" data-who="${esc(p.email)}">
        <span class="mch-cn">${esc(p.name)}${p.intern ? "<small>インターン</small>" : ""}</span>
        <span class="mch-cz"><b>${nf(m.n)}</b><small>件</small><span class="mch-r ${rcls(rt)}" title="直近3か月のアポ率（MOCHICALL の記録）">${pctOf(rt)}</span></span>
        <span class="mch-cs">今かける ${nf(m.now)}・未架電 ${nf(m.untouched)}</span>
        <span class="mch-bar">${bar}</span>
        <span class="mch-cs">${ts.length ? ts.slice(0, 2).map(([k, v]) => `${esc(srcName(k))} ${nf(v)}`).join("・") + (ts.length > 2 ? ` ほか${ts.length - 2}種類` : "") : "まだ配っていません"}</span>
        ${warn ? `<span class="mch-cw">${esc(warn)}（かける画面に出ません）</span>` : ""}</button>`;
    };
    const free = `<button class="mch-card none${LH.who === "__free__" ? " on" : ""}" data-who="__free__"><span class="mch-cn">未割り当て</span>
      <span class="mch-cz"><b>${nf(d.all.free)}</b><small>件</small></span><span class="mch-cs">リストのメンバーならだれでもかけられる</span><span class="mch-cs">配れる（いま開かれていない）${nf(d.all.dist)}</span></button>
      <div class="mch-card none static"><span class="mch-cn">保管</span><span class="mch-cz"><b>${nf(d.all.stock)}</b><small>件</small></span><span class="mch-cs">BALES から移したリストなど。種類を選んでリストへ足すと配れる</span></div>`;
    const all = [...ppl.values()];
    const secs = [["MOCHICA（営業・管理）", all.filter((p) => p.mochica && !p.intern)], ["インターン", all.filter((p) => p.intern)], ["MOCHICA 以外で担当を持っている人", all.filter((p) => !p.mochica)]];
    body.innerHTML = `<div class="mch-sec"><div class="mch-sh">全体</div><div class="mch-grid">${free}</div></div>` +
      secs.filter(([, a]) => a.length).map(([l, a]) => `<div class="mch-sec"><div class="mch-sh">${esc(l)}<span>${nf(a.reduce((s, p) => s + nOf(p.email), 0))}件・${a.length}人</span></div><div class="mch-grid">${a.sort((x, y) => nOf(y.email) - nOf(x.email) || x.name.localeCompare(y.name, "ja")).map(card).join("")}</div></div>`).join("") +
      `<div id="mchWho"></div>`;
    body.querySelectorAll("[data-who]").forEach((b) => b.addEventListener("click", () => { LH.who = LH.who === b.dataset.who ? "" : b.dataset.who; drawHubMember(d); if (LH.who) { const w = $("mchWho"); if (w) w.scrollIntoView({ block: "nearest", behavior: "smooth" }); } }));
    if (LH.who) drawWho(d);
  }
  // 1人（または未割り当て）の中身：種類ごと・リストごとの件数と、そこから配り直すボタン
  function drawWho(d) {
    const el = $("mchWho"); if (!el) return;
    const isFree = LH.who === "__free__"; const key = isFree ? "" : LH.who;
    const byT = new Map(), byL = new Map();
    for (const x of d.typeLists) {
      const v = x.by[key] || 0; if (!v || (isFree && x.stock)) continue;
      if (!x.stock) byT.set(x.type, (byT.get(x.type) || 0) + v);
      const o = byL.get(x.id) || { id: x.id, name: x.name, stock: x.stock, n: 0 }; o.n += v; byL.set(x.id, o);
    }
    const tot = [...byT.values()].reduce((a, x) => a + x, 0);
    const tRows = [...byT.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => { const r = !isFree && d.rates.byType[k] ? d.rates.byType[k].mem[key] : null;
      return `<tr><td>${esc(typeTitle(k))}</td><td class="num">${nf(v)}</td><td class="num">${isFree ? "" : `<span class="mch-r ${rcls(r)}">${pctOf(r)}</span>`}</td><td class="num"><button class="mch-mini" data-give="${esc(k)}">${isFree ? "配る" : "配り直す"}</button></td></tr>`; }).join("");
    const lRows = [...byL.values()].sort((a, b) => (a.stock - b.stock) || b.n - a.n).map((l) => `<tr><td>${esc(l.name)}${l.stock ? ' <span class="mcc-badge">保管</span>' : ""}</td><td class="num">${nf(l.n)}</td><td class="num"><button class="mch-mini" data-open="${l.id}">中身を見る</button></td></tr>`).join("");
    el.innerHTML = `<div class="mch-who"><div class="mch-dh"><span class="mch-dt">${esc(isFree ? "未割り当て" : whoName(key))}</span><span class="mcc-note">かける対象のリスト ${nf(tot)}件</span><span class="mcc-sp"></span>
        <button class="mcc-btn primary" id="mchWhoGive">${isFree ? "メンバーに配る" : "ほかの人へ配り直す"}</button></div>
      <div class="mch-two"><div><div class="mch-st">種類ごと</div>${tRows ? `<table class="mcc-tbl"><thead><tr><th>種類</th><th class="num">件数</th><th class="num">${isFree ? "" : "アポ率"}</th><th></th></tr></thead><tbody>${tRows}</tbody></table>` : '<p class="mcc-note">ありません。</p>'}</div>
        <div><div class="mch-st">リストごと</div>${lRows ? `<table class="mcc-tbl"><thead><tr><th>リスト</th><th class="num">件数</th><th></th></tr></thead><tbody>${lRows}</tbody></table>` : '<p class="mcc-note">ありません。</p>'}</div></div></div>`;
    $("mchWhoGive").addEventListener("click", () => giveDialog({ keys: ["all"], from: key }));
    el.querySelectorAll("[data-give]").forEach((b) => b.addEventListener("click", () => giveDialog({ keys: [`s:${b.dataset.give}`], from: key })));
    el.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () => openHubList(d, +b.dataset.open)));
  }
  // リード管理からリストの中身（割り振る・移す）を開く。戻るとリード管理に戻る
  function openHubList(d, id) {
    const l = d.lists.find((x) => x.id === id) || S.lists.find((x) => x.id === id); if (!l) return;
    drawLeads({ ...l, ...(S.lists.find((x) => x.id === id) || {}) }, drawHub);
  }

  // 種類別（kincall の「ソース」タブ）：左に取り込み元とリードソース、右に選んだものの件数・担当別・月ごとのアポ率・リスト
  function drawHubType(d) {
    const body = $("mchBody"); if (!body) return;
    if (!selObj(d, LH.sel)) LH.sel = "all";
    const item = (sel, label, o, rt, cls) => `<button class="${cls}${LH.sel === sel ? " on" : ""}" data-sel="${esc(sel)}" title="${esc(label)}"><span class="mch-ln">${esc(label)}</span><span class="mch-lnum">${nf(o.n)}${o.stock ? `<small>保管 ${nf(o.stock)}</small>` : ""}</span><span class="mch-r ${rcls(rt)}">${pctOf(rt)}</span></button>`;
    const left = item("all", "すべて", d.all, d.rates.all, "mch-gh") + d.origins.map((o) => `<div class="mch-og" style="--fc:${ORG_C[o.key] || "#5C7377"}">${item(`o:${o.key}`, o.key, o, d.rates.byOrigin[o.key], "mch-gh")}${
      d.types.filter((t) => t.origin === o.key).map((t) => item(`s:${t.key}`, t.source, t, d.rates.byType[t.key], "mch-li")).join("")}</div>`).join("");
    const o = selObj(d, LH.sel); const rt = o.rt; const R = d.rates;
    // 担当別：件数（かける対象のリストで担当しているもの）とその人のアポ率。未割り当ては最後
    const holders = { ...o.by }; Object.keys((rt && rt.mem) || {}).forEach((e) => { if (!(e in holders)) holders[e] = 0; });
    const hs = Object.entries(holders).sort((a, b) => (a[0] ? 0 : 1) - (b[0] ? 0 : 1) || b[1] - a[1]);
    const hmax = Math.max(1, ...hs.map((h) => h[1]));
    const hRows = hs.map(([e, n]) => { const mr = e && rt ? rt.mem[e] : null;
      return `<div class="mch-hb${e ? "" : " none"}"><span class="mch-hn" title="${esc(whoName(e))}">${esc(whoName(e))}</span><span class="mch-hbar"><i style="width:${Math.round((n / hmax) * 100)}%"></i></span><span class="mch-hc">${nf(n)}件</span><span class="mch-r ${rcls(mr)}">${e ? pctOf(mr) : ""}</span></div>`; }).join("");
    const mv = R.months.map((ym) => (rt && rt.m[ym]) || null); const mmax = Math.max(0.001, ...mv.map((x) => (x && x.calls ? x.apos / x.calls : 0)));
    const mBars = R.months.map((ym, i) => { const x = mv[i]; const v = x && x.calls ? x.apos / x.calls : 0;
      return `<div class="mch-mc"><div class="mch-mb" style="height:${Math.max(3, Math.round((v / mmax) * 54))}px"></div><span>${Number(ym.slice(5))}月 ${pctOf(x)}</span><small>${x ? `${nf(x.apos)} / ${nf(x.calls)}コール` : "記録なし"}</small></div>`; }).join("");
    const lsx = selLists(d, LH.sel);
    const seg = `<span class="mch-seg sm">${[["member", "メンバー別"], ["list", "リスト別"]].map(([k, l]) => `<button data-lv="${k}" aria-selected="${LH.lv === k}">${l}</button>`).join("")}</span>`;
    const lrt = (l) => (l.calls ? l : null);
    // メンバー別：人ごとに、この種類で持っているリードと、そのリスト（kincall の srcMemberView）
    const memberCards = () => {
      const by = new Map();
      for (const l of lsx) for (const [e, v] of Object.entries(l.by)) { if (!v) continue; const x = by.get(e) || { e, n: 0, ls: [] }; x.n += v; x.ls.push({ ...l, mine: v }); by.set(e, x); }
      const arr = [...by.values()].sort((a, b) => (a.e ? 0 : 1) - (b.e ? 0 : 1) || b.n - a.n);
      return arr.length ? `<div class="mch-mv">${arr.map((m) => { const mr = m.e && rt ? rt.mem[m.e] : null;
        return `<div class="mch-mvc${m.e ? "" : " none"}"><div class="mch-mvh"><b>${esc(whoName(m.e))}</b><span><b>${nf(m.n)}</b>件・${m.ls.length}リスト</span><span class="mch-r ${rcls(mr)}">${m.e ? pctOf(mr) : ""}</span></div>
          ${m.ls.sort((a, b) => b.mine - a.mine).map((l) => `<div class="mch-mvr"><span class="mch-mvn" title="${esc(l.name)}">${esc(l.name)}${l.stock ? ' <span class="mcc-badge">保管</span>' : ""}</span><span class="mch-mvk">${nf(l.mine)}件</span>
            <span class="mch-mva"><button class="mch-mini" data-open="${l.id}">中身</button><button class="mch-mini" data-lgive="${l.id}" data-from="${esc(m.e)}">配る</button></span></div>`).join("")}</div>`; }).join("")}</div>` : '<p class="mcc-note">ありません。</p>';
    };
    // リスト別：リストごとに件数・未架電・配れる数と、だれが何件持っているかの帯（kincall のリストのカード）
    const listCards = () => `<div class="mch-lcg">${lsx.map((l) => {
      const ws = Object.entries(l.by).filter(([, v]) => v).sort((a, b) => b[1] - a[1]); const tot = Math.max(1, l.n);
      const bar = ws.map(([e, v], i) => `<span title="${esc(whoName(e))} ${nf(v)}件" style="width:${(v / tot) * 100}%;background:${e ? PAL[i % PAL.length] : "#D3D1C7"}"></span>`).join("");
      return `<div class="mch-lc"><div class="mch-lch"><b title="${esc(l.name)}">${esc(l.name)}</b>${l.stock ? '<span class="mcc-badge">保管</span>' : ""}<span class="mch-r ${rcls(lrt(l))}">${pctOf(lrt(l))}</span></div>
        <div class="mch-lck"><span><b>${nf(l.n)}</b>件</span><span>未架電 ${nf(l.untouched)}</span><span>配れる ${nf(l.dist)}</span></div>
        <div class="mch-bar">${bar}</div><div class="mch-lcw">${ws.slice(0, 3).map(([e, v]) => `${esc(whoName(e))} ${nf(v)}`).join("・")}${ws.length > 3 ? ` ほか${ws.length - 3}人` : ""}</div>
        <div class="mch-lca"><button class="mch-mini" data-open="${l.id}">中身を見る</button><button class="mch-mini" data-lgive="${l.id}" data-from="">${l.stock ? "このリストからリストへ足す" : "このリストから配る"}</button></div></div>`; }).join("")}</div>`;
    const H = o.hot;
    body.innerHTML = `<div class="mch-wrap"><nav class="mch-left" aria-label="リードの種類">${left}</nav><div class="mch-right">
      <div class="mch-dh"><span class="mch-dt">${esc(o.title)}</span><span class="mcc-sp"></span><button class="mcc-btn primary" id="mchSelGive">メンバーに配る</button></div>
      <div class="mch-k">
        <div><span>件数（かける対象）</span><b>${nf(o.n)}</b></div>
        <div><span>アポ率（直近3か月）</span><b class="mch-r ${rcls(rt)}">${pctOf(rt)}</b><small>${rt && rt.calls ? `${nf(rt.apos)} / ${nf(rt.calls)}コール` : "MOCHICALL での記録なし"}</small></div>
        <div><span>未架電</span><b>${nf(o.untouched)}</b></div>
        <div><span>配れる未割り当て</span><b>${nf(o.dist)}</b></div>
        <div><span>保管</span><b>${nf(o.stock)}</b><small>リストへ足すと配れる</small></div>
      </div>
      <div class="mcc-chips mch-hot"><span class="mcc-badge hot">ホット ${nf(H[0])}</span><span class="mcc-badge warm">ウォーム ${nf(H[1])}</span><span class="mcc-badge cold">コールド ${nf(H[2])}</span></div>
      <div class="mch-st">担当別（担当しているリードの数と、その人のアポ率）</div>${hRows || '<p class="mcc-note">まだだれにも配っていません。</p>'}
      <div class="mch-st">月ごとのアポ率</div><div class="mch-mo">${mBars}</div>
      ${lsx.length ? `<div class="mch-st mch-st2">${LH.sel === "all" ? "リスト" : "この種類が入っているリスト"}（${lsx.length}本）${seg}</div>${LH.lv === "member" ? memberCards() : listCards()}` : ""}
    </div></div>`;
    body.querySelectorAll("[data-sel]").forEach((b) => b.addEventListener("click", () => { LH.sel = b.dataset.sel; drawHubType(d); }));
    body.querySelectorAll("[data-lv]").forEach((b) => b.addEventListener("click", () => { LH.lv = b.dataset.lv; ls.set("mcc_lhl", LH.lv); drawHubType(d); }));
    $("mchSelGive").addEventListener("click", () => giveDialog({ keys: [LH.sel] }));
    body.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () => openHubList(d, +b.dataset.open)));
    body.querySelectorAll("[data-lgive]").forEach((b) => b.addEventListener("click", () => giveDialog({ keys: [LH.sel], list: +b.dataset.lgive, from: b.dataset.from })));
  }

  // 種類から配る・足す（kincall の「メンバーに配る」と同じ流れ：どこから → 何件 → 配り方 → 配る人 → 配分を見る → この配分で配る）。
  //   o.keys：種類（all／o:…／s:…）。o.pickTypes：窓の中で種類を選ぶ（「種類を選んで配る」「リードを足す → 種類を選んで足す」）。
  //   o.from：その人の担当分から配り直す。o.list：そのリストの中だけ。o.toList：入れるリストが決まっている（リードを足すから）。
  //   配るだけのときはリストを動かさない（kincall と同じ）。保管のリストから出すときだけ、入れるリストへ移して担当を付ける
  async function giveDialog(o = {}) {
    let d = S.src;
    if (!d) { try { d = await loadHub(); } catch (e) { toast(`リードを数えられませんでした：${e.message}`); return; } }
    const reps = S.reps || [];
    const fixedTo = o.toList || 0;
    const L = o.list ? d.lists.find((x) => x.id === o.list) : null;
    const stockSrc = !!(L && L.stock);
    const live = d.lists.filter((l) => !l.stock);
    const keys = (o.keys && o.keys.length ? o.keys : ["all"]).slice();
    const pick = !!o.pickTypes;
    // 種類をまだ選んでいないあいだは、全部の数を見せる（配るときは「種類を1つ以上選んで」で止める）
    const keyHit = (k) => !keys.length || keys.includes("all") || keys.some((s) => inSel(s, k));
    // 「どこから」ごとに、その種類 x（種類×リスト）から何件出せるか。件数は画面を開いたときの数で、正しい数は「配分を見る」で出る
    const fromCount = (f, x) => {
      if (x.id === fixedTo) return 0;
      if (f.startsWith("who:")) return x.stock ? 0 : x.by[f.slice(4)] || 0;
      if (f === "pool:any") return x.dist;
      if (f === "pool:stock") return x.stock ? x.dist : 0;
      return x.stock ? 0 : x.dist;
    };
    const inScope = (x) => keyHit(x.type) && (!o.list || x.id === o.list);
    const sumFrom = (f) => d.typeLists.filter(inScope).reduce((a, x) => a + fromCount(f, x), 0);
    let fromSel = o.from ? `who:${o.from}` : fixedTo || stockSrc ? "pool:stock" : "";
    const title = fixedTo ? `「${(live.find((l) => l.id === fixedTo) || {}).name || ""}」にリードを足す` : o.from ? `${whoName(o.from)}さんの担当分を配り直す` : L ? `「${L.name}」から配る` : "種類を選んで配る";
    const lead = fixedTo ? "種類を選ぶと、足せる件数がすぐ変わります。足したリードはこのリストへ移ります（だれも選ばなければ担当なしで入れ、リストのメンバー全員がかけられます）。"
      : "配ったリードは担当が変わるだけで、リストは動きません（保管のリストから出すときだけ、入れるリストへ移します）。いま架電中のリードと終わったリードは配りません。";
    const w = dialog(title, lead, "配分を見る", async (w) => {
      const b = body(); if (!b.keys.length) throw new Error("種類を1つ以上選んでください");
      if (!b.n) throw new Error("配る件数を入れてください");
      if (needTo() && !b.toList) throw new Error("入れるリストを選んでください");
      if (!b.toList && !b.members.length) throw new Error("配る人を選んでください");
      if (!w.dataset.ok) {
        const r = await post("/api/mccall/sources/distribute", { ...b, dryRun: true });
        const short = r.plan.filter((p) => p.n < p.want);
        w.querySelector("#mgPrev").innerHTML = `<p class="mcc-note" style="font-weight:700;color:var(--c-deep)">当てはまるのは ${nf(r.available)}件。そのうち ${nf(r.total)}件を${r.toList ? `「${esc(r.toList)}」へ入れて` : ""}配ります。</p>
          ${r.plan.length ? `<table class="mcc-tbl"><thead><tr><th>配る人</th><th class="num">この種類のアポ率（直近60日）</th><th class="num">配る件数</th></tr></thead><tbody>${r.plan.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${p.rate == null ? "—" : `${p.rate}%`}<small> ${p.calls ? `${p.apos}/${p.calls}` : "記録なし"}</small></td><td class="num"><b>${nf(p.n)}</b>${p.n < p.want ? `<small> 予定 ${nf(p.want)}</small>` : ""}</td></tr>`).join("")}</tbody></table>` : ""}
          ${r.unassigned ? `<p class="mcc-note">担当なしで入れる ${nf(r.unassigned)}件</p>` : ""}
          ${short.length ? `<p class="mcc-note" style="color:var(--c-warn)">${esc(short.map((p) => p.name).join("・"))}さんには予定より少なくなります（リードのあるリストのメンバーに入っていないため）。先に「リストの管理 → メンバー」で足すと配れます。</p>` : ""}`;
        // dialog() は押したボタンを止めたままにするので、続けて押せるように戻す
        const ok = w.querySelector("[data-ok]"); ok.disabled = false;
        if (!r.total) return false;
        w.dataset.ok = "1"; ok.textContent = "この配分で配る"; return false;
      }
      const r = await post("/api/mccall/sources/distribute", b);
      toast(`${nf(r.done)}件を配りました${r.toList ? `（「${r.toList}」へ入れました）` : ""}：${[...r.plan.filter((p) => p.done).map((p) => `${p.name} ${p.done}件`), r.unassigned ? `担当なし ${r.unassigned}件` : ""].filter(Boolean).join("・")}`);
      S.src = null;
      if (fixedTo || stockSrc) await loadLists().catch(() => {});
      if (S.tab === "leads") drawHub(); else if (S.tab === "lists") drawLists();
    }, `<div class="mg">
      ${pick ? `<div class="mcc-field">種類（同じ取り込み元の中でいくつでも選べます。選んだもののどれかに当てはまるリードを配ります）<div class="mcc-chips mg-types" id="mgTypes"></div></div>` : `<p class="mcc-note mg-scope">種類：<b>${esc(keys.map((k) => (k === "all" ? "すべて" : k.startsWith("o:") ? k.slice(2) : typeTitle(k.slice(2)))).join("・"))}</b>${L ? `／リスト：<b>${esc(L.name)}</b>` : ""}</p>`}
      <div class="mg-row"><label class="mcc-field">どこから<select class="mcc-sel" id="mgFrom"></select></label>
        <label class="mcc-field n">何件<input type="number" id="mgN" min="1" max="5000" value="100" /></label>
        <label class="mcc-field" id="mgToWrap">入れるリスト<select class="mcc-sel" id="mgTo"></select></label></div>
      <div class="mg-row"><label class="mcc-note"><input type="radio" name="mgMode" value="equal" checked /> 均等に配る</label>
        <label class="mcc-note"><input type="radio" name="mgMode" value="rate" /> この種類でのアポ率に応じて配る（直近60日）</label></div>
      <div class="mcc-field">配る人${fixedTo ? "（選ばなければ担当なしで入れます）" : ""}<div id="mgWho"></div></div>
      <div id="mgPrev" class="mg-prev"></div></div>`);
    w.firstElementChild.classList.add("wide");
    const $w = (s) => w.querySelector(s);
    const fromV = () => fromSel;
    // 保管のリストから出すときは、入れるリストが要る
    const needTo = () => !!fixedTo || stockSrc || fromV().startsWith("pool:");
    const toId = () => fixedTo || (needTo() ? +$w("#mgTo").value || 0 : 0);
    function body() {
      const f = fromV();
      return { keys: keys.slice(), n: parseInt($w("#mgN").value, 10) || 0, mode: (w.querySelector('input[name="mgMode"]:checked') || {}).value || "equal",
        members: [...w.querySelectorAll("[data-gm][aria-pressed=true]")].map((b) => b.dataset.gm),
        from: f.startsWith("who:") ? f.slice(4) : "", pool: f === "pool:any" ? "any" : "stock", toList: toId(), list: o.list || 0 };
    }
    const reset = () => { delete w.dataset.ok; $w("[data-ok]").textContent = "配分を見る"; $w("#mgPrev").innerHTML = ""; const er = $w(".err"); if (er) er.remove(); };
    function paintFrom() {
      const st = sumFrom("pool:stock");
      const opts = fixedTo ? [["pool:stock", `保管のリストの未割り当て（${nf(st)}件）`], ["pool:any", `ほかのリストの未割り当て・保管も含む（${nf(sumFrom("pool:any"))}件）`]]
        : stockSrc ? [["pool:stock", `このリストの未割り当て（${nf(st)}件）`]]
        : [["", `未割り当て（配れる ${nf(sumFrom(""))}件）`], ...(st ? [["pool:stock", `保管のリスト（${nf(st)}件。入れるリストへ移す）`]] : [])];
      // 人の担当分から配り直す（リストへ足すときは出さない＝足すのは新しいリードだけにする）
      if (!fixedTo && !stockSrc) {
        const by = {};
        for (const x of d.typeLists) if (inScope(x) && !x.stock) for (const [e, v] of Object.entries(x.by)) if (e && v) by[e] = (by[e] || 0) + v;
        if (o.from && !(o.from in by)) by[o.from] = 0;
        for (const [e, v] of Object.entries(by).sort((a, b) => b[1] - a[1])) opts.push([`who:${e}`, `${whoName(e)} の担当分（${nf(v)}件）`]);
      }
      if (!opts.some(([v]) => v === fromSel)) fromSel = opts[0][0];
      $w("#mgFrom").innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}" ${v === fromSel ? "selected" : ""}>${esc(l)}</option>`).join("");
      $w("#mgToWrap").hidden = !needTo() || !!fixedTo;
      if (!$w("#mgTo").options.length) $w("#mgTo").innerHTML = `<option value="">（選んでください）</option>` + live.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join("");
      paintWho();
    }
    // 配る人：入れる先（またはそのリスト）にメンバーが決まっていればその人だけ、決まっていなければ MOCHICA の人
    function paintWho() {
      const on = new Set([...w.querySelectorAll("[data-gm][aria-pressed=true]")].map((b) => b.dataset.gm));
      const dest = d.lists.find((l) => l.id === (toId() || o.list || 0));
      const mem = dest ? dest.members : [];
      const cands = (mem.length ? reps.filter((r) => mem.includes(r.email)) : reps.filter((r) => r.mochica)).filter((r) => r.email !== (fromV().startsWith("who:") ? fromV().slice(4) : ""));
      const grp = [["MOCHICA", cands.filter((r) => !r.intern)], ["インターン", cands.filter((r) => r.intern)]].filter(([, a]) => a.length);
      $w("#mgWho").innerHTML = grp.length ? grp.map(([g, a]) => `<div class="mg-g">${g}</div><div class="mcc-members">${a.map((r) => `<button class="mcc-chip" data-gm="${esc(r.email)}" aria-pressed="${on.has(r.email)}">${esc(r.name)}</button>`).join("")}</div>`).join("")
        : '<p class="mcc-note">配れる人がいません。入れるリストのメンバーを「リストの管理 → メンバー」で決めてください。</p>';
      w.querySelectorAll("[data-gm]").forEach((b) => b.addEventListener("click", () => { b.setAttribute("aria-pressed", b.getAttribute("aria-pressed") === "true" ? "false" : "true"); reset(); }));
    }
    // 種類のチップ（足せる数＝どこからに合わせた数）。取り込み元ごとにまとめる
    function paintTypes() {
      if (!pick) return;
      const f = fromV();
      const avail = (t) => d.typeLists.filter((x) => x.type === t.key && (!o.list || x.id === o.list)).reduce((a, x) => a + fromCount(f, x), 0);
      $w("#mgTypes").innerHTML = d.origins.map((og) => `<div class="mg-og"><span class="mg-ogn" style="color:${ORG_C[og.key] || "#5C7377"}">${esc(og.key)}</span>${
        d.types.filter((t) => t.origin === og.key).map((t) => { const k = `s:${t.key}`; const n = avail(t);
          return `<button class="mcc-chip" data-gt="${esc(k)}" aria-pressed="${keys.includes(k)}" ${n || keys.includes(k) ? "" : "disabled"}>${esc(t.source)} <small>${nf(n)}</small></button>`; }).join("")}</div>`).join("");
      w.querySelectorAll("[data-gt]").forEach((b) => b.addEventListener("click", () => {
        const k = b.dataset.gt; const i = keys.indexOf(k); i >= 0 ? keys.splice(i, 1) : keys.push(k);
        b.setAttribute("aria-pressed", i >= 0 ? "false" : "true"); paintFrom(); reset();
      }));
    }
    if (pick) { keys.length = 0; (o.keys || []).forEach((k) => k !== "all" && keys.push(k)); }
    paintFrom(); paintTypes();
    $w("#mgFrom").addEventListener("change", () => { fromSel = $w("#mgFrom").value; paintFrom(); paintTypes(); reset(); });
    $w("#mgTo").addEventListener("change", () => { paintWho(); reset(); });
    w.querySelectorAll("#mgN, input[name=mgMode]").forEach((x) => x.addEventListener("input", reset));
    w.querySelectorAll("input[name=mgMode]").forEach((x) => x.addEventListener("change", reset));
  }

  async function drawCross() {
    const box = $("mccAdmin"); box.innerHTML = `<div class="mcc-card">読み込んでいます…</div>`;
    try {
      const j = await api("/api/mccall/cross");
      box.innerHTML = `<div class="mcc-card"><h2>DOC から持ってきた記録</h2>${j.moves.length ? `<table class="mcc-tbl"><thead><tr><th>いつ</th><th>だれが</th><th>DOC のリスト</th><th>MOCHICA のリスト</th><th class="num">件数</th><th class="num">架電</th><th class="num">アポ</th><th>理由</th></tr></thead><tbody>
          ${j.moves.map((m) => `<tr><td>${esc(tm(m.at))}</td><td>${esc(m.by)}</td><td>${esc(m.from_name)}</td><td>${esc(m.to_name || "（消えたリスト）")}</td><td class="num">${m.count}</td><td class="num">${m.calls}</td><td class="num">${m.apo}</td><td>${esc(m.reason)}</td></tr>`).join("")}</tbody></table>` : '<p class="mcc-note">まだありません。</p>'}</div>
        <div class="mcc-card"><h2>部署をまたいだ架電（新しい順）</h2>${j.calls.length ? `<table class="mcc-tbl"><thead><tr><th>いつ</th><th>だれが</th><th>会社</th><th>結果</th><th>元の DOC のリスト</th></tr></thead><tbody>
          ${j.calls.map((c) => `<tr><td>${esc(tm(c.created_at))}</td><td>${esc(c.caller)}</td><td>${esc(c.company)}</td><td>${esc(c.outcome)}</td><td>${esc(c.from_name || "")}</td></tr>`).join("")}</tbody></table>` : '<p class="mcc-note">まだありません。</p>'}</div>`;
    } catch (e) { box.innerHTML = `<div class="mcc-card">読めませんでした：${esc(e.message)}</div>`; }
  }

  window.mcCallView = start;

  // ---- アポイント（サイドバー）：MOCHICALL で取ったアポの一覧（2026-11-26 福井さん「MOCHICALL でアポとった企業をアポイントに表示」）----
  //   これからのアポは日の近い順、終わったアポは新しい順。見える範囲はサーバーが決める（管理者は全員分、ほかは自分が取った・自分が FS のもの）
  // 終わったアポの期間の切り替え（30日・90日・1年）は外した（2026-12-06 オーナー決定。一度も押されなかった）。期間は、みんなが見ていた 30日に決める
  const APO = { days: 30, mine: ls.get("mca_mine") === "1", q: "", items: [], mode: ls.get("mca_mode") === "rec" ? "rec" : "plan" };
  // 予定の一覧と録音の一覧の切り替え（2026-12-01 第6段）
  const apoModes = () => `<div class="mca-modes" role="tablist">${[["plan", "アポの予定"], ["rec", "録音の一覧"]].map(([k, t]) => `<button type="button" role="tab" data-amode="${k}" aria-selected="${APO.mode === k}">${t}</button>`).join("")}</div>`;
  const bindApoModes = (box) => box.querySelectorAll("[data-amode]").forEach((b) => b.addEventListener("click", () => { APO.mode = b.dataset.amode; ls.set("mca_mode", APO.mode); apoView(); }));
  const recIco = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4.5" height="6.5" rx="2"/><rect x="16.5" y="14" width="4.5" height="6.5" rx="2"/></svg>';
  async function apoView() {
    if (APO.mode === "rec") return apoRecView();
    const box = $("mcApoBox"); if (!box) return;
    if (!APO.items.length) box.innerHTML = `<p class="mca-empty">読み込んでいます…</p>`;
    try { const j = await api(`/api/mccall/apos?days=${APO.days}`); APO.items = j.items || []; APO.fsList = j.fsList || []; }
    catch (e) { box.innerHTML = `<p class="mca-empty">アポを読めませんでした（${esc(e.message)}）。少し待ってから、もう一度アポイントを開いてください。</p>`; return; }
    drawApos();
    loadReplies();
  }
  // ---- 案内メールへの先方の返信（2026-12-03 福井さん）----
  //   一覧を先に出してから、返信をあとで差し込む（返信はアポを取った人の Gmail を見に行くので、数秒かかることがある）。
  //   定期処理はしない：タブを開いたとき・アポを読み直したときだけ。サーバーも同じ人の Gmail は3分に1回までしか見ない
  const RP_KIND = { change: "日程変更のご連絡", resched: "リスケ（日程未定）のご連絡", auto: "自動返信", other: "返信" };
  const RP_DONE = { change: "日程を変えました", resched: "リスケ失注にしました", seen: "確認済み" };
  const rpIco = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 8 5 12.5 9.5 17"/><path d="M5.5 12.5H14a5 5 0 0 1 5 5V19"/></svg>';
  async function loadReplies() {
    const days = APO.days;
    try {
      const j = await api(`/api/mccall/apo-replies?days=${days}`);
      if (days !== APO.days) return;   // 読んでいる間に期間を変えた
      APO.replies = new Map(); for (const r of j.items || []) { if (!APO.replies.has(r.logId)) APO.replies.set(r.logId, []); APO.replies.get(r.logId).push(r); }
      APO.rerrs = j.errs || [];
    } catch (e) { APO.rerrs = [{ who: "", why: e.message }]; }
    fillReplies();
  }
  const openReplies = (a) => ((APO.replies && APO.replies.get(a.id)) || []).filter((r) => !r.done && !a.lost);
  // 各カードの返信の欄と、上の「返信 未対応」の札を書き直す（一覧ごと描き直すと、検索欄に打っている途中の字が消えるため、欄だけ）
  function fillReplies() {
    const box = $("mcApoBox"); if (!box || APO.mode !== "plan") return;
    box.querySelectorAll("[data-rps]").forEach((el) => {
      const a = APO.items.find((x) => String(x.id) === el.dataset.rps); if (!a) return;
      el.innerHTML = replyHtml(a);
      el.closest(".mca-card")?.classList.toggle("has-rp", openReplies(a).length > 0);
    });
    const n = APO.items.reduce((s, a) => s + openReplies(a).length, 0);
    if (!n && APO.rpOnly) { APO.rpOnly = false; drawApos(); return; }   // 未対応が無くなったら絞り込みを外す
    const note = $("mcaRpNote");
    if (note) note.innerHTML = `${n ? `<button type="button" class="mcc-chip mca-rpchip" id="mcaRpOnly" aria-pressed="${!!APO.rpOnly}">${rpIco}返信 未対応 ${n}件</button>` : ""}${(APO.rerrs || []).length
      ? `<small class="mca-rperr">返信を確かめられなかった人：${esc(APO.rerrs.map((e) => [e.who, e.why].filter(Boolean).join(" ")).join("・"))}（設定 → 外部連携 → Google で Gmail を許可）</small>` : ""}`;
    $("mcaRpOnly")?.addEventListener("click", () => { APO.rpOnly = !APO.rpOnly; drawApos(); });
    box.querySelectorAll("[data-rpch]").forEach((b) => b.addEventListener("click", () => { const { a, r } = rpOf(b.dataset.rpch); if (!a) return; const c = b.dataset.i != null ? r.cands[+b.dataset.i] : null; editApoEvent(a.id, apoView, { start: c ? c.at : "", replyId: r.id, reply: r.text }); }));
    box.querySelectorAll("[data-rplose]").forEach((b) => b.addEventListener("click", () => { const { a, r } = rpOf(b.dataset.rplose); if (a) loseApo(a, r); }));
    box.querySelectorAll("[data-rpseen]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try { await post(`/api/mccall/apo-replies/${b.dataset.rpseen}/done`, { how: b.dataset.how ?? "seen" }); const { r } = rpOf(b.dataset.rpseen); if (r) { r.done = b.dataset.how === "" ? "" : "seen"; r.doneBy = "あなた"; r.doneAt = new Date().toISOString(); } fillReplies(); }
      catch (e) { b.disabled = false; toast(e.message); }
    }));
  }
  function rpOf(id) {
    for (const [logId, rs] of APO.replies || []) { const r = rs.find((x) => String(x.id) === String(id)); if (r) return { a: APO.items.find((x) => x.id === logId), r }; }
    return {};
  }
  function replyHtml(a) {
    const rs = (APO.replies && APO.replies.get(a.id)) || []; if (!rs.length) return "";
    return rs.map((r) => {
      const open = !r.done && !a.lost;
      const head = `<div class="mca-rph">${rpIco}<b>先方から返信</b><span class="k k-${esc(r.kind)}">${esc(RP_KIND[r.kind] || "返信")}</span><small>${esc(r.from)}　${esc(dayHead(r.at))} ${esc(hhmm(r.at))}</small></div>`;
      const short = r.text.length > 160 ? `${r.text.slice(0, 160)}…` : r.text;
      const body = `<div class="mca-rpx">${esc(short)}</div>${r.text.length > 160 || r.gmail ? `<details class="mca-rpd"><summary>全文${r.gmail ? "・Gmail" : ""}</summary><div class="mca-rpt">${esc(r.text)}</div>${r.gmail ? `<a href="${esc(r.gmail)}" target="_blank" rel="noopener">Gmail で開く</a>` : ""}</details>` : ""}`;
      if (!open) return `<div class="mca-rp done">${head}${body}<div class="mca-rpdone">${esc(a.lost && !r.done ? "このアポはリスケ失注にしてあります" : `${RP_DONE[r.done] || "対応済み"}${r.doneBy ? `（${r.doneBy}${r.doneAt ? ` ${dayHead(r.doneAt)}` : ""}）` : ""}`)}${r.done === "seen" ? `<button type="button" class="mca-rpb sm" data-rpseen="${r.id}" data-how="">未対応に戻す</button>` : ""}</div></div>`;
      // ボタンは、見立てに合うものを先に・色を付けて（決めるのは人。見立てが違っても、ほかのボタンで進められる）
      const cands = (r.cands || []).slice(0, 3);
      const ch = a.canEdit ? (cands.length ? cands.map((c, i) => `<button type="button" class="mca-rpb${r.kind === "change" ? " go" : ""}" data-rpch="${r.id}" data-i="${i}" title="返信の「${esc(c.text)}」">${esc(dayHead(c.at))}${c.hasTime ? ` ${esc(hhmm(c.at))}` : ""} に変える</button>`).join("")
        : `<button type="button" class="mca-rpb${r.kind === "change" ? " go" : ""}" data-rpch="${r.id}">日程を変える</button>`) : "";
      const lose = a.canLose ? `<button type="button" class="mca-rpb${r.kind === "resched" ? " ng" : ""}" data-rplose="${r.id}">リスケ失注にする</button>` : "";
      return `<div class="mca-rp k-${esc(r.kind)}">${head}${body}<div class="mca-rpbtns">${ch}${lose}<button type="button" class="mca-rpb" data-rpseen="${r.id}">確認した</button></div></div>`;
    }).join("");
  }
  // リスケ失注：SF の商談を失注（理由はリスケ）にし、カレンダーの予定を消して FS に知らせる（server/mcaporeply.js）。
  //   SF に断られたら、SF で手で失注にしてから「SF は手で失注にした」で kinbot の側だけを進められる
  //   sfErr：SF に断られた理由（2回目の窓に出す。この窓では SF を変えない）
  function loseApo(a, r, sfErr = "") {
    const skipSf = !!sfErr;
    const html = `<p class="mcc-note">${esc(a.company || "")}　${esc(dayHead(a.at))} ${esc(hhmm(a.at))}${a.fs ? `　FS ${esc(a.fs)}` : ""}</p>${r ? `<div class="mca-rpq"><small>先方の返信</small>${esc(r.text.slice(0, 400))}</div>` : ""}`
      + (skipSf ? `<p class="mcc-note" style="color:#B4441F">${esc(sfErr)}</p>` : "");
    const body = skipSf ? "SF は変えずに、kinbot のアポをリスケ失注にします。カレンダーの予定（アポを取った人と FS）を消して、FS に Chat で知らせます。お客様には何も送りません。"
      : "SF の商談を失注（失注理由：初回商談リスケ）にし、カレンダーの予定（アポを取った人と FS）を消して、FS に Chat で知らせます。お客様には何も送りません。SF の失注と消した予定は kinbot から戻せません。";
    dialog(skipSf ? "SF を失注にできませんでした" : "リスケ失注にする", body, skipSf ? "SF は手で失注にした（kinbot だけ進める）" : "リスケ失注にする", async () => {
      try {
        const j = await post(`/api/mccall/logs/${a.id}/apo-lose`, { replyId: r ? r.id : null, skipSf });
        toast([j.note, j.told, ...(j.warn || [])].filter(Boolean).join("。"));
        apoView();
      } catch (e) {
        // SF に断られたら、理由を出した2つ目の窓に切り替える（kinbot の側はまだ何も変えていない）
        if (e.data && e.data.sfFailed && !skipSf) { setTimeout(() => loseApo(a, r, e.message), 0); return; }
        throw e;
      }
    }, html);
  }
  function drawApos() {
    const box = $("mcApoBox"); if (!box) return;
    const others = APO.items.some((a) => !a.mine && !a.fsMine);
    const q = APO.q.trim().toLowerCase();
    const list = APO.items.filter((a) => (!APO.mine || a.mine || a.fsMine) && (!APO.rpOnly || openReplies(a).length) && (!q || `${a.company} ${a.person} ${a.email} ${a.setter} ${a.fs} ${a.list}`.toLowerCase().includes(q)));
    const t0 = new Date(); t0.setHours(0, 0, 0, 0);
    const up = list.filter((a) => new Date(a.at) >= t0), past = list.filter((a) => new Date(a.at) < t0).reverse();
    const ico = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="3.5"/><path d="M8 3v4M16 3v4M3.5 10h17M10 15.5l4.5-4.5 1.5 1.5-4.5 4.5H10z"/></svg>';
    const card = (a, past) => `<div class="mca-card${past || a.lost ? " past" : ""}${openReplies(a).length ? " has-rp" : ""}">
        <div class="mca-at"><b>${esc(dayHead(a.at))}</b><span>${esc(hhmm(a.at))}</span></div>
        <div class="mca-body"><div class="mca-co" title="${esc(a.company)}">${esc(a.company || "会社名なし")}</div>
          <div class="mca-sub">${[a.person && `${a.person} 様`, a.email, a.phone].filter(Boolean).map(esc).join("　") || "担当者名なし"}</div>
          <div class="mca-meta">${a.lost ? `<span class="lost" title="${esc(`${a.lost.by} が ${dayHead(a.lost.at)} にリスケ失注${a.lost.sf ? "（SF の商談も失注）" : ""}`)}">${esc(a.lost.why)}</span>` : ""}<span class="${a.mine ? "me" : ""}">獲得 ${esc(a.setter)}（${esc(dayHead(a.gotAt))}）</span>${fsTag(a)}${a.team ? `<span>${esc(a.team)}</span>` : ""}${a.list ? `<span>${esc(a.list)}</span>` : ""}</div>
          ${sfLine(a)}
          ${mailLine(a)}
          ${remindLine(a)}
          <div class="mca-rps" data-rps="${a.id}">${replyHtml(a)}</div>
          ${a.imp ? `<div class="mca-imp">担当者の印象：${esc(a.imp)}</div>` : ""}
          ${a.memo ? `<div class="mca-memo" title="押すと全部見られます">${esc(a.memo)}</div>` : ""}
          ${a.rec ? `<button type="button" class="mca-recb" data-arec="${a.id}" title="アポになった通話の録音と文字起こしを開く">${recIco}通話の録音を聞く</button>` : ""}</div>
        ${a.canEdit ? `<button type="button" class="mca-ed" data-apoed="${a.id}" title="カレンダーの予定を直す" aria-label="カレンダーの予定を直す">${ico}</button>` : ""}</div>`;
    // これからのアポは日ごとに見出しを付ける（今日・明日に何件あるかがひと目で分かるように）
    let lastDay = "";
    const upHtml = up.map((a) => { const h = dayHead(a.at); const dh = h !== lastDay ? `${lastDay ? "</div>" : ""}<div class="mca-day">${esc(h)}</div><div class="mca-grid">` : ""; lastDay = h; return dh + card(a, false); }).join("") + (up.length ? "</div>" : "");
    box.innerHTML = `${apoModes()}<div class="mca-bar">
        <input class="mca-q" id="mcaQ" type="search" placeholder="会社・担当・獲得者・FS・リストで探す" value="${esc(APO.q)}" autocomplete="off" />
        ${others ? `<button type="button" class="mcc-chip" id="mcaMine" aria-pressed="${APO.mine}">自分のアポだけ</button>` : ""}
        <span id="mcaRpNote" class="mca-rpnote"></span>
      </div>
      <div class="mca-h">これからのアポ<small>${up.length}件</small></div>
      ${up.length ? upHtml : `<p class="mca-empty">これからのアポはありません。MOCHICALL で「担当者接触：アポ獲得」を記録すると、ここに出ます。</p>`}
      <div class="mca-h">終わったアポ<small>${past.length}件（${APO.days === 365 ? "1年" : `${APO.days}日`}以内）</small></div>
      ${past.length ? `<div class="mca-grid">${past.map((a) => card(a, true)).join("")}</div>` : `<p class="mca-empty">この期間に終わったアポはありません。</p>`}`;
    const qi = box.querySelector("#mcaQ");
    qi.addEventListener("input", () => { APO.q = qi.value; const pos = qi.selectionStart; drawApos(); const n = $("mcaQ"); n.focus(); try { n.setSelectionRange(pos, pos); } catch {} });
    const mi = box.querySelector("#mcaMine"); if (mi) mi.addEventListener("click", () => { APO.mine = !APO.mine; ls.set("mca_mine", APO.mine ? "1" : "0"); drawApos(); });
    box.querySelectorAll(".mca-memo").forEach((m) => m.addEventListener("click", () => m.classList.toggle("open")));
    box.querySelectorAll("[data-apoed]").forEach((b) => b.addEventListener("click", () => editApoEvent(b.dataset.apoed, apoView)));
    box.querySelectorAll("[data-sfl]").forEach((b) => b.addEventListener("click", () => launchApo(b.dataset.sfl)));
    box.querySelectorAll("[data-amsend]").forEach((b) => b.addEventListener("click", () => sendApoMail(b.dataset.amsend)));
    box.querySelectorAll("[data-amdone]").forEach((b) => b.addEventListener("click", () => doneApoMail(b.dataset.amdone, true, b)));
    box.querySelectorAll("[data-amremind]").forEach((b) => b.addEventListener("click", () => sendApoRemind(b.dataset.amremind)));
    box.querySelectorAll("[data-amundo]").forEach((b) => b.addEventListener("click", () => doneApoMail(b.dataset.amundo, false, b)));
    box.querySelectorAll("[data-apofs]").forEach((b) => b.addEventListener("click", () => changeFs(b.dataset.apofs)));
    box.querySelectorAll("[data-arec]").forEach((b) => b.addEventListener("click", () => { const a = APO.items.find((x) => String(x.id) === b.dataset.arec); if (a) recDialog(a.id, { title: `${dayHead(a.gotAt)} ${hhmm(a.gotAt)}　${a.setter}　${a.company}（アポ獲得の通話）`, name: `${a.company}_アポ獲得_${String(a.gotAt).slice(0, 10)}` }); }));
    bindApoModes(box);
    fillReplies();   // 返信の欄のボタンと、上の「返信 未対応」の札
  }
  // ---- アポの録音の一覧（2026-12-01 福井さん・第6段 Item 23）----
  //   アポになった通話だけを新しい順に並べ、人（アポ獲得者）・チーム・日付・リストで絞る。録音と文字起こしはその場で開き、記録の中身（印象・ヒアリング・メモ）も見られる。
  //   FS が商談の前に聞く・インターンが手本を聞くための画面。見える範囲はサーバーが決める（server/mcaporec.js）
  const AR = { from: "", to: "", user: "", team: "", list: "", q: "", rec: ls.get("mca_reconly") === "1", j: null };
  async function apoRecView() {
    const box = $("mcApoBox"); if (!box) return;
    if (!AR.from) { const n = new Date(); AR.to = ymd(n); AR.from = ymd(new Date(n.getTime() - 29 * 86400e3)); }
    if (!AR.j) box.innerHTML = `${apoModes()}<p class="mca-empty">読み込んでいます…</p>`;
    try { AR.j = await api(`/api/mccall/apo-recs?${new URLSearchParams({ from: AR.from, to: AR.to })}`); }
    catch (e) { box.innerHTML = `${apoModes()}<p class="mca-empty">録音の一覧を読めませんでした（${esc(e.message)}）。期間を短くして、もう一度開いてください。</p>`; bindApoModes(box); return; }
    drawApoRecs();
  }
  function drawApoRecs() {
    const box = $("mcApoBox"); const j = AR.j; if (!box || !j) return;
    const q = AR.q.trim().toLowerCase();
    const list = (j.items || []).filter((a) => (!AR.user || a.setterKey === AR.user) && (!AR.team || a.team === AR.team) && (!AR.list || String(a.listId) === AR.list) && (!AR.rec || a.rec === "ok")
      && (!q || `${a.company} ${a.person} ${a.setter} ${a.fs} ${a.list}`.toLowerCase().includes(q)));
    const opt = (v, t, cur) => `<option value="${esc(v)}" ${String(cur) === String(v) ? "selected" : ""}>${esc(t)}</option>`;
    const REC_NOTE = { wait: "録音はまだ結びついていません（記録から5分ほど）", none: "Zoom に録音が無い通話です", mail: "メールからの予約（通話なし）" };
    const row = (a) => {
      const body = [a.imp && `担当者の印象：${a.imp}`, a.gate && `受付で聞けたこと：${a.gate}`, ...(a.hearing || []), a.memo && `メモ：${a.memo}`].filter(Boolean);
      return `<div class="mca-card mca-rec"><div class="mca-at"><b>${esc(dayHead(a.gotAt))}</b><span>${esc(hhmm(a.gotAt))}</span></div>
        <div class="mca-body"><div class="mca-co" title="${esc(a.company)}">${esc(a.company || "会社名なし")}</div>
          <div class="mca-sub">${[a.person && `${a.person} 様`, a.apoAt && `商談 ${dayHead(a.apoAt)} ${hhmm(a.apoAt)}`].filter(Boolean).map(esc).join("　")}</div>
          <div class="mca-meta"><span class="${a.mine ? "me" : ""}">獲得 ${esc(a.setter)}</span><span class="${a.fsMine ? "me" : ""}">${a.fs ? `FS ${esc(a.fs)}` : "FS 未定"}</span>${a.team ? `<span>${esc(a.team)}</span>` : ""}${a.list ? `<span>${esc(a.list)}</span>` : ""}</div>
          ${body.length ? `<details class="mca-recd"><summary>記録の中身（${body.length}）</summary><div>${body.map((t) => `<p>${esc(t)}</p>`).join("")}</div></details>` : ""}</div>
        ${a.canHear ? `<button type="button" class="mca-recb big" data-rrec="${a.id}">${recIco}録音・文字起こし${a.sec ? `<small>${mss(a.sec)}</small>` : ""}</button>`
          : `<span class="mca-recn">${esc(a.rec === "ok" ? "このリストは履歴を伏せているので聞けません" : REC_NOTE[a.rec] || "")}</span>`}</div>`;
    };
    box.innerHTML = `${apoModes()}<div class="mca-bar">
        <input type="date" class="mcc-sel" id="marF" value="${esc(AR.from)}" aria-label="いつから" /><span>〜</span><input type="date" class="mcc-sel" id="marT" value="${esc(AR.to)}" aria-label="いつまで" />
        <select class="mcc-sel" id="marU" aria-label="人">${opt("", "人：すべて", AR.user)}${(j.people || []).map((p) => opt(p.key, p.name, AR.user)).join("")}</select>
        <select class="mcc-sel" id="marTm" aria-label="チーム">${opt("", "チーム：すべて", AR.team)}${(j.teams || []).map((t) => opt(t, t, AR.team)).join("")}</select>
        <select class="mcc-sel" id="marL" aria-label="リスト">${opt("", "リスト：すべて", AR.list)}${(j.lists || []).map((l) => opt(l.id, l.name, AR.list)).join("")}</select>
        <button type="button" class="mcc-chip" id="marRec" aria-pressed="${AR.rec}">録音のあるものだけ</button>
        <input class="mca-q" id="marQ" type="search" placeholder="会社・担当・獲得者・FS で探す" value="${esc(AR.q)}" autocomplete="off" />
      </div>
      <div class="mca-h">アポになった通話<small>${list.length}件（録音あり ${list.filter((a) => a.rec === "ok").length}件）${j.all ? "" : "・自分が取ったアポと、自分が担当 FS のアポ"}${j.more ? "・多いので新しい500件まで" : ""}</small></div>
      ${list.length ? `<div class="mca-grid rec">${list.map(row).join("")}</div>` : `<p class="mca-empty">この条件のアポはありません。期間を広げるか、絞り込みを外してください。</p>`}`;
    bindApoModes(box);
    const go = () => { AR.from = $("marF").value; AR.to = $("marT").value; AR.j = null; apoRecView(); };
    $("marF").addEventListener("change", go); $("marT").addEventListener("change", go);
    $("marU").addEventListener("change", (e) => { AR.user = e.target.value; drawApoRecs(); });
    $("marTm").addEventListener("change", (e) => { AR.team = e.target.value; drawApoRecs(); });
    $("marL").addEventListener("change", (e) => { AR.list = e.target.value; drawApoRecs(); });
    $("marRec").addEventListener("click", () => { AR.rec = !AR.rec; ls.set("mca_reconly", AR.rec ? "1" : "0"); drawApoRecs(); });
    const qi = $("marQ"); qi.addEventListener("input", () => { AR.q = qi.value; const pos = qi.selectionStart; drawApoRecs(); const n = $("marQ"); n.focus(); try { n.setSelectionRange(pos, pos); } catch {} });
    box.querySelectorAll("[data-rrec]").forEach((b) => b.addEventListener("click", () => { const a = (j.items || []).find((x) => String(x.id) === b.dataset.rrec); if (a) recDialog(a.id, { title: `${dayHead(a.gotAt)} ${hhmm(a.gotAt)}　${a.setter}　${a.company}（アポ獲得の通話）`, name: `${a.company}_アポ獲得_${String(a.gotAt).slice(0, 10)}` }); }));
  }
  // 担当 FS の札（2026-11-30 福井さん「アポイント画面で担当 FS を編集できるようにして」）。変えられる人には押せる札にする
  const penIco = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 19h3.5L18 9.5a2.5 2.5 0 0 0-3.5-3.5L5 15.5z"/></svg>';
  function fsTag(a) {
    const t = a.fs ? `FS ${a.fs}` : "FS 未定";
    if (!a.canFs || !(APO.fsList || []).length) return `<span class="${a.fsMine ? "me" : ""}">${esc(t)}</span>`;
    return `<button type="button" class="mca-fs${a.fsMine ? " me" : ""}" data-apofs="${a.id}" title="担当 FS を変える">${esc(t)}${penIco}</button>`;
  }
  // 担当 FS を選び直す。変えると、カレンダーの予定（前の FS の予定を消して新しい FS に作る）・知らせ・SF の商談の所有者（立ち上げ済みなら）もそろえる
  function changeFs(id) {
    const a = APO.items.find((x) => String(x.id) === String(id)); if (!a) return;
    const list = APO.fsList || [];
    const html = `<p class="mcc-note">${esc(a.company || "")}　${esc(dayHead(a.at))} ${esc(hhmm(a.at))}</p>
      <div class="mca-fsl" role="radiogroup" aria-label="担当 FS">${list.map((c) => `<label><input type="radio" name="mcaFs" value="${esc(c.email)}" ${c.email === a.fsEmail ? "checked" : ""} /><span>${esc(c.name)}${c.email === a.fsEmail ? "（いまの担当）" : ""}</span>${c.team ? `<small>${esc(c.team)}</small>` : ""}</label>`).join("")}</div>
      ${a.sf && a.sf.state === "ok" ? '<p class="mcc-note">SF の商談は立ち上げ済みなので、商談の所有者も新しい FS に変えます。</p>' : ""}`;
    dialog("担当 FS を変える", "前の FS のカレンダーの予定は消し、新しい FS に同じ予定を作って Chat で知らせます。お客様には何も送りません。", "変える", async (w) => {
      const pick = w.querySelector("input[name=mcaFs]:checked");
      if (!pick) throw new Error("新しい担当 FS を選んでください");
      if (pick.value === a.fsEmail) throw new Error("いまの担当と同じです。別の人を選んでください");
      const r = await post(`/api/mccall/logs/${id}/apo-fs`, { email: pick.value });
      toast([r.note, ...(r.warn || [])].filter(Boolean).join("／"));
      apoView();
    }, html);
  }
  // SF の商談の立ち上げの様子（2026-11-26 福井さん「アポとったら自動で商談立ち上げる」）。
  //   済み＝商談へのリンク／待ち＝自動で立ち上げる時刻／できなかった・昔のアポ＝理由と「立ち上げる」ボタン
  const sfIco = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V6M6.5 11.5 12 6l5.5 5.5"/></svg>';
  function sfLine(a) {
    const s = a.sf || {};
    const btn = a.canLaunch && s.state !== "ok" && s.state !== "wait" ? `<button type="button" class="mca-sfb" data-sfl="${a.id}">${sfIco}立ち上げる</button>` : "";
    if (s.state === "ok") return `<div class="mca-sf ok">${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">SF 商談 立ち上げ済み</a>` : "<span>SF 商談 立ち上げ済み</span>"}${s.note ? `<small>${esc(s.note)}</small>` : ""}${s.warn ? `<small class="warn">${esc(s.warn)}</small>` : ""}</div>`;
    if (s.state === "wait") return `<div class="mca-sf wait"><span>SF 商談は ${esc(hhmm(s.at))} ごろ自動で立ち上げます</span></div>`;
    if (s.state === "ng") return `<div class="mca-sf ng"><span>SF 商談を立ち上げられませんでした</span><small>${esc(s.reason || "")}</small>${btn}</div>`;
    return `<div class="mca-sf"><span>SF 商談：自動の立ち上げより前のアポです</span>${btn}</div>`;
  }
  // 先方への案内メールを送ったか（2026-11-30 福井さん「案内メールの送信有無をアポイントのサイドバーから見れるように」）。
  //   ふつうはアポを取った人の Gmail から自動で送ってある。送れずに下書きになったものは、送ったかをサーバーが Gmail を見て返す（/api/mccall/apos の mail）
  const mailIco = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5.5" width="17" height="13" rx="3"/><path d="m4.5 7.5 7.5 5.5 7.5-5.5"/></svg>';
  // 「送る」「対応済にする」（2026-12-03 福井さん）：先方へ何も出ていないアポ（送れなかった・下書きが消された）は、これからの商談ならカードから送れる。
  //   手で送った・ほかの方法で伝えたなら「対応済にする」で赤い表示を消す。押せるのは取った本人・担当の FS・管理者（canLaunch と同じ決まり）
  const okIco = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
  function mailLine(a) {
    const m = a.mail; if (!m) return "";
    const to = m.to ? `<small>宛先 ${esc(m.to)}</small>` : "";
    const sendB = a.canLaunch && (m.state === "ng" || m.state === "gone") && new Date(a.at).getTime() > Date.now() ? `<button type="button" class="mca-sfb" data-amsend="${a.id}">${mailIco}送る</button>` : "";
    const doneB = a.canLaunch ? `<button type="button" class="mca-sfb" data-amdone="${a.id}">${okIco}対応済にする</button>` : "";
    const btns = sendB || doneB ? `<span class="mca-mlb">${sendB}${doneB}</span>` : "";
    if (m.state === "sent") return `<div class="mca-sf ok mca-ml">${mailIco}<span>案内メール 送信済み（${esc(dayHead(m.at))} ${esc(hhmm(m.at))}）</span>${to}</div>`;
    if (m.state === "manual") return `<div class="mca-sf ok mca-ml">${mailIco}<span>案内メール 手動で対応済み</span><small>${esc(m.by || "")}${m.at ? `　${esc(dayHead(m.at))} ${esc(hhmm(m.at))}` : ""}${a.canLaunch ? `　<button type="button" class="mca-mlundo" data-amundo="${a.id}">戻す</button>` : ""}</small></div>`;
    // なぜ送られていないか（why）と、下書きがだれの Gmail にあるか（where）。前は「下書きのまま」としか出ず、原因が分からなかった（2026-12-10 福井さん）
    const why = m.why ? `<small class="warn">${esc(m.why)}</small>` : "";
    const where = m.where ? `${esc(m.where)}さんの Gmail` : "Gmail";
    if (m.state === "draft") return `<div class="mca-sf ng mca-ml">${mailIco}<span>案内メール 未送信（${where}に下書きのまま）</span>${why}${to}${btns}</div>`;
    if (m.state === "gone") return `<div class="mca-sf ng mca-ml">${mailIco}<span>案内メール 送らずに下書きが消されました</span>${why}<small>手で案内を送ったか確かめてください（下書きがあったのは ${where}）</small>${btns}</div>`;
    if (m.state === "ng") return `<div class="mca-sf ng mca-ml">${mailIco}<span>案内メールを送れませんでした</span><small>${esc(m.reason || "理由が記録に残っていません")}</small>${btns}</div>`;
    return `<div class="mca-sf mca-ml">${mailIco}<span>案内メール 送ったか確かめられませんでした</span>${why}<small>${m.where ? `${esc(m.where)}さん` : "下書きを作った人"}の Google 連携（Gmail の許可）を確かめてください</small>${btns}</div>`;
  }
  // 送る前に、送る人・宛先・件名・本文を見せる（先方へ出るメールは取り消せないので）
  async function sendApoMail(id) {
    let p; try { p = await post(`/api/mccall/logs/${id}/apo-mail/send`, { dryRun: true }); } catch (e) { toast(e.message); return; }
    if (!p.to) { toast(`お客様のメールアドレスが見つかりません${p.why ? `（${p.why}）` : ""}。手で送ったら「対応済にする」を押してください`); return; }
    const rows = [["送る人", `${p.from}（${p.fromEmail}）の Gmail`], ["宛先", p.to], p.cc ? ["CC（担当 FS）", `${p.fsName}（${p.cc}）`] : null, ["件名", p.subject]].filter(Boolean);
    const stop = !p.google ? `${p.from}さんの Google 連携が無いので送れません（設定 → 外部連携 → Google）` : p.noRoom ? `${p.fsName}さんの会議室 URL（設定 → 登録リンク）が無いので送れません`
      : (p.missing || []).length ? `型どおりに作るための情報が足りないので送れません：${p.missing.join("・")}（「アポの案内メール」の画面で管理者が入れられます）` : "";
    dialog("案内メールを送る", "先方へ当日の案内を送ります。送ったメールは取り消せません。宛先と中身を確かめてから送ってください。", "送る", async () => {
      const r = await post(`/api/mccall/logs/${id}/apo-mail/send`, {});
      toast(`${r.to} に案内メールを送りました`); apoView();
    }, `<dl class="mca-sfplan">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v || "")}</dd>`).join("")}</dl>${stop ? `<p class="mcc-note" style="color:#B4441F">${esc(stop)}</p>` : ""}
      <pre style="white-space:pre-wrap;border:1px solid var(--c-line,#d0ddd8);border-radius:8px;padding:8px;margin:0;max-height:280px;overflow:auto;font-family:inherit;font-size:12.5px">${esc(p.bodyText || "")}</pre>`);
  }
  // 前日リマインド（2026-12-15 福井さん）：商談の前の日の朝8時に、アポを取った人の Gmail から先方へ自動で送る（担当 FS は CC）。
  //   カードには、送った・送れなかった（理由）・いつ送る予定か・送らない理由を出す。送れなかったものは、これからの商談ならカードから送り直せる
  function remindLine(a) {
    const r = a.remind; if (!r) return "";
    if (r.state === "sent") return `<div class="mca-sf ok mca-ml">${mailIco}<span>前日リマインド 送信済み（${esc(dayHead(r.at))} ${esc(hhmm(r.at))}）</span>${r.to ? `<small>宛先 ${esc(r.to)}</small>` : ""}</div>`;
    if (r.state === "ng") {
      const b = a.canLaunch && new Date(a.at).getTime() > Date.now() ? `<span class="mca-mlb"><button type="button" class="mca-sfb" data-amremind="${a.id}">${mailIco}送り直す</button></span>` : "";
      return `<div class="mca-sf ng mca-ml">${mailIco}<span>前日リマインドを送れませんでした</span><small>${esc(r.why || "理由が記録に残っていません")}</small>${b}</div>`;
    }
    if (r.state === "plan") return new Date(a.at).getTime() > Date.now() ? `<div class="mca-sf mca-ml">${mailIco}<span>前日リマインド ${esc(dayHead(r.at))} ${esc(hhmm(r.at))} に自動で送ります</span></div>` : "";
    // 送らないもの：商談が終わったアポには出さない（終わったアポで「送りません」と並ぶと紛らわしいため）
    return new Date(a.at).getTime() > Date.now() ? `<div class="mca-sf mca-ml">${mailIco}<span>前日リマインドは送りません</span><small>${esc(r.why || "")}</small></div>` : "";
  }
  function sendApoRemind(id) {
    const a = (APO.items || []).find((x) => String(x.id) === String(id));
    dialog("前日リマインドを送り直す", `${a ? `${a.company} の商談（${dayHead(a.at)} ${hhmm(a.at)}）について、` : ""}アポを取った人の Gmail から、先方へ前日リマインドを送ります（担当 FS は CC）。先方に届くメールなので、取り消せません。`, "送る", async () => {
      // 送れなかったときは窓に理由を出す（dialog が受け取って表示する）
      await post(`/api/mccall/logs/${id}/apo-remind/send`, {});
      toast("前日リマインドを送りました"); apoView();
    });
  }
  async function doneApoMail(id, done, b) {
    b.disabled = true;
    try { await post(`/api/mccall/logs/${id}/apo-mail/done`, { done }); toast(done ? "案内メールを対応済みにしました" : "対応済みを戻しました"); apoView(); }
    catch (e) { toast(e.message); b.disabled = false; }
  }
  // 立ち上げは SF で取り消せないので、先に何を入れるか（dryRun）を見せて、確かめてから立ち上げる
  async function launchApo(id) {
    let p;
    try { p = await post(`/api/mccall/logs/${id}/sf-launch`, { dryRun: true }); } catch (e) { toast(e.message); return; }
    if (p.done) { toast("この商談はもう立ち上げてあります"); apoView(); return; }
    if (!p.ok) { toast(p.reason || "立ち上げられませんでした"); apoView(); return; }
    const rows = [["商談名", p.oppName], ["所有者（担当 FS）", p.fs], ["主キャンペーンソース", p.src], p.intern ? ["インターン生", p.intern] : null].filter(Boolean);
    dialog("SF の商談を立ち上げる", "リードをコンバートして商談を作ります。SF では取り消せません。", "立ち上げる", async () => {
      const r = await post(`/api/mccall/logs/${id}/sf-launch`, {});
      if (!r.ok) throw new Error(r.reason || "立ち上げられませんでした");
      toast(r.note || `立ち上げました：${r.oppName || ""}`); apoView();
    }, `<dl class="mca-sfplan">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v || "")}</dd>`).join("")}</dl>${(p.warn || []).length ? `<p class="mcc-note" style="color:#B4441F">${esc(p.warn.join("／"))}</p>` : ""}`);
  }
  window.mcApoView = apoView;
})();
