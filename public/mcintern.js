// SHOBO の左の並び「インターン生」（2026-12-25 福井さん）。中は「進捗」と「コンテンツ」の2つのタブ。
//   進捗：目標・出勤時間・いるはずのコール数とアポ数・いまの数。上に自分（輪）、下に全員（ゴールに向かって進む列）を出す。
//     1人ずつ出勤時間が違い、件数だけでは比べられないので、全員の列は「自分の目標に対してどこまで来たか」にそろえて並べる。
//   コンテンツ：管理者が毎月のせる Claude の Artifact。
//   数えるのはサーバー（server/mcintern.js）。自動の読み直しはしない（開いたとき・戻ってきたとき・「読み直す」を押したとき）。
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = (n) => Number(n || 0).toLocaleString("ja-JP");
  const p2 = (n) => String(n).padStart(2, "0");
  const api = async (u, body) => { const r = await fetch(u, { credentials: "include", ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `うまくいきませんでした（${r.status}）。少し待ってから、もう一度お試しください`); return j; };
  const dt = (s) => new Date(s + "T00:00:00Z"), iso = (d) => d.toISOString().slice(0, 10);
  const WD = "日月火水木金土";
  const md = (s) => { const d = dt(s); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${WD[d.getUTCDay()]}）`; };
  const ym = (m) => `${+m.slice(0, 4)}年${+m.slice(5)}月`;
  const addMonth = (m, n) => { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5) - 1 + n, 1)); return iso(d).slice(0, 7); };
  const hm = (min) => `${Math.floor(min / 60)}:${p2(min % 60)}`;
  const I = (d, s = 16) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICON = {
    prev: '<path d="m14.5 6-6 6 6 6"/>', next: '<path d="m9.5 6 6 6-6 6"/>', reload: '<path d="M19.5 12a7.5 7.5 0 1 1-2.4-5.5M19.5 4v4h-4"/>',
    phone: '<path d="M6.6 4.5c-1 0-1.8.8-1.8 1.8 0 6.9 5.6 12.5 12.5 12.5 1 0 1.8-.8 1.8-1.8v-2.2c0-.9-.6-1.6-1.4-1.8l-2.2-.5c-.8-.2-1.6.1-2 .8l-.6 1a11 11 0 0 1-4.3-4.3l1-.6c.7-.4 1-1.2.8-2l-.5-2.2c-.2-.8-.9-1.4-1.8-1.4z"/>',
    apo: '<rect x="4" y="5.5" width="16" height="14.5" rx="3"/><path d="M4 10h16M8.5 3.5v3.5M15.5 3.5v3.5M9 15l2.2 2.2L15.5 13"/>', flag: '<path d="M6 21V4l12 4-12 4"/>', plus: '<path d="M12 5v14M5 12h14"/>',
    open: '<path d="M13.5 4.5h6v6M19.5 4.5l-8 8M10 5.5H7A2.5 2.5 0 0 0 4.5 8v9A2.5 2.5 0 0 0 7 19.5h9a2.5 2.5 0 0 0 2.5-2.5v-3"/>', edit: '<path d="M5 19l1-4L16 5l3 3L9 18z"/>', copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 5.5a2 2 0 0 0-2-2h-7a3 3 0 0 0-3 3v7a2 2 0 0 0 2 2"/>', del: '<path d="M5 7h14M10 4h4M7 7l1 12h8l1-12"/>',
  };
  let box = null, tab = "prog", per = "day", at = "", data = null, seq = 0, pick = -1, sort = "calls", loadedAt = 0;
  let month = "", con = null, cur = 0, conSeq = 0, undo = null;

  // ───────── 進捗 ─────────
  const done = () => data.to < data.today, future = () => data.from > data.today;
  const PER = { day: "今日", week: "今週", month: "今月" };
  function perLabel() {
    const { from, to, today } = data, now = from <= today && today <= to;
    const t = per === "day" ? md(from) : per === "month" ? ym(from.slice(0, 7)) : `${md(from)}〜${md(to)}`;
    return `${now ? `<b>${PER[per]}</b>` : ""}${t}`;
  }
  // 「目安」との差の1行。▲▼の印と言葉でも分かるようにする（色だけに頼らない）
  function delta(r, f, unit) {
    if (!r.goal) return { cls: "", t: "目標なし" };
    if (future()) return { cls: "", t: "これから" };
    const g = done() ? r.goal : r.due; if (!g) return { cls: "", t: "" };
    const w = done() ? "目標" : "目安", d = Math.round((r.actual[f] - g[f]) * 10) / 10;
    if (!done() && !(g.hours > 0)) return r.actual[f] > 0 ? { cls: "up", t: `▲ ${nf(d)}${unit} 先行` } : { cls: "", t: "これから" };
    // アポの目標は 2.3件のような小数になる。「あと0.9件」では何件取ればよいか分からないので、整数に直して言う
    const up = Math.floor(d);
    return d >= 0 ? { cls: "up", t: up ? `▲ ${w}より +${nf(up)}${unit}` : `▲ ${w}に届いた` } : { cls: "dn", t: `▼ ${w}まで あと${nf(Math.ceil(-d))}${unit}` };
  }
  function ring(r, f, unit, label, icon) {
    const g = r.goal, R = 54, C = 2 * Math.PI * R, a = r.actual[f], p = g && g[f] ? a / g[f] : 0;
    const dueP = g && r.due && !done() && !future() && g[f] ? Math.min(1, r.due[f] / g[f]) : null;
    const ang = dueP == null ? 0 : dueP * 2 * Math.PI - Math.PI / 2, x = (k) => (70 + k * Math.cos(ang)).toFixed(1), y = (k) => (70 + k * Math.sin(ang)).toFixed(1);
    const left = g ? Math.max(0, Math.ceil(Math.round((g[f] - a) * 10) / 10)) : 0, restH = g && r.due ? Math.round((g.hours - r.due.hours) * 10) / 10 : 0;
    const d = delta(r, f, unit);
    // あと何時間で、1時間に何本か。とても追いつけない数（決まりの本数の1.5倍を超える）を出しても動けないので、そのときは「決まりの本数でどこまで行くか」を出す
    const need = Math.ceil(left / restH), ph = data.rule.perHour;
    const pace = !left || restH < 0.3 ? "" : f !== "calls" ? `残り${restH}時間` : need <= ph * 1.5 || r.team ? `残り${restH}時間・1時間に${need}${unit}で届く` : `残り${restH}時間・1時間${ph}本なら ${nf(a + Math.round(restH * ph))}本まで行ける`;
    return `<div class="ip-ring"><svg viewBox="0 0 140 140" role="img" aria-label="${esc(`${label} ${a}${unit}${g ? `／目標 ${g[f]}${unit}（${Math.round(p * 100)}%）` : ""}`)}">
        <circle cx="70" cy="70" r="${R}" class="tr"/>${p > 0 ? `<circle cx="70" cy="70" r="${R}" class="fl" stroke-dasharray="${(Math.min(1, p) * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 70 70)"/>` : ""}
        ${dueP == null || dueP <= 0 ? "" : `<line x1="${x(43)}" y1="${y(43)}" x2="${x(65)}" y2="${y(65)}" class="tk0"/><line x1="${x(44)}" y1="${y(44)}" x2="${x(64)}" y2="${y(64)}" class="tk"/>`}
        <text x="70" y="73" class="n${a >= 1000 ? " s" : ""}">${nf(a)}</text><text x="70" y="92" class="g">${g ? `/ ${nf(g[f])}${unit}` : unit}</text></svg>
      <div class="ip-rt"><h4>${I(ICON[icon], 17)}${label}</h4><p class="ip-d ${d.cls}">${esc(d.t)}</p>
        <p class="ip-left">${!g ? "シフトが無いので目標はありません" : left ? (done() ? `目標まで ${nf(left)}${unit} 足りませんでした` : `ゴールまで <b>あと${nf(left)}${unit}</b>`) : "<b>目標達成！</b>"}</p>${pace && !future() ? `<p class="ip-pace">${pace}</p>` : ""}</div></div>`;
  }
  // 出勤時間の帯：働いた分を濃く、これからを薄く。いまの時刻に印
  function dayBar(r) {
    const s = r.shift, p = s && s.span; if (!r.goal || !p) return "";
    const lo = Math.min(9 * 60, p.s), hi = Math.max(20 * 60, p.e), x = (m) => (((m - lo) / (hi - lo)) * 100).toFixed(2);
    const isNow = data.from === data.today, now = data.from < data.today ? hi : isNow ? data.min : lo;
    const parts = p.bs != null ? [[p.s, p.bs], [p.be, p.e]] : [[p.s, p.e]];
    const seg = ([a, b]) => `<i style="left:${x(a)}%;width:${(x(b) - x(a)).toFixed(2)}%"></i>${now > a ? `<i class="w" style="left:${x(a)}%;width:${(x(Math.min(b, now)) - x(a)).toFixed(2)}%"></i>` : ""}`;
    return `<div class="ip-day" role="img" aria-label="出勤 ${hm(p.s)}〜${hm(p.e)}"><div class="t">${parts.map(seg).join("")}${isNow && now >= lo && now <= hi ? `<b style="left:${x(now)}%"></b>` : ""}</div>
      <div class="x"><span style="left:${x(p.s)}%">${hm(p.s)}</span><span style="left:${x(p.e)}%">${hm(p.e)}</span></div></div>`;
  }
  // 週・月は、日ごとの「目標の枠」と「かけた数」を小さな柱で
  function strip(r) {
    const all = []; for (let d = dt(data.from); iso(d) <= data.to; d = new Date(d.getTime() + 864e5)) all.push(iso(d));
    const by = new Map(r.days.map((d) => [d.d, d])), ph = data.rule.perHour, max = Math.max(1, ...r.days.map((d) => Math.max(d.c, d.h * ph)));
    return `<div class="ip-strip" style="--n:${all.length}">${all.map((d, i) => { const v = by.get(d) || { h: 0, c: 0, a: 0 }, g = Math.round(v.h * ph);
      return `<div class="${d === data.today ? "now" : ""}" title="${esc(`${md(d)}　${v.ab ? "欠席" : v.h ? `出勤 ${v.h}時間` : "出勤なし"}\nコール ${v.c}${g ? ` / ${g}本` : "本"}・アポ ${v.a}件`)}"><span>${g ? `<i class="g" style="height:${((g / max) * 100).toFixed(1)}%"></i>` : ""}${v.c ? `<i class="c" style="height:${((v.c / max) * 100).toFixed(1)}%"></i>` : ""}</span><small>${per === "week" ? `${dt(d).getUTCDate()}${WD[dt(d).getUTCDay()]}` : i === 0 || dt(d).getUTCDate() % 5 === 0 ? dt(d).getUTCDate() : ""}</small></div>`; }).join("")}</div>
      <p class="ip-cap"><i class="g"></i>目標のコール数　<i class="c"></i>かけた数</p>`;
  }
  const sum = (rows) => { const g = rows.filter((r) => r.goal), add = (f, k, a = rows) => Math.round(a.reduce((s, r) => s + ((r[f] && r[f][k]) || 0), 0) * 10) / 10;
    const o = (f, a) => ({ hours: add(f, "hours", a), calls: add(f, "calls", a), apo: add(f, "apo", a) });
    const days = {}; for (const r of rows) for (const d of r.days) { const t = (days[d.d] = days[d.d] || { d: d.d, h: 0, c: 0, a: 0 }); t.h = Math.round((t.h + d.h) * 10) / 10; t.c += d.c; t.a += d.a; }
    return { name: `全員（${rows.length}人）`, team: true, goal: g.length ? o("goal", g) : null, due: rows.every((r) => r.due) ? o("due", g) : null, actual: { calls: add("actual", "calls"), person: add("actual", "person"), apo: add("actual", "apo") }, days: Object.values(days) }; };
  function hero() {
    const rows = data.rows, mine = rows.findIndex((r) => r.me), i = pick >= 0 && rows[pick] ? pick : mine;
    const offMe = i < 0 && data.off.find((r) => r.me);
    const r = i >= 0 ? rows[i] : rows.length ? sum(rows) : null;
    const back = pick >= 0 && pick !== mine ? `<button type="button" class="ip-btn sm" data-ipback>${mine >= 0 ? "自分に戻る" : "全員に戻る"}</button>` : "";
    if (!r) return `<section class="ip-card ip-hero empty"><h3>${esc(perLabel().replace(/<[^>]+>/g, " "))}は、まだ出勤も架電もありません</h3><p>シフト表に出勤が入ると、ここに目標といまの数が出ます。</p></section>`;
    const s = r.shift, hrs = r.goal ? r.goal.hours : 0;
    return `<section class="ip-card ip-hero"><div class="ip-who"><div class="ip-nm"><span class="ip-av${r.me ? " me" : ""}">${r.team ? "全" : esc(r.name.trim().charAt(0))}</span><div><h3>${esc(r.name)}${r.me ? "<small>自分</small>" : ""}</h3>${offMe ? `<p class="ip-off">あなたは${esc(offMe.why)}です。全員の合計を出しています</p>` : ""}</div>${back}</div>
        <p class="ip-hrs">${per === "day" && !r.team ? (s && s.absent ? "欠席" : hrs ? `出勤 <b>${hrs}</b>時間` : "出勤なし") : `出勤 <b>${nf(hrs)}</b>時間${r.due && !done() && !future() ? `<small>（ここまで ${nf(r.due.hours)}時間）</small>` : ""}`}</p>
        ${per === "day" ? dayBar(r) : strip(r)}</div>
      ${ring(r, "calls", "本", "コール", "phone")}${ring(r, "apo", "件", "アポ", "apo")}</section>`;
  }
  function lane(r, f, unit, max) {
    const g = r.goal && r.goal[f], a = r.actual[f], x = (v) => ((Math.min(v, max) / max) * 100).toFixed(2), d = delta(r, f, unit);
    const dueP = g && r.due && !done() && !future() ? r.due[f] / g : 0;
    return `<div class="ip-lane" role="img" aria-label="${esc(`${a}${unit}${g ? `／目標 ${g}${unit}・${d.t}` : ""}`)}"${g ? ` title="${esc(`${r.name}　${Math.round((a / g) * 100)}%\nいま ${a}${unit} / 目標 ${g}${unit}${dueP ? `\n目安 ${r.due[f]}${unit}（出勤 ${r.due.hours}時間ぶん）` : ""}`)}"` : ""}>
        <div class="in">${g ? `<i class="tr" style="width:${x(1)}%"></i><i class="fl" style="width:${x(a / g)}%"></i>${dueP > 0 ? `<i class="tk" style="left:${x(dueP)}%"></i>` : ""}<i class="gl" style="left:${x(1)}%"></i><span class="ip-av${r.me ? " me" : ""}" style="left:${x(a / g)}%">${esc(r.name.trim().charAt(0))}</span>` : ""}</div></div>
      <div class="ip-num"><p><b>${nf(a)}</b>${g ? `<span>/ ${nf(g)}${unit}</span>` : `<span>${unit}</span>`}</p><small class="${d.cls}">${esc(d.t)}</small></div>`;
  }
  function board() {
    const rows = data.rows.map((r, i) => ({ r, i })); if (!rows.length && !data.off.length) return "";
    const pct = (r, f) => (r.goal && r.goal[f] ? r.actual[f] / r.goal[f] : -1), o = sort === "apo" ? "calls" : "apo";
    rows.sort((a, b) => pct(b.r, sort) - pct(a.r, sort) || pct(b.r, o) - pct(a.r, o) || b.r.actual[sort] - a.r.actual[sort]);
    // 目標を超えた人も、どれだけ超えたか見えるように列を右に延ばす（延ばしすぎると、ほかの人が読めなくなるので1.5倍まで）
    const mx = (f) => Math.min(1.5, Math.max(1, ...rows.map(({ r }) => pct(r, f)))), mc = mx("calls"), ma = mx("apo");
    const th = (f, t, ic) => `<button type="button" data-ipsort="${f}" aria-pressed="${sort === f}" title="${t}が進んでいる順に並べる">${I(ICON[ic], 15)}${t}${sort === f ? "<small>進んでいる順</small>" : ""}</button>`;
    return `<section class="ip-card"><div class="ip-bh"><h3>みんなの進み具合</h3><p class="ip-leg"><span><i class="k-av">名</i>いまの数</span>${done() || future() ? "" : '<span><i class="k-tk"></i>目安（ここまでの出勤時間ぶん）</span>'}<span><i class="k-gl"></i>ゴール（その人の目標）</span></p></div>
      ${rows.length ? `<div class="ip-rows"><div class="ip-row head"><span>出勤時間</span><div class="h2">${th("calls", "コール", "phone")}</div><div class="h2">${th("apo", "アポ", "apo")}</div></div>
      ${rows.map(({ r, i }) => { const s = r.shift, sp = per === "day" && s && s.span && r.goal ? `${hm(s.span.s)}〜${hm(s.span.e)}・` : "";
        return `<div class="ip-row${r.me ? " me" : ""}${pick === i ? " on" : ""}" data-ippick="${i}" tabindex="0" role="button" aria-label="${esc(r.name)}さんを上に大きく出す"><div class="ip-n"><b>${esc(r.name)}</b>${r.me ? "<em>自分</em>" : ""}<small>${r.goal ? `${sp}${r.goal.hours}時間` : "シフトなし"}</small></div>${lane(r, "calls", "本", mc)}${lane(r, "apo", "件", ma)}</div>`; }).join("")}</div>` : ""}
      ${data.off.length ? `<p class="ip-offs">出勤なし：${data.off.map((r) => `${esc(r.name)}${r.why === "欠席" ? "（欠席）" : ""}`).join("・")}</p>` : ""}
      <p class="ip-note">目標＝出勤時間 × 1時間${nf(data.rule.perHour)}本、アポは${data.rule.apoHours}時間に1件（朝の目標の Chat と同じ）。行を押すと、その人を上に大きく出します。</p></section>`;
  }
  function drawProg() {
    const el = box.querySelector("[data-ipbody]"); if (!el || tab !== "prog") return;
    if (!data) { el.innerHTML = '<div class="mc-note">読み込んでいます…</div>'; return; }
    if (data.error) { el.innerHTML = `<div class="ip-card ip-err">${esc(data.error)}<button type="button" class="ip-btn" data-ipreload>読み直す</button></div>`; return; }
    el.innerHTML = `<div class="ip-per"><div class="ip-chips" role="tablist" aria-label="期間">${Object.entries(PER).map(([k, t]) => `<button type="button" role="tab" aria-selected="${per === k}" data-ipper="${k}">${t}</button>`).join("")}</div>
        <div class="ip-step"><button type="button" data-ipmove="-1" aria-label="前へ">${I(ICON.prev)}</button><span>${perLabel()}</span><button type="button" data-ipmove="1" aria-label="次へ">${I(ICON.next)}</button></div>
        <button type="button" class="ip-btn sm" data-ipreload>${I(ICON.reload, 14)}読み直す</button><small class="ip-at">${p2(Math.floor(data.min / 60))}:${p2(data.min % 60)} 時点</small></div>
      ${data.shErr ? `<div class="ip-warn">${esc(data.shErr)}。目標を出せないので、いまの数だけを出しています。</div>` : ""}${hero()}${board()}`;
  }
  async function loadProg() {
    const my = ++seq;
    try { const j = await api(`/api/mccall/intern/progress?per=${per}${at ? `&at=${at}` : ""}`); if (my !== seq) return; data = j; loadedAt = Date.now(); }
    catch (e) { if (my !== seq) return; data = { error: `進捗を読めませんでした：${e.message}` }; }
    drawProg();
  }

  // ───────── コンテンツ ─────────
  const item = () => (con && con.items && (con.items.find((x) => x.id === cur) || con.items[0])) || null;
  function drawCon() {
    const el = box.querySelector("[data-ipbody]"); if (!el || tab !== "con") return;
    if (!con) { el.innerHTML = '<div class="mc-note">読み込んでいます…</div>'; return; }
    if (con.error) { el.innerHTML = `<div class="ip-card ip-err">${esc(con.error)}<button type="button" class="ip-btn" data-icreload>読み直す</button></div>`; return; }
    const x = item(), other = con.months.filter((m) => m.month !== con.month).slice(0, 6);
    const add = con.admin ? `<button type="button" class="ip-btn pri" data-icnew>${I(ICON.plus)}コンテンツを作る</button>` : "";
    el.innerHTML = `<div class="ip-per"><div class="ip-step"><button type="button" data-icmove="-1" aria-label="前の月">${I(ICON.prev)}</button><span>${con.month === con.now ? "<b>今月</b>" : ""}${ym(con.month)}</span><button type="button" data-icmove="1" aria-label="次の月">${I(ICON.next)}</button></div>
        ${other.length ? `<div class="ip-chips">${other.map((m) => `<button type="button" data-icmonth="${m.month}">${ym(m.month)}<small>${m.n}</small></button>`).join("")}</div>` : ""}<span class="ip-r">${add}</span></div>
      ${undo ? `<div class="ip-warn ok">「${esc(undo.title)}」を消しました。<button type="button" class="ip-btn sm" data-icundo>元に戻す</button></div>` : ""}
      ${!x ? `<section class="ip-card ip-hero empty"><h3>${ym(con.month)}のコンテンツは、まだありません</h3><p>${con.admin ? "Claude で作った Artifact を、ここに毎月のせられます。" : "公開されると、ここに出ます。"}</p></section>`
        : `<section class="ip-card ip-con">${con.items.length > 1 ? `<div class="ip-ctabs" role="tablist" aria-label="${ym(con.month)}のコンテンツ">${con.items.map((c) => `<button type="button" role="tab" aria-selected="${c.id === x.id}" data-icitem="${c.id}">${esc(c.title)}${c.open ? "" : "<small>下書き</small>"}</button>`).join("")}</div>` : ""}
        <div class="ip-ch"><div><h3>${esc(x.title)}${x.open ? "" : "<small>下書き（管理者だけに見えます）</small>"}</h3>${x.note ? `<p>${esc(x.note)}</p>` : ""}</div>
          <div class="ip-acts"><a class="ip-btn sm" href="${esc(x.kind === "url" ? x.url : `/api/mccall/intern/contents/${x.id}/view`)}" target="_blank" rel="noopener noreferrer">${I(ICON.open, 14)}大きく開く</a>${con.admin ? `<button type="button" class="ip-btn sm" data-icedit="${x.id}">${I(ICON.edit, 14)}直す</button><button type="button" class="ip-btn sm" data-iccopy="${x.id}" title="中身を写して、次の月の分を作る">${I(ICON.copy, 14)}次の月に写す</button><button type="button" class="ip-btn sm ng" data-icdel="${x.id}">${I(ICON.del, 14)}消す</button>` : ""}</div></div>
        ${x.kind === "html" ? `<iframe class="ip-frame" title="${esc(x.title)}" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals allow-downloads" src="/api/mccall/intern/contents/${x.id}/view?v=${encodeURIComponent(x.day)}-${con.at}"></iframe>`
          : x.embed ? `<iframe class="ip-frame" title="${esc(x.title)}" sandbox="allow-scripts allow-same-origin allow-popups allow-forms" src="${esc(x.embed)}" allow="clipboard-write"></iframe><p class="ip-note">真っ白のときは「大きく開く」から見てください。${con.admin ? "ここに出すには、Claude の公開の設定でこのサイトの埋め込みを許可するか、「直す」から HTML を貼ってください。" : ""}</p>`
            : `<div class="ip-link"><p>この Artifact は Claude の画面で開きます。</p><a class="ip-btn pri" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${I(ICON.open)}Claude で開く</a></div>`}
        <p class="ip-note">${x.by ? `${esc(x.by)}・` : ""}${esc(x.day)} 更新</p></section>`}`;
  }
  async function loadCon() {
    const my = ++conSeq;
    try { const j = await api(`/api/mccall/intern/contents${month ? `?month=${month}` : ""}`); if (my !== conSeq) return; con = { ...j, at: Date.now() }; month = j.month; }
    catch (e) { if (my !== conSeq) return; con = { error: `コンテンツを読めませんでした：${e.message}` }; }
    drawCon();
  }
  const ASK = "この Artifact を、そのまま動く1つの HTML ファイルにしてください（CSS と JavaScript は中に書く・React は使わない・スマホでも見やすく）。";
  // 下見の枠も、のせたあと（server/mcintern.js の SHIM）と同じく、ブラウザの保存に触っても止まらないようにする
  const SHIM = `<script>["localStorage","sessionStorage"].forEach(function(k){try{window[k].length}catch(e){var m={};Object.defineProperty(window,k,{value:{getItem:function(a){return a in m?m[a]:null},setItem:function(a,v){m[a]=String(v)},removeItem:function(a){delete m[a]},clear:function(){m={}}}})}})<\/script>`;
  async function editor(id, copy) {
    let v = { month: con.month, title: "", note: "", kind: "html", html: "", url: "", open: true };
    if (id) { try { v = (await api(`/api/mccall/intern/contents/${id}`)).item; } catch (e) { alert(e.message); return; } }
    if (copy) v = { ...v, id: 0, month: addMonth(v.month, 1), open: false };   // 写した分は、中身を直してから公開できるように下書きで始める
    const d = document.createElement("dialog"); d.className = "ip-dlg"; let clean = "";
    d.innerHTML = `<form method="dialog"><h3>${v.id ? "コンテンツを直す" : copy ? "次の月に写す" : "コンテンツを作る"}</h3>
      <div class="r2"><label>月<input type="month" name="month" value="${esc(v.month)}" required></label><label>タイトル<input name="title" maxlength="80" value="${esc(v.title)}" placeholder="例：12月のトーク勉強会" required></label></div>
      <label>ひとこと（なくてもよい）<input name="note" maxlength="300" value="${esc(v.note)}" placeholder="例：出勤前に5分で読んでください"></label>
      <div class="ip-chips" role="radiogroup" aria-label="のせ方"><button type="button" data-k="html">HTML を貼る</button><button type="button" data-k="url">公開した URL を入れる</button></div>
      <div data-f="html"><p class="ip-note">Artifact の画面で「コード」を表示してコピーし、下に貼ります。ファイル（.html）を落としても入ります。React で作られているときは、先に Claude へ <button type="button" class="ip-lk" data-ask>この文をコピー</button> して頼んでください。</p>
        <textarea name="html" spellcheck="false" placeholder="&lt;!doctype html&gt; …"></textarea><div class="ip-frow"><input type="file" accept=".html,.htm,.svg,text/html" aria-label="HTML ファイルを選ぶ"><button type="button" class="ip-btn sm" data-try>下見する</button></div><iframe hidden title="下見" sandbox="allow-scripts"></iframe></div>
      <div data-f="url"><label>Artifact の URL<input name="url" type="url" value="${esc(v.url)}" placeholder="https://claude.ai/public/artifacts/…"></label><p class="ip-note">公開していない Artifact（社内だけの共有など）は、この画面の中には出せず「Claude で開く」ボタンになります。中に出したいときは HTML を貼ってください。</p></div>
      <label class="ck"><input type="checkbox" name="open"${v.open ? " checked" : ""}>インターン生に公開する（外すと下書き＝管理者だけに見えます）</label>
      <p class="ip-er" role="alert" hidden></p><div class="ip-fa"><button type="button" class="ip-btn" data-x>やめる</button><button type="submit" class="ip-btn pri">保存する</button></div></form>`;
    document.body.appendChild(d);
    const q = (s) => d.querySelector(s), ta = q("textarea"), er = q(".ip-er"); ta.value = v.html || "";
    const kind = (k) => { v.kind = k; d.querySelectorAll("[data-k]").forEach((b) => { b.setAttribute("role", "radio"); b.setAttribute("aria-checked", b.dataset.k === k); b.setAttribute("aria-selected", b.dataset.k === k); }); d.querySelectorAll("[data-f]").forEach((x) => { x.hidden = x.dataset.f !== k; }); };
    kind(v.kind);
    const snap = () => JSON.stringify([...["month", "title", "note", "html", "url"].map((n) => q(`[name=${n}]`).value), q("[name=open]").checked]); clean = snap();
    const close = () => { if (snap() !== clean && !confirm("保存していない中身があります。閉じてもよいですか？")) return; d.close(); d.remove(); };
    const file = async (f) => { if (!f) return; if (f.size > 3e6) { er.hidden = false; er.textContent = "ファイルが大きすぎます（3MB まで）。中の画像を小さくしてください"; return; } ta.value = await f.text(); er.hidden = true; if (!q("[name=title]").value) q("[name=title]").value = f.name.replace(/\.\w+$/, ""); };
    d.addEventListener("cancel", (e) => { e.preventDefault(); close(); }); q("[data-x]").onclick = close;
    d.querySelectorAll("[data-k]").forEach((b) => { b.onclick = () => kind(b.dataset.k); });
    q("input[type=file]").onchange = (e) => file(e.target.files[0]);
    ta.addEventListener("dragover", (e) => e.preventDefault()); ta.addEventListener("drop", (e) => { const f = e.dataTransfer.files[0]; if (f) { e.preventDefault(); file(f); } });
    q("[data-ask]").onclick = async (e) => { const b = e.currentTarget; try { await navigator.clipboard.writeText(ASK); b.textContent = "コピーしました"; } catch { b.textContent = ASK; } };
    q("[data-try]").onclick = () => { const f = q("iframe"); f.hidden = false; f.srcdoc = /<head(\s[^>]*)?>/i.test(ta.value) ? ta.value.replace(/<head(\s[^>]*)?>/i, (m) => m + SHIM) : SHIM + ta.value; };
    q("form").addEventListener("submit", async (e) => {
      e.preventDefault(); const b = q("[type=submit]"); b.disabled = true; er.hidden = true;
      try { const r = await api("/api/mccall/intern/contents", { id: v.id || undefined, kind: v.kind, month: q("[name=month]").value, title: q("[name=title]").value, note: q("[name=note]").value, html: v.kind === "html" ? ta.value : "", url: q("[name=url]").value, open: q("[name=open]").checked });
        d.close(); d.remove(); month = r.month; cur = r.id; undo = null; loadCon(); }
      catch (x) { er.hidden = false; er.textContent = x.message; b.disabled = false; }
    });
    d.showModal(); (v.title ? ta : q("[name=title]")).focus();
  }

  // ───────── 全体 ─────────
  function shell() {
    box.className = "ip"; box.innerHTML = `<div class="ip-tabs" role="tablist" aria-label="インターン生"><button type="button" role="tab" data-iptab="prog">進捗</button><button type="button" role="tab" data-iptab="con">コンテンツ</button></div><div data-ipbody></div>`;
    box.addEventListener("click", onClick);
    box.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-ippick]")) { e.preventDefault(); e.target.click(); } });
    // ほかの画面から戻ってきたら、1分より古いときだけ読み直す（開きっぱなしの画面が古い数字のままにならないように。時計では回さない）
    document.addEventListener("visibilitychange", () => { if (!document.hidden && tab === "prog" && box.offsetParent && Date.now() - loadedAt > 60e3) loadProg(); });
  }
  function show(t) { tab = t; box.querySelectorAll("[data-iptab]").forEach((b) => b.setAttribute("aria-selected", b.dataset.iptab === t)); if (t === "prog") { drawProg(); loadProg(); } else { drawCon(); loadCon(); } }
  function move(n) {
    const f = dt(data.from); let d;
    if (per === "month") d = addMonth(data.from.slice(0, 7), n) + "-01"; else d = iso(new Date(f.getTime() + n * (per === "week" ? 7 : 1) * 864e5));
    at = d; pick = -1; loadProg();
  }
  async function onClick(e) {
    const b = e.target.closest("button,[data-ippick]"); if (!b) return; const s = b.dataset;
    if (s.iptab) return show(s.iptab);
    if (s.ipper) { per = s.ipper; at = ""; pick = -1; b.parentElement.querySelectorAll("button").forEach((x) => x.setAttribute("aria-selected", x === b)); return loadProg(); }
    if (s.ipmove) return move(+s.ipmove);
    if ("ipreload" in s) return loadProg();
    if (s.ipsort) { sort = s.ipsort; return drawProg(); }
    if ("ipback" in s) { pick = -1; return drawProg(); }
    if (s.ippick) { pick = +s.ippick === pick ? -1 : +s.ippick; return drawProg(); }
    if ("icreload" in s) return loadCon();
    if (s.icmove) { month = addMonth(con.month, +s.icmove); cur = 0; undo = null; return loadCon(); }
    if (s.icmonth) { month = s.icmonth; cur = 0; undo = null; return loadCon(); }
    if (s.icitem) { cur = +s.icitem; return drawCon(); }
    if ("icnew" in s) return editor();
    if (s.icedit) return editor(+s.icedit);
    if (s.iccopy) return editor(+s.iccopy, true);
    try {
      if (s.icdel) { const x = item(); if (!confirm(`「${x.title}」を消しますか？（消したあと、元に戻すこともできます）`)) return; await api(`/api/mccall/intern/contents/${x.id}/del`, {}); undo = { id: x.id, title: x.title }; cur = 0; return loadCon(); }
      if ("icundo" in s) { await api(`/api/mccall/intern/contents/${undo.id}/del`, { undo: true }); cur = undo.id; undo = null; return loadCon(); }
    } catch (x) { alert(x.message); loadCon(); }
  }
  window.mcIntern = { render(el) { if (!el) return; if (box !== el) { box = el; shell(); } show(tab); } };
})();
