// ───────────────────────────────────────────────────────────
// docs.js — 資料トラッキングの画面
//   閲覧状況の一覧／宛先ごとのURL発行／資料（PDF）の登録
// ───────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const esc = (v) =>
  String(v == null ? "" : v).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let docsCache = [];
let showUnusedDocs = false;   // 「使わない」にした資料も一覧に出すか
let baseUrl = "";

// 大事なボタンは、画面ぜんたいでクリックを受け止める。
// 途中の処理でつまずいても「押しても反応しない」状態にならないようにするため。
document.addEventListener("click", (ev) => {
  const t = ev.target && ev.target.closest ? ev.target.closest("button") : null;
  if (!t) return;
  if (t.id === "shMake") { ev.preventDefault(); makeSharedLink(); }
  if (t.id === "jpMakeShared") { ev.preventDefault(); jpCreate(true); }
  if (t.id === "jpMakeOne") { ev.preventDefault(); jpCreate(false); }
  if (t.id === "jpList") { ev.preventDefault(); jpLoadList(); }
  if (t.id === "jpNotifySave") { ev.preventDefault(); jpSaveNotify(); }
  if (t.id === "dkToggle") {
    ev.preventDefault();
    const list = $("dkList");
    if (list) {
      const hidden = list.style.display === "none";
      list.style.display = hidden ? "" : "none";
      t.textContent = hidden ? "一覧をしまう" : "一覧を表示";
    }
  }
});

function say(id, t, ms) {
  const e = $(id);
  if (!e) return;
  e.textContent = t || "";
  if (ms) setTimeout(() => { if (e.textContent === t) e.textContent = ""; }, ms);
}

function fmtWhen(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  const wd = ["日", "月", "火", "水", "木", "金", "土"][d.getDay()];
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()}(${wd}) ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// タブ
document.querySelectorAll(".ap-tab").forEach((t) =>
  t.addEventListener("click", () => {
    const name = t.dataset.dpane;
    document.querySelectorAll(".ap-tab").forEach((x) => x.classList.toggle("active", x === t));
    document.querySelectorAll(".ap-pane").forEach((p) => (p.hidden = p.dataset.dpane !== name));
    if (name === "track") loadLinks();
    if (name === "files") loadDocs();
    if (name === "deals") loadDeals();
  })
);

// ───────── 資料の登録 ─────────
// 預かれるファイル（2026-11-27 田中さん「zip・画像・テキスト・動画・音声も」）。サーバーでも中身を確かめる
const DOC_OK_EXT = /\.(pdf|pptx|ppt|xlsx|xls|zip|png|jpe?g|gif|webp|txt|csv|tsv|md|mp4|mov|webm|mp3|m4a|wav|ogg|aac)$/i;
async function loadDocs() {
  try {
    const d = await (await fetch("/api/docs")).json();
    if (d.error) throw new Error(d.error);
    docsCache = d.docs || [];
    baseUrl = d.base || location.origin;

    // 選択欄を埋める。
    //   dkDoc（閲覧状況の絞り込み）は全体。
    //   送る側（dsDoc/blDoc/shDoc）は「自分の資料だけ」にする（他の人が登録した資料は出さない）。
    for (const [id, withAll, mineOnly] of [["dkDoc", true, false], ["dsDoc", false, true], ["blDoc", false, true], ["shDoc", false, true]]) {
      const sel = $(id);
      if (!sel) continue;
      const cur = sel.value;
      sel.innerHTML = withAll ? '<option value="">すべて</option>' : "";
      for (const f of docsCache) if (f.active && (!mineOnly || (f.is_template !== false && (f.mine || f.shared !== false)))) sel.add(new Option(f.name, f.id));
      if (cur) sel.value = cur;
    }
    { const bx = document.getElementById("dsPicker"); if (bx) { const keep = bx._items; bx.innerHTML = dpPickerInner(); bx._items = keep || []; dpPaint(bx); if (!bx.dataset.wired) { bx.dataset.wired = "1"; bx.addEventListener("change", dpOnChange); } } }

    const box = $("dfList");
    if (!docsCache.length) {
      box.innerHTML = '<div class="empty-state">まだ資料がありません。上の欄からファイルを登録してください。</div>';
      return;
    }
    // 資料タブはテンプレ資料だけを扱う（その商談だけの資料は商談ごとタブに出る）
    const tmpl = docsCache.filter((f) => f.is_template !== false);
    const 使わない数 = tmpl.filter((f) => !f.active).length;
    const トグル = 使わない数
      ? `<div class="df-unused-bar"><button type="button" class="btn ghost" id="dfToggleUnused">${
          showUnusedDocs ? `使わない資料を隠す（${使わない数}件）` : `使わない資料も見る（${使わない数}件）`}</button></div>`
      : "";

    const 資料行 = (f) => `
      <div class="dk-row${f.active ? " dk-sortable" : " dk-off"}" data-id="${f.id}">
        <div class="dk-main">
          <div class="dk-t">
            ${f.mine
              ? (f.shared === false
                  ? '<span class="home-badge dn-kind df-own">自分だけ</span>'
                  : '<span class="home-badge dn-kind df-share">チームに共有</span>')
              : `<span class="home-badge dn-kind df-other">${esc(f.uploaded_by || "ほかの人")}</span>`}
            ${esc(f.name)}
          </div>
          <div class="dk-s">${esc(f.filename || "")}　${Math.round((f.size || 0) / 1024)}KB　
            発行 ${f.links}件／閲覧 ${f.views}件　${esc(fmtWhen(f.created_at))}</div>
        </div>
        <div class="dk-act">
          <button type="button" class="btn ghost dk-preview" data-preview="${f.id}" title="中身を確かめる（閲覧の記録には入りません）">中身を見る</button>
          ${f.mine ? `<button type="button" class="dk-menu-btn" aria-label="操作メニュー"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg></button>
          <div class="dk-menu" hidden>
            <button type="button" class="df-share">${f.shared === false ? "チームに共有する" : "自分だけにする"}</button>
            <button type="button" class="df-rename">名前を直す</button>
            <button type="button" class="df-toggle">${f.active ? "使わない" : "使う"}</button>
            <button type="button" class="df-del danger">削除</button>
          </div>` : ""}
        </div>
      </div>`;

    const 表示分 = tmpl.filter((f) => f.active);
    const 非表示 = tmpl.filter((f) => !f.active);
    let html = 表示分.length
      ? `<div class="dk-list">${表示分.map(資料行).join("")}</div>`
      : '<div class="empty-state">テンプレ資料がありません。上の欄からファイルを登録してください。</div>';
    html += トグル;
    if (showUnusedDocs && 非表示.length) {
      html += `<div class="df-sec"><div class="df-sec-h">使わない資料（非表示）<span class="df-sec-hint">発行済みURLからは開けます</span></div><div class="dk-list">${非表示.map(資料行).join("")}</div></div>`;
    }
    box.innerHTML = html;
    if (表示分.length > 1) {
      const hint = document.createElement("div"); hint.className = "dk-order-hint";
      hint.textContent = "資料のカードを上下にドラッグすると、順番を並び替えられます（自分の画面の順番です。送るときの選択肢もこの順になります）";
      box.prepend(hint);
    }
    wireDocDrag(box.querySelector(".dk-list"));

    // テンプレ資料の中身を見る（窓の中でPDFを開く。閲覧の記録・知らせはしない）
    box.querySelectorAll("[data-preview]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const f = docsCache.find((x) => String(x.id) === b.dataset.preview); if (!f) return;
      docPreview(f.name, `/api/docs/${f.id}/preview`, `${f.filename || ""}・閲覧の記録には入りません`);
    }));

    // 「使わない資料も見る／隠す」
    const tg = $("dfToggleUnused");
    if (tg) tg.addEventListener("click", () => { showUnusedDocs = !showUnusedDocs; loadDocs(); });

    // 自分だけにする／チームに共有する
    box.querySelectorAll(".df-share").forEach((b) =>
      b.addEventListener("click", async () => {
        const row = b.closest(".dk-row");
        const f = docsCache.find((x) => String(x.id) === row.dataset.id);
        const on = f && f.shared === false;
        if (on && !confirm(`「${f.name}」を、チームのみんなが使えるようにします。よろしいですか？`)) return;
        b.disabled = true;
        try {
          const r = await fetch(`/api/docs/${row.dataset.id}/shared`, {
            method: "PATCH", headers: { "content-type": "application/json" },
            body: JSON.stringify({ shared: !!on }),
          });
          if (!r.ok) throw new Error(((await r.json()) || {}).error || "変えられませんでした");
          loadDocs();
        } catch (e) { b.disabled = false; alert(e.message); }
      }));

    box.querySelectorAll(".df-rename").forEach((b) =>
      b.addEventListener("click", async () => {
        const row = b.closest(".dk-row");
        const cur = row.querySelector(".dk-t").textContent.trim();
        const name = prompt("資料の名前を入れてください。", cur);
        if (name == null || !name.trim()) return;
        try {
          const r = await fetch(`/api/docs/${row.dataset.id}/name`, {
            method: "PUT", headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: name.trim() }),
          });
          if (!r.ok) throw new Error(((await r.json()) || {}).error || "変えられませんでした");
          loadDocs();
        } catch (e) { alert(e.message); }
      })
    );
    box.querySelectorAll(".df-toggle").forEach((b) =>
      b.addEventListener("click", async () => {
        const row = b.closest(".dk-row");
        const on = row.classList.contains("dk-off");
        await fetch(`/api/docs/${row.dataset.id}`, {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ active: on }),
        });
        loadDocs();
      })
    );
    box.querySelectorAll(".df-del").forEach((b) =>
      b.addEventListener("click", async () => {
        const row = b.closest(".dk-row");
        if (!confirm("この資料を削除します。発行したURLと閲覧の記録も消えます。よろしいですか？")) return;
        await fetch(`/api/docs/${row.dataset.id}`, { method: "DELETE" });
        loadDocs();
      })
    );
  } catch (e) {
    $("dfList").innerHTML = `<div class="empty-state">読み込めませんでした：${esc(e.message)}</div>`;
  }
}

// 資料を1つ登録する。25MB までは今までどおり、それより大きい（1GB まで）ものは 8MB ずつ Google ドライブへ送る（2026-12-09 田中さん）
const DOC_SMALL_MAX = 25 * 1024 * 1024;
const DOC_BIG_MAX = 1024 * 1024 * 1024;
async function docUploadOne(file, name, template, onProg) {
  if (file.size <= DOC_SMALL_MAX) {
    const fd = new FormData();
    fd.append("file", file);
    if (name) fd.append("name", name);
    fd.append("template", template ? "true" : "false");
    const r = await fetch("/api/docs", { method: "POST", body: fd });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "登録できませんでした");
    return d.doc;
  }
  if (file.size > DOC_BIG_MAX) throw new Error(`「${file.name}」は1GBを超えています`);
  const st = await fetch("/api/docs/big/start", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ filename: file.name, size: file.size, name, template: template ? "true" : "false" }),
  });
  const sd = await st.json();
  if (!st.ok) throw new Error(sd.error || "アップロードを始められませんでした");
  let off = 0;
  while (off < file.size) {
    let d = null, tries = 0;
    //   電波が一瞬切れても、同じところから3回まで送り直す
    for (;;) {
      try {
        const r = await fetch(`/api/docs/big/${sd.id}?offset=${off}`, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: file.slice(off, off + sd.chunk) });
        d = await r.json();
        if (!r.ok) throw Object.assign(new Error(d.error || "送れませんでした"), { stop: r.status < 500 });
        break;
      } catch (e) { if (e.stop || ++tries >= 3) throw e; await new Promise((ok) => setTimeout(ok, 1500 * tries)); }
    }
    if (d.doc) { if (onProg) onProg(1); return d.doc; }
    off = Number(d.next) || 0;
    if (onProg) onProg(off / file.size);
  }
  throw new Error("最後まで送れませんでした。もう一度お試しください");
}
function pctText(p) { return `${Math.floor(p * 100)}%`; }

$("dfUp").addEventListener("click", async () => {
  const f = $("dfFile").files[0];
  if (!f) { say("dfStatus", "ファイルを選んでください", 4000); return; }
  $("dfUp").disabled = true;
  say("dfStatus", "登録しています…");
  try {
    await docUploadOne(f, $("dfName").value.trim(), true, (p) => say("dfStatus", `大きい資料を送っています… ${pctText(p)}（このページを閉じないでください）`));
    $("dfName").value = ""; $("dfFile").value = "";
    say("dfStatus", "登録しました", 4000);
    loadDocs();
  } catch (e) { say("dfStatus", "失敗: " + e.message); }
  finally { $("dfUp").disabled = false; }
});

// ───────── 宛先ごとのURLを発行 ─────────
// Excelからの貼り付けを想定して、タブ・カンマ・全角カンマで区切る
function parseRows(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const cols = t.split(/\t|,|，/).map((x) => x.trim());
    const email = cols.find((c) => /@/.test(c)) || "";
    const rest = cols.filter((c) => c && c !== email);
    out.push({ company: rest[0] || "", contact: rest[1] || "", email });
  }
  return out;
}

$("dsMake").addEventListener("click", async () => {
  const pk = document.getElementById("dsPicker");
  if (!dpItems(pk).length) { say("dsStatus", "送る資料を選んでください（テンプレから足すか、別の資料を足してください）", 5000); return; }
  const rows = parseRows($("dsRows").value);
  if (!rows.length) { say("dsStatus", "宛先を貼り付けてください", 4000); return; }
  if (!confirm(`${rows.length}件のURLを発行します${dpItems(pk).length > 1 ? `（資料${dpItems(pk).length}点を1つのリンクにまとめます）` : ""}。よろしいですか？`)) return;
  $("dsMake").disabled = true;
  say("dsStatus", "発行しています…");
  try {
    const ids = await dpUploadAll(pk, (m) => say("dsStatus", m));
    const docId = ids[0];
    const r = await fetch("/api/doc-links", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        docId, docIds: ids, rows,
        expiry: ($("dsExpiry") && $("dsExpiry").value) || "0",
        pass: ($("dsPass") && $("dsPass").value.trim()) || "",
        askName: !!($("dsAskName") && $("dsAskName").checked),
      }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "発行できませんでした");
    const links = d.links || [];
    say("dsStatus", `${links.length}件を発行しました`, 6000);

    // そのままExcelに貼り戻せる形で出す
    const tsv = links.map((l) =>
      [l.company, l.contact, l.email, l.url, l.pixel].join("\t")).join("\n");
    $("dsResult").innerHTML =
      `<div class="ap-cfg-actions" style="margin-top:14px">
         <button class="btn ghost" id="dsCopy">一覧をコピー（Excelに貼れます）</button>
         <span class="rev-status" id="dsCopyStatus"></span>
       </div>
       <p class="note">列の順番は「会社名・担当者名・メール・資料のURL・開封計測の画像URL」です。<br>
       メール本文には<b>資料のURL</b>を貼ってください。開封も測るなら、本文の末尾に開封計測の画像を入れます。</p>
       <div class="dk-list">` +
      links.slice(0, 200).map((l) => `
        <div class="dk-row">
          <div class="dk-main">
            <div class="dk-t">${esc(l.company || "(会社名なし)")}${l.contact ? " ｜ " + esc(l.contact) : ""}</div>
            <div class="dk-s">${esc(l.email || "")}</div>
            <div class="dk-url">${esc(l.url)}</div>
          </div>
          <div class="dk-act"><button type="button" class="btn ghost dk-copy1" data-u="${esc(l.url)}">コピー</button></div>
        </div>`).join("") + `</div>`;

    $("dsCopy").addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(tsv); say("dsCopyStatus", "コピーしました", 3000); }
      catch { say("dsCopyStatus", "コピーできませんでした", 4000); }
    });
    $("dsResult").querySelectorAll(".dk-copy1").forEach((b) =>
      b.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(b.dataset.u); b.textContent = "コピーしました"; }
        catch { b.textContent = "失敗"; }
        setTimeout(() => (b.textContent = "コピー"), 1500);
      })
    );
    $("dsRows").value = "";
  } catch (e) { say("dsStatus", "失敗: " + e.message); }
  finally { $("dsMake").disabled = false; }
});

// ───────── 閲覧状況 ─────────
// 企業名・担当者・メールで探す（読み込んだ一覧の中から。全角・半角・空白のちがいは気にしない）（2026-11-02）
let _dkCache = null;
const dkNz = (x) => String(x || "").normalize("NFKC").toLowerCase().replace(/[\s　・]|株式会社|有限会社|合同会社|\(株\)|（株）/g, "");
async function loadLinks(useCache) {
  const box = $("dkList");
  if (!useCache || !_dkCache) say("dkStatus", "読み込み中…");
  try {
    let all = _dkCache;
    if (!useCache || !all) {
      const q = new URLSearchParams();
      if ($("dkDoc").value) q.set("docId", $("dkDoc").value);
      if ($("dkViewed").checked) q.set("viewed", "1");
      const d = await (await fetch("/api/doc-links?" + q.toString())).json();
      if (d.error) throw new Error(d.error);
      all = _dkCache = d.links || [];
    }
    const words = String(($("dkQ") && $("dkQ").value) || "").normalize("NFKC").toLowerCase().split(/[\s　]+/).filter(Boolean).map(dkNz).filter(Boolean);
    const links = words.length ? all.filter((l) => { const t = dkNz(`${l.company || ""} ${l.contact || ""} ${l.email || ""} ${l.doc_name || ""}`); return words.every((w) => t.includes(w)); }) : all;
    say("dkStatus", words.length ? `${links.length}件／${all.length}件` : `${links.length}件`);
    if (!links.length) {
      box.innerHTML = '<div class="empty-state">該当がありません。「URLを発行する」から作ってください。</div>';
      return;
    }
    box.innerHTML = `<div class="dk-list">` + links.map((l) => {
      const viewed = +l.view_count > 0;
      // 熱量の目安：滞在が長い／何度も開いている
      const hot = +l.total_seconds >= 120 || +l.view_count >= 3;
      return `<div class="dk-row${viewed ? "" : " dk-none"}" data-slug="${esc(l.slug)}" data-id="${esc(l.id)}">
        <div class="dk-main">
          <div class="dk-t">${esc(l.company || "(会社名なし)")}${l.contact ? " ｜ " + esc(l.contact) : ""}
            ${hot ? '<span class="dk-hot">よく見ています</span>' : ""}</div>
          <div class="dk-s">${esc(l.email || "")}　資料：${l.bundle ? `<span class="dk-bun">まとめ ${l.bundle.length}点</span>${esc(l.bundle.map((b) => b.name).join("・"))}` : esc(l.doc_name || "")}</div>
          ${l.bundle ? `<div class="dk-bundle">${l.bundle.map((b) => { const mx = Math.max(1, ...l.bundle.map((y) => y.seconds)); return `<div class="r"><span class="nm">${esc(b.name)}</span><span class="${b.views ? "ok" : "no"}">${b.views ? "見た" : "まだ"}</span><span>${b.views ? esc(b.label) : "—"}</span><span class="bar"><i style="width:${Math.round((b.seconds / mx) * 100)}%"></i></span><span class="${b.downloads ? "dl" : "no"}">DL ${b.downloads}</span></div>`; }).join("")}</div>` : ""}
          <div class="dk-stats">
            <span class="dk-st"><b>${l.view_count}</b>回</span>
            <span class="dk-st">滞在 <b>${esc(l.total_label)}</b></span>
            <span class="dk-st">${l.max_page ? `<b>${l.max_page}</b>ページまで` : "ページ不明"}</span>
            <span class="dk-st${+l.downloads > 0 ? " dk-dl" : " dk-dim"}">DL ${l.downloads || 0}</span>
            <span class="dk-st dk-dim">開封 ${l.opens}</span>
            <span class="dk-st dk-dim">クリック ${l.clicks}</span>
            <span class="dk-st dk-dim">最終 ${esc(fmtWhen(l.last_at))}</span>
          </div>
        </div>
        <div class="dk-act">
          <button type="button" class="btn ghost dk-detail">詳しく</button>
          <button type="button" class="btn ghost dk-copy" data-u="${esc(l.url)}">URL</button>
          <button type="button" class="btn ghost dk-del" data-id="${esc(l.id)}"
            data-who="${esc([l.company, l.contact].filter(Boolean).join(" ") || l.email || "この宛先")}">削除</button>
        </div>
        <div class="dk-panel" hidden></div>
      </div>`;
    }).join("") + `</div>`;

    box.querySelectorAll(".dk-copy").forEach((b) =>
      b.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(b.dataset.u); b.textContent = "コピーしました"; }
        catch { b.textContent = "失敗"; }
        setTimeout(() => (b.textContent = "URL"), 1500);
      })
    );
    box.querySelectorAll(".dk-detail").forEach((b) =>
      b.addEventListener("click", () => showDetail(b.closest(".dk-row")))
    );
    // 削除＝この行をまるごと消す（発行したURLと、その閲覧の記録）。
    // 「記録だけ消す」は「詳しく」の中に置いてある。
    box.querySelectorAll(".dk-del").forEach((b) =>
      b.addEventListener("click", async () => {
        const who = b.dataset.who || "この宛先";
        if (!confirm(
          `「${who}」に発行したURLと、その閲覧の記録を消します。\n\n` +
          `相手がそのURLを開いても、資料は見られなくなります。元には戻せません。\n` +
          `よろしいですか？`)) return;
        b.disabled = true;
        b.textContent = "消しています…";
        try {
          const r = await fetch(`/api/doc-links/${encodeURIComponent(b.dataset.id)}`, { method: "DELETE" });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(d.error || "消せませんでした");
          if (!d.deleted) throw new Error("対象が見つかりませんでした（画面を読み直してください）");
          // 行をその場で消してから、一覧を読み直す
          const row = b.closest(".dk-row");
          if (row) row.remove();
          say("dkStatus", "消しました", 4000);
          loadLinks();
        } catch (e) {
          b.disabled = false; b.textContent = "削除";
          say("dkStatus", "失敗：" + e.message, 6000);
        }
      })
    );
  } catch (e) {
    box.innerHTML = `<div class="empty-state">読み込めませんでした：${esc(e.message)}</div>`;
    say("dkStatus", "");
  }
}

async function showDetail(row) {
  const panel = row.querySelector(".dk-panel");
  if (!panel.hidden) { panel.hidden = true; return; }
  panel.hidden = false;
  panel.innerHTML = '<div class="dk-s">読み込み中…</div>';
  try {
    const d = await (await fetch("/api/doc-links/" + encodeURIComponent(row.dataset.slug))).json();
    if (d.error) throw new Error(d.error);
    const views = d.views || [];
    const events = d.events || [];
    panel.innerHTML =
      `<div class="dk-sub">閲覧の記録</div>` +
      (views.length
        ? views.map((v) => `<div class="dk-view">
             <span class="dk-vwhen">${esc(fmtWhen(v.started_at))}</span>
             <span>滞在 <b>${esc(v.seconds_label)}</b></span>
             <span>${v.max_page ? `${v.max_page}ページまで` : "ページ不明"}</span>
             ${v.top_pages ? `<span class="dk-dim">${esc(v.top_pages)}</span>` : ""}
           </div>`).join("")
        : '<div class="dk-s">まだ開かれていません。</div>') +
      `<div class="dk-sub">開封・クリック・ダウンロード</div>` +
      (events.length
        ? events.slice(0, 20).map((e) => `<div class="dk-view">
             <span class="dk-vwhen">${esc(fmtWhen(e.at))}</span>
             <span>${e.kind === "open" ? "開封" : e.kind === "download" ? "ダウンロード" : "クリック"}</span>
             ${e.url ? `<span class="dk-dim">${esc(String(e.url).slice(0, 60))}</span>` : ""}
           </div>`).join("")
        : '<div class="dk-s">記録はありません。</div>') +
      // URLは残したまま、閲覧・開封の記録だけ消したいとき
      `<div class="dk-panel-act">
         <button type="button" class="btn ghost dk-clear" data-id="${esc(row.dataset.id || "")}">記録だけ消す（URLはそのまま）</button>
         <span class="dk-s dk-clear-st"></span>
       </div>`;
    const cb = panel.querySelector(".dk-clear");
    if (cb) cb.addEventListener("click", async () => {
      if (!confirm("閲覧・開封の記録だけを消します。送ったURLはこのまま使えます。よろしいですか？")) return;
      cb.disabled = true;
      const st = panel.querySelector(".dk-clear-st");
      if (st) st.textContent = "消しています…";
      try {
        const r = await fetch(`/api/doc-links/${encodeURIComponent(row.dataset.id)}?mode=history`, { method: "DELETE" });
        const dd = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(dd.error || "消せませんでした");
        if (st) st.textContent = "記録を消しました";
        loadLinks();
      } catch (e) {
        cb.disabled = false;
        if (st) st.textContent = "失敗：" + e.message;
      }
    });
  } catch (e) {
    panel.innerHTML = `<div class="dk-s">読み込めませんでした：${esc(e.message)}</div>`;
  }
}

$("dkReload").addEventListener("click", () => loadLinks());
$("dkDoc").addEventListener("change", () => loadLinks());
$("dkViewed").addEventListener("change", () => loadLinks());
if ($("dkQ")) { let t0 = 0; $("dkQ").addEventListener("input", () => { clearTimeout(t0); t0 = setTimeout(() => loadLinks(true), 200); }); }

// ───────── 商談ごとの資料トラッキング（案B・商談カード） ─────────
let dealsCache = [];

function fmtSecShort(s) {
  s = Math.max(0, Math.round(+s || 0));
  if (s < 60) return `${s}秒`;
  return `${Math.floor(s / 60)}分${s % 60}秒`;
}
function fmtDay(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function deChip(l) {
  const seen = +l.view_count > 0;
  const detail = seen
    ? `滞在${fmtSecShort(l.total_seconds)}・最大${l.max_page || 0}ページ`
    : "まだ開かれていません";
  // 期限つきのURLは、いつまで開けるかを札に出す。切れたものは灰色にして、送り直しが要ると分かるように（2026-12-09 田中さん「1週間の有効期限」）
  const exp = l.expires_at ? new Date(l.expires_at) : null;
  const gone = !!exp && exp.getTime() < Date.now();
  const expTxt = exp ? (gone ? "期限切れ" : `〜${exp.getMonth() + 1}/${exp.getDate()}`) : "";
  return `<a class="de-chip${gone ? " de-gone" : ""}" href="${esc(l.url)}" target="_blank" rel="noopener" data-url="${esc(l.url)}"
      title="${esc(l.doc_name)}／${esc(detail)}${exp ? `／${gone ? "期限が切れていて、お客様は開けません" : `${exp.getMonth() + 1}/${exp.getDate()} まで開けます`}` : ""}（クリックでURLを表示）">
      <span class="de-dot" style="background:${gone ? "#d3d1c7" : seen ? "#1d9e75" : "#b4b2a9"}"></span>
      <span class="de-chip-t">${esc(l.doc_name)}</span>
      <span class="de-chip-s">${seen ? l.view_count + "回" : "未読"}</span>${expTxt ? `<span class="de-chip-x">${esc(expTxt)}</span>` : ""}</a>`;
}
function deDocs(company, links) {
  return `<div class="de-row">
    <div class="de-chips">
      ${(links || []).map(deChip).join("")}
      <button type="button" class="de-add" data-company="${esc(company)}">＋追加</button>
    </div>
  </div>`;
}

async function loadDeals() {
  const box = $("deList");
  if (!box) return;
  try {
    const q = ($("deSearch") && $("deSearch").value.trim()) || "";
    box.innerHTML = '<div class="empty-state">読み込み中…</div>';
    const d = await (await fetch(`/api/doc-tracking/deals?q=${encodeURIComponent(q)}`)).json();
    if (d.error) throw new Error(d.error);
    dealsCache = d.deals || [];
    if (!dealsCache.length) {
      box.innerHTML = '<div class="empty-state">商談がありません。商談履歴に商談が記録されると、ここに並びます。</div>';
      return;
    }
    box.innerHTML = `<div class="de-cards">` + dealsCache.map((c) => `
      <div class="de-card">
        <div class="de-card-h">
          <div class="de-titlewrap">
            <div class="de-title">${esc(c.title)}</div>
            <div class="de-co">${esc(c.company || "会社名不明")}${c.round_no ? `　${c.round_no}回目` : ""}</div>
          </div>
          <div class="de-meta">${esc(c.owner_name || "")}${c.owner_name ? "　" : ""}${esc(fmtDay(c.created_at))}</div>
        </div>
        ${deDocs(c.company, [].concat(c.standing || [], c.per_company || []))}
      </div>`).join("") + `</div>`;
  } catch (e) {
    box.innerHTML = `<div class="empty-state">読み込めませんでした：${esc(e.message)}</div>`;
  }
}

// いっしょに送る資料（2026-10-28）：チェックした資料を、1つのリンクにまとめる（お客様の画面ではタブで切りかえ）
function bundleBoxHtml() {
  const opts = docsCache.filter((f) => f.active && f.is_template !== false && (f.mine || f.shared !== false));
  return `<details class="dp-bundle"><summary>＋ ほかの資料もいっしょに送る（1つのリンクにまとめる）</summary>
    <div class="dp-bl">${opts.map((f) => `<label><input type="checkbox" data-bundle="${f.id}" /> ${esc(f.name)}</label>`).join("") || '<span class="note">テンプレ資料がありません</span>'}</div>
    <div class="note">選んだ順に、お客様の画面の上にタブで並びます。資料ごとに、見たか・時間・ダウンロードが記録されます。</div></details>`;
}
function bundleIdsIn(root, mainId) {
  return [...root.querySelectorAll("[data-bundle]:checked")].map((cb) => parseInt(cb.dataset.bundle, 10)).filter((v) => v && v !== mainId);
}
// チェックした順を覚える（選んだ順＝タブの順）
document.addEventListener("change", (e) => { const cb = e.target.closest && e.target.closest("[data-bundle]"); if (!cb) return; if (cb.checked) cb.dataset.at = String(Date.now()); });
function bundleIdsOrdered(root, mainId) {
  return [...root.querySelectorAll("[data-bundle]:checked")].sort((a, b) => Number(a.dataset.at || 0) - Number(b.dataset.at || 0)).map((cb) => parseInt(cb.dataset.bundle, 10)).filter((v) => v && v !== mainId);
}

// ＋送付：その場で資料を選ぶ（新規登録も可）→ 担当者・メールを入れて発行する
function deOpenPicker(btn) {
  const company = btn.dataset.company || "";
  const opts = docsCache.filter((f) => f.active && f.is_template !== false && (f.mine || f.shared !== false));
  const wrap = document.createElement("div");
  wrap.className = "de-picker";
  wrap.dataset.company = company;
  wrap.innerHTML =
    `<div class="dp-lab">送る資料<span class="note">上から順に、お客様の画面のタブになります（2つ以上なら1つのリンクにまとめます）</span></div>
     <div class="dp-items"><div class="note dp-empty">まだ選んでいません</div></div>
     <div class="dp-line">
       <select class="de-sel">
         <option value="">＋ テンプレ資料から足す</option>
         ${opts.map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join("")}
       </select>
       <label class="btn ghost dp-upbtn">＋ 別の資料を足す<input type="file" class="dp-file" accept=".pdf,.xlsx,.xls,.zip,.png,.jpg,.jpeg,.gif,.webp,.txt,.csv,.tsv,.md,.mp4,.mov,.webm,.mp3,.m4a,.wav,.ogg,.aac" multiple hidden /></label>
     </div>
     <div class="dp-line">
       <input type="text" class="dp-contact" placeholder="担当者名（任意）" />
       <input type="text" class="dp-email" placeholder="メール（任意）" />
       <button type="button" class="btn ghost de-sf">SFで補完</button>
     </div>
     <div class="dp-line">
       <button type="button" class="btn de-issue">発行する</button>
       <button type="button" class="btn ghost de-cancel">やめる</button>
       <span class="dp-st rev-status"></span>
     </div>`;
  btn.replaceWith(wrap);
}

// 資料の中身を窓で見る（テンプレ＝/api/docs/:id/preview、まだ登録していないPDF＝その場のファイル）。閲覧の記録には入らない
function docPreview(name, src, note) {
  document.querySelectorAll(".dk-pv-bg").forEach((x) => x.remove());
  const bg = document.createElement("div"); bg.className = "dk-pv-bg";
  bg.innerHTML = `<div class="dk-pv" role="dialog" aria-label="${esc(name)}"><div class="dk-pv-h"><b>${esc(name)}</b><span class="note">${esc(note || "閲覧の記録には入りません")}</span><a class="btn ghost" href="${esc(src)}" target="_blank" rel="noopener">別のタブで開く ↗</a><button type="button" class="btn ghost dk-pv-x">閉じる</button></div><iframe src="${esc(src)}#view=FitH" title="${esc(name)}"></iframe></div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener("click", (ev) => { if (ev.target === bg) close(); });
  bg.querySelector(".dk-pv-x").addEventListener("click", close);
  document.addEventListener("keydown", function k(ev) { if (ev.key === "Escape") { close(); document.removeEventListener("keydown", k); } });
}
function dpPickerInner() {
  const opts = docsCache.filter((f) => f.active && f.is_template !== false && (f.mine || f.shared !== false));
  return `<div class="dp-lab">送る資料<span class="note">上から順に、お客様の画面のタブになります（2つ以上なら1つのリンクにまとめます）</span></div>
     <div class="dp-items"><div class="note dp-empty">まだ選んでいません</div></div>
     <div class="dp-line">
       <select class="de-sel">
         <option value="">＋ テンプレ資料から足す</option>
         ${opts.map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join("")}
       </select>
       <label class="btn ghost dp-upbtn">＋ 別の資料を足す<input type="file" class="dp-file" accept=".pdf,.xlsx,.xls,.zip,.png,.jpg,.jpeg,.gif,.webp,.txt,.csv,.tsv,.md,.mp4,.mov,.webm,.mp3,.m4a,.wav,.ogg,.aac" multiple hidden /></label>
     </div>`;
}
// 選ぶ欄・ファイル：選んだら一覧に足す（「＋送付」の窓と「URLを発行する」で同じ）
function dpOnChange(ev) {
  const sel = ev.target.closest && ev.target.closest(".de-sel");
  if (sel) {
    const wrap = sel.closest(".de-picker"); const id = parseInt(sel.value, 10);
    if (id && !dpItems(wrap).some((x) => x.id === id)) { const f = docsCache.find((x) => x.id === id); dpItems(wrap).push({ id, name: (f && f.name) || "資料" }); dpPaint(wrap); }
    sel.value = ""; return true;
  }
  const fi = ev.target.closest && ev.target.closest(".dp-file");
  if (fi) {
    const wrap = fi.closest(".de-picker");
    for (const f of [...(fi.files || [])]) { if (!DOC_OK_EXT.test(f.name)) { alert(`「${f.name}」は預かれない種類のファイルです（PDF・PowerPoint・Excel・zip・画像・テキスト・動画・音声が使えます）`); continue; } if (f.size > 1024 * 1024 * 1024) { alert(`「${f.name}」は1GBを超えています`); continue; } dpItems(wrap).push({ file: f, name: f.name.replace(/\.[a-z0-9]{1,5}$/i, "") }); }
    fi.value = ""; dpPaint(wrap); return true;
  }
  return false;
}
// 一覧の資料を登録して、順の id を返す（別の資料はここで登録する）
async function dpUploadAll(wrap, setSt) {
  const items = dpItems(wrap); const ids = [];
  for (const it of items) {
    if (it.id) { ids.push(it.id); continue; }
    if (setSt) setSt(`「${it.name}」を登録中…`);
    const doc = await docUploadOne(it.file, String(it.name || "").trim() || it.file.name.replace(/\.[a-z0-9]{1,5}$/i, ""), false,
      (p) => setSt && setSt(`「${it.name}」を送っています… ${pctText(p)}（このページを閉じないでください）`));
    it.id = doc && doc.id; if (it.id) ids.push(it.id);
  }
  if (items.some((it) => it.file)) await loadDocs();
  return ids;
}
// 送る資料の一覧（テンプレ＝id、別の資料＝まだ登録していないファイル）
function dpItems(wrap) { return wrap._items || (wrap._items = []); }
function dpPaint(wrap) {
  const items = dpItems(wrap); const box = wrap.querySelector(".dp-items");
  box.innerHTML = items.length ? items.map((it, i) => `<div class="dp-it"><span class="no">${i + 1}</span><span class="tg ${it.file ? "up" : "tp"}">${it.file ? "別の資料" : "テンプレ"}</span>${it.file ? `<input type="text" class="dp-itname" data-i="${i}" value="${esc(it.name)}" title="資料の名前（お客様のタブに出ます）" />` : `<span class="nm" data-pv="${i}" role="button" tabindex="0" title="押すと中身を見られます">${esc(it.name)}</span>`}<button type="button" class="dp-pv" data-pv="${i}" title="中身を見る">👁 見る</button><span class="mv">${i > 0 ? `<button type="button" data-up="${i}" title="上へ">↑</button>` : ""}${i < items.length - 1 ? `<button type="button" data-down="${i}" title="下へ">↓</button>` : ""}<button type="button" data-rm="${i}" title="外す">×</button></span></div>`).join("") : '<div class="note dp-empty">まだ選んでいません</div>';
  box.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => { items.splice(+b.dataset.rm, 1); dpPaint(wrap); }));
  box.querySelectorAll("[data-up]").forEach((b) => b.addEventListener("click", () => { const k = +b.dataset.up; [items[k - 1], items[k]] = [items[k], items[k - 1]]; dpPaint(wrap); }));
  box.querySelectorAll("[data-down]").forEach((b) => b.addEventListener("click", () => { const k = +b.dataset.down; [items[k + 1], items[k]] = [items[k], items[k + 1]]; dpPaint(wrap); }));
  box.querySelectorAll(".dp-itname").forEach((inp) => inp.addEventListener("input", () => { items[+inp.dataset.i].name = inp.value; }));
  box.querySelectorAll("[data-pv]").forEach((el) => el.addEventListener("click", () => {
    const it = items[+el.dataset.pv]; if (!it) return;
    if (it.file) { if (!it.url) it.url = URL.createObjectURL(it.file); docPreview(it.name || it.file.name, it.url, "まだ登録していない資料（発行すると登録されます）"); }
    else docPreview(it.name, `/api/docs/${it.id}/preview`);
  }));
}

// SalesforceからＬ担当者・メールを補完
async function deSfFill(btn) {
  const wrap = btn.closest(".de-picker");
  const company = wrap.dataset.company;
  const st = wrap.querySelector(".dp-st");
  if (!company) { if (st) st.textContent = "会社名がありません"; return; }
  btn.disabled = true; if (st) st.textContent = "SFを照会中…";
  try {
    const r = await fetch("/api/doc-links/lookup", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ names: [company] }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "照会できませんでした");
    const it = (d.items || [])[0];
    if (it && (it.contact || it.email)) {
      if (it.contact) wrap.querySelector(".dp-contact").value = it.contact;
      if (it.email) wrap.querySelector(".dp-email").value = it.email;
      if (st) st.textContent = `${it["元"] || "SF"}から補完しました`;
    } else if (st) st.textContent = "SFに該当が見つかりませんでした";
  } catch (e) { if (st) st.textContent = "失敗：" + e.message; }
  finally { btn.disabled = false; }
}

async function deIssue(btn) {
  const wrap = btn.closest(".de-picker");
  if (!wrap) return;
  const company = wrap.dataset.company;
  const sel = wrap.querySelector(".de-sel");
  const st = wrap.querySelector(".dp-st");
  const contact = wrap.querySelector(".dp-contact").value.trim();
  const email = wrap.querySelector(".dp-email").value.trim();
  const setSt = (m) => { if (st) st.textContent = m || ""; };
  btn.disabled = true; setSt("発行中…");
  try {
    const items = dpItems(wrap);
    if (!items.length) throw new Error("送る資料を選んでください（テンプレから足すか、別の資料を足してください）");
    const ids = [];
    for (const it of items) {
      if (it.id) { ids.push(it.id); continue; }
      setSt(`「${it.name}」を登録中…`);
      // この商談だけの資料（テンプレ一覧・選択欄には出さない）
      const doc = await docUploadOne(it.file, String(it.name || "").trim() || it.file.name.replace(/\.[a-z0-9]{1,5}$/i, ""), false,
        (p) => setSt(`「${it.name}」を送っています… ${pctText(p)}（このページを閉じないでください）`));
      it.id = doc && doc.id; if (it.id) ids.push(it.id);
    }
    if (items.some((it) => it.file)) await loadDocs();
    const docId = ids[0];
    setSt("URLを発行中…");
    const r = await fetch("/api/doc-links", {
      method: "POST", headers: { "content-type": "application/json" },
      // 期限は付けない。25MB を超える資料が入っているときだけ、サーバー側で1週間にする（2026-12-09 田中さん）
      body: JSON.stringify({ docId, docIds: ids, rows: [{ company, contact, email }], expiry: "0" }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "発行できませんでした");
    const newUrl = (d.links && d.links[0] && d.links[0].url) || "";
    say("deStatus", `「${company}」にURLを発行しました${ids.length > 1 ? `（資料${ids.length}点を1つのリンクに）` : ""}`, 4000);
    // その場でURLをコピーできるように表示する
    wrap.innerHTML =
      `<div class="dp-line"><span class="dp-done">URLを発行しました${d.links && d.links[0] && d.links[0].expires_at ? `（${new Date(d.links[0].expires_at).getMonth() + 1}/${new Date(d.links[0].expires_at).getDate()} まで開けます）` : ""}</span></div>
       <div class="dp-line">
         <input type="text" class="dp-url" readonly value="${esc(newUrl)}" />
         <button type="button" class="btn de-copy" data-url="${esc(newUrl)}">コピー</button>
       </div>
       <div class="dp-line"><button type="button" class="btn ghost de-done">閉じて更新</button></div>`;
    // 開いたらすぐ選択状態にして、そのままコピーしやすく
    const uEl = wrap.querySelector(".dp-url");
    if (uEl) { uEl.focus(); uEl.select(); }
  } catch (e) { btn.disabled = false; setSt("失敗：" + e.message); }
}

// URLをクリップボードにコピーする
function deCopyUrl(url, btn) {
  if (!url) return;
  navigator.clipboard.writeText(url).then(() => {
    say("deStatus", "URLをコピーしました", 2000);
    if (btn) { const t = btn.textContent; btn.textContent = "コピーしました"; setTimeout(() => { btn.textContent = t; }, 1500); }
  }).catch(() => say("deStatus", "コピーできませんでした。表示のURLを手動でコピーしてください", 4000));
}

// 資料チップをクリックしたら、その下にURLを表示する（見る・コピー・開く）
function deShowUrl(chip) {
  const card = chip.closest(".de-card");
  if (card) card.querySelectorAll(".de-urlbox").forEach((x) => x.remove());   // 同じカードの既存パネルは閉じる
  const url = chip.dataset.url || "";
  const nameEl = chip.querySelector(".de-chip-t");
  const name = nameEl ? nameEl.textContent : "資料";
  const box = document.createElement("div");
  box.className = "de-picker de-urlbox";
  box.innerHTML =
    `<div class="dp-line"><span class="dp-done">${esc(name)} のURL</span></div>
     <div class="dp-line">
       <input type="text" class="dp-url" readonly value="${esc(url)}" />
       <button type="button" class="btn de-copy" data-url="${esc(url)}">コピー</button>
       <a class="btn ghost" href="${esc(url)}" target="_blank" rel="noopener">開く</a>
       <button type="button" class="btn ghost de-urlclose">閉じる</button>
     </div>`;
  const row = chip.closest(".de-row");
  if (row && row.parentNode) row.parentNode.insertBefore(box, row.nextSibling);
  const uEl = box.querySelector(".dp-url");
  if (uEl) { uEl.focus(); uEl.select(); }
}

if ($("deList")) {
  $("deList").addEventListener("click", (ev) => {
    const chip = ev.target.closest(".de-chip");
    const add = ev.target.closest(".de-add");
    const issue = ev.target.closest(".de-issue");
    const cancel = ev.target.closest(".de-cancel");
    const sf = ev.target.closest(".de-sf");
    const copy = ev.target.closest(".de-copy");
    const done = ev.target.closest(".de-done");
    const urlclose = ev.target.closest(".de-urlclose");
    // 資料チップ：通常クリックでURLを表示（Ctrl/⌘＋クリックは新規タブで開く）
    if (chip && !ev.metaKey && !ev.ctrlKey) { ev.preventDefault(); deShowUrl(chip); return; }
    if (urlclose) { ev.preventDefault(); const b = urlclose.closest(".de-urlbox"); if (b) b.remove(); return; }
    if (add) { ev.preventDefault(); deOpenPicker(add); }
    else if (sf) { ev.preventDefault(); deSfFill(sf); }
    else if (issue) { ev.preventDefault(); deIssue(issue); }
    else if (copy) { ev.preventDefault(); deCopyUrl(copy.dataset.url, copy); }
    else if (done) { ev.preventDefault(); loadDeals(); }
    else if (cancel) { ev.preventDefault(); loadDeals(); }
  });
  // 「＋新しい資料を登録」を選んだらファイル欄を出す
  $("deList").addEventListener("change", (ev) => {
    if (dpOnChange(ev)) return;
    const sel = null;
    if (sel) {
      const wrap = sel.closest(".de-picker"); const id = parseInt(sel.value, 10);
      if (id && !dpItems(wrap).some((x) => x.id === id)) { const f = docsCache.find((x) => x.id === id); dpItems(wrap).push({ id, name: (f && f.name) || "資料" }); dpPaint(wrap); }
      sel.value = ""; return;
    }
    const fi = ev.target.closest(".dp-file");
    if (fi) {
      const wrap = fi.closest(".de-picker");
      for (const f of [...(fi.files || [])]) { if (!DOC_OK_EXT.test(f.name)) { alert(`「${f.name}」は預かれない種類のファイルです（PDF・PowerPoint・Excel・zip・画像・テキスト・動画・音声が使えます）`); continue; } if (f.size > 1024 * 1024 * 1024) { alert(`「${f.name}」は1GBを超えています`); continue; } dpItems(wrap).push({ file: f, name: f.name.replace(/\.[a-z0-9]{1,5}$/i, "") }); }
      fi.value = ""; dpPaint(wrap);
    }
  });
}
if ($("deReload")) $("deReload").addEventListener("click", loadDeals);
if ($("deSearch")) $("deSearch").addEventListener("keydown", (e) => { if (e.key === "Enter") loadDeals(); });

// 資料タブの ⋮ メニューの開閉（#dfList は再描画されても要素自体は残るので、委譲を一度だけ張る）
function dfCloseMenus() {
  const l = $("dfList");
  if (l) l.querySelectorAll(".dk-menu").forEach((m) => (m.hidden = true));
}
if ($("dfList")) {
  $("dfList").addEventListener("click", (ev) => {
    const kb = ev.target.closest(".dk-menu-btn");
    if (!kb) return;
    ev.stopPropagation();
    const menu = kb.parentElement.querySelector(".dk-menu");
    const willOpen = menu && menu.hidden;
    dfCloseMenus();
    if (menu) menu.hidden = !willOpen;
  });
}
// メニューの外をクリックしたら閉じる
document.addEventListener("click", (ev) => {
  if (ev.target.closest && (ev.target.closest(".dk-menu") || ev.target.closest(".dk-menu-btn"))) return;
  dfCloseMenus();
});

// 最初の読み込み
(async () => {
  await loadDocs();
  loadLinks();
  loadDeals();
})();

// ───────── スプレッドシートへの記録の設定 ─────────
async function loadSheetConfig() {
  if (!$("shId")) return;
  try {
    const d = await (await fetch("/api/doc-sheet")).json();
    $("shId").value = d.sheetId || "";
    $("shName").value = d.sheetName || "";
    $("shOwner").value = d.owner || "";
  } catch {}
}

if ($("shSave")) {
  const body = () => ({
    sheetId: $("shId").value, sheetName: $("shName").value, owner: $("shOwner").value,
  });
  $("shSave").addEventListener("click", async () => {
    say("shStatus", "保存しています…");
    try {
      const r = await fetch("/api/doc-sheet", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify(body()),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "保存できませんでした");
      if (d.docSheetId) $("shId").value = d.docSheetId;  // URLからIDだけ取り出したものに直す
      say("shStatus", "保存しました", 4000);
    } catch (e) { say("shStatus", "失敗: " + e.message); }
  });
  $("shTest").addEventListener("click", async () => {
    say("shStatus", "書き込んでみています…");
    try {
      const r = await fetch("/api/doc-sheet/test", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(body()),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "書き込めませんでした");
      say("shStatus", `「${d.title}」に書き込めました。シートを確認してください`, 8000);
    } catch (e) { say("shStatus", "失敗: " + e.message); }
  });
}

loadSheetConfig();


// ───────────────────────────────────────────────────────────
// 名簿ファイルからまとめて発行する
//
// ① ファイルを選ぶ → 何件・どの列かを下見する（まだ発行しない）
// ② 「この内容で発行する」を押したら、100件ずつ発行して進み具合を出す
// ───────────────────────────────────────────────────────────
let blItems = [];      // 下見で読み取った宛先
let blJobId = "";      // いま発行中の受付番号
let blTimer = null;

function blSay(t, ms) {
  const e = $("blStatus");
  if (!e) return;
  e.textContent = t || "";
  if (ms) setTimeout(() => { if (e.textContent === t) e.textContent = ""; }, ms);
}

// ① 下見
async function blPreview(file) {
  if (!file) return;
  blSay("ファイルを読んでいます…");
  $("blPreview").innerHTML = "";
  const fd = new FormData();
  fd.append("file", file);
  try {
    const r = await fetch("/api/doc-links/preview", { method: "POST", body: fd });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "読み取れませんでした");
    blItems = d.items || [];
    const 列 = d["列"] || {};
    const 先頭 = d["先頭"] || [];
    const 飛ばした = d["飛ばした"] || [];
    $("blPreview").innerHTML =
      `<div class="bl-prev">` +
      `<b>${d["件数"]}件</b> 読み取りました（${esc(d["種類"] || "")}` +
      (d["シート"] ? `／シート「${esc(d["シート"])}」` : "") + `）<br>` +
      `会社名：${esc(列["会社名"] || "")}　担当者名：${esc(列["担当者名"] || "")}　メール：${esc(列["メール"] || "")}` +
      (d["見出しあり"] ? "（1行目は見出しとして飛ばしました）" : "（見出しは無いものとして読みました）") +
      (飛ばした.length ? `<br><span class="bl-warn">${飛ばした.length}行は飛ばしました（メールの形が違うなど）</span>` : "") +
      (先頭.length ? `<table><tr><th>会社名</th><th>担当者名</th><th>メール</th></tr>` +
        先頭.map((x) => `<tr><td>${esc(x.company)}</td><td>${esc(x.name)}</td><td>${esc(x.email)}</td></tr>`).join("") +
        `</table><span class="bl-prog-sub">先頭5件です。列がずれていないか確かめてください。</span>` : "") +
      `</div>` +
      `<div class="ap-cfg-actions">
         <button class="btn" id="blGo">この内容で ${d["件数"]}件 発行する</button>
         <button class="btn ghost" id="blClear">やめる</button>
       </div>`;
    blSay("");
    $("blGo").addEventListener("click", blStart);
    $("blClear").addEventListener("click", () => { blItems = []; $("blPreview").innerHTML = ""; });
  } catch (e) {
    blSay("失敗：" + e.message, 8000);
  }
}

// ② 発行を始める
async function blStart() {
  const docId = parseInt($("blDoc").value, 10);
  if (!docId) { blSay("送る資料を選んでください", 5000); return; }
  if (!blItems.length) { blSay("先にファイルを選んでください", 5000); return; }
  if (!confirm(`${blItems.length}件のURLを発行します。よろしいですか？\n（数千件だと1〜2分かかります）`)) return;

  $("blPreview").innerHTML = "";
  $("blProgress").hidden = false;
  $("blOpenList").hidden = true;
  blProg({ done: 0, total: blItems.length, made: 0, failed: 0, 状態: "発行中", 経過秒: 0 });
  try {
    const r = await fetch("/api/doc-links/bulk", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ docId, items: blItems }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "始められませんでした");
    blJobId = d.id;
    blWatch();
  } catch (e) {
    blSay("失敗：" + e.message, 8000);
    $("blProgress").hidden = true;
  }
}

// 進み具合を出す
function blProg(j) {
  const pct = j.total ? Math.round((j.done / j.total) * 100) : 0;
  $("blBarIn").style.width = pct + "%";
  const nokori = j.done && j.経過秒 ? Math.max(0, Math.round((j.経過秒 / j.done) * (j.total - j.done))) : null;
  $("blProgTxt").innerHTML =
    `${esc(j["状態"] || "")}　${j.done} / ${j.total}件（${pct}%）` +
    `<span class="bl-prog-sub">　発行 ${j.made}件` +
    (j.failed ? ` ／ <span class="bl-warn">失敗 ${j.failed}件</span>` : "") +
    (j.state === "running" && nokori !== null ? ` ／ あと ${nokori}秒ほど` : ` ／ ${j.経過秒}秒`) +
    `</span>`;
}

// 1秒ごとに進み具合を聞く
function blWatch() {
  clearInterval(blTimer);
  blTimer = setInterval(async () => {
    if (!blJobId) return clearInterval(blTimer);
    try {
      const d = await (await fetch(`/api/doc-links/bulk/${encodeURIComponent(blJobId)}`)).json();
      if (d.error) throw new Error(d.error);
      blProg(d);
      if (d.state !== "running") {
        clearInterval(blTimer);
        $("blCancel").hidden = true;
        $("blOpenList").hidden = false;
        blSay(d.state === "done" ? `${d.made}件のURLを発行しました` : `止めました（${d.made}件は発行済み）`, 12000);
        loadLinks();   // 発行したURLの一覧を読み直す
      }
    } catch (e) {
      clearInterval(blTimer);
      blSay("進み具合を見られませんでした：" + e.message, 8000);
    }
  }, 1000);
}

if ($("blFile")) {
  $("blFile").addEventListener("change", (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    blPreview(f);
  });
  $("blCancel").addEventListener("click", async () => {
    if (!blJobId) return;
    if (!confirm("発行を止めます。ここまでのぶんは残ります。よろしいですか？")) return;
    try {
      await fetch(`/api/doc-links/bulk/${encodeURIComponent(blJobId)}/cancel`, { method: "POST" });
      blSay("止めています…");
    } catch {}
  });
  $("blOpenList").addEventListener("click", () => {
    // 閲覧状況のタブへ移る
    const tab = document.querySelector('[data-dpane="track"]');
    if (tab) tab.click();
  });
}


// ───────────────────────────────────────────────────────────
// メルマガ用の共通URL
//
// 全員に同じURLを送る。誰が見たかは、配信システムの差し込みタグで分かる。
// ───────────────────────────────────────────────────────────
async function makeSharedLink() {
  {
    const docId = parseInt($("shDoc").value, 10);
    const st = $("shStatus"), box = $("shBox");
    // 押したことが必ず分かるようにする（無反応に見えないため）
    if (st) st.textContent = "…";
    if (!docId) { st.textContent = "資料を選んでください"; return; }
    st.textContent = "用意しています…";
    box.innerHTML = "";
    try {
      const r = await fetch("/api/doc-links/shared", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ docId }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "作れませんでした");
      st.textContent = "";
      const ways = d["貼り方"] || {};
      box.innerHTML =
        `<div class="sh-box">
           <div class="sh-lb">この資料の共通URL</div>
           <div class="sh-url"><code>${esc(d.url)}</code>
             <button type="button" class="btn ghost sh-copy" data-u="${esc(d.url)}">コピー</button></div>
           <div class="sh-lb">配信システムに貼るときは、下のどれかを使ってください</div>
           ${Object.entries(ways).map(([name, url]) => `
             <div class="sh-row">
               <span class="sh-name">${esc(name)}</span>
               <code class="sh-code">${esc(url)}</code>
               <button type="button" class="btn ghost sh-copy" data-u="${esc(url)}">コピー</button>
             </div>`).join("")}
           <p class="note">差し込みタグが働かなかった場合は、「名乗りなし」として数だけ記録します。<br>
           開いた人の一覧は、下の「閲覧状況」で見られます。</p>
           <button type="button" class="btn ghost" id="shWho" data-id="${esc(String(d.linkId || ""))}">誰が見たかを見る</button>
           <div id="shWhoBox"></div>
         </div>`;
      box.querySelectorAll(".sh-copy").forEach((b) =>
        b.addEventListener("click", () => {
          navigator.clipboard.writeText(b.dataset.u)
            .then(() => { b.textContent = "コピーしました"; setTimeout(() => (b.textContent = "コピー"), 2000); })
            .catch(() => { b.textContent = "できませんでした"; });
        }));
      const who = $("shWho");
      if (who) who.addEventListener("click", () => loadSharedViewers(d.slug));
    } catch (e) {
      st.textContent = "失敗：" + e.message;
    }
  }
}

// 共通URLを、誰が開いたか
async function loadSharedViewers(slug) {
  const box = $("shWhoBox");
  if (!box) return;
  box.innerHTML = "読み込んでいます…";
  try {
    const links = await (await fetch("/api/doc-links?limit=200")).json();
    const hit = (links.links || []).find((x) => x.slug === slug);
    if (!hit) { box.innerHTML = "まだ誰も開いていません。"; return; }
    const d = await (await fetch(`/api/doc-links/${hit.id}/viewers`)).json();
    const items = d.items || [];
    if (!items.length) { box.innerHTML = "まだ誰も開いていません。"; return; }
    // 日本時間で出す
    const when = (v) => {
      const x = new Date(v);
      if (isNaN(x.getTime())) return "";
      const j = new Date(x.getTime() + 9 * 3600 * 1000);
      const p2 = (n) => String(n).padStart(2, "0");
      return `${j.getUTCMonth() + 1}/${j.getUTCDate()} ${p2(j.getUTCHours())}:${p2(j.getUTCMinutes())}`;
    };
    box.innerHTML =
      `<div class="note">${items.length}人が開きました</div>` +
      `<table class="sh-table"><tr><th>相手</th><th>回数</th><th>滞在</th><th>到達</th><th>最後に見た</th></tr>` +
      items.map((x) => `<tr>
        <td>${esc(x["相手"])}${x["名前"] ? `<br><small>${esc(x["名前"])}</small>` : ""}</td>
        <td>${x["回数"]}</td>
        <td>${Math.round(x["秒"] / 6) / 10}分</td>
        <td>${x["到達"] || "-"}</td>
        <td>${esc(when(x["最後"]))}</td>
      </tr>`).join("") + `</table>`;
  } catch (e) {
    box.innerHTML = "見られませんでした：" + esc(e.message);
  }
}


// ───────────────────────────────────────────────────────────
// 調整URLのトラッキング（外部のURLへ転送しつつ、誰が開いたかを記録）
// ───────────────────────────────────────────────────────────
async function jpCreate(shared) {
  const st = $("jpStatus"), box = $("jpBox");
  const url = ($("jpUrl") && $("jpUrl").value || "").trim();
  if (!url) { if (st) st.textContent = "転送先のURLを入れてください"; return; }
  if (st) st.textContent = "作っています…";
  try {
    const r = await fetch("/api/jump", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: $("jpTitle").value, targetUrl: url, shared }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "作れませんでした");
    if (st) st.textContent = "";
    const ways = d["貼り方"];
    box.innerHTML =
      `<div class="sh-box">
         <div class="sh-lb">${d["共通"] ? "Pardot用の共通URL" : "この1本のURL"}</div>
         <div class="sh-url"><code>${esc(d.url)}</code>
           <button type="button" class="btn ghost jp-copy" data-u="${esc(d.url)}">コピー</button></div>
         <div class="sh-lb">転送先</div>
         <div class="sh-code">${esc(d["転送先"])}</div>
         ${ways ? `<div class="sh-lb">Pardotに貼るときは、こちらを使ってください</div>` +
           Object.entries(ways).map(([k, u]) => `
             <div class="sh-row">
               <span class="sh-name">${esc(k)}</span>
               <code class="sh-code">${esc(u)}</code>
               <button type="button" class="btn ghost jp-copy" data-u="${esc(u)}">コピー</button>
             </div>`).join("") : ""}
       </div>`;
    box.querySelectorAll(".jp-copy").forEach((b) =>
      b.addEventListener("click", () => {
        navigator.clipboard.writeText(b.dataset.u)
          .then(() => { b.textContent = "コピーしました"; setTimeout(() => (b.textContent = "コピー"), 2000); })
          .catch(() => { b.textContent = "できませんでした"; });
      }));
  } catch (e) { if (st) st.textContent = "失敗：" + e.message; }
}

async function jpLoadList() {
  const box = $("jpListBox");
  if (!box) return;
  box.innerHTML = "読み込んでいます…";
  try {
    const d = await (await fetch("/api/jump")).json();
    const items = d.items || [];
    if (!items.length) { box.innerHTML = '<div class="note">まだありません。</div>'; return; }
    box.innerHTML =
      `<table class="sh-table"><tr><th>名前</th><th>kinbotのURL</th><th>開いた回数</th><th>人数</th><th></th></tr>` +
      items.map((x) => `<tr>
        <td>${esc(x.title)}${x["共通"] ? "（共通）" : ""}<br><small>${esc(x["転送先"])}</small></td>
        <td><code style="font-size:11px">${esc(x.url)}</code></td>
        <td>${x["閲覧"]}</td>
        <td>${x["人数"]}</td>
        <td><button type="button" class="btn ghost jp-who" data-id="${x.id}">誰が開いたか</button></td>
      </tr>`).join("") + `</table><div id="jpWho"></div>`;
    box.querySelectorAll(".jp-who").forEach((b) =>
      b.addEventListener("click", () => jpViewers(b.dataset.id)));
  } catch (e) { box.innerHTML = "読み込めませんでした：" + esc(e.message); }
}

async function jpViewers(id) {
  const box = $("jpWho");
  if (!box) return;
  box.innerHTML = "読み込んでいます…";
  try {
    const d = await (await fetch(`/api/jump/${encodeURIComponent(id)}/viewers`)).json();
    const items = d.items || [];
    if (!items.length) { box.innerHTML = '<div class="note">まだ誰も開いていません。</div>'; return; }
    const when = (v) => {
      const x = new Date(v);
      if (isNaN(x.getTime())) return "";
      const j = new Date(x.getTime() + 9 * 3600 * 1000);
      const p = (n) => String(n).padStart(2, "0");
      return `${j.getUTCMonth() + 1}/${j.getUTCDate()} ${p(j.getUTCHours())}:${p(j.getUTCMinutes())}`;
    };
    box.innerHTML =
      `<div class="note">${items.length}人が開きました</div>` +
      `<table class="sh-table"><tr><th>相手</th><th>回数</th><th>はじめて</th><th>最後</th></tr>` +
      items.map((x) => `<tr>
        <td>${esc(x["相手"])}${x["名前"] ? `<br><small>${esc(x["名前"])}</small>` : ""}</td>
        <td>${x["回数"]}</td>
        <td>${esc(when(x["最初"]))}</td>
        <td>${esc(when(x["最後"]))}</td>
      </tr>`).join("") + `</table>`;
  } catch (e) { box.innerHTML = "見られませんでした：" + esc(e.message); }
}




// 開かれたときにChatへ知らせるかどうか
async function jpLoadNotify() {
  if (!$("jpNotify")) return;
  try {
    const d = await (await fetch("/api/jump/notify")).json();
    $("jpNotify").checked = d.enabled !== false;
  } catch {}
}

async function jpSaveNotify() {
  const st = $("jpNotifySt");
  if (st) st.textContent = "保存しています…";
  try {
    await fetch("/api/jump/notify", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: $("jpNotify").checked }),
    });
    if (st) {
      st.textContent = $("jpNotify").checked ? "知らせます" : "知らせません";
      setTimeout(() => (st.textContent = ""), 4000);
    }
  } catch (e) { if (st) st.textContent = "失敗：" + e.message; }
}

jpLoadNotify();

// 会社名からSalesforceを引いて、担当者とメールを埋める
async function dsLookupFill() {
  const say = (m) => { const e = $("dsLookupSt"); if (e) e.textContent = m || ""; };
  const ta = $("dsRows");
  if (!ta) return;
  const rows = parseRows(ta.value);
  if (!rows.length) { say("先に会社名を貼ってください"); return; }
  const btn = $("dsLookup");
  if (btn) btn.disabled = true;
  say(`${rows.length}件を探しています…`);
  try {
    // 30件ずつ調べる（多いと時間がかかるため）
    const 埋めた = [];
    for (let i = 0; i < rows.length; i += 30) {
      const part = rows.slice(i, i + 30);
      say(`探しています… ${Math.min(i + 30, rows.length)} / ${rows.length}件`);
      const r = await fetch("/api/doc-links/lookup", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ names: part.map((x) => x.company) }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "探せませんでした");
      (d.items || []).forEach((found, k) => {
        const もと = part[k] || {};
        埋めた.push({
          company: もと.company,
          // すでに書いてあるものは、そのまま活かす
          contact: もと.contact || found.contact || "",
          email: もと.email || found.email || "",
        });
      });
    }
    // 貼り直す（1行1件、タブ区切り）
    ta.value = 埋めた.map((x) => [x.company, x.contact, x.email].filter(Boolean).join("\t")).join("\n");
    dsShowRead();
    const 見つかった = 埋めた.filter((x) => x.email || x.contact).length;
    say(`${見つかった} / ${埋めた.length}件が見つかりました`);
  } catch (e) { say("失敗：" + e.message); }
  finally { if (btn) btn.disabled = false; }
}
if ($("dsLookup")) $("dsLookup").addEventListener("click", dsLookupFill);

// 貼った内容を読み取って、発行前に確かめられるように見せる
function dsShowRead() {
  const box = document.getElementById("dsRead");
  if (!box) return;
  const rows = parseRows((document.getElementById("dsRows") || {}).value || "");
  if (!rows.length) { box.innerHTML = ""; return; }
  const 足りない = rows.filter((r) => !r.email).length;
  box.innerHTML =
    `<div class="ds-read-h">
       <b>${rows.length}件</b>の宛先を読み取りました
       ${足りない ? `<span class="ds-warn">メールが空：${足りない}件</span>` : '<span class="ds-ok">すべてメールあり</span>'}
     </div>
     <div class="ds-read-b"><table>
       <tr><th style="width:44%">会社名</th><th style="width:20%">担当者</th><th>メール</th></tr>
       ${rows.map((r) => `<tr>
         <td>${esc(r.company)}</td>
         <td class="${r.contact ? "" : "miss"}">${esc(r.contact) || "—"}</td>
         <td class="${r.email ? "" : "miss"}">${esc(r.email) || "—"}</td>
       </tr>`).join("")}
     </table></div>`;
}
if (document.getElementById("dsRows")) {
  let _t = 0;
  document.getElementById("dsRows").addEventListener("input", () => {
    clearTimeout(_t); _t = setTimeout(dsShowRead, 300);
  });
}

// 資料の並び替え：カードそのものを上下にドラッグする（マウスでもスマホの指でも）。離したら、その人の並び順として保存する
function wireDocDrag(list) {
  if (!list) return;
  const rows = () => [...list.querySelectorAll(".dk-row.dk-sortable")];
  let st = null;   // { row, startY, startTop, moved, ph }
  const save = async () => {
    const ids = [...list.querySelectorAll(".dk-row")].map((r) => Number(r.dataset.id));
    try {
      const r = await fetch("/api/docs/order", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids }) });
      if (!r.ok) throw new Error();
      const pos = new Map(ids.map((id, i) => [id, i]));
      docsCache.sort((a, b) => (Number(b.active) - Number(a.active)) || ((pos.has(a.id) ? pos.get(a.id) : 1e9) - (pos.has(b.id) ? pos.get(b.id) : 1e9)));
      for (const id of ["dkDoc", "dsDoc", "blDoc", "shDoc"]) {
        const sel = $(id); if (!sel) continue;
        const cur = sel.value; const opts = [...sel.options];
        const head = opts.filter((o) => !o.value);
        const rest = opts.filter((o) => o.value).sort((a, b) => (pos.has(Number(a.value)) ? pos.get(Number(a.value)) : 1e9) - (pos.has(Number(b.value)) ? pos.get(Number(b.value)) : 1e9));
        sel.innerHTML = ""; [...head, ...rest].forEach((o) => sel.add(o)); sel.value = cur;
      }
    } catch { alert("並び順を保存できませんでした"); }
  };
  rows().forEach((row) => {
    row.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || (e.target.closest && e.target.closest("button, a, input, select, textarea, .dk-menu"))) return;
      st = { row, startY: e.clientY, moved: false, pid: e.pointerId, timer: null, ready: e.pointerType === "mouse" };
      // 指のときは少し長押ししてから動かす（ふつうのスクロールと分けるため）
      if (!st.ready) st.timer = setTimeout(() => { if (st && !st.moved) { st.ready = true; row.classList.add("dk-lift"); if (navigator.vibrate) navigator.vibrate(15); } }, 280);
    });
  });
  const onMove = (e) => {
    if (!st || e.pointerId !== st.pid) return;
    const dy = e.clientY - st.startY;
    if (!st.moved) {
      if (!st.ready) { if (Math.abs(dy) > 8) { clearTimeout(st.timer); st = null; } return; }   // 長押し前に動いたらスクロール
      if (Math.abs(dy) < 5) return;
      st.moved = true;
      const r = st.row.getBoundingClientRect();
      st.ph = document.createElement("div"); st.ph.className = "dk-ph"; st.ph.style.height = `${r.height}px`;
      st.row.after(st.ph);
      st.row.classList.add("dk-dragging", "dk-lift");
      st.row.style.width = `${r.width}px`; st.row.style.left = `${r.left}px`; st.row.style.top = `${r.top}px`;
      st.offY = e.clientY - r.top;
      document.body.classList.add("dk-sorting");
    }
    e.preventDefault();
    st.row.style.top = `${e.clientY - st.offY}px`;
    // 置き場所（いちばん近いカードの上か下）
    const others = rows().filter((x) => x !== st.row);
    let placed = false;
    for (const o of others) {
      const r = o.getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) { if (st.ph.nextElementSibling !== o) o.before(st.ph); placed = true; break; }
    }
    if (!placed && others.length) { const last = others[others.length - 1]; if (last.nextElementSibling !== st.ph) last.after(st.ph); }
  };
  const onUp = (e) => {
    if (!st || e.pointerId !== st.pid) return;
    clearTimeout(st.timer);
    const s0 = st; st = null;
    s0.row.classList.remove("dk-lift");
    if (!s0.moved) return;
    s0.ph.replaceWith(s0.row);
    s0.row.classList.remove("dk-dragging");
    s0.row.style.width = s0.row.style.left = s0.row.style.top = "";
    document.body.classList.remove("dk-sorting");
    // 並び替えたあとのクリックで、メニューなどが開かないように
    const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    s0.row.addEventListener("click", stop, { capture: true, once: true });
    setTimeout(() => s0.row.removeEventListener("click", stop, { capture: true }), 50);
    save();
  };
  window.addEventListener("pointermove", onMove, { passive: false });
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}
