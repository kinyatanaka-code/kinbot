// 今日かける100件の枠の割合（グループごとの％）を決める部品（2026-12-06・12-07 福井さん）
//   リスト管理 →「優先順位」の窓の「① 今日かける100件の枠の割合（％）」の中に出す（public/mcbales.js prioRender が mount を呼ぶ）。
//   12/6 はメンバーのカードの札から別の窓を開く形だったが、12/7 福井さん「①に統合する。全員の既定と、メンバーごとに変える割合を同じ場所で」で、ここへまとめた。
//   「だれの割合か」で 全員の既定／メンバー を切り替える。メンバーだけの割合が無ければ全員の既定、それも無ければ今までの選び方（全力でアポ・バランス・コールド育成）。
//   決まりと API は server/mctodaymix.js。管理者にだけ出る。見た目はリスト管理の窓（mochica.html の mt-btn・mc-note）に合わせる。
(function () {
  "use strict";
  const ALL = "*";
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  async function api(url, method, body) {
    const r = await fetch(url, body ? { method: method || "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { method: method || "GET" });
    let j = {}; try { j = await r.json(); } catch { /* 返事が JSON でないとき */ }
    if (!r.ok) throw new Error(j.error || `サーバーが応えませんでした（${r.status}）。少し待ってからもう一度押してください`);
    return j;
  }
  const ico = (d) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const I = { x: ico('<path d="M6 6l12 12M18 6L6 18"/>'), plus: ico('<path d="M12 5v14M5 12h14"/>') };
  const CSS = `
.mx-who{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:4px 0 8px;font-size:13px;font-weight:700;color:#0F3D44;}
.mx-who select,.mx-mode select{height:36px;border:1px solid #CFE6EA;border-radius:10px;padding:0 8px;font:inherit;font-size:13px;background:#fff;color:#0F3D44;max-width:100%;}
.mx-rows{display:flex;flex-direction:column;gap:8px;margin:12px 0 8px;}
.mx-row{display:grid;grid-template-columns:minmax(0,1fr) 84px 92px 32px;gap:8px;align-items:center;}
.mx-row select,.mx-pct input{height:36px;border:1px solid #CFE6EA;border-radius:10px;padding:0 8px;font:inherit;font-size:13px;background:#fff;color:#0F3D44;min-width:0;width:100%;box-sizing:border-box;}
.mx-pct{display:flex;align-items:center;gap:4px;font-size:13px;color:#5C7377;} .mx-pct input{text-align:right;font-variant-numeric:tabular-nums;}
.mx select:focus-visible,.mx input:focus-visible,.mx-ib:focus-visible{outline:2px solid #0E9AA7;outline-offset:1px;}
.mx-av{font-size:12px;color:#5C7377;white-space:nowrap;font-variant-numeric:tabular-nums;} .mx-av.lack{color:#B4441F;font-weight:700;}
.mx-ib{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border:0;border-radius:10px;background:transparent;color:#5C7377;cursor:pointer;padding:0;} .mx-ib:hover{background:#FDECE6;color:#B4441F;}
.mx-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;} .mx-sum{margin-left:auto;font-size:13px;color:#5C7377;} .mx-sum b{font-size:18px;color:#0B6E78;font-variant-numeric:tabular-nums;} .mx-sum.ng b{color:#c0392b;}
.mx-warn{font-size:13px;border-radius:10px;padding:8px 12px;margin:0 0 8px;background:#FFF1E6;color:#A2480C;} .mx-warn.over{background:#FDECE6;color:#B4441F;font-weight:700;} .mx-warn:empty{display:none;}
.mx-pre{border:1px solid #DDEFF2;border-radius:12px;padding:12px;margin:8px 0;background:#F7FCFC;} .mx-pre h5{margin:0 0 8px;font-size:13px;color:#0B6E78;}
.mx-pre table{width:100%;border-collapse:collapse;font-size:13px;} .mx-pre th{font-weight:700;color:#5C7377;text-align:right;padding:4px 8px;border-bottom:1px solid #DDEFF2;white-space:nowrap;font-size:12px;} .mx-pre th:first-child,.mx-pre td:first-child{text-align:left;}
.mx-pre td{padding:4px 8px;border-bottom:1px solid #EEF6F7;text-align:right;font-variant-numeric:tabular-nums;color:#0F3D44;} .mx-pre td.lack{color:#B4441F;font-weight:700;} .mx-pre p{margin:8px 0 0;font-size:12px;color:#5C7377;line-height:1.7;}
.mx-mode{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;color:#5C7377;margin-top:8px;}
.mx-foot{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:12px;} .mx-foot .sp{flex:1;}
.mx-msg{font-size:13px;border-radius:10px;padding:8px 12px;margin-top:8px;} .mx-msg.ng{background:#FDECE6;color:#B4441F;} .mx-msg.ok{background:#E3F4EC;color:#0d5b47;}
.mx-log{margin:12px 0 0;padding:0;list-style:none;font-size:12px;color:#5C7377;} .mx-log li{padding:4px 0;border-top:1px solid #EEF6F7;overflow-wrap:anywhere;}
@media (max-width:560px){.mx-row{grid-template-columns:minmax(0,1fr) 84px 40px;} .mx-row select,.mx-pct input,.mx-who select,.mx-mode select{height:40px;} .mx-ib{width:40px;height:40px;grid-column:3;grid-row:1;}
  .mx-av{display:none;} .mx-av.lack{display:block;grid-column:1/-1;grid-row:2;margin-top:-4px;}}`;   /* 狭い画面：使える件数は選ぶ欄の中に出ているので、足りないときだけ行の下に赤で出す */
  function style() { if (document.getElementById("mxStyle")) return; const s = document.createElement("style"); s.id = "mxStyle"; s.textContent = CSS; document.head.appendChild(s); }

  // host＝いま描いている場所、who＝だれの割合か（"*"＝全員の既定）、v＝サーバーの返事、rows＝画面で組んでいる割合、pre＝下見、tm＝選び方（今までの3つ）の一覧と人ごとの値
  //   窓の中のほかの所（引き継ぎの順の並べ替え）が描き直しても、組みかけの割合が消えないように、状態はここに持ったままにする
  const T = { host: null, who: ALL, v: null, rows: [], pre: null, preErr: "", msg: null, busy: false, tm: null, t: 0, seq: 0 };
  const dtx = (s) => new Date(s).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  function reset() { Object.assign(T, { host: null, who: ALL, v: null, rows: [], pre: null, preErr: "", msg: null, busy: false, tm: null }); }
  function mount(el) { style(); T.host = el; if (!el) return; if (!T.v && !T.busy) load(); else draw(); }
  async function load() {
    T.busy = true; draw();
    try { T.v = await api(`/api/mccall/today-mix?member=${encodeURIComponent(T.who)}`);
      //   その人だけの割合があればそれを、無ければ全員の既定を初めの値に出す（そこから変えて保存すると、その人だけの割合になる）
      const src = T.v.items.length ? T.v.items : T.who === ALL ? [] : T.v.def || [];
      T.rows = src.map((x) => ({ g: x.g, n: x.n })); T.pre = T.v.preview || null; T.preErr = "";
      if (!T.tm) T.tm = await api("/api/mccall/today-mode").catch(() => null); }
    catch (e) { T.v = { error: e.message }; }
    T.busy = false; draw();
  }
  const sum = () => T.rows.reduce((a, r) => a + (parseInt(r.n, 10) || 0), 0);
  const grp = (k) => ((T.v && T.v.groups) || []).find((g) => g.k === k) || null;
  const items = () => T.rows.filter((r) => (parseInt(r.n, 10) || 0) > 0).map((r) => ({ g: r.g, n: parseInt(r.n, 10) }));
  //   数え方の説明を title に出すグループ。「そのほか（段で見る）」は今までのナーチャリング・リサイクルと違い、段で見るの式で数えるので、
  //   選ぶ人が「段で見るの『そのほか』と同じ会社」と分かるようにする（2026-12-07 福井さん。ほかのグループの見た目は変えない）
  const TIP = new Set(["tother"]);
  const tip = (g) => (g && TIP.has(g.k) && g.from ? ` title="${esc(g.from)}"` : "");
  function options(sel) {
    const gs = T.v.groups || [], used = new Set(T.rows.map((r) => r.g));
    const sec = [["温度・ステージ", (g) => ["pl", "hot", "warm", "cold", "nur", "revive", "tother"].includes(g.k)], ["熱さ・時期", (g) => ["heat", "heatmax", "when0", "resch", "cal"].includes(g.k)],
      ["切り口", (g) => ["line", "event", "ats", "intent"].includes(g.k)], ["業界", (g) => g.dim === "業界"], ["職種", (g) => g.dim === "職種"], ["保存したグループ", (g) => g.dim === "保存したグループ"]];
    const opt = (g) => `<option value="${esc(g.k)}" ${g.k === sel ? "selected" : ""} ${used.has(g.k) && g.k !== sel ? "disabled" : ""}${tip(g)}>${esc(g.label)}${g.empty ? "（まだリードが入りません）" : g.avail == null ? "" : `（使える ${g.avail}件）`}</option>`;
    //   保存してある割合のグループが、いまの一覧に無いとき（業界の値がその人の手持ちに無い など）も、行は消さずに出す
    const miss = sel && !gs.some((g) => g.k === sel) ? `<option value="${esc(sel)}" selected>${esc(sel.replace(/^gyokai:/, "業界：").replace(/^roles:/, "職種：").replace(/^saved:/, "保存したグループ "))}${T.who === ALL ? "" : "（いまは使える会社がありません）"}</option>` : "";
    return `<option value="">グループを選ぶ</option>${miss}${sec.map(([name, f]) => { const xs = gs.filter(f); return xs.length ? `<optgroup label="${esc(name)}">${xs.map(opt).join("")}</optgroup>` : ""; }).join("")}`;
  }
  // 合計が100％でないときは、見て分かるようにする（足りない分は今までどおりほかの会社で埋める。超えているときは保存させない）
  function warnText(s) {
    if (s > 100) return ["over", `合計が100％を超えています（いま ${s}％）。100％以下にしてください。このままでは保存できません。`];
    if (s > 0 && s < 100) return ["", `合計が100％になっていません（いま ${s}％）。足りない ${100 - s}％ は、ほかの会社からアポ確率の順で埋めます。`];
    return ["", ""];
  }
  function preHtml() {
    if (T.who === ALL) return "";
    const p = T.pre;
    if (T.preErr) return `<div class="mx-pre"><h5>この割合で作ると</h5><p style="color:#B4441F">${esc(T.preErr)}</p></div>`;
    if (!p) return `<div class="mx-pre"><h5>この割合で作ると</h5><p>グループと割合を入れると、この人の手持ちで「取れる件数」が出ます。</p></div>`;
    const fb = p.fillBy || {};
    return `<div class="mx-pre"><h5>この割合で作ると（今日の分 ${p.n}件）</h5>
      <table><thead><tr><th>グループ</th><th>割合</th><th>件数</th><th>取れる</th><th>使える</th></tr></thead><tbody>
      ${(p.rows || []).map((r) => `<tr><td>${esc(r.label)}</td><td>${r.pct}％</td><td>${r.want}</td><td class="${r.got < r.want ? "lack" : ""}">${r.got}</td><td>${r.avail}</td></tr>`).join("")}</tbody></table>
      <p>${p.fill ? `足りない分は、ほかの会社からアポ確率の順で <b>${p.fill}件</b> 埋めます（ホット ${fb.hot || 0}・ウォーム ${fb.warm || 0}・コールド ${fb.cold || 0}）。` : "決めた割合どおりに取れます。"}
      ${p.pins ? `本人のコネクト情報・追いかけ ${p.pins}件は必ず入ります${p.pinFree ? `（うち ${p.pinFree}件は、どのグループにも当たらないので100件の中から先に入ります）` : ""}。` : ""}
      ${p.short ? `<span style="color:#B4441F">手持ちの候補が足りず、今日の分は ${p.total}件より ${p.short}件 少なくなります。</span>` : ""}</p></div>`;
  }
  function draw() {
    const box = T.host; if (!box || !box.isConnected) return; const v = T.v;
    if (!v) { box.innerHTML = `<div class="mx"><p class="mc-note">グループの割合を読み込んでいます…</p></div>`; return; }
    if (v.error) { box.innerHTML = `<div class="mx"><div class="mx-msg ng">グループの割合を読めませんでした：${esc(v.error)}</div><div class="mx-foot"><button type="button" class="bl-add" data-reload>もう一度読む</button></div></div>`; box.querySelector("[data-reload]").addEventListener("click", () => { T.v = null; load(); }); return; }
    const all = T.who === ALL, s = sum(), [wk, wt] = warnText(s), m = T.msg, own = v.items.length > 0, def = (v.def || []).length > 0;
    const state = all
      ? (own ? `全員の既定：${esc(v.by)} が ${esc(dtx(v.at))} に決めたもの。自分だけの割合が無いメンバー全員に効きます。` : "全員の既定はまだ決めていません（下の「選び方ごとの枠」で作っています）。ここで決めると、自分だけの割合が無いメンバー全員に効きます。")
      : `${own ? `${esc(v.member)} さんだけの割合（${esc(v.by)} が ${esc(dtx(v.at))} に決めたもの）。` : def ? `${esc(v.member)} さんは、いま<b>全員の既定</b>を使っています。ここで変えて保存すると、この人だけの割合になります。` : `${esc(v.member)} さんの割合は決めていません（全員の既定も無いので、下の「選び方ごとの枠」で作っています）。`}
         手持ち ${v.hold}／${v.holdMax}件（今日かけられる候補 ${v.cand}件）。${v.room ? `手持ちに空きが ${v.room}件 あるので、足りないグループは担当のいない会社からも先に配ります。` : ""}`;
    const tm = T.tm, curMode = tm && !all ? tm.map[v.member] || "balance" : "";
    box.innerHTML = `<div class="mx">
      <div class="mx-who"><label for="mxWho">だれの割合か</label><select id="mxWho" data-who><option value="${ALL}" ${all ? "selected" : ""}>全員の既定</option>${(v.members || []).map((p) => `<option value="${esc(p.name)}" ${p.name === T.who ? "selected" : ""}>${esc(p.name)}${p.own ? "（この人だけの割合あり）" : ""}</option>`).join("")}</select></div>
      <p class="mc-note" style="line-height:1.8">グループごとの割合（％）で、今日かける${v.n}件を作ります。各グループからアポ確率の高い順に取ります。${state}</p>
      <div class="mx-rows">${T.rows.map((r, i) => { const g = grp(r.g), n = Math.round(v.n * (parseInt(r.n, 10) || 0) / 100);
        return `<div class="mx-row"><select data-g="${i}" aria-label="グループ"${tip(g)}>${options(r.g)}</select><span class="mx-pct"><input type="number" min="0" max="100" step="5" inputmode="numeric" value="${esc(r.n)}" data-n="${i}" aria-label="割合（％）">％</span>
          <span class="mx-av${g && g.avail != null && n > g.avail ? " lack" : ""}">${g ? (g.empty ? "入りません" : g.avail == null ? "" : `使える ${g.avail}件`) : ""}</span><button type="button" class="mx-ib" data-del="${i}" title="この行を外す" aria-label="この行を外す">${I.x}</button></div>`; }).join("")}</div>
      <div class="mx-bar"><button type="button" class="bl-add" data-add>${I.plus}グループを足す</button>${T.rows.length ? "" : '<button type="button" class="bl-add" data-eg title="過去失注 20％・ホット 30％・検討時期今月 10％・インテント 20％・コールド 20％">例を入れる</button>'}
        <span class="mx-sum${s === 100 || s === 0 ? "" : " ng"}">合計 <b>${s}</b>％</span></div>
      <p class="mx-warn ${wk}" data-warn role="status">${esc(wt)}</p>
      <div data-pre>${preHtml()}</div>
      ${tm && !all ? `<label class="mx-mode">グループの割合が無いときの選び方<select data-mode aria-label="グループの割合が無いときの選び方">${Object.entries(tm.modes).map(([k, x]) => `<option value="${esc(k)}" ${k === curMode ? "selected" : ""}>${esc(x.label)}</option>`).join("")}</select></label>` : ""}
      <label class="mc-note" style="display:flex;gap:8px;align-items:center;margin-top:12px;cursor:pointer"><input type="checkbox" data-re>今日の分も今すぐ作り直す（入れなければ、次の朝の作り直しから効きます）</label>
      ${m ? `<div class="mx-msg ${m.kind}" role="status">${esc(m.text)}</div>` : ""}
      <div class="mx-foot">${own ? `<button type="button" class="bl-add" data-clear title="${all ? "全員の既定を外します（自分だけの割合が無い人は、今までの選び方に戻ります）" : "この人だけの割合を外して、全員の既定に戻します"}">${all ? "全員の既定を外す" : "この人だけの割合を外す"}</button>` : ""}<span class="sp"></span><button type="button" class="mt-btn" data-save ${s > 0 && s <= 100 && !T.busy ? "" : "disabled"}>${all ? "全員の既定を保存する" : "この人の割合を保存する"}</button></div>
      ${(v.log || []).length ? `<ul class="mx-log">${v.log.map((l) => `<li>${esc(dtx(l.at))} ${esc(l.by)}：${esc(l.text)}</li>`).join("")}</ul>` : ""}</div>`;
    bind(box);
  }
  // 下見：打っている途中で毎回は聞かない（少し待ってから）。入力中の欄を描き直さないよう、下見の囲みだけ入れ替える。全員の既定は人を決めないと数えられないので出さない
  function preview() {
    clearTimeout(T.t); if (T.who === ALL) return;
    const it = items().filter((r) => r.g), put = () => { const el = T.host && T.host.querySelector("[data-pre]"); if (el) el.innerHTML = preHtml(); };
    if (!it.length || sum() > 100) { T.pre = null; T.preErr = ""; put(); return; }
    const seq = ++T.seq;
    T.t = setTimeout(async () => {
      try { const j = await api("/api/mccall/today-mix/preview", "POST", { member: T.who, items: it }); if (seq === T.seq) { T.pre = j.preview; T.preErr = ""; } }
      catch (e) { if (seq === T.seq) { T.pre = null; T.preErr = e.message; } }
      if (seq === T.seq) put();
    }, 400);
  }
  function bind(box) {
    const on = (sel, ev, fn) => box.querySelectorAll(sel).forEach((x) => x.addEventListener(ev, (e) => fn(x, e)));
    const sumPut = () => { const s = sum(), el = box.querySelector(".mx-sum"), w = box.querySelector("[data-warn]"), sv = box.querySelector("[data-save]"), [wk, wt] = warnText(s);
      if (el) { el.querySelector("b").textContent = String(s); el.classList.toggle("ng", !(s === 100 || s === 0)); } if (w) { w.textContent = wt; w.className = `mx-warn ${wk}`; } if (sv) sv.disabled = !(s > 0 && s <= 100) || T.busy; };
    on("[data-who]", "change", (x) => { T.who = x.value; T.v = null; T.msg = null; T.pre = null; T.rows = []; load(); });
    on("[data-g]", "change", (x) => { T.rows[+x.dataset.g].g = x.value; draw(); preview(); });
    on("[data-n]", "input", (x) => { const r = T.rows[+x.dataset.n]; r.n = x.value; const g = grp(r.g), av = x.closest(".mx-row").querySelector(".mx-av"); if (av && g && g.avail != null) av.classList.toggle("lack", Math.round(T.v.n * (parseInt(r.n, 10) || 0) / 100) > g.avail); sumPut(); preview(); });
    on("[data-del]", "click", (x) => { T.rows.splice(+x.dataset.del, 1); draw(); preview(); });
    on("[data-add]", "click", () => { T.rows.push({ g: "", n: Math.max(0, Math.min(10, 100 - sum())) }); draw(); const s = box.querySelectorAll("[data-g]"); if (s.length) s[s.length - 1].focus(); });
    on("[data-eg]", "click", () => { T.rows = [["pl", 20], ["hot", 30], ["when0", 10], ["intent", 20], ["cold", 20]].map(([g, n]) => ({ g, n })); draw(); preview(); });
    on("[data-mode]", "change", async (x) => {
      try { await api("/api/mccall/today-mode", "POST", { member: T.who, mode: x.value }); if (T.tm) T.tm.map[T.who] = x.value; T.msg = { kind: "ok", text: `${T.who} さんの選び方を「${T.tm.modes[x.value].label}」にしました（グループの割合が無いときに使います。次の朝の作り直しから効きます）` }; }
      catch (e) { T.msg = { kind: "ng", text: `選び方を変えられませんでした：${e.message}` }; }
      draw(); });
    const who = () => (T.who === ALL ? "全員の既定" : `${T.who} さんの割合`);
    const after = (j, rebuild) => { const ng = (j.rebuilt || []).filter((r) => r.error); return rebuild ? (ng.length ? `今日の分を作り直せなかった人：${ng.map((r) => r.member).join("・")}` : `今日の分を作り直しました（${(j.rebuilt || []).map((r) => `${r.member} ${r.n}件`).join("・") || "対象の人なし"}）`) : "次の朝の作り直しから効きます"; };
    on("[data-save]", "click", async () => {
      const it = items();
      if (it.some((r) => !r.g)) { T.msg = { kind: "ng", text: "グループを選んでいない行があります。選ぶか、行を外してください" }; draw(); return; }
      const rebuild = box.querySelector("[data-re]").checked;
      T.busy = true; T.msg = { kind: "ok", text: rebuild ? "保存して、今日の分を作り直しています…" : "保存しています…" }; draw();
      try { const j = await api("/api/mccall/today-mix", "PUT", { member: T.who, items: it, rebuild }); T.msg = { kind: "ok", text: `${who()}を保存しました（合計 ${j.sum}％）。${after(j, rebuild)}` }; T.v = null; await load(); }
      catch (e) { T.busy = false; T.msg = { kind: "ng", text: `保存できませんでした：${e.message}` }; draw(); }
    });
    on("[data-clear]", "click", async () => {
      const rebuild = box.querySelector("[data-re]").checked; T.busy = true; draw();
      try { const j = await api("/api/mccall/today-mix/clear", "POST", { member: T.who, rebuild }); T.msg = { kind: "ok", text: `${who()}を外しました。${after(j, rebuild)}` }; T.v = null; await load(); }
      catch (e) { T.busy = false; T.msg = { kind: "ng", text: `外せませんでした：${e.message}` }; draw(); }
    });
  }
  window.mcMix = { mount, reset };
})();
