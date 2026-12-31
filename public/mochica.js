// kinbot の MOCHICA の箱（2026-11-12 田中さん：DOC を壊さずに別の箱。色は緑っぽい水色）
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const api = async (u, o = {}) => { const r = await fetch(u, { credentials: "include", headers: { "content-type": "application/json" }, ...o }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
  const TITLES = { home: "ホーム", mtg: "商談", list: "リスト管理", call: "MOCHICALL", intern: "インターン生", apo: "アポイント", cust: "顧客リスト", dash: "ダッシュボード", ai: "AI利用状況", mail: "メール一斉配信", form: "フォーム営業", doc: "DOC の議事録", settings: "設定" };
  // MOCHICALL だけの人（インターン）が開ける画面。アポイントは、自分が取ったアポだけがサーバから返るので開けてよい（2026-11-30 福井さん）
  //   「インターン生」は、自分とほかの人の進捗と、公開したコンテンツだけが返る（2026-12-25 福井さん）
  const MC_CALL_ONLY_OK = ["call", "intern", "apo", "settings"];
  const go = (k) => {
    // Chat のアポ禁の申請の URL（#call/ban/申請番号）：架電の画面を開いて、申請の窓を出す（2026-12-07 福井さん）
    let banId = 0; { const m = /^call\/ban\/(\d+)$/.exec(k || ""); if (m) { banId = +m[1]; k = "call"; } }
    if (banId) setTimeout(() => { if (window.mcBanOpen) window.mcBanOpen(banId); }, 300);
    // 「禁止ではない」の確認依頼の URL（#call/banok/番号）：同じく架電の画面を開いて、確認の窓を出す（2026-12-09 福井さん）
    let banOkId = 0; { const m = /^call\/banok\/(\d+)$/.exec(k || ""); if (m) { banOkId = +m[1]; k = "call"; } }
    if (banOkId) setTimeout(() => { if (window.mcBanOkOpen) window.mcBanOkOpen(banOkId); }, 300);
    if (!TITLES[k] || k === "home") k = "mtg";   // ホームは一旦しまっている（2026-11-15）
    if (window.__mcCallOnly && !MC_CALL_ONLY_OK.includes(k) && !(k === "list" && window.__mcListOpen)) k = "call";   // インターンは架電・自分のアポ（と自分の設定）だけ（2026-11-16・11-18・11-30）。管理者が開いた人はリスト管理（自分のリスト）も（2026-12-09）
    document.querySelectorAll("[data-pane]").forEach((p) => { p.hidden = p.dataset.pane !== k; });
    document.querySelectorAll(".side-item[data-go]").forEach((a) => a.classList.toggle("active", a.dataset.go === k));
    $("mcTitle").textContent = TITLES[k]; if (location.hash !== "#" + k) history.replaceState(null, "", "#" + k);
    if ($("mcWip")) $("mcWip").hidden = true;   // 「準備中」はどの画面にも出さない。リスト管理も毎日使っているので外した（2027-01-01 福井さん）。アポイントは 2026-11-26 に外してある
    if ($("mcHeadList") && k !== "list") $("mcHeadList").hidden = true;
    if ($("mcHeadCall")) $("mcHeadCall").hidden = k !== "call";   // MOCHICALL の数字とキー操作はヘッダーに（2026-11-23 田中さん）   // リスト管理の帯（探す・ボタン）はリスト管理のときだけ   // 商談・架電は使える状態なので「準備中」を出さない（商談 2026-11-16・架電 2026-11-17）
    // 設定は kinbot と同じ画面を中に開く（開いたときに初めて読む）（2026-11-14）
    if (k === "settings") { const f = $("mcSetFrame"); if (f && !f.getAttribute("src")) { mcGoogleLinkOut(f); f.setAttribute("src", f.dataset.src); } }
    // ダッシュボードも開いたときに初めて読む（SF などを読むので、使わない人に待ち時間をかけない）（2026-11-17）
    if (k === "dash") { const f = $("mcDashFrame"); if (f && !f.getAttribute("src")) f.setAttribute("src", f.dataset.src); }
    if (k === "ai" && window.mcAiUse) window.mcAiUse.render($("mcAiBox"));   // AI利用状況（管理者だけ・2026-12-22 福井さん）
    if (k === "mail" && window.mcBulk) window.mcBulk.render($("mcMailBox"), "mail");   // メール一斉配信（2026-12-24 福井さん）
    if (k === "form" && window.mcBulk) window.mcBulk.render($("mcFormBox"), "form");   // フォーム営業（2026-12-24 福井さん）
    if (k === "intern" && window.mcIntern) window.mcIntern.render($("mcInternBox"));   // インターン生の進捗・コンテンツ（2026-12-25 福井さん）
    if (k === "mtg") loadMeetings();
    // リスト管理を開けない人（インターン生）で管理者が開いた人は、自分の担当の会社だけの表（public/mcmylist.js）を出す（2026-12-09 福井さん）
    const mine = k === "list" && !!window.__mcCallOnly;
    if ($("mcBalesView")) $("mcBalesView").hidden = mine; if ($("mcMyList")) $("mcMyList").hidden = !mine;
    if (mine) { if ($("mcWip")) $("mcWip").hidden = true; if ($("mcHeadList")) $("mcHeadList").hidden = true; if (window.mcMyList) window.mcMyList.view($("mcMyList")); }
    else if (k === "list" && window.mcBalesView) window.mcBalesView();   // Bales のリスト（2026-11-15）
    if (k === "call" && window.mcCallView) window.mcCallView();
    if (k === "cust" && window.mcCustView) window.mcCustView();   // 顧客リスト（MOCHICA を使っている会社）（2026-11-30 福井さん）
    if (k === "apo" && window.mcApoView) window.mcApoView();   // MOCHICALL で取ったアポの一覧（2026-11-26 福井さん）   // 架電（2026-11-16 新しく作成）
    { const hr = $("mcHeadR"); if (hr) hr.hidden = k !== "mtg"; }
  };
  document.querySelectorAll("[data-go]").forEach((a) => a.addEventListener("click", () => go(a.dataset.go)));
  // 設定の中の「Google連携」は別のタブで開く（2026-11-30 福井さん）。
  // Google のログイン画面は、ほかのページの枠の中では開けない決まりなので、枠の中で押すと
  // 「接続が拒否されました」のエラー画面になっていた（設定を MOCHICA の中でしか開けないインターン生がつなげなかった）。
  // つないで戻ってきたら、設定の枠を読み直して「連携済み」を出す。
  function mcGoogleLinkOut(f) {
    let opened = false;
    f.addEventListener("load", () => {
      try {
        f.contentDocument.addEventListener("click", (e) => {
          const a = e.target.closest && e.target.closest('a[href^="/auth/google"]');
          if (!a) return;
          e.preventDefault();
          opened = true;
          window.open(a.getAttribute("href"), "_blank", "noopener");
        }, true);
      } catch {}
    });
    window.addEventListener("focus", () => {
      if (!opened) return;
      opened = false;
      try { f.contentWindow.location.reload(); } catch {}
    });
  }
  // サイドバーを開く・閉じる（2026-11-23 福井さん）。閉じるとアイコンだけの細い帯になる。
  //   一度押したら、その選び方を覚えておく（どの画面でも同じ）。まだ押していない人は、今までどおりテレアポ中だけ自動でたたむ
  {
    const KEY = "mc_side"; const pref = () => { try { return localStorage.getItem(KEY) || ""; } catch { return ""; } };
    const sync = () => {
      const p = pref(); const mini = p ? p === "mini" : document.body.classList.contains("mcc-calling");
      document.body.classList.toggle("mc-side-mini", mini);
      const b = $("mcSideBtn"); if (b) { b.setAttribute("aria-expanded", String(!mini)); b.title = mini ? "メニューを開く" : "メニューを閉じる"; b.querySelector(".side-label").textContent = "メニューを閉じる"; }
    };
    window.mcSideSync = sync;
    const nav = document.querySelector(".sidebar"); const brand = nav && nav.querySelector(".side-brand");
    if (brand) {
      const b = document.createElement("button"); b.type = "button"; b.id = "mcSideBtn"; b.className = "side-item mc-side-btn";
      b.innerHTML = '<svg class="mc-side-chev" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg><span class="side-label"></span>';
      b.addEventListener("click", () => { const mini = !document.body.classList.contains("mc-side-mini"); try { localStorage.setItem(KEY, mini ? "mini" : "full"); } catch {} sync(); });
      brand.after(b);
    }
    // たたんだ間は文字を隠すので、項目の名前は指を置くと出るようにする
    document.querySelectorAll(".sidebar .side-item").forEach((a) => { if (!a.title) a.title = (a.textContent || "").trim(); });
    sync();
  }
  window.addEventListener("hashchange", () => go(location.hash.slice(1)));
  async function loadHome() {
    try { const d = await api("/api/mochica/summary");
      const st = (x) => x ? '<b class="ok">つながっています</b>' : '<b class="ng">まだつないでいません</b>';
      $("mcCards").innerHTML = `<div class="mc-card"><small>MOCHICA のメンバー</small><b>${d.members.length}<span style="font-size:13px"> 人</span></b></div>
        <div class="mc-card"><small>この7日の商談（kinbot で録画）</small><b>${d.meetings7}<span style="font-size:13px"> 件</span></b></div>
        <div class="mc-card"><small>MiiTel</small>${st(d.miitel)}</div><div class="mc-card"><small>Bales Cloud</small>${st(d.bales)}</div>`;
      $("mcMembers").innerHTML = d.members.length ? d.members.map((m) => `<span class="mc-tag" style="margin:0 6px 6px 0">${esc(m)}</span>`).join("") : "まだ MOCHICA のメンバーが決まっていません。";
    } catch (e) { $("mcCards").innerHTML = `<div class="mc-card"><small>読めませんでした：${esc(e.message)}</small></div>`; }
  }
  // ===== 商談（MiiTel）：左に商談のカード、右に中身（kinbot の商談履歴と同じ作りを水色で）（2026-11-12）=====
  let mtHidden = 0;   // MOCHICA のメンバーが参加していないので出していない会議の数（2026-11-16）
  let mtAll = [], mtSel = "";
  const jst = (v) => v ? new Date(new Date(v).getTime() + 9 * 3600000) : null;
  const dkey = (v) => { const d = jst(v); return d ? d.toISOString().slice(0, 10) : ""; };
  const hm = (v) => { const d = jst(v); return d ? d.toISOString().slice(11, 16) : ""; };
  const md = (v) => { const d = jst(v); return d ? `${d.getUTCMonth() + 1}/${d.getUTCDate()}` : ""; };
  const wk = (v) => { const d = jst(v); return d ? "日月火水木金土"[d.getUTCDay()] : ""; };
  let mtHost = null;   // 選んだ担当（null＝担当のカードの一覧）
  let mtCo = null;     // 選んだ会社（null＝その担当の会社のカードの一覧）（2026-11-14 田中さん「会社カードを作って」）
  const coKey = (m) => coOf(m) || "（会社名なし）";
  const coIni = (c) => String(c).replace(/^(株式会社|有限会社|合同会社|一般社団法人|一般財団法人|社会福祉法人|医療法人|学校法人)/, "").replace(/^（|）$/g, "").trim().slice(0, 1) || "社";
  // 商談者：MiiTel の参加者のうち kinbot のアカウントの人を先に使う（2026-11-14 田中さん）。無ければカレンダー、主催者の順
  const hostOf = (m) => (m.rep && m.rep.name) || (m.cal && m.cal.ownerName) || (String(m.host || "").trim() && String(m.host).trim() !== "オーナー" ? String(m.host).trim() : "") || "（担当なし）";
  // 参加した kinbot の人が何人もいるときは、その全員の担当のカードに同じ商談を出す（2026-11-14 田中さん「福井聖の参加した MiiTel が読み込まれていない」）
  const hostsOf = (m) => (Array.isArray(m.reps) && m.reps.length ? m.reps.map((r) => r.name).filter(Boolean) : [hostOf(m)]);
  const titleOf = (m) => (m.cal && m.cal.title) || m.title || "（題名なし）";
  const coOf = (m) => (m.cal && m.cal.company && m.cal.company !== "(無題)" ? m.cal.company : "");
  function mtDraw() {
    const box = $("mtList"); if (!box) return;
    const q = String(($("mtQ") || {}).value || "").trim().toLowerCase();
    const need = mtAll.filter((m) => !m.transcript_len && !m.has_tr).length; const rb = $("mtRead");
    if (rb && !rb.disabled) { rb.hidden = false; rb.textContent = "MiiTel から今すぐ読む"; }
    if (!mtAll.length) { $("mtCount").textContent = "0件"; box.innerHTML = '<div class="mc-note" style="padding:10px">まだありません。上の「MiiTel から会議を読み込む」を押すと、MiiTel の会議履歴から読み込みます。</div>'; return; }
    // ① 担当のカード（kinbot の商談履歴と同じ）
    // ヘッダーで探したときは、担当をまたいで商談を出す（2026-11-14 田中さん：検索はヘッダーで）
    if (mtHost == null && !q) {
      const by = new Map(); for (const m of mtAll) for (const h of hostsOf(m)) { const v = by.get(h) || { n: 0, tr: 0, last: "" }; v.n++; if (m.transcript_len || m.has_tr) v.tr++; const at = m.started_at || m.received_at || ""; if (at > v.last) v.last = at; by.set(h, v); }
      const hs = [...by.entries()].filter(([h]) => !q || h.toLowerCase().includes(q)).sort((a, b) => b[1].n - a[1].n || String(b[1].last).localeCompare(String(a[1].last)));
      $("mtCount").textContent = `${hs.length}人・${mtAll.length}商談`; $("mtCount").title = mtHidden ? `MOCHICA のメンバーが参加していない会議 ${mtHidden}件は出していません` : "";
      box.innerHTML = hs.map(([h, v]) => `<div class="mt-pcard" data-host="${esc(h)}"><span class="av">${esc(h.replace(/^（|）$/g, "").slice(0, 1))}</span><span class="nm"><b>${esc(h)}</b><small>${v.n}商談${v.tr ? `・文字起こし${v.tr}` : ""}${v.last ? `・最新 ${md(v.last)}` : ""}</small></span><span class="go">›</span></div>`).join("") || '<div class="mc-note" style="padding:10px">見つかりませんでした</div>';
      box.querySelectorAll("[data-host]").forEach((el) => el.addEventListener("click", () => { mtHost = el.dataset.host; mtCo = null; const qi = $("mtQ"); if (qi) qi.value = ""; mtSel = ""; mtDraw();
        // 担当を選んだだけでは商談を開かない。会社カード → その会社の商談、の順で開く（2026-11-15 田中さん）
        const mm = $("mtMain"); if (mm) mm.innerHTML = '<div class="mt-empty">左の会社カードを選ぶと、その会社の商談が出ます。</div>'; }));
      return;
    }
    // ② その担当の会社のカード（カレンダーの【】の予定のタイトルから会社名を読む）
    const all = mtHost == null;
    if (!all && mtCo == null && !q) {
      const mine = mtAll.filter((m) => hostsOf(m).includes(mtHost));
      const by = new Map(); for (const m of mine) { const k = coKey(m); const v = by.get(k) || { n: 0, last: "", sf: false }; v.n++; const at = m.started_at || m.received_at || ""; if (at > v.last) v.last = at; if ((m.cal && m.cal.sf && (m.cal.sf.leadId || m.cal.sf.accountId)) || m.cosf) v.sf = true; by.set(k, v); }
      const cs = [...by.entries()].sort((a, b) => (a[0] === "（会社名なし）") - (b[0] === "（会社名なし）") || String(b[1].last).localeCompare(String(a[1].last)));
      $("mtCount").textContent = `${cs.filter(([k]) => k !== "（会社名なし）").length}社・${mine.length}商談`;
      box.innerHTML = `<button type="button" class="mt-back" data-back>‹ 担当一覧</button><div class="mt-who"><span class="av">${esc(mtHost.replace(/^（|）$/g, "").slice(0, 1))}</span><b>${esc(mtHost)}</b><small>${cs.length}社・${mine.length}商談</small></div>` +
        cs.map(([k, v]) => `<div class="mt-pcard mt-cocard${k === "（会社名なし）" ? " none" : ""}" data-co="${esc(k)}"><span class="av">${esc(coIni(k))}</span><span class="nm"><b>${esc(k)}</b><small>${v.n}商談${v.last ? `・最新 ${md(v.last)}` : ""}</small>${k === "（会社名なし）" ? "" : `<span class="mt-cotags"><span class="acard-sf acard-sf-load" data-cosf="${esc(k)}">SF確認中…</span><span class="mt-cshare" data-cshare="${esc(k)}" role="button" tabindex="0" title="案件共有（社内の案件共有_申請フォーム）">案件共有</span></span>`}</span><span class="go">›</span></div>`).join("");
      box.querySelector("[data-back]").addEventListener("click", () => { mtHost = null; mtCo = null; mtDraw(); });
      box.querySelectorAll("[data-co]").forEach((el) => el.addEventListener("click", () => { mtCo = el.dataset.co; mtSel = ""; mtDraw(); mtCompany(mtCo); }));
      // 案件共有（kinbot の商談履歴と同じ下書きの窓）と、SF の札（2026-11-14 田中さん）
      box.querySelectorAll("[data-cshare]").forEach((el) => { const go2 = (ev) => { ev.stopPropagation(); ev.preventDefault(); mtCaseShare(el.dataset.cshare); }; el.addEventListener("click", go2); el.addEventListener("keydown", (ev) => { if (ev.key === "Enter") go2(ev); }); });
      mtCoSfTags(box, cs.map(([k]) => k));
      return;
    }
    // ③ その会社の商談（日ごと）。探したときは担当や会社をまたいで出す
    const list = mtAll.filter((m) => all || (hostsOf(m).includes(mtHost) && (q || mtCo == null || coKey(m) === mtCo))).filter((m) => !q || `${titleOf(m)} ${coOf(m)} ${m.participants || ""} ${all ? hostsOf(m).join(" ") : ""}`.toLowerCase().includes(q));
    $("mtCount").textContent = `${list.length}件`;
    let last = ""; let html = all
      ? `<div class="mt-who"><b>「${esc(q)}」で探した商談</b><small>${list.length}件</small></div>${list.length ? "" : '<div class="mc-note" style="padding:10px">見つかりませんでした。</div>'}`
      : mtCo != null && !q
        ? `<button type="button" class="mt-back" data-backco>‹ ${esc(mtHost)} の会社一覧</button><div class="mt-who mt-who-co" data-coov title="会社の概要を開く"><span class="av">${esc(coIni(mtCo))}</span><b>${esc(mtCo)}</b><small>${list.length}商談</small><span class="go">会社の概要 ›</span></div>`
        : `<button type="button" class="mt-back" data-back>‹ 担当一覧</button><div class="mt-who"><span class="av">${esc(mtHost.replace(/^（|）$/g, "").slice(0, 1))}</span><b>${esc(mtHost)}</b><small>${list.length}商談</small></div>`;
    for (const m of list) {
      const at = m.started_at || m.received_at; const k = dkey(at);
      if (k !== last) { html += `<div class="mt-day">${md(at)}（${wk(at)}）</div>`; last = k; }
      html += `<div class="mt-card${m.id === mtSel ? " on" : ""}" data-mt="${esc(m.id)}"><div class="t">${esc(coOf(m) || titleOf(m))}</div>${coOf(m) ? `<div class="m" style="margin-top:1px"><span>${esc(titleOf(m))}</span></div>` : ""}<div class="m"><span>${hm(at)}</span>${all ? `<span>${esc(hostsOf(m).join("・"))}</span>` : ""}${m.duration_sec ? `<span>${Math.round(m.duration_sec / 60)}分</span>` : ""}</div><div class="tags">${m.transcript_len || m.has_tr ? '<span class="mt-tag">文字起こしあり</span>' : '<span class="mt-tag none">文字起こし待ち</span>'}${m.has_video ? '<span class="mt-tag">録画あり</span>' : ""}</div></div>`;   // SF の結びつきのタグは出さない。SF は会社のカードで扱う（2026-11-15 田中さん）
    }
    box.innerHTML = html;
    { const bk = box.querySelector("[data-back]"); if (bk) bk.addEventListener("click", () => { mtHost = null; mtCo = null; const qi = $("mtQ"); if (qi) qi.value = ""; mtDraw(); }); }
    { const bc = box.querySelector("[data-backco]"); if (bc) bc.addEventListener("click", () => { mtCo = null; mtDraw(); }); }
    { const ov = box.querySelector("[data-coov]"); if (ov) ov.addEventListener("click", () => { mtSel = ""; mtDraw(); mtCompany(mtCo); }); }
    box.querySelectorAll("[data-mt]").forEach((el) => el.addEventListener("click", () => mtOpen(el.dataset.mt)));
  }
  // Bales のリストの画面から使う：MOCHICA の商談がある会社の名前／その会社カードを開く（2026-11-15）
  window.mcMeetingCompanies = async () => { if (!mtAll.length) await loadMeetings(); return [...new Set(mtAll.map((m) => coOf(m)).filter(Boolean))]; };
  // リストの会社まとめに、その会社の MiiTel の商談を出すため（2026-11-20 福井）。会社名の合わせ方は呼ぶ側が決める
  window.mcMeetingsOf = async (match) => { if (!mtAll.length) await loadMeetings(); return mtAll.filter((m) => match(coOf(m))).map((m) => ({ co: coKey(m), at: m.started_at || m.received_at || "", title: titleOf(m), host: hostsOf(m).join("・") })).sort((a, b) => String(b.at).localeCompare(String(a.at))); };
  window.mcOpenCompany = async (co) => { go("mtg"); if (!mtAll.length) await loadMeetings(); const m = mtAll.find((x) => coKey(x) === co); mtHost = m ? (hostsOf(m)[0] ?? null) : null; mtCo = co; mtSel = ""; mtDraw(); mtCompany(co); };
  async function loadMeetings() {
    try { const d = await api("/api/mochica/miitel/meetings"); mtHidden = d.hidden || 0; mtAll = (d.items || []).filter((m) => String(m.title || "").trim() || m.started_at || m.transcript_len); mtDraw(); }
    catch (e) { const b = $("mtList"); if (b) b.textContent = "読めませんでした：" + e.message; }
  }
  // ===== 商談の段階：録画の下に帯と一覧を出す（kinbot の商談履歴と同じ作り・同じ色）（2026-11-14）=====
  const PHASE_COLOR = { "アイスブレイク": "#cfe7dd", "ヒアリング": "#5DCAA5", "提案・説明": "#1d9e75", "デモ": "#17b39a", "質疑・懸念": "#e0b25e", "価格・条件": "#d99114", "クロージング": "#0d5b47", "次回調整": "#8fb8ab", "雑談": "#c9c7bd" };
  const mmss = (sec) => { const x = Math.max(0, Math.round(Number(sec) || 0)); return Math.floor(x / 60) + ":" + String(x % 60).padStart(2, "0"); };
  const chOpen = () => { try { return localStorage.getItem("kinbot_ch_open") !== "0"; } catch { return true; } };
  function mtChapters(id, tr, chapters0, durSec, rep) {
    const wrap = $("mtCh"); if (!wrap) return;
    let chapters = Array.isArray(chapters0) ? chapters0 : [];
    const ve = () => $("mtVideo");
    const total = () => { const v = ve(); const d = v && v.duration; return (d && isFinite(d) && d > 1) ? d : (durSec || 0); };
    const timesOf = () => { const T = total(); return chapters.map((c) => { const has = typeof c.start === "number" && isFinite(c.start); const st = has ? c.start : Math.round((c.ratioStart || 0) * T); const en = has && typeof c.end === "number" ? c.end : Math.round((c.ratioEnd || 1) * T); return { start: st, end: Math.max(st + 1, en) }; }); };
    const seek = (sec) => { const v = ve(); if (!v) return; try { v.currentTime = Math.max(0, sec || 0); } catch {} const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); };
    const make = async (force) => {
      wrap.innerHTML = '<div class="ch-loading">商談の段階に分けています…</div>';
      try { const r = await fetch(`/api/mochica/miitel/meetings/${encodeURIComponent(id)}/chapters`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ tr, rep, force: !!force }) });
        const d = await r.json().catch(() => ({})); if (!r.ok) { const er = new Error(d.error || "段階に分けられませんでした。もう一度お試しください。"); er.detail = d.detail || ""; throw er; } chapters = d.chapters || [];
        if (!chapters.length) { wrap.innerHTML = d.reason ? `<div class="mc-note" style="font-size:12px">${esc(d.reason)}</div>` : ""; return; } draw();
      } catch (e) {
        // ボタンの中に長いエラーを入れない（2026-11-23 福井さん）。理由は短い1行で、くわしい中身はマウスを乗せたときだけ
        wrap.innerHTML = `<div class="mc-note" style="font-size:12px;margin-bottom:6px"${e.detail ? ` title="${esc(e.detail)}"` : ""}>${esc(e.message)}</div><button type="button" class="mt-btn ghost" data-chredo>段階を作り直す</button>`;
        const b = wrap.querySelector("[data-chredo]"); if (b) b.addEventListener("click", () => make(true));
      }
    };
    const draw = () => {
      if (!chapters.length) { make(false); return; }
      const ts = timesOf(); const T = Math.max(1, total() || ts[ts.length - 1].end || 1);
      wrap.innerHTML = `<div class="ch-track"><div class="ch-bar" role="group" aria-label="商談の段階">` + chapters.map((c, i) => `<button type="button" class="ch-seg" data-sec="${ts[i].start}" style="width:${Math.max(2, ((ts[i].end - ts[i].start) / T) * 100)}%;background:${PHASE_COLOR[c.phase] || "#9db3ab"}" title="${esc(c.phase)}（${mmss(ts[i].start)}〜）${c.note ? " " + esc(c.note) : ""}"><span class="ch-seg-label">${esc(c.phase)}</span></button>`).join("") + `</div></div>
        <div class="ch-tools"><button type="button" class="ch-toggle">${chOpen() ? "段階の一覧を隠す" : "段階の一覧を出す"}</button><button type="button" class="ch-redo">作り直す</button></div>
        <div class="ch-list${chOpen() ? "" : " is-hidden"}">` + chapters.map((c, i) => `<button type="button" class="ch-item" data-sec="${ts[i].start}"><span class="ch-dot" style="background:${PHASE_COLOR[c.phase] || "#9db3ab"}"></span><span class="ch-time">${mmss(ts[i].start)}</span><span class="ch-phase">${esc(c.phase)}</span><span class="ch-note">${esc(c.note || "")}</span></button>`).join("") + `</div>`;
      wrap.querySelectorAll("[data-sec]").forEach((b) => b.addEventListener("click", () => seek(Number(b.dataset.sec) || 0)));
      const tg = wrap.querySelector(".ch-toggle"); tg.addEventListener("click", () => { const o = !chOpen(); try { localStorage.setItem("kinbot_ch_open", o ? "1" : "0"); } catch {} wrap.querySelector(".ch-list").classList.toggle("is-hidden", !o); tg.textContent = o ? "段階の一覧を隠す" : "段階の一覧を出す"; });
      wrap.querySelector(".ch-redo").addEventListener("click", () => { if (confirm("段階を作り直しますか？（30秒ほどかかります）")) make(true); });
    };
    // 録画の長さが分かったら、秒の無い段階の位置を描き直す。再生中は今の段階に印を付ける
    const v = ve();
    if (v) {
      v.addEventListener("loadedmetadata", () => { if (chapters.length) draw(); }, { once: true });
      v.addEventListener("timeupdate", () => { if (!chapters.length) return; const ts = timesOf(); let k = 0; ts.forEach((t, i) => { if (v.currentTime >= t.start) k = i; }); wrap.querySelectorAll(".ch-seg").forEach((b, i) => b.classList.toggle("is-now", i === k)); });
    }
    draw();
  }
  // ===== 要約・FB & 分析：kinbot の商談履歴と同じ形（概要・要点・合意事項・宿題・相手の懸念／良かった点・改善点…）（2026-11-14）=====
  const mtGroup = (label, items, cls) => Array.isArray(items) && items.length ? `<div class="sgroup${cls ? " " + cls : ""}"><div class="label">${label}</div><ul>${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>` : "";
  const mtSumText = (s) => { const L = []; if (s.overview) L.push(s.overview, ""); const sec = (l, a) => { if (Array.isArray(a) && a.length) { L.push("■" + l); a.forEach((x) => L.push("・" + x)); L.push(""); } }; sec("要点", s.key_points); sec("合意事項", s.agreements); sec("宿題・次アクション", s.action_items); sec("相手の懸念", s.customer_concerns); return L.join("\n").trim(); };
  async function mtReview(id, tr, tab, saved, force) {
    const box = $("mtRv"); if (!box) return;
    if (!force && !(saved && saved.summary) && mtReview._last && mtReview._last.id === id) saved = mtReview._last.rv;   // さっき作ったものを使う（タブを替えても作り直さない）
    let rv = !force && saved && saved.summary && Object.keys(saved.summary).length ? saved : null;
    if (!rv) {
      box.innerHTML = '<div class="mt-wait">文字起こしから要約とフィードバックを作っています…（30秒〜1分ほど）</div>';
      try { const r = await fetch(`/api/mochica/miitel/meetings/${encodeURIComponent(id)}/summary`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ tr, rep: hostOf(mtAll.find((x) => x.id === id) || {}), force: !!force }) });
        const d = await r.json(); if (!r.ok) throw new Error(d.error || "作れませんでした"); rv = d; }
      catch (e) { if ($("mtRv") !== box) return; box.innerHTML = `<div class="mt-wait">作れませんでした：${esc(e.message)}　<button type="button" class="mt-btn ghost" data-rvredo>もう一度作る</button></div>`; const b = box.querySelector("[data-rvredo]"); if (b) b.addEventListener("click", () => mtReview(id, tr, tab, null, true)); return; }
      // 開き直さなくても次から出るように、手元にも持っておく
      const m0 = mtAll.find((x) => x.id === id); if (m0) m0._review = rv; mtReview._last = { id, rv };
    }
    if ($("mtRv") !== box) return;
    const s = rv.summary || {}, fb = rv.feedback || {};
    const body = tab === "an"
      ? (fb.overall ? `<p class="overview">${esc(fb.overall)}</p>` : "") + mtGroup("良かった点", fb.good_points) + mtGroup("改善点", fb.improvements, "concerns") + mtGroup("見落とし・機会損失", fb.missed, "concerns") + mtGroup("次回への宿題", fb.next_steps, "actions")
      : (s.formatted && !s.key_points ? `<div class="summary-fmt">${esc(s.formatted)}</div>` : (s.overview ? `<p class="overview">${esc(s.overview)}</p>` : "") + mtGroup("要点", s.key_points) + mtGroup("合意事項", s.agreements) + mtGroup("宿題・次アクション", s.action_items, "actions") + mtGroup("相手の懸念", s.customer_concerns, "concerns"));
    box.innerHTML = `<div style="display:flex;gap:8px;justify-content:flex-end;margin-bottom:4px">${tab === "sm" ? '<button type="button" class="mt-btn ghost" data-rvcopy>要約をコピー</button>' : ""}<button type="button" class="mt-btn ghost" data-rvredo>作り直す</button></div>${body || '<div class="mt-wait">中身が空でした。「作り直す」を押してください。</div>'}`;
    const cp = box.querySelector("[data-rvcopy]"); if (cp) cp.addEventListener("click", async () => { try { await navigator.clipboard.writeText(s.formatted && !s.key_points ? s.formatted : mtSumText(s)); cp.textContent = "コピーしました"; setTimeout(() => (cp.textContent = "要約をコピー"), 1500); } catch {} });
    box.querySelector("[data-rvredo]").addEventListener("click", () => { if (confirm("要約とフィードバックを作り直しますか？（1分ほどかかります）")) mtReview(id, tr, tab, null, true); });
    if (tab === "an") { const dv = document.createElement("div"); dv.id = "mtDeep"; dv.className = "mt-deep"; box.appendChild(dv); mtDeep(id, tr); }
  }
  // ===== AI分析：kinbot の「AI分析を作る」と同じ（スコア・BANT・次アクションの明確さ・課題・購買シグナル・懸念と対応・競合・話し方の癖・顧客の反応・コーチング）（2026-11-14）=====
  async function mtDeep(id, tr, force) {
    const box = $("mtDeep"); if (!box) return;
    const H = '<div class="mt-deep-h"><b>AI分析</b><span>温度感・BANT・スコア</span><button type="button" class="mt-btn ghost" data-dpgo>' + "{{L}}" + '</button></div>';
    let a = !force && mtDeep.saved && mtDeep.saved.id === id ? mtDeep.saved.d : null;
    const draw = () => { const sc = a.scores || {}, rs = a.score_reasons || {}, b = a.bant || {};
      let h = '<div class="scores">';
      for (const [k, jp] of [["hearing", "ヒアリング"], ["proposal", "提案"], ["closing", "クロージング"], ["listening", "傾聴"]]) { const v = Number(sc[k]) || 0;
        h += `<div class="score-row"><span class="score-name">${jp}</span><span class="dots">${[1, 2, 3, 4, 5].map((n) => `<span class="dot${n <= v ? " on" : ""}"></span>`).join("")}</span><span class="score-val">${v}/5</span></div>${rs[k] ? `<div class="score-reason">${esc(rs[k])}</div>` : ""}`; }
      h += "</div>";
      if (b.budget || b.authority || b.need || b.timeline) h += `<div class="sgroup"><div class="label">BANT</div><table class="bant"><tr><td>予算</td><td>${esc(b.budget || "未確認")}</td></tr><tr><td>決裁者</td><td>${esc(b.authority || "未確認")}</td></tr><tr><td>必要性</td><td>${esc(b.need || "未確認")}</td></tr><tr><td>時期</td><td>${esc(b.timeline || "未確認")}</td></tr></table></div>`;
      if (a.deal_status) h += `<div class="sgroup"><div class="label">案件の状態（AI の見立て）</div><p>${esc(a.deal_status)}${a.deal_status_reason ? `：${esc(a.deal_status_reason)}` : ""}</p></div>`;
      if (a.next_step) h += `<div class="sgroup"><div class="label">次アクションの明確さ</div><p>${esc(a.next_step)}</p></div>`;
      h += mtGroup("把握した課題・ニーズ", a.needs) + mtGroup("購買シグナル", a.buying_signals) + mtGroup("懸念と対応", a.objections, "concerns") + mtGroup("競合の言及", a.competitors) + mtGroup("話し方の癖・口癖", a.rep_habits) + mtGroup("顧客の反応", a.customer_reactions) + mtGroup("コーチング", a.coaching, "actions");
      box.innerHTML = H.replace("{{L}}", "作り直す") + h; box.querySelector("[data-dpgo]").addEventListener("click", () => { if (confirm("AI分析を作り直しますか？（1分ほどかかります）")) mtDeep(id, tr, true); }); };
    const make = async () => { box.innerHTML = H.replace("{{L}}", "作っています…") + '<div class="mt-wait">AI が商談をいろいろな面から分析しています…（1分ほど）</div>'; box.querySelector("[data-dpgo]").disabled = true;
      try { a = await api(`/api/mochica/miitel/meetings/${encodeURIComponent(id)}/deep`, { method: "POST", body: JSON.stringify({ tr, rep: hostOf(mtAll.find((x) => x.id === id) || {}) }) }); mtDeep.saved = { id, d: a }; if ($("mtDeep") === box) draw(); }
      catch (e) { if ($("mtDeep") !== box) return; box.innerHTML = H.replace("{{L}}", "もう一度作る") + `<div class="mt-wait">作れませんでした：${esc(e.message)}</div>`; box.querySelector("[data-dpgo]").addEventListener("click", () => mtDeep(id, tr, true)); } };
    if (a && (a.scores || a.bant || a.needs)) { draw(); return; }
    if (force) { make(); return; }
    box.innerHTML = H.replace("{{L}}", "AI分析を作る") + '<div class="mt-wait">「AI分析を作る」を押すと、スコア・BANT・購買シグナルなどを作ります。</div>';
    box.querySelector("[data-dpgo]").addEventListener("click", make);
  }
  async function mtRepTools(id) {
    const sel = $("mtRepSel"); if (!sel) return;
    if (!mtRepTools.list) { try { mtRepTools.list = (await api("/api/mochica/reps")).items || []; } catch { return; } }
    if ($("mtRepSel") !== sel) return;
    const m0 = mtAll.find((x) => x.id === id) || {}; const curE = (m0.rep && m0.rep.email) || "";
    const L = mtRepTools.list; const mc = L.filter((u) => u.mochica), ot = L.filter((u) => !u.mochica);
    const opt = (u) => `<option value="${esc(u.email)}" ${u.email === curE ? "selected" : ""}>${esc(u.name)}</option>`;
    sel.innerHTML = `${curE ? "" : `<option value="" selected>${esc(hostOf(m0))}（選ぶ）</option>`}${mc.length ? `<optgroup label="MOCHICA">${mc.map(opt).join("")}</optgroup>` : ""}<optgroup label="そのほか">${ot.map(opt).join("")}</optgroup>`;
    sel.addEventListener("change", async () => { const email = sel.value; if (!email) return; sel.disabled = true;
      try { const r = await api(`/api/mochica/miitel/meetings/${encodeURIComponent(id)}/rep`, { method: "POST", body: JSON.stringify({ email }) });
        if (r.rep && m0.id) { m0.rep = r.rep; m0.reps = [r.rep]; m0.mrep = r.rep; } mtDraw(); }
      catch (e) { alert("保存できませんでした：" + e.message); } finally { sel.disabled = false; } });
  }
  // ===== 商談名を直す・Google カレンダーの予定から選ぶ（2026-11-14）=====
  async function mtSetCal(id, body) {
    const r = await fetch(`/api/mochica/miitel/meetings/${encodeURIComponent(id)}/cal`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || r.status);
    const m0 = mtAll.find((x) => x.id === id); if (m0) m0.cal = d.cal; mtDraw(); mtOpen(id);
  }
  function mtTitleTools(id, it) {
    const inp = $("mtTitleIn"), btn = $("mtCalBtn"), pan = $("mtCalP"); if (!inp || !btn || !pan) return;
    const orig = inp.value;
    const save = async () => { const v = inp.value.trim(); if (!v || v === orig) return; inp.disabled = true; try { await mtSetCal(id, { title: v }); } catch (e) { alert("保存できませんでした：" + e.message); inp.disabled = false; } };
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); inp.blur(); } if (e.key === "Escape") { inp.value = orig; inp.blur(); } });
    inp.addEventListener("blur", save);
    const st0 = it.started_at ? new Date(new Date(it.started_at).getTime() + 9 * 3600000).toISOString().slice(0, 10) : "";
    let day = st0;
    const shift = (d, n) => { const t = new Date(Date.parse(d + "T00:00:00Z") + n * 86400000); return t.toISOString().slice(0, 10); };
    const draw = async () => {
      pan.innerHTML = `<div class="mt-calbar"><button type="button" data-d="-1">‹</button><input type="date" value="${esc(day)}"><button type="button" data-d="1">›</button></div><div class="mt-calist"><div class="mc-note" style="padding:8px">読み込んでいます…</div></div>`;
      pan.querySelectorAll("[data-d]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); day = shift(day, Number(b.dataset.d)); draw(); }));
      const di = pan.querySelector("input[type=date]"); di.addEventListener("change", () => { day = di.value || day; draw(); });
      const list = pan.querySelector(".mt-calist");
      try { const d = await api(`/api/mochica/miitel/meetings/${encodeURIComponent(id)}/cal-cands?date=${encodeURIComponent(day)}`);
        if (!d.events.length) { list.innerHTML = `<div class="mc-note" style="padding:8px">この日の予定は見つかりませんでした（見たカレンダー：${esc((d.people || []).join("・"))}）</div>`; return; }
        list.innerHTML = d.events.map((ev, i) => `<button type="button" class="mt-calrow${ev.deal ? " deal" : ""}" data-i="${i}"><span class="tm">${hm(ev.start)}</span><span class="nm">${esc(ev.title || "（題名なし）")}<small>${esc(ev.ownerName || "")}${ev.deal ? "・商談の予定" : ""}</small></span></button>`).join("");
        list.querySelectorAll("[data-i]").forEach((b) => b.addEventListener("click", async () => { const ev = d.events[Number(b.dataset.i)]; pan.hidden = true; try { await mtSetCal(id, ev); } catch (e) { alert("保存できませんでした：" + e.message); } }));
      } catch (e) { list.innerHTML = `<div class="mc-note" style="padding:8px">読めませんでした：${esc(e.message)}</div>`; }
    };
    btn.addEventListener("click", (e) => { e.stopPropagation(); pan.hidden = !pan.hidden; if (!pan.hidden) { day = st0 || day; draw(); } });
    document.addEventListener("click", (e) => { if (!pan.hidden && !pan.contains(e.target) && e.target !== btn) pan.hidden = true; });
  }
  // ===== 会社の概要：kinbot の会社カードと同じく、gBizINFO などから会社のプロフィールを出す（2026-11-14 田中さん）=====
  //   gBizINFO のプロフィール・SF の商談の結びつき・この会社の商談・社内の資料を並べる
  // 会社のカードの SF の札：「SF: ステージ」（結びつけた・会社名で見つけた商談）か「SF未紐付け」。押すと会社の概要（そこで結びつけられる）
  async function mtCoSfTags(box, cos) {
    // 戻るたびに SF に聞き直さないよう、2分は覚えておく（結びつけを変えたら消す）
    const ck = cos.join("|"); const c0 = mtCoSfTags.cache; let d = {};
    if (c0 && c0.k === ck && Date.now() - c0.at < 120000) d = c0.d;
    else { try { d = (await api("/api/mochica/co-sf-status", { method: "POST", body: JSON.stringify({ companies: cos }) })).byCompany || {}; mtCoSfTags.cache = { k: ck, at: Date.now(), d }; } catch { box.querySelectorAll("[data-cosf]").forEach((el) => el.remove()); return; } }
    box.querySelectorAll("[data-cosf]").forEach((el) => { const v = d[el.dataset.cosf];
      if (v && v.stage) { el.className = "acard-sf acard-sf-on"; el.textContent = "SF: " + String(v.stage).replace(/^\s*\d+\s*[:：.、)]\s*/, ""); el.title = `${v.name || ""}${v.linked ? "（会社のカードで結びつけた商談）" : "（会社名で見つけた商談。押すと結びつけを決められます）"}`; }
      else { el.className = "acard-sf acard-sf-off"; el.textContent = "SF未紐付け"; el.title = "押すと、会社の概要で SF の商談を結びつけられます"; }
      el.addEventListener("click", (ev) => { ev.stopPropagation(); mtCo = el.dataset.cosf; mtSel = ""; mtDraw(); mtCompany(mtCo, true); }); });
  }
  // 案件共有：kinbot と同じ caseshare.js の窓。会社名・相手の名前・商談の日時を入れて開く
  function mtCaseShare(co) {
    if (!window.kbCaseShare) { alert("案件共有の窓を読み込めませんでした。画面を開き直してください。"); return; }
    const ms = mtAll.filter((m) => coKey(m) === co).sort((a, b) => String(b.started_at || "").localeCompare(String(a.started_at || ""))); const m = ms[0] || {};
    const t = String((m.cal && m.cal.title) || "").replace(/【[^】]*】/g, " "); const pm = t.match(/([^\s　/／|｜:：・、,_]{1,12})\s*(?:様|さま|さん|殿)/);
    window.kbCaseShare({ company: co, person: pm ? pm[1] : "", date: m.started_at || "" });
  }
  function mtCompany(co, focusSf) {
    const main = $("mtMain"); if (!main) return;
    if (!co || co === "（会社名なし）") { main.innerHTML = '<div class="mt-empty">会社名が読めなかった商談です。左の商談を選んで、題名の横のカレンダーから商談の予定を選ぶと、会社名が入ります。</div>'; return; }
    const ms = mtAll.filter((m) => coKey(m) === co).sort((a, b) => String(b.started_at || "").localeCompare(String(a.started_at || "")));
    const sfm = ms.find((m) => m.cal && m.cal.sf && (m.cal.sf.leadId || m.cal.sf.accountId));
    const sf = sfm ? sfm.cal.sf : {};
    main.innerHTML = `<div class="ov-wrap mt-ov">
        <div class="mt-ovname"><input class="ov-name mt-coin" data-coname value="${esc(co)}" title="直して Enter で保存（この会社の商談すべての会社名が変わります）"><span class="mc-note" data-conote></span></div>
        <div class="mt-ov-links"><span data-ovsite></span>${sf.leadId ? `<a class="mt-btn ghost" href="https://ap10.lightning.force.com/lightning/r/Lead/${esc(sf.leadId)}/view" target="_blank" rel="noopener">SF のリード ↗</a>` : ""}${ms[0] ? `<button type="button" class="mt-btn" data-ovlatest>直近の商談を開く（${md(ms[0].started_at)}）</button>` : ""}<button type="button" class="mt-btn ghost" data-ovshare>案件共有</button></div>
        <div class="ov-c mt-ovp" id="mtOvProf"><div class="ov-c-h">会社プロフィール<span class="ov-files-note">gBizINFO から</span></div><div class="ov-muted">gBizINFO から読んでいます…</div></div>
        <div class="ov-c" id="mtOvSf" style="margin-top:12px"><div class="ov-c-h">Salesforce の商談</div><div class="ov-muted">読み込んでいます…</div></div>
        <div class="ov-c" id="mtOvMeet"><div class="ov-c-h">この会社の商談（${ms.length}件）</div>${ms.map((m) => `<button type="button" class="mt-ovm" data-mt="${esc(m.id)}"><span class="d">${md(m.started_at)}（${wk(m.started_at)}）${hm(m.started_at)}</span><span class="t">${esc(titleOf(m))}</span><span class="h">${esc(hostsOf(m).join("・"))}</span></button>`).join("")}</div>
        <div class="ov-c" id="mtOvFiles" style="margin-top:12px"><div class="ov-c-h">社内にあるこの会社の資料</div><div class="ov-muted">探しています…</div></div>
      </div>`;
    const lb = main.querySelector("[data-ovlatest]"); if (lb) lb.addEventListener("click", () => mtOpen(ms[0].id));
    main.querySelector("[data-ovshare]").addEventListener("click", () => mtCaseShare(co));
    // 会社名を直す：この会社の商談すべてに入れ、SF のリード・取引先も探し直す（2026-11-14 田中さん）
    { const ci = main.querySelector("[data-coname]"), cn = main.querySelector("[data-conote]"); let busy = false;
      const save = async () => { const to = ci.value.trim(); if (busy || !to || to === co) { if (!to) ci.value = co; return; }
        if (!confirm(`会社名を「${co}」から「${to}」に直しますか？（この会社の商談 ${ms.length}件すべてが変わります）`)) { ci.value = co; return; }
        busy = true; ci.disabled = true; cn.textContent = "直しています…";
        try { const r = await api("/api/mochica/co-rename", { method: "POST", body: JSON.stringify({ from: co, to }) });
          mtAll.forEach((m) => { if (m.cal && coKey(m) === co) m.cal = { ...m.cal, company: to, sf: r.sf || m.cal.sf }; }); mtCoSfTags.cache = null; mtCo = to; mtDraw(); mtCompany(to); }
        catch (e) { cn.textContent = "直せませんでした：" + e.message; ci.disabled = false; busy = false; } };
      ci.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); ci.blur(); } if (e.key === "Escape") { ci.value = co; ci.blur(); } });
      ci.addEventListener("blur", save); }
    if (focusSf) setTimeout(() => { const sb = $("mtOvSf"); if (sb) sb.scrollIntoView({ behavior: "smooth", block: "start" }); }, 300);
    // 会社プロフィール：kinbot の会社カードと同じく gBizINFO から（法人番号・所在地・従業員数・業種・設立・資本金・サイト・事業内容）
    (async () => { const bx = $("mtOvProf"); try { const d = await api("/api/gbiz/company?name=" + encodeURIComponent(co)); if (!bx || $("mtOvProf") !== bx) return;
        if (d.configured === false) { bx.innerHTML = '<div class="ov-c-h">会社プロフィール</div><div class="ov-muted">gBizINFO の鍵がまだ設定されていません。</div>'; mtCoSite(""); return; }
        const b = d.best; if (!b) { mtCoSite(""); bx.innerHTML = `<div class="ov-c-h">会社プロフィール<span class="ov-files-note">gBizINFO から</span></div><div class="ov-muted">gBizINFO で見つかりませんでした。${(d.candidates || []).length ? "近い会社：" + d.candidates.slice(0, 3).map((c) => esc(c.name)).join("・") : ""}</div>`; return; }
        const row = (k, v) => v ? `<div class="mt-pr"><span>${k}</span><b>${v}</b></div>` : "";
        bx.innerHTML = `<div class="ov-c-h">会社プロフィール<span class="ov-files-note">gBizINFO から</span></div><div class="mt-prg">${row("正式名称", esc(b.name))}${row("法人番号", esc(b.corporateNumber))}${row("所在地", esc(b.location))}${row("従業員数", b.employees != null ? esc(b.employees.toLocaleString()) + "人" : "")}${row("業種", esc(b.industry))}${row("設立", esc(b.founded))}${row("資本金", esc(b.capital ? (/^\d+$/.test(String(b.capital)) ? Number(b.capital).toLocaleString() + "円" : b.capital) : ""))}<div class="mt-pr"><span>会社URL</span><b data-ovurl>${b.website ? `<a href="${esc(b.website)}" target="_blank" rel="noopener">${esc(b.website)}</a>` : '<span class="ov-muted">探しています…</span>'}</b></div></div>${b.business ? `<div class="mt-pr wide"><span>事業内容</span><b>${esc(b.business)}</b></div>` : ""}`;
        mtCoSite(b.website || "");
      } catch (e) { if (bx) bx.innerHTML = `<div class="ov-c-h">会社プロフィール</div><div class="ov-muted">読めませんでした：${esc(e.message)}</div>`; mtCoSite(""); } })();
    // 会社URL：gBizINFO に無ければ SF の取引先の Website → 検索の順で探し、上のボタンとプロフィールに入れる（2026-11-15 田中さん「会社URLも入れて」）
    async function mtCoSite(u0) { let u = u0; if (!u) { try { u = (await api("/api/company/website?company=" + encodeURIComponent(co))).url || ""; } catch {} }
      const cn0 = main.querySelector("[data-coname]"); if (!cn0 || cn0.value !== co) return;   // ほかの会社に移っていたら入れない
      const okU = /^https?:\/\//i.test(u) ? u : u ? "https://" + u : "";
      const top = main.querySelector("[data-ovsite]"); if (top) top.outerHTML = okU ? `<a class="mt-btn ghost" href="${esc(okU)}" target="_blank" rel="noopener">会社サイト ↗</a>` : "";
      const pv = main.querySelector("[data-ovurl]"); if (pv) pv.innerHTML = okU ? `<a href="${esc(okU)}" target="_blank" rel="noopener">${esc(u)}</a>` : '<span class="ov-muted">見つかりませんでした</span>'; }
    // Salesforce：会社のカードから SF の商談を結びつける。結びつけると、この会社の商談の SF 連携で使う（2026-11-14 田中さん）
    const sfBox = async () => { const bx = $("mtOvSf"); if (!bx) return; let link = null; try { link = (await api("/api/mochica/co-sf?company=" + encodeURIComponent(co))).link; } catch {}
      if ($("mtOvSf") !== bx) return;
      const H = '<div class="ov-c-h">Salesforce の商談</div>';
      const setLink = async (oppId) => { try { const r = await api("/api/mochica/co-sf", { method: "POST", body: JSON.stringify({ company: co, oppId }) }); mtAll.forEach((m) => { if (coKey(m) === co) m.cosf = r.link || undefined; }); mtCoSfTags.cache = null; mtDraw(); sfBox(); } catch (e) { alert(e.message); } };
      if (link) {
        bx.innerHTML = H + `<div class="mt-sf-linked"><div><b><a href="https://ap10.lightning.force.com/lightning/r/Opportunity/${esc(link.oppId)}/view" target="_blank" rel="noopener">${esc(link.oppName)} ↗</a></b><small>${esc(link.accountName || "")} ・ ステージ：${esc(link.stage || "—")} ・ この会社の商談の SF 連携で使います</small></div><button type="button" class="mt-sf-unlink" data-cun>解除</button></div>`;
        bx.querySelector("[data-cun]").addEventListener("click", () => { if (confirm("この会社と SF の商談の結びつきを外しますか？（SF の中身は変わりません）")) setLink(""); });
        // SF の更新（活動記録・ステージ・項目更新）は会社のカードでする。元にする商談は、いちばん新しい商談から選べる（2026-11-15 田中さん）
        const up = document.createElement("div"); up.className = "mt-sf mt-cosf-up"; up.innerHTML = '<div class="ov-muted">SF の項目を読み込んでいます…</div>'; bx.appendChild(up);
        const meetings = ms.map((m) => ({ id: m.id, label: `${md(m.started_at)}（${wk(m.started_at)}）${hm(m.started_at)}　${titleOf(m)}` }));
        const loadUp = async (vid) => { up.innerHTML = '<div class="ov-muted">SF の項目を読み込んでいます…</div>';
          const m0 = ms.find((x) => x.id === vid) || {};
          const ctx = { root: up, coMode: true, meetings, onBase: loadUp, title: titleOf(m0) || "", at: m0.started_at, review: null, co };
          api(`/api/mochica/miitel/meetings/${encodeURIComponent(vid)}`).then((d) => { const it = d && d.item; const p = (it && it.payload) || {}; const cal = p.mt_cal && !p.mt_cal.none ? p.mt_cal : {}; if (cal.title) ctx.title = cal.title; if (it && it.started_at) ctx.at = it.started_at; ctx.review = p.mt_review || null; }).catch(() => {});
          mtSfLoad(vid, ctx); };
        if (ms.length) loadUp(ms[0].id); else up.innerHTML = '<div class="ov-muted">この会社の商談がまだありません。</div>';
        return;
      }
      bx.innerHTML = H + `<div class="ov-muted" style="margin-bottom:8px">SF の商談を結びつけると、ここで活動記録・ステージ・項目を更新できます。</div><div class="mt-sf-find"><input type="search" data-cq value="${esc(co)}" placeholder="会社名・商談名で SF の商談を探す"><button type="button" class="mt-btn" data-cgo>商談を検索</button></div><div class="mt-sf-res" data-cres style="margin-top:8px"></div>`;
      const qi = bx.querySelector("[data-cq]"), rs = bx.querySelector("[data-cres]");
      const go = async () => { const q = qi.value.trim(); if (!q) return; rs.innerHTML = '<div class="ov-muted">探しています…</div>';
        try { const r = await api(`/api/mochica/sf/search?q=${encodeURIComponent(q)}`); rs.innerHTML = r.items.length ? r.items.map((o) => `<button type="button" class="mt-sf-cand" data-opp="${esc(o.Id)}"><b>${esc(o.Name)}</b><small>${esc(o.StageName || "")} ・ ${esc((o.Account && o.Account.Name) || "")} ・ ${esc(o.CloseDate || "")}${o.RecordType ? ` ・ ${esc(o.RecordType.Name)}` : ""}</small></button>`).join("") : '<div class="ov-muted">見つかりませんでした。</div>';
          rs.querySelectorAll("[data-opp]").forEach((b) => b.addEventListener("click", () => setLink(b.dataset.opp))); } catch (e) { rs.innerHTML = `<div class="ov-muted">探せませんでした：${esc(e.message)}</div>`; } };
      bx.querySelector("[data-cgo]").addEventListener("click", go); qi.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) go(); }); go();
    };
    sfBox();
    main.querySelectorAll(".mt-ovm[data-mt]").forEach((b) => b.addEventListener("click", () => mtOpen(b.dataset.mt)));
    (async () => { const bx = $("mtOvFiles"); try { const d = await api("/api/drive/company-files?company=" + encodeURIComponent(co)); const fs = d.files || []; if (!bx) return;
        bx.innerHTML = `<div class="ov-c-h">社内にあるこの会社の資料<span class="ov-files-note">Googleドライブから検索</span></div>` + (d.error ? `<div class="ov-muted">${esc(d.error)}</div>` : fs.length ? `<div class="ov-files">${fs.map((f) => `<a class="ov-file" href="${esc(f.link)}" target="_blank" rel="noopener"><span class="ov-file-kind ${f.kind === "スライド" ? "is-slide" : f.kind === "PDF" ? "is-pdf" : "is-doc"}">${esc(f.kind)}</span><span class="ov-file-name">${esc(f.name)}</span><span class="ov-file-meta">${esc(f.modified)}${f.owner ? " ・ " + esc(f.owner) : ""}</span></a>`).join("")}</div>` : '<div class="ov-muted">見つかりませんでした。社内共有されていない資料は出ません。</div>');
      } catch { if (bx) bx.innerHTML = '<div class="ov-c-h">社内にあるこの会社の資料</div><div class="ov-muted">探せませんでした。</div>'; } })();
  }
  // ===== 御礼メール：kinbot の商談履歴と同じ（型・商談回数・資料URL → 本文と確認事項、Gmail の過去のやり取り、Gmail に下書き）（2026-11-14）=====
  function mtThanks(id, tr, it, p) {
    const box = $("mtMl"); if (!box) return;
    const m0 = mtAll.find((x) => x.id === id) || {}; const rep = m0.rep || {}; const cal = p.mt_cal || {}; const saved = p.mt_thanks || mtThanks._last && mtThanks._last.id === id && mtThanks._last.d || null;
    const title = (cal.title || it.title || "");
    const person = (() => { const mm = String(title).replace(/【[^】]*】/g, " ").match(/([^\s　/／|｜:：・、,_]{1,12})\s*(?:様|さま|さん|殿)/); return mm ? mm[1] : ""; })();
    const cands = [...new Set([cal.company, person, ...[...new Set(tr.map((u) => u.s).filter(Boolean))].filter((n) => n && !hostsOf(m0).some((h) => n.includes(String(h).split(/\s/)[0])))].filter(Boolean))].slice(0, 6);
    const opt = (v, l, cur) => `<option value="${v}" ${v === cur ? "selected" : ""}>${l}</option>`;
    box.innerHTML = `<div class="gmail-box"><div class="gmail-title">Gmail の過去のやり取りから返信を作る</div>
        <div class="gm-searchrow"><input data-gq type="text" value="${esc(cands[0] || "")}" placeholder="会社名・担当者名・メールアドレスで検索"><button class="btn btn-ghost" data-gfetch>取得</button></div>
        <div class="gm-chips">${cands.map((c) => `<button type="button" class="gm-chip" data-gchip="${esc(c)}">${esc(c)}</button>`).join("")}</div><span class="thanks-note" data-gnote></span><div data-gthreads></div>
        <div class="gmail-to" data-gtowrap hidden><label class="thanks-field"><span>宛先</span><input data-gto type="email" placeholder="送信先メールアドレス"></label><button class="btn" data-gdraft>Gmail に下書きを保存</button><span class="thanks-note" data-gsnote></span></div></div>
      <div class="pane-bar" style="flex-wrap:wrap;gap:8px;align-items:center;margin-top:12px">
        <label class="thanks-inline"><span>型</span><select data-ttype>${[["A", "A 初回・案件化"], ["B", "B 初回・再商談未設定"], ["C", "C 再商談・上申準備"], ["D", "D 受注後・キックオフ前"], ["E", "E 見送り・タイミング未達"], ["F", "F 資料送付・約束履行"]].map(([v, l]) => opt(v, l, saved && saved.meeting_type)).join("")}</select></label>
        <label class="thanks-inline"><span>商談回数</span><select data-tcount>${["初回", "2回目", "3回目以降"].map((v) => opt(v, v, saved && saved.meeting_count)).join("")}</select></label>
        <button class="btn" data-tgen>御礼メールを生成</button><span class="thanks-note" data-tnote></span></div>
      <label class="thanks-field"><span>資料URL（任意）</span><textarea data-tdocs rows="2" placeholder="送る資料の URL。空欄なら、この会社に発行済みの資料があれば自動で入ります">${esc((saved && saved.docUrls) || "")}</textarea></label>
      <div class="thanks-wrap"><label class="thanks-field"><span>件名</span><input data-tsubj type="text" value="${esc(saved && saved.subject || (cal.company ? `本日の御礼（${cal.company}様）` : "本日の御礼"))}"></label>
        <div class="thanks-bodyhead"><span>本文</span><button class="btn ghost copy-mini" data-tcopy>本文をコピー</button></div>
        <textarea data-tbody rows="16" placeholder="「御礼メールを生成」を押すと、型と商談回数に合わせて作ります。最初は AI が型を決めます。">${esc((saved && saved.mail_body) || "")}</textarea>
        <div class="thanks-warn" data-twarn ${saved && saved.warnings ? "" : "hidden"}><div class="thanks-warn-h">送る前の確認事項</div><div class="thanks-warn-b" data-twarnb style="white-space:pre-wrap">${esc((saved && saved.warnings) || "")}</div></div></div>`;
    const q = (k) => box.querySelector(`[data-${k}]`);
    let auto = !saved; q("ttype").addEventListener("change", () => { auto = false; }); q("tcount").addEventListener("change", () => { auto = false; });
    q("tgen").addEventListener("click", async (e) => { const b = e.target; b.disabled = true; b.textContent = "生成中…"; q("tnote").textContent = "";
      try { const body = { tr, repEmail: rep.email || "", repName: rep.name || "", docUrls: q("tdocs").value || "" }; if (!auto) { body.meetingType = q("ttype").value; body.meetingCount = q("tcount").value; }
        const d = await api(`/api/mochica/miitel/meetings/${encodeURIComponent(id)}/thanks`, { method: "POST", body: JSON.stringify(body) });
        q("tbody").value = d.mail_body || ""; if (d.meeting_type) q("ttype").value = d.meeting_type; if (d.meeting_count) q("tcount").value = d.meeting_count; auto = false;
        if (!q("tdocs").value && d.docUrls) q("tdocs").value = d.docUrls;
        q("twarnb").textContent = d.warnings || ""; q("twarn").hidden = !(d.warnings && d.warnings.trim());
        mtThanks._last = { id, d: { ...d, subject: q("tsubj").value } }; q("tnote").textContent = "作りました。送る前に、下の確認事項を必ず見てください。";
      } catch (err) { q("tnote").textContent = "作れませんでした：" + err.message; } finally { b.disabled = false; b.textContent = "御礼メールを生成"; } });
    q("tcopy").addEventListener("click", async (e) => { try { await navigator.clipboard.writeText(q("tbody").value); e.target.textContent = "コピーしました"; setTimeout(() => (e.target.textContent = "本文をコピー"), 1500); } catch {} });
    // Gmail：過去のやり取りを探して、返信として下書きを作る
    let reply = null;
    const fetchTh = async () => { const qq = q("gq").value.trim(); if (!qq) { q("gnote").textContent = "会社名や担当者名を入れてください。"; return; }
      const b = q("gfetch"); b.disabled = true; b.textContent = "取得中…"; q("gthreads").innerHTML = ""; q("gnote").textContent = "";
      try { const d = await api(`/api/mochica/gmail-threads?q=${encodeURIComponent(qq)}`);
        if (!d.connected) { q("gnote").textContent = "Google と連携していません。設定 → 外部連携 → Google連携 でつないでください。"; q("gtowrap").hidden = false; return; }
        if (d.needScope) { q("gnote").textContent = "Gmail を読む許可がありません。設定 → 外部連携 → Google連携 をやり直してください。"; return; }
        const th = d.threads || []; q("gtowrap").hidden = false;
        if (!th.length) { q("gnote").textContent = "やり取りが見つかりませんでした。宛先を入れて、新しいメールとして下書きにできます。"; return; }
        q("gthreads").innerHTML = th.map((t, i) => `<button type="button" class="gm-thread mt-gmt" data-gi="${i}"><div class="gm-thread-top"><span class="gm-from">${esc(t.from || "")}</span><span class="gm-date">${esc(String(t.date || "").slice(0, 25))}</span></div><b>${esc(t.subject || "（件名なし）")}</b><span>${esc(String(t.snippet || "").slice(0, 120))}</span></button>`).join("");
        q("gthreads").querySelectorAll("[data-gi]").forEach((el) => el.addEventListener("click", () => { const t = th[Number(el.dataset.gi)]; reply = { threadId: t.threadId };   // 同じやり取りの中に下書きを置く
          q("gthreads").querySelectorAll("[data-gi]").forEach((x) => x.classList.toggle("on", x === el)); q("gto").value = (String(t.返信先 || "").match(/[\w.+-]+@[\w.-]+/) || [""])[0]; if (t.subject) q("tsubj").value = /^re:/i.test(t.subject) ? t.subject : "Re: " + t.subject; q("gsnote").textContent = "このやり取りへの返信として下書きにします。"; }));
      } catch (err) { q("gnote").textContent = "取得できませんでした：" + err.message; } finally { b.disabled = false; b.textContent = "取得"; } };
    q("gfetch").addEventListener("click", fetchTh); q("gq").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) fetchTh(); });
    box.querySelectorAll("[data-gchip]").forEach((c) => c.addEventListener("click", () => { q("gq").value = c.dataset.gchip; fetchTh(); }));
    q("gdraft").addEventListener("click", async (e) => { const to = q("gto").value.trim(), bodyT = q("tbody").value.trim(); if (!to || !bodyT) { q("gsnote").textContent = "宛先と本文を入れてください。"; return; }
      const b = e.target; b.disabled = true;
      try { await api("/api/gmail/draft", { method: "POST", body: JSON.stringify({ to, subject: q("tsubj").value, body: bodyT, ...(reply || {}) }) }); q("gsnote").textContent = "Gmail に下書きを保存しました。Gmail で中身を確かめてから送ってください。"; }
      catch (err) { q("gsnote").textContent = "保存できませんでした：" + err.message; } finally { b.disabled = false; } });
  }
  async function mtOpen(id) {
    mtSel = id; if (mtHost != null) mtDraw(); const main = $("mtMain"); main.innerHTML = '<div class="mt-empty">読み込んでいます…</div>';
    let it; try { it = (await api(`/api/mochica/miitel/meetings/${encodeURIComponent(id)}`)).item; } catch (e) { main.innerHTML = `<div class="mt-empty">読めませんでした：${esc(e.message)}</div>`; return; }
    const p = it.payload || {}; const v = p.video || p.meeting || p.data || p; const cal = p.mt_cal && !p.mt_cal.none ? p.mt_cal : null; const calWhy = p.mt_cal && p.mt_cal.none ? p.mt_cal.reason || "カレンダーの予定が見つかりませんでした" : (!p.mt_cal ? "カレンダーと突き合わせ中です（一覧を開くと自動で進みます）" : "");
    const tr0 = v.transcript || v.transcription || v.utterances || v.speeches || null;
    const tr = Array.isArray(tr0) ? tr0.map((u) => typeof u === "string" ? { s: "", t: u } : { s: String((u.speaker && (u.speaker.name || u.speaker)) || u.speaker_name || u.name || ""), t: String(u.text || u.phrase || u.content || ""), at: u.start || u.start_time || null }).filter((u) => u.t)
      : typeof tr0 === "string" ? tr0.split(/\n+/).filter(Boolean).map((x) => ({ s: "", t: x })) : [];
    let minutes = String(v.minutes || (typeof v.summary === "string" ? v.summary : "") || "").trim();
    // 拡張機能が MiiTel のページから写した文字起こし（mt_phrases）・議事録（mt_summary）（2026-11-12）
    const firstArr = (o, d = 0) => { if (Array.isArray(o)) return o; if (!o || typeof o !== "object" || d > 3) return []; for (const x of Object.values(o)) { const a = firstArr(x, d + 1); if (a.length) return a; } return []; };
    const pick = (o, ks) => { for (const k of ks) { const val = k.split(".").reduce((a, b) => (a == null ? a : a[b]), o); if (val != null && val !== "" && typeof val !== "object") return val; } return ""; };
    const mtPh = firstArr(p.mt_phrases);
    if (!tr.length && mtPh.length) {
      for (const u of mtPh) { if (!u || typeof u !== "object") continue; const tx = String(pick(u, ["text", "phrase", "content", "sentence", "body", "value"]) || ""); if (!tx) continue;
        let sec = Number(pick(u, ["start_time", "start", "begin_time", "begin", "offset", "start_sec", "started_at"])); if (sec > 100000) sec = sec / 1000;
        tr.push({ s: String(pick(u, ["speaker_name", "speaker.name", "user.name", "participant.name", "participant_name", "name", "speaker", "user_name"]) || ""), t: tx, at: isFinite(sec) && sec > 0 ? sec : null }); }
    }
    let minutesHtml = "";
    if (!minutes && p.mt_summary != null) {
      const sm = p.mt_summary;
      if (typeof sm === "string") minutes = sm;
      else { const secs = firstArr(sm).filter((x) => x && typeof x === "object");
        if (secs.length && secs.some((x) => pick(x, ["title", "heading", "name"]) || pick(x, ["content", "text", "body", "summary"]))) minutesHtml = secs.map((x) => { const h = pick(x, ["title", "heading", "name", "topic"]); const c = pick(x, ["content", "text", "body", "summary", "description", "value"]); const sub = firstArr(x).map((y) => typeof y === "string" ? y : pick(y, ["content", "text", "body", "value"])).filter(Boolean); return `${h ? `<h3 style="font-size:14px;margin:12px 0 4px;color:#0B6E78">${esc(h)}</h3>` : ""}${c ? `<div class="mt-doc">${esc(c)}</div>` : ""}${sub.length ? `<ul style="margin:4px 0 0 18px;padding:0;font-size:13.5px;line-height:1.8">${sub.map((y) => `<li>${esc(y)}</li>`).join("")}</ul>` : ""}`; }).join("");
        else { let best = ""; const walk = (o, d) => { if (d > 5 || o == null) return; if (typeof o === "string") { if (o.length > best.length) best = o; return; } if (typeof o === "object") Object.values(o).forEach((x) => walk(x, d + 1)); }; walk(sm, 0); minutes = best; } }
    }
    const at = it.started_at || it.received_at; const url = it.url || `https://mochica.app.miitel.com/app/video/${id}`;
    // 文字起こしの全文コピー（2026-12-07）：先頭に会社名・商談の日付を1行入れ、発言は「話者（時刻）：本文」の1行ずつを改行でつなぐ。
    //   時刻は画面に出している書き方（分:秒、または日時の時刻）にそろえる。コピーできないときは、手で選んでコピーする方法を出す
    const trCopyText = () => {
      const co = cal && cal.company && cal.company !== "(無題)" ? cal.company : "";
      const dt = at ? `${md(at)}（${wk(at)}） ${hm(at)}` : "";
      const head = [co, dt].filter(Boolean).join("　");
      const lines = tr.map((u) => {
        const tmv = u.at != null ? (typeof u.at === "number" ? `${Math.floor(u.at / 60)}:${String(Math.floor(u.at % 60)).padStart(2, "0")}` : String(u.at).slice(11, 16)) : "";
        const pre = u.s ? `${u.s}${tmv ? `（${tmv}）` : ""}：` : tmv ? `（${tmv}）：` : "";
        return pre + u.t;
      });
      return (head ? [head] : []).concat(lines).join("\n");
    };
    const bindTrCopy = (root) => {
      const b = root.querySelector("[data-trcopy]"); if (!b) return;
      const msg = root.querySelector("[data-trmsg]");
      b.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(trCopyText()); if (msg) msg.textContent = ""; b.textContent = "コピーしました"; setTimeout(() => (b.textContent = "全文をコピー"), 1500); }
        catch { if (msg) msg.textContent = "コピーできませんでした。文字を選んで Ctrl+C でコピーしてください"; }
      });
    };
    // Webhook で届いた中身から、録画のファイルらしい URL を探す（mp4・m3u8・webm、または download／recording／media／video_url の項目）（2026-11-12）
    const media = (() => { const hits = []; const walk = (o, k0, d) => { if (d > 6 || o == null) return; if (typeof o === "string") { if (/^https?:\/\//.test(o) && (/\.(mp4|m3u8|webm|mov|m4a|mp3|wav)(\?|$)/i.test(o) || /(download|recording|media|video_url|audio_url|file_url)/i.test(k0 || ""))) hits.push({ k: k0, u: o }); return; } if (Array.isArray(o)) { o.forEach((x) => walk(x, k0, d + 1)); return; } if (typeof o === "object") for (const [k, x] of Object.entries(o)) walk(x, k, d + 1); }; walk(p, "", 0); return hits; })();
    const playable = media.find((h) => /\.(mp4|webm|mov|m4a|mp3|wav)(\?|$)/i.test(h.u)) || media[0] || null;
    // SF の更新は会社のカードでまとめてする（2026-11-15 田中さん「商談のところの SF 連携は削除」）
    const tabs = [["tr", "文字起こし"], ["mn", "議事録"], ["sm", "要約"], ["an", "FB & 分析"]];
    const pane = (k) => {
      if (k === "tr") return tr.length ? `<div style="display:flex;justify-content:flex-end;align-items:center;gap:8px;margin-bottom:6px"><span class="mc-note" data-trmsg></span><button type="button" class="mt-btn ghost" data-trcopy>全文をコピー</button></div><div class="mt-tr">${tr.map((u) => `<div class="ln">${u.at != null ? `<span class="tm">${esc(typeof u.at === "number" ? `${Math.floor(u.at / 60)}:${String(Math.floor(u.at % 60)).padStart(2, "0")}` : String(u.at).slice(11, 16))}</span>` : ""}${u.s ? `<span class="spk">${esc(u.s)}</span>` : ""}<span>${esc(u.t)}</span></div>`).join("")}</div>`
        : '<div class="mt-wait">文字起こしは、まだ kinbot に入っていません。MiiTel の Webhook で文字起こしごと届いた会議は、ここに話した人つきで出ます。録画と文字起こしは上の「MiiTel で開く」から見られます。</div>';
      if (k === "mn") return minutesHtml ? minutesHtml : minutes ? `<div class="mt-doc">${esc(minutes)}</div>` : '<div class="mt-wait">MiiTel の議事録は、まだ kinbot に入っていません（MiiTel の Webhook の通知ルールに「議事録作成完了時」を足すと届きます）。</div>';
      if (k === "sm" || k === "an") return tr.length >= 6 ? '<div id="mtRv"><div class="mt-wait">読み込んでいます…</div></div>' : '<div class="mt-wait">文字起こしが入った会議から、kinbot が要約を作ります。この会議にはまだ文字起こしがありません。</div>';
      if (k === "ml") return tr.length ? '<div id="mtMl"></div>' : '<div class="mt-wait">文字起こしが入った会議から、御礼メールを作れます。この会議にはまだ文字起こしがありません。</div>';
      return '<div id="mtSf" class="mt-sf"><div class="mt-wait">SF の商談を読み込んでいます…</div></div>';
    };
    if (mtOpen.tab === "ml" || mtOpen.tab === "sf") mtOpen.tab = "tr";   // 御礼メールのタブはやめた（2026-11-14）
    const cur = mtOpen.tab || "tr";
    const hasVid = !!(p.mt_video && p.mt_video.fileId);
    main.innerHTML = `${hasVid ? `<video class="mt-video" id="mtVideo" controls preload="metadata" playsinline></video>` : `<div class="mt-rec"><b>録画はまだ kinbot にありません</b><button type="button" class="mt-grab" data-grab>録画を kinbot に取り込む</button><a href="${esc(url)}" target="_blank" rel="noopener" style="background:none;color:#CFF5F7;font-weight:700;padding:0">MiiTel で見る ↗</a><small id="mtGrabSt" style="opacity:.85"></small></div>`}${tr.length >= 6 ? '<div class="ch-wrap" id="mtCh" style="margin-top:10px"></div>' : ""}
      <div class="mt-title"><div class="mt-tw"><input class="mt-tin" id="mtTitleIn" value="${esc((cal && cal.title) || it.title || "")}" placeholder="商談名" title="直して Enter で保存" /><button type="button" class="mt-calbtn" id="mtCalBtn" title="Google カレンダーの予定から選ぶ" aria-label="カレンダーから選ぶ"><svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true"><rect x="2.5" y="4" width="15" height="13.5" rx="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M2.5 8.5h15M6.5 2.5v3M13.5 2.5v3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button><div class="mt-calp" id="mtCalP" hidden></div></div><a class="mt-btn ghost" href="${esc(url)}" target="_blank" rel="noopener">MiiTel で開く ↗</a></div>
      ${calWhy ? `<div class="mc-note" style="margin:-4px 0 10px;font-size:11.5px">📅 ${esc(calWhy)}</div>` : ""}<div class="mt-fields">${cal && cal.company && cal.company !== "(無題)" ? `<div><span>会社</span><b>${esc(cal.company)}${cal.sf && cal.sf.leadId ? ` <a href="https://ap10.lightning.force.com/lightning/r/Lead/${esc(cal.sf.leadId)}/view" target="_blank" rel="noopener" style="font-size:11px">SFのリード ↗</a>` : ""}${cal.sf && cal.sf.accountId ? ` <a href="https://ap10.lightning.force.com/lightning/r/Account/${esc(cal.sf.accountId)}/view" target="_blank" rel="noopener" style="font-size:11px">SFの取引先 ↗</a>` : ""}</b></div>` : ""}<div><span>担当</span><select class="mt-repsel" id="mtRepSel" title="担当を直す"><option value="">${esc(hostOf(mtAll.find((x) => x.id === id) || it))}</option></select></div><div><span>日時</span><b>${at ? `${md(at)}（${wk(at)}） ${hm(at)}` : "—"}</b></div><div><span>長さ</span><b>${it.duration_sec ? Math.round(it.duration_sec / 60) + "分" : "—"}</b></div><div><span>参加者</span><b>${esc(/\[object Object\]/.test(it.participants || "") ? "—" : it.participants || "—")}</b></div></div>
      <div class="mt-tabs">${tabs.map(([k, l]) => `<button type="button" data-mtab="${k}" class="${k === cur ? "on" : ""}">${l}</button>`).join("")}</div>
      <div id="mtPane">${pane(cur)}</div>
      ${p && p.source !== "claude-mcp" && Object.keys(p).length ? `<details class="mt-raw" style="margin-top:16px"><summary style="cursor:pointer;font-size:12px;color:#5C7377;font-weight:700">MiiTel から届いた中身（項目の確かめ用）</summary><pre style="white-space:pre-wrap;font-size:11px;background:#F2FAFB;border-radius:10px;padding:10px;max-height:320px;overflow:auto">${esc(JSON.stringify(p, (k, x) => (typeof x === "string" && x.length > 300 ? x.slice(0, 300) + "…" : Array.isArray(x) && x.length > 5 ? [...x.slice(0, 5), `…ほか${x.length - 5}件`] : x), 2))}</pre></details>` : ""}`;
    // 録画：ドライブに置いた録画を HLS（バイトの範囲つき）で再生
    if (hasVid) { const ve = $("mtVideo"); const src = `/api/mochica/miitel/video/${encodeURIComponent(id)}.m3u8`;
      if (window.Hls && window.Hls.isSupported()) { const h = new window.Hls(); h.loadSource(src); h.attachMedia(ve); } else ve.src = src; }
    // 商談名：直して保存・カレンダーの予定から選ぶ（kinbot の商談履歴と同じ）（2026-11-14 田中さん）
    bindTrCopy(main);
    mtTitleTools(id, it);
    // 担当を直す（kinbot のアカウントから選ぶ。MOCHICA のメンバーが上）（2026-11-14 田中さん「担当者名を変えられるように」）
    mtRepTools(id);
    // 商談の段階（kinbot と同じ帯と一覧）（2026-11-14 田中さん）
    if (tr.length >= 6) mtChapters(id, tr, (p.mt_chapters && p.mt_chapters.chapters) || [], Number(it.duration_sec) || 0, hostOf(mtAll.find((x) => x.id === id) || it));
    // 録画の取り込み：拡張機能が MiiTel の会議を裏で開いて、録画の細切れを kinbot に送る
    const gb = main.querySelector("[data-grab]"); if (gb) gb.addEventListener("click", () => {
      if (!document.documentElement.dataset.kbMiitelExt) { alert("拡張機能「kinbot MiiTel 連携」が必要です（kinbot の設定 → 拡張機能 → MiiTel からダウンロード）。入れて、この画面を開き直してください。"); return; }
      if (!confirm("MiiTel にログインしたまま、この会議を裏のタブで開いて、録画を kinbot（Google ドライブ）に取り込みます。1時間の会議で数分かかります。始めますか？")) return;
      window.postMessage({ __kbMiitelCrawl: true, urls: [`${url}#kbGrabVideo`] }, "*"); gb.disabled = true; gb.textContent = "取り込んでいます…";
      const t0 = Date.now(); const tick = setInterval(() => { try { const pg = JSON.parse(document.documentElement.dataset.kbMtVid || "null"); const sEl = $("mtGrabSt");
        if (pg && pg.at > t0 && pg.videoId === id) { if (pg.error) { clearInterval(tick); gb.disabled = false; gb.textContent = "もう一度取り込む"; if (sEl) sEl.textContent = "取り込めませんでした：" + pg.error; }
          else if (pg.done) { clearInterval(tick); if (sEl) sEl.textContent = "取り込みました。開き直しています…"; setTimeout(() => mtOpen(id), 3000); }
          else if (sEl) sEl.textContent = `${pg.i}/${pg.total}`; } } catch {} }, 3000); });
    main.querySelectorAll("[data-mtab]").forEach((b) => b.addEventListener("click", () => { mtOpen.tab = b.dataset.mtab; main.querySelectorAll("[data-mtab]").forEach((x) => x.classList.toggle("on", x === b)); $("mtPane").innerHTML = pane(b.dataset.mtab); bindTrCopy($("mtPane")); if (b.dataset.mtab === "sf") mtSfLoad(id, { title: (cal && cal.title) || it.title || "", at: it.started_at, review: p.mt_review, co: (cal && cal.company) || "" }); if (b.dataset.mtab === "sm" || b.dataset.mtab === "an") mtReview(id, tr, b.dataset.mtab, p.mt_review); if (b.dataset.mtab === "ml") mtThanks(id, tr, it, p); }));
    mtDeep.saved = p.mt_deep ? { id, d: p.mt_deep } : (mtDeep.saved && mtDeep.saved.id === id ? mtDeep.saved : null);
    if (cur === "sm" || cur === "an") mtReview(id, tr, cur, p.mt_review);
    if (cur === "ml") mtThanks(id, tr, it, p);
    if (cur === "sf") mtSfLoad(id, { title: (cal && cal.title) || it.title || "", at: it.started_at, review: p.mt_review, co: (cal && cal.company) || "" });
  }
  // ブラウザの自動入力（メールアドレスなど）が探す欄に入って「0件」になるのを防ぐ（2026-11-12）
  // Bales に SF の情報を入れる：SF の Mochica（リード）の値を、リードの ID で（2026-11-13）
  { const rb = $("mcBalesRun"); if (rb) rb.addEventListener("click", async () => {
      const sc = ($("mcBalesScope") || {}).value || "lost"; rb.disabled = true; rb.textContent = "集計しています…（1〜2分）"; const box = $("mcBalesSum");
      try { const d = await api(`/api/mochica/bales/leads/summary?fresh=1&scope=${sc}`);
        box.innerHTML = `SF の Mochica（リード）<b>${d.count.toLocaleString()}</b> 件（失注日あり ${d.lost.toLocaleString()} 件）<div style="margin-top:6px;font-size:12px">${d.fields.filter((f0) => f0.filled).map((f0) => `${esc(f0.label)} ${f0.filled.toLocaleString()}`).join("・")}</div>` + (d.sample || []).map((r) => `<div style="margin-top:8px;padding:8px 10px;background:#F2FAFB;border-radius:10px"><b>${esc(r["会社名"])}</b>（${esc(r.SalesforceID)}）　失注 ${esc(r["失注商談失注日"])}・${esc(r["失注商談失注理由大"])}${r["失注商談失注理由中"] ? `／${esc(r["失注商談失注理由中"])}` : ""}</div>`).join("");
        const a = $("mcBalesCsv"); a.href = `/api/mochica/bales/leads.csv?scope=${sc}`; a.style.display = "";
      } catch (e) { box.textContent = "集計できませんでした：" + e.message; } finally { rb.disabled = false; rb.textContent = "もう一度集計する"; } }); }
  // 拡張機能で、文字起こしがまだの会議を MiiTel で裏で開いて読む（1回30件まで）（2026-11-12）
  { const rb = $("mtRead"); if (rb) rb.addEventListener("click", () => {
      if (!document.documentElement.dataset.kbMiitelExt) { alert("拡張機能「kinbot MiiTel 連携」が必要です（kinbot の設定 → 拡張機能 → MiiTel からダウンロード）。入れて、この画面を開き直してください。"); return; }
      // 自動と同じ流れ（新しい会議の一覧 → 文字起こし・録画がまだの会議）を今すぐ動かす（2026-11-12）
      if (!confirm("MiiTel にログインしたまま、新しい会議を探して、文字起こし・議事録・録画がまだの会議を裏のタブで読みます（20分ごとにも自動で動いています）。今すぐ始めますか？")) return;
      window.postMessage({ __kbMiitelAutoNow: true }, "*"); rb.disabled = true; rb.textContent = "読んでいます…";
      const tick0 = setInterval(() => { try { const c = JSON.parse(document.documentElement.dataset.kbMtCrawl || "null"); if (c && c.total) rb.textContent = `読んでいます… ${c.done}/${c.total}`; if (c && c.at > Date.now() - 30000 && c.done >= c.total) { clearInterval(tick0); rb.disabled = false; loadMeetings(); } } catch {} }, 5000);
      return;
      let urls = mtAll.filter((m) => !m.transcript_len).slice(0, 30).map((m) => m.url || `https://mochica.app.miitel.com/app/video/${m.id}`);
      // まだ会議が無いときは、MiiTel の会議履歴のページを裏で開いて、会議の一覧を読み込む（そのあと、もう一度押すと文字起こし・議事録を読む）
      if (!urls.length) { urls = ["https://mochica.app.miitel.com/app/video"]; if (!confirm("MiiTel にログインしたまま、MiiTel の会議履歴のページを裏のタブで開いて、会議の一覧を読み込みます（15秒ほど）。始めますか？")) return; }
      else if (!confirm(`MiiTel にログインしたまま、${urls.length}件の会議を裏のタブで1件ずつ開いて読みます（1件15秒ほど・全部で${Math.ceil(urls.length * 15 / 60)}分ほど）。始めますか？`)) return;
      window.postMessage({ __kbMiitelCrawl: true, urls }, "*"); rb.disabled = true; rb.textContent = "読んでいます…（終わったら一覧を開き直してください）";
      const tick = setInterval(() => { try { const c = JSON.parse(document.documentElement.dataset.kbMtCrawl || "null"); if (c && c.total) rb.textContent = `読んでいます… ${c.done}/${c.total}`; if (c && c.done >= c.total) { clearInterval(tick); rb.disabled = false; loadMeetings(); } } catch {} }, 5000);
    }); }
  // 拡張機能の様子は、ヘッダーのボタンで開く小さな窓に（2026-11-13 田中さん）
  { const btn = $("mtDiagBtn"), pop = $("mtDiagPop"); if (btn && pop) { btn.addEventListener("click", (e) => { e.stopPropagation(); pop.hidden = !pop.hidden; btn.setAttribute("aria-expanded", String(!pop.hidden)); });
      document.addEventListener("click", (e) => { if (!pop.hidden && !e.target.closest(".mt-diag-w")) { pop.hidden = true; btn.setAttribute("aria-expanded", "false"); } }); } }
  // 拡張機能の様子（見た MiiTel の通り道・送った結果）を5秒ごとに出す（2026-11-12）
  setInterval(() => { const b = $("mtDiagBody"); if (!b) return; const ext = document.documentElement.dataset.kbMiitelExt; let dg = null; try { dg = JSON.parse(document.documentElement.dataset.kbMtDiag || "null"); } catch {}
    let cr = null; try { cr = JSON.parse(document.documentElement.dataset.kbMtCrawl || "null"); } catch {}
    let vp = null; try { vp = JSON.parse(document.documentElement.dataset.kbMtVid || "null"); } catch {}
    // ボタンは、拡張が見えない・送り直し待ちがある・送れなかった・録画を取り込めなかったときだけ出す（2026-12-06 オーナー決定。動いている間は一度も押されなかった）。
    //   開いて読んでいる途中で直っても、閉じるまでは消さない（読んでいる物が消えないように）
    { const w = $("mtDiagW"), pop = $("mtDiagPop"); const bad = !ext || !!(dg && (dg.pending > 0 || (dg.last || []).some((x) => !x.ok))) || !!(vp && vp.error);
      if (w) w.hidden = !bad && !(pop && !pop.hidden); }
    { const st = $("mtAutoSt"); if (st) st.textContent = !ext ? "拡張機能が見えません" : cr && cr.done < cr.total && Date.now() - cr.at < 1800000 ? `自動で読んでいます ${cr.done}/${cr.total}${vp && !vp.done && !vp.error && Date.now() - vp.at < 300000 ? `（録画 ${vp.i || 0}/${vp.total || "?"}）` : ""}` : "20分ごとに自動で読みます"; }
    b.innerHTML = !ext ? "拡張機能 kinbot-ext（1.6.1 以上）が見えません。入れ直して、この画面を開き直してください。" : `${cr ? `裏で開いた数：${cr.done}/${cr.total}<br>` : ""}${vp ? `録画：${vp.error ? `取り込めませんでした（${esc(vp.error)}）` : vp.done ? "取り込みました" : `${vp.i || 0}/${vp.total || "?"}`}<br>` : ""}送り直し待ち：${dg ? dg.pending : 0}件<br>送った結果：${dg && dg.last.length ? dg.last.map((x) => `${esc(x.kind)}（${x.ok ? "OK" : "NG " + esc(String(x.status))}・${Math.round(x.len / 1000)}k）`).join("、") : "まだなし"}<br>見た MiiTel の通り道：${dg && dg.seen.length ? dg.seen.map((x) => esc(x.path)).join("<br>") : "まだなし（MiiTel のページを開くと出ます）"}`; }, 5000);
  { const q = $("mtQ"); if (q) { q.addEventListener("input", mtDraw); const clr = () => { if (/@/.test(q.value)) { q.value = ""; mtDraw(); } }; setTimeout(clr, 300); setTimeout(clr, 1500); } }
  // ===== SF 連携：ステージごとの項目を議事録から埋めて、SF の「新規」の商談に書く（2026-11-13）=====
  // SF 連携：kinbot と同じく、上で SF の商談を探して結びつけ、下で「活動記録」と「ステージ・項目更新」に分ける。項目は縦に並べる（2026-11-14 田中さん）
  async function mtSfLoad(vid, ctx = {}) {
    const root = ctx.root || $("mtSf"); if (!root) return; let box = root;
    let d; try { d = await api(`/api/mochica/sf/form?vid=${encodeURIComponent(vid)}${ctx.coMode ? "&co=1" : ""}`); } catch (e) { box.innerHTML = `<div class="mt-wait">読めませんでした：${esc(e.message)}</div>`; return; }
    if (ctx.coMode) {
      // 会社のカード：結びつけた SF の商談を、えらんだ商談の文字起こし・要約を元に更新する（2026-11-15）
      if (!d.opp) { root.innerHTML = '<div class="ov-muted">SF の商談が読めませんでした。上の結びつきを確かめてください。</div>'; return; }
      const list = ctx.meetings || [];
      root.innerHTML = `${list.length > 1 ? `<label class="mt-sf-base"><span>元にする商談</span><select data-sfbase>${list.map((m) => `<option value="${esc(m.id)}" ${m.id === vid ? "selected" : ""}>${esc(m.label)}</option>`).join("")}</select></label>` : ""}
        <div class="mt-sf-sub"><button type="button" data-sfsub="act" class="${mtSfLoad.sub === "act" ? "on" : ""}">活動記録</button><button type="button" data-sfsub="stage" class="${mtSfLoad.sub !== "act" ? "on" : ""}">ステージ・項目更新</button></div><div data-sfpane></div>`;
      const bs = root.querySelector("[data-sfbase]"); if (bs) bs.addEventListener("change", () => ctx.onBase && ctx.onBase(bs.value));
    } else {
    const link = async (oppId) => { try { await api(`/api/mochica/miitel/meetings/${encodeURIComponent(vid)}/sfopp`, { method: "POST", body: JSON.stringify({ oppId }) }); mtSfLoad(vid, ctx); } catch (e) { alert(e.message); } };
    root.innerHTML = `<div class="mt-sf-find"><input type="search" data-sfq value="${esc(ctx.co || "")}" placeholder="会社名・商談名で SF の商談を探す"><button type="button" class="mt-btn" data-sfgo>商談を検索</button></div><div class="mt-sf-res" data-sfres></div>
      ${d.opp ? `<div class="mt-sf-linked"><div><b><a href="${esc(d.sfBase)}/lightning/r/Opportunity/${esc(d.opp.Id)}/view" target="_blank" rel="noopener">${esc(d.opp.Name)} ↗</a></b><small>${esc((d.opp.Account && d.opp.Account.Name) || "")} ・ ステージ：${esc(d.opp.StageName || "—")} ・ 完了予定：${esc(d.opp.CloseDate || "—")}${d.opp._byCompany ? " ・ 会社のカードで結びつけた商談" : d.opp._linked ? "" : " ・ 会社名から自動で結びつけました"}</small></div><button type="button" class="mt-sf-unlink" data-sfun>解除</button></div>
        <div class="mt-sf-sub"><button type="button" data-sfsub="act" class="${mtSfLoad.sub === "act" ? "on" : ""}">活動記録</button><button type="button" data-sfsub="stage" class="${mtSfLoad.sub !== "act" ? "on" : ""}">ステージ・項目更新</button></div><div data-sfpane></div>`
      : '<div class="mt-wait">SF の商談が結びついていません。上で会社名を入れて「商談を検索」を押し、結びつける商談を選んでください。</div>'}`;
    const qi = root.querySelector("[data-sfq]"), res = root.querySelector("[data-sfres]");
    const search = async () => { const q = qi.value.trim(); if (!q) return; res.innerHTML = '<div class="mc-note" style="padding:6px 2px">探しています…</div>';
      try { const r = await api(`/api/mochica/sf/search?q=${encodeURIComponent(q)}`); res.innerHTML = r.items.length ? r.items.map((o) => `<button type="button" class="mt-sf-cand" data-opp="${esc(o.Id)}"><b>${esc(o.Name)}</b><small>${esc(o.StageName || "")} ・ ${esc((o.Account && o.Account.Name) || "")} ・ ${esc(o.CloseDate || "")}${o.RecordType ? ` ・ ${esc(o.RecordType.Name)}` : ""}</small></button>`).join("") : '<div class="mc-note" style="padding:6px 2px">見つかりませんでした。</div>';
        res.querySelectorAll("[data-opp]").forEach((b) => b.addEventListener("click", () => link(b.dataset.opp))); } catch (e) { res.innerHTML = `<div class="mc-note">探せませんでした：${esc(e.message)}</div>`; } };
    root.querySelector("[data-sfgo]").addEventListener("click", search); qi.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) search(); });
    if (!d.opp) { if (qi.value) search(); return; }
    root.querySelector("[data-sfun]").addEventListener("click", () => { if (confirm("この商談との結びつきを外しますか？（SF の中身は変わりません）")) link(""); });
    }
    const paneEl = root.querySelector("[data-sfpane]");
    root.querySelectorAll("[data-sfsub]").forEach((b) => b.addEventListener("click", () => { mtSfLoad.sub = b.dataset.sfsub; root.querySelectorAll("[data-sfsub]").forEach((x) => x.classList.toggle("on", x === b)); showSub(); }));
    // 活動記録：kinbot の案件画面と同じ仕様（活動種別・次回アクション種別・次回アクション日・説明、商談から読み取る、過去の活動）（2026-11-14 田中さん）
    const actDraw = async () => {
      const rv = (mtReview._last && mtReview._last.id === vid ? mtReview._last.rv : null) || ctx.review || null; const sumTxt = rv && rv.summary ? (rv.summary.formatted && !rv.summary.key_points ? rv.summary.formatted : mtSumText(rv.summary)) : "";
      const ICO1 = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="vertical-align:-2px;margin-right:4px"><circle cx="8" cy="8" r="7" fill="#0d5b47"/><path d="M8 4v4l3 2" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/></svg>';
      const ICO2 = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="vertical-align:-2px;margin-right:4px"><rect x="2" y="3" width="12" height="11" rx="1.5" fill="#0d5b47"/><rect x="4" y="6" width="8" height="1.5" rx=".75" fill="#fff"/><rect x="4" y="9" width="6" height="1.5" rx=".75" fill="#fff"/></svg>';
      paneEl.innerHTML = `<div class="sf-section-box"><div class="sf-section-title">${ICO1}活動を記録</div><div data-tf-box><div class="empty-state">項目を読み込み中…</div></div>
          <div class="sf-autofill-row"><button type="button" class="btn btn-ghost" data-tread>商談から読み取る</button><span class="sf-autofill-note" data-tnote>この商談の要約・文字起こしから、活動種別・次回アクション・説明を埋めます</span></div>
          <div class="sf-field" style="margin-top:8px"><button class="btn sf-btn-secondary" data-tsave>活動を記録</button></div><div data-tmsg></div></div>
        <div class="sf-section-box"><div class="sf-section-title">${ICO2}過去の活動</div><div data-thist><div class="sf-ss-note">読み込み中…</div></div></div>`;
      const fbox = paneEl.querySelector("[data-tf-box]");
      let fields = [];
      try { fields = (await api("/api/salesforce/task-describe")).fields || []; } catch (e) { fbox.innerHTML = `<div class="sf-ss-note">SF の活動の項目を読めませんでした：${esc(e.message)}</div>`; }
      const normL = (x) => String(x || "").replace(/[\s　()（）_]/g, "").toLowerCase();
      const byL = {}; for (const f of fields) if (f.label) byL[normL(f.label)] = f;
      const picked = []; for (const w of ["活動種別", "次回アクション種別", "次回アクション日", "説明", "コメント"]) { const f = byL[normL(w)]; if (f && !picked.includes(f)) picked.push(f); }
      const isDescF = (f) => /説明|コメント|description/i.test(f.label || f.name);
      const fieldHtml = (f) => { const label = esc(f.label || f.name) + (f.required ? ' <span class="sf-req">＊必須</span>' : "");
        if (f.type === "picklist" && f.picklistValues && f.picklistValues.length) { let pv = f.picklistValues;
          if (/活動種別/.test(f.label || "")) { const allow = ["電話", "メール", "商談", "再商談", "ネクストアクション"]; const ord = (o) => { const i = allow.indexOf(o.label || o.value); return i === -1 ? allow.indexOf(o.value) : i; }; pv = pv.filter((o) => ord(o) !== -1).sort((x, y) => ord(x) - ord(y)); }
          return `<div class="sf-field"><label>${label}</label><select class="sf-select" data-sf-task-field="${esc(f.name)}"><option value=""></option>${pv.map((o) => `<option value="${esc(o.value)}">${esc(o.label || o.value)}</option>`).join("")}</select></div>`; }
        if (f.type === "textarea" || isDescF(f)) return `<div class="sf-field"><label>${label}</label><textarea class="sf-textarea" data-sf-task-field="${esc(f.name)}" rows="8">${esc(isDescF(f) ? sumTxt : "")}</textarea></div>`;
        if (f.type === "date") return `<div class="sf-field"><label>${label}</label><input type="date" class="sf-input" data-sf-task-field="${esc(f.name)}"></div>`;
        return `<div class="sf-field"><label>${label}</label><input type="text" class="sf-input" data-sf-task-field="${esc(f.name)}"></div>`; };
      if (fields.length) fbox.innerHTML = picked.length ? picked.map(fieldHtml).join("") : `<div class="sf-field"><label>件名</label><input type="text" class="sf-input" data-sf-task-field="Subject" value="${esc("【商談】" + (ctx.title || ""))}"></div><div class="sf-field"><label>説明</label><textarea class="sf-textarea" data-sf-task-field="Description" rows="8">${esc(sumTxt)}</textarea></div>`;
      const inputs = () => [...paneEl.querySelectorAll("[data-sf-task-field]")];
      const typeOf = (api) => (fields.find((f) => f.name === api) || {}).type || "";
      // 商談から読み取る：説明は要約、ほかは AI で
      paneEl.querySelector("[data-tread]").addEventListener("click", async (e) => { const btn = e.target; const note = paneEl.querySelector("[data-tnote]");
        const ins = inputs(); const descEl = ins.find((el) => isDescF(fields.find((f) => f.name === el.dataset.sfTaskField) || { name: el.dataset.sfTaskField }));
        if (descEl && sumTxt && !descEl.value.trim()) descEl.value = sumTxt;
        const fl = ins.filter((el) => el !== descEl).map((el) => ({ api: el.dataset.sfTaskField, label: (el.closest(".sf-field")?.querySelector("label")?.textContent || "").trim(), type: el.tagName === "SELECT" ? "picklist" : el.type === "date" ? "date" : "string", options: el.tagName === "SELECT" ? [...el.options].map((o) => o.textContent).filter(Boolean) : [] }));
        btn.disabled = true; btn.textContent = "読み取り中…"; note.textContent = "商談の内容を読み取っています…";
        try { const r = await api("/api/mochica/sf/task-suggest", { method: "POST", body: JSON.stringify({ vid, fields: fl }) }); let n = 0;
          for (const el of ins) { if (el === descEl) continue; const v = (r.values || {})[el.dataset.sfTaskField]; if (v == null || v === "") continue;
            if (el.tagName === "SELECT") { const o = [...el.options].find((x) => x.value === v || x.textContent === v); if (o) { el.value = o.value; n++; } } else { el.value = v; n++; } }
          const dEl = ins.find((el) => el.type === "date" && /次回アクション日/.test(el.closest(".sf-field")?.textContent || ""));
          if (dEl && !dEl.value) { const t = new Date(Date.now() + 7 * 86400000 + 9 * 3600000); dEl.value = t.toISOString().slice(0, 10); n++; }
          note.textContent = descEl && descEl.value.trim() ? `説明に要約を入れ、${n}項目を読み取りました。確かめてから記録してください。` : `${n}項目を読み取りました。要約がまだないので、説明は空です（「要約」タブで作れます）。`;
        } catch (err) { note.textContent = "読み取れませんでした：" + err.message; } finally { btn.disabled = false; btn.textContent = "商談から読み取る"; } });
      // 活動を記録：kinbot と同じ API（活動種別が「商談」で次回アクションがあれば、商談とネクストアクションの2つに分けて記録）
      paneEl.querySelector("[data-tsave]").addEventListener("click", async (e) => { const btn = e.target; const msg = paneEl.querySelector("[data-tmsg]"); const fv = {};
        for (const el of inputs()) { const api0 = el.dataset.sfTaskField; const v = String(el.value ?? "").trim(); if (v === "") continue; const t = typeOf(api0);
          if (["double", "currency", "int", "percent"].includes(t)) { const n = Number(v.replace(/[,¥￥\s]/g, "")); if (!isNaN(n)) fv[api0] = n; } else fv[api0] = v; }
        btn.disabled = true; btn.textContent = "記録中…";
        try { await api("/api/salesforce/task", { method: "POST", body: JSON.stringify({ opportunityId: d.opp.Id, fields: fv }) }); msg.innerHTML = '<div style="color:#0d5b47;font-size:13px;padding:6px 2px;">活動を記録しました</div>'; loadHist(); }
        catch (err) { msg.innerHTML = `<div style="color:#B4441F;font-size:13px;padding:6px 2px;">記録できませんでした：${esc(err.message)}</div>`; } finally { btn.disabled = false; btn.textContent = "活動を記録"; } });
      // 過去の活動：kinbot と同じ見え方（次回アクションはチェックで完了、編集・削除）
      const hist = paneEl.querySelector("[data-thist]");
      // この商談の活動に加えて、その会社（取引先）の活動もまとめて出す。Integration の自動の記録は、ふだんは隠す（2026-11-14）
      let showAuto = false;
      const loadHist = async () => { hist.innerHTML = '<div class="sf-ss-note">SF から読み込んでいます…</div>';
        let r0 = {}; try { r0 = await api(`/api/mochica/sf/tasks?oppId=${encodeURIComponent(d.opp.Id)}${showAuto ? "&all=1" : ""}`); } catch (e) { hist.innerHTML = `<div class="sf-ss-note">読めませんでした：${esc(e.message)}</div>`; return; }
        const tasks = r0.tasks || [];
        const autoNote = r0.hiddenAuto ? `<div class="sf-ss-note" style="margin-bottom:6px">自動の記録（Integration）${r0.hiddenAuto}件を隠しています。<a href="#" data-showauto>出す</a></div>` : (showAuto ? '<div class="sf-ss-note" style="margin-bottom:6px"><a href="#" data-showauto>自動の記録を隠す</a></div>' : "");
        if (!tasks.length) { hist.innerHTML = autoNote + `<div class="sf-ss-note">${r0.account ? "この商談と会社には、まだ活動の記録がありません。" : "まだ活動の記録がありません。"}</div>`; const sa = hist.querySelector("[data-showauto]"); if (sa) sa.addEventListener("click", (e) => { e.preventDefault(); showAuto = !showAuto; loadHist(); }); return; }
        hist.innerHTML = autoNote + tasks.map((t) => { const date = t.activityDate || (t.createdDate || "").slice(0, 10) || ""; const desc = (t.description || "").trim(); const short = desc.length > 140 ? desc.slice(0, 140) + "…" : desc;
          const nd = (t.nextDate || "").slice(0, 10); const late = nd && !t.isClosed && new Date(nd + "T23:59:59").getTime() < Date.now(); const hasNext = !!(t.nextKind || nd) && String(t.actKind || "") !== "商談";
          return `<div class="sf-task-item" data-tid="${esc(t.id)}"><div class="sf-task-head"><span class="sf-task-subj">${esc(t.subject || "(件名なし)")}</span><span class="sf-task-meta">${esc(date)}${t.owner ? " ・ " + esc(t.owner) : ""}${t.where ? " ・ " + esc(t.where) : ""}</span></div>
            ${t.actKind ? `<div class="sf-task-row"><span class="sf-task-k">活動種別</span><span>${esc(t.actKind)}</span></div>` : ""}
            ${hasNext ? `<label class="sf-task-row sf-task-nextrow${t.isClosed ? " sf-next-done" : ""}"><span class="sf-task-k">次回アクション</span><span class="sf-next-body"><input type="checkbox" class="sf-task-done-chk" ${t.isClosed ? "checked" : ""}><span class="sf-next-label">${t.nextKind ? esc(t.nextKind) : "（種別なし）"}</span>${nd ? `<span class="sf-task-next${late ? " sf-task-late" : ""}">${esc(nd)}</span>` : ""}<span class="sf-next-state">${t.isClosed ? "完了" : "未完了"}</span></span></label>` : ""}
            ${short ? `<div class="sf-task-row"><span class="sf-task-k">説明</span><span class="sf-task-desc">${esc(short)}</span></div>` : ""}
            <div class="sf-task-actions"><button type="button" class="btn btn-ghost sf-task-edit">編集</button><button type="button" class="btn btn-ghost sf-task-del">削除</button></div></div>`; }).join("");
        { const sa = hist.querySelector("[data-showauto]"); if (sa) sa.addEventListener("click", (e) => { e.preventDefault(); showAuto = !showAuto; loadHist(); }); }
        hist.querySelectorAll(".sf-task-item").forEach((el) => { const t = tasks.find((x) => x.id === el.dataset.tid) || {};
          const chk = el.querySelector(".sf-task-done-chk"); if (chk) chk.addEventListener("change", async () => { chk.disabled = true; try { await api(`/api/salesforce/task/${encodeURIComponent(t.id)}/status`, { method: "PUT", body: JSON.stringify({ done: chk.checked }) }); loadHist(); } catch (err) { alert("状況を変えられませんでした：" + err.message); chk.checked = !chk.checked; chk.disabled = false; } });
          el.querySelector(".sf-task-edit").addEventListener("click", () => { if (el.querySelector(".sf-task-editbox")) return; const bx = document.createElement("div"); bx.className = "sf-task-editbox";
            bx.innerHTML = `<div class="sf-field"><label>件名</label><input type="text" class="sf-input" data-tf="Subject" value="${esc(t.subject || "")}"></div><div class="sf-field"><label>期日</label><input type="date" class="sf-input" data-tf="ActivityDate" value="${esc((t.activityDate || "").slice(0, 10))}"></div><div class="sf-field"><label>状況</label><input type="text" class="sf-input" data-tf="Status" value="${esc(t.status || "")}"></div><div class="sf-field"><label>説明</label><textarea class="sf-textarea" data-tf="Description" rows="4">${esc(t.description || "")}</textarea></div><div class="sf-task-actions"><button type="button" class="btn sf-task-save">保存</button><button type="button" class="btn btn-ghost sf-task-cancel">キャンセル</button></div><div class="sf-ss-note sf-task-msg"></div>`;
            el.appendChild(bx); bx.querySelector(".sf-task-cancel").addEventListener("click", () => bx.remove());
            bx.querySelector(".sf-task-save").addEventListener("click", async () => { const f = {}; bx.querySelectorAll("[data-tf]").forEach((i) => { const v = (i.value || "").trim(); if (v !== "") f[i.dataset.tf] = v; });
              try { await api(`/api/salesforce/task/${encodeURIComponent(t.id)}`, { method: "PATCH", body: JSON.stringify(f) }); loadHist(); } catch (err) { bx.querySelector(".sf-task-msg").textContent = "保存できませんでした：" + err.message; } }); });
          el.querySelector(".sf-task-del").addEventListener("click", async () => { if (!confirm("この活動を削除しますか？（SF からも消えます）")) return; try { await api(`/api/salesforce/task/${encodeURIComponent(t.id)}`, { method: "DELETE" }); loadHist(); } catch (err) { alert("削除できませんでした：" + err.message); } }); });
      };
      loadHist();
    };
    const showSub = () => { if (mtSfLoad.sub === "act") actDraw(); else { box = paneEl; draw(); } };
    const cur = d.current || {}; const curKey = (String(d.opp.StageName || "").match(/^(\d{2})/) || [])[1] || "01";
    const order = ["01", "02", "03", "04", "05", "06", "08", "99"]; const nextKey = order[Math.min(order.indexOf(curKey) + 1, order.length - 2)] || "02";
    let sel = mtSfLoad.sel && mtSfLoad.vid === vid ? mtSfLoad.sel : nextKey; mtSfLoad.vid = vid;
    const draw = () => {
      mtSfLoad.sel = sel; const def = d.defs.find((x) => x.key === sel) || d.defs[0]; const req = new Set((d.required || {})[sel] || []);
      const inp = (f) => { if (f.missing) return `<div class="mt-sf-f miss"><span>${esc(f.label)}</span><small>SF にこの名前の項目が見つかりません</small></div>`;
        const v = cur[f.name]; const r = req.has(f.name) ? `<em class="req" title="${esc(((d.requiredWhy || {})[`${sel}:${f.name}`] || []).join(" ／ ") || "SF の入力チェックで止められたことのある項目")}">必須</em>` : ""; const nm = `data-sf="${esc(f.name)}"`;
        let el;
        if (f.type === "picklist" || f.type === "multipicklist") el = `<select ${nm}><option value=""></option>${f.options.map((o) => `<option ${String(v || "") === o ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
        else if (f.type === "boolean") el = `<label class="chk"><input type="checkbox" ${nm} ${v ? "checked" : ""}> はい</label>`;
        else if (f.type === "date") el = `<input type="date" ${nm} value="${esc(v || "")}">`;
        else if (f.type === "textarea" || (f.length || 0) > 255) el = `<textarea ${nm} rows="${/メモ|現状|ヒアリング|詳細/.test(f.label) ? 6 : 3}">${esc(v || "")}</textarea>`;
        else if (["double", "int", "currency", "percent"].includes(f.type)) el = `<input type="number" ${nm} value="${esc(v ?? "")}">`;
        else el = `<input type="text" ${nm} value="${esc(v || "")}" ${f.updateable ? "" : "readonly"}>`;
        return `<label class="mt-sf-f" data-fw="${esc(f.name)}"><span>${esc(f.label)}${r}</span>${el}</label>`; };
      box.innerHTML = `<div class="mt-sf-top"><label class="mt-sf-st">ステージ（段階）を選ぶ<select data-sf-stage>${d.defs.map((x) => `<option value="${x.key}" ${x.key === sel ? "selected" : ""}>${esc(x.label)}</option>`).join("")}</select></label></div>
        <div class="mt-sf-grid">${def.fields.map(inp).join("")}</div>
        <div class="mt-sf-err" data-sf-err hidden></div>
        <div class="mt-sf-act"><button type="button" class="mt-btn ghost" data-sf-fill>議事録から AI で埋める</button><button type="button" class="mt-btn" data-sf-save>${esc(def.label.split("：")[0])}としてSFに書く</button><span class="mc-note" data-sf-msg></span></div>
        <div class="mc-note" style="margin-top:6px">「必須」は、SF の入力チェック（${d.rulesCount ? `${d.rulesCount}件を読みました` : d.rulesErr ? `読めませんでした：${esc(d.rulesErr)}` : "読み込み中"}）から読んだ項目と、SF に止められて覚えた項目です。空のままだと、書く前に止めます。札に指を置くと理由が出ます。</div>`;
      box.querySelector("[data-sf-stage]").addEventListener("change", (e) => { sel = e.target.value; draw(); });
      const vals = () => { const o = {}; box.querySelectorAll("[data-sf]").forEach((el) => { o[el.dataset.sf] = el.type === "checkbox" ? el.checked : el.value; }); return o; };
      box.querySelector("[data-sf-fill]").addEventListener("click", async (e) => { const b = e.target; b.disabled = true; b.textContent = "議事録から埋めています…（30秒ほど）";
        try { const r = await api("/api/mochica/sf/fill", { method: "POST", body: JSON.stringify({ vid, fields: def.fields.filter((f) => f.name) }) }); let n = 0;
          for (const [k, v] of Object.entries(r.values || {})) { const el = box.querySelector(`[data-sf="${k}"]`); if (!el) continue; if (el.type === "checkbox") el.checked = v === true || v === "true"; else el.value = String(v); el.closest("[data-fw]").classList.add("ai"); n++; }
          box.querySelector("[data-sf-msg]").textContent = `${n}項目を埋めました。確かめてから「SFに書く」を押してください。`;
        } catch (err) { alert(err.message); } finally { b.disabled = false; b.textContent = "議事録から AI で埋める"; } });
      box.querySelector("[data-sf-save]").addEventListener("click", async (e) => { const b = e.target; const v = vals(); const er = box.querySelector("[data-sf-err]");
        box.querySelectorAll("[data-fw]").forEach((w) => w.classList.remove("bad"));
        const lack = [...req].filter((n) => v[n] === "" || v[n] == null || v[n] === false);
        if (lack.length) { er.hidden = false; er.textContent = "このステージで必須の項目が空です。入れてから書いてください。"; lack.forEach((n) => { const w = box.querySelector(`[data-fw="${n}"]`); if (w) w.classList.add("bad"); }); return; }
        if (!confirm(`「${d.opp.Name}」を ${def.label} として SF に書きますか？`)) return; b.disabled = true;
        try { const r = await api("/api/mochica/sf/save", { method: "POST", body: JSON.stringify({ vid, oppId: d.opp.Id, stageKey: def.key, stageValue: def.stageValue, fields: v, current: cur }) });
          if (r.ok) { er.hidden = true; box.querySelector("[data-sf-msg]").textContent = "SF に書きました。"; d.opp.StageName = def.stageValue || d.opp.StageName; Object.assign(cur, v); }
          else { er.hidden = false; er.innerHTML = (r.errors || []).map((x) => `・${esc(x.message)}`).join("<br>") + '<br><small>赤い枠の項目を入れて、もう一度押してください（この項目は次から必須として覚えます）。</small>'; (r.needs || []).forEach((n) => { const w = box.querySelector(`[data-fw="${n}"]`); if (w) w.classList.add("bad"); }); ((d.required || {})[def.key] = [...new Set([...((d.required || {})[def.key] || []), ...(r.needs || [])])]); }
        } catch (err) { alert(err.message); } finally { b.disabled = false; } });
    };
    showSub();
  }
  go(location.hash.slice(1) || "mtg");
  // 下の段：頭文字の丸アイコン・名前・設定（歯車）・ログアウト（kinbot と同じ作り）
  fetch("/api/me", { credentials: "include" }).then((r) => r.json()).then((me) => {
    // 読み取りの控え（public/mcsnap.js）はログインした人ごと。前にこのブラウザを使った人と違えば、前の人の控えを消して、出ている画面を読み直す（2026-12-01）
    if (window.mcSnap && me && me.username && window.mcSnap.setUser(me.username) && location.hash === "#list" && window.mcBalesView) window.mcBalesView();
    // kincall だけのアカウント（インターン）は、ほかの MOCHICA の画面を開けないので架電だけを出す（2026-11-16）
    // インターン生（kincall だけ・MOCHICA のインサイド8名）は架電・アポイントと設定だけを出す（2026-11-16・11-18・11-30）。設定は Google・Zoom の連携に使う
    if (me && (me.kincallOnly || me.mcIntern)) { const h0 = location.hash.slice(1); window.__mcCallOnly = true; document.querySelectorAll(".side-item[data-go]").forEach((a) => { if (!MC_CALL_ONLY_OK.includes(a.dataset.go)) a.hidden = true; }); go(["apo", "intern"].includes(h0) ? h0 : "call");
      // 管理者が「リストを見せる人」に入れた人は、左の「リスト管理」を出す（中は自分の担当の会社だけ・2026-12-09 福井さん）
      if (me.mcIntern) fetch("/api/mccall/list-open/me", { credentials: "include" }).then((r) => r.json()).then((x) => {
        if (!x || !x.listed) return; window.__mcListOpen = true;
        const a = document.querySelector('.side-item[data-go="list"]'); if (a) a.hidden = false;
        if (h0 === "list") go("list");
      }).catch(() => {}); }
    if (me && me.admin && $("mcAuditLink")) $("mcAuditLink").hidden = false;   // 監査ログは管理者だけ（2026-11-19）
    // CS管理（別の画面 mccs.html）へのリンクは、インターンでない人にだけ出す（インターンはサーバーの入口で止まり、開いても何も出ないため・2026-12-10）
    if (me && !(me.kincallOnly || me.mcIntern) && $("mcCsLink")) $("mcCsLink").hidden = false;
    // AI利用状況は金額が出るので、架電の管理者にだけ出す（サーバーでも管理者かを確かめている・2026-12-22）
    if (me && !(me.kincallOnly || me.mcIntern) && $("mcAiLink")) fetch("/api/mccall/ai-use/me", { credentials: "include" }).then((r) => r.json()).then((x) => { if (x && x.show) $("mcAiLink").hidden = false; }).catch(() => {});
    const who = $("who"); if (!who || !me) return; const name = me.name || me.username || "";
    who.textContent = name ? name + (me.admin ? "（管理者）" : "") : ""; who.title = me.username || "";
    const foot = who.parentElement;
    if (foot && name && !foot.querySelector(".side-avatar")) { const av = document.createElement("span"); av.className = "side-avatar"; av.setAttribute("aria-hidden", "true"); av.textContent = String(name).trim().charAt(0).toUpperCase(); foot.insertBefore(av, who); }
    if (foot && !foot.querySelector(".side-foot-set")) { const set = document.createElement("a"); set.className = "side-foot-set"; set.href = "#settings"; set.title = "設定"; set.setAttribute("aria-label", "設定");
      set.innerHTML = '<span class="side-ico ico-set"></span><span class="side-foot-set-label">設定</span>'; set.addEventListener("click", (e) => { e.preventDefault(); go("settings"); }); who.insertAdjacentElement("afterend", set); }
    mcImpSetup(me);
  }).catch(() => {});
  // 他メンバーとして操作は SHOBO では廃止（2026-11-23 福井さん）。切りかえのボタンは出さない（kinbot（DOC）の nav.js には残る）
  //   kinbot で切りかえたまま SHOBO を開いたときに戻れなくならないよう、切りかえ中の帯と「元のアカウントに戻る」だけは残す
  function mcImpSetup(me) {
    const h = (v) => String(v || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const icon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.8-3 3-4.6 5.5-4.6s4.7 1.6 5.5 4.6"/><path d="M16 7h5m0 0-2-2m2 2-2 2M21 15h-5m0 0 2-2m-2 2 2 2"/></svg>';
    if (me.impersonating && !document.getElementById("mcImpBar")) {
      const bar = document.createElement("div"); bar.id = "mcImpBar"; bar.className = "imp-banner";
      bar.innerHTML = `<div class="imp-banner-inner"><span class="imp-banner-icon">${icon}</span><span class="imp-banner-text"><b>${h(me.impersonator_name || me.impersonator_email || "元のアカウント")}</b> として、<b>${h(me.name || me.username)}</b> の画面を操作しています</span><button type="button" class="imp-banner-btn" id="mcImpBack">元のアカウントに戻る</button></div>`;
      document.body.insertBefore(bar, document.body.firstChild); document.body.classList.add("imp-active");
      document.getElementById("mcImpBack").addEventListener("click", async () => { try { const r = await fetch("/api/impersonate/stop", { method: "POST" }); if (!r.ok) throw new Error("元のアカウントに戻れませんでした。いったんログアウトして入り直してください"); location.reload(); } catch (e) { alert(e.message); } });
    }
  }
  const lo = $("logout"); if (lo) lo.addEventListener("click", async (e) => { e.preventDefault(); if (window.mcSnap) window.mcSnap.signOut(); await fetch("/api/logout", { method: "POST" }); location.href = "/login.html"; });
})();
