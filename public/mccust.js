// SHOBO の顧客リスト：MOCHICA を使っている会社の一覧（2026-11-30 福井さん「サイドバーに顧客リストを作成して、MOCHICA ユーザー企業を一覧で表示」）
//   中身はサーバー（/api/mochica/customers）が SF の取引先から作る。ここは探す・絞る・並べかえるだけ。
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ls = { get: (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  const S = { data: null, q: "", owner: ls.get("mcu_owner"), only: ["all", "active", "gone", "soon"].includes(ls.get("mcu_only")) ? ls.get("mcu_only") : "all", sort: ls.get("mcu_sort") || "name", dir: ls.get("mcu_dir") === "desc" ? -1 : 1, loading: false };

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

  // 次の更新日の状態：期限切れ（閉じていない）・今月・来月・それより先
  const renewState = (r, t) => (!r.renew ? "" : r.renew < t ? "over" : r.renew.slice(0, 7) === monthKey(0) ? "this" : r.renew.slice(0, 7) === monthKey(1) ? "next" : "later");
  // 今の有効ユーザーかどうか（サーバーが商談から決める）（2026-11-30 福井さん「過去利用ユーザー − 更新を過ぎた企業＝今のユーザー企業」）
  const STATE = { active: ["有効", "ok"], overdue: ["更新日を過ぎた", "over"], cancel: ["解約（キャンセル）", "over"], churn: ["解約（99：解約）", "over"], none: ["1年以上受注・更新なし", "dim"] };
  const STATE_ORDER = { active: 0, overdue: 1, cancel: 2, churn: 3, none: 4 };
  const COLS = [
    ["name", "会社名"], ["state", "状態"], ["owner", "担当"], ["industry", "業種"], ["emp", "従業員"], ["pref", "所在地"], ["since", "取引開始"], ["renew", "次の更新"], ["won", "直近の受注"],
  ];

  function draw() {
    const box = $("mcCustBox"); if (!box || !S.data) return;
    const all = S.data.rows || [], t = today(), soon = addDays(60);
    const owners = [...new Set(all.map((r) => r.owner).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja"));
    if (S.owner && !owners.includes(S.owner)) S.owner = "";
    const cnt = { all: all.length, this: 0, next: 0, over: 0, active: 0, gone: {} };
    for (const r of all) { const s = renewState(r, t); if (cnt[s] != null) cnt[s]++; if (r.active) cnt.active++; else cnt.gone[r.state] = (cnt.gone[r.state] || 0) + 1; }
    const goneN = all.length - cnt.active;
    const q = S.q.trim().toLowerCase();
    const list = all.filter((r) => (!S.owner || r.owner === S.owner)
      && (S.only === "all" || (S.only === "soon" ? r.renew && r.renew >= t && r.renew <= soon : S.only === "active" ? r.active : S.only === "gone" ? !r.active : true))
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
        <td class="mcu-co">${u ? `<a href="${esc(u)}" target="_blank" rel="noopener" title="SF の取引先を開く">${esc(r.name || "会社名なし")}${ext}</a>` : esc(r.name || "会社名なし")}${r.web ? `<a class="mcu-web" href="${esc(/^https?:\/\//i.test(r.web) ? r.web : "https://" + r.web)}" target="_blank" rel="noopener">${esc(r.web.replace(/^https?:\/\//i, "").replace(/\/$/, ""))}</a>` : ""}</td>
        <td class="mcu-st">${STATE[r.state] ? `<span class="mcu-tag ${STATE[r.state][1]}">${esc(STATE[r.state][0])}</span>` : '<span class="mcu-dim">—</span>'}</td>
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
        <div class="mcu-card static"><small>更新の予定</small><span>今月</span><b>${cnt.this.toLocaleString("ja-JP")}</b><span>社</span><span class="sub">来月</span><b>${cnt.next.toLocaleString("ja-JP")}</b><span>社</span></div>
      </div>
      <div class="mca-bar">
        <input class="mca-q" id="mcuQ" type="search" placeholder="会社・担当・業種・所在地で探す" value="${esc(S.q)}" autocomplete="off" />
        <select class="mcc-sel" id="mcuOwner" aria-label="担当で絞る"><option value="">担当：全員</option>${owners.map((o) => `<option value="${esc(o)}"${o === S.owner ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>
        <span class="mca-empty" style="padding:0">${list.length.toLocaleString("ja-JP")}社を表示</span>
        <button type="button" class="mcc-btn" id="mcuReload" style="margin-left:auto;height:32px">SF から読み直す</button>
      </div>
      ${list.length ? `<div class="mcu-wrap"><table class="mcu-tbl"><thead><tr>${COLS.map(([c, l]) => `<th${c === "emp" ? ' class="num"' : ""}><button type="button" data-sort="${c}" aria-label="${l}で並べかえ">${l}${S.sort === c ? (S.dir > 0 ? " ▲" : " ▼") : ""}</button></th>`).join("")}</tr></thead>
        <tbody>${list.map(row).join("")}</tbody></table></div>`
        : `<p class="mca-empty">${all.length ? "条件に合う会社はありません。探す言葉や担当の絞り込みを変えてください。" : "SF に「ユーザー」の Mochica の取引先がありませんでした。"}</p>`}
      <p class="mcu-note">過去利用ユーザー＝SF の取引先（レコードタイプ Mochica）で、取引先の状態が「ユーザー」の会社（解約しても「ユーザー」のまま残ります）。今の有効ユーザー＝そこから解約・更新を過ぎた会社を引いたもの：これからの更新の商談がある会社と、1年以内に受注して更新の商談がまだ無い会社。解約＝最後の受注より後に MOCHICA（キャンセル）が確定、または最後の更新が 99：解約。更新日を過ぎた＝更新の商談が完了予定日を過ぎても閉じていない。次の更新＝「リピート用」の閉じていない商談の完了予定日、直近の受注＝新規・更新（07：更新）・追加の受注のうち3年以内でいちばん新しいもの。読んだ時刻：${esc(new Date(S.data.at).toLocaleString("ja-JP"))}${(S.data.notes || []).map((n) => `<br>${esc(n)}`).join("")}${!all.length && other.length ? `<br>ほかの事業で「ユーザー」の取引先：${other.map(([k, n]) => `${esc(k)} ${n}社`).join("・")}` : ""}</p>`;
    const qi = $("mcuQ");
    qi.addEventListener("input", () => { S.q = qi.value; const pos = qi.selectionStart; draw(); const n = $("mcuQ"); n.focus(); try { n.setSelectionRange(pos, pos); } catch {} });
    $("mcuOwner").addEventListener("change", (e) => { S.owner = e.target.value; ls.set("mcu_owner", S.owner); draw(); });
    $("mcuReload").addEventListener("click", () => view(true));
    box.querySelectorAll("[data-only]").forEach((b) => b.addEventListener("click", () => { S.only = S.only === b.dataset.only ? "all" : b.dataset.only; ls.set("mcu_only", S.only); draw(); }));
    box.querySelectorAll("[data-sort]").forEach((b) => b.addEventListener("click", () => {
      const c = b.dataset.sort;
      if (S.sort === c) S.dir = -S.dir; else { S.sort = c; S.dir = ["won", "since", "emp"].includes(c) ? -1 : 1; }   // 状態は有効が上   // 日付と人数は大きい・新しい順から
      ls.set("mcu_sort", S.sort); ls.set("mcu_dir", S.dir > 0 ? "asc" : "desc"); draw();
    }));
  }

  window.mcCustView = view;
})();
