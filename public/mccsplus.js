// CS管理の第2段階の画面：年間施策・営業からの引き継ぎ・会社の「採用状況」タブ・営業に入力を頼む（2027-01-01 福井さん）。
//   数えるのも、だれに頼むかを決めるのもサーバー（server/mccsplus.js）。ここは見せる・押したことを伝えるだけ。
//   読むのは、その画面を開いたとき・「読み直す」を押したとき・月を変えたときだけ（決まった間隔では読まない）。
//   mccs.js から呼ばれる（window.McCsPlus）。押したもの（data-act が px- で始まる）・変えたもの（data-px）はここで受ける。
window.McCsPlus = (function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ls = { get: (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  const jd = (s) => (s ? String(s).slice(0, 10).replace(/-/g, "/") : "");
  const mdOf = (t) => { const d = new Date(t); return Number.isNaN(+d) ? "" : `${d.getMonth() + 1}/${d.getDate()}`; };
  const ymNow = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
  const addMon = (k, n) => { const [y, m] = k.split("-").map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
  const fyOf = (k) => { const [y, m] = k.split("-").map(Number); return m >= 3 ? y : y - 1; };   // 期は3月はじまり（更新管理と同じ）
  const ymT = (k) => (k ? `${+k.slice(0, 4)}/${+k.slice(5, 7)}` : "");
  // 失敗したときの返事の中身（コピー用の文など）も読みたいので、mccs.js の api とは別に持つ
  async function req(method, url, body) {
    const r = await fetch(url, { method, credentials: "include", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { location.href = "/login.html"; throw new Error("ログインしてください"); }
    return { ok: r.ok, status: r.status, j, error: r.ok ? "" : j.error || `通信に失敗しました（${r.status}）` };
  }
  const ICO = {
    send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 11.5l15-6.5-6.5 15-2.2-6.3z"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 4v2.5M12 17.5V20M4 12h2.5M17.5 12H20M6.3 6.3l1.8 1.8M15.9 15.9l1.8 1.8M17.7 6.3l-1.8 1.8M8.1 15.9l-1.8 1.8"/></svg>',
    re: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 11a7 7 0 0 1 12-4l2 2M19 5v4h-4M19 13a7 7 0 0 1-12 4l-2-2M5 19v-4h4"/></svg>',
  };
  const CH_CLS = { 電話: "ok", メール: "", 打ち合わせ: "warn", 手紙: "ai", そのほか: "grey" };

  // ---------- 年間施策 ----------
  const P = { data: null, ym: "", loading: false, err: "", owner: "", open: ls.get("mccs_plan_open") === "1", edit: null, seq: 0 };
  async function planLoad(ctx, ym) {
    const my = ++P.seq; P.loading = true; P.err = "";
    const r = await req("GET", `/api/mochica/cs/plan?ym=${encodeURIComponent(ym || P.ym || ymNow())}`).catch((e) => ({ ok: false, error: e.message }));
    if (my !== P.seq) return;   // 月を続けて押したとき、古い返事で上書きしない
    P.loading = false;
    if (r.ok) { P.data = r.j; P.ym = r.j.ym; } else P.err = r.error;
    if (ctx.S.view === "plan") plan(ctx);
  }
  // 表に出す会社（CS担当の絞り込み・終わっていないものだけ）。「残りを完了に」も、この絞り込みの中だけに効かせる
  const planOwner = (r) => !P.owner || (P.owner === "__none" ? !r.owner : r.owner === P.owner);
  const planShow = (r) => planOwner(r) && (!P.open || (r.status !== "完了" && r.status !== "対象外"));
  const planLeft = (m) => m.rows.filter((r) => planOwner(r) && (r.status === "未対応" || r.status === "対応中"));
  function plan(ctx) {
    const el = ctx.view;
    if (!P.data && !P.err) { el.innerHTML = `<p class="empty">年間施策を読んでいます…</p>`; if (!P.loading) planLoad(ctx); return; }
    if (!P.data) { el.innerHTML = `<p class="empty">年間施策を読めませんでした（${esc(P.err)}）。少し待ってから「読み直す」を押してください。</p>`; return; }
    const d = P.data, now = ymNow(), fyNow = fyOf(now), admin = !!ctx.S.me.admin;
    const owners = [...new Set(d.measures.flatMap((m) => m.rows.map((r) => r.owner)).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja"));
    if (P.owner && P.owner !== "__none" && !owners.includes(P.owner)) P.owner = "";
    const show = planShow;
    const fyTab = (fy, label) => `<button type="button" class="${d.fy === fy ? "on" : ""}" data-act="px-fy" data-v="${fy}">${label}</button>`;
    const stSel = (r, mk) => `<select class="in px-st px-s${d.statuses.indexOf(r.status)}" data-px="st" data-mk="${esc(mk)}" data-aid="${esc(r.aid)}" aria-label="状況">${d.statuses.map((s) => `<option${s === r.status ? " selected" : ""}>${esc(s)}</option>`).join("")}</select>`;
    const card = (m) => {
      const rows = m.rows.filter(show), left = planLeft(m);
      return `<section class="card"><div class="card-t"><span class="chip ${CH_CLS[m.ch] ?? "grey"}">${esc(m.ch)}</span>${esc(m.name)}<small>${esc(m.whenText)}・完了 ${m.done} / ${m.total} 社</small>
          ${left.length > 1 ? `<span class="sp"><button type="button" class="btn sm" data-act="px-all" data-mk="${esc(m.key)}" title="この月の未対応・対応中の会社を、まとめて完了にします（CS担当で絞っているときは、その担当の会社だけ）">${ICO.check}${P.owner ? "この担当の" : ""}残り ${left.length} 社を完了に</button></span>` : ""}</div>
        ${rows.length ? `<div class="tblw"><table class="t px-t"><thead><tr><th>会社</th><th>CS担当</th><th>有料開始</th><th>更新月</th><th>状況</th><th style="width:38%">メモ</th><th>直した人</th></tr></thead><tbody>
          ${rows.slice(0, 300).map((r) => `<tr><td><button type="button" class="lk" data-act="open" data-aid="${esc(r.aid)}">${esc(r.name)}</button></td><td class="dim">${esc(r.owner || "（未定）")}</td><td class="dim">${esc(ymT(r.start))}</td><td class="dim">${esc(ymT(r.end))}</td>
            <td>${stSel(r, m.key)}</td><td><input class="in px-memo" data-px="memo" data-mk="${esc(m.key)}" data-aid="${esc(r.aid)}" maxlength="500" value="${esc(r.memo)}" placeholder="やったこと・相手の反応" aria-label="メモ" /></td>
            <td class="dim" style="white-space:nowrap">${r.at ? `${esc(r.by)} ${mdOf(r.at)}` : ""}</td></tr>`).join("")}
          </tbody></table></div>${rows.length > 300 ? `<small>ほか ${rows.length - 300} 社（CS担当で絞ると出ます）</small>` : ""}`
          : `<p class="empty" style="padding:8px 4px">${m.rows.length ? "絞り込みに当てはまる会社はありません。" : "この月の対象の会社はありません。"}</p>`}</section>`;
    };
    el.innerHTML = `
      <div class="bar">
        <span class="seg">${fyTab(fyNow, "今期")}${fyTab(fyNow + 1, "来期")}${d.fy !== fyNow && d.fy !== fyNow + 1 ? fyTab(d.fy, `${d.fy}年度`) : ""}</span>
        <select class="in" data-px="owner" aria-label="CS担当で絞る"><option value="">CS担当：すべて</option><option value="__none"${P.owner === "__none" ? " selected" : ""}>（未定）</option>${owners.map((o) => `<option${o === P.owner ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>
        <span class="seg"><button type="button" class="${P.open ? "" : "on"}" data-act="px-open" data-v="0">すべて</button><button type="button" class="${P.open ? "on" : ""}" data-act="px-open" data-v="1">終わっていないものだけ</button></span>
        ${admin ? `<button type="button" class="btn" data-act="px-edit" style="margin-left:auto">${ICO.gear}施策を決める</button>` : ""}
      </div>
      <div class="rn-tabs" role="tablist" aria-label="月">${d.months.map((m) => `<button type="button" class="${m.ym === d.ym ? "on" : ""} ${m.ym < now ? "past" : m.ym === now ? "now" : ""}" data-act="px-mon" data-v="${m.ym}">${+m.ym.slice(5)}月<small>${m.total ? `${m.done} / ${m.total} 完了` : "対象なし"}</small></button>`).join("")}</div>
      ${d.tentative ? `<p class="note grey">いまの施策は仮のものです。${admin ? "「施策を決める」から、実際にやっている施策に直してください。" : "管理者が「施策を決める」から直せます。"}</p>` : ""}
      ${d.noStart || d.noEnd ? `<p class="note grey">契約中 ${d.n} 社のうち、有料開始月が入っていない会社が ${d.noStart} 社、更新月が入っていない会社が ${d.noEnd} 社あります。その会社は、開始月・更新月から決まる施策の対象に出ません（顧客リストに CSV を取り込むと入ります）。</p>` : ""}
      ${P.edit ? editor(d) : ""}
      ${d.measures.length ? d.measures.map(card).join("") : `<p class="empty">使っている施策がありません。${admin ? "「施策を決める」から足してください。" : "管理者に施策を足してもらってください。"}</p>`}`;
  }
  // 施策を決める（管理者だけ）。消すボタンは無い：使わない施策は「使う」を外す（前の記録を読めなくしないため）
  function editor(d) {
    const typeOpt = (w) => [["start", "有料開始の◯か月後"], ["renew", "更新月の◯か月前"], ["month", "毎年◯月（契約中の全社）"]].map(([k, l]) => `<option value="${k}"${w.type === k ? " selected" : ""}>${l}</option>`).join("");
    const whenIn = (m, i) => (m.when.type === "month"
      ? `<span class="px-mons">${Array.from({ length: 12 }, (_, k) => k + 1).map((n) => `<label><input type="checkbox" data-px="e-mon" data-i="${i}" value="${n}"${(m.when.list || []).includes(n) ? " checked" : ""} />${n}</label>`).join("")}</span>`
      : `<input class="in" type="number" min="0" max="${m.when.type === "start" ? 36 : 12}" step="1" data-px="e-months" data-i="${i}" value="${Number(m.when.months) || 0}" style="width:64px" aria-label="何か月" /> か月`);
    return `<section class="card" id="pxEdit"><div class="card-t">施策を決める<small>名前・やり方・時期。使わない施策は「使う」を外します（消さずに残るので、前の記録はそのまま読めます）</small></div>
      ${P.edit.map((m, i) => `<div class="bar px-erow"><label class="px-use"><input type="checkbox" data-px="e-active" data-i="${i}"${m.active !== false ? " checked" : ""} />使う</label>
        <input class="in" data-px="e-name" data-i="${i}" maxlength="40" value="${esc(m.name)}" placeholder="施策の名前" style="flex:1 1 160px" aria-label="施策の名前" />
        <select class="in" data-px="e-ch" data-i="${i}" aria-label="やり方">${d.chs.map((c) => `<option${c === m.ch ? " selected" : ""}>${esc(c)}</option>`).join("")}</select>
        <select class="in" data-px="e-type" data-i="${i}" aria-label="時期の決め方">${typeOpt(m.when)}</select>${whenIn(m, i)}</div>`).join("")}
      <div class="bar"><button type="button" class="btn" data-act="px-eadd">施策を足す</button><span style="margin-left:auto"></span><button type="button" class="btn" data-act="px-ecancel">やめる</button><button type="button" class="btn pri" data-act="px-esave">保存</button></div></section>`;
  }
  const rowOf = (mk, aid) => { const m = P.data && P.data.measures.find((x) => x.key === mk); return m ? { m, r: m.rows.find((x) => x.aid === aid) } : {}; };
  // 数え直す（サーバーと同じ決まり：対象外は数えない）。書いたあと読み直さずに、手元の数をそろえる
  function recount() {
    const d = P.data; let total = 0, done = 0;
    for (const m of d.measures) { const live = m.rows.filter((r) => r.status !== "対象外"); m.total = live.length; m.done = live.filter((r) => r.status === "完了").length; total += m.total; done += m.done; }
    const s = d.months.find((x) => x.ym === d.ym); if (s) { s.total = total; s.done = done; }
  }
  async function planSave(ctx, el, body, apply) {
    el.disabled = true;
    const r = await req("PUT", "/api/mochica/cs/plan/act", { ym: P.data.ym, ...body }).catch((e) => ({ ok: false, error: e.message }));
    if (el.isConnected) el.disabled = false;
    if (!r.ok) { ctx.toast("保存できませんでした：" + r.error, true); return false; }
    apply(r.j); return true;
  }

  // ---------- 営業からの引き継ぎ ----------
  const H = { data: null, loading: false, err: "", span: ls.get("mccs_hand_span") || "3m", only: ls.get("mccs_hand_only") || "todo", q: "", openId: "" };
  async function handLoad(ctx, refresh) {
    H.loading = true; H.err = "";
    const r = await req("GET", "/api/mochica/cs/hand" + (refresh ? "?refresh=1" : "")).catch((e) => ({ ok: false, error: e.message }));
    H.loading = false;
    if (r.ok) H.data = r.j; else H.err = r.error;
    if (ctx.S.view === "hand") hand(ctx);
  }
  const HAND_L = [["memo", "CS への引き継ぎ"], ["msg", "申し送り事項"], ["hearing", "顧客へのヒアリング内容"]];
  function handRows() {
    const d = H.data, q = H.q.trim().toLowerCase();
    const from = H.span === "3m" ? new Date(Date.now() - 92 * 864e5).toISOString().slice(0, 10) : H.span === "fy" ? `${fyOf(ymNow())}-03-01` : "";
    return d.rows.filter((r) => (!from || r.close >= from) && (H.only === "all" || (H.only === "todo" ? !r.got : r.miss.length > 0)) && (!q || r.name.toLowerCase().includes(q) || (r.owner || "").toLowerCase().includes(q) || (r.cs || "").toLowerCase().includes(q)));
  }
  function hand(ctx) {
    const el = ctx.view;
    if (!H.data && !H.err) { el.innerHTML = `<p class="empty">SF の受注と引き継ぎを読んでいます…（はじめは少しかかります）</p>`; if (!H.loading) handLoad(ctx); return; }
    if (!H.data) { el.innerHTML = `<p class="empty">${esc(H.err)}</p><div class="bar"><button type="button" class="btn" data-act="px-hre">${ICO.re}SF を読み直す</button></div>`; return; }
    const d = H.data, seg = (k, v, l, cur) => `<button type="button" class="${cur === v ? "on" : ""}" data-act="${k}" data-v="${v}">${l}</button>`;
    el.innerHTML = `
      <div class="bar">
        <span class="seg">${seg("px-hspan", "3m", "直近3か月", H.span)}${seg("px-hspan", "fy", "今期", H.span)}${seg("px-hspan", "all", "2年分", H.span)}</span>
        <span class="seg">${seg("px-honly", "todo", "まだ受け取っていない", H.only)}${seg("px-honly", "miss", "空の項目がある", H.only)}${seg("px-honly", "all", "すべて", H.only)}</span>
        <input class="in q" id="pxHQ" data-pxq="hq" placeholder="会社・営業担当・CS担当で探す" value="${esc(H.q)}" aria-label="探す" />
        <button type="button" class="btn" data-act="px-hre" title="SF から読み直します（ふだんは3分は同じ中身を出します）">${ICO.re}SF を読み直す</button>
      </div>
      ${d.handOk ? "" : `<p class="note">SF の引き継ぎの項目（CS への引き継ぎ・申し送り事項・ヒアリング内容）を読めませんでした。受注の一覧だけ出しています。「SF を読み直す」を押しても変わらなければ、管理者に伝えてください。</p>`}
      <div id="pxHBody"></div>`;
    handBody(ctx);
  }
  function handBody(ctx) {
    const box = document.getElementById("pxHBody"); if (!box || !H.data) return;
    const d = H.data, rows = handRows(), base = d.sfBase;
    const sum = (l, n, u) => `<div class="card" style="padding:9px 13px"><span>${l}</span><b>${n}<small>${u}</small></b></div>`;
    const see = d.see || {}, has = (r, k) => !!(r.hand && String(r.hand[k] || "").trim());
    const chips = (r) => (!r.onbId ? `<span class="chip grey">SF にオンボーディングが無い</span>` : !d.handOk ? "" : HAND_L.map(([k, l]) => (see[k]
      ? `<span class="chip ${has(r, k) ? "ok" : "warn"}" title="${esc(l)}">${esc(l.replace("顧客への", ""))}${has(r, k) ? "" : "：空"}</span>`
      : `<span class="chip grey" title="SF のこの項目を読めませんでした（空かどうかは分かりません）">${esc(l.replace("顧客への", ""))}：読めない</span>`)).join(" "));
    const txt = (l, v, k) => `<div><div class="px-lab">${esc(l)}</div><div class="px-txt${v ? "" : " dim"}">${v ? esc(v) : see[k] ? "（空）" : "（SF のこの項目を読めませんでした）"}</div></div>`;
    const detail = (r) => `<tr class="px-open"><td colspan="6"><div class="g2">${r.hand ? HAND_L.map(([k, l]) => txt(l, r.hand[k], k)).join("") + txt("期待すること", r.hand.expect, "expect") : `<p class="empty" style="padding:4px">${r.onbId ? "引き継ぎの項目を読めていません。" : "SF にオンボーディングがありません（SF 側で作られると、ここに出ます）。"}</p>`}</div>
      <div class="bar" style="margin-top:8px"><input class="in" data-px="hnote" data-opp="${esc(r.oppId)}" maxlength="500" value="${esc(r.note)}" placeholder="受け取りのメモ（確かめたこと・営業に聞いたこと）" style="flex:1 1 220px" aria-label="受け取りのメモ" />
        ${r.miss.length ? `<button type="button" class="btn" data-act="px-ask" data-kind="hand" data-opp="${esc(r.oppId)}" title="空の項目を、営業担当に Google Chat で頼みます（送る前に文を確かめられます）">${ICO.send}営業に入力を頼む</button>` : ""}
        ${base && r.onbId ? `<a class="btn" href="${esc(base)}/${esc(r.onbId)}" target="_blank" rel="noopener">SF のオンボーディング</a>` : ""}
        ${r.inList ? `<button type="button" class="btn" data-act="open" data-aid="${esc(r.aid)}">CS管理の詳細</button>` : ""}</div></td></tr>`;
    box.innerHTML = `
      <div class="rn-sum" style="margin:10px 0">${sum("まだ受け取っていない", rows.filter((r) => !r.got).length, "件")}${sum("空の項目がある", rows.filter((r) => r.miss.length).length, "件")}${sum("営業に頼んだ", rows.filter((r) => r.ask).length, "件")}${sum("出している受注", rows.length, "件")}</div>
      ${rows.length ? `<div class="tblw"><table class="t"><thead><tr><th>受注日</th><th>会社</th><th>営業担当</th><th>CS担当</th><th>引き継ぎ</th><th>受け取り</th></tr></thead><tbody>
        ${rows.slice(0, 300).map((r) => `<tr data-act="px-hrow" data-opp="${esc(r.oppId)}" class="${H.openId === r.oppId ? "px-on" : ""}"><td class="dim" style="white-space:nowrap">${esc(jd(r.close))}</td><td><b>${esc(r.name)}</b>${r.inList ? "" : ` <span class="chip grey" title="顧客リスト（CSV・SF の契約中）に無い会社です">顧客リスト外</span>`}</td>
          <td>${esc(r.owner || r.seller)}</td><td class="dim">${esc(r.cs || "（未定）")}</td><td>${chips(r)}${r.ask ? ` <span class="chip" title="${esc(r.ask.by)}さんが ${esc(r.ask.to)}さんへ頼みました">${mdOf(r.ask.at)} 営業に依頼</span>` : ""}</td>
          <td style="white-space:nowrap">${r.got ? `<button type="button" class="btn sm" data-act="px-got" data-opp="${esc(r.oppId)}" data-v="0" title="押すと「受け取った」を取り消します">${ICO.check}${esc(r.got.by)} ${mdOf(r.got.at)}</button>` : `<button type="button" class="btn sm pri" data-act="px-got" data-opp="${esc(r.oppId)}" data-v="1">受け取った</button>`}</td></tr>${H.openId === r.oppId ? detail(r) : ""}`).join("")}
        </tbody></table></div>${rows.length > 300 ? `<small>ほか ${rows.length - 300} 件（期間や絞り込みを変えると出ます）</small>` : ""}`
        : `<p class="empty">${H.only === "todo" ? "この期間の受注は、すべて受け取っています。" : "当てはまる受注はありません。"}</p>`}`;
  }

  // ---------- 営業に入力を頼む ----------
  const A = { map: null, loading: false };   // ホームの「情報不足の会社」に出す、頼んだ日（会社ごと）
  async function copy(ctx, why, text) {
    if (!confirm(`${why}\n\n頼む文をコピーしますか？（Chat などに貼って、本人に送れます）\n\n${text}`)) return;
    try { await navigator.clipboard.writeText(text); ctx.toast("頼む文をコピーしました"); } catch { ctx.toast("コピーできませんでした。もう一度押してください。", true); }
  }
  async function ask(ctx, btn, body) {
    btn.disabled = true;
    try {
      const pre = await req("POST", "/api/mochica/cs/ask", { ...body, dry: true });
      if (!pre.ok) return ctx.toast(pre.error, true);
      const p = pre.j;
      if (!p.to) return copy(ctx, p.why + "Chat では送れません。", p.text);
      const before = p.last ? `\n（${mdOf(p.last.at)} に ${p.last.by}さんが ${p.last.to_name}さんへ頼んでいます。もう一度送ります）` : "";
      if (!confirm(`${p.to.name}さんに、Google Chat で次の文を送ります。${before}\n\n${p.text}`)) return;
      const r = await req("POST", "/api/mochica/cs/ask", { ...body, again: !!p.last });
      if (!r.ok) return r.j && r.j.noto && r.j.text ? copy(ctx, r.error, r.j.text) : ctx.toast(r.error, true);
      ctx.toast(`${r.j.to.name}さんに頼みました`);
      const mark = { to: r.j.to.name, by: ctx.S.me.name, at: r.j.at };
      if (body.kind === "sf") { if (A.map) A.map.set(body.aid, mark); if (ctx.S.view === "home") ctx.redraw(); }
      else { const row = H.data && H.data.rows.find((x) => x.oppId === body.oppId); if (row) row.ask = mark; handBody(ctx); }
    } catch (e) { ctx.toast(e.message, true); } finally { if (btn.isConnected) btn.disabled = false; }
  }
  // ホームの1行に付ける「営業に頼む」。頼んだ日は、ホームを開いたときに1回だけ読む
  function askHome(ctx, aid) {
    if (!A.map && !A.loading) {
      A.loading = true;
      req("GET", "/api/mochica/cs/ask").then((r) => { A.map = new Map(r.ok ? r.j.items.map((x) => [x.aid, x]) : []); }).catch(() => { A.map = new Map(); })
        .finally(() => { A.loading = false; if (A.map.size && ctx.S.view === "home") ctx.redraw(); });
    }
    const a = A.map && A.map.get(aid);
    return `${a ? `<span class="chip" title="${esc(a.by)}さんが ${esc(a.to)}さんへ頼みました">${mdOf(a.at)} 依頼</span>` : ""}<button type="button" class="btn sm" data-act="px-ask" data-kind="sf" data-aid="${esc(aid)}" title="空の項目を、SF の営業担当に Google Chat で頼みます（送る前に文を確かめられます）">${ICO.send}営業に頼む</button>`;
  }

  // ---------- 会社の詳細の「採用状況」タブ ----------
  //   SF のオンボーディング（新しい順に3件まで）の採用の数字を並べる。読むのは、架電画面と同じ1社ぶんの API（2分は控えが返る）
  const R = { cache: new Map() };
  async function hire(el, ctx, aid) {
    const r0 = ctx.S.by.get(aid);
    if (!r0 || !r0.id) { el.innerHTML = `<p class="empty">SF に取引先が無い会社なので、採用状況はありません。</p>`; return; }
    const draw = (j) => {
      const onbs = (j.sf && j.sf.onbs) || [], base = ctx.S.data.sfBase;
      const num = (v) => (v == null || v === "" ? "" : Number.isFinite(Number(v)) ? Number(v).toLocaleString("ja-JP") : String(v));
      const rate = (a, b) => (Number(a) >= 0 && Number(b) > 0 && a != null && a !== "" ? `${Math.round((Number(a) / Number(b)) * 100)}%` : "");
      const kv = (list) => { const l = list.filter(([, v]) => v != null && v !== ""); return l.length ? `<dl class="kv">${l.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : `<p class="empty" style="padding:4px">SF に入っていません。</p>`; };
      el.innerHTML = (j.sf && j.sf.err ? `<p class="note">SF を読めませんでした（${esc(j.sf.err)}）。</p>` : "") + (onbs.length ? `<div class="g3">${onbs.map((o, i) => `<section class="card"><div class="card-t">${i === 0 ? "いちばん新しい" : esc(jd(o.CreatedDate)) + " 作成"}<small>${esc(o.Name || "")}</small>${base ? `<a class="btn sm sp" href="${esc(base)}/${esc(o.Id)}" target="_blank" rel="noopener">SF</a>` : ""}</div>
        ${kv([["目標採用人数", num(o.hiring_target2__c)], ["エントリー数", num(o.WEB_entry_num__c)], ["内定出し", num(o.num_job_offers_made__c)], ["内定承諾", num(o.num_offer_acceptances__c)], ["承諾率（承諾÷内定出し）", rate(o.num_offer_acceptances__c, o.num_job_offers_made__c)],
          ["総接触数", num(o.total_num_contacts2__c)], ["採用手法", o.Recruitment_method__c], ["新しい目標", o.new_goal__c], ["期待すること", o.expectation__c]])}
        ${o.hearing_memo__c ? `<div class="px-lab">顧客へのヒアリング内容</div><div class="px-txt">${esc(o.hearing_memo__c)}</div>` : ""}</section>`).join("")}</div>
        <p class="note grey" style="margin-top:8px">数字は SF のオンボーディングに入っているものです。直すときは SF で直してください（ここを開き直すと、2分後から新しい中身になります）。</p>`
        : `<p class="empty">SF にオンボーディングがありません。</p>`);
    };
    const hit = R.cache.get(aid);
    if (hit && Date.now() - hit.at < 120e3) return draw(hit.j);
    el.innerHTML = `<p class="empty">SF の採用状況を読んでいます…</p>`;
    const r = await req("GET", `/api/mochica/cs/call/account/${encodeURIComponent(aid)}`).catch((e) => ({ ok: false, error: e.message }));
    if (!ctx.S.d || ctx.S.d.aid !== aid || ctx.S.d.tab !== "hire" || !el.isConnected) return;   // 読んでいる間に、別の会社・別のタブへ移った
    if (!r.ok) { el.innerHTML = `<p class="empty">採用状況を読めませんでした（${esc(r.error)}）。</p>`; return; }
    R.cache.set(aid, { at: Date.now(), j: r.j }); if (R.cache.size > 50) R.cache.delete(R.cache.keys().next().value);
    draw(r.j);
  }

  // ---------- 押す・変える ----------
  async function click(a, b, ctx) {
    const v = b.dataset.v;
    if (a === "px-mon") { P.edit = null; return planLoad(ctx, v); }
    if (a === "px-fy") { P.edit = null; const fy = Number(v), now = ymNow(); return planLoad(ctx, fyOf(now) === fy ? now : `${fy}-03`); }
    if (a === "px-open") { P.open = v === "1"; ls.set("mccs_plan_open", P.open ? "1" : "0"); return plan(ctx); }
    if (a === "px-all") {
      const m = P.data.measures.find((x) => x.key === b.dataset.mk); if (!m) return;
      // 絞り込んで見えている担当の会社だけ（見えていないほかの担当の会社まで完了にしない）
      const left = planLeft(m), whose = P.owner ? `（CS担当：${P.owner === "__none" ? "未定" : P.owner}）` : "（CS担当：すべて）";
      if (!left.length || !confirm(`「${m.name}」（${+P.data.ym.slice(5)}月）の、未対応・対応中の ${left.length} 社${whose}を完了にします。よろしいですか？`)) return;
      b.disabled = true;
      // 1回に書けるのは500社まで（サーバーの決まり）なので、分けて送る
      for (let i = 0; i < left.length; i += 500) {
        const part = left.slice(i, i + 500);
        const ok = await planSave(ctx, b, { mkey: m.key, aids: part.map((r) => r.aid), status: "完了" }, () => { for (const r of part) { r.status = "完了"; r.by = ctx.S.me.name; r.at = new Date().toISOString(); } });
        if (!ok) break;
      }
      recount(); return plan(ctx);
    }
    if (a === "px-edit") { P.edit = P.edit ? null : P.data.all.map((m) => ({ ...m, when: { ...m.when, list: m.when.list ? m.when.list.slice() : undefined } })); plan(ctx); const e = document.getElementById("pxEdit"); if (e) e.scrollIntoView({ block: "nearest" }); return; }
    if (a === "px-ecancel") { P.edit = null; return plan(ctx); }
    if (a === "px-eadd") { if (P.edit.length >= 30) return ctx.toast("施策は30個までです。使わないものは「使う」を外してください。", true); P.edit.push({ key: "", name: "", ch: P.data.chs[0], when: { type: "start", months: 1 }, active: true }); return plan(ctx); }
    if (a === "px-esave") {
      if (P.edit.some((m) => !String(m.name || "").trim())) return ctx.toast("名前が空の施策があります。名前を入れてください。", true);
      if (P.edit.some((m) => m.when.type === "month" && !(m.when.list || []).length)) return ctx.toast("「毎年◯月」の施策は、月を1つ以上選んでください。", true);
      b.disabled = true;
      const r = await req("PUT", "/api/mochica/cs/plan/measures", { measures: P.edit }).catch((e) => ({ ok: false, error: e.message }));
      if (b.isConnected) b.disabled = false;
      if (!r.ok) return ctx.toast("保存できませんでした：" + r.error, true);
      P.edit = null; ctx.toast("施策を保存しました"); return planLoad(ctx, P.data.ym);
    }
    if (a === "px-hspan") { H.span = v; ls.set("mccs_hand_span", v); return hand(ctx); }
    if (a === "px-honly") { H.only = v; ls.set("mccs_hand_only", v); return hand(ctx); }
    if (a === "px-hre") { b.disabled = true; return handLoad(ctx, true); }
    if (a === "px-hrow") { H.openId = H.openId === b.dataset.opp ? "" : b.dataset.opp; return handBody(ctx); }
    if (a === "px-got") {
      const row = H.data.rows.find((x) => x.oppId === b.dataset.opp); if (!row) return;
      if (v === "0" && !confirm(`${row.name} の「受け取った」を取り消します。よろしいですか？`)) return;
      b.disabled = true;
      const r = await req("PUT", `/api/mochica/cs/hand/${encodeURIComponent(row.oppId)}`, { got: v === "1" }).catch((e) => ({ ok: false, error: e.message }));
      if (!r.ok) { if (b.isConnected) b.disabled = false; return ctx.toast("保存できませんでした：" + r.error, true); }
      row.got = r.j.got; row.note = r.j.note; return handBody(ctx);
    }
    if (a === "px-ask") return ask(ctx, b, b.dataset.kind === "hand" ? { kind: "hand", oppId: b.dataset.opp } : { kind: "sf", aid: b.dataset.aid });
  }
  async function change(t, ctx) {
    const k = t.dataset.px;
    if (k === "owner") { P.owner = t.value; return plan(ctx); }
    if (k === "st" || k === "memo") {
      const { m, r } = rowOf(t.dataset.mk, t.dataset.aid); if (!r) return;
      const body = { mkey: m.key, aid: r.aid, ...(k === "st" ? { status: t.value } : { memo: t.value }) };
      // メモは、返事を待たずに手元の値を先に変える：メモを打ってすぐ状況を選ぶと、状況の保存で表を描き直すときに、打ったメモが前の値に戻って見えるため（だめだったら戻す）
      const prevMemo = r.memo; if (k === "memo") r.memo = t.value.trim();
      const ok = await planSave(ctx, t, body, () => { if (k === "st") r.status = t.value; r.by = ctx.S.me.name; r.at = new Date().toISOString(); });
      if (!ok) { if (k === "st") { if (t.isConnected) t.value = r.status; } else { r.memo = prevMemo; plan(ctx); } return; }
      if (k === "st") { recount(); plan(ctx); } else ctx.toast("メモを保存しました");
      return;
    }
    if (k === "hnote") {
      const row = H.data && H.data.rows.find((x) => x.oppId === t.dataset.opp); if (!row) return;
      const r = await req("PUT", `/api/mochica/cs/hand/${encodeURIComponent(row.oppId)}`, { note: t.value }).catch((e) => ({ ok: false, error: e.message }));
      if (!r.ok) { t.value = row.note; return ctx.toast("保存できませんでした：" + r.error, true); }
      row.note = r.j.note; return ctx.toast("メモを保存しました");
    }
    // 施策を決める欄：打った中身を手元に持つだけ（保存は「保存」を押したとき）
    const m = P.edit && P.edit[Number(t.dataset.i)]; if (!m) return;
    if (k === "e-name") m.name = t.value;
    else if (k === "e-ch") m.ch = t.value;
    else if (k === "e-active") m.active = t.checked;
    else if (k === "e-months") m.when.months = Math.max(0, Math.min(m.when.type === "start" ? 36 : 12, Math.round(Number(t.value) || 0)));
    else if (k === "e-mon") { const n = Number(t.value), l = new Set(m.when.list || []); if (t.checked) l.add(n); else l.delete(n); m.when.list = [...l].sort((x, y) => x - y); }
    else if (k === "e-type") { m.when = t.value === "month" ? { type: "month", list: [] } : { type: t.value, months: t.value === "start" ? 1 : 2 }; plan(ctx); }
  }
  // 探す欄：表だけ描き直す（欄ごと描き直すと、日本語の変換中に打ちかけの文字が消えるため）
  function input(t, ctx) { if (t.dataset.pxq === "hq") { H.q = t.value; handBody(ctx); } }
  // 「読み直す」を押したとき：次に開いたら読み直す（SF は読み直さない。SF は引き継ぎの画面の「SF を読み直す」で）
  function stale() { P.data = null; P.err = ""; P.edit = null; H.data = null; H.err = ""; A.map = null; R.cache.clear(); }
  return { plan, hand, hire, askHome, click, change, input, stale };
})();
