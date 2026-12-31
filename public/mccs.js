// SHOBO の CS管理の画面（2026-12-10 福井さん「kinXs の機能で MOCHICA に使えるものはすべて持ってきたい」）
//   会社の一覧はサーバー（/api/mochica/cs/overview）が顧客リストから作る。ここは、見る・絞る・直すだけ。
//   読むのは開いたとき・「読み直す」を押したとき・会社の詳細を閉じたときだけ（決まった間隔では読まない＝開いたままでもサーバーに負担をかけない）。
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ls = { get: (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  const VIEWS = { home: "ホーム", list: "顧客一覧", phase: "フェーズ別", deliver: "納品管理", renew: "更新管理", call: "架電", users: "ユーザー", voice: "要望・問い合わせ", import: "管理シートの取り込み", plan: "年間施策", hand: "営業からの引き継ぎ" };
  const STATE = { active: ["契約中", "ok"], cancel: ["キャンセル", "bad"], churn: ["解約", "bad"], overdue: ["更新日を過ぎた", "warn"], none: ["動きなし", "grey"], csv: ["CSV のみ", "grey"] };
  const NONE = "__none";
  const S = { data: null, by: new Map(), me: { name: "", admin: false }, view: "home", tasks: null, voices: null, loading: false,
    q: "", live: ls.get("mccs_live") !== "0", owner: "", phase: "", sort: ls.get("mccs_sort") || "name", shown: 200,
    mine: false, phOwner: "", phEdit: false, vStatus: "open", vKind: "", vq: "", imp: null, d: null,
    rnOwner: "", rnView: ls.get("mccs_rnview") || "tbl", rnFy: 0, rnMon: "", rnK: "", rnJ: "", rnSt: "", rnQ: "", rnSort: "end", rnDir: 1, rnImp: null, users: null, uq: "",
    // 納品管理：dl＝SF から読んだ受注・dlFy＝見る期・dlMon＝見る月（空＝期のすべて）
    dl: null, dlFy: 0, dlMon: "", dlQ: "",
    // 架電：cSel・cCy＝開いている会社と更新月・cList＝更新管理で押したときの並び（次の会社へ）・cd＝その会社の中身・cf＝記録の途中（結果・相手）
    cSel: "", cCy: "", cList: [], cd: null, cf: { result: "", contact: null } };

  const ymdOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const today = () => ymdOf(new Date());
  const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return ymdOf(d); };
  const monthKey = (off) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + off); return ymdOf(d).slice(0, 7); };
  const md = (s) => (s ? `${+s.slice(5, 7)}/${+s.slice(8, 10)}` : "");
  const jd = (s) => (s ? String(s).slice(0, 10).replace(/-/g, "/") : "");
  const dt = (s) => { if (!s) return ""; const d = new Date(s); return Number.isNaN(+d) ? "" : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const rank = (r) => (r ? `<span class="rk rk-${esc(r)}">${esc(r)}</span>` : "");
  const dueChip = (d) => (!d ? "" : `<span class="chip ${d < today() ? "bad" : d <= addDays(7) ? "warn" : ""}">${md(d)}${d < today() ? " 期限切れ" : ""}</span>`);
  const stateChip = (r) => { const s = STATE[r.state] || ["", "grey"]; return s[0] && r.state !== "active" ? `<span class="chip ${s[1]}">${s[0]}</span>` : ""; };
  const nameOf = (aid) => (S.by.get(aid) || {}).name || "（一覧に無い会社）";
  const liveRows = () => S.data.rows.filter((r) => r.live);

  let toastT = 0;
  function toast(msg, bad) {
    const el = $("csToast"); el.textContent = msg; el.className = "toast" + (bad ? " bad" : ""); el.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, bad ? 6000 : 2600);
  }
  async function api(method, url, body) {
    const r = await fetch(url, { method, credentials: "include", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { location.href = "/login.html"; throw new Error("ログインしてください"); }
    if (!r.ok) throw new Error(j.error || `通信に失敗しました（${r.status}）`);
    return j;
  }
  // 顧客リストの CSV が無いと、CS管理のどの画面にも会社が出ない（顧客リストは CSV の企業だけ）。
  //   空の画面だけ見せると理由が分からないので、どの画面でもいちばん上に理由と直し方を出す（2026-12-14 福井さん「本番で確認できない」）
  //   2026-12-14（夜）福井さん「CSV は必須にしなくていい」：CSV が無いときは SF で有効な会社を出す。止めずに、何が足りないかだけ知らせる
  function csvAlert(o) {
    const c = o.csv || {}; if (!(c.noCsv || o.noCsv)) return "";
    const pv = c.prev;
    return `<div class="cs-alert" role="status"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.2"/></svg>
      <div><b>顧客リストの CSV が入っていないので、SF で有効な会社を出しています</b>
        <p>MOCHICA の利用企業一覧（管理画面から書き出した CSV）を入れると、ID・プラン・有料終了月・アカウントが出て、更新管理の更新月も有料終了月になります（いまは SF の更新の商談の完了予定日の前の月）。</p>
        <div class="bar">${pv ? `<button type="button" class="btn pri" data-act="csv-restore">前に取り込んだ CSV に戻す（${esc(pv.file || "名前なし")}・${Number(pv.n).toLocaleString("ja-JP")}行・${esc(dt(pv.at))}）</button>` : ""}
          <label class="btn${pv ? "" : " pri"}">${pv ? "新しい CSV を取り込む" : "CSV を取り込む"}<input type="file" id="csCsvFile" accept=".csv,.tsv,.txt,text/csv" hidden /></label></div></div></div>`;
  }
  async function csvRestore(btn) {
    await busy(btn, async () => {
      const j = await api("POST", "/api/mochica/customers/csv", { restore: true });
      toast(`CSV を戻しました（${j.file || "名前なし"}・${j.n}行）`); await load(true);
    });
  }
  async function csvPick(file) {
    if (!file) return;
    try {
      if (!/\.(csv|tsv|txt)$/i.test(file.name)) throw new Error("CSV ファイル（.csv）を選んでください。Excel の場合は「名前を付けて保存」で CSV にしてください。");
      if (file.size > 15 * 1024 * 1024) throw new Error("ファイルが大きすぎます（15MB まで）。");
      const table = parseCsv(await readCsvFile(file));
      if (!table.length) throw new Error("CSV が空でした。MOCHICA の管理画面から書き出した企業一覧を選んでください。");
      if (!confirm(`「${file.name}」の ${table.length}行を顧客リストに取り込みます。`)) return;
      toast("取り込んでいます…");
      const j = await api("POST", "/api/mochica/customers/csv", { file: file.name, head: table[0], rows: table.slice(1) });
      toast(`${j.n}行を取り込みました${j.kind === "mochica" ? "（MOCHICA の企業一覧として読みました）" : ""}${j.skipped ? `。有効でないアカウント ${j.skipped}行は入れていません` : ""}${j.cols && !j.cols.end ? "。有料終了月の列が見つからなかったので、更新管理には出ません" : ""}`);
      await load(true);
    } catch (e) { toast("CSV を取り込めませんでした：" + e.message, true); }
  }
  // 押してから終わるまで、同じボタンを二度押せないようにする
  async function busy(btn, fn) {
    if (btn) btn.disabled = true;
    try { return await fn(); } catch (e) { toast(e.message, true); return null; } finally { if (btn && btn.isConnected) btn.disabled = false; }
  }

  // ---------- 読む ----------
  async function load(silent) {
    if (S.loading) return; S.loading = true;
    if (!silent && window.McCsPlus) window.McCsPlus.stale();   // 「読み直す」を押したら、年間施策・引き継ぎも次に開いたとき読み直す
    try {
      const [o, t, me] = await Promise.all([api("GET", "/api/mochica/cs/overview"), api("GET", "/api/mochica/cs/tasks"), S.me.name ? S.me : api("GET", "/api/mochica/cs/me")]);
      S.data = o; S.by = new Map(o.rows.map((r) => [r.aid, r])); S.rnBy = new Map([...o.rows, ...(o.rnExtra || [])].filter((r) => r.end).map((r) => [r.aid + "|" + r.end, r])); S.tasks = t.items || []; S.me = me; S.voices = null; S.users = null;
      $("csWho").textContent = me.name ? me.name + (me.admin ? "（管理者）" : "") : "";
      $("csAt").textContent = o.at ? `読んだ時刻 ${dt(o.at)}` : "";
      $("csNotes").innerHTML = csvAlert(o) + (o.notes || []).map((n) => `<p class="note">${esc(n)}</p>`).join("");
      const nv = o.rows.reduce((a, r) => a + (r.live ? r.voices : 0), 0); const nav = $("csNavVoice"); nav.hidden = !nv; nav.textContent = nv;
    } catch (e) {
      if (!S.data) $("csView").innerHTML = `<p class="empty">顧客を読めませんでした（${esc(e.message)}）。少し待ってから「読み直す」を押してください。</p>`;
      else if (!silent) toast("読み直せませんでした：" + e.message, true);
      S.loading = false; return;
    }
    S.loading = false; draw();
  }
  function go(v) {
    S.view = VIEWS[v] ? v : "renew";
    // 架電画面は更新管理から開くので、サイドバーは更新管理を選んだままにする
    document.querySelectorAll(".cs-nav").forEach((a) => a.classList.toggle("on", a.dataset.v === (S.view === "call" ? "renew" : S.view)));
    $("csTitle").textContent = VIEWS[S.view];
    if (location.hash.slice(1) !== S.view) history.replaceState(null, "", "#" + S.view);
    draw();
  }
  function draw() {
    if (!S.data) return;
    ({ home: drawHome, list: drawList, phase: drawPhase, deliver: drawDeliver, renew: drawRenew, call: drawCall, users: drawUsers, voice: drawVoice, import: drawImport, plan: drawPlus, hand: drawPlus })[S.view]();
  }
  // 年間施策・営業からの引き継ぎ・採用状況タブ・営業に入力を頼む（2027-01-01 福井さん）。画面の中身は mccsplus.js。ここは、いまの状態と道具を渡すだけ
  const pxCtx = () => ({ S, toast, view: $("csView"), redraw: draw });
  function drawPlus() {
    if (!window.McCsPlus) { $("csView").innerHTML = `<p class="empty">この画面の部品を読めませんでした。ページを読み込み直してください。</p>`; return; }
    window.McCsPlus[S.view](pxCtx());
  }

  // ---------- ホーム ----------
  // SF に入っていない項目（営業に入力を頼むもの）。CS が決める担当・フェーズは別に数える
  const MISS_SF = [["renew", "次の更新"], ["industry", "業種"], ["emp", "従業員数"], ["phone", "電話"]];
  const missOf = (r) => (r.id ? MISS_SF.filter(([k]) => r[k] == null || r[k] === "").map(([, l]) => l) : ["SF に取引先が無い"]);
  function drawHome() {
    const rows = liveRows(), t = today(), wk = addDays(7), m0 = monthKey(0);
    const acts = rows.filter((r) => r.due && r.due <= wk).sort((a, b) => a.due.localeCompare(b.due));
    const miss = rows.map((r) => ({ r, m: missOf(r) })).filter((x) => x.m.length).sort((a, b) => b.m.length - a.m.length);
    const tasks = (S.tasks || []).filter((x) => !S.mine || x.assignee === S.me.name);
    const noOwner = rows.filter((r) => !r.owner).length, noPhase = rows.filter((r) => !r.phase).length;
    // 更新月はシートと同じ「有料の最後の月」（r.end）で数える。SF の完了予定日（r.renew）は計上月なので、その月で数えると1か月ずれる
    const months = [0, 1, 2].map((i) => monthKey(i)).map((mk) => ({ mk, list: rows.filter((r) => r.end === mk).sort((a, b) => (a.renew || "").localeCompare(b.renew || "")) }));
    const kpi = (label, n, unit, act) => `<button type="button" class="kpi" data-act="${act}"><span>${label}</span><b>${n.toLocaleString("ja-JP")}<small>${unit}</small></b></button>`;
    $("csView").innerHTML = `
      <div class="kpis">
        ${kpi("契約中の会社", rows.length, "社", "kpi-list")}
        ${kpi("今月の更新", rows.filter((r) => r.end === m0).length, "社", "kpi-renew")}
        ${kpi("要アクション（7日以内）", acts.length, "件", "kpi-due")}
        ${kpi("終わっていないタスク", (S.tasks || []).length, "件", "kpi-none")}
        ${kpi("情報不足の会社", miss.length, "社", "kpi-none")}
      </div>
      ${noOwner || noPhase ? `<p class="note grey">担当が決まっていない会社が <button type="button" class="lk" data-act="f-noowner">${noOwner} 社</button>、フェーズが未設定の会社が <button type="button" class="lk" data-act="f-nophase">${noPhase} 社</button> あります。顧客一覧で会社を開いて決めるか、「管理シートの取り込み」でまとめて入れられます。</p>` : ""}
      <div class="g2">
        <section class="card"><div class="card-t">要アクション<small>期限が7日以内・過ぎたもの</small></div>
          ${acts.length ? acts.slice(0, 12).map((r) => `<div class="row"><span class="g"><button type="button" class="lk" data-act="open" data-aid="${esc(r.aid)}">${esc(r.name)}</button> <small>${esc(r.next || "（中身なし）")}</small></span>${r.owner ? `<small>${esc(r.owner)}</small>` : ""}${dueChip(r.due)}</div>`).join("") + (acts.length > 12 ? `<small>ほか ${acts.length - 12} 件</small>` : "")
            : `<p class="empty">期限の近い次回アクションはありません。会社を開いて「次回アクション」と「期限」を入れると、ここに並びます。</p>`}</section>
        <section class="card"><div class="card-t">これからの更新<small>SF のリピート用の商談から</small></div>
          ${months.map((m) => `<div class="row"><b style="width:46px">${+m.mk.slice(5)}月</b><span class="g">${m.list.length ? m.list.slice(0, 6).map((r) => `<button type="button" class="lk" data-act="open" data-aid="${esc(r.aid)}" style="font-weight:400;margin-right:8px">${rank(r.rank)} ${esc(r.name)}</button>`).join("") + (m.list.length > 6 ? `<small>ほか ${m.list.length - 6} 社</small>` : "") : "<small>なし</small>"}</span><span class="chip">${m.list.length}社</span></div>`).join("")}</section>
        <section class="card"><div class="card-t">タスク<small>終わっていないもの</small><span class="sp seg"><button type="button" class="${S.mine ? "" : "on"}" data-act="mine" data-v="0">全員</button><button type="button" class="${S.mine ? "on" : ""}" data-act="mine" data-v="1">自分</button></span></div>
          ${tasks.length ? tasks.slice(0, 15).map((x) => `<div class="row"><button type="button" class="chk" data-act="task-done" data-id="${x.id}" title="完了にする" aria-label="完了にする"></button><span class="g">${esc(x.title)} <button type="button" class="lk" data-act="open" data-aid="${esc(x.aid)}" style="font-weight:400"><small>${esc(nameOf(x.aid))}</small></button></span><small>${esc(x.assignee)}</small>${dueChip(x.due)}</div>`).join("") + (tasks.length > 15 ? `<small>ほか ${tasks.length - 15} 件</small>` : "")
            : `<p class="empty">終わっていないタスクはありません。会社を開いて「タスク」から足せます。</p>`}</section>
        <section class="card"><div class="card-t">情報不足の会社<small>SF に入っていない項目</small></div>
          ${miss.length ? miss.slice(0, 12).map((x) => `<div class="row"><span class="g"><button type="button" class="lk" data-act="open" data-aid="${esc(x.r.aid)}">${esc(x.r.name)}</button></span>${x.m.map((l) => `<span class="chip warn">${esc(l)}</span>`).join("")}${x.r.id && S.data.sfBase ? `<a class="btn sm" href="${esc(S.data.sfBase)}/${esc(x.r.id)}" target="_blank" rel="noopener">SF を開く</a>` : ""}${x.r.id && window.McCsPlus ? window.McCsPlus.askHome(pxCtx(), x.r.aid) : ""}</div>`).join("") + (miss.length > 12 ? `<small>ほか ${miss.length - 12} 社（${t} 時点）</small>` : "")
            : `<p class="empty">SF の項目はそろっています。</p>`}</section>
      </div>`;
  }

  // ---------- 顧客一覧 ----------
  function filtered() {
    const q = S.q.trim().toLowerCase();
    let rows = S.data.rows.filter((r) => (!S.live || r.live) && (!S.owner || (S.owner === NONE ? !r.owner : r.owner === S.owner)) && (!S.phase || (S.phase === NONE ? !r.phase : r.phase === S.phase)) &&
      (!q || r.name.toLowerCase().includes(q) || (r.next || "").toLowerCase().includes(q)));
    const far = "9999";
    if (S.sort === "renew") rows = rows.slice().sort((a, b) => (a.renew || far).localeCompare(b.renew || far));
    else if (S.sort === "due") rows = rows.slice().sort((a, b) => (a.due || far).localeCompare(b.due || far));
    return rows;
  }
  function drawList() {
    const owners = [...new Set(S.data.rows.map((r) => r.owner).filter(Boolean))].sort();
    const phs = [...new Set([...S.data.phases, ...S.data.rows.map((r) => r.phase).filter(Boolean)])];
    const opt = (v, l, cur) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(l)}</option>`;
    $("csView").innerHTML = `
      <div class="bar">
        <input class="in q" id="csQ" type="search" placeholder="会社名・次回アクションでさがす" value="${esc(S.q)}" aria-label="会社名・次回アクションでさがす" />
        <span class="seg"><button type="button" class="${S.live ? "on" : ""}" data-act="live" data-v="1">契約中</button><button type="button" class="${S.live ? "" : "on"}" data-act="live" data-v="0">すべて</button></span>
        <select class="in" data-chg="owner" aria-label="担当で絞る">${opt("", "担当：すべて", S.owner)}${opt(NONE, "担当なし", S.owner)}${owners.map((o) => opt(o, o, S.owner)).join("")}</select>
        <select class="in" data-chg="phase" aria-label="フェーズで絞る">${opt("", "フェーズ：すべて", S.phase)}${opt(NONE, "未設定", S.phase)}${phs.map((p) => opt(p, p, S.phase)).join("")}</select>
        <select class="in" data-chg="sort" aria-label="並べ方">${opt("name", "会社名の順", S.sort)}${opt("renew", "更新が近い順", S.sort)}${opt("due", "期限が近い順", S.sort)}</select>
        <button type="button" class="btn" data-act="csv-out">CSV で出す</button>
        <button type="button" class="btn" data-act="go-import">CSV で入れる</button>
      </div>
      <div id="csListBody"></div>`;
    drawListRows();
  }
  function drawListRows() {
    const rows = filtered(); S.list = rows;
    const body = $("csListBody"); if (!body) return;
    body.innerHTML = `<p class="cnt">${rows.length.toLocaleString("ja-JP")} 社${rows.length > S.shown ? `（上から ${S.shown} 社を表示）` : ""}</p>` + (rows.length ? `
      <div class="tblw"><table class="t"><thead><tr><th>会社名</th><th>担当</th><th>フェーズ</th><th>確度</th><th>次の更新</th><th>次回アクション</th><th class="num">タスク</th><th class="num">要望</th></tr></thead><tbody>
      ${rows.slice(0, S.shown).map((r) => `<tr data-act="open" data-aid="${esc(r.aid)}"><td><b>${esc(r.name)}</b> ${stateChip(r)}</td><td>${esc(r.owner) || '<span class="dim">—</span>'}</td><td>${r.phase ? `<span class="chip">${esc(r.phase)}</span>` : '<span class="dim">—</span>'}</td><td>${rank(r.rank)}</td>
        <td>${jd(r.renew) || '<span class="dim">—</span>'}</td><td>${esc(r.next)} ${dueChip(r.due)}</td><td class="num">${r.tasks || ""}</td><td class="num">${r.voices || ""}</td></tr>`).join("")}
      </tbody></table></div>${rows.length > S.shown ? `<div class="bar" style="margin-top:10px"><button type="button" class="btn" data-act="more">さらに 200 社を出す</button></div>` : ""}`
      : `<p class="empty">当てはまる会社がありません。絞り込みをゆるめてください。</p>`);
  }
  // いま出ている一覧を CSV にする。見出しは「CSV で入れる」でそのまま読める名前にしてある（Excel で開けるよう BOM を付ける）
  function csvOut() {
    const head = ["取引先ID", "会社名", "担当", "フェーズ", "確度", "次回アクション", "期限", "メモ", "次の更新", "営業担当", "業種"];
    const cell = (v) => { const s = String(v ?? ""); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [head].concat((S.list || []).map((r) => [r.id, r.name, r.owner, r.phase, r.rank, r.next, r.due, r.memo, r.renew, r.sfOwner, r.industry])).map((a) => a.map(cell).join(","));
    const url = URL.createObjectURL(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv" }));
    const a = document.createElement("a"); a.href = url; a.download = `CS管理_顧客一覧_${today()}.csv`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ---------- フェーズ別 ----------
  function drawPhase() {
    const rows = liveRows().filter((r) => !S.phOwner || (S.phOwner === NONE ? !r.owner : r.owner === S.phOwner));
    const owners = [...new Set(liveRows().map((r) => r.owner).filter(Boolean))].sort();
    const extra = [...new Set(rows.map((r) => r.phase).filter((p) => p && !S.data.phases.includes(p)))];
    const cols = [["", "未設定"], ...S.data.phases.map((p) => [p, p]), ...extra.map((p) => [p, p + "（列にない）"])];
    const opt = (v, l) => `<option value="${esc(v)}"${v === S.phOwner ? " selected" : ""}>${esc(l)}</option>`;
    $("csView").innerHTML = `
      <div class="bar">
        <select class="in" data-chg="phOwner" aria-label="担当で絞る">${opt("", "担当：すべて")}${opt(NONE, "担当なし")}${owners.map((o) => opt(o, o)).join("")}</select>
        <span class="cnt">会社のカードをつかんで別の列へ動かすと、フェーズが変わります。</span>
        ${S.me.admin ? `<button type="button" class="btn" data-act="ph-edit" style="margin-left:auto">列を直す</button>` : ""}
      </div>
      ${S.phEdit ? `<div class="card"><div class="f"><label for="csPhIn">列の名前（「、」で区切る。10個まで）</label><input class="in" id="csPhIn" value="${esc(S.data.phases.join("、"))}" /></div>
        <div class="bar"><button type="button" class="btn pri" data-act="ph-save">保存</button><button type="button" class="btn" data-act="ph-edit">やめる</button><span class="cnt">名前を変えても、会社に付いているフェーズは変わりません（「列にない」として右に出ます）。</span></div></div>` : ""}
      <div class="kan">${cols.map(([p, label]) => { const list = rows.filter((r) => (r.phase || "") === p); return `<div class="ph-col" data-ph="${esc(p)}"><b>${esc(label)}<small>${list.length}社</small></b>
        ${list.slice(0, 60).map((r) => `<div class="ph-card" draggable="true" data-act="open" data-aid="${esc(r.aid)}"><span class="nm">${esc(r.name)}</span><span class="mt">${rank(r.rank)}${r.owner ? `<span>${esc(r.owner)}</span>` : ""}${r.renew ? `<span>更新 ${md(r.renew)}</span>` : ""}${dueChip(r.due)}</span></div>`).join("")}
        ${list.length > 60 ? `<small class="cnt">ほか ${list.length - 60} 社（顧客一覧でフェーズを絞ると全部見られます）</small>` : ""}</div>`; }).join("")}</div>`;
  }
  async function setPhase(aid, phase) {
    const r = S.by.get(aid); if (!r || (r.phase || "") === phase) return;
    const old = r.phase; r.phase = phase; drawPhase();   // 先に動かして見せ、だめだったら戻す
    try { await api("PUT", `/api/mochica/cs/accounts/${encodeURIComponent(aid)}`, { phase }); toast(`${r.name} を「${phase || "未設定"}」に動かしました`); }
    catch (e) { r.phase = old; drawPhase(); toast("動かせませんでした：" + e.message, true); }
  }

  // ---------- 更新管理（2026-12-14 福井さん）----------
  //   CS管理シート「ユーザー更新進捗一覧」と同じ列・同じ選択肢の表を基本にした（福井さん「今のシートとほとんど変わらない使用感で」）。
  //   範囲はシートと同じく今期（3月〜翌2月）の更新月の会社全部で、月のタブで絞る。セルを直すとその場で保存する（保存ボタンは無い）。
  //   進捗（未アプローチ→…→サーカス回収）はシートに無い列。表の列でも、かんばんでも動かせる
  const rnStages = () => S.data.renewStages || [];
  const rnOf = (r) => r.rnStage || rnStages()[0] || "";
  const O = () => S.data.rnOpts || { plans: [], kakudo: [], joukyou: [], wf: [], lost: [], won: [] };
  const ym = (s) => (s ? s.replace("-", "/") : "");
  const addMon = (k, n) => { const [y, m] = k.split("-").map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
  // 期は3月はじまり（シートの「FY27」＝2026年3月〜2027年2月）
  const fyOf = (k) => { const [y, m] = k.split("-").map(Number); return m >= 3 ? y : y - 1; };
  const fyMonths = (fy) => Array.from({ length: 12 }, (_, i) => addMon(`${fy}-03`, i));
  const fyLabel = (fy) => `FY${String(fy + 1).slice(2)}（${fy}/3〜${fy + 1}/2）`;
  const yen = (n) => (n == null ? "" : `${Math.round(n).toLocaleString("ja-JP")}`);
  const PRICE = [[/スタンダード/, 720000], [/ライトプラン500/, 360000], [/ライトプラン700/, 480000], [/ライトプラン900/, 600000], [/ライト$/, 240000], [/ミニマム/, 360000], [/ミドル/, 540000], [/データ/, 60000]];
  const price = (n) => { for (const [re, v] of PRICE) if (re.test(String(n || ""))) return v; return 0; };
  // シートの式と同じ：年間の売上×（1−内部取引率）。率が空なら前の更新で入れた率を使う
  const rateOf = (r) => (r.rn.rate != null ? r.rn.rate : r.rn.ratePrev);
  const goal = (r) => price(r.plan) * (1 - (rateOf(r) || 0));
  const land = (r) => price(r.rn.planAfter || r.plan) * (1 - (rateOf(r) || 0));
  const years = (r) => { const s0 = (r.made || "").slice(0, 7); if (!s0 || !r.end) return ""; const [a1, a2] = s0.split("-").map(Number), [b1, b2] = r.end.split("-").map(Number); return Math.max(0, Math.floor(((b1 - a1) * 12 + (b2 - a2)) / 12)); };
  const KK = { "〇": "ok", "△": "warn", "✕": "bad" };
  // 先方の採用担当の交代の印（2026-12-24 福井さん）。後任が分からない会社は、更新の話をする相手がいないので赤で目立たせる
  const picText = (p) => (!p ? "" : p.k === "vacant" ? `${p.from} さんが担当を外れました（${p.reason}）。後任はまだ分かっていません` : `今の採用担当は ${p.name} さん${p.from ? `（前：${p.from} さん・${p.reason}）` : ""}`);
  const picChip = (r) => (!r.pic ? "" : `<span class="chip ${r.pic.k === "vacant" ? "bad" : "warn"}" title="${esc(picText(r.pic))}">${r.pic.k === "vacant" ? "後任未確認" : "担当変更"}</span>`);
  // 更新管理に出す行：顧客リストの会社（いまの更新月）＋更新進捗シートから取り込んだ「会社×更新月」（rnExtra）。
  //   同じ期にシートの行がある会社は、シートの行だけを出す（CSV の有料終了月とシートの月がずれていても、1社1行にするため）。
  //   前の更新で確度✕の会社（lostPrev）は出さない（2026-12-15 福井さん「✖企業は来期に表示されないように」）
  function rnAll() {
    const base = liveRows().filter((r) => r.end && r.rn).concat(S.data.rnExtra || []);
    const sheetFy = new Set(base.filter((r) => r.sheet).map((r) => r.aid + "|" + fyOf(r.end)));
    const keep = base.filter((r) => r.sheet || !sheetFy.has(r.aid + "|" + fyOf(r.end)));
    return { all: keep.filter((r) => !r.lostPrev), lost: keep.filter((r) => r.lostPrev) };
  }
  function rnScope() {
    const { all, lost } = rnAll();
    if (!S.rnFy) S.rnFy = fyOf(monthKey(0));
    const months = fyMonths(S.rnFy);
    const inFy = all.filter((r) => months.includes(r.end));
    const q = (S.rnQ || "").trim().toLowerCase();
    const rows = inFy.filter((r) => (!S.rnMon || r.end === S.rnMon) && (!S.rnOwner || (S.rnOwner === NONE ? !r.owner : r.owner === S.rnOwner))
      && (!S.rnK || (S.rnK === "空" ? !r.rn.kakudo || r.rn.kakudo === "-" : r.rn.kakudo === S.rnK)) && (!S.rnJ || r.rn.joukyou === S.rnJ) && (!S.rnSt || rnOf(r) === S.rnSt) && (!S.rnP || (r.pic && r.pic.k === S.rnP))
      && (!q || [r.name, r.mcid, r.rn.memo, r.rn.rival, r.rn.sarcusNo].some((v) => String(v || "").toLowerCase().includes(q))));
    return { all, months, inFy, rows, lost: lost.filter((r) => months.includes(r.end)) };
  }
  function drawRenew() {
    const { all, months, inFy, rows, lost } = rnScope();
    const m0 = monthKey(0), st = rnStages(), last = st[st.length - 1];
    // 今期と来期はいつも出す（有料終了月が進んだ＝今期に更新が済んだ会社は来期に入る）。ほかの期は、その期に会社があるときだけ
    const fy0 = fyOf(m0);
    const fys = [...new Set(all.map((r) => fyOf(r.end)).filter((f) => f >= fy0 - 1).concat([fy0, fy0 + 1]))].sort();
    const inFyN = (f) => { const ms = fyMonths(f); return all.filter((r) => ms.includes(r.end)).length; };
    const owners = [...new Set(inFy.map((r) => r.owner).filter(Boolean))].sort();
    const opt = (v, l, cur) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(l)}</option>`;
    const sum = (list, f) => list.reduce((a, r) => a + f(r), 0);
    const kk = (list, k) => list.filter((r) => (k === "-" ? !r.rn.kakudo || r.rn.kakudo === "-" : r.rn.kakudo === k)).length;
    // 月のタブ：シートでフィルタをかけていた「更新月」をタブに。数字は社数と〇の数
    const fyName = S.rnFy === fy0 ? "今期" : S.rnFy === fy0 + 1 ? "来期" : S.rnFy === fy0 - 1 ? "前期" : "FY" + String(S.rnFy + 1).slice(2);
    const tab = (k, label, list) => `<button type="button" class="${(S.rnMon || "") === k ? "on" : ""}${k && k < m0 ? " past" : ""}${k === m0 ? " now" : ""}" data-act="rn-mon" data-v="${esc(k)}">${label}<small>${list.length}社${list.length ? `・〇${kk(list, "〇")}` : ""}</small></button>`;
    const g = sum(rows, goal), l = sum(rows, land), done = sum(rows.filter((r) => r.rn.keijo), land);
    $("csView").innerHTML = `
      <div class="bar">
        <span class="seg" aria-label="期">${fys.map((f) => `<button type="button" class="${f === S.rnFy ? "on" : ""}" data-act="rn-fy" data-v="${f}" title="${esc(fyLabel(f))}">${f === fy0 ? "今期" : f === fy0 + 1 ? "来期" : f === fy0 - 1 ? "前期" : "FY" + String(f + 1).slice(2)}<small style="margin-left:4px;opacity:.75">${inFyN(f)}社</small></button>`).join("")}</span>
        <span class="seg"><button type="button" class="${S.rnView === "kan" ? "" : "on"}" data-act="rn-view" data-v="tbl">表</button><button type="button" class="${S.rnView === "kan" ? "on" : ""}" data-act="rn-view" data-v="kan">かんばん</button></span>
        <input class="in" id="csRnQ" type="search" placeholder="企業名・ID・メモで探す" value="${esc(S.rnQ || "")}" style="flex:1 1 180px" aria-label="探す" />
        <select class="in" data-chg="rnOwner" aria-label="担当">${opt("", "担当：すべて", S.rnOwner)}${opt(NONE, "担当なし", S.rnOwner)}${owners.map((o) => opt(o, o, S.rnOwner)).join("")}</select>
        <select class="in" data-chg="rnK" aria-label="確度">${opt("", "確度：すべて", S.rnK)}${["〇", "△", "✕"].map((o) => opt(o, o, S.rnK)).join("")}${opt("空", "未入力（-）", S.rnK)}</select>
        <select class="in" data-chg="rnJ" aria-label="状況">${opt("", "状況：すべて", S.rnJ)}${O().joukyou.map((o) => opt(o, o, S.rnJ)).join("")}</select>
        <select class="in" data-chg="rnSt" aria-label="進捗">${opt("", "進捗：すべて", S.rnSt)}${st.map((o) => opt(o, o, S.rnSt)).join("")}</select>
        <select class="in" data-chg="rnP" aria-label="採用担当の交代">${opt("", "採用担当：すべて", S.rnP)}${[["vacant", "後任未確認"], ["changed", "担当変更"]].map(([k, l]) => opt(k, `${l}（${inFy.filter((r) => r.pic && r.pic.k === k).length}社）`, S.rnP)).join("")}</select>
        <button type="button" class="btn" data-act="rn-out" style="margin-left:auto">CSV で書き出す</button>
        ${S.me.admin ? `<button type="button" class="btn" data-act="rn-imp" title="更新進捗シート（ユーザー更新進捗一覧）を読んで、今期の更新を埋める">更新進捗シートから取り込む</button>` : ""}
      </div>
      ${rnImpPanel()}
      ${lost.length ? `<p class="note grey">前の更新で確度✕だった ${lost.length} 社は、この期の表に出していません（${lost.slice(0, 5).map((r) => esc(r.name)).join("・")}${lost.length > 5 ? " ほか" : ""}）。</p>` : ""}
      <div class="rn-tabs">${tab("", `${fyName}すべて`, inFy)}${months.map((k) => tab(k, `${+k.slice(5)}月`, inFy.filter((r) => r.end === k))).join("")}</div>
      <div class="rn-sum">
        <div><span>社数${S.rnMon ? `（${+S.rnMon.slice(5)}月更新）` : ""}</span><b>${rows.length}<small>社</small></b></div>
        <div><span>【目標】年間受注粗利</span><b>${yen(g)}<small>円</small></b></div>
        <div><span>【着地】年間受注粗利</span><b>${yen(l)}<small>円</small></b><em>目標比 ${g ? Math.round((l / g) * 100) : 0}%・計上済み ${yen(done)}円</em></div>
        <div><span>確度</span><b class="rn-kk"><i class="ok">〇 ${kk(rows, "〇")}</i><i class="warn">△ ${kk(rows, "△")}</i><i class="bad">✕ ${kk(rows, "✕")}</i><i class="dim">- ${kk(rows, "-")}</i></b></div>
        <div><span>Sarcus回収</span><b>${rows.filter((r) => r.rn.sarcus).length}<small>/ ${rows.length}社</small></b><em>計上 ${rows.filter((r) => r.rn.keijo).length}社</em></div>
        <div class="${rows.filter((r) => r.end < m0 && !r.rn.sarcus && r.rn.kakudo !== "✕").length ? "warn" : ""}"><span>更新月を過ぎて未回収</span><b>${rows.filter((r) => r.end < m0 && !r.rn.sarcus && r.rn.kakudo !== "✕").length}<small>社</small></b><em>確度✕の会社は数えない</em></div>
      </div>
      ${!S.data.noCsv && liveRows().length && !all.length ? `<p class="note">顧客リストの CSV に有料終了月が入っていないので、更新管理に出せる会社がありません。MOCHICA の管理画面から書き出した企業一覧（ログインID・法人名・有料終了月の列があるもの）を、顧客リストの画面で取り込み直してください。</p>` : ""}
      <div id="csRnBody"></div>`;
    drawRenewBody();
  }
  function drawRenewBody() {
    const el = $("csRnBody"); if (!el) return;
    const { rows } = rnScope();
    if (S.rnView === "kan") return drawRenewKan(el, rows);
    const o = O(), m0 = monthKey(0), st = rnStages();
    const k = S.rnSort || "end", dir = S.rnDir || 1;
    const val = (r) => (k === "goal" ? goal(r) : k === "land" ? land(r) : k === "name" ? r.name : k === "kakudo" ? o.kakudo.indexOf(r.rn.kakudo || "-") : k === "stage" ? st.indexOf(rnOf(r)) : k === "mcid" ? Number(r.mcid) || 0 : r.end + r.name);
    const list = rows.slice().sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * dir; });
    const sel = (f, cur, opts, blank) => `<select class="ce" data-f="${f}">${blank != null ? `<option value="">${blank}</option>` : ""}${[...new Set([...opts, cur].filter(Boolean))].map((v) => `<option${v === cur ? " selected" : ""}>${esc(v)}</option>`).join("")}</select>`;
    const resSel = (r) => { const cur = r.rn.result, kk = r.rn.kakudo;
      const grp = (label, arr) => `<optgroup label="${label}">${arr.map((v) => `<option${v === cur ? " selected" : ""}>${esc(v)}</option>`).join("")}</optgroup>`;
      return `<select class="ce wide" data-f="result"><option value=""></option>${kk === "✕" ? grp("失注項目", o.lost) + grp("受注項目", o.won) : grp("受注項目", o.won) + grp("失注項目", o.lost)}</select>`; };
    const th = (key, label, cls) => `<th class="${cls || ""}">${key ? `<button type="button" data-act="rn-sort" data-v="${key}">${label}${k === key ? (dir > 0 ? " ▲" : " ▼") : ""}</button>` : label}</th>`;
    const row = (r) => { const rn = r.rn, rate = rateOf(r), sar = rn.sarcusNo;
      return `<tr data-aid="${esc(r.aid)}" data-cy="${esc(r.end)}" class="${KK[rn.kakudo] ? "k-" + KK[rn.kakudo] : ""}">
        <td class="num dim">${esc(r.mcid)}</td>
        <td class="co">${r.off ? `<span class="lk" title="${esc(r.name)}（顧客リストの CSV に無い会社。更新進捗シートの値で出しています）">${esc(r.name)}</span><span class="chip grey">リスト外</span>` : `<button type="button" class="lk" data-act="rn-call" data-aid="${esc(r.aid)}" data-cy="${esc(r.end)}" title="${esc(r.name)}（押すと架電画面）">${esc(r.name)}</button>`}${picChip(r)}</td>
        <td>${r.off ? "" : sel("owner", r.owner, S.data.members || [], "（未定）")}</td>
        <td class="num">${ym(r.end)}${r.end < m0 && !rn.sarcus && rn.kakudo !== "✕" ? '<span class="chip bad">過ぎた</span>' : r.end === m0 ? '<span class="chip warn">今月</span>' : ""}</td>
        <td class="num dim">${ym(addMon(r.end, 1))}</td>
        <td>${esc(r.plan)}</td>
        <td>${sel("planAfter", rn.planAfter, o.plans, r.plan ? `（同じ）` : "")}</td>
        <td><input class="ce num" data-f="rate" inputmode="decimal" value="${rn.rate != null ? rn.rate : ""}" placeholder="${rn.ratePrev != null ? `前回 ${rn.ratePrev}` : ""}" title="0.3 や 30% のように入れる。空なら前回の率で計算" /></td>
        <td class="num">${yen(goal(r))}</td>
        <td class="num"><b>${yen(land(r))}</b>${rate ? `<small class="dim">${Math.round(rate * 100)}%引</small>` : ""}</td>
        <td${rn.kakudoDef ? ' title="来期以降は、確度が未入力なら △ にしています（手で選べば変わります）"' : ""}>${sel("kakudo", rn.kakudo || "-", o.kakudo)}</td>
        <td>${sel("joukyou", rn.joukyou, o.joukyou, "")}</td>
        <td>${sel("stage", rnOf(r), st)}</td>
        <td class="cb"><input type="checkbox" class="ce" data-f="sarcus"${rn.sarcus ? " checked" : ""} aria-label="Sarcus回収" /></td>
        <td class="cb"><input type="checkbox" class="ce" data-f="keijo"${rn.keijo ? " checked" : ""} aria-label="計上" /></td>
        <td class="num dim">${years(r)}</td>
        <td>${sel("wf", rn.wf, o.wf, "")}</td>
        <td class="sar"><input class="ce" data-f="sarcusNo" value="${esc(sar)}" placeholder="No. か URL" />${/^https?:\/\//.test(sar) ? `<a href="${esc(sar)}" target="_blank" rel="noopener" title="サーカスを開く"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></svg></a>` : ""}</td>
        <td><input class="ce" data-f="rival" value="${esc(rn.rival)}" /></td>
        <td>${resSel(r)}</td>
        <td><input class="ce wide" data-f="memo" value="${esc(rn.memo)}" /></td></tr>`; };
    el.innerHTML = list.length ? `<div class="tblw rn-wrap"><table class="t rn-t"><thead><tr>${th("mcid", "ID", "num")}${th("name", "企業名", "co")}${th("", "CS担当")}${th("end", "更新月", "num")}${th("", "計上月")}${th("", "プラン_更新前")}${th("", "プラン_更新後")}${th("", "内部取引率")}
      ${th("goal", "【目標】<br>年間受注粗利", "num")}${th("land", "【着地】<br>年間受注粗利", "num")}${th("kakudo", "確度")}${th("", "状況")}${th("stage", "進捗")}${th("", "Sarcus<br>回収")}${th("", "計上")}${th("", "利用<br>年数")}${th("", "WF<br>進捗")}${th("", "サーカスNo.")}${th("", "他社検討状況")}${th("", "受失注項目")}${th("", "メモ")}</tr></thead>
      <tbody>${list.map(row).join("")}</tbody></table></div>
      <p class="cnt">セルを直すとすぐ保存されます（だれが何を変えたかは会社の画面の活動記録に残ります）。Sarcus回収にチェックすると進捗も「サーカス回収」に進みます。更新月・プラン_更新前・ID は MOCHICA の利用企業一覧（CSV）から、利用年数はアカウント作成日から数えています。</p>`
      : `<p class="empty">条件に合う会社はありません。月のタブや絞り込みを変えてください。</p>`;
  }
  function drawRenewKan(el, rows) {
    const st = rnStages(), last = st[st.length - 1];
    el.innerHTML = `<div class="kan">${st.map((p) => { const list = rows.filter((r) => rnOf(r) === p).sort((a, b) => (a.end < b.end ? -1 : a.end > b.end ? 1 : 0)); return `<div class="ph-col" data-rn="${esc(p)}"><b>${esc(p)}<small>${list.length}社</small></b>
      ${list.slice(0, 80).map((r) => `<div class="ph-card" draggable="true" data-act="${r.off ? "" : "rn-call"}" data-aid="${esc(r.aid)}" data-cy="${esc(r.end)}"><span class="nm">${esc(r.name)}</span><span class="mt"><span class="chip ${r.end < monthKey(0) && p !== last ? "bad" : ""}">${ym(r.end)}</span>${r.rn.kakudo && r.rn.kakudo !== "-" ? `<span class="chip ${KK[r.rn.kakudo] || ""}">${esc(r.rn.kakudo)}</span>` : ""}${r.rn.joukyou && r.rn.joukyou !== "ー" ? `<span>${esc(r.rn.joukyou)}</span>` : ""}${r.owner ? `<span>${esc(r.owner)}</span>` : ""}${picChip(r)}</span></div>`).join("")}
      ${list.length > 80 ? `<small class="cnt">ほか ${list.length - 80} 社（月のタブで絞ると全部見られます）</small>` : ""}</div>`; }).join("")}</div>`;
  }
  // 1つの項目を保存する。先に画面を変えて見せ、だめだったら元に戻す
  async function saveRn(aid, f, v, ctl, cy) {
    const r = (cy && S.rnBy.get(aid + "|" + cy)) || S.by.get(aid); if (!r || !r.end) return;
    const prev = { ...r.rn }, prevSt = r.rnStage;
    if (ctl) ctl.classList.add("saving");
    try {
      const j = await api("PUT", `/api/mochica/cs/renew/${encodeURIComponent(aid)}`, { [f]: v, cycle: r.end });
      if (j.rn) r.rn = { ...j.rn, ratePrev: j.rn.rate == null ? prev.ratePrev : null };
      if (j.stage) r.rnStage = j.stage; if (j.by) { r.rnBy = j.by; r.rnAt = new Date().toISOString(); }
      if (ctl) { ctl.classList.remove("saving"); ctl.classList.add("saved"); setTimeout(() => ctl.isConnected && ctl.classList.remove("saved"), 1200); }
      // 粗利・合計・行の色・進捗がつられて変わる項目だけ、表を書き直す（文字の欄は打っている途中の場所を動かさない）
      if (["planAfter", "rate", "kakudo", "sarcus", "keijo", "stage"].includes(f) && S.view === "renew") drawRenew();
    } catch (e) {
      r.rn = prev; r.rnStage = prevSt; if (ctl) ctl.classList.remove("saving");
      toast("保存できませんでした：" + e.message, true); if (S.view === "renew") drawRenew();
    }
  }
  // 自社の CS担当を変える（会社ごとに1人。更新月ごとではないので、同じ会社の行はすべて合わせて変える）
  async function saveOwner(aid, v, ctl) {
    const rows = sameCo(aid), prev = rows[0] ? rows[0].owner : "";
    ctl.classList.add("saving");
    try {
      await api("PUT", `/api/mochica/cs/accounts/${encodeURIComponent(aid)}`, { owner: v });
      rows.forEach((r) => { r.owner = v; });
      toast(v ? `CS担当を ${v} さんにしました` : "CS担当を未定にしました");
    } catch (e) { ctl.value = prev; toast("保存できませんでした：" + e.message, true); }
    ctl.classList.remove("saving");
    if (S.view === "renew") drawRenew();
  }
  const sameCo = (aid) => S.data.rows.concat(S.data.rnExtra || []).filter((r) => r.aid === aid);
  async function setRenew(aid, stage, after, cy) {
    const r = (cy && S.rnBy.get(aid + "|" + cy)) || S.by.get(aid); if (!r || !r.end || rnOf(r) === stage) return;
    await saveRn(aid, "stage", stage, null, r.end);
    toast(`${r.name} を「${stage}」にしました`); if (after) await after();
  }
  function renewOut() {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const head = ["ID", "企業名", "更新月", "計上月", "プラン_更新前", "プラン_更新後", "内部取引率", "【目標】年間受注粗利", "【着地／実績】年間受注粗利", "確度", "状況", "進捗", "Sarcus回収", "計上", "利用年数", "WF進捗", "サーカスNo.", "他社検討状況", "受失注項目", "メモ", "CS担当", "採用担当の交代"];
    const lines = [head.map(q).join(","), ...rnScope().rows.sort((a, b) => (a.end < b.end ? -1 : a.end > b.end ? 1 : 0)).map((r) => [r.mcid, r.name, ym(r.end), ym(addMon(r.end, 1)), r.plan, r.rn.planAfter || r.plan, r.rn.rate ?? "", Math.round(goal(r)), Math.round(land(r)),
      r.rn.kakudo || "-", r.rn.joukyou, rnOf(r), r.rn.sarcus ? "TRUE" : "FALSE", r.rn.keijo ? "TRUE" : "FALSE", years(r), r.rn.wf, r.rn.sarcusNo, r.rn.rival, r.rn.result, r.rn.memo, r.owner, picText(r.pic)].map(q).join(","))];
    const url = URL.createObjectURL(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv" }));
    const a = document.createElement("a"); a.href = url; a.download = `CS管理_ユーザー更新進捗_${today()}.csv`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // 更新進捗シートの取り込みの下見・結果（管理者だけ）
  const RN_COL_LABEL = { plan_after: "プラン_更新後", rate: "内部取引率", kakudo: "確度", joukyou: "状況", sarcus: "Sarcus回収", keijo: "計上", wf: "WF", sarcus_no: "サーカスNo.", rival: "他社検討状況", result: "受失注項目", memo: "メモ", stage: "進捗" };
  function rnImpPanel() {
    const j = S.rnImp; if (!j) return "";
    const m = j.match || {}, cols = Object.entries(j.cols || {}).map(([k, n]) => `${esc(RN_COL_LABEL[k] || k)} ${n}`).join("・");
    return `<div class="note grey rn-imp"><b>${j.applied ? "取り込みました" : "更新進捗シートの下見（まだ入れていません）"}</b>
      <p>シートの ${j.n} 社：ID で当たった ${m.byId || 0} 社・社名で当たった ${m.byName || 0} 社・顧客リストに無い ${m.off || 0} 社（リスト外の印を付けて出します）${m.dup ? `・同じ会社の重なり ${m.dup} 行は上の行を使う` : ""}</p>
      <p>${j.applied ? "項目を入れた" : "取り込むと項目が入る"}会社：${j.change} 社${cols ? `（${cols}）` : ""}</p>
      ${j.oddN ? `<p>一覧にない値で入れなかったもの ${j.oddN} 件：${j.odd.slice(0, 6).map(esc).join("、")}${j.oddN > 6 ? " ほか" : ""}</p>` : ""}
      ${(j.off || []).length ? `<details><summary>顧客リストに無い会社（${m.off} 社）</summary><p>${j.off.map(esc).join("、")}</p></details>` : ""}
      ${rnImpDiffs(j)}
      <div class="bar">${j.applied ? (j.run ? `<button type="button" class="btn" data-act="rn-imp-undo" data-v="${esc(j.run)}" title="控え ${esc(j.run)}">この取り込みを戻す</button>` : "") : `<button type="button" class="btn pri" data-act="rn-imp-go" data-v="truth" title="確度・状況・計上は表の値にする（人が最近直した値は残す）。ほかの項目は空いているところだけ埋める">表を正にして取り込む</button>
        <button type="button" class="btn" data-act="rn-imp-go" data-v="fill">空いている項目だけ埋める</button>`}
        <button type="button" class="btn" data-act="rn-imp-close">閉じる</button></div></div>`;
  }
  // 確度・状況・計上の変わる中身と、人が直したので残す値（表を正にする入れ方のとき）
  const rnVal = (col, v) => (col === "keijo" ? (v ? "済" : "未") : v == null || v === "" ? "空" : String(v));
  function rnImpDiffs(j) {
    if (!j.diffs && !j.kept) return "";
    const by = Object.entries(j.diffN || {}).map(([k, n]) => `${esc(RN_COL_LABEL[k] || k)} ${n}`).join("・");
    const li = (x, extra) => `<li>${esc(x.name)}（${esc(x.cycle.replace("-", "/"))}）${esc(RN_COL_LABEL[x.col] || x.col)}：SHOBO ${esc(rnVal(x.col, x.shobo))} → 表 ${esc(rnVal(x.col, x.sheet))}${extra || ""}</li>`;
    return `${(j.diffs || []).length ? `<details><summary>表の値に変わる 確度・状況・計上（${by}）</summary><ul>${j.diffs.map((x) => li(x)).join("")}</ul></details>` : ""}
      ${(j.kept || []).length ? `<details open><summary>人が最近 SHOBO で直したので、上書きしない値（${j.kept.length} 件）</summary><ul>${j.kept.map((x) => li(x, `・${esc(x.by)} ${esc(String(x.at || "").slice(0, 10))}`)).join("")}</ul></details>` : ""}`;
  }

  // ---------- 納品管理（2026-12-15 福井さん・2026-12-21 月ごとの一覧に） ----------
  //   2026-12-21 福井さん「納品管理は各月でどの企業が受注したのか？の一覧での把握のみで結構」
  //   → SF の新規の受注を、受注した月（商談の完了予定日）ごとに並べて見るだけにした。オンボーディングを直す欄はやめた（直すのは SF で）
  async function loadDeliver(force) {
    try { S.dl = await api("GET", "/api/mochica/cs/deliver" + (force ? "?refresh=1" : "")); }
    catch (e) { if (S.view === "deliver") $("csView").innerHTML = `<p class="empty">納品管理を読めませんでした（${esc(e.message)}）。少し待ってから「読み直す」を押してください。</p>`; return; }
    if (S.view === "deliver") drawDeliver();
  }
  const sfUrl = (obj, id) => `${(S.data && S.data.sfBase) || "https://ap10.lightning.force.com"}/lightning/r/${obj}/${encodeURIComponent(id)}/view`;
  const EXT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></svg>';
  const dlMk = (r) => String(r.close || "").slice(0, 7);
  // 同じ会社が同じ月に2つ受注していても、社数は1社と数える
  const coN = (list) => new Set(list.map((r) => r.acctId || r.name)).size;
  const amtOf = (list) => list.reduce((a, r) => a + (Number(r.amount) || 0), 0);
  // 見る期の月（まだ来ていない月は出さない）
  const dlMonths = () => fyMonths(S.dlFy).filter((k) => k <= monthKey(0));
  function drawDeliver() {
    if (!S.dl) { $("csView").innerHTML = `<p class="empty">SF の受注を読んでいます…</p>`; loadDeliver(); return; }
    const all = S.dl.rows.filter((r) => /^\d{4}-\d{2}/.test(r.close || ""));
    const m0 = monthKey(0), fy0 = fyOf(m0);
    if (!S.dlFy) S.dlFy = fy0;
    const fys = [...new Set(all.map((r) => fyOf(dlMk(r))).concat([fy0]))].sort();
    const fyNm = (f) => (f === fy0 ? "今期" : f === fy0 - 1 ? "前期" : "FY" + String(f + 1).slice(2));
    const months = dlMonths(), inFy = all.filter((r) => months.includes(dlMk(r)));
    const tab = (k, label, list) => `<button type="button" class="${(S.dlMon || "") === k ? "on" : ""}${k === m0 ? " now" : ""}" data-act="dl-mon" data-v="${esc(k)}">${label}<small>${coN(list)}社</small></button>`;
    $("csView").innerHTML = `
      <div class="bar">
        <span class="seg" aria-label="期">${fys.map((f) => `<button type="button" class="${f === S.dlFy ? "on" : ""}" data-act="dl-fy" data-v="${f}" title="${esc(fyLabel(f))}">${fyNm(f)}<small style="margin-left:4px;opacity:.75">${coN(all.filter((r) => fyOf(dlMk(r)) === f))}社</small></button>`).join("")}</span>
        <input class="in" id="csDlQ" type="search" placeholder="会社名・商談名・受注担当で探す" value="${esc(S.dlQ)}" style="flex:1 1 180px" aria-label="探す" />
        <button type="button" class="btn" data-act="dl-reload" style="margin-left:auto">SF から読み直す</button>
      </div>
      <div class="rn-tabs">${tab("", `${fyNm(S.dlFy)}すべて`, inFy)}${months.map((k) => tab(k, `${+k.slice(5)}月`, inFy.filter((r) => dlMk(r) === k))).join("")}</div>
      <div id="csDlBody"></div>`;
    drawDeliverBody();
  }
  function drawDeliverBody() {
    const el = $("csDlBody"); if (!el || !S.dl) return;
    const q = S.dlQ.trim().toLowerCase(), months = dlMonths();
    const list = S.dl.rows.filter((r) => (S.dlMon ? dlMk(r) === S.dlMon : months.includes(dlMk(r)))
      && (!q || [r.name, r.opp, r.owner].some((x) => String(x || "").toLowerCase().includes(q))))
      .sort((a, b) => (a.close < b.close ? 1 : a.close > b.close ? -1 : 0));
    const row = (r) => `<tr><td class="num dim">${jd(r.close)}</td><td class="co"><span class="lk" title="${esc(r.name)}">${esc(r.name || "（取引先名なし）")}</span></td>
      <td>${esc(r.opp)}${r.oppId ? `<a class="ext" href="${esc(sfUrl("Opportunity", r.oppId))}" target="_blank" rel="noopener" title="SF の受注の商談を開く">${EXT}</a>` : ""}</td>
      <td>${esc(r.owner)}</td><td class="num">${r.amount != null ? yen(r.amount) : ""}</td></tr>`;
    // 期のすべてを出すときは、月の見出しの行をはさむ（どの月にどの会社か、を一目で）
    let body = "", cur = "";
    for (const r of list) {
      const k = dlMk(r);
      if (!S.dlMon && k !== cur) { cur = k; const ml = list.filter((x) => dlMk(x) === k); body += `<tr><td colspan="5" class="mh"><b>${+k.slice(0, 4)}年${+k.slice(5)}月</b>　${coN(ml)}社${amtOf(ml) ? `・${yen(amtOf(ml))}円` : ""}</td></tr>`; }
      body += row(r);
    }
    el.innerHTML = `<div class="rn-sum">
        <div><span>受注した会社${S.dlMon ? `（${+S.dlMon.slice(5)}月）` : ""}</span><b>${coN(list)}<small>社</small></b><em>受注の商談 ${list.length}件</em></div>
        <div><span>受注金額（SF の商談の金額）</span><b>${yen(amtOf(list))}<small>円</small></b></div>
      </div>
      ${list.length ? `<div class="tblw rn-wrap"><table class="t rn-t dl-t"><thead><tr><th class="num">受注日</th><th class="co">会社</th><th>商談</th><th>受注担当</th><th class="num">金額</th></tr></thead><tbody>${body}</tbody></table></div>
      <p class="cnt">SF の新規の商談が受注になった会社です（直近${Math.round(S.dl.days / 365)}年）。受注日は商談の完了予定日です。SF を読んだ時刻 ${dt(S.dl.at)}</p>`
      : `<p class="empty">${q ? "探した言葉に合う受注はありません。" : "この月に受注した会社はありません。"}</p>`}`;
  }

  // ---------- ユーザー（MOCHICA のアカウント一覧）----------
  //   中身は取り込んだ CSV（MOCHICA の管理画面の書き出し）。直すのは MOCHICA の管理画面で、ここは見る・探す・書き出すだけ
  const U_COLS = [["company", "会社"], ["mcid", "ログインID"], ["coid", "会社ID"], ["account", "LINE アカウント登録企業名"], ["plan", "現在利用プラン"], ["pay", "アカウント納品"], ["start", "有料開始月"], ["end", "有料終了月"], ["since", "作成日"]];
  async function drawUsers() {
    if (!S.users) {
      $("csView").innerHTML = `<p class="empty">アカウントを読んでいます…</p>`;
      try { S.users = await api("GET", "/api/mochica/cs/users"); } catch (e) { $("csView").innerHTML = `<p class="empty">読めませんでした（${esc(e.message)}）。「読み直す」を押してください。</p>`; return; }
      if (S.view !== "users") return;
    }
    const u = S.users, rows = u.rows || [];
    const cos = new Set(rows.map((x) => x.aid)), multi = [...rows.reduce((m, x) => m.set(x.aid, (m.get(x.aid) || 0) + 1), new Map()).values()].filter((n) => n > 1).length;
    $("csView").innerHTML = `
      <div class="kpis">
        <div class="kpi"><span>アカウント</span><b>${rows.length}<small>件</small></b></div>
        <div class="kpi"><span>会社</span><b>${cos.size}<small>社</small></b></div>
        <div class="kpi"><span>アカウントが2つ以上の会社</span><b>${multi}<small>社</small></b></div>
      </div>
      <div class="bar"><input class="in" id="csUQ" type="search" placeholder="会社・ログインID・会社ID・LINE アカウント名・プランで探す" value="${esc(S.uq)}" style="flex:1 1 260px" aria-label="探す" />
        <span class="cnt" id="csUCnt"></span><button type="button" class="btn" data-act="u-out" style="margin-left:auto">CSV で書き出す</button></div>
      <p class="cnt">${u.noCsv ? "顧客リストの CSV がまだありません。顧客リストの画面で MOCHICA の利用企業一覧を取り込むと、ここに出ます。" : `元：${esc(u.file || "取り込んだ CSV")}${u.at ? `（${esc(dt(u.at))} 取り込み）` : ""}。有効なアカウントだけ。直すときは MOCHICA の管理画面で直し、書き出した CSV を顧客リストの画面で取り込み直してください。`}</p>
      <div class="tblw"><table class="t" style="min-width:900px"><thead><tr>${U_COLS.map(([, l]) => `<th>${l}</th>`).join("")}</tr></thead><tbody id="csUBody"></tbody></table></div>`;
    drawUserRows();
  }
  const uHit = () => { const q = S.uq.trim().toLowerCase(); return (S.users.rows || []).filter((x) => !q || [x.company, x.corp, x.mcid, x.coid, x.account, x.plan].some((v) => String(v || "").toLowerCase().includes(q))); };
  function drawUserRows() {
    const el = $("csUBody"); if (!el) return;
    const rows = uHit();
    $("csUCnt").textContent = `${rows.length}件`;
    el.innerHTML = rows.slice(0, 1000).map((x) => `<tr data-act="open" data-aid="${esc(x.aid)}" style="cursor:pointer">${U_COLS.map(([k]) => `<td>${k === "since" ? esc(jd(x[k])) : k === "start" || k === "end" ? esc(String(x[k] || "").replace("-", "/")) : esc(x[k])}${k === "company" && x.corp && x.corp !== x.company ? `<small class="cnt" style="display:block">${esc(x.corp)}</small>` : ""}</td>`).join("")}</tr>`).join("")
      + (rows.length > 1000 ? `<tr><td colspan="${U_COLS.length}" class="cnt">ほか ${rows.length - 1000} 件（探す言葉で絞ってください）</td></tr>` : "");
  }
  function usersOut() {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [U_COLS.map(([, l]) => q(l)).join(","), ...uHit().map((x) => U_COLS.map(([k]) => q(x[k])).join(","))];
    const url = URL.createObjectURL(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv" }));
    const a = document.createElement("a"); a.href = url; a.download = `CS管理_ユーザー_${today()}.csv`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ---------- 要望・問い合わせ ----------
  async function drawVoice() {
    if (!S.voices) {
      $("csView").innerHTML = `<p class="empty">要望・問い合わせを読んでいます…</p>`;
      try { const j = await api("GET", "/api/mochica/cs/voices"); S.voices = j.items || []; } catch (e) { $("csView").innerHTML = `<p class="empty">読めませんでした（${esc(e.message)}）。「読み直す」を押してください。</p>`; return; }
      if (S.view !== "voice") return;
    }
    const seg = (act, cur, list) => `<span class="seg">${list.map(([v, l]) => `<button type="button" class="${cur === v ? "on" : ""}" data-act="${act}" data-v="${v}">${l}</button>`).join("")}</span>`;
    $("csView").innerHTML = `
      <div class="card"><div class="card-t">足す<small>お客様から聞いた要望・問い合わせを、会社ごとに残します</small></div>
        <div class="bar"><input class="in" id="csVCo" list="csVCoList" placeholder="会社名（候補から選ぶ）" style="flex:1 1 200px" aria-label="会社名" /><datalist id="csVCoList">${liveRows().slice(0, 3000).map((r) => `<option value="${esc(r.name)}"></option>`).join("")}</datalist>
          <select class="in" id="csVKind" aria-label="種類"><option>要望</option><option>問い合わせ</option></select>
          <input class="in" id="csVTitle" placeholder="中身（例：応募者の一覧を選考の段階で絞りたい）" style="flex:2 1 260px" maxlength="120" aria-label="中身" />
          <button type="button" class="btn pri" data-act="v-add">足す</button></div>
        <p class="cnt">${S.data.ai.voice ? "議事録から AI が拾うときは、会社を開いて「要望・問い合わせ」のタブから押します。" : "議事録から AI が拾う機能は、まだ止めてあります（動かす前に許可をもらう決まりです）。いまは手で足してください。"}</p></div>
      <div class="bar">${seg("v-status", S.vStatus, [["open", "未対応"], ["done", "対応済み"], ["", "すべて"]])}${seg("v-kind", S.vKind, [["", "すべて"], ["要望", "要望"], ["問い合わせ", "問い合わせ"]])}
        <input class="in q" id="csVQ" type="search" placeholder="会社名・中身でさがす" value="${esc(S.vq)}" aria-label="会社名・中身でさがす" /></div>
      <div id="csVBody"></div>`;
    drawVoiceRows();
  }
  const voiceCard = (v, withCo) => `<div class="card">
    <div class="card-t"><span class="chip ${v.kind === "要望" ? "" : "warn"}">${esc(v.kind)}</span>${v.manual ? "" : '<span class="chip ai">AI が拾った</span>'}${v.status === "done" ? '<span class="chip ok">対応済み</span>' : ""}
      ${withCo ? `<button type="button" class="lk sp" data-act="open" data-aid="${esc(v.aid)}">${esc(nameOf(v.aid))}</button>` : ""}</div>
    <div>${esc(v.title)}</div>${v.detail ? `<small style="color:var(--mut)">${esc(v.detail)}</small>` : ""}${v.quote ? `<div class="vq">「${esc(v.quote)}」</div>` : ""}
    <div class="bar"><small class="cnt">${v.manual ? `${esc(v.created_by)}・${dt(v.created_at)}` : `${esc(v.src_title)}（${jd(v.src_at && new Date(v.src_at).toISOString())}）`}${v.status === "done" ? `／対応：${esc(v.done_by)}` : ""}</small>
      <button type="button" class="btn sm" style="margin-left:auto" data-act="${v.status === "done" ? "v-open" : "v-done"}" data-id="${v.id}">${v.status === "done" ? "未対応に戻す" : "対応済みにする"}</button></div></div>`;
  function drawVoiceRows() {
    const body = $("csVBody"); if (!body) return;
    const q = S.vq.trim().toLowerCase();
    const list = (S.voices || []).filter((v) => (!S.vStatus || v.status === S.vStatus) && (!S.vKind || v.kind === S.vKind) && (!q || v.title.toLowerCase().includes(q) || nameOf(v.aid).toLowerCase().includes(q)));
    body.innerHTML = `<p class="cnt">${list.length} 件</p>` + (list.length ? `<div class="vgrid">${list.slice(0, 300).map((v) => voiceCard(v, true)).join("")}</div>` : `<p class="empty">当てはまる要望・問い合わせはありません。</p>`);
  }

  // ---------- 管理シートの取り込み ----------
  //   読み方は顧客リストの CSV（mccust.js）と同じ：UTF-8 で読めなければ Shift_JIS（Excel の既定）で読み直す。列の当て方はサーバーが決める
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
    try { return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^﻿/, ""); }
    catch { try { return new TextDecoder("shift_jis").decode(buf); } catch { return new TextDecoder().decode(buf); } }
  }
  function drawImport() {
    const p = S.imp;
    const COL = { sfid: "SF の取引先 ID", name: "会社名", owner: "担当", phase: "フェーズ", rank: "確度", next: "次回アクション", due: "期限", memo: "メモ" };
    $("csView").innerHTML = `
      <div class="card"><div class="card-t">CS の管理シートを取り込む</div>
        <ol class="steps">
          <li><i>1</i><span>いま使っているスプレッドシートを CSV にします（Google スプレッドシートなら「ファイル → ダウンロード → カンマ区切り形式」）。1行目は見出しにしてください。</span></li>
          <li><i>2</i><span>見出しの名前で列を当てます：「会社名」（または SF の取引先 ID）と、「担当」「フェーズ」「確度」「次回アクション」「期限」「メモ」のうち、ある列だけ読みます。</span></li>
          <li><i>3</i><span>下見で、何社に当たるかを確かめてから取り込みます。顧客リストに無い会社の行は取り込みません。</span></li>
        </ol>
        <div class="bar"><input type="file" id="csImpFile" accept=".csv,.tsv,.txt,text/csv" aria-label="CSV のファイル" /><span class="cnt">顧客一覧の「CSV で出す」で出したファイルは、そのまま読めます。</span></div></div>
      ${p ? `<div class="card"><div class="card-t">下見：${esc(p.file)}</div>
        <div class="bar"><span class="chip ok">取り込める ${p.hit} 社</span>${p.miss ? `<span class="chip warn">顧客リストに無い ${p.miss} 行</span>` : ""}${p.dup ? `<span class="chip grey">同じ会社の重なり ${p.dup} 行</span>` : ""}
          <span class="cnt">読んだ列：${Object.entries(p.cols).map(([k, h]) => `${esc(COL[k] || k)}＝「${esc(h)}」`).join("・")}</span></div>
        ${p.offPhase.length ? `<p class="note">フェーズの列にない名前があります：${p.offPhase.map(esc).join("・")}。そのまま取り込めますが、フェーズ別では「列にない」として右に出ます。</p>` : ""}
        ${p.missNames.length ? `<p class="note grey">顧客リストに無い行（取り込みません）：${p.missNames.slice(0, 20).map(esc).join("・")}${p.miss > 20 ? " ほか" : ""}</p>` : ""}
        ${p.sample.length ? `<div class="tblw"><table class="t" style="min-width:640px"><thead><tr><th>会社名</th><th>担当</th><th>フェーズ</th><th>確度</th><th>次回アクション</th><th>期限</th></tr></thead><tbody>${p.sample.map((s) => `<tr style="cursor:default"><td>${esc(s.name)}</td><td>${esc(s.owner)}</td><td>${esc(s.phase)}</td><td>${rank(s.rank)}</td><td>${esc(s.next)}</td><td>${jd(s.due)}</td></tr>`).join("")}</tbody></table></div>` : ""}
        ${p.applied ? `<p class="note grey">取り込みました（${p.hit} 社）。顧客一覧で確かめてください。</p>` : p.hit ? `
        <div class="bar"><label><input type="radio" name="csImpMode" value="fill" checked /> 空いている項目だけ埋める（いま入っている内容は変えない）</label>
          <label><input type="radio" name="csImpMode" value="over" /> CSV に値がある項目は上書きする</label></div>
        <div class="bar"><button type="button" class="btn pri" data-act="imp-apply">${p.hit} 社を取り込む</button></div>` : ""}</div>` : ""}`;
  }
  async function impPick(file) {
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) return toast("ファイルが大きすぎます（15MB まで）。行を分けてください。", true);
    const rows = parseCsv(await readCsvFile(file));
    if (rows.length < 2) return toast("見出しと、その下に1行以上が要ります。ファイルを確かめてください。", true);
    S.impRaw = { head: rows[0], rows: rows.slice(1), file: file.name };
    try { const j = await api("POST", "/api/mochica/cs/import", S.impRaw); S.imp = { ...j, file: file.name }; drawImport(); }
    catch (e) { S.imp = null; drawImport(); toast(e.message, true); }
  }

  // ---------- 会社の詳細（ポップアップ） ----------
  async function openDetail(aid) {
    const r = S.by.get(aid); if (!r) return toast("その会社は一覧に見つかりませんでした。「読み直す」を押してください。", true);
    S.d = { aid, tab: (S.d && S.d.keepTab) || "task", data: null, dirty: false };
    drawDetail();
    try { S.d.data = await api("GET", `/api/mochica/cs/accounts/${encodeURIComponent(aid)}`); } catch (e) { toast("詳細を読めませんでした：" + e.message, true); return; }
    if (S.d && S.d.aid === aid) drawDetail();
  }
  async function reloadDetail() {
    if (!S.d) return; const aid = S.d.aid;
    const j = await api("GET", `/api/mochica/cs/accounts/${encodeURIComponent(aid)}`);
    if (S.d && S.d.aid === aid) { S.d.data = j; S.d.dirty = true; drawDetailTab(); }
  }
  function closeDetail() {
    const dirty = S.d && S.d.dirty; S.d = null; $("csModal").hidden = true; $("csModal").innerHTML = "";
    if (dirty) load(true);   // 直したときだけ、一覧を読み直す
  }
  function drawDetail() {
    const r = S.by.get(S.d.aid); const st = STATE[r.state] || ["", "grey"];
    const sel = (id, list, cur, blank) => `<select class="in" id="${id}"><option value="">${blank}</option>${[...new Set([...list, cur].filter(Boolean))].map((v) => `<option${v === cur ? " selected" : ""}>${esc(v)}</option>`).join("")}</select>`;
    $("csModal").hidden = false;
    $("csModal").innerHTML = `<div class="dlg" role="dialog" aria-modal="true" aria-label="${esc(r.name)}">
      <div class="dlg-h"><h2>${esc(r.name)}</h2>${st[0] ? `<span class="chip ${st[1]}">${st[0]}</span>` : ""}${r.renew ? `<span class="chip">更新 ${jd(r.renew)}</span>` : ""}
        ${r.id && S.data.sfBase ? `<a class="btn sm" href="${esc(S.data.sfBase)}/${esc(r.id)}" target="_blank" rel="noopener">SF を開く</a>` : ""}
        <button type="button" class="x" data-act="close" aria-label="閉じる"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <div class="dlg-b">
        <div class="card">
          <div class="f"><label for="csDOwner">担当</label>${sel("csDOwner", S.data.members, r.owner, "（決めていない）")}</div>
          <div class="f"><label for="csDPhase">フェーズ</label>${sel("csDPhase", S.data.phases, r.phase, "（未設定）")}</div>
          <div class="f"><label for="csDRank">確度</label>${sel("csDRank", S.data.ranks, r.rank, "（未設定）")}</div>
          ${r.end ? `<div class="f"><label for="csDRn">更新の段階（有料終了 ${esc(r.end.replace("-", "/"))}・選ぶとすぐ保存）</label><select class="in" id="csDRn" data-chg="dRn">${rnStages().map((v) => `<option${v === rnOf(r) ? " selected" : ""}>${esc(v)}</option>`).join("")}</select></div>` : ""}
          <div class="f"><label for="csDNext">次回アクション</label><input class="in" id="csDNext" maxlength="200" value="${esc(r.next)}" /></div>
          <div class="f"><label for="csDDue">期限</label><input class="in" id="csDDue" type="date" value="${esc(r.due)}" /></div>
          <div class="f"><label for="csDMemo">メモ</label><textarea class="in" id="csDMemo" rows="4" maxlength="2000">${esc(r.memo)}</textarea></div>
          <button type="button" class="btn pri" data-act="d-save">保存</button>
        </div>
        <div class="card"><div class="tabs">${[["task", "タスク"], ["hist", "活動記録"], ["voice", "要望・問い合わせ"], ["hire", "採用状況"], ["info", "企業情報"]].map(([k, l]) => `<button type="button" data-act="tab" data-v="${k}" class="${S.d.tab === k ? "on" : ""}">${l}</button>`).join("")}</div>
          <div id="csDTab"></div></div>
      </div></div>`;
    drawDetailTab();
  }
  function drawDetailTab() {
    const el = $("csDTab"); if (!el || !S.d) return;
    document.querySelectorAll("#csModal .tabs button").forEach((b) => b.classList.toggle("on", b.dataset.v === S.d.tab));
    const r = S.by.get(S.d.aid), d = S.d.data;
    // 採用状況：SF のオンボーディングの数字を見るだけのタブ（中身は mccsplus.js。SF は開いたときだけ読む）
    if (S.d.tab === "hire") { if (window.McCsPlus) window.McCsPlus.hire(el, pxCtx(), S.d.aid); else el.innerHTML = `<p class="empty">この欄の部品を読めませんでした。ページを読み込み直してください。</p>`; return; }
    if (S.d.tab === "info") {
      const st = STATE[r.state] || ["—"];
      el.innerHTML = `<dl class="info">${[["営業担当", r.sfOwner], ["業種", r.industry], ["従業員数", r.emp == null ? "" : `${Number(r.emp).toLocaleString("ja-JP")} 人`], ["所在地", r.pref], ["電話", r.phone], ["Web", r.web], ["取引開始", jd(r.since)],
        ["次の更新", r.renew ? `${jd(r.renew)}${r.renewStage ? `（${r.renewStage}）` : ""}` : ""], ["MOCHICA のプラン", r.plan], ["有料期間（CSV）", r.start || r.end ? `${(r.start || "").replace("-", "/")}〜${(r.end || "").replace("-", "/")}` : ""], ["アカウント", r.users ? `${r.users} 件` : ""], ["直近の受注", r.won ? `${jd(r.won)}${r.wonType ? `（${r.wonType}）` : ""}` : ""], ["状態", st[0]]]
        .map(([k, v]) => `<dt>${k}</dt><dd>${esc(v) || '<span style="color:var(--mut)">—</span>'}</dd>`).join("")}</dl>
        <p class="cnt">この欄は SF の取引先と商談から読んでいます。直すときは SF で直してください（次に読み直すと反映されます）。</p>`;
      return;
    }
    if (!d) { el.innerHTML = `<p class="empty">読んでいます…</p>`; return; }
    if (S.d.tab === "task") {
      el.innerHTML = `<div class="bar"><input class="in" id="csTTitle" placeholder="やること" maxlength="200" style="flex:2 1 200px" aria-label="やること" /><input class="in" id="csTDue" type="date" aria-label="期限" />
          <select class="in" id="csTWho" aria-label="担当">${[...new Set([S.me.name, ...S.data.members].filter(Boolean))].map((m) => `<option>${esc(m)}</option>`).join("")}</select>
          <button type="button" class="btn pri" data-act="t-add">足す</button></div>
        ${d.tasks.length ? d.tasks.map((x) => `<div class="row" style="${x.status === "done" ? "opacity:.55" : ""}"><button type="button" class="chk ${x.status === "done" ? "on" : ""}" data-act="${x.status === "done" ? "task-open" : "task-done"}" data-id="${x.id}" title="${x.status === "done" ? "未完了に戻す" : "完了にする"}" aria-label="${x.status === "done" ? "未完了に戻す" : "完了にする"}">${x.status === "done" ? CHECK : ""}</button>
          <span class="g">${esc(x.title)}</span><small>${esc(x.assignee)}</small>${x.status === "done" ? `<small>${dt(x.done_at)} 完了</small>` : dueChip(x.due)}</div>`).join("") : `<p class="empty">タスクはまだありません。</p>`}`;
    } else if (S.d.tab === "hist") {
      const KIND = { memo: "メモ", edit: "変更", task: "タスク", voice: "要望", import: "取り込み", call: "架電", renew: "更新", deliver: "納品", plan: "年間施策", hand: "引き継ぎ", ask: "入力依頼" };
      el.innerHTML = `<div class="f"><textarea class="in" id="csHBody" rows="3" maxlength="2000" placeholder="電話や打ち合わせで話したことを残す" aria-label="活動の記録"></textarea></div><div class="bar"><button type="button" class="btn pri" data-act="h-add">記録する</button></div>
        ${d.history.length ? d.history.map((h) => `<div class="row" style="align-items:flex-start"><span class="chip ${h.kind === "memo" ? "" : "grey"}">${KIND[h.kind] || "記録"}</span><span class="g hist">${esc(h.body)}</span><small style="white-space:nowrap">${esc(h.by_user)}<br>${dt(h.at)}</small></div>`).join("") : `<p class="empty">記録はまだありません。</p>`}`;
    } else {
      el.innerHTML = `<div class="bar"><select class="in" id="csDVKind" aria-label="種類"><option>要望</option><option>問い合わせ</option></select><input class="in" id="csDVTitle" placeholder="中身" maxlength="120" style="flex:2 1 200px" aria-label="中身" />
          <button type="button" class="btn pri" data-act="dv-add">足す</button>
          <button type="button" class="btn" data-act="dv-scan"${S.data.ai.voice ? "" : " disabled"} title="${S.data.ai.voice ? "この会社の議事録を、1回に2件まで AI が読みます" : "AI の読み取りは、まだ止めてあります"}">議事録から AI が拾う</button></div>
        ${S.data.ai.voice ? "" : `<p class="cnt">議事録から AI が拾う機能は、まだ止めてあります（動かす前に許可をもらう決まりです）。</p>`}
        ${d.voices.length ? `<div class="vgrid" style="grid-template-columns:minmax(0,1fr)">${d.voices.map((v) => voiceCard(v, false)).join("")}</div>` : `<p class="empty">要望・問い合わせはまだありません。</p>`}`;
    }
  }
  async function saveDetail(btn) {
    const r = S.by.get(S.d.aid);
    const body = { owner: $("csDOwner").value, phase: $("csDPhase").value, rank: $("csDRank").value, next: $("csDNext").value, due: $("csDDue").value, memo: $("csDMemo").value };
    await busy(btn, async () => {
      const j = await api("PUT", `/api/mochica/cs/accounts/${encodeURIComponent(r.aid)}`, body);
      const c = j.cs || {}; Object.assign(r, { owner: c.cs_owner || "", phase: c.phase || "", rank: c.rank || "", next: c.next_action || "", due: c.next_due || "", memo: c.memo || "" });
      toast(j.changed ? "保存しました" : "変わったところはありませんでした");
      if (j.changed) await reloadDetail();
    });
  }
  // タスク・要望の印を変える（ホーム・一覧・詳細のどこから押しても同じ）
  async function setTask(id, status, btn) {
    await busy(btn, async () => {
      await api("PUT", `/api/mochica/cs/tasks/${id}`, { status });
      toast(status === "done" ? "完了にしました" : "未完了に戻しました");
      if (S.d) await reloadDetail(); else await load(true);
    });
  }
  async function setVoice(id, status, btn) {
    await busy(btn, async () => {
      const j = await api("PUT", `/api/mochica/cs/voices/${id}`, { status });
      if (S.voices) { const i = S.voices.findIndex((v) => v.id === id); if (i >= 0) S.voices[i] = j.item; }
      toast(status === "done" ? "対応済みにしました" : "未対応に戻しました");
      if (S.d) await reloadDetail(); else drawVoiceRows();
    });
  }

  // ---------- 架電（更新管理の会社を押すと開く）（2026-12-14 福井さん・2026-12-21 作り替え） ----------
  //   2026-12-21 福井さん「更新管理の企業クリックから架電画面に遷移。専用の更新架電・フォローのタブは不要」
  //   → かける順の一覧（キュー）はやめ、更新管理の表で押した会社を1社ずつ開く。「次の会社へ」は、押したときの表の並び（絞り込み・並べ替えのまま）の次の会社。
  //   中身（今の状態・先方の人・記録・これまでのやり取り）は前のまま。読むのは開いたとき・記録したとき・「読み直す」を押したときだけ
  const nm = (s) => String(s || "").replace(/[\s　]/g, "");
  const digits = (p) => String(p || "").replace(/[^\d+]/g, "");
  const TEL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.6 4.5h2.6l1.4 3.6-1.8 1.2a10 10 0 0 0 5.9 5.9l1.2-1.8 3.6 1.4v2.6a2 2 0 0 1-2.1 2A14.5 14.5 0 0 1 4.6 6.6a2 2 0 0 1 2-2.1z"/></svg>';
  const BACK = '<svg viewBox="0 0 24 24" aria-hidden="true" style="width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;vertical-align:-3px;margin-right:4px"><path d="M19 12H6M11 6l-6 6 6 6"/></svg>';
  const telBtn = (phone, label, c) => (digits(phone) ? `<a class="tel" href="zoomphonecall://${esc(digits(phone))}" data-act="c-dial" data-cid="${esc(c.id || "")}" data-cname="${esc(c.name || "")}" data-cphone="${esc(phone)}" title="Zoom Phone でかける">${TEL}${esc(label || phone)}</a>` : "");
  const dshort = (s) => { if (!s) return ""; const d = new Date(s); return Number.isNaN(+d) ? "" : `${d.getMonth() + 1}/${d.getDate()}`; };
  const heat = (n) => (n == null ? "" : n <= 30 ? "hot" : n <= 60 ? "mid" : "");
  const daysTo = (d) => (d ? Math.round((Date.parse(d + "T00:00:00") - Date.parse(today() + "T00:00:00")) / 864e5) : null);
  // 更新日：有料終了月の末日。SF の更新の商談が同じ月なら、その日（サーバーの renewOf と同じ決め方）
  const renewDay = (end, sfRenew) => {
    if (!/^\d{4}-\d{2}$/.test(end || "")) return sfRenew || "";
    if (sfRenew && String(sfRenew).slice(0, 7) === end) return sfRenew;
    const [y, m] = end.split("-").map(Number); return ymdOf(new Date(y, m, 0));
  };
  // 開いている会社の更新管理の行（更新月・進捗・確度）。行が見つからないときは、会社の今の更新月の行
  const cRow = () => (S.cCy && S.rnBy.get(S.cSel + "|" + S.cCy)) || S.by.get(S.cSel) || null;

  // 更新管理の表（かんばん）で会社を押したとき。押したときに画面に並んでいた順を覚えておき、「次の会社へ」に使う
  function openCall(aid, cy) {
    const seen = new Set();
    S.cList = [...document.querySelectorAll("#csRnBody [data-act='rn-call']")].map((b) => ({ aid: b.dataset.aid, cy: b.dataset.cy || "" }))
      .filter((x) => { const k = x.aid + "|" + x.cy; if (seen.has(k)) return false; seen.add(k); return true; });
    S.cTlN = 40;
    return pickCall(aid, cy);
  }
  async function pickCall(aid, cy, fresh) {
    S.cSel = aid; S.cCy = cy || ""; S.cd = null; S.cf = { result: "", contact: null }; S.cKind = "renew"; S.phForm = false; S.chg = null;
    if (S.view !== "call") go("call"); else drawCall();
    window.scrollTo(0, 0);
    if (!S.face.has(aid)) faceLoad(aid);   // 顔とアカウントは会社の読み込みを待たずに並べて読む
    usersLoad();
    try { const d = await api("GET", `/api/mochica/cs/call/account/${encodeURIComponent(aid)}${fresh ? "?fresh=1" : ""}`); if (S.cSel === aid) { S.cd = d; drawCallPanel(); } }
    catch (e) { if (S.cSel === aid && $("csCP")) $("csCP").innerHTML = `<div class="card"><p class="empty">この会社を読めませんでした（${esc(e.message)}）。「読み直す」を押してください。</p></div>`; }
  }

  // ---------- 採用担当者の顔（MiiTel の録画から切り抜いた顔）と、その会社の MOCHICA のアカウント（2026-12-21 福井さん）----------
  //   顔は会社を開いたときに読む。AI が動いていて（管理者の設定）、顔がまだ無く、AI がまだ見ていない録画があれば、
  //   この画面で録画から絵を3枚取り → サーバーの AI に先方の人の顔の位置を聞き → ここで切り抜いて保存する。
  //   サーバーには動画から絵を取り出す道具が無いので、絵を取るのと切り抜くのはブラウザでやる。勝手に動くのは、1つの会社につき開いた最初の1回だけ
  S.face = new Map(); S.faceRun = new Set(); S.pplCtx = null;
  const fKey = (s) => String(s || "").normalize("NFKC").replace(/[\s　・.,，、()（）]/g, "").replace(/(さん|様|さま|殿)$/, "").toLowerCase();
  const fDate = (s) => (s && !Number.isNaN(Date.parse(s)) ? new Date(s).toLocaleDateString("ja-JP") : "");
  // Zoom の名前の札と SF の取引先責任者の名前を合わせる。札は「山田 太郎」「山田」「株式会社〇〇 山田太郎」などいろいろなので、どちらかがどちらかを含めば同じ人とみる
  function faceFor(name, faces, used) {
    const k = fKey(name); if (k.length < 2) return null;
    const f = faces.find((x) => { const fk = fKey(x.name); return !used.has(x.id) && fk.length >= 2 && (fk.includes(k) || k.includes(fk)); });
    if (f) used.add(f.id);
    return f || null;
  }
  function faceStatus(fd) {
    if (!fd) return "顔を読んでいます…";
    if (fd.err) return `顔を読めませんでした（${esc(fd.err)}）。`;
    if (fd.busy) return "MiiTel の録画から顔を探しています…（1分ほどかかります。ほかの操作はそのままできます）";
    const rest = (fd.videos || []).filter((v) => !v.scanned).length;
    const parts = [];
    if (fd.msg) parts.push(esc(fd.msg));
    if (!fd.ai && !(fd.faces || []).length) parts.push((fd.videos || []).length ? `この会社の MiiTel の録画が ${fd.videos.length} 本あります。録画から顔を探す AI は、まだ止めてあります（管理者の設定 MCCS_FACE_AI）。` : "");
    if (fd.ai && !(fd.videos || []).length && !(fd.faces || []).length) parts.push("この会社の MiiTel の録画（題名に会社名が入っているか、SF の取引先がこの会社の会議で、録画が SHOBO に届いているもの）が、まだありません。");
    if (fd.ai && rest && fd.left > 0) parts.push(`<button type="button" class="btn sm" data-act="c-frun">ほかの録画からも顔を探す（残り ${rest} 本）</button>`);
    if (fd.ai && rest && fd.left <= 0) parts.push("今日 AI が見られる録画の上限に達しました。明日また開いてください。");
    return parts.filter(Boolean).join(" ");
  }
  const faceAv = (f, name) => (f ? `<img class="face" src="${esc(f.img)}" alt="${esc(name || f.name || "")}の顔" title="${esc(`${f.name || name || ""}（${fDate(f.meeting_at)} の録画から）`)}" />`
    : `<span class="face none" aria-hidden="true">${esc(String(name || "").trim().slice(0, 1) || "?")}</span>`);
  const faceHide = (f) => (f ? `<button type="button" class="btn sm" data-act="c-fhide" data-id="${Number(f.id)}" title="違う人の顔・顔でないときに外します">顔を外す</button>` : "");
  function pplCard() {
    const x = S.pplCtx; if (!x) return "";
    const fd = S.face.get(x.aid); const faces = (fd && fd.faces) || []; const used = new Set();
    const rows = x.ppl.map((c) => ({ c, f: faceFor(c.name, faces, used) }));
    const row = ({ c, f }) => `<div class="row${c.left ? " gone" : ""}">${faceAv(f, c.name)}<span class="g"><b>${esc(c.name)}</b>${c.main ? ' <span class="chip ok">今の採用担当</span>' : ""}${c.front ? ` <span class="chip${c.left ? " grey" : ""}">${c.left ? "前の窓口" : "窓口"}</span>` : ""}${c.left ? ` <span class="chip grey">担当を外れた・${esc(c.p.reason)}</span>` : ""}${!c.sf ? ' <span class="chip grey">SF に無い人</span>' : ""} <small>${esc([c.dept, c.title].filter(Boolean).join("・"))}</small>${c.email ? ` <small>${esc(c.email)}</small>` : ""}${c.left ? ` <small>${esc(c.p.by_user)} ${dshort(c.p.left_at)}</small>` : ""}</span>
        ${c.left ? "" : c.phones.map((n) => telBtn(n, n, { id: c.ref, name: c.name })).join("")}${c.left ? `<button type="button" class="btn sm" data-act="c-gback" data-id="${Number(c.p.id)}" title="まちがえて外したときに戻します">戻す</button>` : `<button type="button" class="btn sm" data-act="c-gform" data-v="${esc(c.ref)}" title="異動・退職などで担当でなくなったとき">外れた・変わった</button>`}${!c.left && c.p && !c.p.sfid && (S.me.admin || nm(c.p.by_user) === nm(S.me.name)) ? `<button type="button" class="btn sm" data-act="c-grm" data-id="${Number(c.p.id)}" title="まちがえて足した人を外します">足したのを取り消す</button>` : ""}${faceHide(f)}</div>`;
    const rest = faces.filter((f) => !used.has(f.id));
    const st = faceStatus(fd);
    return `<section class="card" id="csPpl"><div class="card-t">採用担当者<small>顔は MiiTel の録画（Zoom）から・番号を押すと Zoom Phone でかかります</small></div><div class="ppl">
      ${x.pic ? `<p class="note${x.pic.k === "vacant" ? "" : " grey"}" style="margin:0">${esc(picText(x.pic))}</p>` : ""}
      ${rows.length ? rows.map(row).join("") : '<p class="cnt">SF に取引先責任者がいません。</p>'}
      ${S.chg ? chgForm(x) : '<div class="bar"><button type="button" class="btn sm" data-act="c-gform" data-v="">採用担当の変更を記録</button></div>'}
      ${rest.length ? `<p class="cnt" style="margin:6px 0 0">録画で見た人（SF の取引先責任者に同じ名前がいない人）</p>${rest.map((f) => `<div class="row">${faceAv(f, f.name)}<span class="g"><b>${esc(f.name || "名前の札なし")}</b> <small>${esc(fDate(f.meeting_at))} の録画</small></span>${faceHide(f)}</div>`).join("")}` : ""}
      ${x.phone ? `<div class="row"><span class="g"><b>会社の電話</b></span>${telBtn(x.phone, x.phone, { name: "会社の電話" })}</div>` : ""}
      ${(x.added || []).map((p) => `<div class="row"><span class="g"><b>${esc(p.who)}</b> <span class="chip grey">追加した番号</span>${p.memo ? ` <small>${esc(p.memo)}</small>` : ""} <small>${esc(p.by_user || "")} ${dshort(p.at)}</small></span>
        ${telBtn(p.number, p.number, { name: p.who })}${S.me.admin || nm(p.by_user) === nm(S.me.name) ? `<button type="button" class="btn sm" data-act="c-prm" data-id="${Number(p.id)}" title="打ちまちがい・使わなくなった番号を外します">外す</button>` : ""}</div>`).join("")}
      ${S.phForm ? `<div class="bar ph-add"><div class="f"><label for="csPNum">電話番号</label><input class="in" id="csPNum" type="tel" maxlength="30" placeholder="03-1234-5678" autocomplete="off" /></div>
        <div class="f"><label for="csPWho">だれの番号か</label><input class="in" id="csPWho" maxlength="40" placeholder="人事 山田さん・代表 など" /></div>
        <div class="f" style="flex:1 1 180px"><label for="csPMemo">メモ（任意）</label><input class="in" id="csPMemo" maxlength="200" placeholder="直通・つながりやすい時間 など" /></div>
        <button type="button" class="btn pri" data-act="c-padd">追加する</button><button type="button" class="btn" data-act="c-pform">やめる</button></div>`
        : `<div class="bar"><button type="button" class="btn sm" data-act="c-pform" title="SF に無い番号（直通・携帯など）を足すと、ここに出て押すとかけられます">電話番号を追加</button></div>`}
      ${st ? `<p class="cnt" style="margin:6px 0 0">${st}</p>` : ""}</div></section>`;
  }
  // SF の取引先責任者と、SHOBO で付けた印・足した人を1つの並びにする：今の採用担当 → SF の窓口 → ほか → 外れた人
  //   SHOBO で足した人が、あとで SF にも登録されたら（同じ名前）、二重に出さず1人にまとめる
  function pplMerge(contacts, people, frontId) {
    const rest = new Set(people || []), out = [], seen = new Set();
    const take = (f) => { for (const p of rest) if (f(p)) { rest.delete(p); return p; } return null; };
    const nums = (...a) => { const k = new Set(); return a.filter((n) => { const g = digits(n); if (!g || k.has(g)) return false; k.add(g); return true; }); };
    const mk = (c, p) => ({ cid: c ? c.Id : (p && p.sfid) || "", ref: p && !p.sfid ? `s:${p.id}` : c ? c.Id : `s:${p.id}`, sf: !!(c || p.sfid), name: c ? c.Name : p.name, dept: (c && c.Department) || (p && p.dept) || "", title: (c && c.Title) || (p && p.title) || "",
      email: (c && c.Email) || (p && p.email) || "", phones: nums(c && c.Phone, c && c.MobilePhone, p && p.phone), p, left: !!p && p.status === "left", main: !!p && p.status === "active" && p.main, front: !!c && !!frontId && c.Id === frontId });
    const list = (contacts || []).filter((c) => !seen.has(c.Id) && seen.add(c.Id)).map((c) => ({ c, p: take((p) => p.sfid && p.sfid === String(c.Id).slice(0, 15)) }));
    for (const x of list) out.push(mk(x.c, x.p || take((p) => !p.sfid && fKey(p.name) === fKey(x.c.Name))));
    for (const p of rest) out.push(mk(null, p));
    const rank = (c) => (c.left ? 3 : c.main ? 0 : c.front ? 1 : 2);
    return out.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map((x) => x.c);
  }
  // 採用担当の交代を入れる欄。SF は書きかえない（電話番号の追加と同じ）
  function chgForm(x) {
    const act = x.ppl.filter((c) => !c.left), from = S.chg.from || (act.length ? "" : "name");
    const o = (v, l, cur) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(l)}</option>`;
    const f = (id, label, max, type) => `<div class="f" data-on="new"><label for="${id}">${label}</label><input class="in" id="${id}" type="${type || "text"}" maxlength="${max}" autocomplete="off" /></div>`;
    return `<div class="chg" id="csGBox"><b>採用担当の変更を記録</b>
      <div class="bar"><div class="f"><label for="csGFrom">外れた人</label><select class="in" id="csGFrom">${o("", "（選んでください）", from)}${act.map((c) => o(c.ref, c.name, from)).join("")}${o("name", "一覧にいない人（名前を書く）", from)}${o("none", "外れた人はいない（今の担当だけ入れる）", from)}</select></div>
        <div class="f" data-on="name"><label for="csGFromN">外れた人の名前</label><input class="in" id="csGFromN" maxlength="60" autocomplete="off" /></div>
        <div class="f" data-on="why"><label for="csGWhy">理由</label><select class="in" id="csGWhy">${(S.data.leftReasons || []).map((v) => o(v, v, "")).join("")}</select></div>
        <div class="f"><label for="csGNext">後任</label><select class="in" id="csGNext">${o("unknown", "まだ分からない", "unknown")}${o("new", "新しい人を入れる")}${x.ppl.length ? o("pick", "もう出ている人") : ""}</select></div>
        <div class="f" data-on="pick"><label for="csGTo">後任の人</label><select class="in" id="csGTo">${o("", "（選んでください）", "")}${x.ppl.map((c) => o(c.ref, c.name + (c.left ? "（前の担当）" : ""), "")).join("")}</select></div></div>
      <div class="bar">${f("csGName", "新しい担当の名前", 60)}${f("csGDept", "部署（任意）", 60)}${f("csGTitle", "役職（任意）", 60)}${f("csGTel", "電話番号（任意）", 30, "tel")}${f("csGMail", "メール（任意）", 120, "email")}</div>
      <div class="f"><label for="csGMemo">メモ（任意）</label><input class="in" id="csGMemo" maxlength="500" placeholder="引き継ぎの様子・後任が決まる時期 など" /></div>
      <div class="bar"><button type="button" class="btn pri" data-act="c-gsave">記録する</button><button type="button" class="btn" data-act="c-gform" data-v="close">やめる</button><span class="cnt">SF の取引先責任者は変わりません。必要なら SF でも直してください。</span></div></div>`;
  }
  // 選んだものに合わせて、要る欄だけを出す（描き直さないので、書きかけの文字は消えない）
  function chgSync() {
    if (!$("csGBox")) return;
    const from = $("csGFrom").value, next = $("csGNext").value;
    const on = { name: from === "name", why: from !== "none", new: next === "new", pick: next === "pick" };
    document.querySelectorAll("#csGBox [data-on]").forEach((e) => { e.style.display = on[e.dataset.on] ? "" : "none"; });
  }
  // 交代を直したあと：表の印と、この画面の人の並びを合わせる。記録の書きかけは残す
  function chgDone(aid, j) {
    sameCo(aid).forEach((r) => { if (j.pic) r.pic = j.pic; else delete r.pic; });
    if (S.cSel !== aid || !S.cd) return;
    S.cd.people = j.people; S.chg = null; callKeep(drawCallPanel);
  }
  // その会社の MOCHICA のアカウント（「ユーザー」の画面と同じ、取り込んだ CSV）
  const A_COLS = [["mcid", "ログインID"], ["coid", "会社ID"], ["account", "LINE アカウント登録企業名"], ["plan", "現在利用プラン"], ["pay", "アカウント納品"], ["start", "有料開始月"], ["end", "有料終了月"], ["since", "作成日"]];
  function mcAcctCard() {
    const x = S.pplCtx; if (!x) return "";
    const u = S.users;
    const head = (cnt) => `<div class="card-t">MOCHICA のアカウント<small>CS管理の「ユーザー」（MOCHICA の管理画面の書き出し）から${cnt}</small></div>`;
    if (!u) return `<section class="card" id="csMcA">${head("")}<p class="cnt">${S.usersErr ? `読めませんでした（${esc(S.usersErr)}）。開き直してください。` : "読んでいます…"}</p></section>`;
    const rows = (u.rows || []).filter((r) => r.aid === x.aid);
    const cell = (r, k) => (k === "since" ? esc(jd(r[k])) : k === "start" || k === "end" ? esc(String(r[k] || "").replace("-", "/")) : esc(r[k]));
    return `<section class="card" id="csMcA">${head(`・${rows.length}件`)}
      ${rows.length ? `<div class="tblw"><table class="t"><thead><tr>${A_COLS.map(([, l]) => `<th>${l}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${A_COLS.map(([k]) => `<td>${cell(r, k)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
        : `<p class="cnt">${u.noCsv ? "顧客リストの CSV がまだありません。顧客リストの画面で MOCHICA の利用企業一覧を取り込むと、ここに出ます。" : "この会社のアカウントは、取り込んだ CSV にありません。"}</p>`}</section>`;
  }
  // カードだけ描き直す（記録の欄に書きかけの文字を消さない）
  function cardRedraw(id, html) { const el = $(id); if (el && S.pplCtx && S.pplCtx.aid === S.cSel) keepPh(() => { el.outerHTML = html; }); }
  // 番号の追加欄に書きかけの文字は、カードを描き直しても消さない（顔が後から届いたとき・結果を選び直したとき）
  const PH_IDS = ["csPNum", "csPWho", "csPMemo", "csGFrom", "csGFromN", "csGWhy", "csGNext", "csGTo", "csGName", "csGDept", "csGTitle", "csGTel", "csGMail", "csGMemo"];
  function keepPh(fn) {
    const keep = PH_IDS.map((k) => ($(k) || {}).value || "");
    const ed = $("csCEd"), edId = ed && ed.dataset.id;   // 直している途中の欄も、描き直しで消さない
    fn();
    const slot = edId && document.querySelector(`#csCP [data-call="${edId}"]`); if (slot) slot.appendChild(ed);
    PH_IDS.forEach((k, i) => { const e = $(k); if (e && keep[i]) e.value = keep[i]; });
    chgSync();
  }
  let usersP = null;
  function usersLoad() {
    if (S.users || usersP) return;
    S.usersErr = "";
    usersP = api("GET", "/api/mochica/cs/users").then((j) => { S.users = j; }).catch((e) => { S.usersErr = e.message; })
      .finally(() => { usersP = null; cardRedraw("csMcA", mcAcctCard()); });
  }
  async function faceLoad(aid, msg) {
    try { const j = await api("GET", `/api/mochica/cs/faces/${encodeURIComponent(aid)}`); S.face.set(aid, { ...j, msg: msg || "" }); }
    catch (e) { S.face.set(aid, { faces: [], videos: [], err: e.message }); }
    if (S.cSel === aid) cardRedraw("csPpl", pplCard());
    const fd = S.face.get(aid);
    if (fd.ai && !(fd.faces || []).length && fd.left > 0 && !S.faceRun.has(aid) && (fd.videos || []).some((v) => !v.scanned)) faceRun(aid);
  }
  async function faceRun(aid) {
    const fd = S.face.get(aid); if (!fd || fd.busy) return;
    S.faceRun.add(aid);
    const v = (fd.videos || []).find((x) => !x.scanned); if (!v) return;
    fd.busy = true; fd.msg = ""; if (S.cSel === aid) cardRedraw("csPpl", pplCard());
    let msg = "";
    try {
      const frames = await grabFrames(v.id);
      const hint = S.pplCtx && S.pplCtx.aid === aid ? S.pplCtx.ppl.map((c) => c.name) : [];
      const j = await api("POST", `/api/mochica/cs/faces/${encodeURIComponent(aid)}/find`, { meeting: v.id, frames: frames.map((f) => f.url), hint });
      const items = [];
      for (const f of j.faces || []) { const img = cropFace(frames[f.frame], f.box); if (img) items.push({ name: f.name, img }); }
      if (items.length) await api("POST", `/api/mochica/cs/faces/${encodeURIComponent(aid)}`, { meeting: v.id, meetingAt: j.meetingAt || v.at, items });
      msg = j.already ? "" : items.length ? `${fDate(v.at)} の録画から ${items.length} 人の顔を取りました。` : `${fDate(v.at)} の録画には、先方の人の顔がはっきり写っていませんでした。`;
    } catch (e) { msg = `${fDate(v.at)} の録画から顔を取れませんでした（${e.message}）。`; }
    fd.busy = false;
    await faceLoad(aid, msg);
  }
  // 録画の再生の部品（hls.js）は、顔を探すときにだけ読む（ほかの画面と同じ置き場）
  let hlsP = null;
  const loadHls = () => (window.Hls ? Promise.resolve() : (hlsP ||= new Promise((ok, ng) => {
    const s = document.createElement("script"); s.src = "https://cdn.jsdelivr.net/npm/hls.js@1"; s.onload = ok;
    s.onerror = () => { hlsP = null; ng(new Error("録画を読む部品を読めませんでした")); }; document.head.appendChild(s);
  })));
  const once = (el, ev, ms) => new Promise((ok, ng) => {
    const h = () => { clearTimeout(t); ok(); };
    const t = setTimeout(() => { el.removeEventListener(ev, h); ng(new Error("録画の読み込みが止まりました")); }, ms);
    el.addEventListener(ev, h, { once: true });
  });
  // 録画の 20%・45%・70% のところの絵を取る（会議の始めと終わりは、まだ顔が出ていない・画面共有のことが多いので外す）
  async function grabFrames(vid) {
    await loadHls();
    if (!window.Hls || !window.Hls.isSupported()) throw new Error("このブラウザでは録画を読めません");
    const v = document.createElement("video"); v.muted = true; v.playsInline = true; v.preload = "auto";
    v.style.cssText = "position:fixed;left:-9999px;top:0;width:4px;height:4px;opacity:0;pointer-events:none"; document.body.appendChild(v);
    const hls = new window.Hls({ maxBufferLength: 8, maxMaxBufferLength: 16 });
    let fatal = ""; hls.on(window.Hls.Events.ERROR, (_, d) => { if (d && d.fatal) fatal = d.details || "error"; });
    try {
      hls.loadSource(`/api/mochica/miitel/video/${encodeURIComponent(vid)}.m3u8`); hls.attachMedia(v);
      await once(v, "loadedmetadata", 45000);
      const dur = v.duration; if (!(dur > 5)) throw new Error("録画の長さが分かりません");
      const out = [];
      for (const p of [0.2, 0.45, 0.7]) {
        if (fatal) throw new Error(`録画を読めませんでした（${fatal}）`);
        v.currentTime = dur * p; await once(v, "seeked", 45000);
        if (v.readyState < 2) await once(v, "loadeddata", 15000).catch(() => {});
        await new Promise((r) => setTimeout(r, 200));
        const w = v.videoWidth, h = v.videoHeight; if (!w || !h) continue;
        const k = Math.min(1, 1280 / w); const c = document.createElement("canvas"); c.width = Math.round(w * k); c.height = Math.round(h * k);
        c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
        out.push({ c, url: c.toDataURL("image/jpeg", 0.72) });
      }
      if (!out.length) throw new Error("録画から絵を取れませんでした");
      return out;
    } finally { try { hls.destroy(); } catch {} v.remove(); }
  }
  // AI が返した顔の箱（0〜1000 の [上, 左, 下, 右]）を、少し広げた正方形で切り抜き、160×160 の小さな絵にする
  function cropFace(fr, b) {
    if (!fr || !Array.isArray(b)) return null;
    const W = fr.c.width, H = fr.c.height; const [y0, x0, y1, x1] = b.map((n) => n / 1000);
    const side = Math.min(Math.max((x1 - x0) * W, (y1 - y0) * H) * 1.5, W, H);
    if (side < 24) return null;
    const sx = Math.max(0, Math.min(W - side, (x0 + x1) / 2 * W - side / 2)), sy = Math.max(0, Math.min(H - side, (y0 + y1) / 2 * H - side / 2));
    const c = document.createElement("canvas"); c.width = c.height = 160;
    c.getContext("2d").drawImage(fr.c, sx, sy, side, side, 0, 0, 160, 160);
    return c.toDataURL("image/jpeg", 0.8);
  }
  function drawCall() {
    // 会社を選ばずに開いた（#call を直に開いた・読み直した）ときは、更新管理へ
    if (!S.cSel) return go("renew");
    const i = S.cList.findIndex((x) => x.aid === S.cSel && x.cy === S.cCy), n = S.cList.length;
    const step = (x, label) => (x ? `<button type="button" class="btn" data-act="c-go" data-aid="${esc(x.aid)}" data-cy="${esc(x.cy)}">${label}</button>` : "");
    $("csView").innerHTML = `
      <div class="bar"><button type="button" class="btn" data-act="c-back">${BACK}更新管理に戻る</button>
        ${i >= 0 && n > 1 ? `<span class="cnt">更新管理の表の ${i + 1} / ${n} 社目</span>${step(S.cList[i - 1], "前の会社")}${step(S.cList[i + 1], "次の会社")}` : ""}</div>
      <div class="cl-p" id="csCP"></div>`;
    drawCallPanel();
  }
  // 右側：その会社の今の状態と、これまでのやり取り
  function drawCallPanel() {
    const el = $("csCP"); if (!el) return;
    if (!S.cSel) return;
    const d = S.cd; const rr = cRow() || {};
    if (!d) { el.innerHTML = `<div class="card"><p class="empty">${esc(rr.name || nameOf(S.cSel))} を読んでいます…（SF のオンボーディングと活動を読みます）</p></div>`; return; }
    const r = d.row, o = d.sf.onbs[0] || null, cs = d.cs || {}, base = S.data.sfBase || "";
    const end = rr.end || "", rd = renewDay(end, r.renew), left = daysTo(rd), RS = d.results || {}, KD = d.kinds || {};
    const kv = (list) => { const l = list.filter(([, v]) => v != null && v !== ""); return l.length ? `<dl class="kv">${l.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : `<p class="cnt">SF に入っていません。</p>`; };
    const txt = (t, v) => (v ? `<section class="card"><div class="card-t">${esc(t)}</div><div class="txt">${esc(v)}</div></section>` : "");
    const n = (v) => (v == null || v === "" ? "" : String(v));
    const csName = o ? ((o.after_onboarding_CS__r || {}).Name || (o.CS_representative__r || {}).Name || "") : "";
    // 先方の人：窓口（フロント担当）を先に、そのあと取引先責任者。会社の電話も
    const ppl = pplMerge(d.sf.contacts, d.people, o && o.front_PIC__c);
    // 採用担当者のカードと MOCHICA のアカウントのカードは、顔やアカウントが後から届いたときにそこだけ描き直す（記録の入力中の文字を消さないため）
    S.pplCtx = { aid: d.aid, ppl, pic: rr.pic, phone: r.phone, added: d.phones || [] };
    const cf = S.cf; const keys = (d.resultKeys || {})[S.cKind] || [];
    // これまでのやり取り：SF の活動・予定、SHOBO の架電と記録、カレンダーの予定をまとめて新しい順に
    const mineTask = new Set(d.calls.map((x) => x.sf_task_id).filter(Boolean));
    const tl = [
      ...d.sf.tasks.filter((t) => !mineTask.has(t.Id)).map((t) => ({ at: t.ActivityDate || t.CreatedDate, who: (t.Owner || {}).Name || "", src: "SF 活動", title: t.Subject || "", body: t.Description || "" })),
      ...d.sf.events.map((e) => ({ at: e.StartDateTime, who: (e.Owner || {}).Name || "", src: "SF 予定", title: e.Subject || "", body: "" })),
      ...d.calls.map((x) => ({ at: x.at, who: x.by_user, src: "架電", call: x, title: `${KD[x.kind] || ""}：${RS[x.result] || x.result}${x.sched_at ? `（${dt(x.sched_at)}）` : ""}`, body: [x.contact && `相手：${x.contact}`, x.next_at && `次にかける：${dt(x.next_at)}`, x.memo].filter(Boolean).join("\n") })),
      ...d.history.map((h) => ({ at: h.at, who: h.by_user, src: "CS管理", title: { memo: "メモ", edit: "変更", task: "タスク", voice: "要望", import: "取り込み", mail: "メール" }[h.kind] || "記録", body: h.body })),
      ...d.cal.map((e) => ({ at: e.start, who: e.who, src: "カレンダー", title: e.title, body: "" })),
    ].filter((x) => x.at).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const today = ymdOf(new Date());
    const lastCall = d.calls.find((x) => !x.undone);   // かけ直しの予定が生きているのは、いちばん新しい記録だけ
    const calCtl = (c) => (c !== lastCall || !c.next_at || new Date(c.next_at) <= new Date() ? "" : c.cal_event_id ? '<span class="chip ok">カレンダーに入れた</span>'
      : `${c.cal_err ? `<span class="chip bad" title="${esc(c.cal_err)}">カレンダーに入っていない</span>` : ""}${S.me.admin || nm(c.by_user) === nm(S.me.name) ? `<button type="button" class="btn sm" data-act="c-cal" data-id="${c.id}">カレンダーに入れる</button>` : ""}`);
    const tlRow = (x) => {
      const c = x.call; const undone = c && c.undone;
      const ctl = c && !undone ? `${c.sf_task_id && !c.sf_err ? '<span class="chip ok">SF に残した</span>' : c.sf_err ? `<span class="chip bad" title="${esc(c.sf_err)}">${c.sf_task_id ? "SF は直す前のまま" : "SF に書けていない"}</span><button type="button" class="btn sm" data-act="c-retry" data-id="${c.id}">SF に書き直す</button>` : ""}${calCtl(c)}
        ${S.me.admin || nm(c.by_user) === nm(S.me.name) ? `<button type="button" class="btn sm" data-act="c-edit" data-id="${c.id}" title="日時とメモを直します（SF の活動も直ります）">直す</button>` : ""}${(S.me.admin || nm(c.by_user) === nm(S.me.name)) && ymdOf(new Date(c.at)) === today ? `<button type="button" class="btn sm" data-act="c-undo" data-id="${c.id}">取り消す</button>` : ""}` : undone ? '<span class="chip grey">取り消し済み</span>' : "";
      return `<div class="tl-i" style="${undone ? "opacity:.5" : ""}"><div class="w"><b>${String(x.at).length > 10 ? dt(x.at) : jd(x.at)}</b>${esc(x.who)}</div>
        <div class="b"${c ? ` data-call="${c.id}"` : ""}><div class="hd"><span class="chip ${x.src === "架電" ? "" : x.src === "カレンダー" ? "ok" : "grey"}">${esc(x.src)}</span>${esc(x.title)}${ctl}</div>${x.body ? `<div class="txt">${esc(x.body)}</div>` : ""}</div></div>`;
    };
    const exp = n(o && o.expectation__c).replace(/;/g, "・");
    keepPh(() => { el.innerHTML = `
      <div class="cl-h">
        ${rd ? `<span class="cl-days ${heat(left)}"><b>${left == null ? "—" : Math.abs(left)}</b><span>${left < 0 ? "更新日を過ぎて（日）" : "更新まで（日）"}</span></span>` : ""}
        <h2>${esc(d.name)}</h2>
        ${rd ? `<span class="chip">更新 ${jd(rd)}${end ? `（有料終了 ${esc(ym(end))}）` : ""}${r.renewStage ? `・SF ${esc(r.renewStage)}` : ""}</span>` : ""}
        ${o ? `<span class="chip grey">${esc(o.Onboarding_Process__c || "オンボーディング")}</span>` : '<span class="chip warn">オンボーディングなし（活動は取引先に残します）</span>'}
        ${o && o.healthscore__c ? `<span class="chip ok">ヘルススコア ${esc(o.healthscore__c)}</span>` : ""}
        ${end ? `<span class="chip">更新管理：${esc(rnOf(rr))}</span>${rr.rn && KK[rr.rn.kakudo] ? `<span class="chip ${KK[rr.rn.kakudo]}">確度 ${esc(rr.rn.kakudo)}</span>` : ""}` : ""}
        ${picChip(rr)}
        ${r.id && base ? `<a class="btn sm" href="${esc(base)}/${esc(r.id)}" target="_blank" rel="noopener">取引先</a>` : ""}${o && base ? `<a class="btn sm" href="${esc(base)}/${esc(o.Id)}" target="_blank" rel="noopener">オンボーディング</a>` : ""}
        <button type="button" class="btn sm" data-act="open" data-aid="${esc(d.aid)}">CS管理の詳細</button>
      </div>
      ${d.sf.err ? `<p class="note">SF を読めませんでした（${esc(d.sf.err)}）。SHOBO にある分だけ出しています。</p>` : ""}
      <div class="g3">
        <section class="card"><div class="card-t">契約</div>${kv([["プラン", n(o && (o.MOCHICA_plan__c || o.Plan__c))], ["課金開始", jd(o && o.fix_billing_start_date__c)], ["有料稼働", o && (o.Paid_operation_start_2__c || o.Paid_operation_end2__c) ? `${jd(o.Paid_operation_start_2__c)}〜${jd(o.Paid_operation_end2__c)}` : ""],
          ["取引開始", jd(r.since)], ["直近の受注", r.won ? `${jd(r.won)}${r.wonType ? `（${r.wonType}）` : ""}` : ""], ["営業担当", n(o && (o.winopp_owner__c || o.RIsalesname__c)) || r.sfOwner]])}</section>
        <section class="card"><div class="card-t">採用の状況<small>SF のオンボーディング</small></div>${kv([["目標採用人数", n(o && o.hiring_target2__c)], ["エントリー数", n(o && o.WEB_entry_num__c)], ["内定出し", n(o && o.num_job_offers_made__c)], ["内定承諾", n(o && o.num_offer_acceptances__c)], ["総接触数", n(o && o.total_num_contacts2__c)], ["採用手法", n(o && o.Recruitment_method__c)]])}</section>
        <section class="card"><div class="card-t">関係</div><div class="f" style="margin-bottom:6px"><label for="csCOwner">CS担当</label><select class="in" id="csCOwner"><option value="">${csName ? `（未定。SF では ${esc(csName)}）` : "（未定）"}</option>${[...new Set([...(S.data.members || []), rr.owner].filter(Boolean))].map((v) => `<option${v === rr.owner ? " selected" : ""}>${esc(v)}</option>`).join("")}</select></div>${kv([["確度", cs.rank], ["フェーズ", cs.phase], ["期待すること", exp], ["新しい目標", n(o && o.new_goal__c)], ["最終フォロー", jd(o && o.Last_follow_date__c)], ["決算月", jd(o && o.Closing_month__c)], ["予算検討月", jd(o && o.Budget_month__c)], ["検討月", n(o && o.Field27__c)], ["予算決定時期", n(o && o.Field28__c)]])}</section>
      </div>
      <div class="g2">${txt("CS への引き継ぎ（営業から）", o && o.memo__c)}${txt("申し送り事項", o && o.message_sending__c)}${txt("顧客へのヒアリング内容", o && o.hearing_memo__c)}${txt("次のステップ", o && o.nextaction__c)}
      ${txt("初回利用時の課題", o && o.used_memo__c)}${[1, 2, 3, 4].map((i) => txt(`OBフェーズ${i}での状況`, o && o[`ob${i}_memo__c`])).join("")}${txt("CS管理のメモ", cs.memo)}</div>
      ${S.me.mail && window.McCsMail ? window.McCsMail.card(end, { aid: d.aid, api, toast, me: S.me }) : ""}
      ${pplCard()}${mcAcctCard()}
      <section class="card" id="csCF"><div class="card-t">記録する<small>${esc(KD[S.cKind] || "更新架電")}・SF の${o ? "オンボーディング" : "取引先"}に「日付_電話_名前」で残ります</small></div>
        <div class="rs">${keys.map((k) => `<button type="button" data-act="c-res" data-v="${k}" class="${cf.result === k ? "on" : ""}">${esc(RS[k])}</button>`).join("")}</div>
        <div class="bar">
          ${cf.result === "sched" ? `<div class="f"><label for="csCSched">決まった日時</label>${dhIn("csCSched", "決まった時刻")}</div>` : ""}
          ${["later", "absent", "callback", "talked"].includes(cf.result) ? `<div class="f"><label for="csCNext">かけ直す日時${cf.result === "later" ? "" : "（決めたときだけ）"}</label>${dhIn("csCNext", "かけ直す時刻", "csCNextN")}<small class="cnt" id="csCNextN">自分の Google カレンダーにも入ります（15分）</small></div>` : ""}
          <div class="f" style="flex:1 1 200px"><label for="csCWho">話した相手</label><select class="in" id="csCWho"><option value="">（選ばない）</option>${ppl.map((c) => `<option value="${esc(c.ref)}"${cf.contact && cf.contact.id === c.ref ? " selected" : ""}>${esc(c.name)}${c.left ? "（前の担当）" : ""}</option>`).join("")}${phOpts(d.phones)}</select></div></div>
        <textarea class="in" id="csCMemo" rows="3" maxlength="2000" placeholder="話したこと（更新の意向・困りごと・次にやること）"></textarea>
        <div class="bar"><button type="button" class="btn pri" data-act="c-save" data-v="next">記録して次の会社へ</button><button type="button" class="btn" data-act="c-save">記録する</button><span class="cnt" id="csCDialed">${cf.contact ? `かけた相手：${esc(cf.contact.name || "")} ${esc(cf.contact.phone || "")}` : ""}</span></div></section>
      <section class="card"><div class="card-t">これまでのやり取り<small>SF の活動・予定、SHOBO の架電と記録、カレンダー</small></div>
        <div class="tl">${tl.length ? tl.slice(0, S.cTlN || 40).map(tlRow).join("") : '<p class="empty">まだやり取りの記録がありません。</p>'}</div>
        ${tl.length > (S.cTlN || 40) ? `<button type="button" class="btn sm" data-act="c-more">さらに出す（ほか ${tl.length - (S.cTlN || 40)} 件）</button>` : ""}</section>
      ${d.voices.length || d.tasks.length ? `<section class="card"><div class="card-t">未対応の要望・タスク</div>
        ${d.voices.map((v) => `<div class="row"><span class="chip ${v.kind === "要望" ? "" : "warn"}">${esc(v.kind)}</span><span class="g">${esc(v.title)}</span><small>${dshort(v.created_at)}</small></div>`).join("")}
        ${d.tasks.map((t) => `<div class="row"><span class="chip grey">タスク</span><span class="g">${esc(t.title)}</span><small>${esc(t.assignee)}</small>${dueChip(t.due)}</div>`).join("")}</section>` : ""}
      ${d.sf.opps.length ? `<section class="card"><div class="card-t">契約の流れ<small>SF の商談</small></div>${d.sf.opps.map((p) => `<div class="row"><span class="g">${esc(p.Name)}</span><span class="chip grey">${esc((p.RecordType || {}).Name || "")}</span><small>${esc(p.StageName)}</small><small>${jd(p.CloseDate)}</small>${p.Amount != null ? `<small>${Number(p.Amount).toLocaleString("ja-JP")}円</small>` : ""}</div>`).join("")}</section>` : ""}`; });
  }
  // 「話した相手」の候補に、追加した番号も出す（値は「p:番号の id」。SF の取引先責任者ではないので、相手の名前と番号だけ残す）
  const phOpts = (list) => (list || []).map((p) => `<option value="p:${Number(p.id)}"${S.cf.contact && !S.cf.contact.id && digits(S.cf.contact.phone) === digits(p.number) ? " selected" : ""}>${esc(p.who)}（${esc(p.number)}）</option>`).join("");
  // 日時は「日付」と「時」だけで選ぶ（2026-12-23 福井さん）。分まで選ぶ手間をなくすため。
  // 1つの日時欄のきざみを1時間にするだけだと、ブラウザによって分の欄が残るので、欄を分けている
  // v：いま入っている日時（「2026-12-24T14:30」の形）。前に分まで入れた記録は、勝手に時刻が変わらないよう、その時刻も選べるまま残す
  const dhIn = (id, label, note, v = "") => `<div class="dh"><input class="in" id="${id}" type="date" value="${v.slice(0, 10)}"${note ? ` aria-describedby="${note}"` : ""} /><select class="in" id="${id}H" aria-label="${label}"><option value="">時刻</option>${v && v.slice(14, 16) !== "00" ? `<option value="${v.slice(11, 16)}" selected>${Number(v.slice(11, 13))}時${v.slice(14, 16)}分</option>` : ""}${Array.from({ length: 24 }, (_, i) => (i + 7) % 24).map((h) => `<option value="${String(h).padStart(2, "0")}"${v.slice(11) === `${String(h).padStart(2, "0")}:00` ? " selected" : ""}>${h}時</option>`).join("")}</select></div>`;
  const dhRaw = (id) => [($(id) || {}).value || "", ($(id + "H") || {}).value || ""];
  const dhVal = (id) => { const [d, h] = dhRaw(id); return d && h ? `${d}T${h.includes(":") ? h : `${h}:00`}` : ""; };
  const dhSet = (id, [d, h]) => { if ($(id)) { $(id).value = d; $(id + "H").value = h; } };
  const dhHalf = (id) => { const [d, h] = dhRaw(id); if (!d === !h) return false; $(d ? id + "H" : id).focus(); toast(d ? "時刻も選んでください。" : "日付も選んでください。", true); return true; };
  async function saveCall(btn, goNext) {
    const aid = S.cSel; if (!aid) return;
    const cf = S.cf; if (!cf.result) return toast("架電の結果を選んでください。", true);
    // 片方だけ選んだまま記録すると、日時が無かったことになってしまうので、先に止めて知らせる
    if (dhHalf("csCSched") || dhHalf("csCNext")) return;
    const d = S.cd; const wid = ($("csCWho") || {}).value || "";
    const pp = /^p:\d+$/.test(wid) ? (d.phones || []).find((p) => `p:${p.id}` === wid) || null : null;
    const pc = wid && !pp ? (S.pplCtx.ppl.find((c) => c.ref === wid) || null) : null;
    const contact = pp ? { id: "", name: pp.who, phone: pp.number } : pc ? { id: pc.cid, name: pc.name, phone: cf.contact && cf.contact.id === pc.ref ? cf.contact.phone : pc.phones[0] || "" } : cf.contact || {};
    // cycle：更新管理のどの行（更新月）から開いたか。記録で進める段階は、その行のもの
    const body = { aid, kind: S.cKind, cycle: S.cCy, result: cf.result, sched_at: dhVal("csCSched"), next_at: dhVal("csCNext"), memo: ($("csCMemo") || {}).value || "", contact };
    await busy(btn, async () => {
      const j = await api("POST", "/api/mochica/cs/call/log", body);
      // 更新管理の表の進捗も、読み直さずにその場で合わせる
      if (j.stage) { const rr = (j.stage.cycle && S.rnBy.get(aid + "|" + j.stage.cycle)) || cRow(); if (rr) rr.rnStage = j.stage.to; }
      const st = j.stage ? `更新管理を「${j.stage.to}」に進めました。` : "";
      const cl = j.cal ? (j.cal.at && j.cal.ok ? `かけ直し（${dt(j.cal.at)}）を Google カレンダーに入れました。` : j.cal.err || "") : "";
      const calBad = !!(j.cal && !j.cal.ok);
      if (j.sf && j.sf.ok) toast(`記録しました（SF の${j.sf.where || "オンボーディング"}にも残しました）。${st}${cl}`, calBad); else toast(`記録しました。${st}${cl}${(j.sf && j.sf.err) || ""}`, calBad || !(j.sf && j.sf.dup));
      const i = S.cList.findIndex((x) => x.aid === aid && x.cy === S.cCy);
      const nx = goNext && i >= 0 ? S.cList[i + 1] : null;
      if (nx) return pickCall(nx.aid, nx.cy);
      if (goNext) toast("更新管理の表の最後の会社です。");
      await pickCall(aid, S.cCy);
    });
  }
  // 記録した日時・メモを、その場で直す（2026-12-23 福井さん「アポとった後に修正できるように」）
  const jstField = (t) => (t ? new Date(new Date(t).getTime() + 9 * 3600e3).toISOString().slice(0, 16) : "");
  function openEdit(id) {
    const old = $("csCEd"); if (old) { const same = old.dataset.id === String(id); old.remove(); if (same) return; }
    const c = S.cd && S.cd.calls.find((x) => String(x.id) === String(id)); const slot = document.querySelector(`#csCP [data-call="${Number(id)}"]`);
    if (!c || !slot) return;
    const isS = c.result === "sched", isN = ["later", "absent", "callback", "talked"].includes(c.result);
    slot.insertAdjacentHTML("beforeend", `<div id="csCEd" data-id="${Number(id)}" style="margin-top:8px">
      ${isS || isN ? `<div class="bar"><div class="f"><label for="csCEdAt">${isS ? "決まった日時" : "かけ直す日時"}</label>${dhIn("csCEdAt", isS ? "決まった時刻" : "かけ直す時刻", "", jstField(isS ? c.sched_at : c.next_at))}</div></div>` : ""}
      <div class="f"><label for="csCEdMemo">メモ</label><textarea class="in" id="csCEdMemo" rows="3" maxlength="2000">${esc(c.memo)}</textarea></div>
      <div class="bar"><button type="button" class="btn pri" data-act="c-esave" data-id="${Number(id)}">直して保存</button><button type="button" class="btn" data-act="c-edit" data-id="${Number(id)}">やめる</button></div></div>`);
    ($("csCEdAt") || $("csCEdMemo")).focus();
  }
  async function saveEdit(b) {
    const c = S.cd && S.cd.calls.find((x) => String(x.id) === b.dataset.id); if (!c) return;
    if (dhHalf("csCEdAt")) return;
    const at = $("csCEdAt"), body = { memo: $("csCEdMemo").value };
    if (at) body[c.result === "sched" ? "sched_at" : "next_at"] = dhVal("csCEdAt");
    await busy(b, async () => {
      const j = await api("POST", `/api/mochica/cs/call/${c.id}/edit`, body);
      if (!j.changed) { $("csCEd")?.remove(); return toast("変わったところはありませんでした"); }
      const bad = !!((j.sf && !j.sf.ok) || (j.cal && !j.cal.ok));
      toast("直しました。" + (j.sf ? (j.sf.ok ? "SF の活動も直しました。" : j.sf.err) : "") + (j.cal ? (j.cal.ok ? "Google カレンダーのかけ直しの予定も直しました。" : j.cal.err || "") : ""), bad);
      await pickCall(S.cSel, S.cCy);
    });
  }
  // 架電の記録の書きかけ（メモ・日時・相手）を残したまま、画面を描き直す
  function callKeep(fn) {
    const keep = { memo: ($("csCMemo") || {}).value || "", sched: dhRaw("csCSched"), next: dhRaw("csCNext"), who: ($("csCWho") || {}).value || "" };
    fn();
    if ($("csCMemo")) $("csCMemo").value = keep.memo; dhSet("csCSched", keep.sched); dhSet("csCNext", keep.next);
    const w = $("csCWho"); if (w && keep.who && [...w.options].some((x) => x.value === keep.who)) w.value = keep.who;
  }
  async function onCall(a, b, v, ev) {
    // 採用担当の交代（2026-12-24 福井さん）
    if (a === "c-gform") {
      PH_IDS.filter((k) => k.startsWith("csG")).forEach((k) => { const e = $(k); if (e) e.value = ""; });
      S.chg = v === "close" ? null : { from: v || "" }; cardRedraw("csPpl", pplCard()); chgSync();
      const e = $("csGBox"); if (e) { e.scrollIntoView({ block: "nearest" }); (v ? $("csGWhy") : $("csGFrom")).focus(); }
      return;
    }
    if (a === "c-gsave") {
      const g = (k) => ($(k) || {}).value || "", from = g("csGFrom"), next = g("csGNext"), aid = S.cSel;
      if (!from) return toast("外れた人を選んでください（いなければ「外れた人はいない」）。", true);
      const nameOfRef = (ref) => (S.pplCtx.ppl.find((c) => c.ref === ref) || {}).name || "";
      const body = { from: from === "none" ? null : from === "name" ? { ref: "name", name: g("csGFromN") } : { ref: from, name: nameOfRef(from) }, reason: g("csGWhy"), next, memo: g("csGMemo"),
        to: next === "pick" ? { ref: g("csGTo"), name: nameOfRef(g("csGTo")) } : null, person: next === "new" ? { name: g("csGName"), dept: g("csGDept"), title: g("csGTitle"), phone: g("csGTel"), email: g("csGMail") } : null };
      return busy(b, async () => { const j = await api("POST", `/api/mochica/cs/people/${encodeURIComponent(aid)}/change`, body); toast(j.pic && j.pic.k === "vacant" ? "記録しました。更新管理の表に「後任未確認」と出ます。" : "採用担当の変更を記録しました。"); chgDone(aid, j); });
    }
    if (a === "c-gback" || a === "c-grm") {
      if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = a === "c-gback" ? "もう一度押すと戻す" : "もう一度押すと外す"; return; }
      const aid = S.cSel;
      return busy(b, async () => { const j = await api("POST", `/api/mochica/cs/people/${b.dataset.id}/${a === "c-gback" ? "back" : "remove"}`); toast(a === "c-gback" ? "担当に戻しました。" : "足した人を外しました。"); chgDone(aid, j); });
    }
    // ワンボタンの日程調整メール・更新見積もり。画面は mccsmail.js。宛先の候補は、上の採用担当者のカードと同じ並びを渡す
    if (a === "c-mail") {
      if (!S.cd || S.cd.aid !== S.cSel) return toast("会社を読み込んでいます。表示が変わってから、もう一度押してください。", true);   // 見えている会社と、選んだ会社がずれている間は開かない
      return window.McCsMail.open({ kind: v, aid: S.cd.aid, cycle: (cRow() || {}).end || "", name: S.cd.name, api, toast });
    }
    if (a === "c-mailx") return window.McCsMail.act(b);
    if (a === "c-edit") return openEdit(b.dataset.id);
    if (a === "c-esave") return saveEdit(b);
    if (a === "c-back") return go("renew");
    if (a === "c-go") return pickCall(b.dataset.aid, b.dataset.cy);
    if (a === "c-more") { S.cTlN = (S.cTlN || 40) + 60; return drawCallPanel(); }
    if (a === "c-dial") { S.cf.contact = { id: b.dataset.cid, name: b.dataset.cname, phone: b.dataset.cphone }; const w = $("csCWho"); const pp = !b.dataset.cid && S.cd && (S.cd.phones || []).find((p) => digits(p.number) === digits(b.dataset.cphone)); if (w && (b.dataset.cid || pp)) w.value = b.dataset.cid || `p:${pp.id}`; const k = $("csCDialed"); if (k) k.textContent = `かけた相手：${b.dataset.cname} ${b.dataset.cphone}`; return; }   // リンクの動き（Zoom Phone を開く）は止めない
    if (a === "c-res") {
      // 書きかけのメモ・日時は残したまま、結果だけ変える
      callKeep(() => { S.cf.result = S.cf.result === v ? "" : v; drawCallPanel(); });
      const f = $("csCSched") || $("csCNext"); if (f && !f.value) f.focus();
      return;
    }
    if (a === "c-save") return saveCall(b, v === "next");
    if (a === "c-retry") return busy(b, async () => { const j = await api("POST", `/api/mochica/cs/call/${b.dataset.id}/sf-retry`); toast(j.sf && j.sf.ok ? "SF に書きました" : (j.sf && j.sf.err) || "書けませんでした", !(j.sf && j.sf.ok)); await pickCall(S.cSel, S.cCy); });
    if (a === "c-cal") return busy(b, async () => { const j = await api("POST", `/api/mochica/cs/call/${b.dataset.id}/cal-retry`); const good = !!(j.cal && j.cal.ok); toast(good ? "Google カレンダーに入れました" : (j.cal && j.cal.err) || "入れられませんでした", !good); await pickCall(S.cSel, S.cCy); });
    if (a === "c-undo") return busy(b, async () => { const j = await api("POST", `/api/mochica/cs/call/${b.dataset.id}/undo`); toast("取り消しました。" + (j.sfNote || "")); await pickCall(S.cSel, S.cCy); });
    // 違う人の顔を外す：まちがって押しても外れないよう、2回押して外す
    if (a === "c-fhide") {
      if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "もう一度押すと外す"; return; }
      return busy(b, async () => { const aid = S.cSel; await api("POST", `/api/mochica/cs/faces/${encodeURIComponent(aid)}/${b.dataset.id}/hide`); toast("顔を外しました。"); await faceLoad(aid); });
    }
    if (a === "c-frun") return faceRun(S.cSel);
    // 電話番号の追加（2026-12-22 福井さん）。足した番号は採用担当者のカードと「話した相手」に出る
    if (a === "c-pform") { S.phForm = !S.phForm; cardRedraw("csPpl", pplCard()); const e = $("csPNum"); if (e) e.focus(); return; }
    if (a === "c-padd") return busy(b, async () => {
      const aid = S.cSel; const body = { number: ($("csPNum") || {}).value || "", who: ($("csPWho") || {}).value || "", memo: ($("csPMemo") || {}).value || "" };
      const j = await api("POST", `/api/mochica/cs/call/account/${encodeURIComponent(aid)}/phones`, body);
      if (S.cSel !== aid || !S.cd) return;
      S.cd.phones = [...(S.cd.phones || []), j.item]; S.pplCtx.added = S.cd.phones; S.phForm = false;
      PH_IDS.forEach((k) => { const e = $(k); if (e) e.value = ""; });
      cardRedraw("csPpl", pplCard());
      const w = $("csCWho"); if (w) w.insertAdjacentHTML("beforeend", phOpts([j.item]));
      toast(`${j.item.who}（${j.item.number}）を足しました。`);
    });
    if (a === "c-prm") {
      if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "もう一度押すと外す"; return; }
      return busy(b, async () => {
        await api("POST", `/api/mochica/cs/call/phones/${b.dataset.id}/remove`);
        if (!S.cd) return;
        S.cd.phones = (S.cd.phones || []).filter((p) => String(p.id) !== b.dataset.id); S.pplCtx.added = S.cd.phones;
        cardRedraw("csPpl", pplCard());
        const o = document.querySelector(`#csCWho option[value="p:${b.dataset.id}"]`); if (o) o.remove();
        toast("番号を外しました。");
      });
    }
  }

  // ---------- 押す・書く ----------
  document.addEventListener("click", async (ev) => {
    if (ev.target.id === "csModal") return closeDetail();   // ポップアップの外を押したら閉じる
    const b = ev.target.closest("[data-act]"); if (!b) return;
    // 表の行やカードの中のボタン・リンクを押したときは、行ごと開かない
    if (b.dataset.act === "open" && ev.target.closest("a, button, .chk") && ev.target.closest("a, button, .chk") !== b) return;
    const a = b.dataset.act, v = b.dataset.v;
    if (a.startsWith("px-")) return window.McCsPlus && window.McCsPlus.click(a, b, pxCtx());
    if (a === "reload") return busy(b, () => (S.view === "call" && S.cSel ? Promise.all([load(true), pickCall(S.cSel, S.cCy, true)]) : load()));
    if (a === "rn-call") return openCall(b.dataset.aid, b.dataset.cy);
    if (a.startsWith("c-")) return onCall(a, b, v, ev);
    if (a === "open") return openDetail(b.dataset.aid);
    if (a === "close") return closeDetail();
    if (a === "tab") { S.d.tab = v; return drawDetailTab(); }
    if (a === "d-save") return saveDetail(b);
    if (a === "kpi-list") { Object.assign(S, { q: "", owner: "", phase: "", live: true, sort: "name" }); return go("list"); }
    if (a === "kpi-renew") { Object.assign(S, { q: "", owner: "", phase: "", live: true, sort: "renew" }); return go("list"); }
    if (a === "kpi-due") { Object.assign(S, { q: "", owner: "", phase: "", live: true, sort: "due" }); return go("list"); }
    if (a === "f-noowner") { Object.assign(S, { q: "", owner: NONE, phase: "", live: true }); return go("list"); }
    if (a === "f-nophase") { Object.assign(S, { q: "", owner: "", phase: NONE, live: true }); return go("list"); }
    if (a === "mine") { S.mine = v === "1"; return drawHome(); }
    if (a === "live") { S.live = v === "1"; ls.set("mccs_live", v); S.shown = 200; return drawList(); }
    if (a === "more") { S.shown += 200; return drawListRows(); }
    if (a === "csv-out") return csvOut();
    if (a === "go-import") return go("import");
    if (a === "rn-view") { S.rnView = v; ls.set("mccs_rnview", v); return drawRenew(); }
    if (a === "rn-mon") { S.rnMon = v; return drawRenew(); }
    if (a === "rn-fy") { S.rnFy = Number(v); S.rnMon = ""; return drawRenew(); }
    if (a === "rn-sort") { if (S.rnSort === v) S.rnDir = -S.rnDir; else { S.rnSort = v; S.rnDir = 1; } return drawRenewBody(); }
    if (a === "rn-out") return renewOut();
    if (a === "rn-imp" || a === "rn-imp-go") return busy(b, async () => {
      // 1回目は下見（dry）。下見は「表を正にする」入れ方で、何社の何が変わるか・人が直したので残す値を出す（2026-12-25 オーナー「表の〇✕を正」）
      const mode = a === "rn-imp-go" ? v : "";
      const j = await api("POST", "/api/mochica/cs/sheet-import", mode ? { mode } : { dry: true, mode: "truth" });
      S.rnImp = j;
      if (j.applied) { toast(`更新進捗シートから ${j.n} 社を取り込みました（項目を入れた ${j.change} 社）`); await load(true); } else drawRenew();
    });
    if (a === "rn-imp-undo") return busy(b, async () => {
      if (!confirm("この取り込みで入れた値を、取り込みの前の値に戻します（あとから人が直した項目は戻しません）。戻しますか？")) return;
      const j = await api("POST", "/api/mochica/cs/sheet-import/undo", { run: v });
      S.rnImp = null; toast(`取り込みを戻しました（${j.renew} 社${j.skipped.length ? `・あとから直された ${j.skipped.length} 項目は残しました` : ""}）`); await load(true);
    });
    if (a === "rn-imp-close") { S.rnImp = null; return drawRenew(); }
    if (a === "dl-fy") { S.dlFy = Number(v); S.dlMon = ""; return drawDeliver(); }
    if (a === "dl-mon") { S.dlMon = v; return drawDeliver(); }
    if (a === "dl-reload") return busy(b, () => loadDeliver(true));
    if (a === "csv-restore") return csvRestore(b);
    if (a === "u-out") return usersOut();
    if (a === "ph-edit") { S.phEdit = !S.phEdit; return drawPhase(); }
    if (a === "ph-save") return busy(b, async () => { const j = await api("PUT", "/api/mochica/cs/phases", { phases: $("csPhIn").value }); S.data.phases = j.phases; S.phEdit = false; toast("列を保存しました"); drawPhase(); });
    if (a === "task-done" || a === "task-open") return setTask(Number(b.dataset.id), a === "task-done" ? "done" : "open", b);
    if (a === "v-done" || a === "v-open") return setVoice(Number(b.dataset.id), a === "v-done" ? "done" : "open", b);
    if (a === "v-status") { S.vStatus = v; return drawVoice(); }
    if (a === "v-kind") { S.vKind = v; return drawVoice(); }
    if (a === "v-add") return busy(b, async () => {
      const name = $("csVCo").value.trim(), title = $("csVTitle").value.trim();
      const r = liveRows().find((x) => x.name === name) || S.data.rows.find((x) => x.name === name);
      if (!r) throw new Error("会社名を、候補の中から選んでください。");
      if (!title) throw new Error("中身を書いてください。");
      const j = await api("POST", "/api/mochica/cs/voices", { aid: r.aid, kind: $("csVKind").value, title });
      S.voices.unshift(j.item); r.voices++; toast("足しました"); drawVoice();
    });
    if (a === "t-add") return busy(b, async () => {
      const title = $("csTTitle").value.trim(); if (!title) throw new Error("やることを書いてください。");
      await api("POST", "/api/mochica/cs/tasks", { aid: S.d.aid, title, due: $("csTDue").value, assignee: $("csTWho").value });
      toast("タスクを足しました"); await reloadDetail();
    });
    if (a === "h-add") return busy(b, async () => {
      const body = $("csHBody").value.trim(); if (!body) throw new Error("記録の中身を書いてください。");
      await api("POST", `/api/mochica/cs/accounts/${encodeURIComponent(S.d.aid)}/memo`, { body });
      toast("記録しました"); await reloadDetail();
    });
    if (a === "dv-add") return busy(b, async () => {
      const title = $("csDVTitle").value.trim(); if (!title) throw new Error("中身を書いてください。");
      await api("POST", "/api/mochica/cs/voices", { aid: S.d.aid, kind: $("csDVKind").value, title });
      S.voices = null; toast("足しました"); await reloadDetail();
    });
    if (a === "dv-scan") return busy(b, async () => {
      b.textContent = "読んでいます…（1分ほど）";
      const j = await api("POST", "/api/mochica/cs/voices/scan", { aid: S.d.aid });
      S.voices = null;
      toast(j.note || `議事録を ${j.read} 件読み、${j.added} 件拾いました${j.rest ? `（まだ読んでいない議事録が ${j.rest} 件あります。もう一度押すと続きを読みます）` : ""}`);
      await reloadDetail();
    });
    if (a === "imp-apply") return busy(b, async () => {
      const mode = (document.querySelector('input[name="csImpMode"]:checked') || {}).value || "fill";
      const j = await api("POST", "/api/mochica/cs/import", { ...S.impRaw, mode, apply: true });
      S.imp = { ...j, file: S.impRaw.file }; toast(`${j.hit} 社を取り込みました`); await load(true);
    });
  });
  document.addEventListener("input", (ev) => {
    if (ev.target.id === "csQ") { S.q = ev.target.value; S.shown = 200; drawListRows(); }
    else if (ev.target.id === "csVQ") { S.vq = ev.target.value; drawVoiceRows(); }
    else if (ev.target.id === "csUQ") { S.uq = ev.target.value; drawUserRows(); }
    else if (ev.target.id === "csDlQ") { S.dlQ = ev.target.value; drawDeliverBody(); }
    else if (ev.target.dataset && ev.target.dataset.pxq) { if (window.McCsPlus) window.McCsPlus.input(ev.target, pxCtx()); }
    else if (ev.target.id === "csRnQ") { if (!ev.isComposing && !rnComposing) { S.rnQ = ev.target.value; rnQApply(); } }
  });
  // 更新管理の検索欄は、絞った結果に合わせて上の数字やタブも変わるので、欄ごと画面を描き直している。
  // 日本語の変換中に描き直すと、打ちかけの文字が消えたり二重になったりする。だから変換中は描き直さず、
  // 確定してから少し待って1回だけ描き直す（続けて打っているあいだに何度も描き直さないため）
  let rnComposing = false, rnQTimer = 0;
  function rnQApply() {
    clearTimeout(rnQTimer);
    rnQTimer = setTimeout(() => {
      const cur = $("csRnQ");
      if (!cur || rnComposing) return;
      S.rnQ = cur.value;
      const pos = cur.selectionStart, had = document.activeElement === cur;
      drawRenew();
      const q = $("csRnQ");
      if (q && had) { q.focus(); try { q.setSelectionRange(pos, pos); } catch {} }
    }, 250);
  }
  document.addEventListener("compositionstart", (ev) => { if (ev.target.id === "csRnQ") { rnComposing = true; clearTimeout(rnQTimer); } });
  document.addEventListener("compositionend", (ev) => { if (ev.target.id === "csRnQ") { rnComposing = false; S.rnQ = ev.target.value; rnQApply(); } });
  document.addEventListener("change", (ev) => {
    if (ev.target.dataset && ev.target.dataset.px) return window.McCsPlus && window.McCsPlus.change(ev.target, pxCtx());
    const k = ev.target.dataset && ev.target.dataset.chg;
    if (k === "owner" || k === "phase") { S[k] = ev.target.value; S.shown = 200; drawListRows(); }
    else if (k === "sort") { S.sort = ev.target.value; ls.set("mccs_sort", S.sort); drawListRows(); }
    else if (k === "phOwner") { S.phOwner = ev.target.value; drawPhase(); }
    else if (k === "rnOwner" || k === "rnK" || k === "rnJ" || k === "rnSt" || k === "rnP") { S[k] = ev.target.value; drawRenew(); }
    else if (k === "rnFy") { S.rnFy = Number(ev.target.value); S.rnMon = ""; drawRenew(); }
    else if (ev.target.classList.contains("ce") && ev.target.closest(".rn-t")) {
      const t = ev.target, tr = t.closest("tr");
      if (t.dataset.f === "owner") return saveOwner(tr.dataset.aid, t.value, t);
      saveRn(tr.dataset.aid, t.dataset.f, t.type === "checkbox" ? t.checked : t.value, t, tr.dataset.cy);
    }
    else if (ev.target.id === "csGFrom" || ev.target.id === "csGNext") chgSync();
    else if (ev.target.id === "csCOwner") saveOwner(S.cSel, ev.target.value, ev.target);
    else if (k === "dRn" && S.d) setRenew(S.d.aid, ev.target.value, () => reloadDetail());
    else if (ev.target.id === "csImpFile") impPick(ev.target.files && ev.target.files[0]);
    else if (ev.target.id === "csCsvFile") csvPick(ev.target.files && ev.target.files[0]);
  });
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && S.d) closeDetail(); });
  // フェーズ別：カードをつかんで列へ落とす
  document.addEventListener("dragstart", (ev) => { const c = ev.target.closest && ev.target.closest(".ph-card"); if (c) { ev.dataTransfer.setData("text/plain", c.dataset.aid + "\t" + (c.dataset.cy || "")); ev.dataTransfer.effectAllowed = "move"; } });
  document.addEventListener("dragover", (ev) => { const c = ev.target.closest && ev.target.closest(".ph-col"); if (c) { ev.preventDefault(); document.querySelectorAll(".ph-col.over").forEach((x) => x !== c && x.classList.remove("over")); c.classList.add("over"); } });
  document.addEventListener("dragend", () => document.querySelectorAll(".ph-col.over").forEach((x) => x.classList.remove("over")));
  document.addEventListener("drop", (ev) => { const c = ev.target.closest && ev.target.closest(".ph-col"); if (!c) return; ev.preventDefault(); c.classList.remove("over"); const [aid, cy] = ev.dataTransfer.getData("text/plain").split("\t"); if (!aid) return; if (c.dataset.rn != null) setRenew(aid, c.dataset.rn, null, cy); else setPhase(aid, c.dataset.ph || ""); });
  document.querySelectorAll(".cs-nav").forEach((a) => a.addEventListener("click", (ev) => { ev.preventDefault(); go(a.dataset.v); }));
  window.addEventListener("hashchange", () => { const v = location.hash.slice(1); if (v !== S.view) go(v); });

  go(location.hash.slice(1) || "renew");
  load();
})();
