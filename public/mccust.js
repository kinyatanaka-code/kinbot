// SHOBO の顧客リスト：MOCHICA を使っている会社の一覧（2026-11-30 福井さん「サイドバーに顧客リストを作成して、MOCHICA ユーザー企業を一覧で表示」）
//   中身はサーバー（/api/mochica/customers）が SF の取引先から作る。ここは探す・絞る・並べかえるだけ。
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ls = { get: (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  // CSV と SF の振り分けで使う絞り込み（b_…＝振り分け、lk_…＝CSV だけの会社を SF で探した結果）
  const CSV_ONLY = ["csv", "csvonly", "nocsv", "b_both", "b_csvgone", "b_gone", "lk_acct", "lk_lead", "lk_none", "lk_unknown"];
  const S = { data: null, q: "", owner: ls.get("mcu_owner"), only: ["all", "active", "gone", "soon", "removed", ...CSV_ONLY].includes(ls.get("mcu_only")) ? ls.get("mcu_only") : "all", sort: ls.get("mcu_sort") || "name", dir: ls.get("mcu_dir") === "desc" ? -1 : 1, loading: false, list: [] };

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
      // MOCHICA の管理画面の書き出しは見出しの行が無いことがあるので、1行でも受け取る（見分けはサーバー）
      if (!table.length) throw new Error("CSV が空でした。1行目に見出し、2行目から下に会社を入れた CSV を選んでください。");
      const prev = S.data && S.data.csv;
      if (!confirm(`「${file.name}」の ${table.length}行を顧客リストに取り込みます。${prev && prev.file ? `\nいまの CSV（${prev.file}・${prev.rawN ?? prev.n}行）と入れ替わります（前の CSV も記録には残ります）。` : ""}${prev && (prev.removed.length || prev.added.length) ? `\n手で外した ${prev.removed.length}社・手で足した ${prev.added.length}社は、取り込んだあともそのまま効きます。` : ""}`)) return;
      if (b) { b.disabled = true; b.textContent = "取り込んでいます…"; }
      const j = await sendCsv({ file: file.name, head: table[0], rows: table.slice(1) });
      const cols = Object.entries({ name: "会社名", sfid: "SF の取引先ID", mcid: "ログインID", account: "アカウント名", plan: "プラン", end: "有料終了月", owner: "担当", industry: "業種", pref: "所在地", since: "取引開始", renew: "次の更新", status: "状態" })
        .filter(([k]) => j.cols && j.cols[k]).map(([k, l]) => `${l}＝${j.cols[k]}`).join("・");
      S.data = null; S.only = "all"; ls.set("mcu_only", "all"); await view(false);
      alert([`${j.n}行を取り込みました${j.kind === "mochica" ? "（MOCHICA の管理画面の企業一覧として読みました）" : ""}。同じ会社のアカウントが2つ以上あるときは1社にまとめます。`,
        j.skipped ? `「有効」でないアカウント ${j.skipped}行は入れませんでした。` : "",
        j.removed || j.added ? `手で外した ${j.removed}社・手で足した ${j.added}社は、そのまま効いています。` : "",
        `読んだ列：${cols}`].filter(Boolean).join("\n"));
    } catch (e) { alert("CSV を取り込めませんでした：" + e.message); }
    finally { const n = $("mcuCsv"); if (n) { n.disabled = false; n.textContent = "CSV を取り込む"; } }
  }
  // CSV にだけある会社を SF の取引先・リードで探す（2026-11-30 福井さん「CSV にあるのに SF に無い…を振り分けて」）
  //   SF に取引先はあるが状態が「ユーザー」でない／リードのまま／SF にまったく無い、を分ける。押したときだけ動く
  async function lookupCsv() {
    const c = S.data && S.data.csv; if (!c) return;
    if (!confirm(`CSV にだけある ${c.only.toLocaleString("ja-JP")}社を、SF の取引先とリードから探します（1回に1000社まで・1〜2分かかります）。`)) return;
    const b = $("mcuLook"); if (b) { b.disabled = true; b.textContent = "SF で探しています…"; }
    try {
      const r = await fetch("/api/mochica/customers/csv/lookup", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: "{}" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `通信に失敗しました（${r.status}）`);
      S.data = null; await view(false);
      alert(`${j.n.toLocaleString("ja-JP")}社を SF で探しました。${j.more ? `\nまだ ${j.more.toLocaleString("ja-JP")}社が残っています。もう一度「SF で探す」を押すと続きを探します。` : ""}${j.failed ? `\nSF が答えなかったかたまりが ${j.failed}つありました（その会社は「未確認」のままです）。少し待ってからもう一度押してください。` : ""}`);
    } catch (e) { alert("SF で探せませんでした：" + e.message); }
    finally { const n = $("mcuLook"); if (n) { n.disabled = false; n.textContent = "SF で探す"; } }
  }

  // 表示している一覧を CSV で書き出す（振り分けのカードで絞ってから押すと、その振り分けだけの顧客リストになる）
  //   Excel で文字化けしないよう先頭に BOM を付ける。= + - @ で始まる値は式として動かないよう ' を前に付ける
  function exportCsv() {
    const list = S.list || []; if (!list.length) return alert("書き出す会社がありません。絞り込みを変えてください。");
    const q = (v) => { let s = String(v ?? ""); if (/^[=+\-@]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
    const lk = (r) => (r.src !== "csv" ? "" : !r.look ? "未確認" : LOOK[r.look.kind] ? [LOOK[r.look.kind], [r.look.rt, r.look.status].filter(Boolean).join("・")].filter(Boolean).join("：") : "");
    const head = ["振り分け", "会社名", "SF の状態", "SF で探した結果", "SF の取引先ID", "SF のリードID", "担当", "業種", "従業員", "都道府県", "市区町村", "取引開始", "次の更新", "直近の受注", "受注の種類", "受注金額", "CSV の会社名", "CSV の状態", "CSV の担当", "ログインID", "アカウント名", "プラン", "有料終了月", "手の直し"];
    const lines = [head.map(q).join(",")];
    for (const r of list) {
      const acctId = r.id || (r.look && r.look.kind === "acct" ? r.look.id : "");
      const leadId = r.look ? (r.look.kind === "lead" ? r.look.id : (r.look.lead && r.look.lead.id) || "") : "";
      const c = r.csvRow || {};
      lines.push([BUCKET[r.bucket] ? BUCKET[r.bucket][0] : "", r.name, STATE[r.state] ? STATE[r.state][0] : "", lk(r), acctId, leadId, r.owner, r.industry, r.emp ?? "", r.pref, r.city,
        r.since, r.renew, r.won, r.wonType, r.wonAmt ?? "", c.name || "", c.status || "", c.owner || "", c.mcid || "", c.account || "", c.plan || "", c.end || "",
        c.added ? "手で足した" : r.removed ? "手で外した" : ""].map(q).join(","));
    }
    const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `顧客リスト_${S.only === "all" ? "全件" : (FILTER_NAME[S.only] || S.only)}_${today()}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // ── 顧客リストに1社ずつ足す・外す・戻す（2026-12-10 福井さん「この CSV の企業が正しい顧客リスト。削除追加できるようにして」）
  //   直しは CSV とは別に残るので、CSV を取り込み直しても消えない
  async function editCust(body) {
    const r = await fetch("/api/mochica/customers/edit", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `通信に失敗しました（${r.status}）`);
    S.data = null; await view(false);
  }
  async function delCust(r) {
    if (!confirm(`「${r.name}」を顧客リストから外します。\n外した会社は「手で外した会社」のカードから戻せます。CSV を取り込み直しても外したままです。`)) return;
    try { await editCust({ op: "del", sfid: r.src === "csv" ? "" : r.id, name: r.name, names: [r.csvRow && r.csvRow.name].filter(Boolean) }); }
    catch (e) { alert("外せませんでした：" + e.message); }
  }
  async function addRow(r) {
    if (!confirm(`「${r.name}」を顧客リストに足します。`)) return;
    try { await editCust({ op: "add", sfid: r.id, name: r.name }); } catch (e) { alert("足せませんでした：" + e.message); }
  }
  async function undoEdit(id, name) {
    if (!confirm(`「${name}」を外したのを取り消して、顧客リストに戻します。`)) return;
    try { await editCust({ op: "undo", id }); } catch (e) { alert("戻せませんでした：" + e.message); }
  }
  // 一覧に無い会社（SF のユーザーでない会社・SF に無い会社）を名前で足す
  function addDialog() {
    const bg = document.createElement("div"); bg.className = "bl-sheet-bg";
    bg.innerHTML = `<div class="bl-sheet mcu-add" role="dialog" aria-modal="true" aria-labelledby="mcuAddH"><button type="button" class="bl-x" aria-label="閉じる">×</button><div class="bl-sheet-in">
      <h3 id="mcuAddH">顧客リストに会社を足す</h3>
      <p class="mcu-note" style="margin:6px 0 14px">SF で有効なのに顧客リストに無い会社は、表の「④ SF で有効なのに顧客リストに無い」から1社ずつ足せます。ここは、その中に無い会社を足すときに使います。</p>
      <label class="mcu-f"><span>会社名<b>必須</b></span><input id="mcuAddName" type="text" maxlength="120" placeholder="例：株式会社ネオキャリア" autocomplete="off" /></label>
      <label class="mcu-f"><span>SF の取引先ID か URL（分かれば）</span><input id="mcuAddSf" type="text" maxlength="200" placeholder="001… または SF の取引先の画面の URL" autocomplete="off" /></label>
      <p class="mcu-note" style="margin:0 0 14px">SF の取引先が分かると、担当・次の更新・直近の受注が SF から入ります。会社名だけのときは、株式会社などを外した名前で SF の会社と突き合わせます。</p>
      <div style="display:flex;gap:8px"><button type="button" class="mcc-btn primary" id="mcuAddGo">足す</button><button type="button" class="mcc-btn" id="mcuAddNo">やめる</button></div></div></div>`;
    const close = () => bg.remove();
    bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
    bg.querySelector(".bl-x").addEventListener("click", close);
    bg.querySelector("#mcuAddNo").addEventListener("click", close);
    document.body.appendChild(bg);
    const nm = bg.querySelector("#mcuAddName"), sf = bg.querySelector("#mcuAddSf"), go = bg.querySelector("#mcuAddGo");
    nm.focus();
    go.addEventListener("click", async () => {
      if (!nm.value.trim()) { alert("会社名を入れてください。"); nm.focus(); return; }
      go.disabled = true; go.textContent = "足しています…";
      try { await editCust({ op: "add", name: nm.value.trim(), sfid: sf.value.trim() }); close(); }
      catch (e) { alert("足せませんでした：" + e.message); go.disabled = false; go.textContent = "足す"; }
    });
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
  const STATE = { active: ["有効", "ok"], overdue: ["更新日を過ぎた", "over"], cancel: ["解約（キャンセル）", "over"], churn: ["解約（99：解約）", "over"], none: ["12か月以上受注・更新なし", "dim"], csv: ["SF のユーザーに無い", "csv"] };
  // 状態の札に重ねる説明。有効はどちらの条件で有効になったかを出す（2026-12-02 福井さん「SF からの抽出条件を明確に」）
  const STATE_TIP = { renew: "有効：完了予定日が今日以降の、閉じていない更新の商談がある", won: "有効：12か月以内に受注（新規・更新・追加）がある",
    overdue: "更新の商談が完了予定日を過ぎても閉じていない（閉じ忘れのことが多い）。12か月以内の受注も無い",
    cancel: "最後の受注より後に MOCHICA（キャンセル）が確定し、閉じていない更新の商談も無い", churn: "最後の更新の商談が 99：解約で閉じた",
    none: "12か月以内の受注も、これからの更新の商談も無い", csv: "取り込んだ CSV にだけある会社" };
  const STATE_ORDER = { active: 0, overdue: 1, cancel: 2, churn: 3, none: 4, csv: 5 };
  // CSV と SF の振り分け（サーバーの mergeCsv が決める）
  const BUCKET = { both: ["SF でも有効", "ok"], csvgone: ["SF では解約・更新切れ", "over"], csvonly: ["SF のユーザーに無い", "csv"],
    nocsv: ["SF で有効・顧客リストに無い", "over"], gone: ["SF で解約済み・顧客リストにも無い", "dim"] };
  const BUCKET_ORDER = { both: 0, csvgone: 1, csvonly: 2, nocsv: 3, gone: 4 };
  const LOOK = { acct: "SF に取引先あり（ユーザー以外）", lead: "SF にリードだけ", none: "SF に無い" };
  const FILTER_NAME = { active: "有効", gone: "解約・更新切れ", soon: "60日以内に更新", csv: "CSVの会社", csvonly: "CSVだけ", nocsv: "SFで有効・CSVに無い",
    b_both: "CSV・SFとも有効", b_csvgone: "CSVにあるがSFでは解約", b_gone: "SFで解約済み・CSVにも無い", lk_acct: "SFに取引先あり", lk_lead: "SFにリードだけ", lk_none: "SFに無い", lk_unknown: "未確認", removed: "手で外した会社" };
  const COLS = [
    ["name", "会社名"], ["state", "状態"], ["owner", "担当"], ["industry", "業種"], ["emp", "従業員"], ["pref", "所在地"], ["since", "取引開始"], ["renew", "次の更新"], ["won", "直近の受注"],
  ];

  function draw() {
    const box = $("mcCustBox"); if (!box || !S.data) return;
    const rowsAll = S.data.rows || [], t = today(), soon = addDays(60);
    const all = rowsAll.filter((r) => r.src !== "csv");   // SF の会社（CSV が無いときのカードの数はこれで数える）
    const csv = S.data.csv;
    // 顧客リスト（CSV＋手で足した会社−手で外した会社）があれば、それが一覧の中心（2026-12-10 福井さん「この CSV の企業が正しい顧客リスト」）。
    //   SF は担当・次の更新・直近の受注を足すのと、突き合わせにだけ使う
    const custMode = !!csv;
    const cust = custMode ? rowsAll.filter((r) => r.inCsv) : all;
    if (!csv && (CSV_ONLY.includes(S.only) || S.only === "removed")) S.only = "all";
    if (csv && (S.only === "active" || S.only === "gone")) S.only = "all";
    if (csv && csv.sfBase && CSV_ONLY.includes(S.only)) S.only = "all";   // 突き合わせのカードを出さないので、その絞り込みも外す
    const owners = [...new Set(rowsAll.map((r) => r.owner).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja"));
    if (S.owner && !owners.includes(S.owner)) S.owner = "";
    const cnt = { all: all.length, this: 0, next: 0, over: 0, active: 0, gone: {} };
    for (const r of all) { if (r.active) cnt.active++; else cnt.gone[r.state] = (cnt.gone[r.state] || 0) + 1; }
    for (const r of cust) { const s = renewState(r, t); if (cnt[s] != null) cnt[s]++; }   // 更新の予定は一覧の中心（顧客リスト）で数える
    const goneN = all.length - cnt.active;
    const q = S.q.trim().toLowerCase();
    const isSoon = (r) => r.renew && r.renew >= t && r.renew <= soon;
    const pick = { soon: (r) => (!custMode || r.inCsv) && isSoon(r), active: (r) => r.active, gone: (r) => !r.active,
      all: (r) => !custMode || r.inCsv, csv: (r) => r.inCsv, csvonly: (r) => r.src === "csv", nocsv: (r) => r.bucket === "nocsv",
      b_both: (r) => r.bucket === "both", b_csvgone: (r) => r.bucket === "csvgone", b_gone: (r) => r.bucket === "gone", removed: () => false };
    for (const lk of ["acct", "lead", "none", "unknown"]) pick["lk_" + lk] = (r) => r.src === "csv" && (r.look ? r.look.kind : "unknown") === lk;
    const list = (custMode ? rowsAll : all).filter((r) => (!S.owner || r.owner === S.owner)
      && (pick[S.only] ? pick[S.only](r) : true)
      && (!q || `${r.name} ${r.owner} ${r.industry} ${r.pref} ${r.city}`.toLowerCase().includes(q)));
    const k = S.sort, dir = S.dir;
    const val = (r) => (k === "state" ? STATE_ORDER[r.state] ?? 9 : k === "bucket" ? BUCKET_ORDER[r.bucket] ?? 9 : k === "plan" ? (r.csvRow && r.csvRow.end) || "" : r[k]);
    list.sort((a, b) => {
      const x = val(a), y = val(b);
      if (x == null || x === "") return y == null || y === "" ? 0 : 1;   // 空はいつも下に
      if (y == null || y === "") return -1;
      return (typeof x === "number" ? x - y : String(x).localeCompare(String(y), "ja")) * dir;
    });
    S.list = list;   // 書き出しは、いま表示している並び・絞り込みのまま
    const sfRec = (obj, id) => (S.data.sfBase && id ? `${S.data.sfBase}/lightning/r/${obj}/${encodeURIComponent(id)}/view` : "");
    const sfLink = (r) => sfRec("Account", r.id);
    // 振り分けの列。CSV だけの会社は、SF で探した結果（取引先あり・リードだけ・無し・未確認）を下に添え、見つかったものは SF で開ける
    const bucketCell = (r) => {
      const b = BUCKET[r.bucket]; if (!b) return '<span class="mcu-dim">—</span>';
      let sub = "";
      if (r.src === "csv") {
        const L = r.look;
        if (!L) sub = `<small class="mcu-dim">SF では未確認</small>`;
        else if (L.kind === "none") sub = `<small>${esc(LOOK.none)}</small>`;
        else {
          const u = sfRec(L.kind === "acct" ? "Account" : "Lead", L.id);
          const txt = [LOOK[L.kind], [L.rt, L.status && (L.kind === "acct" ? `状態 ${L.status}` : L.status)].filter(Boolean).join("・")].filter(Boolean).join("：");
          sub = `<small>${u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(txt)}</a>` : esc(txt)}${L.lead ? `<br><a href="${esc(sfRec("Lead", L.lead.id))}" target="_blank" rel="noopener">リードもあり</a>` : ""}</small>`;
        }
      }
      return `<span class="mcu-tag ${b[1]}">${esc(b[0])}</span>${sub}`;
    };
    // 契約の列は MOCHICA の書き出し（プラン・有料終了月）を取り込んだときだけ出す
    const hasPlan = custMode && cust.some((r) => r.csvRow && (r.csvRow.plan || r.csvRow.end));
    const cols = csv ? [["bucket", "振り分け"], ...COLS.slice(0, 2), ...(hasPlan ? [["plan", "契約（CSV）"]] : []), ...COLS.slice(2)] : COLS;
    const planCell = (r) => {
      const c = r.csvRow; if (!c || (!c.plan && !c.end)) return '<span class="mcu-dim">—</span>';
      return `${esc(c.plan || "")}${c.end ? `<small class="mcu-dim">〜${esc(c.end.replace("-", "/"))}${c.end < t.slice(0, 7) ? '<span class="mcu-tag over">終了</span>' : ""}</small>` : ""}`;
    };
    // 足す・外すのボタン（顧客リストにある会社は外す、無い会社は足す）
    const icDel = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/></svg>';
    const icAdd = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>';
    const S_IDX = new Map(list.map((r, i) => [r, i]));
    const actCell = (r) => (r.inCsv
      ? `<button type="button" class="mcu-act del" data-del="${S_IDX.get(r)}" title="顧客リストから外す（あとで戻せます）" aria-label="${esc(r.name)}を顧客リストから外す">${icDel}<span>外す</span></button>`
      : `<button type="button" class="mcu-act add" data-add="${S_IDX.get(r)}" title="顧客リストに足す" aria-label="${esc(r.name)}を顧客リストに足す">${icAdd}<span>足す</span></button>`);
    const renewCell = (r) => {
      const s = renewState(r, t); if (!s) return `<span class="mcu-dim">—</span>`;
      const tag = s === "over" ? `<span class="mcu-tag over">期限切れ</span>` : s === "this" ? `<span class="mcu-tag this">今月</span>` : s === "next" ? `<span class="mcu-tag next">来月</span>` : "";
      return `${esc(jd(r.renew))}${tag}`;
    };
    const wonCell = (r) => (r.won ? `${esc(jd(r.won))}<small class="mcu-dim">${esc(r.wonType)}${r.wonAmt != null ? `・${esc(yen(r.wonAmt))}` : ""}</small>` : `<span class="mcu-dim">—</span>`);
    const ext = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></svg>';
    const row = (r) => {
      const u = sfLink(r);
      return `<tr>${csv ? `<td class="mcu-bk">${bucketCell(r)}</td>` : ""}
        <td class="mcu-co">${r.removed ? '<span class="mcu-tag dim" style="margin:0 6px 0 0" title="顧客リストから手で外した会社">外した</span>' : ""}${r.csvRow && r.csvRow.added ? `<span class="mcu-tag ok" style="margin:0 6px 0 0" title="${esc(r.csvRow.added.by)} が手で足した会社">足した</span>` : ""}${u ? `<a href="${esc(u)}" target="_blank" rel="noopener" title="SF の取引先を開く">${esc(r.name || "会社名なし")}${ext}</a>` : esc(r.name || "会社名なし")}${r.web ? `<a class="mcu-web" href="${esc(/^https?:\/\//i.test(r.web) ? r.web : "https://" + r.web)}" target="_blank" rel="noopener">${esc(r.web.replace(/^https?:\/\//i, "").replace(/\/$/, ""))}</a>` : ""}</td>
        <td class="mcu-st">${STATE[r.state] ? `<span class="mcu-tag ${STATE[r.state][1]}" title="${esc(STATE_TIP[r.state === "active" ? r.why : r.state] || "")}">${esc(STATE[r.state][0])}</span>` : '<span class="mcu-dim">—</span>'}</td>
        ${hasPlan ? `<td class="mcu-plan">${planCell(r)}</td>` : ""}
        <td>${esc(r.owner) || '<span class="mcu-dim">—</span>'}</td>
        <td>${esc(r.industry) || '<span class="mcu-dim">—</span>'}</td>
        <td class="num">${r.emp != null ? `${esc(r.emp.toLocaleString("ja-JP"))}人` : '<span class="mcu-dim">—</span>'}</td>
        <td>${esc([r.pref, r.city].filter(Boolean).join(" ")) || '<span class="mcu-dim">—</span>'}</td>
        <td>${esc(jd(r.since)) || '<span class="mcu-dim">—</span>'}</td>
        <td class="mcu-renew">${renewCell(r)}</td>
        <td class="mcu-won">${wonCell(r)}</td>${custMode ? `<td class="mcu-actc">${actCell(r)}</td>` : ""}</tr>`;
    };
    const card = (key, label, n, cls) => `<button type="button" class="mcu-card${cls ? " " + cls : ""}" data-only="${key}" aria-pressed="${S.only === key}"><small>${label}</small><b>${n.toLocaleString("ja-JP")}</b><span>社</span></button>`;
    const other = Object.entries(S.data.other || {});
    // CSV と SF の振り分けのカード（2026-11-30 福井さん「CSV にあるのに SF に無い、SF にあるのに CSV に無いなどを振り分けて、精緻な顧客リストを」）
    //   数はサーバーが数えた全件（担当の絞り込みはかけない＝上のカードと同じ）
    const cardEm = (key, label, n, cls, em) => `<button type="button" class="mcu-card${cls ? " " + cls : ""}" data-only="${key}" aria-pressed="${S.only === key}"><small>${label}</small><b>${(n || 0).toLocaleString("ja-JP")}</b><span>社</span><em>${em}</em></button>`;
    const csvSection = (c) => {
      const B = c.buckets || {}, L = c.looks || {};
      const sub = (k, label) => `<button type="button" class="mcu-sub" data-only="lk_${k}" aria-pressed="${S.only === "lk_" + k}">${label} <b>${(L[k] || 0).toLocaleString("ja-JP")}</b></button>`;
      return `<div class="mcu-sec">
        <div class="mcu-sec-h"><b>顧客リストと SF の突き合わせ</b><span>カードを押すとその会社だけが表に出ます。④⑤の会社は表の右端の「足す」で顧客リストに入れられます。</span></div>
        <div class="mcu-cards">
          ${cardEm("b_both", "① 顧客リスト・SF とも有効", B.both, "key", "そろっている会社")}
          ${cardEm("b_csvgone", "② 顧客リストにあるが SF では解約・更新切れ", B.csvgone, B.csvgone ? "warn" : "", "SF の更新・受注の入力もれか、解約した会社")}
          <div class="mcu-card${B.csvonly ? " warn" : ""}" data-only="csvonly" role="button" tabindex="0" aria-pressed="${S.only === "csvonly"}"><small>③ 顧客リストにあって SF のユーザーに無い</small><b>${(B.csvonly || 0).toLocaleString("ja-JP")}</b><span>社</span>
            <em class="mcu-subs">${sub("acct", "取引先あり")}${sub("lead", "リードだけ")}${sub("none", "SF に無い")}${L.unknown ? sub("unknown", "未確認") : ""}
              ${B.csvonly ? `<button type="button" class="mcu-sub look" id="mcuLook" title="CSV にだけある会社を、SF の取引先（状態が「ユーザー」以外も）とリードから会社名で探します">SF で探す</button>` : ""}</em></div>
          ${cardEm("nocsv", "④ SF で有効なのに顧客リストに無い", B.nocsv, B.nocsv ? "warn" : "", "顧客なら「足す」。違えば SF の解約の入力もれ")}
          ${cardEm("b_gone", "⑤ SF で解約済み・顧客リストにも無い", B.gone, "", "両方とも顧客ではない（そろっている）")}
        </div></div>`;
    };
    // 顧客リストの上のカード：顧客の数・更新の予定・手で外した会社
    const custCards = (c) => `<div class="mcu-cards">
        ${cardEm("all", "顧客リスト", cust.length, "key", c.sfBase ? `SF で有効な ${(c.rawN || 0).toLocaleString("ja-JP")}社から${c.added.length ? `・手で足した ${c.added.length}社` : ""}` : `${c.file ?`${esc(c.file)} の ${(c.rawN || 0).toLocaleString("ja-JP")}行から` : "CSV なし"}${c.dup ? `（同じ会社の2行目以降 ${c.dup}行はまとめた）` : ""}${c.added.length ? `・手で足した ${c.added.length}社` : ""}`)}
        ${card("soon", "60日以内に更新", cust.filter(isSoon).length, "")}
        <div class="mcu-card static"><small>更新の予定（SF）</small><span>今月</span><b>${cnt.this.toLocaleString("ja-JP")}</b><span>社</span><span class="sub">来月</span><b>${cnt.next.toLocaleString("ja-JP")}</b><span>社</span></div>
        ${cardEm("removed", "手で外した会社", c.removed.length, "", c.removed.length ? "押すと一覧が出て、戻せます" : "表の右端の「外す」で外せます")}
      </div>`;
    // 手で外した会社の一覧（SF に無い会社もあるので、表とは別に出す）
    const removedBox = (c) => (c.removed.length ? `<div class="mcu-wrap"><table class="mcu-tbl" style="min-width:0"><thead><tr><th><button type="button" tabindex="-1">会社名</button></th><th><button type="button" tabindex="-1">外した人</button></th><th><button type="button" tabindex="-1">外した日時</button></th><th></th></tr></thead><tbody>
        ${c.removed.map((e) => `<tr><td class="mcu-co">${esc(e.name || "会社名なし")}</td><td>${esc(e.by)}</td><td>${esc(new Date(e.at).toLocaleString("ja-JP"))}</td>
          <td class="mcu-actc"><button type="button" class="mcu-act add" data-undo="${e.id}" data-name="${esc(e.name)}" title="外したのを取り消して、顧客リストに戻す">${icAdd}<span>戻す</span></button></td></tr>`).join("")}</tbody></table></div>`
      : '<p class="mca-empty">手で外した会社はありません。</p>');
    // CSV が無いとき（SF で有効な会社が元）は、SF との突き合わせ①〜⑤は同じものを比べるだけになるので出さない
    box.innerHTML = custMode ? custCards(csv) + (csv.sfBase ? "" : csvSection(csv)) + bar() + (S.only === "removed" ? removedBox(csv) : tableOrEmpty()) + note() : `<div class="mcu-cards">
        ${card("all", "過去利用ユーザー（全件）", cnt.all, "")}
        ${card("active", "今の有効ユーザー", cnt.active, "key")}
        <button type="button" class="mcu-card${goneN ? " warn" : ""}" data-only="gone" aria-pressed="${S.only === "gone"}"><small>解約・更新を過ぎた会社</small><b>${goneN.toLocaleString("ja-JP")}</b><span>社</span>
          <em>${["overdue", "cancel", "churn", "none"].filter((k) => cnt.gone[k]).map((k) => `${esc(STATE[k][0])} ${cnt.gone[k].toLocaleString("ja-JP")}`).join("・") || "なし"}</em></button>
        ${card("soon", "60日以内に更新", all.filter((r) => r.renew && r.renew >= t && r.renew <= soon).length, "")}
        <div class="mcu-card static"><small>更新の予定</small><span>今月</span><b>${cnt.this.toLocaleString("ja-JP")}</b><span>社</span><span class="sub">来月</span><b>${cnt.next.toLocaleString("ja-JP")}</b><span>社</span></div>
      </div>` + bar() + tableOrEmpty() + note();
    function bar() {
      return `<div class="mca-bar">
        <input class="mca-q" id="mcuQ" type="search" placeholder="会社・担当・業種・所在地で探す" value="${esc(S.q)}" autocomplete="off" />
        <select class="mcc-sel" id="mcuOwner" aria-label="担当で絞る"><option value="">担当：全員</option>${owners.map((o) => `<option value="${esc(o)}"${o === S.owner ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>
        <span class="mca-empty" style="padding:0">${S.only === "removed" && csv ? `${csv.removed.length.toLocaleString("ja-JP")}社を外しています` : `${list.length.toLocaleString("ja-JP")}社を表示`}</span>
        <button type="button" class="mcc-btn primary" id="mcuCs" style="margin-left:auto;height:32px" title="顧客リストから会社を選んで、CS がかける MOCHICALL のリストに入れます（管理者だけ）">CS のかけ先に入れる</button>
        <button type="button" class="mcc-btn" id="mcuAdd" style="height:32px" title="顧客リストに会社を1社足します">会社を足す</button>
        <button type="button" class="mcc-btn" id="mcuCsv" style="height:32px" title="MOCHICA の管理画面から書き出した企業一覧（見出しが無くても読めます）か、会社名の列がある CSV を取り込みます。手で足した・外した会社はそのまま効きます">CSV を取り込む</button>
        <input type="file" id="mcuCsvFile" accept=".csv,.tsv,.txt,text/csv" hidden />
        <button type="button" class="mcc-btn" id="mcuExport" style="height:32px" title="いま表に出ている会社（絞り込み・並びのまま）を CSV で書き出します">表示中を CSV で書き出す</button>
        <button type="button" class="mcc-btn" id="mcuReload" style="height:32px">SF から読み直す</button>
      </div>`;
    }
    function tableOrEmpty() {
      return list.length ? `<div class="mcu-wrap"><table class="mcu-tbl"><thead><tr>${cols.map(([c, l]) => `<th${c === "emp" ? ' class="num"' : ""}><button type="button" data-sort="${c}" aria-label="${l}で並べかえ">${l}${S.sort === c ? (S.dir > 0 ? " ▲" : " ▼") : ""}</button></th>`).join("")}${custMode ? "<th></th>" : ""}</tr></thead>
        <tbody>${list.map(row).join("")}</tbody></table></div>`
        : `<p class="mca-empty">${(custMode ? cust.length : all.length) ? "条件に合う会社はありません。探す言葉や担当の絞り込みを変えてください。" : custMode ? "顧客リストに会社がありません。「CSV を取り込む」か「会社を足す」で入れてください。" : "SF に「ユーザー」の Mochica の取引先がありませんでした。"}</p>`;
    }
    function note() {
      const sfRule = "SF の状態（有効など）＝SF の取引先（レコードタイプ Mochica・状態「ユーザー」）の商談から決めたもの。<b>有効</b>＝①完了予定日が今日以降の、閉じていない更新の商談（リピート用）がある、または ②12か月以内に受注（新規・更新〔07：更新〕・追加）がある会社。ただし、最後の受注より後に MOCHICA（キャンセル）が確定し、閉じていない更新の商談も無い会社は除きます。状態の札にマウスを乗せると、どの条件に当たったかが出ます。次の更新＝閉じていない更新の商談のうち、今日以降でいちばん近い完了予定日（今日以降が無ければ、過ぎたままのもの）、直近の受注＝新規・更新（07：更新）・追加の受注のうち3年以内でいちばん新しいもの。";
      const tail = `${(S.data.notes || []).map((n) => `<br>${esc(n)}`).join("")}${!all.length && other.length ? `<br>ほかの事業で「ユーザー」の取引先：${other.map(([k, n]) => `${esc(k)} ${n}社`).join("・")}` : ""}`;
      if (custMode && csv.sfBase) return `<p class="mcu-note"><b>顧客リスト</b>＝CSV を取り込んでいないので、SF で有効な会社に、手で足した会社を加え、手で外した会社を除いたもの。表の右端の「外す」で外せます（「手で外した会社」から戻せます）。手で足した・外した会社は、あとで CSV を取り込んでもそのまま効きます。顧客リストの正解は MOCHICA の利用企業一覧の CSV です。「CSV を取り込む」で取り込むと、その会社が顧客リストの元になります。
        ${sfRule}<br>SF を読んだ時刻：${esc(new Date(S.data.at).toLocaleString("ja-JP"))}${tail}</p>`;
      if (custMode) return `<p class="mcu-note"><b>顧客リスト</b>＝取り込んだ CSV（MOCHICA の利用企業一覧）の会社に、手で足した会社を加え、手で外した会社を除いたもの。同じ会社のアカウントが2つ以上あるときは1社にまとめます。手で足した・外した会社は、CSV を取り込み直してもそのまま効きます（「手で外した会社」から戻せます）。SF とは、SF の取引先ID があればそれで、無ければ会社名（株式会社などを外して）で突き合わせ、担当・業種・次の更新・直近の受注を SF から出します。
        ${sfRule} ③の「SF で探す」は、SF の取引先（状態・事業を問わず）とコンバートしていないリードを会社名で探し、株式会社などを外した名前が同じものだけを当たりにします${csv.lookAt ? `（探した時刻：${esc(new Date(csv.lookAt).toLocaleString("ja-JP"))}）` : ""}。
        <br>SF を読んだ時刻：${esc(new Date(S.data.at).toLocaleString("ja-JP"))}${csv.file ? `。取り込んだ CSV：${esc(csv.file)}（${esc(new Date(csv.at).toLocaleString("ja-JP"))}・${esc(csv.by)}） <button type="button" class="mcu-link" id="mcuCsvOff">CSV を使うのをやめる</button>` : ""}${tail}</p>`;
      return `<p class="mcu-note">過去利用ユーザー＝SF の取引先（レコードタイプ Mochica）で、取引先の状態が「ユーザー」の会社（解約しても「ユーザー」のまま残ります）。今の有効ユーザー＝そのうち SF で有効の会社。${sfRule}完了予定日を過ぎても開いたままの更新の商談は閉じ忘れが多いので、有効かどうかには使いません。顧客リストの正解は MOCHICA の利用企業一覧の CSV です。「CSV を取り込む」で取り込むと、その会社が顧客リストになります。読んだ時刻：${esc(new Date(S.data.at).toLocaleString("ja-JP"))}${tail}</p>`;
    }
    const qi = $("mcuQ");
    qi.addEventListener("input", () => { S.q = qi.value; const pos = qi.selectionStart; draw(); const n = $("mcuQ"); n.focus(); try { n.setSelectionRange(pos, pos); } catch {} });
    $("mcuOwner").addEventListener("change", (e) => { S.owner = e.target.value; ls.set("mcu_owner", S.owner); draw(); });
    $("mcuReload").addEventListener("click", () => view(true));
    $("mcuCs").addEventListener("click", csDialog);
    const fi = $("mcuCsvFile");
    $("mcuCsv").addEventListener("click", () => fi.click());
    fi.addEventListener("change", () => { const f = fi.files && fi.files[0]; fi.value = ""; if (f) importCsv(f); });
    const off = $("mcuCsvOff"); if (off) off.addEventListener("click", stopCsv);
    $("mcuExport").addEventListener("click", exportCsv);
    $("mcuAdd").addEventListener("click", addDialog);
    box.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => delCust(list[+b.dataset.del])));
    box.querySelectorAll("[data-add]").forEach((b) => b.addEventListener("click", () => addRow(list[+b.dataset.add])));
    box.querySelectorAll("[data-undo]").forEach((b) => b.addEventListener("click", () => undoEdit(+b.dataset.undo, b.dataset.name)));
    const lb = $("mcuLook"); if (lb) lb.addEventListener("click", (e) => { e.stopPropagation(); lookupCsv(); });
    // ③のカードは中に小さなボタン（取引先あり・リードだけ…）があるので、押したところのものだけを効かせる
    const pickOnly = (e, b) => { e.stopPropagation(); S.only = S.only === b.dataset.only ? "all" : b.dataset.only; ls.set("mcu_only", S.only); draw(); };
    box.querySelectorAll("[data-only]").forEach((b) => {
      b.addEventListener("click", (e) => pickOnly(e, b));
      if (b.tagName === "DIV") b.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pickOnly(e, b); } });
    });
    box.querySelectorAll("[data-sort]").forEach((b) => b.addEventListener("click", () => {
      const c = b.dataset.sort;
      if (S.sort === c) S.dir = -S.dir; else { S.sort = c; S.dir = ["won", "since", "emp"].includes(c) ? -1 : 1; }   // 状態は有効が上   // 日付と人数は大きい・新しい順から
      ls.set("mcu_sort", S.sort); ls.set("mcu_dir", S.dir > 0 ? "asc" : "desc"); draw();
    }));
  }

  window.mcCustView = view;
})();
