// リスト管理の「施策分析」タブ（2026-12-21 福井さん「今かけさせていないリスト・今かけさせているリストを整理して表示。
//   架電結果がこれまでと比べてどう数字が変わったかを見えるように」）。
//   取り込んだリストを「今かけさせている（だれかの今日の分に1社でも入っている）」「今かけさせていない」に分け、
//   リストごとのコール・接続率・接続→アポ率・コール→アポ率・お断り率を、同じ期間の「そのほかのリスト全部」と比べた差（ポイント）で出す。
//   数えるのはサーバー（server/mcmeasana.js・管理者だけ）。数え方は隣のリスト分析と同じ（同じ期間なら数がそろう）。
(function () {
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = (n) => Number(n || 0).toLocaleString();
  const pct = (r) => (r == null ? "-" : `${(r * 100).toFixed(1)}%`);
  const post = async (u, body) => { const r = await fetch(u, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
  const api = async (u) => { const r = await fetch(u, { credentials: "include" }); const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j.error || r.status); e.status = r.status; throw e; } return j; };
  const tm = (s) => { const d = new Date(s); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  const md = (s) => { const [, m, d] = String(s).split("-"); return `${Number(m)}/${Number(d)}`; };
  const RELOAD = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>';
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  // 期間（リスト分析と同じ区切り）。はじめは直近30日（今かけているリストの最近の手ごたえを見るため。90日だと前の配り方が混ざる）
  const PRESETS = [
    { k: "d7", label: "直近7日", r: (t) => [ymd(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 6)), ymd(t)] },
    { k: "d30", label: "直近30日", r: (t) => [ymd(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 29)), ymd(t)] },
    { k: "d90", label: "直近90日", r: (t) => [ymd(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 89)), ymd(t)] },
    { k: "tm", label: "今月", r: (t) => [ymd(new Date(t.getFullYear(), t.getMonth(), 1)), ymd(t)] },
    { k: "lm", label: "先月", r: (t) => [ymd(new Date(t.getFullYear(), t.getMonth() - 1, 1)), ymd(new Date(t.getFullYear(), t.getMonth(), 0))] },
  ];
  let per = { k: "d30" }, data = null;
  // 単位（2026-12-21 福井さん「グループ単位でも比べられるように」）：list＝取り込んだリスト／grp＝グループ（そのグループから配った会社）
  //   add＝追加・割り振りごと（2026-12-24 福井さん「追加 or 割り振ったリスト別のパフォーマンスを、グループごとに見れるように」）
  let unit = "list";
  try { const s = localStorage.getItem("kb_meas_unit"); if (s === "grp" || s === "add") unit = s; } catch {}
  let addG = "all"; const addOpen = new Set();   // 追加・割り振りごと：見るグループ（all＝全部）と、内訳を開いた行
  const U = () => (unit === "grp"
    ? { nm: "グループ", tx: "そのグループから配った会社（割り振り・push。取り消し・止めた分は除く）の、配った日以降の架電で数えます。そのほか＝このグループ以外の架電全部（1社が2つのグループに入ることがあります）" }
    : { nm: "リスト", tx: "リストは会社のいまの取り込んだリストで数えます。そのほか＝ほかのリスト全部" });
  try { const s = JSON.parse(localStorage.getItem("kb_meas_per") || "null"); if (s && (PRESETS.some((p) => p.k === s.k) || (s.k === "custom" && s.from && s.to))) per = s; } catch {}
  const range = () => { if (per.k === "custom") return [per.from, per.to]; return (PRESETS.find((p) => p.k === per.k) || PRESETS[1]).r(new Date()); };
  const setPer = (p, el) => { per = p; try { localStorage.setItem("kb_meas_per", JSON.stringify(per)); } catch {} data = null; load(el, false); };
  function perBar() {
    const [f, t] = range();
    return `<div class="la-per"><div class="la-chips" role="tablist" aria-label="期間">${PRESETS.map((p) => `<button type="button" role="tab" data-mper="${p.k}" class="${per.k === p.k ? "on" : ""}">${p.label}</button>`).join("")}</div>
      <span class="la-pd${per.k === "custom" ? " on" : ""}"><input type="date" data-mf value="${esc(f)}" max="${ymd(new Date())}" aria-label="開始日"><span>〜</span><input type="date" data-mt value="${esc(t)}" max="${ymd(new Date())}" aria-label="終了日"><button type="button" class="mt-btn ghost" data-mgo title="選んだ日付の期間で数えます（1年まで）">この期間で見る</button></span></div>`;
  }
  function bindPer(el) {
    el.querySelectorAll("[data-mper]").forEach((b) => b.addEventListener("click", () => setPer({ k: b.dataset.mper }, el)));
    const go = el.querySelector("[data-mgo]");
    if (go) go.onclick = () => { const f = el.querySelector("[data-mf]").value, t = el.querySelector("[data-mt]").value;
      if (!f || !t) return; setPer({ k: "custom", from: f <= t ? f : t, to: f <= t ? t : f }, el); };
  }
  // 比べる相手（2026-12-21 福井さん「前の期間とも比べられるようにして」）：other＝同じ期間のそのほか全部／prev＝このまとまりの前の期間（同じ日数）
  let cmp = "other";
  try { if (localStorage.getItem("kb_meas_cmp") === "prev") cmp = "prev"; } catch {}
  const CMP = (x) => (cmp === "prev" ? { r: x.prev.r, d: x.dp, few: x.few || x.prev.few, who: "前の期間" } : { r: x.other.r, d: x.d, few: x.few, who: unit === "add" ? "これ以外の架電全部" : unit === "grp" ? "このグループ以外の架電全部" : "そのほかのリスト全部" });
  const ptx = (d) => { const pt = d * 100; return `${pt > 0 ? "+" : pt < 0 ? "−" : "±"}${Math.abs(pt).toFixed(1)}pt`; };
  // 率の欄：このまとまりの率と、比べる相手との差（ポイント）。お断り率は下がるほうが良いので色を逆にする。
  //   本数が少ないもの（few。前の期間と比べるときは前の期間も）は率がぶれるので色を付けず「参考」にする
  const RATES = [
    { k: "conn", label: "接続率", tip: "担当者と話せた ÷ コール" },
    { k: "ca", label: "接続→アポ率", tip: "アポ ÷ 担当者と話せた" },
    { k: "apo", label: "コール→アポ率", tip: "アポ ÷ コール" },
    { k: "rej", label: "お断り率", tip: "お断り ÷ 担当者と話せた（低いほど良い）", low: true },
  ];
  function rateCell(x, R) {
    const v = x.r[R.k], c = CMP(x), d = c.d[R.k];
    if (v == null) return `<td class="ms-r"><b>-</b>${cmp === "prev" && c.r[R.k] != null ? `<small class="n">前 ${pct(c.r[R.k])}</small>` : ""}</td>`;
    let cls = "", tx = "";
    if (d != null) { const pt = d * 100, good = R.low ? pt < 0 : pt > 0; tx = ptx(d); cls = c.few || Math.abs(pt) < 0.05 ? "n" : good ? "up" : "dn"; }
    return `<td class="ms-r"><b>${pct(v)}</b>${tx ? `<small class="${cls}" title="${esc(c.who)} ${pct(c.r[R.k])} との差">${tx}</small>` : ""}</td>`;
  }
  // コール→アポ率の横棒：緑＝このまとまり、点線＝比べる相手。いちばん高い率を右端にそろえる
  function apoBar(x, max) {
    const w = (r) => (r == null || !max ? 0 : Math.min(100, (r / max) * 100));
    const c = CMP(x), a = x.r.apo, o = c.r.apo;
    return `<td class="ms-bar"><span class="tr"><i class="${c.few ? "n" : a != null && o != null && a >= o ? "up" : "dn"}" style="width:${w(a).toFixed(1)}%"></i>${o != null ? `<em style="left:${w(o).toFixed(1)}%"></em>` : ""}</span></td>`;
  }
  // 施策を動かす（2026-12-21 福井さん「特定のグループを今日かける企業に入れる」）：グループを今日の分に入れる・止める。
  //   入れる画面は全体像タブのグループのカードと同じもの（public/mcflow.js の mcFlow.push：下見 → 確定。上書き・かけ終わるまで毎朝）
  const TODAY = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17M12 13v5M9.5 15.5h5"/></svg>';
  const STOP = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><rect x="9" y="9" width="6" height="6" rx="1.5"/></svg>';
  const liveOf = (gid) => (data.pushes || []).find((p) => String(p.group) === String(gid)) || null;
  const acts = (gid) => { const lv = liveOf(gid);
    return `<td class="ms-act"><button type="button" class="ms-btn go" data-mpush="${gid}" title="${lv ? "いまの分を止めて、このグループの会社を全部、選んだ人の今日の分に上書きで入れ直します（入れる前に下見を出します）" : "このグループの会社を全部、選んだ人の今日の分に上書きで入れます（かけ終わるまで毎朝。入れる前に下見を出します）"}">${TODAY}${lv ? "入れ直す" : "今日に入れる"}</button>${lv ? `<button type="button" class="ms-btn stop" data-mstop="${lv.id}" data-mname="${esc(groupName(gid))}" title="今日の分の先頭に入れるのをやめます（配った会社の担当はそのまま）">${STOP}止める</button>` : ""}</td>`; };
  const groupName = (gid) => ((data.allGroups || []).find((g) => String(g.id) === String(gid)) || {}).name || `グループ ${gid}`;
  const HEAD = (first) => `<tr><th>${first}</th><th title="今日の分に入っている会社（まだ今日かけていない会社）">今日の分</th><th>コール</th>${RATES.map((R) => `<th title="${esc(R.tip)}。小さな数字は比べる相手との差">${R.label}</th>`).join("")}<th class="w" title="緑＝このまとまり／点線＝比べる相手">アポ率の比べ</th>${unit === "grp" ? '<th class="w">動かす</th>' : ""}</tr>`;
  function row(x, max) {
    const c = CMP(x);
    const sub = [x.n ? `配った会社 ${nf(x.n)}社` : "", x.who.length ? `かけている人 ${x.who.map(esc).join("・")}` : "", x.left ? `残り ${nf(x.left)}社` : "", x.leads ? `かけた会社 ${nf(x.leads)}社` : "", c.few && x.calls ? `${data.minCalls}本未満は参考${cmp === "prev" && x.prev.few ? "（前の期間も）" : ""}` : ""].filter(Boolean).join("・");
    return `<tr class="${x.few ? "few" : ""}"><th><span class="ms-nm" title="${esc(x.v)}">${esc(x.v)}</span>${sub ? `<small class="ms-sub">${sub}</small>` : ""}</th>
      <td>${x.today ? `${nf(x.today)}社${x.todayLeft ? `<small class="ms-tl">（残り ${nf(x.todayLeft)}）</small>` : ""}` : "-"}</td><td>${nf(x.calls)}${cmp === "prev" ? `<small class="n">前 ${nf(x.prev.calls)}</small>` : ""}</td>${RATES.map((R) => rateCell(x, R)).join("")}${apoBar(x, max)}${unit === "grp" ? acts(x.id) : ""}</tr>`;
  }
  function table(items, first, empty) {
    const max = Math.max(0, ...items.flatMap((x) => [x.r.apo, CMP(x).r.apo]).filter((v) => v != null));
    return `<div class="cs-tw"><table class="cs-tbl ms-tbl"><thead>${HEAD(first)}</thead><tbody>${items.map((x) => row(x, max)).join("") || `<tr><td colspan="10" class="e">${empty}</td></tr>`}</tbody></table></div>`;
  }
  // 上のカード：今かけさせている組とかけさせていない組をまとめて比べる（前の期間と比べるときは、その組の前の期間との差も）
  function sumCard(s, title, cls) {
    const dd = (k) => { if (cmp !== "prev" || !s.dp || s.dp[k] == null) return ""; const R = RATES.find((x) => x.k === k), pt = s.dp[k] * 100;
      return `<small class="${s.prev.few || Math.abs(pt) < 0.05 ? "n" : (R.low ? pt < 0 : pt > 0) ? "up" : "dn"}">${ptx(s.dp[k])}</small>`; };
    return `<div class="ms-sum ${cls}"><h5>${title}<small>${nf(s.n)}${unit === "grp" ? "個" : "本"}</small></h5>
      <div class="ms-sn"><span>コール<b>${nf(s.calls)}</b>${cmp === "prev" && s.prev ? `<small class="n">前 ${nf(s.prev.calls)}</small>` : ""}</span>${RATES.map((R) => `<span>${R.label}<b>${pct(s.r[R.k])}</b>${dd(R.k)}</span>`).join("")}</div></div>`;
  }
  // グループで見るとき、表に出ていないグループ（まだ配ったことがない）も今日の分に入れられるように、上に選ぶ欄を置く
  function pushBar() {
    const gs = data.allGroups || [];
    if (!gs.length) return "";
    return `<div class="ms-push"><b>${TODAY}施策を動かす</b><select data-mpick aria-label="今日の分に入れるグループ">${gs.map((g) => `<option value="${g.id}">${esc(g.name)}${liveOf(g.id) ? "（入れている）" : ""}</option>`).join("")}</select>
      <button type="button" class="ms-btn go" data-mpickgo>今日に入れる</button><small>選んだグループの会社を全部、選んだ人の今日の分に上書きで入れます（入れる前に下見。かけ終わるまで毎朝つづきます）</small></div>`;
  }
  // 追加・割り振りごと：グループを見出しの行にして、その下に「今日に入れた」「割り振った」1回ずつを新しい順に並べる。
  //   1回の行を押すと、渡した人ごと・元の取り込んだリストごとの内訳が開く
  const CARET = '<svg class="ms-ca" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
  function addNums(x, max) {
    const w = x.n ? Math.round((x.leads / x.n) * 100) : 0;
    return `<td>${nf(x.n)}社</td><td>${nf(x.leads)}社<small class="n">${w}%</small></td><td>${nf(x.calls)}${cmp === "prev" ? `<small class="n">前 ${nf(x.prev.calls)}</small>` : ""}</td><td class="ap">${nf(x.apo)}</td>${RATES.map((R) => rateCell(x, R)).join("")}${apoBar(x, max)}`;
  }
  function addParts(title, xs) {
    return `<div><h6>${title}</h6><table class="cs-tbl ms-pt"><thead><tr><th></th><th>配った</th><th>かけた</th><th>コール</th><th>アポ</th>${RATES.map((R) => `<th title="${esc(R.tip)}">${R.label}</th>`).join("")}</tr></thead><tbody>
      ${xs.map((p) => `<tr class="${p.few ? "few" : ""}"><th title="${esc(p.v)}"><span class="ms-nm">${esc(p.v)}</span></th><td>${nf(p.n)}</td><td>${nf(p.leads)}</td><td>${nf(p.calls)}</td><td class="ap">${nf(p.apo)}</td>${RATES.map((R) => `<td>${pct(p.r[R.k])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }
  function addView() {
    const all = data.adds || [], idOf = (g) => (g.id == null ? "none" : String(g.id));
    if (addG !== "all" && !all.some((g) => idOf(g) === addG)) addG = "all";
    const gs = addG === "all" ? all : all.filter((g) => idOf(g) === addG);
    const max = Math.max(0, ...gs.flatMap((g) => [g.sum, ...g.items]).flatMap((x) => [x.r.apo, CMP(x).r.apo]).filter((v) => v != null));
    const line = (x, inNone) => {
      const key = x.kind + x.eid, op = addOpen.has(key), to = x.byWho.map((p) => p.v);
      const nm = `${tm(x.at)} ${x.kind === "p" ? "今日に入れた" : "割り振り"}`;
      const sub = [inNone && x.label ? esc(x.label) : "", `渡した人 ${to.slice(0, 4).map(esc).join("・")}${to.length > 4 ? ` ほか${to.length - 4}人` : ""}`, x.by ? `入れた人 ${esc(x.by)}` : "", x.today ? `今日の分 ${nf(x.today)}社（残り ${nf(x.todayLeft)}）` : "", CMP(x).few && x.calls ? `${data.minCalls}本未満は参考` : ""].filter(Boolean).join("・");
      return `<tr class="ms-ev${x.few ? " few" : ""}${op ? " op" : ""}"><th><button type="button" class="ms-evb" data-mev="${key}" aria-expanded="${op}" title="押すと、渡した人ごと・元のリストごとの内訳を開きます">${CARET}${esc(nm)}${x.live ? '<i class="ms-live">入れている</i>' : ""}</button><small class="ms-sub">${sub}</small></th>${addNums(x, max)}</tr>
        <tr class="ms-evd" data-mevd="${key}"${op ? "" : " hidden"}><td colspan="10"><div class="ms-pts">${addParts("渡した人ごと", x.byWho)}${addParts("元の取り込んだリストごと", x.byList)}</div></td></tr>`;
    };
    const body = gs.map((g) => `<tr class="ms-gr"><th><span class="ms-nm" title="${esc(g.v)}">${esc(g.v)}</span><small class="ms-sub">${nf(g.items.length)}回${g.hidden ? `（ほかに、この期間に動きの無い${nf(g.hidden)}回）` : ""}${g.id == null ? "・社数はのべ" : ""}</small></th>${addNums(g.sum, max)}</tr>${g.items.map((x) => line(x, g.id == null)).join("")}`).join("");
    return `<div class="ms-push"><b>グループ</b><select data-maddg aria-label="見るグループ"><option value="all">すべてのグループ</option>${all.map((g) => `<option value="${idOf(g)}"${idOf(g) === addG ? " selected" : ""}>${esc(g.v)}（${nf(g.items.length)}回）</option>`).join("")}</select>
        <small>「今日に入れる」と「割り振り」を1回ずつの行にしています。入れた日時より後の架電だけを数え、同じグループで同じ会社を入れ直したときは、いちばん後に入れた回の数にします。取り消し・止めた分は除きます。朝の自動の補充は入りません。</small></div>
      <small class="cs-sub">小さな数字は、${cmp === "prev" ? "同じ行の前の期間" : "同じ期間の、これ以外の架電全部"}と比べた差（ポイント）。緑は良い・橙は悪い（お断り率は低いほど良い）。「かけた会社」の%は、配った会社のうちこの期間にかけた割合。</small>
      <div class="cs-tw"><table class="cs-tbl ms-tbl ms-add"><thead><tr><th>グループ／入れた回</th><th>配った会社</th><th>かけた会社</th><th>コール</th><th>アポ</th>${RATES.map((R) => `<th title="${esc(R.tip)}。小さな数字は比べる相手との差">${R.label}</th>`).join("")}<th class="w" title="緑＝この行／点線＝比べる相手">アポ率の比べ</th></tr></thead>
        <tbody>${body || '<tr><td colspan="10" class="e">この期間に、追加・割り振りした会社の動きはありません</td></tr>'}</tbody></table></div>`;
  }
  function draw(el) {
    const d0 = data, u = U(), d = unit === "grp" ? { ...d0, ...(d0.groups || { on: [], off: [], idle: [], onSum: { n: 0, r: {} }, offSum: { n: 0, r: {} } }) } : d0;
    const pv = d0.prev ? `前の期間（${md(d0.prev.from)}〜${md(d0.prev.to)}）` : "前の期間";
    el.innerHTML = `<div class="la ms">
      ${perBar()}
      <div class="la-head"><span class="mc-note">${esc(md(d.from))}〜${esc(md(d.to))}（${nf(d.days)}日）の MOCHICALL の記録・今日の分は ${esc(md(d.today))} 時点・${esc(tm(d.at))} に数えました${d.state === "refreshing" ? "（数え直しています）" : ""}</span><button type="button" class="mt-btn ghost" data-mrel title="いまの記録と今日の分で数え直します">${RELOAD}数え直す</button></div>
      <div class="ms-opts"><div class="la-chips" role="tablist" aria-label="単位"><button type="button" role="tab" data-munit="list" class="${unit === "list" ? "on" : ""}">リストで見る</button><button type="button" role="tab" data-munit="grp" class="${unit === "grp" ? "on" : ""}">グループで見る</button><button type="button" role="tab" data-munit="add" class="${unit === "add" ? "on" : ""}" title="今日に入れた・割り振った1回ごとの数字を、グループごとに並べます">追加・割り振りごと</button></div>
        <div class="la-chips" role="tablist" aria-label="比べる相手"><span class="ms-lb">比べる相手</span><button type="button" role="tab" data-mcmp="other" class="${cmp === "other" ? "on" : ""}">そのほかの施策</button><button type="button" role="tab" data-mcmp="prev" class="${cmp === "prev" ? "on" : ""}">${esc(pv)}</button></div></div>
      ${unit === "add" ? addView() : `${unit === "grp" ? pushBar() : ""}
      <div class="ms-sums">${sumCard(d.onSum, `今かけさせている${u.nm}`, "on")}${sumCard(d.offSum, `今かけさせていない${u.nm}`, "off")}</div>
      <small class="cs-sub">小さな数字は、${cmp === "prev" ? `同じ${u.nm}の${esc(pv)}` : "同じ期間の「そのほか」"}と比べた差（ポイント）。緑は良い・橙は悪い（お断り率は低いほど良い）。${u.tx}</small>
      <section><h4 class="cs-h">今かけさせている${u.nm}<small class="cs-sub">だれかの今日の分に1社でも入っている${u.nm}・今日の分の多い順</small></h4>
        ${table(d.on, u.nm, `今日の分に入っている${u.nm}はありません`)}</section>
      <section><h4 class="cs-h">今かけさせていない${u.nm}<small class="cs-sub">この期間にかけたが、今日の分には入っていない${u.nm}・コールの多い順</small></h4>
        ${table(d.off, u.nm, `この期間にかけて、いまは止めている${u.nm}はありません`)}</section>
      ${d.idle.length ? `<details class="ms-idle"><summary>この期間にかけていない${u.nm} ${nf(d.idle.length)}${unit === "grp" ? "個" : "本"}（前の期間にかけていた順・残りのある会社の多い順）</summary>
        <ul>${d.idle.map((x) => `<li><span title="${esc(x.v)}">${esc(x.v)}</span><b>${x.prev.calls ? `前の期間 ${nf(x.prev.calls)}本・` : ""}残り ${nf(x.left)}社</b>${unit === "grp" ? `<button type="button" class="ms-btn go" data-mpush="${x.id}">${TODAY}今日に入れる</button>` : ""}</li>`).join("")}</ul></details>` : ""}`}
    </div>`;
    el.querySelector("[data-mrel]").onclick = () => load(el, true);
    el.querySelectorAll("[data-munit]").forEach((b) => b.addEventListener("click", () => { unit = b.dataset.munit; try { localStorage.setItem("kb_meas_unit", unit); } catch {} draw(el); }));
    el.querySelectorAll("[data-mcmp]").forEach((b) => b.addEventListener("click", () => { cmp = b.dataset.mcmp; try { localStorage.setItem("kb_meas_cmp", cmp); } catch {} draw(el); }));
    const ag = el.querySelector("[data-maddg]");
    if (ag) ag.onchange = () => { addG = ag.value; draw(el); };
    el.querySelectorAll("[data-mev]").forEach((b) => b.addEventListener("click", () => { const k = b.dataset.mev, op = !addOpen.has(k); if (op) addOpen.add(k); else addOpen.delete(k);
      b.setAttribute("aria-expanded", String(op)); b.closest("tr").classList.toggle("op", op); el.querySelector(`[data-mevd="${k}"]`).hidden = !op; }));
    //   入れたあと・止めたあとは数え直す（今日の分の作り直しは裏で1人ずつ進むので、すぐには全部が出ないことがある）
    const after = () => { if (el.isConnected) load(el, true); };
    const push = (gid) => { if (!window.mcFlow || !window.mcFlow.push) { alert("入れる画面を読み込めませんでした。ページを読み直してください。"); return; } window.mcFlow.push(Number(gid), after); };
    el.querySelectorAll("[data-mpush]").forEach((b) => b.addEventListener("click", () => push(b.dataset.mpush)));
    const pg = el.querySelector("[data-mpickgo]");
    if (pg) pg.onclick = () => push(el.querySelector("[data-mpick]").value);
    el.querySelectorAll("[data-mstop]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(`グループ「${b.dataset.mname}」を今日の分の先頭に入れるのをやめますか？\n今日の分を作ってある人は、いつもの選び方で作り直します（もうかけた会社は残ります）。配った会社の担当はそのままです。`)) return;
      b.disabled = true;
      try { await post("/api/mccall/flow/push/stop", { id: Number(b.dataset.mstop) }); after(); }
      catch (er) { b.disabled = false; alert("止められませんでした：" + er.message); }
    }));
    bindPer(el);
  }
  // 期間を続けて切り替えたとき、前の期間の答えがあとから届いて上書きしないように、いちばん新しい頼みだけを描く
  let seq = 0;
  async function load(el, fresh) {
    const my = ++seq, [f, t] = range();
    const msg = (h) => { el.innerHTML = `<div class="la ms">${perBar()}${h}</div>`; bindPer(el); };
    if (!data || fresh) msg('<div class="mc-note">数えています…（はじめは数十秒かかることがあります）</div>');
    try {
      const q = `from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}`;
      let j = await api(`/api/mccall/measana?${q}${fresh ? "&fresh=1" : ""}`);
      if (j.state === "counting") j = await api(`/api/mccall/measana?${q}&wait=1`);   // まだ数えていないときは、数え終わるまで1回だけ待つ（何度も聞き直さない）
      if (!el.isConnected || my !== seq) return;
      if (j.state === "error" || !j.on) { msg(`<div class="mc-note">数えられませんでした：${esc(j.error || "もう一度開いてください")}</div>`); return; }
      data = j; draw(el);
    } catch (e) {
      if (my !== seq) return;
      if (e.status === 403) { el.innerHTML = '<div class="mc-note">施策分析は、メンバーの今日の分とリストごとの数字が並ぶので管理者だけが見られます。</div>'; return; }
      msg(e.status === 400 ? `<div class="mc-note">${esc(e.message)}</div>` : `<div class="mc-note">読み込めませんでした：${esc(e.message)}。ページを読み直してください。</div>`);
    }
  }
  window.mcMeasAna = { render: (el) => { if (data) draw(el); load(el, false); } };
})();
