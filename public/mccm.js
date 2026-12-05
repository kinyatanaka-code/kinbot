// MOCHICALL のコールモード（2026-12-05 福井さん「架電結果入力したら自動で次の架電が始まるコールモード」）
//
// なぜ作ったか：1週目は1時間あたり 9.4 コール（目標 17）。記録してから次の「かける」までの中央値が 49 秒、2分超えが 122 回あった。
//   記録したら次の会社を出すところまでは今までもあったので、そのあとの「かける」を押す1手を自動にする。
//
// 動き（オンのときだけ。既定はオフで、本人ごとに覚える）：
//   結果を記録する・「飛ばす」→ 次の会社を出す → 数秒のカウントダウン（0・3・5・10秒）→ いまの「かける」ボタンを押したのと同じ道で発信。
//   カウントダウン中は Space で今すぐかける・Esc で止める。「休憩」で止め、もう一度押すと再開。
//
// 止まる場面（理由を1行出す）：次の会社が無い・電話番号が無い／使えない・アプローチ禁止／重複・折り返しの着信・
//   窓を開いている・架電の画面を見ていない・次の会社を開けなかった。
//   「前の通話がまだ切れていない」は見分けられない（発信は zoomphonecall:// で Zoom アプリに渡すだけで、Zoom は通話の状態を画面に返さない）。
//   そのかわり、記録していない会社に発信している間は次へ進まない・自動ではかけない。
//   「拡張機能につながっていない」という場面は無い（発信は拡張機能を通らず、Zoom アプリへ直に渡すため）。
//
// 架電画面の中身（どの会社を開いているか・発信ボタン）は public/mccall.js が持っているので、ここからは host を通してだけ触る。
// このファイルが読めなくても、架電は今までどおり手で動く（mccall.js 側は window.mcCallMode が無ければ何もしない）。
(function () {
  const SECS = [0, 3, 5, 10];
  const GRACE = 3;   // ワンタップで記録したときの取り消しの猶予（秒）。カウントダウンが0秒でも、これだけは待つ
  const PREF = "/api/mccall/ui-prefs/callmode";
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const $ = (id) => document.getElementById(id);
  const ICO = {
    // 丸みのある「くり返しの矢印＋受話器」。kinbot の緑に合わせて色は CSS で付ける
    loop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 0 1 13.7-5.7L20 8.5"/><path d="M20 4v4.5h-4.5"/><path d="M20 12a8 8 0 0 1-13.7 5.7L4 15.5"/><path d="M4 20v-4.5h4.5"/></svg>',
    cup: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5z"/><path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16"/><path d="M8 3.5c0 1 .8 1 .8 2M12 3.5c0 1 .8 1 .8 2"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 5.5v13a1 1 0 0 0 1.5.9l10-6.5a1 1 0 0 0 0-1.8l-10-6.5A1 1 0 0 0 8 5.5z"/></svg>',
    phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/></svg>',
  };

  // 電話番号として使える形か（国内の 0 始まり10〜11桁、または +81／81 始まり）。記号・全角は取り除いてから見る
  const telDigits = (v) => String(v || "").normalize("NFKC").replace(/[^0-9+]/g, "");
  function usablePhone(v) {
    const d = telDigits(v);
    return /^0\d{9,10}$/.test(d) || /^\+?81\d{9,10}$/.test(d);
  }

  // いま自動でかけてよいか。かけてはいけないときは理由の文、かけてよいときは ""、もう発信しているときは null を返す。
  //   画面の部品を触らずに決められるようにしてある（試験でここだけを確かめられるように）
  //   x：{ visible, hidden, dialog, lead:{id,ban,dup,phones:[{number,invalid}]}|null, fresh, expectId, dialed, inbound, phone, emptyWhy }
  function blockWhy(x) {
    if (x.hidden || !x.visible) return "架電の画面を見ていなかったので、自動の発信を止めました。「再開」を押すと続きからかけます";
    if (x.dialog) return "窓を開いているあいだは自動でかけません。窓を閉じてから「再開」を押してください";
    const L = x.lead;
    if (!L) return x.emptyWhy || "いまかけられる会社がありません";
    if ((x.expectId && L.id !== x.expectId) || !x.fresh) return "次の会社を開けなかったので、自動の発信を止めました。ページを読み込み直してください";
    if (x.dialed) return null;
    if (L.ban) return "アプローチ禁止の会社なので、自動ではかけません。かけずに「飛ばす」を押してください";
    if (L.dup) return "重複で止めたリードなので、自動ではかけません。かけずに「飛ばす」を押してください";
    if (x.inbound) return "折り返しの着信なので、自動ではかけません。発信しなくても、そのまま結果を記録できます";
    if (!telDigits(x.phone)) return "この会社には電話番号が無いので、自動ではかけません。番号を直すか「飛ばす」を押してください";
    const hit = (L.phones || []).find((p) => telDigits(p.number) === telDigits(x.phone));
    if (hit && hit.invalid) return "この番号は「使えない番号」と記録されているので、自動ではかけません。ほかの番号を押すか「飛ばす」を押してください";
    if (!usablePhone(x.phone)) return "電話番号の形が正しくないので、自動ではかけません。番号を直すか「飛ばす」を押してください";
    return "";
  }
  // カウントダウンの秒数：ワンタップで記録した直後は、取り消せるよう最低でも GRACE 秒は待つ
  const waitSec = (sec, oneTap) => (oneTap ? Math.max(sec, GRACE) : sec);

  const st = { host: null, on: false, sec: 3, loaded: false, paused: false, phase: "idle", why: "", leadId: 0, endAt: 0, total: 0, oneTap: false, tick: 0, saving: 0 };

  // ---- 設定（本人ごと。サーバーの mc_ui_prefs に置くので、別のパソコンでも同じ） ----
  async function load() {
    try {
      const r = await fetch(PREF, { credentials: "include" }); const j = await r.json().catch(() => ({}));
      if (r.ok && j.val) { st.on = j.val.on === true; st.sec = SECS.includes(Number(j.val.sec)) ? Number(j.val.sec) : 3; }
    } catch { /* 読めなければオフのまま（勝手にかけない側に倒す） */ }
    st.loaded = true; paint();
  }
  function save() {
    // 続けて切り替えても最後の1回だけ送る
    clearTimeout(st.saving);
    st.saving = setTimeout(async () => {
      try {
        const r = await fetch(PREF, { method: "PUT", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ val: { on: st.on, sec: st.sec } }) });
        if (!r.ok) throw new Error(String(r.status));
      } catch { if (st.host) st.host.toast("コールモードの設定を保存できませんでした。この画面では効きますが、読み込み直すと元に戻ります"); }
    }, 300);
  }

  // ---- いまの状況を host から集める ----
  function look(expectId) {
    const h = st.host; const d = h.lead(); const f = h.form() || {};
    return { visible: h.visible(), hidden: document.hidden, dialog: !!document.querySelector(".mcc-dlg"),
      lead: d ? { id: d.lead.id, ban: !!d.ban, dup: !!d.lead.dup_of, phones: d.phones || [] } : null,
      fresh: h.fresh(), expectId: expectId || 0, dialed: !!f.dialed, inbound: h.inbound(), phone: h.phone(), emptyWhy: h.emptyWhy() };
  }
  function clearTick() { clearInterval(st.tick); st.tick = 0; }
  function idle() { clearTick(); st.phase = "idle"; st.why = ""; st.leadId = 0; paint(); }
  function stop(why) { clearTick(); st.phase = "stop"; st.why = why; paint(); }

  // 記録・「飛ばす」のあと、次の会社を開き終えたら mccall.js から呼ばれる。expectId＝開いたはずの会社（分からなければ 0）
  function next(expectId, oneTap) {
    if (!st.host || !st.on) return;
    // 開き終えるのを待っている間に、人が別の会社を開いた（続けて「飛ばす」など）ときは、そちらの流れに任せる
    const d = st.host.lead(); if (expectId && d && d.lead.id !== expectId && st.host.fresh()) return;
    if (st.paused) { clearTick(); st.phase = "idle"; paint(); return; }
    begin(expectId, !!oneTap);
  }
  function begin(expectId, oneTap) {
    clearTick();
    const x = look(expectId); const why = blockWhy(x);
    if (why === null) { idle(); return; }
    if (why) { stop(why); return; }
    st.leadId = x.lead.id; st.oneTap = oneTap; st.total = waitSec(st.sec, oneTap);
    if (st.total <= 0) { fire(); return; }
    st.phase = "count"; st.why = ""; st.endAt = Date.now() + st.total * 1000; paint();
    st.tick = setInterval(() => { if (Date.now() >= st.endAt) fire(); else paintCount(); }, 100);
  }
  // 発信する。直前にもう一度、かけてよいかを確かめる（カウントダウンの間に着信・窓・会社の入れ替わりがあるため）
  function fire() {
    clearTick();
    const id = st.leadId; const x = look(id); const why = blockWhy(x);
    if (why === null) { idle(); return; }
    if (why) { stop(why); return; }
    st.phase = "idle"; st.why = ""; st.leadId = 0;
    const ok = st.host.dial();   // いまの「かける」ボタンを押すのと同じ道（1回だけ。もう発信していれば何もしない）
    if (!ok) { stop("「かける」ボタンが出ていないので、自動ではかけられませんでした。番号を確かめるか「飛ばす」を押してください"); return; }
    paint();
    st.host.toast(`自動で発信しました：${st.host.company() || "次の会社"}`);
  }

  // ---- mccall.js から呼ばれる合図 ----
  //   会社を開き直した（探して開く・取り消し・着信など）→ 動いているカウントダウンは捨てる（別の会社にかけないように）
  function opened() { if (st.phase !== "idle") idle(); }
  //   手で「かける」を押した → カウントダウンは終わり（自動でもう1回かけない）
  function dialed() { if (st.phase !== "idle") idle(); else paint(); }

  // ---- 人の操作 ----
  function setOn(v) {
    st.on = !!v; st.paused = false; if (!st.on) clearTick(); st.phase = "idle"; st.why = ""; save(); paint();
    if (st.host) { st.host.redraw(); st.host.toast(st.on ? `コールモードをオンにしました。結果を記録するか「飛ばす」と、${st.sec ? `${st.sec}秒後に` : "すぐ"}次の会社へ自動で発信します` : "コールモードをオフにしました。今までどおり「かける」を押して発信します"); }
  }
  function setSec(v) { const n = Number(v); if (!SECS.includes(n)) return; st.sec = n; save(); paint(); }
  // 「休憩」＝止める。もう一度押すと再開し、いま出ている会社から続ける
  function rest() {
    if (!st.on) return;
    if (st.paused) { resume(); return; }
    st.paused = true; clearTick(); st.phase = "idle"; st.why = ""; paint();
  }
  // 止まったあと（休憩・Esc・止まる場面）の「再開」。いま出ている会社を確かめ直して、カウントダウンから始める
  function resume() { if (!st.on) return; st.paused = false; begin(0, false); }

  // ---- キー：カウントダウン中だけ Space＝今すぐかける・Esc＝止める ----
  //   mccall.js のキー操作より先に受け取り、受け取ったものは先へ流さない（Space で押したボタンが動く・Esc で入力欄から出るだけ、にならないように）
  let ateSpace = false;
  function onKeyDown(e) {
    if (!st.host || !st.on || st.phase !== "count" || !st.host.visible() || document.querySelector(".mcc-dlg")) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const typing = /INPUT|TEXTAREA|SELECT/.test((e.target && e.target.tagName) || "");
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (typing) e.target.blur(); stop("Esc で止めました。「再開」を押すと、この会社からかけます"); return; }
    if ((e.code === "Space" || e.key === " ") && !typing) { e.preventDefault(); e.stopPropagation(); ateSpace = true; if (!e.repeat) fire(); }
  }
  function onKeyUp(e) { if (ateSpace && (e.code === "Space" || e.key === " ")) { ateSpace = false; e.preventDefault(); e.stopPropagation(); } }

  // ---- 表示 ----
  //   上の帯：オン・オフ（＋オンのときだけ秒数と休憩）。中央：カウントダウン・止まった理由・休憩中（発信ボタンのすぐ下）
  function paint() {
    const h = st.host; if (!h) return;
    const box = $("mccCm");
    if (box) {
      box.hidden = !h.callTab();
      // 部品は今ある3種類の中のチップ（入／切）と選ぶ欄だけで作る（新しい見た目の部品を増やさない）。色だけで伝えないよう「オン・オフ」を文字でも出す
      box.innerHTML = `<button type="button" class="mcc-chip" id="mccCmSw" aria-pressed="${st.on}" ${st.loaded ? "" : "disabled"} title="オンにすると、結果を記録するか「飛ばす」と、次の会社へ自動で発信します（本人ごとに覚えます）">${ICO.loop}コールモード：${st.on ? "オン" : "オフ"}</button>
        ${st.on ? `<select class="mcc-sel mcc-cm-sec" id="mccCmSec" aria-label="自動で発信するまでの秒数" title="次の会社を出してから発信するまでの秒数">${SECS.map((s) => `<option value="${s}" ${s === st.sec ? "selected" : ""}>${s ? `${s}秒後に発信` : "すぐ発信"}</option>`).join("")}</select>
        <button type="button" class="mcc-chip" id="mccCmRest" aria-pressed="${st.paused}" title="${st.paused ? "押すと、いま出ている会社から自動の発信を続けます" : "自動の発信を止めます。もう一度押すと再開します"}">${ICO.cup}${st.paused ? "休憩中（押すと再開）" : "休憩"}</button>` : ""}`;
      const sw = $("mccCmSw"); if (sw) sw.addEventListener("click", () => setOn(!st.on));
      const sc = $("mccCmSec"); if (sc) sc.addEventListener("change", () => setSec(sc.value));
      const rs = $("mccCmRest"); if (rs) rs.addEventListener("click", rest);
    }
    paintSlot();
  }
  // 中央の1行。mccall.js が中央を描き直すたびに呼ばれるので、いまの状態から作り直す
  function paintSlot() {
    const slot = $("mccCmSlot"); if (!slot) return;
    if (!st.on || (st.phase === "idle" && !st.paused)) { slot.innerHTML = ""; slot.className = ""; return; }
    if (st.phase === "count") {
      slot.className = "mcc-cmline count";
      slot.innerHTML = `<span class="ic">${ICO.phone}</span><b id="mccCmNum"></b><span class="tx">秒後に自動で発信します${st.oneTap ? '<small>記録を取り消すなら <span class="mcc-key">Z</span></small>' : ""}</span>
        <button type="button" class="mcc-chip" id="mccCmNow" aria-keyshortcuts="Space">今すぐかける<span class="mcc-key">Space</span></button><button type="button" class="mcc-chip" id="mccCmStop" aria-keyshortcuts="Escape">止める<span class="mcc-key">Esc</span></button><i class="bar"><i id="mccCmBar"></i></i>`;
      $("mccCmNow").addEventListener("click", fire);
      $("mccCmStop").addEventListener("click", () => stop("止めました。「再開」を押すと、この会社からかけます"));
      paintCount(); return;
    }
    const tx = st.paused ? "休憩中です。「再開」を押すと、いま出ている会社から自動でかけます" : st.why;
    slot.className = `mcc-cmline ${st.paused ? "rest" : "stop"}`;
    slot.innerHTML = `<span class="ic">${st.paused ? ICO.cup : ICO.loop}</span><span class="tx" role="status">${esc(tx)}</span><button type="button" class="mcc-chip" id="mccCmGo">${ICO.play}再開</button>`;
    $("mccCmGo").addEventListener("click", resume);
  }
  function paintCount() {
    const n = $("mccCmNum"), b = $("mccCmBar"); if (!n) return;
    const left = Math.max(0, st.endAt - Date.now());
    n.textContent = String(Math.ceil(left / 1000));
    if (b) b.style.width = `${Math.max(0, Math.min(100, 100 - (left / (st.total * 1000)) * 100))}%`;
  }

  // host（mccall.js が渡す）：
  //   lead()＝開いている会社（S.d）／form()＝入力中の内容（S.f）／fresh()＝開いている会社を読み終えているか／inbound()＝折り返しの着信か／
  //   phone()＝いまかける番号／visible()＝架電の画面を見ているか／callTab()＝「かける」のタブか／emptyWhy()＝会社が出ない理由の1行／
  //   dial()＝「かける」を押す（押せたら true）／company()＝会社名／toast(文)／redraw()＝中央を描き直す
  function init(host) {
    if (st.host) return; st.host = host;
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("keyup", onKeyUp, true);
    paint(); load();
  }

  window.mcCallMode = {
    init, next, opened, dialed, paint, paintSlot,
    on: () => st.on,
    // 記録に残す値：0＝オフ／1＝オンで手で発信／2＝オンで自動で発信（auto は mccall.js が発信の道で付ける）
    mark: (auto) => (st.on ? (auto ? 2 : 1) : 0),
    // 試験で確かめるための入口（画面からは使わない）
    _t: { blockWhy, usablePhone, waitSec, state: () => { const d = st.host && st.host.lead(), f = st.host && st.host.form();
      return { on: st.on, sec: st.sec, paused: st.paused, phase: st.phase, why: st.why, leadId: st.leadId, loaded: st.loaded, cur: d ? d.lead.id : 0, fresh: !!(st.host && st.host.fresh()), dialed: !!(f && f.dialed) }; } },
  };
})();
