// CS管理のワンボタン「日程調整メール」「更新見積もり」の画面（2026-12-25 福井さん）。
//   ①宛先と文面を整える → ②送る中身をそのまま見る → 「この1通を送る」を押したときだけ、サーバーが1通送る。
//   送ってよい段階・宛先・金額はサーバーが決める（server/mccsmail.js）。ここは見せるだけ。
window.McCsMail = (function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const $ = (id) => document.getElementById(id);
  const yen = (n) => Number(n || 0).toLocaleString("ja-JP") + "円", jd = (s) => String(s || "").replace(/-/g, "/");
  const MAIL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5.5" width="17" height="13" rx="3"/><path d="M4.5 8l7.5 5.5L19.5 8"/></svg>';
  const YENI = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.5h7l4 4v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z"/><path d="M8.8 9.5l2.7 3.5 2.7-3.5M11.5 13v4M9.3 14.3h4.4"/></svg>';
  let X = null, seq = 0;   // 開いている内容・何回目の読み込みか（古い返事で上書きしないため）

  // 架電画面に置くカード。更新月が無い会社には出さない
  let C = null;   // カードを出している会社（控えの読み直しに使う）
  const STAGE = (me) => (me.mailStages || {})[me.mailStage] || "";
  function card(end, c) {
    if (!end) return "";
    if (c && c.aid) { const same = C && C.aid === c.aid; C = { ...c, rows: same ? C.rows : null }; if (!same) setTimeout(loadLog, 0); }
    const me = (c && c.me) || {}, st = me.mailStage || 1;
    return `<section class="card"><div class="card-t">お客様へのメール<small>押すと確認画面が開きます。確認画面で「送る」を押すまで送りません</small></div>
    <div class="bar"><button type="button" class="btn" data-act="c-mail" data-v="sched">${MAIL}日程調整メール</button><button type="button" class="btn" data-act="c-mail" data-v="quote">${YENI}更新見積もり</button><span class="chip${st === 1 ? " warn" : ""}">段階${st}：${esc(STAGE(me))}</span>
    ${me.admin ? `${st < 3 && !me.mailStop ? `<button type="button" class="btn sm" data-act="c-mailx" data-x="ask" data-v="${st + 1}">段階${st + 1}に上げる</button>` : ""}${st > 1 || me.mailBad ? `<button type="button" class="btn sm" data-act="c-mailx" data-x="stage" data-v="1">試し送りだけに戻す</button>` : ""}` : ""}
    ${me.mailStop ? (me.admin ? `<button type="button" class="btn sm" data-act="c-mailx" data-x="ask" data-v="resume">再開する</button>` : "") : `<button type="button" class="btn sm" data-act="c-mailx" data-x="stop" title="だれも、1通も送れなくします">メールを全部止める</button>`}</div>
    ${me.mailStop ? `<p class="note" style="background:#FCE4E1;color:#A5372E;border-color:#EDB9B2"><b>停止中：</b>${esc(me.mailStop)}</p>` : ""}<div id="csMailAsk"></div>
    <div id="csMailLog">${logHtml()}</div></section>`;
  }
  const ST = { sending: ["送っています", "warn"], sent: ["送った", "ok"], failed: ["送れていない", "bad"], unknown: ["届いたか分からない", "bad"] };
  const SF = { done: "SF に記録した", todo: "SF に記録できていない", none: "SF の取引先なし" };
  const NAME = { sched: "日程調整メール", quote: "更新見積もり" };
  const when = (t) => (t ? new Date(t).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
  function logHtml() {
    if (!C || !C.rows) return "";
    if (C.err) return `<p class="note">これまでに送ったメールを読めませんでした（${esc(C.err)}）。送る前に、画面を読み直してください。</p>`;
    const x = (id, k, label, title) => `<button type="button" class="btn sm" data-act="c-mailx" data-x="${k}" data-id="${id}" title="${title}">${label}</button>`;
    return C.rows.map((m) => `<div class="row"><span class="g"><b>${NAME[m.kind] || ""}</b> <span class="chip ${ST[m.status][1]}">${ST[m.status][0]}</span>${m.trial ? ' <span class="chip grey">自分あての試し送り</span>' : ""}${m.revoked_at ? ' <span class="chip grey">見積書は取り消した</span>' : m.ended ? ' <span class="chip grey">見積書は見られない</span>' : ""}${m.sf ? ` <span class="chip ${m.sf === "todo" ? "bad" : m.sf === "done" ? "ok" : "grey"}">${SF[m.sf]}</span>` : ""} <small>${esc(when(m.sent_at || m.at))}・${esc(m.sender_name)} → ${esc(m.to_addr)}${m.err ? `・${esc(m.err)}` : ""}${m.sf === "todo" && m.sf_err ? `・SF：${esc(m.sf_err)}` : ""}</small></span>
      ${m.sf === "todo" && m.mine ? x(m.id, "sf", "SF に記録する", "SF の活動だけを残します。メールは送りません") : ""}${m.page ? `<a class="btn sm" href="${esc(m.page)}" target="_blank" rel="noopener noreferrer">見積書を見る</a>` : ""}${m.page && m.mine ? x(m.id, "revoke", "見積書を取り消す", "お客様が URL を開いても見られなくします") : ""}${m.status === "unknown" && m.mine ? x(m.id, "yes", "届いていた", "Gmail の「送信済み」にあったとき") + x(m.id, "no", "送れていなかった", "Gmail の「送信済み」に無かったとき") : ""}</div>`).join("");
  }
  async function loadLog() {
    const c = C; if (!c) return;
    try { const j = await c.api("GET", `/api/mochica/cs/mail/log/${encodeURIComponent(c.aid)}`); c.rows = j.rows; c.err = ""; } catch (e) { c.rows = []; c.err = e.message; }
    if (C && C.aid === c.aid) { C.rows = c.rows; C.err = c.err; const el = $("csMailLog"); if (el) el.innerHTML = logHtml(); }
  }
  // 取り消し・段階の変更は、1回目で「もう一度押すと…」に変え、2回目で動かす（押しまちがいを防ぐ。ブラウザの確認窓は使わない）
  async function act(b) {
    const c = C, k = b.dataset.x; if (!c) return;
    // 段階を上げる・再開は、決まった言葉を打つ欄を出す（押しただけでは変わらない）
    if (k === "ask") {
      const v = b.dataset.v, w = (c.me.mailWords || {})[v] || "", el = $("csMailAsk"); if (!el || !w) return;
      el.innerHTML = `<div class="note"><p style="margin:0 0 6px">${v === "resume" ? "お客様へのメールを、もう一度送れるようにします。" : `段階${esc(v)}（${esc((c.me.mailStages || {})[v])}）にすると、<b>お客様に本当に届くメール</b>を送れるようになります。`}よければ「${esc(w)}」と打って、「決める」を押してください。</p>
        <div class="bar"><input class="in" id="csMailWords" autocomplete="off" maxlength="60" aria-label="確認の言葉" style="flex:1 1 240px" /><button type="button" class="btn sm" data-act="c-mailx" data-x="${v === "resume" ? "resume" : "stage"}" data-v="${esc(v)}" data-sure="1">決める</button></div></div>`;
      return $("csMailWords").focus();
    }
    if (!b.dataset.sure && k !== "sf") { b.dataset.sure = "1"; const t = b.textContent; b.textContent = `もう一度押すと決まります（${t}）`; setTimeout(() => { if (b.isConnected && !b.disabled) { delete b.dataset.sure; b.textContent = t; } }, 6000); return; }
    b.disabled = true;
    try {
      const words = $("csMailWords") ? $("csMailWords").value : "", sec = b.closest("section");
      if (k === "stage") { const j = await c.api("PUT", "/api/mochica/cs/mail/stage", { stage: Number(b.dataset.v), from: c.me.mailStage, words }); c.me.mailStage = j.stage; c.me.mailBad = false; await again(c); sec.outerHTML = card("1", c); return c.toast(`段階${j.stage}（${STAGE(c.me)}）にしました。`); }
      if (k === "stop" || k === "resume") { const j = await c.api("PUT", "/api/mochica/cs/mail/stop", { stop: k === "stop", words }); c.me.mailStop = j.stopped; sec.outerHTML = card("1", c); return c.toast(j.stopped ? "お客様へのメールを全部止めました。" : "お客様へのメールを再開しました。"); }
      const j = k === "sf" ? await c.api("POST", "/api/mochica/cs/mail/sf", { id: b.dataset.id }) : k === "revoke" ? await c.api("POST", "/api/mochica/cs/mail/revoke", { id: b.dataset.id }) : await c.api("POST", "/api/mochica/cs/mail/settle", { id: b.dataset.id, sent: k === "yes" });
      c.toast(j.warn || (k === "sf" ? "SF の活動に残しました（メールは送っていません）。" : k === "revoke" ? "見積書ページを見られなくしました。" : "控えを直しました。"), !!j.warn);
    } catch (e) { c.toast(e.message, true); b.disabled = false; }
    loadLog();
  }
  // 段階・停止の今の値を読み直す（ほかの人が止めていることがあるため）
  async function again(c) { try { const m = await c.api("GET", "/api/mochica/cs/me"); for (const k of ["mailStage", "mailStop", "mailBad"]) c.me[k] = m[k]; } catch { /* 読めなければ、いまの表示のまま。送れるかはサーバーが決める */ } }

  // 宛先の候補：外れた人とメールの無い人は出さない。はじめの宛先はサーバーが決める（窓口）
  const toList = (ppl) => (ppl || []).filter((c) => !c.left && c.email).map((c) => ({ email: c.email, name: c.name, tag: c.front ? "窓口" : c.main ? "今の採用担当" : "" }));
  function box() {
    let el = $("csMail");
    if (!el) { el = document.createElement("div"); el.id = "csMail"; el.className = "modal"; document.body.appendChild(el); el.addEventListener("click", onClick); el.addEventListener("change", onChange); document.addEventListener("keydown", (e) => { if (e.key === "Escape" && X && !X.busy) close(); }); }
    el.hidden = false; return el;
  }
  function close() { X = null; seq++; const el = $("csMail"); if (el) { el.hidden = true; el.innerHTML = ""; } }
  async function open(o) {
    X = { ...o, list: toList(o.ppl), to: undefined, person: undefined, why: "", plan: undefined, opts: undefined, d: null, step: 1 };
    await reload();
  }
  const args = () => ({ kind: X.kind, aid: X.aid, cycle: X.cycle, to: X.to, person: X.person, why: X.why, plan: X.plan, opts: X.opts });
  async function reload() {
    const my = ++seq; X.d = null; X.step = 1; draw();
    try { const d = await X.api("POST", "/api/mochica/cs/mail/draft", args()); if (my !== seq || !X) return; X.d = d; X.to = d.to; X.person = d.person;
      // 窓口が別の取引先の人だと、採用担当者の並びに出ていないことがある
      if (d.front && d.front.email && !X.list.some((c) => c.email.toLowerCase() === d.front.email.toLowerCase())) X.list.unshift({ email: d.front.email, name: d.front.name, tag: "窓口" });
      if (d.form) { X.plan = d.form.plan; X.opts = d.form.opts; } draw(); }
    catch (e) { if (my === seq && X) { X.toast(e.message, true); close(); } }
  }
  const notes = (d) => [...(d.alerts || []).map((s) => `<p class="note" style="margin:0;background:#FCE4E1;color:#A5372E;border-color:#EDB9B2"><b>注意：</b>${esc(s)}</p>`), ...d.stops.map((s) => `<p class="note" style="margin:0"><b>このままでは送れません：</b>${esc(s)}</p>`), ...d.warns.map((s) => `<p class="note grey" style="margin:0">${esc(s)}</p>`)].join("");
  const quote = (q) => (q ? `<div class="tblw"><table class="t"><tbody>${q.items.map((x) => `<tr><td>${esc(x.name)}</td><td style="text-align:right">${yen(x.price)}</td></tr>`).join("")}
    <tr><td>小計（税抜）</td><td style="text-align:right">${yen(q.sum)}</td></tr><tr><td>消費税（10%）</td><td style="text-align:right">${yen(q.tax)}</td></tr><tr><td><b>合計（税込）</b></td><td style="text-align:right"><b>${yen(q.total)}</b></td></tr></tbody></table></div>
    <p class="cnt">契約期間 ${jd(q.from)}〜${jd(q.to)}・有効期限 ${jd(q.valid)}</p>` : "");
  function draw() {
    const el = box(), d = X.d, name = X.kind === "sched" ? "日程調整メール" : "更新見積もり";
    const head = `<div class="dlg-h"><h2>${name}</h2><span class="chip">${esc(X.name)}</span>${d && d.trial ? '<span class="chip warn">自分あての試し送り</span>' : ""}<button type="button" class="x" data-m="close" aria-label="閉じる"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`;
    const wrap = (h) => { el.innerHTML = `<div class="dlg" role="dialog" aria-modal="true" aria-label="${name}">${head}<div class="dlg-b" style="grid-template-columns:minmax(0,1fr)">${h}</div></div>`; };
    if (!d) return wrap('<p class="empty">宛先と文面を作っています…</p>');
    const front = d.front ? `${d.front.name} ${d.front.email || "（メールなし）"}${d.front.other ? `（別の取引先「${d.front.other}」の人）` : ""}${d.front.at ? `・オンボーディング ${jd(d.front.at)} 作成` : ""}` : "（SF に入っていません）";
    if (X.step === 3) return wrap(`<div class="card"><div class="card-t">送りました</div><p>${esc(X.done.to)} に送りました${X.done.trial ? "（自分あての試し送り。お客様には届いていません）" : ""}。</p>${X.done.warn ? `<p class="note">${esc(X.done.warn)}</p>` : ""}</div><div class="bar"><button type="button" class="btn pri" data-m="close">閉じる</button></div>`);
    if (X.step === 2) return wrap(`${notes(d)}<div class="card"><div class="card-t">${d.ready ? "この内容で送ります（まだ送っていません）" : "直すところがあります（送っていません）"}</div>
      <dl class="info"><dt>会社</dt><dd>${esc(d.company)}</dd><dt>送信元</dt><dd>${esc(d.from)}</dd><dt>宛先</dt><dd><b>${esc(d.to || "（なし）")}</b>${d.trial ? "（あなた自身）" : ""}</dd><dt>SF の窓口</dt><dd>${esc(front)}</dd><dt>件名</dt><dd>${esc(d.subject)}</dd>
      ${d.quote ? `<dt>金額（税込）</dt><dd><b>${yen(d.quote.total)}</b>（税抜 ${yen(d.quote.sum)}）</dd>` : ""}${d.url || d.pageUrl ? `<dt>URL</dt><dd>${esc(d.url || d.pageUrl)}${d.id && d.quote ? `<br><a class="btn sm" href="/api/mochica/cs/mail/preview/${Number(d.id)}" target="_blank" rel="noopener">見積書ページを見る</a>` : ""}${d.quote ? `<br><small>${jd(d.quote.valid)} まで見られます。送るまでは開けません。${d.trial ? "いまは試し送りの段階なので、開くには SHOBO へのログインが要ります。" : ""}</small>` : ""}</dd>` : ""}<dt>SF の記録</dt><dd>${d.trial ? "残しません（自分あてのため）" : d.sfTo ? `送れたら、${esc(d.sfTo)}の活動に1件残します` : "SF の取引先が無いので残しません"}</dd></dl></div>
      <div class="card"><div class="card-t">本文</div><div class="hist">${esc(d.body)}</div></div>
      ${d.ready && (d.alerts || []).length ? `<label class="note" style="display:block;background:#FCE4E1;color:#A5372E;border-color:#EDB9B2"><input type="checkbox" id="cmAck" /> 赤い注意を確かめました。この会社・この宛先に送ってよいです</label>` : ""}
      <div class="bar">${d.ready ? `<button type="button" class="btn pri" data-m="send"${(d.alerts || []).length ? " disabled" : ""}>${d.trial ? "自分あてに、この1通を送る" : `${esc(d.to)} に、この1通を送る`}</button>` : ""}<button type="button" class="btn" data-m="back">直す</button><button type="button" class="btn" data-m="close">やめる</button></div>`);
    const known = X.list.some((c) => c.email === X.to), f = d.form;
    const opt = (v, l, on) => `<option value="${esc(v)}"${on ? " selected" : ""}>${esc(l)}</option>`;
    const self = d.trial && !X.other;
    wrap(`${notes(d)}
      <div class="card"><div class="bar"><div class="f" style="flex:1 1 260px"><label for="cmTo">宛先</label><select class="in" id="cmTo">${d.stage === 1 ? opt("self", "自分あての試し送り（いまの段階ではここだけ）", true)
        : `${opt("", X.list.length ? "（選んでください）" : "（メールの分かる人がいません）", !X.to)}${X.list.map((c) => opt(c.email, `${c.name}${c.tag ? `（${c.tag}）` : ""} ${c.email}`, c.email === X.to)).join("")}${opt("self", "自分あての試し送り", self)}${opt("other", "ほかの宛先を入れる", X.other)}`}</select></div>
        ${X.other ? `<div class="f"><label for="cmPerson">お名前</label><input class="in" id="cmPerson" maxlength="60" value="${esc(X.person)}" /></div><div class="f" style="flex:1 1 200px"><label for="cmMail">メールアドレス</label><input class="in" id="cmMail" type="email" maxlength="200" value="${esc(known ? "" : X.to)}" /></div>` : ""}
        <div class="f"><label>SF の窓口</label><span>${esc(front)}</span></div>
        ${d.prev && !d.trial ? `<div class="f" style="flex:1 1 260px"><label for="cmWhy">送り直す理由</label><input class="in" id="cmWhy" maxlength="200" value="${esc(X.why)}" /></div>` : ""}
        <div class="f"><label>送信元（あなた）</label><span>${esc(d.from)}</span></div></div></div>
      ${f ? `<div class="card"><div class="card-t">お見積もり<small>金額は SF の価格表「Mochica標準用」から</small></div>
        <p class="cnt">今のプラン：${esc(f.before || "分かりません")}${f.last ? `／前回の受注（${esc(jd(f.last.at))}）：${f.last.items.map((x) => `${esc(x.name)} ${yen(x.price)}`).join("、")}` : ""}</p>
        <div class="bar"><div class="f"><label for="cmPlan">更新後のプラン</label><select class="in" id="cmPlan">${opt("", "（選んでください）", !f.plan)}${f.plans.map((p) => opt(p.k, `${p.label} ${p.price ? yen(p.price) : "金額不明"}`, p.k === f.plan)).join("")}</select></div></div>
        ${f.options.map((o) => `<label><input type="checkbox" class="cmOpt" value="${esc(o.k)}"${f.opts.includes(o.k) ? " checked" : ""} /> ${esc(o.label)} ${o.price ? yen(o.price) : "金額不明"}</label>`).join("")}
        ${quote(d.quote)}</div>` : ""}
      <div class="card"><div class="f"><label for="cmSub">件名</label><input class="in" id="cmSub" maxlength="200" value="${esc(d.subject)}" /></div>
        <div class="f"><label for="cmBody">本文</label><textarea class="in" id="cmBody" rows="18" maxlength="8000">${esc(d.body)}</textarea></div>
        <p class="cnt">${f ? "見積書ページの URL は、「この内容を確かめる」を押したときに入ります。" : ""}宛先・プランを変えると、本文は作り直されます（手で直した分は消えます）。</p></div>
      <div class="bar"><button type="button" class="btn pri" data-m="check">この内容を確かめる</button><button type="button" class="btn" data-m="redo">文面を作り直す</button><button type="button" class="btn" data-m="close">やめる</button></div>`);
  }
  const el2 = (off) => { const el = $("csMail"); if (el) el.querySelectorAll("button").forEach((b) => { b.disabled = off; }); };
  // 自由に入れた宛先を X に移す
  const typed = () => { if ($("cmWhy")) X.why = $("cmWhy").value.trim(); if (X.other && $("cmMail")) { X.to = $("cmMail").value.trim(); X.person = $("cmPerson").value.trim(); } };
  async function onClick(ev) {
    if (ev.target.id === "csMail") return;   // 外を押しても閉じない（書きかけの文面が消えるため）
    const b = ev.target.closest("[data-m]"); if (!b || !X) return;
    const m = b.dataset.m;
    if (X.busy) return;
    if (m === "close") return close();
    if (m === "redo") { typed(); return reload(); }
    if (m === "back") { X.step = 1; return draw(); }
    if (m === "send") {
      // 押した直後に止める。二重に届いても、サーバーが控えの番号で1通に絞る
      if (X.busy) return; X.busy = true; el2(true); const c = X;
      try { X.done = await X.api("POST", "/api/mochica/cs/mail/send", { id: X.d.id, seal: X.d.seal, ack: !!($("cmAck") && $("cmAck").checked) }); if (X === c) { X.step = 3; draw(); } }
      catch (e) {
        // 通信が切れたときは、サーバーが送り終えていることがある。「送れなかった」と読まれて送り直されないように言い切らない
        const msg = e instanceof TypeError || /^通信に失敗/.test(e.message) ? "通信が切れたので、送れたかどうか分かりません。送り直す前に、この画面を閉じて「お客様へのメール」の控えと Gmail の「送信済み」を見てください。" : e.message;
        c.toast(msg, true); if (X === c) { X.d = { ...X.d, ready: false, stops: [msg] }; draw(); }
      }
      finally { c.busy = false; el2(false); loadLog(); }
      return;
    }
    if (m === "check") {
      typed(); b.disabled = true; const my = seq;
      try { const d = await X.api("POST", "/api/mochica/cs/mail/check", { ...args(), subject: $("cmSub").value, body: $("cmBody").value }); if (my !== seq || !X) return; X.d = d; X.step = 2; draw(); }
      catch (e) { if (X) X.toast(e.message, true); b.disabled = false; }
    }
  }
  function onChange(ev) {
    if (!X) return; const t = ev.target;
    if (t.id === "cmAck") { const s = $("csMail").querySelector('[data-m="send"]'); if (s) s.disabled = !t.checked; return; }
    if (t.id === "cmTo") { X.other = t.value === "other"; if (t.value === "self") { X.to = X.d.self; X.person = undefined; return reload(); } const c = X.list.find((p) => p.email === t.value); X.to = c ? c.email : ""; X.person = c ? c.name : ""; return reload(); }
    if (t.id === "cmPlan") { typed(); X.plan = t.value; if (/ミドル|スタンダード/.test(t.value)) X.opts = (X.opts || []).filter((k) => k !== "richMenu"); return reload(); }   // 上のプランには出し分けが付いているので外す
    if (t.classList.contains("cmOpt")) { typed(); X.opts = [...document.querySelectorAll(".cmOpt:checked")].map((e) => e.value); return reload(); }
  }
  return { card, open, act, toList };
})();
