// SHOBO の顧客リスト：MOCHICA を使っている会社の一覧（2026-11-30 福井さん「サイドバーに顧客リストを作成して、MOCHICA ユーザー企業を一覧で表示」）
//   中身はサーバー（/api/mochica/customers）が SF の取引先から作る。ここは探す・絞る・並べかえるだけ。
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ls = { get: (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  const S = { data: null, q: "", owner: ls.get("mcu_owner"), only: ["all", "active", "gone", "soon", "csv", "csvonly", "nocsv"].includes(ls.get("mcu_only")) ? ls.get("mcu_only") : "all", sort: ls.get("mcu_sort") || "name", dir: ls.get("mcu_dir") === "desc" ? -1 : 1, loading: false };

  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const today = () => ymd(new Date());
  const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
  const monthKey = (off) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + off); return ymd(d).slice(0, 7); };
  const jd = (s) => (s ? s.replace(/-/g, "/") : "");
  const yen = (n) => (n == null ? "" : `${Math.round(n).toLocaleString("ja-JP")}円`);

  async function view(refresh) {
    const box = $("mcCustBox"); if (!box || S.loading) return;
    if (S.data && !refresh) return draw();
    S.loading = true;
    if (!S.data) box.innerHTML = `<p class="mca-empty">SF から顧客を読んでいます…（はじめは少しかかります）</p>`;
    else { const b = $("mcuReload"); if (b) { b.disabled = true; b.textContent = "読んでいます…"; } }
    try {
      const r = await fetch(`/api/mochica/customers${refresh ? "?refresh=1" : ""}`, { credentials: "include" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `通信に失敗しました（${r.status}）`);
      S.data = j;
    } catch (e) {
      S.loading = false;
      if (!S.data) { box.innerHTML = `<p class="mca-empty">顧客を読めませんでした（${esc(e.message)}）。少し待ってから、もう一度「顧客リスト」を開いてください。</p>`; return; }
      alert("読み直せませんでした：" + e.message);
    }
    S.loading = false;
    draw();
  }

  // ── CSV の取り込み（2026-11-30 福井さん「顧客リストを CSV で読み取れるように」）
  //   読み方は MOCHICALL の「CSV から足す」（mccall.js）と同じ：UTF-8 で読めなければ Shift_JIS（Excel の既定）で読み直す。
  //   列の当て方はサーバー（server/mccust.js の csvMap）が決める。ここは表にして送るだけ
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
    try { return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^\uFEFF/, ""); }
    catch { try { return new TextDecoder("shift_jis").decode(buf); } catch { return new TextDecoder().decode(buf); } }
  }
  async function sendCsv(body) {
    const r = await fetch("/api/mochica/customers/csv", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `通信に失敗しました（${r.status}）`);
    return j;
  }
  async function importCsv(file) {
    const b = $("mcuCsv");
    try {
      if (!/\.(csv|tsv|txt)$/i.test(file.name)) throw new Error("CSV ファイル（.csv）を選んでください。Excel の場合は「名前を付けて保存」で CSV にしてください。");
      const table = parseCsv(await readCsvFile(file));
      if (table.length < 2) throw new Error("1行目に見出し、2行目から下に会社を入れた CSV を選んでください。");
      const prev = S.data && S.data.csv;
      if (!confirm(`「${file.name}」の ${table.length - 1}行を顧客リストに取り込みます。${prev ? `\nいまの CSV（${prev.file || "名前なし"}・${prev.n}行）と入れ替わります（前の CSV も記録には残ります）。` : ""}`)) return;
      if (b) { b.disabled = true; b.textContent = "取り込んでいます…"; }
      const j = await sendCsv({ file: file.name, head: table[0], rows: table.slice(1) });
      const cols = Object.entries({ name: "会社名", sfid: "SF の取引先ID", owner: "担当", industry: "業種", pref: "所在地", since: "取引開始", renew: "次の更新", status: "状態" })
        .filter(([k]) => j.cols && j.cols[k]).map(([k, l]) => `${l}＝${j.cols[k]}`).join("・");
      S.data = null; await view(false);
      alert(`${j.n}社を取り込みました。\n読んだ列：${cols}`);
    } catch (e) { alert("CSV を取り込めませんでした：" + e.message); }
    finally { const n = $("mcuCsv"); if (n) { n.disabled = false; n.textContent = "CSV を取り込む"; } }
  }
  async function stopCsv() {
    if (!confirm("取り込んだ CSV を顧客リストに使うのをやめます（CSV の記録は消えません。もう一度取り込めば戻ります）。")) return;
    try { await sendCsv({ off: true }); S.data = null; await view(false); } catch (e) { alert("やめられませんでした：" + e.message); }
  }

  // ── CS のかけ先に入れる（2026-12-01 福井さん「CS のかけ先に顧客リストを架けられるように」）
  //   顧客リストがまだ正確でないので、SF と CSV の両方にある会社・SF だけの会社・CSV だけの会社に分けて見せ、1社ずつ外せるようにする。
  //   SF の会社は今の有効ユーザーだけを出す（解約・更新切れは CS がかける先にしない）。入れ先は MOCHICALL のリスト「CS：顧客リスト」
  async function csApi(method, body) {
    const r = await fetch("/api/mccall/cs-cust", { method, credentials: "include", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (r.status === 403) throw new Error("CS のかけ先に入れられるのは MOCHICALL の管理者だけです");
    if (!r.ok) throw new Error(j.error || `通信に失敗しました（${r.status}）`);
    return j;
  }
  async function csDialog() {
    if (!S.data) return;
    let info;
    try { info = await csApi("GET"); } catch (e) { alert(e.message); return; }
    const rows = S.data.rows || [], hasCsv = !!S.data.csv;
    const haveId = new Set((info.haveIds || []).map((x) => String(x).slice(0, 15))), haveNm = new Set(info.haveNames || []);
    const isIn = (r) => (r.src === "csv" ? haveNm.has(r.name) : haveId.has(String(r.id).slice(0, 15)));
    const G = [
      { k: "both", label: "SF と CSV の両方にある", sub: "今の有効ユーザー", rows: rows.filter((r) => r.src !== "csv" && r.inCsv && r.active) },
      { k: "sf", label: hasCsv ? "SF だけにある（CSV に無い）" : "SF の会社", sub: "今の有効ユーザー", rows: rows.filter((r) => r.src !== "csv" && !r.inCsv && r.active) },
      { k: "csv", label: "CSV だけにある（SF に無い）", sub: "SF に取引先が無いので、活動は SF に残りません", rows: rows.filter((r) => r.src === "csv") },
    ].filter((g) => g.k === "sf" || hasCsv);
    // 最初は、まだ入れていない会社に全部チェック。外したい会社だけ外す
    const key = (r) => (r.src === "csv" ? "n:" + r.name : "i:" + r.id);
    const on = new Set(); for (const g of G) for (const r of g.rows) if (!isIn(r)) on.add(key(r));
    let q = "";
    const bg = document.createElement("div"); bg.className = "bl-sheet-bg";
    bg.innerHTML = `<div class="bl-sheet" role="dialog" aria-modal="true" aria-labelledby="mcuCsH"><button type="button" class="bl-x" aria-label="閉じる">×</button><div class="bl-sheet-in" id="mcuCsIn"></div></div>`;
    const close = () => bg.remove();
    bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
    bg.querySelector(".bl-x").addEventListener("click", close);
    document.body.appendChild(bg);
    const inner = bg.querySelector("#mcuCsIn");
    const tel = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/></svg>';
    const paint = () => {
      const qq = q.trim().toLowerCase();
      const n = G.reduce((a, g) => a + g.rows.filter((r) => on.has(key(r))).length, 0);
      const line = (r) => {
        const done = isIn(r);
        return `<label class="mcu-cs-row${done ? " done" : ""}"><input type="checkbox" data-k="${esc(key(r))}"${on.has(key(r)) ? " checked" : ""}${done ? ' title="入れ済み。選ぶと、電話が空のときだけ番号を足し直します"' : ""} />
          <b>${esc(r.name || "会社名なし")}</b>${done ? '<span class="mcu-tag ok">入れ済み</span>' : ""}
          <small>${esc([r.owner, r.industry, [r.pref, r.city].filter(Boolean).join(" ")].filter(Boolean).join("・"))}</small>
          ${r.phone ? `<span class="mcu-cs-tel" title="SF の取引先の電話">${tel}</span>` : '<span class="mcu-tag dim" title="SF の取引先に電話が無い会社。MOCHICALL に同じ会社のリードがあれば、その番号を使います">電話は探す</span>'}</label>`;
      };
      inner.innerHTML = `<h3 id="mcuCsH">CS のかけ先に入れる<small>リスト「${esc(info.listName)}」${info.list ? `・いま ${info.list.n.toLocaleString("ja-JP")}社` : "（はじめて作ります）"}</small></h3>
        <p class="mcu-note" style="margin:6px 0 10px">かける人：${info.cs && info.cs.length ? esc(info.cs.join("・")) : '<b style="color:#B4540A">MOCHICA の役割が CS の人がいません。設定 → メンバー管理で付けてから入れてください（入れたあとでリストのメンバーに足すこともできます）</b>'}<br>
          アポの入れ先：${info.apoTo && info.apoTo.length ? `${esc(info.apoTo.join("・"))}（カレンダーの空いているほう）` : '<b style="color:#B4540A">山田さん・山下さんがメンバー管理に見つかりません</b>'}。SF にリードは作らず、架電の記録は SF の取引先に活動として残します。<br>
          かけ始めるには、リスト管理でこのリストに CS 用のトークを入れてください（トークの無いリストは「かける」に出ません）。</p>
        <input class="mca-q" id="mcuCsQ" type="search" placeholder="会社・担当・業種で探す" value="${esc(q)}" autocomplete="off" style="width:100%;margin-bottom:10px" />
        ${G.map((g) => {
          const vis = g.rows.filter((r) => !qq || `${r.name} ${r.owner} ${r.industry} ${r.pref}`.toLowerCase().includes(qq));
          const sel = g.rows.filter((r) => on.has(key(r))).length;
          return `<section class="mcu-cs-g"><div class="mcu-cs-gh"><b>${esc(g.label)}</b><small>${esc(g.sub)}・${g.rows.length.toLocaleString("ja-JP")}社のうち ${sel.toLocaleString("ja-JP")}社を選択</small>
            <span><button type="button" class="mcu-link" data-all="${g.k}">すべて選ぶ</button>　<button type="button" class="mcu-link" data-none="${g.k}">すべて外す</button></span></div>
            <div class="mcu-cs-l">${vis.length ? vis.slice(0, 600).map(line).join("") + (vis.length > 600 ? `<p class="mcu-note">ほか ${(vis.length - 600).toLocaleString("ja-JP")}社（探すで絞ると出ます。選んだ状態はそのまま入ります）</p>` : "") : '<p class="mcu-note">ありません</p>'}</div></section>`;
        }).join("")}
        <div class="mcu-cs-foot"><button type="button" class="mcc-btn primary" id="mcuCsGo"${n ? "" : " disabled"}>選んだ ${n.toLocaleString("ja-JP")}社を入れる</button><button type="button" class="mcc-btn" id="mcuCsNo">やめる</button></div>`;
      const qi = inner.querySelector("#mcuCsQ");
      qi.addEventListener("input", () => { q = qi.value; const p = qi.selectionStart; paint(); const x = inner.querySelector("#mcuCsQ"); x.focus(); try { x.setSelectionRange(p, p); } catch {} });
      inner.querySelectorAll("input[data-k]").forEach((c) => c.addEventListener("change", () => { if (c.checked) on.add(c.dataset.k); else on.delete(c.dataset.k); paint(); }));
      const grp = (k) => G.find((g) => g.k === k).rows.filter((r) => !isIn(r));
      inner.querySelectorAll("[data-all]").forEach((b) => b.addEventListener("click", () => { grp(b.dataset.all).forEach((r) => on.add(key(r))); paint(); }));
      inner.querySelectorAll("[data-none]").forEach((b) => b.addEventListener("click", () => { grp(b.dataset.none).forEach((r) => on.delete(key(r))); paint(); }));
      inner.querySelector("#mcuCsNo").addEventListener("click", close);
      inner.querySelector("#mcuCsGo").addEventListener("click", go);
    };
    async function go() {
      const pick = G.flatMap((g) => g.rows).filter((r) => on.has(key(r)));
      if (!pick.length) return;
      if (!confirm(`${pick.length.toLocaleString("ja-JP")}社を、MOCHICALL のリスト「${info.listName}」に入れます。`)) return;
      const b = inner.querySelector("#mcuCsGo"); b.disabled = true; b.textContent = "入れています…";
      try {
        const j = await csApi("POST", { ids: pick.filter((r) => r.src !== "csv").map((r) => r.id), names: pick.filter((r) => r.src === "csv").map((r) => r.name) });
        close();
        alert([`${j.added.toLocaleString("ja-JP")}社を「${j.listName}」に入れました。`, j.have ? `入れ済みだった会社：${j.have}社` : "",
          j.banned ? `アプローチ禁止のため入れなかった会社：${j.banned}社（${(j.bannedEx || []).join("・")}${j.banned > (j.bannedEx || []).length ? " など" : ""}）` : "",
          j.notel ? `電話番号が見つからなかった会社：${j.notel}社（「かける」には出ません。SF の取引先に電話を入れてから、もう一度選んで入れると番号だけ足します）` : "",
          j.cs && j.cs.length ? `かける人：${j.cs.join("・")}` : "かける人がまだいません。リスト管理でメンバーを足してください。"].filter(Boolean).join("\n"));
      } catch (e) { alert("入れられませんでした：" + e.message); b.disabled = false; b.textContent = `選んだ ${pick.length.toLocaleString("ja-JP")}社を入れる`; }
    }
    paint();
  }

  // 次の更新日の状態：期限切れ（閉じていない）・今月・来月・それより先
  const renewState = (r, t) => (!r.renew ? "" : r.renew < t ? "over" : r.renew.slice(0, 7) === monthKey(0) ? "this" : r.renew.slice(0, 7) === monthKey(1) ? "next" : "later");
  // 今の有効ユーザーかどうか（サーバーが商談から決める）（2026-11-30 福井さん「過去利用ユーザー − 更新を過ぎた企業＝今のユーザー企業」）
  const STATE = { active: ["有効", "ok"], overdue: ["更新日を過ぎた", "over"], cancel: ["解約（キャンセル）", "over"], churn: ["解約（99：解約）", "over"], none: ["12か月以上受注・更新なし", "dim"], csv: ["CSV だけ（SF に無い）", "csv"] };
  // 状態の札に重ねる説明。有効はどちらの条件で有効になったかを出す（2026-12-02 福井さん「SF からの抽出条件を明確に」）
  const STATE_TIP = { renew: "有効：完了予定日が今日以降の、閉じていない更新の商談がある", won: "有効：12か月以内に受注（新規・更新・追加）がある",
    overdue: "更新の商談が完了予定日を過ぎても閉じていない（閉じ忘れのことが多い）。12か月以内の受注も無い",
    cancel: "最後の受注より後に MOCHICA（キャンセル）が確定し、閉じていない更新の商談も無い", churn: "最後の更新の商談が 99：解約で閉じた",
    none: "12か月以内の受注も、これからの更新の商談も無い", csv: "取り込んだ CSV にだけある会社" };
  const STATE_ORDER = { active: 0, overdue: 1, cancel: 2, churn: 3, none: 4, csv: 5 };
  const COLS = [
    ["name", "会社名"], ["state", "状態"], ["owner", "担当"], ["industry", "業種"], ["emp", "従業員"], ["pref", "所在地"], ["since", "取引開始"], ["renew", "次の更新"], ["won", "直近の受注"],
  ];

  function draw() {
    const box = $("mcCustBox"); if (!box || !S.data) return;
    const rowsAll = S.data.rows || [], t = today(), soon = addDays(60);
    const all = rowsAll.filter((r) => r.src !== "csv");   // SF の会社（今までのカードの数はこれで数える）
    const csv = S.data.csv;
    if (!csv && ["csv", "csvonly", "nocsv"].includes(S.only)) S.only = "all";
    const owners = [...new Set(rowsAll.map((r) => r.owner).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja"));
    if (S.owner && !owners.includes(S.owner)) S.owner = "";
    const cnt = { all: all.length, this: 0, next: 0, over: 0, active: 0, gone: {} };
    for (const r of all) { const s = renewState(r, t); if (cnt[s] != null) cnt[s]++; if (r.active) cnt.active++; else cnt.gone[r.state] = (cnt.gone[r.state] || 0) + 1; }
    const goneN = all.length - cnt.active;
    const q = S.q.trim().toLowerCase();
    // CSV だけの会社は「CSV」のカードを押したときだけ出す（今までの一覧と数を変えないように）
    const pick = { soon: (r) => r.renew && r.renew >= t && r.renew <= soon, active: (r) => r.active, gone: (r) => !r.active,
      csv: (r) => r.inCsv, csvonly: (r) => r.src === "csv", nocsv: (r) => r.active && !r.inCsv };
    const list = (S.only === "csv" || S.only === "csvonly" ? rowsAll : all).filter((r) => (!S.owner || r.owner === S.owner)
      && (S.only === "all" || (pick[S.only] ? pick[S.only](r) : true))
      && (!q || `${r.name} ${r.owner} ${r.industry} ${r.pref} ${r.city}`.toLowerCase().includes(q)));
    const k = S.sort, dir = S.dir;
    const val = (r) => (k === "state" ? STATE_ORDER[r.state] ?? 9 : r[k]);
    list.sort((a, b) => {
      const x = val(a), y = val(b);
      if (x == null || x === "") return y == null || y === "" ? 0 : 1;   // 空はいつも下に
      if (y == null || y === "") return -1;
      return (typeof x === "number" ? x - y : String(x).localeCompare(String(y), "ja")) * dir;
    });
    const sfLink = (r) => (S.data.sfBase ? `${S.data.sfBase}/lightning/r/Account/${encodeURIComponent(r.id)}/view` : "");
    const renewCell = (r) => {
      const s = renewState(r, t); if (!s) return `<span class="mcu-dim">—</span>`;
      const tag = s === "over" ? `<span class="mcu-tag over">期限切れ</span>` : s === "this" ? `<span class="mcu-tag this">今月</span>` : s === "next" ? `<span class="mcu-tag next">来月</span>` : "";
      return `${esc(jd(r.renew))}${tag}`;
    };
    const wonCell = (r) => (r.won ? `${esc(jd(r.won))}<small class="mcu-dim">${esc(r.wonType)}${r.wonAmt != null ? `・${esc(yen(r.wonAmt))}` : ""}</small>` : `<span class="mcu-dim">—</span>`);
    const ext = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></svg>';
    const row = (r) => {
      const u = sfLink(r);
      return `<tr>
        <td class="mcu-co">${csv && r.inCsv && r.src !== "csv" ? `<span class="mcu-tag csv" title="取り込んだ CSV にもある会社${r.csvRow && r.csvRow.status ? `（CSV の状態：${esc(r.csvRow.status)}）` : ""}">CSV</span>` : ""}${u ? `<a href="${esc(u)}" target="_blank" rel="noopener" title="SF の取引先を開く">${esc(r.name || "会社名なし")}${ext}</a>` : esc(r.name || "会社名なし")}${r.web ? `<a class="mcu-web" href="${esc(/^https?:\/\//i.test(r.web) ? r.web : "https://" + r.web)}" target="_blank" rel="noopener">${esc(r.web.replace(/^https?:\/\//i, "").replace(/\/$/, ""))}</a>` : ""}</td>
        <td class="mcu-st">${STATE[r.state] ? `<span class="mcu-tag ${STATE[r.state][1]}" title="${esc(STATE_TIP[r.state === "active" ? r.why : r.state] || "")}">${esc(STATE[r.state][0])}</span>` : '<span class="mcu-dim">—</span>'}</td>
        <td>${esc(r.owner) || '<span class="mcu-dim">—</span>'}</td>
        <td>${esc(r.industry) || '<span class="mcu-dim">—</span>'}</td>
        <td class="num">${r.emp != null ? `${esc(r.emp.toLocaleString("ja-JP"))}人` : '<span class="mcu-dim">—</span>'}</td>
        <td>${esc([r.pref, r.city].filter(Boolean).join(" ")) || '<span class="mcu-dim">—</span>'}</td>
        <td>${esc(jd(r.since)) || '<span class="mcu-dim">—</span>'}</td>
        <td class="mcu-renew">${renewCell(r)}</td>
        <td class="mcu-won">${wonCell(r)}</td></tr>`;
    };
    const card = (key, label, n, cls) => `<button type="button" class="mcu-card${cls ? " " + cls : ""}" data-only="${key}" aria-pressed="${S.only === key}"><small>${label}</small><b>${n.toLocaleString("ja-JP")}</b><span>社</span></button>`;
    const other = Object.entries(S.data.other || {});
    box.innerHTML = `<div class="mcu-cards">
        ${card("all", "過去利用ユーザー（全件）", cnt.all, "")}
        ${card("active", "今の有効ユーザー", cnt.active, "key")}
        <button type="button" class="mcu-card${goneN ? " warn" : ""}" data-only="gone" aria-pressed="${S.only === "gone"}"><small>解約・更新を過ぎた会社</small><b>${goneN.toLocaleString("ja-JP")}</b><span>社</span>
          <em>${["overdue", "cancel", "churn", "none"].filter((k) => cnt.gone[k]).map((k) => `${esc(STATE[k][0])} ${cnt.gone[k].toLocaleString("ja-JP")}`).join("・") || "なし"}</em></button>
        ${card("soon", "60日以内に更新", all.filter((r) => r.renew && r.renew >= t && r.renew <= soon).length, "")}
        ${csv ? `<button type="button" class="mcu-card" data-only="csv" aria-pressed="${S.only === "csv"}"><small>取り込んだ CSV の会社</small><b>${(csv.matched + csv.only).toLocaleString("ja-JP")}</b><span>社</span>
          <em>SF と一致 ${csv.matched.toLocaleString("ja-JP")}社（CSV は ${csv.n.toLocaleString("ja-JP")}行）</em></button>
        ${card("csvonly", "CSV にあって SF に無い", csv.only, csv.only ? "warn" : "")}
        ${card("nocsv", "有効なのに CSV に無い", all.filter((r) => r.active && !r.inCsv).length, "")}` : ""}
        <div class="mcu-card static"><small>更新の予定</small><span>今月</span><b>${cnt.this.toLocaleString("ja-JP")}</b><span>社</span><span class="sub">来月</span><b>${cnt.next.toLocaleString("ja-JP")}</b><span>社</span></div>
      </div>
      <div class="mca-bar">
        <input class="mca-q" id="mcuQ" type="search" placeholder="会社・担当・業種・所在地で探す" value="${esc(S.q)}" autocomplete="off" />
        <select class="mcc-sel" id="mcuOwner" aria-label="担当で絞る"><option value="">担当：全員</option>${owners.map((o) => `<option value="${esc(o)}"${o === S.owner ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>
        <span class="mca-empty" style="padding:0">${list.length.toLocaleString("ja-JP")}社を表示</span>
        <button type="button" class="mcc-btn primary" id="mcuCs" style="margin-left:auto;height:32px" title="顧客リストから会社を選んで、CS がかける MOCHICALL のリストに入れます（管理者だけ）">CS のかけ先に入れる</button>
        <button type="button" class="mcc-btn" id="mcuCsv" style="height:32px" title="手元の顧客の CSV（1行目が見出し・会社名の列が要ります）を取り込み、SF の一覧と突き合わせます">CSV を取り込む</button>
        <input type="file" id="mcuCsvFile" accept=".csv,.tsv,.txt,text/csv" hidden />
        <button type="button" class="mcc-btn" id="mcuReload" style="height:32px">SF から読み直す</button>
      </div>
      ${list.length ? `<div class="mcu-wrap"><table class="mcu-tbl"><thead><tr>${COLS.map(([c, l]) => `<th${c === "emp" ? ' class="num"' : ""}><button type="button" data-sort="${c}" aria-label="${l}で並べかえ">${l}${S.sort === c ? (S.dir > 0 ? " ▲" : " ▼") : ""}</button></th>`).join("")}</tr></thead>
        <tbody>${list.map(row).join("")}</tbody></table></div>`
        : `<p class="mca-empty">${all.length ? "条件に合う会社はありません。探す言葉や担当の絞り込みを変えてください。" : "SF に「ユーザー」の Mochica の取引先がありませんでした。"}</p>`}
      <p class="mcu-note">過去利用ユーザー＝SF の取引先（レコードタイプ Mochica）で、取引先の状態が「ユーザー」の会社（解約しても「ユーザー」のまま残ります）。<b>今の有効ユーザー</b>＝そのうち ①完了予定日が今日以降の、閉じていない更新の商談（リピート用）がある会社、または ②12か月以内に受注（新規・更新〔07：更新〕・追加）がある会社。ただし、最後の受注より後に MOCHICA（キャンセル）が確定し、閉じていない更新の商談も無い会社は除きます。完了予定日を過ぎても開いたままの更新の商談は閉じ忘れが多いので、有効かどうかには使いません。顧客リストの正解は取り込んだ CSV で、この決め方は CSV に合うように決めています。状態の札にマウスを乗せると、どの条件に当たったかが出ます。次の更新＝閉じていない更新の商談のうち、今日以降でいちばん近い完了予定日（今日以降が無ければ、過ぎたままのもの）、直近の受注＝新規・更新（07：更新）・追加の受注のうち3年以内でいちばん新しいもの。読んだ時刻：${esc(new Date(S.data.at).toLocaleString("ja-JP"))}${csv ? `<br>取り込んだ CSV：${esc(csv.file || "名前なし")}（${esc(new Date(csv.at).toLocaleString("ja-JP"))}・${esc(csv.by)}）。SF の取引先ID の列があればそれで、無ければ会社名（株式会社などを外して）で SF の会社と突き合わせます。 <button type="button" class="mcu-link" id="mcuCsvOff">CSV を使うのをやめる</button>` : ""}${(S.data.notes || []).map((n) => `<br>${esc(n)}`).join("")}${!all.length && other.length ? `<br>ほかの事業で「ユーザー」の取引先：${other.map(([k, n]) => `${esc(k)} ${n}社`).join("・")}` : ""}</p>`;
    const qi = $("mcuQ");
    qi.addEventListener("input", () => { S.q = qi.value; const pos = qi.selectionStart; draw(); const n = $("mcuQ"); n.focus(); try { n.setSelectionRange(pos, pos); } catch {} });
    $("mcuOwner").addEventListener("change", (e) => { S.owner = e.target.value; ls.set("mcu_owner", S.owner); draw(); });
    $("mcuReload").addEventListener("click", () => view(true));
    $("mcuCs").addEventListener("click", csDialog);
    const fi = $("mcuCsvFile");
    $("mcuCsv").addEventListener("click", () => fi.click());
    fi.addEventListener("change", () => { const f = fi.files && fi.files[0]; fi.value = ""; if (f) importCsv(f); });
    const off = $("mcuCsvOff"); if (off) off.addEventListener("click", stopCsv);
    box.querySelectorAll("[data-only]").forEach((b) => b.addEventListener("click", () => { S.only = S.only === b.dataset.only ? "all" : b.dataset.only; ls.set("mcu_only", S.only); draw(); }));
    box.querySelectorAll("[data-sort]").forEach((b) => b.addEventListener("click", () => {
      const c = b.dataset.sort;
      if (S.sort === c) S.dir = -S.dir; else { S.sort = c; S.dir = ["won", "since", "emp"].includes(c) ? -1 : 1; }   // 状態は有効が上   // 日付と人数は大きい・新しい順から
      ls.set("mcu_sort", S.sort); ls.set("mcu_dir", S.dir > 0 ? "asc" : "desc"); draw();
    }));
  }

  window.mcCustView = view;
})();
