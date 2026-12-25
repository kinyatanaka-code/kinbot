// ===== プロンプト設定の DOC / MOCHICA の切りかえ（2026-11-17 田中さん「プロンプト設定はDOCとMOCHICAでわけてほしい」）=====
//   MOCHICA を選ぶと、チェック項目・要約の指示・御礼メール（指示・例文）を MOCHICA 用として読み書きする（SHOBO で使う）。
//   選んだほうはこのブラウザで覚える。どちらかは ?biz=mochica でも開ける
let PROMPT_BIZ = (() => { try { const qs = new URLSearchParams(location.search); const q = qs.get("biz"); if (q) return q === "mochica" ? "mochica" : "doc";
  /* SHOBO の中から開いたときは、はじめから MOCHICA 用 */ if (qs.get("app") === "mochica") return "mochica"; return localStorage.getItem("kbPromptBiz") === "mochica" ? "mochica" : "doc"; } catch { return "doc"; } })();
const PROMPT_RELOAD = [];
function promptQ() { return PROMPT_BIZ === "mochica" ? "?biz=mochica" : ""; }
// 通知（トーストが使えないときはダイアログ）
function kbNotify(msg) { if (window.kbToast) window.kbToast(msg); else alert(msg); }

// public/settings.js
const $ = (id) => document.getElementById(id);

async function load() {
  try {
    const res = await fetch("/api/settings");
    const data = await res.json();
    const s = data.settings || {};
    $("botName").value = s.botName || "";
    $("repName").value = s.repName || "";
    $("languageCode").value = s.languageCode || "ja";
    $("transcribeProvider").value = s.transcribeProvider || "recallai";
    $("deepgramModel").value = s.deepgramModel || "nova-2";
    $("analyzeIntervalSec").value = Math.round((s.analyzeIntervalMs || 20000) / 1000);
    $("calendarFilter").value = s.calendarFilter || "";

    const st = data.status || {};
    $("statusTable").innerHTML = `
      <tr><td>要約エンジン</td><td>${st.llmProvider || "-"}（${st.llmModel || "-"}）</td></tr>
      <tr><td>履歴の保存(DB)</td><td>${st.dbEnabled ? "有効" : "無効（DATABASE_URL未設定）"}</td></tr>
      <tr><td>ライブ映像配信(Mux)</td><td id="muxStatusCell">${st.muxConfigured ? "確認中…" : "未設定（MUX_TOKEN_ID/SECRET未設定）"}</td></tr>
      <tr><td>公開URL</td><td>${st.publicUrl || "-"}</td></tr>`;
    if (st.muxConfigured) {
      try {
        const mx = await (await fetch("/api/mux/status")).json();
        const cell = document.getElementById("muxStatusCell");
        if (cell) cell.textContent = mx.ok ? "有効（接続OK）" : "キーが無効の可能性: " + (mx.error || "認証エラー");
      } catch {}
    }
  } catch {
    $("persistNote").textContent = "設定の読み込みに失敗しました。";
  }
}

$("saveBtn").addEventListener("click", async () => {
  const body = {
    botName: $("botName").value.trim(),
    repName: $("repName").value.trim(),
    languageCode: $("languageCode").value,
    transcribeProvider: $("transcribeProvider").value,
    deepgramModel: $("deepgramModel").value.trim() || "nova-2",
    analyzeIntervalMs: (Number($("analyzeIntervalSec").value) || 20) * 1000,
  };
  try {
    const res = await fetch("/api/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const r = await res.json();
    $("saved").hidden = false;
    setTimeout(() => ($("saved").hidden = true), 1500);
    $("persistNote").textContent = r.persisted
      ? "保存しました（次回の入室から反映）。"
      : "一時保存しました。永続化には DATABASE_URL（Postgres）の設定が必要です。再起動で消えます。";
  } catch {
    $("persistNote").textContent = "保存に失敗しました。";
  }
});

async function loadCalendar() {
  const statusEl = $("calStatus");
  const connectBtn = $("calConnect");
  const disconnectBtn = $("calDisconnect");
  const eventsEl = $("calEvents");
  const gsCal = $("gsCalendar");
  const gsDrive = $("gsDrive");
  try {
    const res = await fetch("/api/calendar/status");
    const d = await res.json();
    if (!d.configured) {
      statusEl.textContent = "未設定（GOOGLE_CLIENT_ID / SECRET が必要）";
      eventsEl.innerHTML = "";
      if (gsCal) gsCal.textContent = "—";
      if (gsDrive) gsDrive.textContent = "—";
      return;
    }
    // カレンダー/ドライブの個別状態
    if (gsCal) gsCal.textContent = d.connected ? (d.error ? "権限エラー" : "連携済み") : "未連携";
    if (gsDrive) {
      gsDrive.textContent = "確認中…";
      fetch("/api/drive/status")
        .then((r) => r.json())
        .then((ds) => {
          if (gsDrive) gsDrive.textContent = !ds.googleConnected ? "未連携" : ds.driveReady ? "連携済み" : "未許可（再連携が必要）";
        })
        .catch(() => { if (gsDrive) gsDrive.textContent = "確認失敗"; });
    }
    if (d.connected) {
      connectBtn.hidden = true;
      disconnectBtn.hidden = false;
      if (d.error) {
        statusEl.textContent = "連携済み（権限エラー）";
        statusEl.classList.remove("ok");
        eventsEl.innerHTML = `<li><span class="ev-when">エラー: ${escapeHtml(d.error)}<br>「解除」→「連携する」でやり直し、Googleの画面で<b>カレンダー閲覧の許可にチェック</b>を入れてください。</span></li>`;
        return;
      }
      statusEl.textContent = d.email ? `連携済み（${d.email}）` : "連携済み（アカウント取得中…再連携で表示されます）";
      statusEl.classList.add("ok");
      const evs = d.events || [];
      eventsEl.innerHTML = evs.length
        ? evs
            .map((e) => {
              const when = new Date(e.start).toLocaleString("ja-JP", {
                hour: "2-digit",
                minute: "2-digit",
              });
              const done = new Date(e.start).getTime() < Date.now();
              return `<li><span>${escapeHtml(e.title)} <span class="badge">Zoom</span></span><span class="ev-when">${when}${done ? "（済）" : " 入室予定"}</span></li>`;
            })
            .join("")
        : '<li><span class="ev-when">今日、Zoomリンク付きの予定はありません。</span></li>';
    } else {
      statusEl.textContent = "未連携";
      statusEl.classList.remove("ok");
      connectBtn.hidden = false;
      disconnectBtn.hidden = true;
      eventsEl.innerHTML = "";
    }
  } catch {
    statusEl.textContent = "状態の取得に失敗しました";
  }
}
function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}
document.getElementById("calDisconnect").addEventListener("click", async () => {
  await fetch("/api/calendar/disconnect", { method: "POST" });
  loadCalendar();
});

load();
loadCalendar();

// ---- 登録リンク ----
let links = [];
async function loadLinks() {
  try {
    const res = await fetch("/api/links");
    const d = await res.json();
    links = Array.isArray(d.links) ? d.links : [];
  } catch {
    links = [];
  }
  renderLinks();
  loadMyMeetingUrl();
}
// いまスマートリンクの行き先に選んでいるURL
let myMeetingUrl = "";

// URLの細かい違い（末尾のスラッシュや大文字小文字）を無視して比べる
function sameUrl(a, b) {
  const n = (v) => String(v || "").trim().replace(/\/+$/, "").toLowerCase();
  return !!n(a) && n(a) === n(b);
}

function renderLinks() {
  const list = $("linkList");
  if (!links.length) {
    list.innerHTML = '<li class="empty-state">まだ登録がありません。</li>';
    return;
  }
  list.innerHTML = "";
  links.forEach((l, i) => {
    const isMine = sameUrl(l.url, myMeetingUrl);
    const li = document.createElement("li");
    li.innerHTML =
      `<span class="ln-name"></span>` +
      `<span class="ln-url"></span>` +
      `<button class="ln-use${isMine ? " on" : ""}" data-i="${i}">${
        isMine ? "スマートリンク" : "スマートリンクにする"}</button>` +
      `<button class="ln-del" data-i="${i}">削除</button>`;
    li.querySelector(".ln-name").textContent = l.name;
    li.querySelector(".ln-url").textContent = l.url;

    // このURLを自分のスマートリンクの行き先にする。
    // アポで発行するURLは、担当になった人のここへ案内される。
    li.querySelector(".ln-use").addEventListener("click", async () => {
      if (isMine) {
        if (!confirm("スマートリンクの指定を外しますか？\n（外すと、アポのURLから自分の部屋へ案内できなくなります）")) return;
      }
      const url = isMine ? "" : l.url;
      try {
        const r = await fetch("/api/my-zoom-link", {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ url }),
        });
        if (!r.ok) throw new Error(((await r.json()) || {}).error || "変えられませんでした");
        myMeetingUrl = url;
        renderLinks();
      } catch (e) { kbNotify("変えられませんでした: " + e.message); }
    });

    li.querySelector(".ln-del").addEventListener("click", async () => {
      links.splice(i, 1);
      await saveLinks();
    });
    list.appendChild(li);
  });
}

// 自分のスマートリンクの行き先を読む
async function loadMyMeetingUrl() {
  try {
    const d = await (await fetch("/api/my-zoom-link")).json();
    myMeetingUrl = d.url || "";
  } catch {}
  renderLinks();
}
async function saveLinks() {
  try {
    const res = await fetch("/api/links", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ links }),
    });
    const d = await res.json();
    links = d.links || links;
  } catch {}
  renderLinks();
}
$("addLinkBtn").addEventListener("click", async () => {
  const name = $("newLinkName").value.trim();
  const url = $("newLinkUrl").value.trim();
  if (!name || !url) return;
  links.push({ name, url });
  $("newLinkName").value = "";
  $("newLinkUrl").value = "";
  await saveLinks();
});
loadLinks();

// ===== Zoom自動入室：登録URLの読み込み・追加・削除 =====
async function loadAutoJoin() {
  const list = $("autoJoinList");
  const status = $("autoJoinStatus");
  const wh = $("autoJoinWebhookUrl");
  if (!list) return;
  try {
    const d = await (await fetch("/api/auto-join")).json();
    const items = (d && d.items) || [];
    if (wh && d.webhookUrl) wh.textContent = d.webhookUrl;
    if (status) {
      status.className = "autojoin-status " + (d.zoomConfigured ? "ok" : "ok");
      status.textContent = d.zoomConfigured
        ? "カレンダー方式が有効です（予定の開始時刻に自動入室）。さらにZoom Webhook連携も設定済みで、会議開始を即時検知します。"
        : "カレンダー方式が有効です。Googleカレンダーにその会議の予定が入っていれば、開始時刻に自動入室します（Zoomアプリ不要）。即時検知したい場合は下のZoom連携を設定してください。";
    }
    if (!items.length) {
      list.innerHTML = '<li class="empty-state">まだ登録がありません。</li>';
      return;
    }
    list.innerHTML = "";
    items.forEach((it) => {
      const li = document.createElement("li");
      li.innerHTML =
        `<span class="ln-name"></span><span class="ln-url"></span>` +
        `<label class="aj-toggle"><input type="checkbox" class="aj-enabled" ${it.enabled ? "checked" : ""} /> 有効</label>` +
        `<label class="aj-toggle"><input type="checkbox" class="aj-calany" ${it.calendar_any ? "checked" : ""} /> 予定の時間に入室（URL照合なし）</label>` +
        `<button class="ln-del">削除</button>`;
      li.querySelector(".ln-name").textContent = it.label || "(名前なし)";
      li.querySelector(".ln-url").textContent = it.url;
      li.querySelector(".aj-enabled").addEventListener("change", async (e) => {
        await fetch(`/api/auto-join/${it.id}`, {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ enabled: e.target.checked }),
        });
      });
      li.querySelector(".aj-calany").addEventListener("change", async (e) => {
        await fetch(`/api/auto-join/${it.id}`, {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ calendar_any: e.target.checked }),
        });
      });
      li.querySelector(".ln-del").addEventListener("click", async () => {
        await fetch(`/api/auto-join/${it.id}`, { method: "DELETE" });
        loadAutoJoin();
      });
      list.appendChild(li);
    });
  } catch {
    list.innerHTML = '<li class="empty-state">読み込みに失敗しました。</li>';
  }
}
if ($("addAutoJoinBtn")) {
  $("addAutoJoinBtn").addEventListener("click", async () => {
    const label = $("newAutoJoinLabel").value.trim();
    const url = $("newAutoJoinUrl").value.trim();
    const msg = $("autoJoinMsg");
    if (!url) return;
    try {
      const r = await fetch("/api/auto-join", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ url, label }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "登録に失敗しました");
      $("newAutoJoinLabel").value = "";
      $("newAutoJoinUrl").value = "";
      if (msg) { msg.hidden = false; msg.textContent = "登録しました。"; setTimeout(() => (msg.hidden = true), 2500); }
      loadAutoJoin();
    } catch (e) {
      if (msg) { msg.hidden = false; msg.textContent = "エラー: " + e.message; }
    }
  });
}
loadAutoJoin();

// Salesforce：商談の項目一覧（ラベル ↔ API名）
let sfFieldsCache = null;
function renderSfFieldsList(fields, q) {
  const box = $("sfFieldsResult");
  const query = (q || "").trim().toLowerCase();
  const list = query
    ? fields.filter((f) => (f.label || "").toLowerCase().includes(query) || (f.name || "").toLowerCase().includes(query))
    : fields;
  if (!list.length) { box.innerHTML = '<div class="note">該当する項目がありません。</div>'; return; }
  box.innerHTML =
    `<div class="note">${list.length}件（行をクリックでAPI名をコピー）</div>` +
    '<div class="sf-fields-table">' +
    list.map((f) => `<div class="sf-fields-row" data-api="${escapeHtml(f.name)}">` +
      `<span class="sf-fld-label">${escapeHtml(f.label || "")}</span>` +
      `<span class="sf-fld-api">${escapeHtml(f.name)}</span>` +
      `<span class="sf-fld-type">${escapeHtml(f.type || "")}${f.custom ? " ・カスタム" : ""}${f.updateable ? "" : " ・読取専用"}</span>` +
      `</div>`).join("") +
    '</div>';
  box.querySelectorAll(".sf-fields-row").forEach((row) => {
    row.addEventListener("click", () => {
      const api = row.dataset.api;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(api).then(() => {
          row.classList.add("copied");
          setTimeout(() => row.classList.remove("copied"), 1000);
        }).catch(() => {});
      }
    });
  });
}
if ($("sfFieldsBtn")) {
  $("sfFieldsBtn").addEventListener("click", async () => {
    const box = $("sfFieldsResult");
    const btn = $("sfFieldsBtn");
    btn.disabled = true; const o = btn.textContent; btn.textContent = "取得中…";
    box.innerHTML = "";
    try {
      const d = await (await fetch("/api/salesforce/describe")).json();
      if (d.error) throw new Error(d.error);
      sfFieldsCache = d.fields || [];
      renderSfFieldsList(sfFieldsCache, $("sfFieldsQuery") ? $("sfFieldsQuery").value : "");
    } catch (e) {
      box.innerHTML = `<div class="diag-ng">取得に失敗しました：${escapeHtml(e.message)}<br>Salesforce未連携・セッション切れの場合は、上で連携／再接続してからお試しください。</div>`;
    } finally { btn.disabled = false; btn.textContent = o; }
  });
}
if ($("sfFieldsQuery")) {
  $("sfFieldsQuery").addEventListener("input", () => {
    if (sfFieldsCache) renderSfFieldsList(sfFieldsCache, $("sfFieldsQuery").value);
  });
}
if ($("sfDiagIpBtn")) {
  $("sfDiagIpBtn").addEventListener("click", async () => {
    const box = $("sfDiagIp");
    const btn = $("sfDiagIpBtn");
    btn.disabled = true; const o = btn.textContent; btn.textContent = "確認中…";
    box.innerHTML = "";
    try {
      const d = await (await fetch("/api/salesforce/diag-ip")).json();
      const ips = d.outboundIps || [];
      const lines = [];
      // 接続先（本番/サンドボックス）と接続アプリ
      lines.push(`<div class="diag-row"><b>接続先：</b>${escapeHtml(d.loginUrl || "")}（${d.isSandbox ? "サンドボックス" : "本番"}）</div>`);
      lines.push(`<div class="diag-row diag-muted">接続アプリ Client ID：${escapeHtml(d.clientIdPrefix || "")}</div>`);
      if (!d.isSandbox) {
        lines.push('<div class="diag-ng">△ 接続先が「本番（login.salesforce.com）」になっています。連携先がサンドボックス（neoDV）なら、環境変数 SF_LOGIN_URL を https://test.salesforce.com に設定してください。組織がズレていると、SDGがサンドボックスで直しても効きません。</div>');
      }
      // 送信元IP
      if (!ips.length) {
        lines.push('<div class="diag-ng">送信元IPを取得できませんでした。時間をおいて再度お試しください。</div>');
      } else {
        lines.push(`<div class="diag-row"><b>実際の送信元IP：</b>${ips.map(escapeHtml).join(" ／ ")}${ips.length > 1 ? "（複数のIPから出ています）" : ""}</div>`);
        lines.push(`<div class="diag-row diag-muted">登録済み（想定）：${(d.expected || []).join(" ／ ")}</div>`);
        const notReg = d.notRegistered || ips.filter((ip) => !(d.expected || []).includes(ip));
        if (notReg.length) {
          lines.push(`<div class="diag-ng">× 未登録のIPがあります：<b>${notReg.map(escapeHtml).join(" ／ ")}</b><br><span class="diag-hint">→ このIPをSalesforceに追加してください。</span></div>`);
        } else {
          lines.push('<div class="diag-ok">✓ 送信元IPはすべて登録済みの想定IPに含まれています。');
          if (ips.length > 1) lines[lines.length - 1] += '（複数IPが確認できたので、3つすべてがSalesforce側に登録されているか確認してください）';
          lines[lines.length - 1] += '</div>';
        }
      }
      box.innerHTML = lines.join("");
    } catch (e) {
      box.innerHTML = `<div class="diag-ng">確認に失敗しました：${escapeHtml(e.message)}</div>`;
    } finally {
      btn.disabled = false; btn.textContent = o;
    }
  });
}

// 自動入室の診断：今のカレンダーと登録URLの突合状況を表示
if ($("autoJoinTestBtn")) {
  $("autoJoinTestBtn").addEventListener("click", async () => {
    const box = $("autoJoinDiag");
    const btn = $("autoJoinTestBtn");
    btn.disabled = true; const o = btn.textContent; btn.textContent = "確認中…";
    box.innerHTML = "";
    try {
      const d = await (await fetch("/api/auto-join/diagnose")).json();
      const lines = [];
      lines.push(d.calendarConnected
        ? '<div class="diag-ok">✓ Googleカレンダー：連携済み</div>'
        : '<div class="diag-ng">× Googleカレンダーが読み取れません。設定→外部連携でGoogleを連携してください。</div>');
      if (!d.publicUrl) lines.push('<div class="diag-ng">× 公開URL(PUBLIC_URL)が未設定です。</div>');
      if (!d.count) lines.push('<div class="diag-ng">× 自動入室のURLが未登録です。上で登録してください。</div>');
      (d.items || []).forEach((it) => {
        const name = it.label || it.url;
        if (!it.enabled) { lines.push(`<div class="diag-row diag-muted">・${escapeHtml(name)}：無効（有効のチェックを入れてください）</div>`); return; }
        if (it.matchedEvent) {
          const when = new Date(it.matchedEvent.start).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
          lines.push(`<div class="diag-row diag-ok">✓ ${escapeHtml(name)}：予定「${escapeHtml(it.matchedEvent.title || "")}」（${when}開始）${it.calendar_any ? "の時間にこの部屋へ入室します" : "とURLが一致しました"}。${it.wouldJoinNow ? "＝今が入室タイミングです" : "＝開始時刻の直前に自動入室します"}</div>`);
        } else if (it.calendar_any) {
          lines.push(`<div class="diag-row diag-ng">× ${escapeHtml(name)}：これからの3時間に、相手のいる予定がカレンダーに見つかりません。<br><span class="diag-hint">→ 予定（相手を招待した会議）がカレンダーにあれば、その開始時刻に自動入室します。</span></div>`);
        } else {
          lines.push(`<div class="diag-row diag-ng">× ${escapeHtml(name)}：このURL（会議ID ${escapeHtml(it.meeting_id)}）と一致する予定が、これからの3時間のカレンダーに見つかりません。<br><span class="diag-hint">→ URLを貼らずに入室したい場合は、この行の「予定の時間に入室（URL照合なし）」にチェックを入れてください。</span></div>`);
        }
      });
      box.innerHTML = lines.join("");
    } catch (e) {
      box.innerHTML = `<div class="diag-ng">確認に失敗しました：${escapeHtml(e.message)}</div>`;
    } finally {
      btn.disabled = false; btn.textContent = o;
    }
  });
}

// ===== 御礼メールの例文（ラウンド別） =====
const THANKS_ROUNDS = [
  { key: "1", label: "1回目の商談" },
  { key: "2", label: "2回目の商談" },
  { key: "3", label: "3回目の商談" },
];
let thanksData = {};

function renderThanksEditor() {
  const root = document.getElementById("thanksEditor");
  if (!root) return;
  root.innerHTML = "";
  for (const r of THANKS_ROUNDS) {
    const list = Array.isArray(thanksData[r.key]) ? thanksData[r.key] : [];
    const block = document.createElement("div");
    block.className = "thanks-round";
    block.innerHTML = `<div class="thanks-round-head">${r.label}（例文 ${list.length}件）</div><div class="thanks-list"></div><button type="button" class="btn ghost thanks-add">＋例を追加</button>`;
    const listEl = block.querySelector(".thanks-list");
    const addOne = (val) => {
      const row = document.createElement("div");
      row.className = "thanks-ex";
      row.innerHTML = `<textarea rows="5" placeholder="過去に送ったお礼メールを貼り付け"></textarea><button type="button" class="btn ghost thanks-del">削除</button>`;
      row.querySelector("textarea").value = val || "";
      row.querySelector(".thanks-del").addEventListener("click", () => row.remove());
      listEl.appendChild(row);
    };
    list.forEach((v) => addOne(v));
    block.querySelector(".thanks-add").addEventListener("click", () => addOne(""));
    root.appendChild(block);
  }
}
async function loadThanks() {
  try {
    thanksData = await (await fetch("/api/thanks-examples" + promptQ())).json();
    if (!thanksData || typeof thanksData !== "object") thanksData = {};
  } catch {
    thanksData = {};
  }
  renderThanksEditor();
}
function collectThanks() {
  const root = document.getElementById("thanksEditor");
  const out = {};
  const blocks = root.querySelectorAll(".thanks-round");
  blocks.forEach((block, i) => {
    const key = THANKS_ROUNDS[i].key;
    const vals = [...block.querySelectorAll("textarea")].map((t) => t.value.trim()).filter(Boolean);
    if (vals.length) out[key] = vals;
  });
  return out;
}
const saveThanksBtn = document.getElementById("saveThanksBtn");
if (saveThanksBtn) {
  saveThanksBtn.addEventListener("click", async () => {
    thanksData = collectThanks();
    try {
      await fetch("/api/thanks-examples" + promptQ(), {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ examples: thanksData }),
      });
      const s = document.getElementById("thanksSaved");
      s.hidden = false;
      setTimeout(() => (s.hidden = true), 1500);
      renderThanksEditor();
    } catch {}
  });
}
loadThanks();

// ===== アプローチ禁止企業（2026-11-16）=====
// 名簿を見る・登録する・（管理者は）手動登録を外す。SF 由来は SF の「アプローチ禁止の種類」で管理するので、ここでは外せない。
const banEsc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let banTimer = null;
async function loadBans() {
  const list = document.getElementById("banList");
  if (!list) return;
  const q = (document.getElementById("banQ") || {}).value || "";
  const src = (document.getElementById("banSrc") || {}).value || "";
  try {
    const r = await fetch(`/api/approach-bans?q=${encodeURIComponent(q)}&source=${encodeURIComponent(src)}&limit=500`);
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "読み込めませんでした");
    const c = d.counts || {};
    const sf = d.sf;
    document.getElementById("banSfState").textContent =
      `登録 ${(c.manual || 0) + (c.sf || 0)}件（手動 ${c.manual || 0}／SF 由来 ${c.sf || 0}）` +
      (sf ? (sf.ok ? `　SF から最後に読んだのは ${new Date(sf.at).toLocaleString("ja-JP")}` : `　SF の読み込みに失敗：${sf.error || ""}（前の名簿のまま止めています）`) : "　SF からは起動後まもなく自動で読みます（以後1時間ごと）");
    document.getElementById("banCount").textContent = d.total > d.items.length ? `${d.total}件中 ${d.items.length}件を表示` : `${d.total}件`;
    const delIco = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    list.innerHTML = d.items.length ? d.items.map((b) => `<div class="ban-row">
        <span class="co" title="${banEsc(b.company)}">${banEsc(b.company || "（会社名なし）")}</span>
        <span class="tel">${banEsc(b.phone || "")}</span>
        <span class="why" title="${banEsc(b.reason)}">${banEsc(b.reason || "")}</span>
        <span class="ban-chip ${b.source === "sf" ? "sf" : ""}">${b.source === "sf" ? "SF" : "手動"}</span>
        ${d.canRemove && b.source === "manual" ? `<button type="button" class="ban-del" data-id="${b.id}" title="禁止を外す">${delIco}</button>` : "<span></span>"}
      </div>`).join("") : '<div class="ban-msg">該当する会社はありません</div>';
  } catch (e) { list.innerHTML = `<div class="ban-msg">${banEsc(e.message)}</div>`; }
}
(function () {
  const add = document.getElementById("banAdd");
  if (!add) return;
  const msg = (t) => { const m = document.getElementById("banMsg"); if (m) m.textContent = t; };
  add.addEventListener("click", async () => {
    const text = document.getElementById("banText").value.trim();
    if (!text) return msg("会社名か電話番号を入れてください");
    add.disabled = true; msg("登録しています…");
    try {
      const r = await fetch("/api/approach-bans", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "登録できませんでした");
      msg(`${d.added}件を登録しました${d.skipped ? `（登録済み・空のため ${d.skipped}件は飛ばしました）` : ""}${d["架電先に印"] ? `　リストにいた ${d["架電先に印"]}件をかける一覧から外しました` : ""}`);
      document.getElementById("banText").value = "";
      loadBans();
    } catch (e) { msg(e.message); } finally { add.disabled = false; }
  });
  document.getElementById("banSync").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget; btn.disabled = true;
    document.getElementById("banSfState").textContent = "SF から読み直しています…（数十秒かかることがあります）";
    try {
      const r = await fetch("/api/approach-bans/sync-sf", { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.ok === false) msg(`SF から読めませんでした：${d.error || r.status}（前の名簿のまま止めています）`);
    } finally { btn.disabled = false; loadBans(); }
  });
  document.getElementById("banQ").addEventListener("input", () => { clearTimeout(banTimer); banTimer = setTimeout(loadBans, 300); });
  document.getElementById("banSrc").addEventListener("change", loadBans);
  document.getElementById("banList").addEventListener("click", async (ev) => {
    const b = ev.target.closest(".ban-del");
    if (!b) return;
    if (!confirm("この会社のアプローチ禁止を外しますか？外すと、架電リストに入れたり、かけたりできるようになります。")) return;
    const r = await fetch(`/api/approach-bans/${b.dataset.id}`, { method: "DELETE" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) msg(d.error || "外せませんでした"); else msg("外しました");
    loadBans();
  });
})();

// ===== メニュー切替 =====
(function () {
  const menu = document.getElementById("setMenu");
  if (!menu) return;

  // kincallのみの人は、自分の設定（外部連携＝Google・アカウント・登録リンク）だけ開ける。
  // 管理者向けのタブ・カードは隠す。
  fetch("/api/me").then((r) => r.json()).then((me) => {
    if (!me || !(me.kincallOnly || me.mcIntern)) return;   // MOCHICA のインターンも同じ（2026-11-18）
    const allow = new Set(["integrations", "account", "links"]);
    menu.querySelectorAll(".set-menu-item").forEach((t) => {
      if (!allow.has(t.dataset.tab)) t.hidden = true;
    });
    // 外部連携カードはGoogle（カレンダー/Gmail）とZoom Phoneだけ残す
    document.querySelectorAll("#integGrid .integ-card").forEach((c) => {
      if (c.dataset.integ !== "calendar" && c.dataset.integ !== "zoomphone") c.hidden = true;
    });
    // Zoom Phoneの詳細では、管理者向けの操作（埋め込みの切替・録音の一括要約）を隠す
    document.body.classList.add("kc-only");
    // 最初に開くタブを、開けるものにする
    const active = menu.querySelector(".set-menu-item.active");
    if (!active || active.hidden) {
      const first = menu.querySelector('.set-menu-item[data-tab="integrations"]');
      if (first) first.click();
    }
  }).catch(() => {});

  // 他の画面から settings.html#members のように来たとき、そのタブを開く
  const openFromHash = () => {
    const want = (location.hash || "").replace("#", "");
    if (!want) return;
    const item = menu.querySelector(`.set-menu-item[data-tab="${want}"]`);
    if (item) item.click();
  };
  window.addEventListener("hashchange", openFromHash);
  setTimeout(openFromHash, 0);
  menu.querySelectorAll(".set-menu-item").forEach((item) => {
    item.addEventListener("click", () => {
      menu.querySelectorAll(".set-menu-item").forEach((t) => t.classList.toggle("active", t === item));
      const name = item.dataset.tab;
      document.querySelectorAll(".set-pane").forEach((p) => (p.hidden = p.dataset.pane !== name));
      if (name === "members") { loadMembers(); loadApoOwner(); loadApoInvite(); }
      if (name === "bans") loadBans();
      if (name === "integrations") { loadChatConfig(); }
      // 送り先の登録も「知らせ」に移したので、こちらで読み込む
      if (name === "notices") { loadChatConfig(); loadChatTargets(); }
      if (name === "knowledge") loadKnowledge();
      if (name === "ai") loadThanksPrompt();
      if (name === "integrations") showIntegGrid();
    });
  });
})();

// ===== 連携タブ：アイコングリッド ⇄ 各連携の詳細 =====
function showIntegGrid() {
  const grid = document.getElementById("integGrid");
  const detail = document.getElementById("integDetail");
  if (grid) grid.hidden = false;
  if (detail) detail.hidden = true;
  document.querySelectorAll(".set-pane-inner").forEach((p) => (p.hidden = true));
  refreshIntegStates();
}
function showIntegDetail(name) {
  const grid = document.getElementById("integGrid");
  const detail = document.getElementById("integDetail");
  if (grid) grid.hidden = true;
  if (detail) detail.hidden = false;
  document.querySelectorAll(".set-pane-inner").forEach((p) => (p.hidden = p.dataset.integ !== name));
  if (name === "status") { loadIntegrations(); loadRecallStatus(); }
  if (name === "claudecode") { fillApiBaseUrl(); initCcToken(); }
  if (name === "gemini") { gbLoad(); }
  if (name === "chatgpt") { initGptConnector(); }
  if (name === "zoomphone") { loadZoomPane(); }
  if (name === "salesforce") { loadMcConfig(); }
}
(function () {
  const grid = document.getElementById("integGrid");
  if (grid) {
    grid.querySelectorAll(".integ-card").forEach((card) => {
      card.addEventListener("click", () => showIntegDetail(card.dataset.integ));
    });
  }
  const back = document.getElementById("integBack");
  if (back) back.addEventListener("click", showIntegGrid);
})();
// 各連携カードに、接続済み/未接続の状態バッジを反映する
async function refreshIntegStates() {
  loadMcConfig();
  // Google連携
  try {
    const r = await fetch("/api/calendar/status");
    if (r.ok) {
      const d = await r.json();
      setIntegState("calendar", d && d.connected ? "連携済み" : "未連携", d && d.connected);
    }
  } catch {}
  // Salesforce連携
  try {
    const r = await fetch("/api/salesforce/status");
    if (r.ok) {
      const d = await r.json();
      setIntegState("salesforce", d && d.connected ? "連携済み" : "未連携", d && d.connected);
    }
  } catch {}
  // Notion連携（自分専用）
  try {
    const r = await fetch("/api/notion/config");
    if (r.ok) {
      const d = await r.json();
      setIntegState("notion", d && d.configured ? "連携済み" : "未連携", d && d.configured);
    }
  } catch {}
  // Zoom Phone連携
  refreshZoomState();
  // Gemini（GitHub 経由）
  try { const d = await (await fetch("/api/gemini-bridge")).json(); setIntegState("gemini", d.enabled && d.repo && d.hasToken ? "接続済み" : "未設定", d.enabled && d.repo && d.hasToken); } catch {}
}
// Zoom Phone：カードのバッジと詳細画面
async function zpFetchStatus() {
  const r = await fetch("/api/zoom-phone/status", { cache: "no-store" });
  return r.ok ? r.json() : null;
}
function zpBadge(d) {
  if (!d || !d.設定済み) return ["未設定", false];
  if (!d.接続) return ["接続エラー", false];
  return ["連携済み", true];
}
async function refreshZoomState() {
  try { const d = await zpFetchStatus(); const [lb, ok] = zpBadge(d); setIntegState("zoomphone", lb, ok); } catch {}
}
async function loadZoomPane() {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set("zpCfg", "確認中…"); set("zpConn", "確認中…"); set("zpCtc", "確認中…"); set("zpErr", "—"); set("zpHint", "");
  try {
    const d = await zpFetchStatus();
    const [lb, ok] = zpBadge(d); setIntegState("zoomphone", lb, ok);
    if (!d || !d.設定済み) {
      set("zpCfg", "⚪ 未設定"); set("zpConn", "—"); set("zpCtc", "—");
      set("zpHint", "RailwayのVariablesに ZOOM_ACCOUNT_ID / ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET を登録すると、ここが「連携済み」になります。");
      return;
    }
    set("zpCfg", "🟢 設定済み");
    const eb = document.getElementById("zpEmbed"); if (eb) eb.checked = !!d.embed;
    set("zpConn", d.接続 ? `🟢 接続OK（電話ユーザー ${Number(d.users || 0)}名）` : "🔴 接続できません");
    set("zpCtc", d.clickToCall ? "ON（かける画面の電話番号がZoomで発信）" : "OFF（端末の電話アプリで発信）");
    set("zpErr", d.error || "—");
    if (!d.接続) set("zpHint", /40[13]|scope|権限|invalid/i.test(d.error || "")
      ? "資格情報かスコープ（phone:read:list_call_logs / phone:read:list_users）を確認してください。"
      : "資格情報が正しいか、Zoomアプリが有効（Activate）になっているか確認してください。");
    else set("zpHint", "接続OK。記録の窓から架電すると、通話後に録音の要約が説明欄に入ります。");
  } catch (e) { set("zpConn", "確認できませんでした"); set("zpErr", e.message || ""); }
}
(function () {
  const ck = document.getElementById("zpCheck");
  if (ck) ck.addEventListener("click", loadZoomPane);
  const eb = document.getElementById("zpEmbed");
  if (eb) eb.addEventListener("change", async () => {
    const st = document.getElementById("zpSt");
    try {
      const r = await fetch("/api/zoom-phone/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ embed: eb.checked }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "保存できませんでした");
      if (st) st.textContent = eb.checked ? "ONにしました（kincallを開き直すと左下にZoom電話が出ます）" : "OFFにしました";
    } catch (e) { eb.checked = !eb.checked; if (st) st.textContent = "失敗：" + e.message; }
  });
  const rc = document.getElementById("zpRec");
  if (rc) rc.addEventListener("click", async () => {
    const st = document.getElementById("zpSt");
    rc.disabled = true; if (st) st.textContent = "録音を要約しています…（少し時間がかかります）";
    try {
      const r = await fetch("/api/zoom-phone/sync-recordings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hours: 26 }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "反映できませんでした");
      if (d.エラー) throw new Error(d.エラー);
      if (st) st.textContent = `録音 ${d.録音 || 0}件 → 要約 ${d.要約 || 0}件・記録へ追記 ${d.反映 || 0}件（照合なし ${d.照合なし || 0}／要約できず ${d.要約できず || 0}）`;
    } catch (e) { if (st) st.textContent = "失敗：" + e.message; }
    finally { rc.disabled = false; }
  });
  const sy = document.getElementById("zpSync");
  if (sy) sy.addEventListener("click", async () => {
    const st = document.getElementById("zpSt");
    sy.disabled = true; if (st) st.textContent = "同期しています…";
    try {
      const r = await fetch("/api/zoom-phone/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ hours: 26 }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "同期できませんでした");
      if (st) st.textContent = `取り込み ${d.追加 || 0}件／通話 ${d.件数 || 0}件（照合なし ${d.照合なし || 0}）${d.対象期間 ? "・" + d.対象期間 : ""}`;
    } catch (e) { if (st) st.textContent = "失敗：" + e.message; }
    finally { sy.disabled = false; }
  });
})();

// ===== MOCHICA の連携（MiiTel・Bales・SF のきまり）=====
// SHOBO の設定も、この画面1つにまとめた（2026-11-14 田中さん）。
// 値は /api/mochica/config に置く。鍵は末尾4文字しか返ってこない。
async function loadMcConfig() {
  const $ = (id) => document.getElementById(id);
  try {
    const r = await fetch("/api/mochica/config", { credentials: "include" });
    const c = await r.json();
    if (!r.ok) throw new Error(c.error || r.status);
    if (c.hook) { if ($("mhUrl")) $("mhUrl").value = c.hook.url || ""; if ($("mhHead")) $("mhHead").value = c.hook.header || ""; }
    if ($("baKey")) { $("baKey").value = ""; $("baKey").placeholder = c.bales.keyLast4 ? `保存済み（****${c.bales.keyLast4}）。変えるときだけ入れる` : "Bales から API のキーをもらえたら"; }
    if ($("baNote")) $("baNote").value = c.bales.note || "";
    if ($("sfLead")) $("sfLead").value = c.sf.leadType || "";
    if ($("sfOpp")) $("sfOpp").value = c.sf.oppPrefix || "";
    window.__mcConf = c;
    setIntegState("bales", c.bales.keyLast4 ? "キー保存済み" : "CSVで連携", !!c.bales.keyLast4);
  } catch (e) {
    document.querySelectorAll("[data-mcsaved]").forEach((x) => { x.hidden = false; x.textContent = "読めませんでした：" + e.message; });
  }
}
(function () {
  document.querySelectorAll("[data-mcsave]").forEach((b) => b.addEventListener("click", async () => {
    const v = (id) => { const el = document.getElementById(id); return el ? el.value.trim() : ""; };
    const c = window.__mcConf || { miitel: {}, bales: {}, sf: {} };
    const body = { miitel: { domain: (c.miitel && c.miitel.domain) || "" },
      bales: { note: v("baNote"), ...(v("baKey") ? { key: v("baKey") } : {}) },
      sf: { leadType: v("sfLead"), oppPrefix: v("sfOpp") } };
    const msg = b.parentElement && b.parentElement.querySelector("[data-mcsaved]");
    b.disabled = true;
    try {
      const r = await fetch("/api/mochica/config", { method: "PUT", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || r.status);
      if (msg) { msg.hidden = false; msg.textContent = "保存しました"; }
      loadMcConfig();
    } catch (e) { if (msg) { msg.hidden = false; msg.textContent = "保存できませんでした：" + e.message; } }
    finally { b.disabled = false; }
  }));
})();

function setIntegState(key, label, ok) {
  const el = document.getElementById(`integState-${key}`);
  if (!el) return;
  el.textContent = label;
  el.classList.toggle("integ-state-connected", !!ok);
}

// Claude Code連携カードのベースURLを、このアプリの実URLで埋める
function fillApiBaseUrl() {
  const origin = window.location.origin;
  const head = document.getElementById("apiBaseUrl");
  if (head) head.textContent = origin;
  document.querySelectorAll(".apidoc-base").forEach((el) => { el.textContent = origin; });
}

// APIトークンをこのブラウザに保存し、コード例に差し込む（サーバーには送らない）
const CC_TOKEN_KEY = "kinbot_api_token";
function applyCcToken(tok) {
  const t = tok && tok.trim() ? tok.trim() : "";
  document.querySelectorAll(".cc-tok").forEach((el) => {
    if (t) el.textContent = t;
    else el.innerHTML = "&lt;トークン&gt;";
  });
}
function initCcToken() {
  fillApiBaseUrl();
  // みんな用の管理者コネクタURL（固定値・HTMLに直接記載）のコピー機能
  const mcpAdminEl = document.getElementById("mcpUrlAdmin");
  const mcpAdminCopyBtn = document.getElementById("mcpUrlAdminCopy");
  if (mcpAdminCopyBtn && !mcpAdminCopyBtn._wired) {
    mcpAdminCopyBtn._wired = true;
    mcpAdminCopyBtn.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(mcpAdminEl.textContent.trim()); mcpAdminCopyBtn.textContent = "コピーしました"; } catch { mcpAdminCopyBtn.textContent = "コピーに失敗しました"; }
      setTimeout(() => (mcpAdminCopyBtn.textContent = "URLをコピー"), 1500);
    });
  }
  // kincall・kinXs のコネクタURLのコピー
  document.querySelectorAll("[data-mcp-copy]").forEach((b) => {
    if (b._wired) return; b._wired = true;
    b.addEventListener("click", async () => {
      const el = document.getElementById(b.dataset.mcpCopy);
      try { await navigator.clipboard.writeText(el.textContent.trim()); b.textContent = "コピーしました"; } catch { b.textContent = "コピーに失敗しました"; }
      setTimeout(() => (b.textContent = "URLをコピー"), 1500);
    });
  });
  const input = document.getElementById("ccToken");
  if (!input) return;
  let saved = "";
  try { saved = localStorage.getItem(CC_TOKEN_KEY) || ""; } catch {}
  input.value = saved;
  applyCcToken(saved);
  if (input._wired) return;
  input._wired = true;
  const showBtn = document.getElementById("ccTokenShow");
  if (showBtn) showBtn.addEventListener("click", () => {
    input.type = input.type === "password" ? "text" : "password";
    showBtn.textContent = input.type === "password" ? "表示" : "隠す";
  });
  const saveBtn = document.getElementById("ccTokenSave");
  if (saveBtn) saveBtn.addEventListener("click", () => {
    const v = (input.value || "").trim();
    try { localStorage.setItem(CC_TOKEN_KEY, v); } catch {}
    applyCcToken(v);
    saveBtn.textContent = "保存しました";
    setTimeout(() => (saveBtn.textContent = "保存"), 1200);
  });
  const clearBtn = document.getElementById("ccTokenClear");
  if (clearBtn) clearBtn.addEventListener("click", () => {
    input.value = "";
    try { localStorage.removeItem(CC_TOKEN_KEY); } catch {}
    applyCcToken("");
  });
}

// ===== ChatGPT（Custom GPT）連携カード =====
// ボタンにコピー機能を割り当てる（クリック→クリップボードへコピー→一時的にラベル変更）
function wireCopyBtn(btnId, getText, doneLabel, defaultLabel) {
  const btn = document.getElementById(btnId);
  if (!btn || btn._wired) return;
  btn._wired = true;
  btn.addEventListener("click", async () => {
    try {
      const text = await getText();
      await navigator.clipboard.writeText(text);
      btn.textContent = doneLabel;
    } catch {
      btn.textContent = "コピーに失敗しました";
    }
    setTimeout(() => (btn.textContent = defaultLabel), 1500);
  });
}
function initGptConnector() {
  // ① スキーマURL、② トークンは固定値（HTMLに直接記載）をそのままコピー
  wireCopyBtn("gptSchemaUrlCopy",
    () => document.getElementById("gptSchemaUrl").textContent.trim(),
    "コピーしました", "URLをコピー");
  wireCopyBtn("gptTokenCopy",
    () => document.getElementById("gptToken").textContent.trim(),
    "コピーしました", "トークンをコピー");
  // スキーマ全文は、公開URLから取得してコピー（HTMLに全文を持たない＝単一の元ファイル）
  const schemaBtn = document.getElementById("gptSchemaCopy");
  const schemaNote = document.getElementById("gptSchemaCopyNote");
  if (schemaBtn && !schemaBtn._wired) {
    schemaBtn._wired = true;
    schemaBtn.addEventListener("click", async () => {
      const prev = schemaBtn.textContent;
      schemaBtn.textContent = "取得中…";
      try {
        const url = document.getElementById("gptSchemaUrl").textContent.trim();
        const res = await fetch(url);
        if (!res.ok) throw new Error("fetch failed");
        const text = await res.text();
        await navigator.clipboard.writeText(text);
        schemaBtn.textContent = "コピーしました";
        if (schemaNote) schemaNote.textContent = "";
      } catch {
        schemaBtn.textContent = prev;
        if (schemaNote) schemaNote.textContent = "取得に失敗しました。上の①のURLをブラウザで開いて全文をコピーしてください。";
      }
      setTimeout(() => (schemaBtn.textContent = "スキーマ全文をコピー"), 1500);
    });
  }
}

// ===== 接続している外部API一覧 =====
async function loadIntegrations() {
  const host = document.getElementById("integrationsList");
  if (!host) return;
  host.innerHTML = '<div class="empty-state">読み込み中…</div>';
  try {
    const d = await (await fetch("/api/integrations")).json();
    const svcs = d.services || [];
    const billable = svcs.filter((s) => s.billable);
    const free = svcs.filter((s) => !s.billable);
    const row = (s) => {
      const status = !s.configured
        ? '<span class="integ-badge off">未設定</span>'
        : s.inUse
          ? '<span class="integ-badge on">接続中</span>'
          : '<span class="integ-badge idle">キーあり（未使用）</span>';
      const key = s.configured && s.keyLast4 ? `<span class="integ-key">****${escapeHtml(s.keyLast4)}</span>` : "";
      const dash = s.dashboardUrl ? `<a class="integ-link" href="${escapeHtml(s.dashboardUrl)}" target="_blank" rel="noopener">請求 ›</a>` : "";
      return `<div class="integ-row">` +
        `<div class="integ-main"><div class="integ-name">${escapeHtml(s.name)} ${status}</div>` +
        `<div class="integ-sub">${escapeHtml(s.role || "")}${s.detail ? " ・ " + escapeHtml(s.detail) : ""}</div></div>` +
        `<div class="integ-right">${key}${dash}</div></div>`;
    };
    let html = "";
    html += `<div class="integ-group-title">課金が発生するAPI</div>`;
    html += billable.map(row).join("") || '<div class="empty-state">なし</div>';
    if (free.length) {
      html += `<div class="integ-group-title">無料の連携</div>`;
      html += free.map(row).join("");
    }
    html += `<div class="integ-group-title" style="margin-top:14px">Deepgram のキー（控え）</div><div id="dgKeysBox" class="integ-dg"><div class="empty-state">読み込み中…</div></div>`;
    host.innerHTML = html;
    loadDgKeys();
  } catch {
    host.innerHTML = '<div class="empty-state">一覧の取得に失敗しました。</div>';
  }
}
// Deepgram のキー：Railway のキーが使えなくなったら（残高切れなど）、ここに入れた控えのキーへ自動で切りかえる（2026-11-11）
async function loadDgKeys() {
  const box = document.getElementById("dgKeysBox"); if (!box) return;
  let d; try { const r = await fetch("/api/admin/deepgram-keys"); d = await r.json(); if (!r.ok) throw new Error(d.error || ""); } catch (e) { box.innerHTML = `<div class="empty-state">${escapeHtml(e.message || "管理者だけが見られます")}</div>`; return; }
  const bad = (b) => b ? `<span class="integ-badge off" title="${escapeHtml(b.reason || "")}">使えない（${escapeHtml(new Date(b.at).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }))}）</span>` : '<span class="integ-badge on">使える</span>';
  box.innerHTML = `<div class="integ-sub" style="margin-bottom:6px">いま使っているキー：<b>****${escapeHtml(d.active || "—")}</b>。使う順は Railway の DEEPGRAM_API_KEY → 下の控えのキー（上から）。残高切れなどで使えないと、自動で次のキーに切りかえて送り直します。</div>
    ${(d.env || []).map((k) => `<div class="integ-row"><div class="integ-main"><div class="integ-name">Railway のキー ****${escapeHtml(k.last4)} ${bad(k.bad)}</div></div></div>`).join("")}
    ${(d.saved || []).map((k) => `<div class="integ-row"><div class="integ-main"><div class="integ-name">控え ****${escapeHtml(k.last4)}${k.label ? `（${escapeHtml(k.label)}）` : ""} ${bad(k.bad)}</div><div class="integ-sub">${escapeHtml((k.at || "").slice(0, 10))} ${escapeHtml(k.by || "")}</div></div><div class="integ-right"><button type="button" class="btn ghost" data-dg-del="${k.i}">消す</button></div></div>`).join("")}
    <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap"><input id="dgKeyIn" type="password" autocomplete="off" placeholder="Deepgram のAPIキーを貼る" style="flex:1;min-width:220px"><input id="dgKeyLabel" placeholder="メモ（例：2つ目のアカウント）" style="max-width:200px"><button type="button" class="btn" id="dgKeyAdd">確かめて足す</button></div>`;
  box.querySelectorAll("[data-dg-del]").forEach((b) => b.addEventListener("click", async () => { if (!confirm("この控えのキーを消しますか？")) return; await fetch(`/api/admin/deepgram-keys/${b.dataset.dgDel}`, { method: "DELETE" }); loadDgKeys(); }));
  const add = document.getElementById("dgKeyAdd");
  add.addEventListener("click", async () => { const key = document.getElementById("dgKeyIn").value.trim(); if (!key) return; add.disabled = true; add.textContent = "確かめています…";
    try { const r = await fetch("/api/admin/deepgram-keys", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, label: document.getElementById("dgKeyLabel").value }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error || "足せませんでした"); loadDgKeys(); }
    catch (e) { alert(e.message); add.disabled = false; add.textContent = "確かめて足す"; } });
}
(function () {
  const btn = document.getElementById("integReload");
  if (btn && !btn._wired) { btn._wired = true; btn.addEventListener("click", loadIntegrations); }
})();

// ===== Recall接続状況 =====
function fmtDuration(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h}時間${m}分`;
  if (m > 0) return `${m}分`;
  return `${sec}秒`;
}
async function loadRecallStatus() {
  const host = document.getElementById("recallStatus");
  if (!host) return;
  host.innerHTML = '<div class="empty-state">読み込み中…</div>';
  try {
    const d = await (await fetch("/api/recall/status")).json();
    const link = document.getElementById("recallDashLink");
    if (link && d.dashboardUrl) link.href = d.dashboardUrl;

    // 直近のボット起動結果（残高不足などをはっきり出す）
    let alert = "";
    const lc = d.lastCreate;
    if (lc && !lc.ok) {
      const is402 = lc.status === 402 || /credit/i.test(lc.code || "");
      alert = `<div class="recall-alert ${is402 ? "bad" : "warn"}">` +
        (is402
          ? "直近のボット起動が<b>残高不足（402）で失敗</b>しています。下の「接続先」がチャージしたRecallアカウントと一致しているか確認してください。"
          : `直近のボット起動が失敗しています（${escapeHtml(String(lc.status || ""))} ${escapeHtml(lc.code || "")}）。`) +
        `<div class="recall-alert-time">${lc.at ? new Date(lc.at).toLocaleString() : ""}</div></div>`;
    } else if (lc && lc.ok) {
      alert = `<div class="recall-alert ok">直近のボット起動は成功しています（${lc.at ? new Date(lc.at).toLocaleString() : ""}）。</div>`;
    }

    let usageHtml;
    if (d.usage) {
      usageHtml = `<b>${fmtDuration(d.usage.botTotalSeconds)}</b>（今月）`;
    } else {
      const is402 = /402/.test(d.usageError || "");
      const is401 = /401/.test(d.usageError || "");
      usageHtml = `<span class="recall-err">${is402 ? "残高不足の可能性（402）" : is401 ? "APIキーが無効（401）" : "取得できませんでした"}</span>`;
    }

    host.innerHTML = alert +
      `<table class="status-table recall-table">` +
      `<tr><th>接続リージョン</th><td>${escapeHtml(d.regionLabel || d.region || "-")}</td></tr>` +
      `<tr><th>APIキー</th><td>${d.keyPresent ? "設定あり（末尾 ****" + escapeHtml(d.keyLast4 || "") + "）" : '<span class="recall-err">未設定</span>'}</td></tr>` +
      `<tr><th>今月の録音利用時間</th><td>${usageHtml}</td></tr>` +
      `</table>`;
  } catch (e) {
    host.innerHTML = '<div class="empty-state">接続状況の取得に失敗しました。</div>';
  }
}
(function () {
  const btn = document.getElementById("recallStatusReload");
  if (btn && !btn._wired) { btn._wired = true; btn.addEventListener("click", loadRecallStatus); }
})();

// ===== メンバー管理 =====
// ここが唯一の登録元。保存すると closer_rotation / interns / rep_team_mapping へ同期される。
const ROLE_LABEL = { closer: "クローザー", inside: "インサイド", fallback: "予備", cs: "CS",
  kincall: "kincallだけ（DOC）", mochicall: "MOCHICALLだけ" };   // MOCHICA のインターンは MOCHICALL だけ（2026-11-23 田中さん「kincall は DOC だけ」）
// 姓の自動判定（サーバー側と同じ規則）。表示用。
const THREE_CHAR_SURNAMES = ["佐々木","長谷川","小野寺","久保田","佐久間","五十嵐","小早川","大河原",
  "宇佐美","小笠原","阿久津","長谷部","八木橋","宇都宮","喜多村","小田切","西園寺","早乙女"];
function guessFamilyName(name) {
  const n = String(name || "").trim().replace(/[\s\u3000]+/g, " ");
  if (!n) return "";
  if (n.includes(" ")) return n.split(" ")[0];
  for (const f of THREE_CHAR_SURNAMES) if (n.startsWith(f)) return f;
  const m = n.match(/^([\u4E00-\u9FFF々]{1,4})[\u3040-\u309F\u30A0-\u30FF]/);
  if (m) return m[1];
  if (/^[\u4E00-\u9FFF々]{3,}$/.test(n)) return n.slice(0, 2);
  return n;
}
const BIZ = ["DOC", "MOCHICA"];
let mbState = { members: [], candidates: [], teams: [] };

function mbSay(msg, ms) {
  const el = document.getElementById("mbStatus");
  if (!el) return;
  el.textContent = msg;
  if (ms) setTimeout(() => { if (el.textContent === msg) el.textContent = ""; }, ms);
}

async function loadMembers() {
  const box = document.getElementById("mbList");
  if (!box) return;
  box.innerHTML = '<p class="note">読み込み中…</p>';
  try {
    const d = await (await fetch("/api/members")).json();
    mbState.members = (d.members || []).map((m) => ({
      ...m,
      businesses: Array.isArray(m.businesses) ? m.businesses : [],
      roles: Array.isArray(m.roles) ? m.roles : [],
      biz_roles: (m.biz_roles && typeof m.biz_roles === "object") ? JSON.parse(JSON.stringify(m.biz_roles)) : {},
      profile: (m.profile && typeof m.profile === "object") ? { ...m.profile } : {},
    }));
    mbState.candidates = d.candidates || [];
    mbState.teams = d.teams || [];
    // 各メンバーのGoogle連携状況と連携リンク（管理者のみ取得可）。取れなくても続行。
    mbState.gLinks = {};
    try {
      const g = await (await fetch("/api/members/google-links")).json();
      if (g && g.ok) for (const r of (g.members || [])) mbState.gLinks[r.email] = r;
    } catch {}
    mbRender();
  } catch (e) {
    box.innerHTML = `<p class="note cc-warn">読み込めませんでした：${mbEsc(e.message)}</p>`;
  }
}

// 役割は事業ごとに持つ（DOC と MOCHICA を一緒にしない）（2026-11-19 田中さん）
//   kincallだけ は事業に関係ないので roles のまま。
const BIZ_ROLE_KEYS = ["closer", "inside", "fallback", "cs"];
const GK_BIZ = { doc: "DOC", mochica: "MOCHICA" };
// その人の、ある事業での役割。事業に入っていなければ空。「その他」の人はこれまでの roles。
function mbRolesFor(m, biz) {
  if (!biz) return m.roles.filter((r) => BIZ_ROLE_KEYS.includes(r));
  if (!m.businesses.includes(biz)) return [];
  const br = m.biz_roles || {};
  return Array.isArray(br[biz]) ? br[biz] : m.roles.filter((r) => BIZ_ROLE_KEYS.includes(r));
}
// 事業ごとの役割から、まとめの roles を作り直す（権限など事業を問わない所が使う）
function mbSyncRoles(m) {
  if (!m.businesses.length) return;
  const keep = m.roles.filter((r) => !BIZ_ROLE_KEYS.includes(r));
  const all = m.businesses.flatMap((b) => mbRolesFor(m, b));
  m.roles = [...new Set([...keep, ...all])];
}

function mbEsc(v) {
  return String(v == null ? "" : v).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function mbRender() {
  const box = document.getElementById("mbList");
  if (!box) return;

  // チーム名の候補
  let dl = document.getElementById("mbTeamList");
  if (!dl) { dl = document.createElement("datalist"); dl.id = "mbTeamList"; document.body.appendChild(dl); }
  // MOCHICA は IS と FS の組（餌取チーム・齊藤チーム）で動く。まだだれにも入れていなくても選べるよう、先に出しておく
  //   （server/mcteam.js は「チーム」の有無や齊／斎の違いをそろえて同じチームとして扱う）（2026-11-23 福井さん）
  const MOCHICA_TEAMS = ["餌取チーム", "齊藤チーム"];
  const teamNames = [...new Set([...MOCHICA_TEAMS, ...mbState.members.map((m) => (m.team || "").trim()).filter(Boolean)])];
  dl.innerHTML = teamNames.map((t) => `<option value="${mbEsc(t)}"></option>`).join("");

  // 未登録の候補をメールの入力補完に出す
  const cl = document.getElementById("mbCandList");
  if (cl) cl.innerHTML = mbState.candidates.map((c) => `<option value="${mbEsc(c.email)}">${mbEsc(c.name)}</option>`).join("");

  if (!mbState.members.length) {
    box.innerHTML = '<p class="note">まだ誰も登録されていません。下の欄から追加してください。</p>';
  } else {
    box.innerHTML = "";
    // 1人分の行を作る（DOC と MOCHICA の両方の人は、両方のグループに出す）
    const build = (m, i, gk) => {
      const p = m.profile || {};
      const row = document.createElement("div");
      row.className = "mb-row mb-row-" + gk + (m.active === false ? " mb-off" : "");
      row.draggable = true;
      row.innerHTML =
        `<div class="mb-main">
           <input class="mb-name" value="${mbEsc(m.name)}" placeholder="名前" />
           <input class="mb-email" value="${mbEsc(m.email)}" placeholder="メールアドレス" />
           <input class="mb-team" list="mbTeamList" value="${mbEsc(m.team || "")}" placeholder="チーム" />
         </div>
         <div class="mb-tags">
           <span class="mb-tag-label">事業</span>
           ${BIZ.map((b) => `<label class="mb-chk"><input type="checkbox" class="mb-biz" data-v="${b}" ${m.businesses.includes(b) ? "checked" : ""} /> ${b}</label>`).join("")}
           ${(m.businesses.length ? m.businesses : [""]).map((b) => `<span class="mb-tag-label">${b ? b + " の役割" : "役割"}</span>
           ${BIZ_ROLE_KEYS.map((r) => `<label class="mb-chk mb-chk-${r}"><input type="checkbox" class="mb-role" data-b="${b}" data-v="${r}" ${mbRolesFor(m, b).includes(r) ? "checked" : ""} /> ${ROLE_LABEL[r]}</label>`).join("")}`).join("")}
           <label class="mb-chk mb-chk-kincall"><input type="checkbox" class="mb-role" data-b="" data-v="kincall" ${m.roles.includes("kincall") ? "checked" : ""} /> ${ROLE_LABEL.kincall}</label>
           <label class="mb-chk mb-chk-mochicall"><input type="checkbox" class="mb-role" data-b="" data-v="mochicall" ${m.roles.includes("mochicall") ? "checked" : ""} /> ${ROLE_LABEL.mochicall}</label>
           <label class="mb-chk">1日上限 <input type="number" class="mb-cap" min="1" max="20" placeholder="なし" value="${m.daily_cap || ""}" /> 件</label>
           <label class="mb-chk"><input type="checkbox" class="mb-active" ${m.active === false ? "" : "checked"} /> 在籍中</label>
           <button type="button" class="btn ghost mb-sig">署名</button>
           <button type="button" class="btn ghost mb-gcopy">Google連携リンク</button>
           ${(mbState.gLinks && mbState.gLinks[String(m.email || "").trim().toLowerCase()] || {}).connected ? '<span class="mb-gstatus mb-g-on">Google連携済み</span>' : '<span class="mb-gstatus">Google未連携</span>'}
           <button type="button" class="btn ghost mb-del">外す</button>
         </div>
         <div class="mb-sigbox" hidden>
           <p class="note">アポ確定メール・リマインドメールの署名に入ります。空欄のままだと本文がその行だけ空になります。<br>
           「◯◯でございます」の姓は<b>名前から自動で判定</b>します（違うときだけ下の欄で上書きしてください）。会議室のURLとミーティングIDは<b>設定 → 登録リンク</b>で各自が登録したものが入ります。</p>
           <div class="mb-sig-grid">
             <label>姓（自動判定：<b>${mbEsc(guessFamilyName(m.name))}</b>）<input class="mb-p" data-k="shortName" value="${mbEsc(p.shortName || "")}" placeholder="自動判定のままでよければ空欄" /></label>
             <label>ローマ字<input class="mb-p" data-k="nameRoman" value="${mbEsc(p.nameRoman || "")}" placeholder="Kinya Tanaka" /></label>
             <label>電話番号<input class="mb-p" data-k="phone" value="${mbEsc(p.phone || "")}" placeholder="080-0000-0000" /></label>
             <label>メールアドレス<input class="mb-p" data-k="mail" value="${mbEsc(p.mail || "")}" placeholder="空欄ならログインのアドレスが入ります" /></label>
             <label>部署<input class="mb-p" data-k="dept" value="${mbEsc(p.dept || "")}" placeholder="事業統括本部 事業開発部" /></label>
             <label>ユニット・グループ<input class="mb-p" data-k="unit" value="${mbEsc(p.unit || "")}" placeholder="DOCユニット FSグループ" /></label>
           </div>
         </div>`;

      const q = (sel) => row.querySelector(sel);
      q(".mb-sig").addEventListener("click", () => {
        const box = q(".mb-sigbox");
        box.hidden = !box.hidden;
      });
      const gcopy = q(".mb-gcopy");
      if (gcopy) gcopy.addEventListener("click", async () => {
        const email = String(m.email || "").trim().toLowerCase();
        const info = mbState.gLinks && mbState.gLinks[email];
        if (!info || !info.link) { alert("連携リンクを取得できませんでした。先に保存してから、もう一度開いてください。"); return; }
        try {
          await navigator.clipboard.writeText(info.link);
          const old = gcopy.textContent;
          gcopy.textContent = "コピーしました";
          setTimeout(() => (gcopy.textContent = old), 1500);
        } catch {
          // クリップboードが使えないときは、そのまま表示して手でコピーしてもらう
          prompt("このリンクを本人に送ってください（本人が開いて自分のGoogleで連携します）", info.link);
        }
      });
      row.querySelectorAll(".mb-p").forEach((el) => el.addEventListener("input", (e) => {
        m.profile = m.profile || {};
        m.profile[e.target.dataset.k] = e.target.value;
      }));
      q(".mb-name").addEventListener("input", (e) => { m.name = e.target.value; });
      q(".mb-name").addEventListener("change", () => mbRender());
      q(".mb-email").addEventListener("input", (e) => { m.email = e.target.value.trim().toLowerCase(); });
      q(".mb-team").addEventListener("input", (e) => { m.team = e.target.value.trim(); });
      q(".mb-cap").addEventListener("change", (e) => {
        const v = parseInt(e.target.value, 10);
        m.daily_cap = Number.isFinite(v) && v > 0 ? v : null;
      });
      q(".mb-active").addEventListener("change", (e) => { m.active = e.target.checked; mbRender(); });
      row.querySelectorAll(".mb-biz").forEach((c) => c.addEventListener("change", (e) => {
        const v = e.target.dataset.v;
        // 先に今の役割を事業ごとに固めてから、事業を足し引きする（足した事業は役割なしから始める）
        m.biz_roles = m.biz_roles || {};
        for (const b of m.businesses) m.biz_roles[b] = mbRolesFor(m, b);
        m.businesses = e.target.checked ? [...new Set([...m.businesses, v])] : m.businesses.filter((x) => x !== v);
        if (e.target.checked) m.biz_roles[v] = []; else delete m.biz_roles[v];
        mbSyncRoles(m);
        mbRender();   // 事業を変えたら、そのグループのカードへ移す
      }));
      row.querySelectorAll(".mb-role").forEach((c) => c.addEventListener("change", (e) => {
        const v = e.target.dataset.v, b = e.target.dataset.b;
        if (b && BIZ_ROLE_KEYS.includes(v)) {
          // その事業の役割だけを変える
          m.biz_roles = m.biz_roles || {};
          for (const x of m.businesses) m.biz_roles[x] = mbRolesFor(m, x);
          const cur = m.biz_roles[b] || [];
          m.biz_roles[b] = e.target.checked ? [...new Set([...cur, v])] : cur.filter((x) => x !== v);
          mbSyncRoles(m);
        } else {
          m.roles = e.target.checked ? [...new Set([...m.roles, v])] : m.roles.filter((x) => x !== v);
        }
        mbRender();
      }));
      q(".mb-del").addEventListener("click", () => {
        if (!confirm(`${m.name || m.email} をメンバーから外します。よろしいですか？（保存を押すまで反映されません）`)) return;
        mbState.members.splice(i, 1); mbState.editObj = null; mbRender();
      });

      row.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/plain", String(i)); row.classList.add("mb-drag"); });
      row.addEventListener("dragend", () => row.classList.remove("mb-drag"));
      row.addEventListener("dragover", (e) => e.preventDefault());
      row.addEventListener("drop", (e) => {
        e.preventDefault();
        const from = parseInt(e.dataTransfer.getData("text/plain"), 10);
        if (!Number.isFinite(from) || from === i) return;
        const moved = mbState.members.splice(from, 1)[0];
        mbState.members.splice(i, 0, moved);
        mbRender();
      });
      return row;
    };
    // DOC・MOCHICA・その他のグループのカードに分けて並べる（2026-11-14 田中さん：色は DOC=緑・MOCHICA=水色・その他=黄緑）
    const GROUPS = [
      { k: "doc", label: "DOC", has: (m) => m.businesses.includes("DOC") },
      { k: "mochica", label: "MOCHICA", has: (m) => m.businesses.includes("MOCHICA") },
      { k: "other", label: "その他", has: (m) => !m.businesses.includes("DOC") && !m.businesses.includes("MOCHICA") },
    ];
    // 外部連携と同じく、最初は3枚のカードだけ。押すとそのグループの人の一覧を開く（2026-11-14 田中さん）
    const ICON = '<svg viewBox="0 0 48 48" width="40" height="40" aria-hidden="true"><rect x="2" y="2" width="44" height="44" rx="12" fill="currentColor"/><circle cx="19" cy="19" r="5.5" fill="#fff"/><path d="M9.5 34c.8-5.2 4.8-8.5 9.5-8.5s8.7 3.3 9.5 8.5" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/><circle cx="31.5" cy="20.5" r="4.3" fill="#fff" opacity=".8"/><path d="M28.5 27.2c1-.4 2-.6 3-.6 3.9 0 6.9 2.8 7.5 7.1" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" opacity=".8"/></svg>';
    const cur = GROUPS.find((g) => g.k === mbState.view);
    if (!cur) {
      const grid = document.createElement("div");
      grid.className = "mb-tiles";
      for (const g of GROUPS) {
        const list = mbState.members.filter((m) => g.has(m));
        const on = list.filter((m) => m.active !== false).length;
        const rc = (r) => list.filter((m) => m.active !== false && mbRolesFor(m, GK_BIZ[g.k]).includes(r)).length;
        const t = document.createElement("button");
        t.type = "button";
        t.className = "mb-tile mb-grp-" + g.k;
        t.innerHTML = `<span class="mb-tile-ico">${ICON}</span><span class="mb-tile-name">${g.label}</span>
          <span class="mb-tile-n">在籍 ${on}名${list.length > on ? `・休み ${list.length - on}名` : ""}</span>
          <span class="mb-tile-sub">クローザー ${rc("closer")}・インサイド ${rc("inside")}・CS ${rc("cs")}</span>`;
        t.addEventListener("click", () => { mbState.view = g.k; mbRender(); });
        grid.appendChild(t);
      }
      box.appendChild(grid);
    } else if (mbState.editObj && mbState.members.includes(mbState.editObj)) {
      // 1人を開いたとき：その人だけを、いままでの入力の形で直す
      const g = cur;
      const m = mbState.editObj, i = mbState.members.indexOf(m);
      const back = document.createElement("button");
      back.type = "button"; back.className = "integ-back mb-back"; back.textContent = `← ${g.label} のメンバーに戻る`;
      back.addEventListener("click", () => { mbState.editObj = null; mbRender(); });
      box.appendChild(back);
      const card = document.createElement("section");
      card.className = "mb-grp mb-grp-" + g.k;
      card.innerHTML = `<div class="mb-grp-h"><span class="mb-grp-dot"></span><b>${g.label}</b><span class="mb-grp-n">${mbEsc(m.name || m.email)}</span></div><div class="mb-grp-body"></div>`;
      card.querySelector(".mb-grp-body").appendChild(build(m, i, g.k));
      box.appendChild(card);
    } else {
      // グループを開いたとき：メンバーもカードで並べる。押すとその人を直す画面になる（2026-11-14 田中さん）
      mbState.editObj = null;
      const g = cur;
      const list = mbState.members.map((m, i) => ({ m, i })).filter(({ m }) => g.has(m));
      const on = list.filter(({ m }) => m.active !== false).length;
      const back = document.createElement("button");
      back.type = "button"; back.className = "integ-back mb-back"; back.textContent = "← グループの一覧に戻る";
      back.addEventListener("click", () => { mbState.view = null; mbRender(); });
      box.appendChild(back);
      const card = document.createElement("section");
      card.className = "mb-grp mb-grp-" + g.k;
      card.innerHTML = `<div class="mb-grp-h"><span class="mb-grp-dot"></span><b>${g.label}</b><span class="mb-grp-n">在籍 ${on}名${list.length > on ? `・休み ${list.length - on}名` : ""}</span></div>
        <div class="mb-grp-body mb-cards"></div>`;
      const body = card.querySelector(".mb-grp-body");
      if (!list.length) { body.classList.remove("mb-cards"); body.innerHTML = `<p class="note mb-grp-empty">${g.k === "other" ? "DOC にも MOCHICA にも入っていない人はいません。" : `まだ ${g.label} の人はいません。下の欄から追加すると、${g.label} の人として入ります。`}</p>`; }
      for (const { m } of list) {
        const c = document.createElement("button");
        c.type = "button";
        c.className = "mb-card" + (m.active === false ? " mb-off" : "");
        const gr = mbRolesFor(m, GK_BIZ[g.k]);
        const roles = Object.keys(ROLE_LABEL).filter((r) => r === "kincall" || r === "mochicall" ? m.roles.includes(r) : gr.includes(r));
        const both = m.businesses.includes("DOC") && m.businesses.includes("MOCHICA");
        c.innerHTML = `<span class="mb-card-top"><span class="mb-av">${mbEsc(String(m.name || m.email || "?").trim().charAt(0))}</span>
            <span class="mb-card-nm"><b>${mbEsc(m.name || "(名前なし)")}</b><small>${mbEsc(m.team || "チームなし")}</small></span>
            ${m.active === false ? '<span class="mb-card-off">休み</span>' : ""}</span>
          <span class="mb-card-mail">${mbEsc(m.email)}</span>
          <span class="mb-card-roles">${roles.length ? roles.map((r) => `<span class="mb-rc mb-rc-${r}">${mbEsc(ROLE_LABEL[r])}</span>`).join("") : '<span class="mb-rc mb-rc-none">役割なし</span>'}${both ? (() => { const ob = g.k === "doc" ? "MOCHICA" : "DOC"; const orr = mbRolesFor(m, ob); return `<span class="mb-rc mb-rc-both">${ob}：${orr.length ? orr.map((r) => mbEsc(ROLE_LABEL[r])).join("・") : "役割なし"}</span>`; })() : ""}</span>`;
        c.addEventListener("click", () => { mbState.editObj = m; mbRender(); });
        body.appendChild(c);
      }
      box.appendChild(card);
    }
  }

  // 内訳のまとめ
  const count = (r) => mbState.members.filter((m) => m.active !== false && m.roles.includes(r)).length;
  // 内訳は小さな札で並べる（2026-11-14 田中さん：スマートに）
  const sum = document.createElement("div");
  sum.className = "mb-sum";
  const chip = (k, l, n) => `<span class="mb-sc mb-sc-${k}">${l}<b>${n}</b></span>`;
  sum.innerHTML = chip("all", "在籍", mbState.members.filter((m) => m.active !== false).length) +
    chip("closer", "クローザー", count("closer")) + chip("inside", "インサイド", count("inside")) +
    chip("fallback", "予備", count("fallback")) + chip("cs", "CS", count("cs")) + chip("team", "チーム", teamNames.length);
  box.appendChild(sum);

  // 未登録の候補
  const cand = document.getElementById("mbCandidates");
  if (cand) {
    const rest = mbState.candidates.filter((c) => !mbState.members.some((m) => m.email === c.email));
    cand.innerHTML = rest.length
      ? `<div class="mb-cand"><span class="mb-add-l">未登録の人</span>${rest.map((c) =>
          `<button type="button" class="mb-quick" data-e="${mbEsc(c.email)}" data-n="${mbEsc(c.name)}" title="${mbEsc(c.email)} を追加"><svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>${mbEsc(c.name)}</button>`).join("")}</div>`
      : "";
    cand.querySelectorAll(".mb-quick").forEach((b) => b.addEventListener("click", () => {
      mbAddMember(b.dataset.n, b.dataset.e);
    }));
  }
}

function mbAddMember(name, email) {
  const e = String(email || "").trim().toLowerCase();
  if (!e) { mbSay("メールアドレスを入力してください", 3000); return; }
  if (mbState.members.some((m) => m.email === e)) { mbSay("すでに登録されています", 3000); return; }
  mbState.members.push({
    email: e, name: String(name || "").trim() || e,
    businesses: mbState.view === "doc" ? ["DOC"] : mbState.view === "mochica" ? ["MOCHICA"] : [],
    team: "", roles: [], biz_roles: {}, active: true, daily_cap: null, profile: {},
  });
  // グループを開いているときは、足した人をそのまま開いて役割を選んでもらう
  if (mbState.view) mbState.editObj = mbState.members[mbState.members.length - 1];
  mbRender();
  mbSay("追加しました。役割を選んで［保存］を押してください", 5000);
}

(function () {
  const add = document.getElementById("mbAdd");
  if (add) add.addEventListener("click", () => {
    const n = document.getElementById("mbName");
    const e = document.getElementById("mbEmail");
    mbAddMember(n.value, e.value);
    n.value = ""; e.value = "";
  });
  const save = document.getElementById("mbSave");
  if (save) save.addEventListener("click", async () => {
    // 入力漏れを先に知らせる
    const bad = mbState.members.find((m) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m.email || ""));
    if (bad) { mbSay(`メールアドレスを確認してください：${bad.name || "(名前なし)"}`); return; }
    const noRole = mbState.members.filter((m) => m.active !== false && !m.roles.length);
    if (noRole.length && !confirm(
      `役割が未設定の人がいます（${noRole.map((m) => m.name).join("、")}）。\nこのままでは割り振りにも照合にも使われません。保存しますか？`)) return;

    save.disabled = true;
    mbSay("保存中…");
    try {
      const r = await fetch("/api/members", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ members: mbState.members }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "保存に失敗しました");
      const sy = d.sync || {};
      mbSay(`保存しました（クローザー${sy.closers ?? 0}名・インサイド${sy.interns ?? 0}名に反映）`, 6000);
      await loadMembers();
    } catch (e) {
      mbSay("保存に失敗しました: " + e.message);
    } finally { save.disabled = false; }
  });
})();

// ===== 担当者→チーム マッピング編集 =====
let teamsCache = [];
async function loadTeams() {
  const tbl = document.getElementById("tmTable");
  if (!tbl) return;
  tbl.innerHTML = '<tr><td class="note">読み込み中…</td></tr>';
  let reps = [], users = [];
  try { teamsCache = await (await fetch("/api/teams")).json(); } catch { teamsCache = []; }
  try { reps = await (await fetch("/api/teams/reps")).json(); } catch { reps = []; }
  try { users = await (await fetch("/api/users")).json(); } catch { users = []; }
  // 候補（担当者名）：判定実績 + ユーザー名
  const nameSet = new Set();
  (reps || []).forEach((r) => r.rep_name && nameSet.add(r.rep_name));
  (users || []).forEach((u) => (u.name || u.email) && nameSet.add(u.name || u.email));
  const repList = document.getElementById("tmRepList");
  if (repList) repList.innerHTML = [...nameSet].map((n) => `<option value="${escapeHtml(n)}">`).join("");
  const teamList = document.getElementById("tmTeamList");
  if (teamList) teamList.innerHTML = [...new Set(teamsCache.map((t) => t.team_name))].map((n) => `<option value="${escapeHtml(n)}">`).join("");
  // 未マッピングの担当者（判定実績はあるがマッピングが無い）
  const mapped = new Set(teamsCache.map((t) => t.rep_name));
  const unmapped = (reps || []).filter((r) => !mapped.has(r.rep_name));
  const um = document.getElementById("tmUnmapped");
  if (um) {
    if (unmapped.length) {
      um.innerHTML = `<div class="tm-unmapped"><b>未割り当ての担当者</b>（フェーズ分析で「未分類」に入っています。クリックで上の入力欄に取り込み）<div class="tm-chips">` +
        unmapped.map((r) => `<button type="button" class="tm-chip" data-rep="${escapeHtml(r.rep_name)}">${escapeHtml(r.rep_name)}（${r.n}件）</button>`).join("") +
        `</div></div>`;
      um.querySelectorAll(".tm-chip").forEach((b) =>
        b.addEventListener("click", () => { document.getElementById("tmRep").value = b.dataset.rep; document.getElementById("tmTeam").focus(); })
      );
    } else um.innerHTML = "";
  }
  // 一覧テーブル
  if (!teamsCache.length) {
    tbl.innerHTML = '<tr><td class="note">まだ登録がありません。上の入力欄から追加してください。</td></tr>';
    return;
  }
  tbl.innerHTML =
    "<tr><th>担当者</th><th>チーム</th><th>グループ</th><th></th></tr>" +
    teamsCache.map((t) =>
      `<tr><td>${escapeHtml(t.rep_name)}</td><td>${escapeHtml(t.team_name)}</td><td>${escapeHtml(t.group_name)}</td>` +
      `<td><button class="btn ghost tm-edit" data-rep="${escapeHtml(t.rep_name)}" data-team="${escapeHtml(t.team_name)}" data-group="${escapeHtml(t.group_name)}">編集</button> ` +
      `<button class="btn danger tm-del" data-rep="${escapeHtml(t.rep_name)}">削除</button></td></tr>`
    ).join("");
  tbl.querySelectorAll(".tm-edit").forEach((b) =>
    b.addEventListener("click", () => {
      document.getElementById("tmRep").value = b.dataset.rep;
      document.getElementById("tmTeam").value = b.dataset.team;
      document.getElementById("tmGroup").value = b.dataset.group;
      document.getElementById("tmRep").focus();
    })
  );
  tbl.querySelectorAll(".tm-del").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!confirm(`「${b.dataset.rep}」のマッピングを削除しますか？`)) return;
      await fetch("/api/teams/" + encodeURIComponent(b.dataset.rep), { method: "DELETE" });
      loadTeams();
    })
  );
}
(function () {
  const add = document.getElementById("tmAdd");
  if (!add) return;
  add.addEventListener("click", async () => {
    const repName = (document.getElementById("tmRep").value || "").trim();
    const teamName = (document.getElementById("tmTeam").value || "").trim();
    const groupName = (document.getElementById("tmGroup").value || "").trim() || "直販";
    const st = document.getElementById("tmStatus");
    if (!repName || !teamName) { if (st) st.textContent = "担当者名とチーム名を入れてください"; return; }
    if (st) st.textContent = "保存中…";
    try {
      const r = await fetch("/api/teams", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ rep_name: repName, team_name: teamName, group_name: groupName, product: (document.getElementById("tmProduct") || {}).value || "" }),
      });
      if (!r.ok) throw new Error("保存に失敗");
      if (st) st.textContent = "保存しました";
      document.getElementById("tmRep").value = "";
      document.getElementById("tmTeam").value = "";
      document.getElementById("tmGroup").value = "";
      loadTeams();
      setTimeout(() => { if (st) st.textContent = ""; }, 1500);
    } catch (e) { if (st) st.textContent = "失敗: " + e.message; }
  });
})();

// ===== カレンダー照合の代表者 =====
async function loadApoOwner() {
  const sel = document.getElementById("apoOwnerSel");
  if (!sel) return;
  try {
    const d = await (await fetch("/api/apo-calendar-owner")).json();
    sel.innerHTML = '<option value="">（未設定：押した本人の連携を使う）</option>';
    for (const c of d.candidates || []) {
      const o = document.createElement("option");
      o.value = c.owner;
      o.textContent = c.email ? `${c.owner}（${c.email}）` : c.owner;
      sel.appendChild(o);
    }
    sel.value = d.owner || "";
    const st = document.getElementById("apoOwnerStatus");
    if (st) st.textContent = d.owner ? (d.connected ? "連携OK" : "⚠ この人のGoogle連携が切れています") : "";
  } catch {}
}
(function () {
  const btn = document.getElementById("apoOwnerSave");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const sel = document.getElementById("apoOwnerSel");
    const st = document.getElementById("apoOwnerStatus");
    try {
      const r = await fetch("/api/apo-calendar-owner", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner: sel.value }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "保存に失敗しました");
      if (st) { st.textContent = "保存しました"; setTimeout(() => (st.textContent = ""), 1800); }
    } catch (e) { if (st) st.textContent = e.message; }
  });
})();

// ===== 商談予定の自動作成（招待方式）=====
async function loadApoInvite() {
  const sel = document.getElementById("apoInviteOwnerSel");
  if (!sel) return;
  try {
    const d = await (await fetch("/api/apo-invite-config")).json();
    sel.innerHTML = '<option value="">（未設定：自動作成しない）</option>';
    for (const c of d.candidates || []) {
      const o = document.createElement("option");
      o.value = c.owner;
      o.textContent = c.email ? `${c.owner}（${c.email}）` : c.owner;
      sel.appendChild(o);
    }
    sel.value = d.owner || "";
    const cal = document.getElementById("apoInviteCal");
    if (cal) cal.value = d.calendar_id || "";
    const mode = document.getElementById("apoInviteMode");
    if (mode) mode.value = d.mode || "closer";
    const auto = document.getElementById("apoAutoInvite");
    if (auto) auto.checked = d.auto !== false;
    const st = document.getElementById("apoInviteStatus");
    if (st) st.textContent = d.owner ? (d.connected ? "連携OK" : "⚠ この人のGoogle連携が切れています") : "";
  } catch {}
}
(function () {
  const btn = document.getElementById("apoInviteSave");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const st = document.getElementById("apoInviteStatus");
    try {
      const r = await fetch("/api/apo-invite-config", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          owner: document.getElementById("apoInviteOwnerSel").value,
          calendar_id: document.getElementById("apoInviteCal").value,
          mode: (document.getElementById("apoInviteMode") || {}).value || "closer",
          auto: document.getElementById("apoAutoInvite").checked,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "保存に失敗しました");
      if (st) { st.textContent = "保存しました"; setTimeout(() => (st.textContent = ""), 1800); }
    } catch (e) { if (st) st.textContent = e.message; }
  });
})();

// ===== インターン生（アポ獲得者）=====
async function loadInterns() {
  const tbl = document.getElementById("inTable");
  if (!tbl) return;
  tbl.innerHTML = '<tr><td class="note">読み込み中…</td></tr>';
  let list = [];
  try { list = await (await fetch("/api/interns")).json(); } catch { list = []; }
  if (!list.length) {
    tbl.innerHTML = '<tr><td class="note">まだ登録がありません。上の入力欄から追加してください。</td></tr>';
    return;
  }
  tbl.innerHTML =
    "<tr><th>名前</th><th>メールアドレス</th><th></th></tr>" +
    list.map((it) =>
      `<tr><td>${escapeHtml(it.name)}</td><td>${escapeHtml(it.email)}</td>` +
      `<td><button class="btn ghost in-edit" data-name="${escapeHtml(it.name)}" data-email="${escapeHtml(it.email)}">編集</button> ` +
      `<button class="btn danger in-del" data-email="${escapeHtml(it.email)}" data-name="${escapeHtml(it.name)}">削除</button></td></tr>`
    ).join("");
  tbl.querySelectorAll(".in-edit").forEach((b) =>
    b.addEventListener("click", () => {
      document.getElementById("inName").value = b.dataset.name;
      document.getElementById("inEmail").value = b.dataset.email;
      document.getElementById("inName").focus();
    })
  );
  tbl.querySelectorAll(".in-del").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!confirm(`「${b.dataset.name}」を削除しますか？`)) return;
      await fetch("/api/interns/" + encodeURIComponent(b.dataset.email), { method: "DELETE" });
      loadInterns();
    })
  );
}
(function () {
  const add = document.getElementById("inAdd");
  if (!add) return;
  add.addEventListener("click", async () => {
    const name = (document.getElementById("inName").value || "").trim();
    const email = (document.getElementById("inEmail").value || "").trim();
    const st = document.getElementById("inStatus");
    if (!name || !email) { if (st) st.textContent = "名前とメールアドレスを入れてください"; return; }
    if (st) st.textContent = "保存中…";
    try {
      const r = await fetch("/api/interns", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, email }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "保存に失敗");
      if (st) st.textContent = "保存しました";
      document.getElementById("inName").value = "";
      document.getElementById("inEmail").value = "";
      loadInterns();
      setTimeout(() => { if (st) st.textContent = ""; }, 1500);
    } catch (e) { if (st) st.textContent = "失敗: " + e.message; }
  });
})();

// ===== フェーズ判定の定義（プロンプト）編集 =====
let phasePromptDefault = "";
async function loadPhasePrompt() {
  const ta = document.getElementById("phasePromptText");
  const state = document.getElementById("phasePromptState");
  if (!ta) return;
  ta.value = "読み込み中…";
  try {
    const d = await (await fetch("/api/phase/prompt")).json();
    phasePromptDefault = d.defaultPrompt || "";
    ta.value = d.prompt || "";
    if (state) state.textContent = d.isDefault ? "現在：既定の文面のまま（未編集）" : "現在：カスタム編集済み";
  } catch {
    ta.value = "";
    if (state) state.textContent = "読み込みに失敗しました。";
  }
}
(function () {
  const saveBtn = document.getElementById("phasePromptSave");
  const resetBtn = document.getElementById("phasePromptReset");
  const ta = document.getElementById("phasePromptText");
  const st = document.getElementById("phasePromptStatus");
  const state = document.getElementById("phasePromptState");
  if (!saveBtn || !ta) return;
  saveBtn.addEventListener("click", async () => {
    const text = ta.value;
    if (!text.trim()) { if (st) st.textContent = "空のままでは保存できません（既定に戻す場合は右のボタンを使ってください）"; return; }
    if (st) st.textContent = "保存中…";
    try {
      const r = await fetch("/api/phase/prompt", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: text }),
      });
      if (!r.ok) throw new Error("保存に失敗");
      if (st) st.textContent = "保存しました。次回の判定から反映されます。";
      if (state) state.textContent = text.trim() === phasePromptDefault.trim() ? "現在：既定の文面のまま（未編集）" : "現在：カスタム編集済み";
      setTimeout(() => { if (st) st.textContent = ""; }, 3000);
    } catch (e) { if (st) st.textContent = "失敗: " + e.message; }
  });
  if (resetBtn) resetBtn.addEventListener("click", async () => {
    if (!confirm("カスタム編集を破棄して、既定の文面に戻します。よろしいですか？")) return;
    if (st) st.textContent = "戻しています…";
    try {
      await fetch("/api/phase/prompt", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "" }),
      });
      ta.value = phasePromptDefault;
      if (state) state.textContent = "現在：既定の文面のまま（未編集）";
      if (st) st.textContent = "既定の文面に戻しました";
      setTimeout(() => { if (st) st.textContent = ""; }, 2500);
    } catch (e) { if (st) st.textContent = "失敗: " + e.message; }
  });
})();

// ===== 御礼メール生成プロンプト編集 =====
let thanksPromptDefault = "";
async function loadThanksPrompt() {
  const ta = document.getElementById("thanksPromptText");
  const state = document.getElementById("thanksPromptState");
  if (!ta) return;
  ta.value = "読み込み中…";
  try {
    const d = await (await fetch("/api/thanks-prompt" + promptQ())).json();
    thanksPromptDefault = d.defaultPrompt || "";
    ta.value = d.prompt || "";
    if (state) state.textContent = d.isDefault ? "現在：既定の文面のまま（未編集）" : "現在：カスタム編集済み";
  } catch {
    ta.value = "";
    if (state) state.textContent = "読み込みに失敗しました。";
  }
}
(function () {
  const saveBtn = document.getElementById("thanksPromptSave");
  const resetBtn = document.getElementById("thanksPromptReset");
  const ta = document.getElementById("thanksPromptText");
  const st = document.getElementById("thanksPromptStatus");
  const state = document.getElementById("thanksPromptState");
  if (!saveBtn || !ta) return;
  saveBtn.addEventListener("click", async () => {
    const text = ta.value;
    if (!text.trim()) { if (st) st.textContent = "空のままでは保存できません（既定に戻す場合は右のボタンを使ってください）"; return; }
    if (st) st.textContent = "保存中…";
    try {
      const r = await fetch("/api/thanks-prompt" + promptQ(), {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: text }),
      });
      if (!r.ok) throw new Error("保存に失敗");
      if (st) st.textContent = "保存しました。次回の生成から反映されます。";
      if (state) state.textContent = text.trim() === thanksPromptDefault.trim() ? "現在：既定の文面のまま（未編集）" : "現在：カスタム編集済み";
      setTimeout(() => { if (st) st.textContent = ""; }, 3000);
    } catch (e) { if (st) st.textContent = "失敗: " + e.message; }
  });
  if (resetBtn) resetBtn.addEventListener("click", async () => {
    if (!confirm("カスタム編集を破棄して、既定の文面に戻します。よろしいですか？")) return;
    if (st) st.textContent = "戻しています…";
    try {
      await fetch("/api/thanks-prompt" + promptQ(), {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "" }),
      });
      ta.value = thanksPromptDefault;
      if (state) state.textContent = "現在：既定の文面のまま（未編集）";
      if (st) st.textContent = "既定の文面に戻しました";
      setTimeout(() => { if (st) st.textContent = ""; }, 2500);
    } catch (e) { if (st) st.textContent = "失敗: " + e.message; }
  });
})();

// ===== プロンプト設定：サブタブ（自社ナレッジ / チェック項目 / 要約の指示） =====
(function () {
  const bar = document.getElementById("aiSubtabs");
  if (!bar) return;
  bar.querySelectorAll(".subtab").forEach((t) =>
    t.addEventListener("click", () => {
      bar.querySelectorAll(".subtab").forEach((x) => x.classList.toggle("active", x === t));
      const sub = t.dataset.sub;
      document.querySelectorAll('.set-pane[data-pane="ai"] .subpane').forEach((p) => (p.hidden = p.dataset.sub !== sub));
    })
  );
})();

// ===== カレンダーのフィルター文字を保存 =====
const saveCalFilterBtn = document.getElementById("saveCalFilterBtn");
if (saveCalFilterBtn) {
  saveCalFilterBtn.addEventListener("click", async () => {
    try {
      await fetch("/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ calendarFilter: $("calendarFilter").value.trim() }),
      });
      const s = document.getElementById("calFilterSaved");
      s.hidden = false;
      setTimeout(() => (s.hidden = true), 1500);
    } catch {}
  });
}

// ===== Salesforce 連携 =====
async function loadSalesforce() {
  const statusEl = document.getElementById("sfStatus");
  if (!statusEl) return;
  try {
    const d = await (await fetch("/api/salesforce/status")).json();
    const connect = document.getElementById("sfConnect");
    const disconnect = document.getElementById("sfDisconnect");
    if (!d.configured) {
      statusEl.textContent = "未設定（後日の連携作業で有効化）";
      connect.hidden = true;
      disconnect.hidden = true;
    } else if (d.connected) {
      statusEl.textContent = "連携済み" + (d.sfUser ? "" : "");
      statusEl.classList.add("ok");
      connect.hidden = true;
      disconnect.hidden = false;
    } else {
      statusEl.textContent = "未連携";
      connect.hidden = false;
      disconnect.hidden = true;
    }
    const map = d.mapping || {};
    if (document.getElementById("sfmap_stage")) {
      $("sfmap_stage").value = map.stage || "";
      $("sfmap_nextStep").value = map.nextStep || "";
      $("sfmap_issues").value = map.issues || "";
      $("sfmap_summary").value = map.summary || "";
    }
  } catch {
    statusEl.textContent = "状態の取得に失敗しました";
  }
}
const sfDisconnectBtn = document.getElementById("sfDisconnect");
if (sfDisconnectBtn) {
  sfDisconnectBtn.addEventListener("click", async () => {
    await fetch("/api/salesforce/disconnect", { method: "POST" });
    loadSalesforce();
  });
}
const saveSfMapBtn = document.getElementById("saveSfMapBtn");
if (saveSfMapBtn) {
  saveSfMapBtn.addEventListener("click", async () => {
    const mapping = {
      stage: $("sfmap_stage").value.trim(),
      nextStep: $("sfmap_nextStep").value.trim(),
      issues: $("sfmap_issues").value.trim(),
      summary: $("sfmap_summary").value.trim(),
    };
    try {
      await fetch("/api/salesforce/mapping", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mapping }),
      });
      const s = document.getElementById("sfMapSaved");
      s.hidden = false;
      setTimeout(() => (s.hidden = true), 1500);
    } catch {}
  });
}
loadSalesforce();

// ===== 自社ナレッジ（フォルダ＋ソース追加モーダル） =====
function escapeHtmlKb(s) {
  return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}
let kbCurrentFolder = "";
let kbAllFolders = [];
const kbParentOf = (p) => p.split("/").slice(0, -1).join("/");
const kbLeaf = (p) => p.split("/").slice(-1)[0];
const kbCat = () => (document.getElementById("kbInCategory") ? document.getElementById("kbInCategory").value : "資料");
const kbStatus = (t) => { const e = document.getElementById("kbIngestNote"); if (e) e.textContent = t || ""; };

function kbRenderBreadcrumb() {
  const bc = document.getElementById("kbBreadcrumb");
  if (!bc) return;
  const parts = kbCurrentFolder ? kbCurrentFolder.split("/") : [];
  let acc = "";
  let html = `<a href="#" class="kb-crumb" data-path="">📁 ルート</a>`;
  for (const p of parts) {
    acc = acc ? `${acc}/${p}` : p;
    html += ` <span class="kb-crumb-sep">›</span> <a href="#" class="kb-crumb" data-path="${escapeHtmlKb(acc)}">${escapeHtmlKb(p)}</a>`;
  }
  bc.innerHTML = html;
  bc.querySelectorAll(".kb-crumb").forEach((a) =>
    a.addEventListener("click", (e) => { e.preventDefault(); kbCurrentFolder = e.currentTarget.dataset.path; loadKnowledge(); })
  );
}
function kbFolderOptions(selected) {
  const opts = ['<option value="">（ルート）</option>'];
  for (const f of kbAllFolders) opts.push(`<option value="${escapeHtmlKb(f)}"${f === selected ? " selected" : ""}>${escapeHtmlKb(f)}</option>`);
  return opts.join("");
}

async function loadKnowledge() {
  const list = document.getElementById("kbList");
  const folders = document.getElementById("kbFolders");
  if (!list) return;
  try {
    const [items, fids] = await Promise.all([
      (await fetch("/api/knowledge")).json(),
      (await fetch("/api/knowledge/folders")).json(),
    ]);
    kbAllFolders = Array.isArray(fids) ? fids : [];
    kbRenderBreadcrumb();

    if (folders) {
      const subs = kbAllFolders.filter((f) => kbParentOf(f) === kbCurrentFolder);
      folders.innerHTML = "";
      for (const f of subs) {
        const count = items.filter((it) => (it.folder || "") === f || (it.folder || "").startsWith(f + "/")).length;
        const li = document.createElement("li");
        li.className = "kb-folder";
        li.innerHTML =
          `<button class="kb-folder-open" data-path="${escapeHtmlKb(f)}">📁 ${escapeHtmlKb(kbLeaf(f))} <span class="kb-folder-count">${count}</span></button>` +
          `<button class="kb-folder-del" data-path="${escapeHtmlKb(f)}" title="フォルダを削除">🗑</button>`;
        li.querySelector(".kb-folder-open").addEventListener("click", (e) => { kbCurrentFolder = e.currentTarget.dataset.path; loadKnowledge(); });
        li.querySelector(".kb-folder-del").addEventListener("click", async (e) => {
          const path = e.currentTarget.dataset.path;
          if (!confirm(`フォルダ「${kbLeaf(path)}」を削除しますか？（空の場合のみ）`)) return;
          const r = await fetch("/api/knowledge/folders", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }) });
          if (!r.ok) { const d = await r.json().catch(() => ({})); kbNotify(d.error || "削除できませんでした"); }
          loadKnowledge();
        });
        folders.appendChild(li);
      }
    }

    const here = items.filter((it) => (it.folder || "") === kbCurrentFolder);
    list.innerHTML = "";
    if (!here.length) list.innerHTML = '<li class="kb-empty">このフォルダには資料がありません。「＋ ソースを追加」から取り込めます。</li>';
    for (const it of here) {
      const li = document.createElement("li");
      li.className = "kb-item";
      const srcLabel = { pdf: "PDF", url: "URL", video: "動画", gdrive: "Drive", image: "画像", text: "手入力" }[it.source_type] || "手入力";
      const ref = it.source_ref && it.source_type === "url"
        ? `<a class="kb-src" href="${escapeHtmlKb(it.source_ref)}" target="_blank" rel="noopener">${escapeHtmlKb(srcLabel)}</a>`
        : `<span class="kb-src">${srcLabel}</span>`;
      li.innerHTML =
        `<div class="kb-item-head"><span class="kb-cat">${escapeHtmlKb(it.category)}</span>` +
        ref +
        `<b>${escapeHtmlKb(it.title)}</b>` +
        `<select class="kb-move" title="フォルダを移動">${kbFolderOptions(it.folder || "")}</select>` +
        `<button class="kb-del" data-id="${it.id}">削除</button></div>` +
        `<div class="kb-body">${escapeHtmlKb(it.body || "")}</div>`;
      li.querySelector(".kb-del").addEventListener("click", async (e) => {
        if (!confirm("このナレッジを削除しますか？")) return;
        await fetch("/api/knowledge/" + e.currentTarget.dataset.id, { method: "DELETE" });
        loadKnowledge();
      });
      li.querySelector(".kb-move").addEventListener("change", async (e) => {
        await fetch("/api/knowledge/" + it.id, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder: e.currentTarget.value }) });
        loadKnowledge();
      });
      list.appendChild(li);
    }
  } catch {
    list.innerHTML = '<li class="kb-empty">読み込みに失敗しました。</li>';
  }
}

// 新規フォルダ
(function () {
  const btn = document.getElementById("kbNewFolderBtn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const name = (prompt("新しいフォルダ名") || "").trim();
    if (!name) return;
    if (/[\/"'\\]/.test(name)) return kbNotify("/ \" ' \\ は使えません");
    const path = kbCurrentFolder ? `${kbCurrentFolder}/${name}` : name;
    await fetch("/api/knowledge/folders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }) });
    loadKnowledge();
  });
})();

// 再インデックス
(function () {
  const btn = document.getElementById("kbReindexBtn");
  const note = document.getElementById("kbReindexNote");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    btn.disabled = true; const o = btn.textContent; btn.textContent = "再構築中…";
    if (note) { note.hidden = false; note.textContent = "ナレッジを検索用に処理しています…"; }
    try {
      const d = await (await fetch("/api/knowledge/reindex", { method: "POST" })).json();
      if (note) note.textContent = `${d.count}件を再構築しました。` + (d.embeddings ? "（ベクトル検索が有効）" : "（キーワード検索で動作）");
    } catch (e) { if (note) note.textContent = "失敗: " + e.message; }
    finally { btn.disabled = false; btn.textContent = o; }
  });
})();

// ===== ソース追加モーダル =====
(function () {
  const modal = document.getElementById("kbModal");
  if (!modal) return;
  const openBtn = document.getElementById("kbAddSourceBtn");
  const closeBtn = document.getElementById("kbModalClose");
  const folderLabel = document.getElementById("kbModalFolder");
  const statusEl = document.getElementById("kbModalStatus");
  const setStatus = (t) => { if (statusEl) statusEl.textContent = t || ""; };

  const panels = { url: document.getElementById("kbPanelUrl"), text: document.getElementById("kbPanelText"), drive: document.getElementById("kbPanelDrive") };
  const showPanel = (name) => { for (const k in panels) if (panels[k]) panels[k].hidden = k !== name; };

  function openModal() {
    modal.hidden = false;
    if (folderLabel) folderLabel.textContent = "→ " + (kbCurrentFolder || "ルート");
    showPanel(null);
    setStatus("");
  }
  function closeModal() { modal.hidden = true; }
  if (openBtn) openBtn.addEventListener("click", openModal);
  if (closeBtn) closeBtn.addEventListener("click", closeModal);
  modal.addEventListener("click", (e) => { if (e.target === modal) closeModal(); });

  // ソース種別ボタン
  modal.querySelectorAll(".kb-source-btn").forEach((b) =>
    b.addEventListener("click", async () => {
      const src = b.dataset.src;
      if (src === "file") { document.getElementById("kbFileInput").click(); return; }
      if (src === "drive") {
        // 公式Google Pickerを試し、APIキー未設定なら内製ブラウザにフォールバック
        let cfg = {};
        try { cfg = await (await fetch("/api/drive/picker-config")).json(); } catch {}
        if (cfg.apiKey) {
          openGooglePicker(cfg);
          return;
        }
        showPanel("drive");
        driveLoad("recent");
        return;
      }
      showPanel(src);
    })
  );

  // ---- 公式 Google Picker ----
  let pickerLoaded = false;
  function loadPickerApi(cb) {
    if (window.google && window.google.picker) return cb();
    if (pickerLoaded) { const t = setInterval(() => { if (window.google && window.google.picker) { clearInterval(t); cb(); } }, 200); return; }
    pickerLoaded = true;
    const s = document.createElement("script");
    s.src = "https://apis.google.com/js/api.js";
    s.onload = () => window.gapi.load("picker", { callback: cb });
    document.head.appendChild(s);
  }
  async function openGooglePicker(cfg) {
    setStatus("Googleドライブを開いています…");
    try {
      const st = await (await fetch("/api/drive/status")).json();
      if (!st.googleConnected || !st.driveReady) {
        setStatus("");
        showPanel("drive");
        driveLoad("recent");
        return;
      }
      const { token } = await (await fetch("/api/drive/token")).json();
      if (!token) throw new Error("トークン取得に失敗");
      loadPickerApi(() => {
        const g = window.google;
        const view = new g.picker.DocsView(g.picker.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false);
        const shared = new g.picker.DocsView(g.picker.ViewId.DOCS).setEnableDrives(true).setIncludeFolders(true);
        const builder = new g.picker.PickerBuilder()
          .addView(view)
          .addView(shared)
          .setOAuthToken(token)
          .setDeveloperKey(cfg.apiKey)
          .setCallback((data) => pickerCallback(g, data));
        if (cfg.appId) builder.setAppId(cfg.appId);
        builder.build().setVisible(true);
        setStatus("");
      });
    } catch (e) {
      setStatus("Pickerを開けませんでした: " + e.message + "（内製ブラウザに切替）");
      showPanel("drive");
      driveLoad("recent");
    }
  }
  async function pickerCallback(g, data) {
    if (data.action !== g.picker.Action.PICKED) return;
    const docs = data.docs || [];
    let ok = 0;
    for (const doc of docs) {
      setStatus(`「${doc.name}」を読み取っています…`);
      try {
        const rr = await fetch("/api/knowledge/drive", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ fileId: doc.id, category: kbCat(), folder: kbCurrentFolder }),
        });
        const dd = await rr.json();
        if (!rr.ok) throw new Error(dd.error || "失敗");
        ok++;
      } catch (e) {
        setStatus(`「${doc.name}」失敗: ${e.message}`);
      }
    }
    if (ok) setStatus(`${ok}/${docs.length} 件を取り込みました。`);
    loadKnowledge();
  }

  // ---- ファイル（複数・ドロップ対応） ----
  async function uploadOneFile(f) {
    setStatus(`「${f.name}」を読み取り中…`);
    const fd = new FormData();
    fd.append("file", f);
    fd.append("category", kbCat());
    fd.append("folder", kbCurrentFolder);
    const r = await fetch("/api/knowledge/file", { method: "POST", body: fd });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || "失敗");
    return d;
  }
  async function handleFiles(files) {
    const arr = [...files];
    let ok = 0;
    for (const f of arr) {
      try { await uploadOneFile(f); ok++; setStatus(`${ok}/${arr.length} 件 完了…`); }
      catch (e) { setStatus(`「${f.name}」失敗: ${e.message}`); }
    }
    setStatus(`${ok}/${arr.length} 件を取り込みました。`);
    loadKnowledge();
  }
  const fileInput = document.getElementById("kbFileInput");
  if (fileInput) fileInput.addEventListener("change", () => { if (fileInput.files.length) handleFiles(fileInput.files); fileInput.value = ""; });

  const dz = document.getElementById("kbDropzone");
  if (dz) {
    dz.addEventListener("click", () => fileInput && fileInput.click());
    ["dragover", "dragenter"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("over"); }));
    ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("over"); }));
    dz.addEventListener("drop", (e) => { if (e.dataTransfer && e.dataTransfer.files.length) handleFiles(e.dataTransfer.files); });
  }

  // ---- URL ----
  const urlBtn = document.getElementById("kbUrlBtn");
  if (urlBtn) urlBtn.addEventListener("click", async () => {
    const url = document.getElementById("kbUrl").value.trim();
    if (!url) return;
    urlBtn.disabled = true; setStatus("URLを取り込んでいます…");
    try {
      const r = await fetch("/api/knowledge/url", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url, category: kbCat(), folder: kbCurrentFolder }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "失敗");
      document.getElementById("kbUrl").value = "";
      setStatus(`取り込みました（約${(d.chars || 0).toLocaleString()}文字）。`);
      loadKnowledge();
    } catch (e) { setStatus("取り込み失敗: " + e.message); }
    finally { urlBtn.disabled = false; }
  });

  // ---- テキスト ----
  const addBtn = document.getElementById("kbAddBtn");
  if (addBtn) addBtn.addEventListener("click", async () => {
    const title = document.getElementById("kbTitle").value.trim();
    const body = document.getElementById("kbBody").value.trim();
    if (!title && !body) return;
    setStatus("追加しています…");
    await fetch("/api/knowledge", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ category: kbCat(), title, body, folder: kbCurrentFolder }) });
    document.getElementById("kbTitle").value = ""; document.getElementById("kbBody").value = "";
    setStatus("追加しました。");
    loadKnowledge();
  });

  // ---- ドライブ閲覧 ----
  let driveMode = "recent";
  let driveStack = []; // {id, name}
  const results = document.getElementById("kbDriveResults");
  const crumb = document.getElementById("kbDriveCrumb");
  const qInput = document.getElementById("kbDriveQ");
  const mimeLabel = (mt) => {
    if (!mt) return "ファイル";
    if (mt.includes("folder")) return "フォルダ";
    if (mt.includes("google-apps.document")) return "ドキュメント";
    if (mt.includes("google-apps.spreadsheet")) return "シート";
    if (mt.includes("google-apps.presentation")) return "スライド";
    if (mt === "application/pdf") return "PDF";
    if (mt.startsWith("image/")) return "画像";
    return "ファイル";
  };
  function renderCrumb() {
    if (!crumb) return;
    let html = `<a href="#" data-i="-1">マイドライブ</a>`;
    driveStack.forEach((f, i) => { html += ` › <a href="#" data-i="${i}">${escapeHtmlKb(f.name)}</a>`; });
    crumb.innerHTML = driveMode === "mydrive" || driveStack.length ? html : "";
    crumb.querySelectorAll("a").forEach((a) => a.addEventListener("click", (e) => {
      e.preventDefault(); const i = Number(e.currentTarget.dataset.i);
      driveStack = i < 0 ? [] : driveStack.slice(0, i + 1);
      const parent = driveStack.length ? driveStack[driveStack.length - 1].id : "";
      driveLoad("mydrive", parent);
    }));
  }
  async function driveLoad(mode, parent = "", q = "") {
    driveMode = mode;
    if (!results) return;
    results.innerHTML = '<li class="kb-empty">読み込み中…</li>';
    renderCrumb();
    try {
      const st = await (await fetch("/api/drive/status")).json();
      if (!st.googleConnected) { results.innerHTML = '<li class="kb-empty">Google未連携です。設定→Google連携から連携してください。</li>'; return; }
      if (!st.driveReady) { results.innerHTML = '<li class="kb-empty">ドライブ未許可です。Google連携で「解除」→「連携する」をやり直し、ドライブの許可にチェックしてください。</li>'; return; }
      const params = new URLSearchParams(q ? { q } : parent ? { mode: "mydrive", parent } : { mode });
      const d = await (await fetch("/api/drive/list?" + params)).json();
      const files = d.files || [];
      if (!files.length) { results.innerHTML = '<li class="kb-empty">ファイルがありません。</li>'; return; }
      results.innerHTML = "";
      for (const f of files) {
        const isFolder = (f.mimeType || "").includes("folder");
        const li = document.createElement("li");
        li.className = "kb-drive-item";
        li.innerHTML =
          `<span class="kb-drive-ic">${isFolder ? "📁" : "📄"}</span>` +
          `<span class="kb-drive-name">${escapeHtmlKb(f.name)}</span>` +
          `<span class="kb-drive-type">${escapeHtmlKb(mimeLabel(f.mimeType))}</span>` +
          (isFolder ? "" : `<button class="btn ghost kb-drive-import">取り込む</button>`);
        if (isFolder) {
          li.querySelector(".kb-drive-name").style.cursor = "pointer";
          li.querySelector(".kb-drive-name").addEventListener("click", () => { driveStack.push({ id: f.id, name: f.name }); driveLoad("mydrive", f.id); });
          li.querySelector(".kb-drive-ic").style.cursor = "pointer";
          li.querySelector(".kb-drive-ic").addEventListener("click", () => { driveStack.push({ id: f.id, name: f.name }); driveLoad("mydrive", f.id); });
        } else {
          li.querySelector(".kb-drive-import").addEventListener("click", async (e) => {
            const btn = e.currentTarget; btn.disabled = true; btn.textContent = "取り込み中…";
            setStatus(`「${f.name}」を読み取っています…`);
            try {
              const rr = await fetch("/api/knowledge/drive", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileId: f.id, category: kbCat(), folder: kbCurrentFolder }) });
              const dd = await rr.json();
              if (!rr.ok) throw new Error(dd.error || "失敗");
              setStatus(`「${f.name}」を取り込みました（約${(dd.chars || 0).toLocaleString()}文字）。`);
              btn.textContent = "完了"; loadKnowledge();
            } catch (err) { setStatus("取り込み失敗: " + err.message); btn.disabled = false; btn.textContent = "取り込む"; }
          });
        }
        results.appendChild(li);
      }
    } catch (e) { results.innerHTML = `<li class="kb-empty">エラー: ${escapeHtmlKb(e.message)}</li>`; }
  }
  modal.querySelectorAll(".kb-drive-tab").forEach((t) => t.addEventListener("click", () => {
    modal.querySelectorAll(".kb-drive-tab").forEach((x) => x.classList.toggle("active", x === t));
    driveStack = []; if (qInput) qInput.value = "";
    driveLoad(t.dataset.mode);
  }));
  if (qInput) qInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { driveStack = []; driveLoad("search", "", qInput.value.trim()); } });
})();

loadKnowledge();

// ===== 抜け漏れチェック項目（チーム共有） =====
(function () {
  const ta = document.getElementById("checkItems");
  const saveBtn = document.getElementById("saveCheckBtn");
  const resetBtn = document.getElementById("resetCheckBtn");
  const saved = document.getElementById("checkSaved");
  if (!ta || !saveBtn) return;
  const DEFAULTS = ["課題・ニーズ", "予算", "決裁者・決裁プロセス", "導入時期", "現状・競合（既存の取り組み/比較対象）", "次のステップ（合意）"];

  async function load() {
    try {
      const d = await (await fetch("/api/check-items" + promptQ())).json();
      ta.value = (d.items && d.items.length ? d.items : DEFAULTS).join("\n");
    } catch { ta.value = DEFAULTS.join("\n"); }
  }
  async function save(items) {
    const r = await fetch("/api/check-items" + promptQ(), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items }),
    });
    const d = await r.json();
    if (r.ok && saved) { saved.hidden = false; setTimeout(() => (saved.hidden = true), 1500); }
    if (d.items) ta.value = d.items.join("\n");
  }
  saveBtn.addEventListener("click", () => {
    const items = ta.value.split("\n").map((s) => s.trim()).filter(Boolean);
    save(items);
  });
  if (resetBtn) resetBtn.addEventListener("click", () => save(DEFAULTS));
  load(); PROMPT_RELOAD.push(load);
})();

// ===== 商談履歴の要約プロンプト（チーム共有） =====
(function () {
  const ta = document.getElementById("summaryPrompt");
  const saveBtn = document.getElementById("saveSummaryPromptBtn");
  const clearBtn = document.getElementById("clearSummaryPromptBtn");
  const saved = document.getElementById("summaryPromptSaved");
  if (!ta || !saveBtn) return;
  async function load() {
    try { const d = await (await fetch("/api/summary-prompt")).json(); ta.value = d.prompt || ""; } catch {}
  }
  async function save(val) {
    const r = await fetch("/api/summary-prompt", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: val }),
    });
    if (r.ok && saved) { saved.hidden = false; setTimeout(() => (saved.hidden = true), 1500); }
  }
  saveBtn.addEventListener("click", () => save(ta.value));
  if (clearBtn) clearBtn.addEventListener("click", () => { ta.value = ""; save(""); });
  load();
})();

// ===== カスタム分析プロンプト（チーム共有） =====
(function () {
  const ta = document.getElementById("customPrompt");
  const saveBtn = document.getElementById("saveCustomPromptBtn");
  const clearBtn = document.getElementById("clearCustomPromptBtn");
  const saved = document.getElementById("customPromptSaved");
  if (!ta || !saveBtn) return;
  async function load() {
    try { const d = await (await fetch("/api/custom-prompt" + promptQ())).json(); ta.value = d.prompt || ""; } catch {}
  }
  async function save(val) {
    const r = await fetch("/api/custom-prompt" + promptQ(), {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: val }),
    });
    if (r.ok && saved) { saved.hidden = false; setTimeout(() => (saved.hidden = true), 1500); }
  }
  saveBtn.addEventListener("click", () => save(ta.value));
  if (clearBtn) clearBtn.addEventListener("click", () => { ta.value = ""; save(""); });
  load(); PROMPT_RELOAD.push(load);
})();

// ===== Notion連携 =====
(function () {
  const saveBtn = document.getElementById("saveNotionBtn");
  if (!saveBtn) return;
  const tokenEl = document.getElementById("notionToken");
  const dbEl = document.getElementById("notionDb");
  const statusEl = document.getElementById("notionStatus");
  const savedEl = document.getElementById("notionSaved");
  async function refresh() {
    try {
      const d = await (await fetch("/api/notion/config")).json();
      if (dbEl && d.db) dbEl.value = d.db;
      if (tokenEl && d.hasToken) tokenEl.value = "••••••••••••";
      if (statusEl) statusEl.textContent = d.configured ? "連携済み" : "未設定";
    } catch {}
  }
  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    try {
      const body = { db: (dbEl.value || "").trim() };
      const tv = (tokenEl.value || "").trim();
      if (tv && !tv.includes("•")) body.token = tv;
      const r = await fetch("/api/notion/config", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "保存に失敗");
      if (savedEl) { savedEl.hidden = false; setTimeout(() => (savedEl.hidden = true), 2000); }
      if (statusEl) statusEl.textContent = d.configured ? "連携済み" : "未設定";
      if (tokenEl && d.hasToken) tokenEl.value = "••••••••••••";
    } catch (e) {
      kbNotify("保存に失敗: " + e.message);
    } finally {
      saveBtn.disabled = false;
    }
  });
  refresh();
})();

// ===== スマートリンク（担当者切り替えに追随する共有Zoom URL） =====
let smartLinksRepsCache = null;
async function loadSmartLinksReps() {
  if (smartLinksRepsCache) return smartLinksRepsCache;
  try { smartLinksRepsCache = await (await fetch("/api/smart-links/reps")).json(); } catch { smartLinksRepsCache = []; }
  return smartLinksRepsCache;
}
function escSL(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
async function loadMyZoomLink() {
  const input = document.getElementById("myZoomLink");
  if (!input) return;
  try {
    const d = await (await fetch("/api/my-zoom-link")).json();
    input.value = d.url || "";
  } catch {}
}
async function renderSmartLinkTable() {
  const table = document.getElementById("smartLinkTable");
  if (!table) return;
  table.innerHTML = "<tr><td>読み込み中…</td></tr>";
  let links = [];
  try { links = await (await fetch("/api/smart-links")).json(); } catch {}
  const reps = await loadSmartLinksReps();
  if (!links.length) { table.innerHTML = '<tr><td class="note">まだスマートリンクがありません。上で作成してください。</td></tr>'; return; }
  let html = "<tr><th>名前</th><th>URL</th><th>担当者</th><th></th></tr>";
  for (const l of links) {
    const options = ['<option value="">（未定）</option>']
      .concat(reps.map((r) => `<option value="${escSL(r.email)}" ${r.email === l.current_owner ? "selected" : ""}>${escSL(r.name)}${r.has_zoom_link ? "" : "（リンク未登録）"}</option>`));
    html += `<tr>
      <td>${escSL(l.label || "(名称未設定)")}</td>
      <td><code style="font-size:11px;">${escSL(l.url)}</code> <button class="btn ghost sl-copy" data-url="${escSL(l.url)}" type="button" style="padding:2px 8px;font-size:11px;">コピー</button></td>
      <td><select class="sl-owner" data-slug="${escSL(l.slug)}">${options.join("")}</select></td>
      <td><button class="btn ghost sl-delete" data-slug="${escSL(l.slug)}" type="button">削除</button></td>
    </tr>`;
  }
  table.innerHTML = html;
  table.querySelectorAll(".sl-owner").forEach((sel) => {
    sel.addEventListener("change", async () => {
      try {
        await fetch(`/api/smart-links/${encodeURIComponent(sel.dataset.slug)}/owner`, {
          method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ owner: sel.value || null }),
        });
      } catch (e) { kbNotify("担当者の切り替えに失敗しました: " + e.message); }
    });
  });
  table.querySelectorAll(".sl-copy").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(btn.dataset.url); btn.textContent = "コピーしました"; setTimeout(() => (btn.textContent = "コピー"), 1200); } catch {}
    });
  });
  table.querySelectorAll(".sl-delete").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("このスマートリンクを削除しますか？（すでに送信したメール内のURLは無効になります）")) return;
      try { await fetch(`/api/smart-links/${encodeURIComponent(btn.dataset.slug)}`, { method: "DELETE" }); renderSmartLinkTable(); } catch {}
    });
  });
}
// ※スマートリンクのタブは廃止しました（登録リンクの「商談用にする」に統合）。
// 一覧が必要になったときのために、関数だけ残してあります。
function initSmartLinks() {
  loadMyZoomLink();
  renderSmartLinkTable();
  const saveBtn = document.getElementById("saveMyZoomLinkBtn");
  if (saveBtn && !saveBtn._wired) {
    saveBtn._wired = true;
    saveBtn.addEventListener("click", async () => {
      const input = document.getElementById("myZoomLink");
      const saved = document.getElementById("myZoomLinkSaved");
      saveBtn.disabled = true;
      try {
        await fetch("/api/my-zoom-link", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: input.value.trim() }) });
        if (saved) { saved.hidden = false; setTimeout(() => (saved.hidden = true), 2000); }
        smartLinksRepsCache = null; // 自分のリンク有無の表示を最新化
      } catch (e) { kbNotify("保存に失敗しました: " + e.message); }
      finally { saveBtn.disabled = false; }
    });
  }
  const createBtn = document.getElementById("createSmartLinkBtn");
  if (createBtn && !createBtn._wired) {
    createBtn._wired = true;
    createBtn.addEventListener("click", async () => {
      const labelInput = document.getElementById("newSmartLinkLabel");
      createBtn.disabled = true;
      try {
        const r = await fetch("/api/smart-links", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label: labelInput.value.trim() }) });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "作成に失敗しました");
        labelInput.value = "";
        await renderSmartLinkTable();
        try { await navigator.clipboard.writeText(d.url); createBtn.textContent = "作成＋コピーしました"; } catch { createBtn.textContent = "作成しました"; }
        setTimeout(() => (createBtn.textContent = "スマートリンクを作成"), 2000);
      } catch (e) { kbNotify("作成に失敗しました: " + e.message); }
      finally { createBtn.disabled = false; }
    });
  }
}

// インサイト自動分析：手動で「今すぐ全対象を分析」
(function () {
  const btn = document.getElementById("runAllInsightsBtn");
  const msg = document.getElementById("runAllInsightsMsg");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "開始しています…";
    try {
      const r = await fetch("/api/report/insights/run-all", { method: "POST" });
      const d = await r.json();
      if (msg) {
        msg.hidden = false;
        msg.textContent = d.started ? "分析を開始しました（完了まで数分かかります）" : (d.message || "すでに実行中です");
      }
    } catch (e) {
      if (msg) { msg.hidden = false; msg.textContent = "開始に失敗しました: " + e.message; }
    } finally {
      btn.textContent = orig;
      btn.disabled = false;
      setTimeout(() => { if (msg) msg.hidden = true; }, 6000);
    }
  });
})();

// ===== アカウント設定（表示名・パスワード変更） =====
(function () {
  const email = document.getElementById("accEmail");
  const nameI = document.getElementById("accName");
  if (!email || !nameI) return;
  // 現在の情報を読み込み
  fetch("/api/me").then((r) => r.json()).then((d) => {
    email.value = d.username || "";
    nameI.value = d.name || "";
  }).catch(() => {});

  const saveName = document.getElementById("accSaveName");
  const nameSaved = document.getElementById("accNameSaved");
  if (saveName) saveName.addEventListener("click", async () => {
    saveName.disabled = true;
    try {
      const r = await fetch("/api/me", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: nameI.value }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "保存に失敗しました");
      if (nameSaved) { nameSaved.hidden = false; nameSaved.textContent = "保存しました"; setTimeout(() => (nameSaved.hidden = true), 4000); }
    } catch (e) { kbNotify(e.message); }
    finally { saveName.disabled = false; }
  });

  // 現在のパスワードが分からない人は、ログイン画面の「ログインできない場合」と同じく Google で本人確認してから作り直す
  //   （2026-11-19 田中さん「現在のパスワードが違うから、再発行できるようにしたい」）。確かめるのは今ログインしている本人のメール
  const pwReset = document.getElementById("accPwReset");
  if (pwReset) pwReset.addEventListener("click", async () => {
    let email = "";
    try { const me = await (await fetch("/api/me")).json(); email = me.username || me.email || ""; } catch {}
    if (!email) { const el = document.getElementById("accEmail"); email = el ? (el.value || el.textContent || "").trim() : ""; }
    if (!email) return kbNotify("ログインしているメールアドレスが分かりませんでした。ログインし直してください");
    if (!confirm(`${email} の Google で本人確認をして、新しいパスワードを決めます。よろしいですか？`)) return;
    location.href = "/auth/pwreset/start?email=" + encodeURIComponent(email);
  });
  const savePw = document.getElementById("accSavePw");
  const pwSaved = document.getElementById("accPwSaved");
  if (savePw) savePw.addEventListener("click", async () => {
    const cur = document.getElementById("accPwCur").value;
    const nw = document.getElementById("accPwNew").value;
    const nw2 = document.getElementById("accPwNew2").value;
    if (!nw || nw.length < 8) return kbNotify("新しいパスワードは8文字以上にしてください");
    if (nw !== nw2) return kbNotify("新しいパスワード（確認）が一致しません");
    savePw.disabled = true;
    try {
      const r = await fetch("/api/me", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ current_password: cur, new_password: nw }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "変更に失敗しました");
      document.getElementById("accPwCur").value = ""; document.getElementById("accPwNew").value = ""; document.getElementById("accPwNew2").value = "";
      if (pwSaved) { pwSaved.hidden = false; pwSaved.textContent = "パスワードを変更しました"; setTimeout(() => (pwSaved.hidden = true), 5000); }
    } catch (e) { kbNotify(e.message); }
    finally { savePw.disabled = false; }
  });
})();

// 案件名バックフィル：既存の案件名から会社名だけを取り出して書き直す
(function () {
  const btn = document.getElementById("backfillNamesBtn");
  const msg = document.getElementById("backfillNamesMsg");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    if (!confirm("既存の全案件名を、会社名部分だけに書き直します。\n\nこの操作は元に戻せません。実行しますか？")) return;
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "整理中…";
    try {
      const r = await fetch("/api/deals/backfill-names", { method: "POST" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "実行に失敗しました");
      const sampleLines = (d.sample || []).slice(0, 5).map((s) => `・「${s.before}」→「${s.after}」`).join("\n");
      kbNotify(`完了：${d.total}件中 ${d.updated}件の案件名を書き直しました。\n\n例：\n${sampleLines || "（変更なし）"}`);
      if (msg) { msg.hidden = false; msg.textContent = `${d.updated}件を書き直しました`; setTimeout(() => (msg.hidden = true), 6000); }
    } catch (e) {
      kbNotify("失敗: " + e.message);
    } finally {
      btn.textContent = orig;
      btn.disabled = false;
    }
  });
})();

// ステータス同期修復：deal_status（手動設定）→ deals.status（集計用）の不整合を直す
(function () {
  const btn = document.getElementById("syncStatusBtn");
  const msg = document.getElementById("syncStatusMsg");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    if (!confirm("画面のステータスに合わせて、内部の集計用データを一括更新します。実行しますか？")) return;
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "同期中…";
    try {
      const r = await fetch("/api/deals/sync-status", { method: "POST" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "実行に失敗しました");
      const sampleLines = (d.sample || []).slice(0, 5).map((s) => `・${s.company}: 「${s.before}」→「${s.after}」`).join("\n");
      kbNotify(`完了：${d.total}件中 ${d.updated}件を同期しました。\n\n${sampleLines ? "例：\n" + sampleLines : "（すべて既に一致していました）"}`);
      if (msg) { msg.hidden = false; msg.textContent = `${d.updated}件を同期しました`; setTimeout(() => (msg.hidden = true), 6000); }
    } catch (e) {
      kbNotify("失敗: " + e.message);
    } finally {
      btn.textContent = orig;
      btn.disabled = false;
    }
  });
})();

// ===== 商談から集めた質問と回答 =====
(function () {
  const $q = (id) => document.getElementById(id);
  const escQ = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  async function loadQaBank() {
    const box = $q("qaList");
    if (!box) return;
    box.innerHTML = '<div class="empty-state">読み込み中…</div>';
    try {
      const q = ($q("qaQ") && $q("qaQ").value.trim()) || "";
      const r = await fetch("/api/qa-bank?q=" + encodeURIComponent(q));
      const d = await r.json();
      const items = d.items || [];
      const st = $q("qaStatus");
      if (st) st.textContent = `${items.length}件`;
      box.innerHTML = items.length
        ? items.map((x) => `<div class="qa-row" data-id="${x.id}">
            <div class="qa-row-main">
              <div class="qa-row-q">${escQ(x.question)}</div>
              <div class="qa-row-a">${escQ(x.answer)}</div>
              <div class="qa-row-meta">${escQ(x.topic || "その他")}${x.rep_name ? " ・ " + escQ(x.rep_name) : ""}${x.company ? " ・ " + escQ(x.company) : ""}${x.good ? " ・ 使えた " + x.good : ""}</div>
            </div>
            <div class="qa-row-act">
              <button type="button" class="btn ghost" data-qa-good="${x.id}">使えた</button>
              <button type="button" class="btn ghost" data-qa-del="${x.id}">削除</button>
            </div>
          </div>`).join("")
        : '<div class="empty-state">まだ集まっていません。商談を録音すると自動でたまります。</div>';
    } catch (e) {
      box.innerHTML = '<div class="empty-state">読み込みに失敗しました。</div>';
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const btn = $q("qaSearch");
    if (btn) btn.addEventListener("click", loadQaBank);
    const inp = $q("qaQ");
    if (inp) inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); loadQaBank(); } });
    const imp = $q("qaImport");
    if (imp) imp.addEventListener("click", async () => {
      const note = $q("qaImportNote");
      imp.disabled = true;
      let total = 0, loops = 0;
      try {
        while (loops < 40) {
          loops++;
          if (note) note.textContent = `取り込み中… これまでに${total}件を追加しました`;
          const r = await fetch("/api/qa-bank/import", {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ days: 90, max: 6 }),
          });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(d.error || "取り込みに失敗しました");
          total += d.added || 0;
          if (!d.processed || !d.remaining) {
            if (note) note.textContent = `取り込み完了。${total}件の質問と回答を追加しました。`;
            break;
          }
        }
      } catch (e) {
        if (note) note.textContent = "取り込みに失敗しました：" + e.message;
      } finally {
        imp.disabled = false;
        loadQaBank();
      }
    });

    const box = $q("qaList");
    if (box) box.addEventListener("click", async (e) => {
      const g = e.target.closest("[data-qa-good]");
      if (g) { await fetch("/api/qa-bank/" + g.dataset.qaGood + "/good", { method: "POST" }); loadQaBank(); return; }
      const d = e.target.closest("[data-qa-del]");
      if (d && confirm("この質問と回答を削除しますか？")) {
        await fetch("/api/qa-bank/" + d.dataset.qaDel, { method: "DELETE" });
        loadQaBank();
      }
    });
    if ($q("qaList")) loadQaBank();
  });
})();

// ===== 商談録画のGoogleドライブ移行 =====
(function () {
  const $d = (id) => document.getElementById(id);
  const escD = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let stop = false;

  async function check() {
    const st = $d("dmStatus");
    if (!st) return;
    st.textContent = "確認しています…";
    try {
      const days = ($d("dmDays") && $d("dmDays").value) || 180;
      const r = await fetch("/api/drive/archive-status?days=" + encodeURIComponent(days));
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "確認に失敗しました");
      st.innerHTML =
        `対象 ${d.meetings} 件のうち、<b>${d.savedToDrive} 件</b>がドライブに保存済み。` +
        `<b>${d.notSaved} 件</b>が未保存です。` +
        (d.auto ? "（これからの商談は自動で保存されます）" : "（自動保存は止まっています）");
    } catch (e) {
      st.textContent = "確認に失敗しました：" + e.message;
    }
  }

  async function start() {
    const st = $d("dmStatus"), log = $d("dmLog");
    const btn = $d("dmStart"), stopBtn = $d("dmStop");
    if (!st) return;
    stop = false;
    btn.disabled = true;
    stopBtn.hidden = false;
    log.innerHTML = "";
    let done = 0, loops = 0, offset = 0, noRec = 0, total = 0;
    const days = Number(($d("dmDays") && $d("dmDays").value) || 180);
    try {
      // 1) まずMuxに「ダウンロード用のMP4を作って」と全件ぶん頼む
      let pOffset = 0, asked = 0;
      for (let i = 0; i < 100 && !stop; i++) {
        st.innerHTML = `準備を依頼しています…（${pOffset} 件）`;
        const r = await fetch("/api/drive/migrate", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ days, prepareOnly: true, offset: pOffset, max: 20 }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || "準備の依頼に失敗しました");
        asked += d.asked || 0;
        (d.errors || []).forEach((m) => {
          const p = document.createElement("div");
          p.className = "dm-log-line";
          p.textContent = m;
          log.appendChild(p);
        });
        pOffset += d.processed || 0;
        if (!d.remaining || !d.processed) break;
      }

      // 2) Muxが作り終わるのを待つ（動画の長さによって数分かかります）
      if (asked && !stop) {
        for (let sec = 180; sec > 0 && !stop; sec -= 5) {
          st.innerHTML = `Muxがダウンロード用ファイルを作っています… あと約 ${sec} 秒`;
          await new Promise((r) => setTimeout(r, 5000));
        }
      }

      // 3) ドライブへ保存する
      while (!stop && loops < 800) {
        loops++;
        st.innerHTML = `移行中… <b>${done} 件</b>を保存${total ? `（${offset}/${total} 件を確認）` : ""}`;
        const r = await fetch("/api/drive/migrate", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ days, max: 2, offset }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || "移行に失敗しました");
        done += d.done || 0;
        total = d.total || total;
        noRec += (d.reasons && d.reasons["録画なし"]) || 0;
        // 保存できたぶんは一覧から消えるので位置は進めない。飛ばしたぶんだけ先へ進む。
        offset += Math.max(0, (d.processed || 0) - (d.done || 0));
        let scopeError = false;
        (d.errors || []).forEach((m) => {
          if (/権限がありません/.test(m)) scopeError = true;
          const p = document.createElement("div");
          p.className = "dm-log-line";
          p.textContent = m;
          log.appendChild(p);
        });
        if (scopeError) {
          st.innerHTML =
            'Googleの<b>書き込み権限</b>が足りません。下の「Google連携」カードから連携し直してください' +
            '（同意画面でドライブの項目にチェックを入れてください）。';
          break;
        }
        if (!d.processed || (!d.remaining && !d.done)) {
          st.innerHTML =
            `移行が終わりました。<b>${done} 件</b>を保存しました。` +
            (noRec ? `<br>${noRec} 件は録画が残っていないため保存できませんでした（Recallの保存期限切れ・Muxにも無し）。` : "");
          break;
        }
      }
      if (stop) st.innerHTML = `中止しました。ここまでに <b>${done} 件</b>を保存しています。`;
    } catch (e) {
      st.textContent = "移行に失敗しました：" + e.message;
    } finally {
      btn.disabled = false;
      stopBtn.hidden = true;
    }
  }

  async function probe() {
    const st = $d("dmStatus"), log = $d("dmLog");
    if (!st) return;
    st.textContent = "調べています…";
    log.innerHTML = "";
    try {
      const days = Number(($d("dmDays") && $d("dmDays").value) || 180);
      const r = await fetch("/api/drive/migrate", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ days, probe: true }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "調査に失敗しました");
      st.innerHTML = `未保存 ${d.total} 件のうち、先頭5件を調べました。` +
        (d.hint ? `<br><b>${escD(d.hint)}</b>` : "");
      const head = d.folderOk === false
        ? `<div class="dm-log-line" style="color:#A33C24">保存先のフォルダを作れません：${escD(d.folderErr || "")}<br>` +
          `保存する人：${escD(d.uploader || "（不明）")}</div>`
        : (d.folderOk ? `<div class="dm-log-line">保存先のフォルダは作れます（保存する人：${escD(d.uploader || "")}）</div>` : "");
      log.innerHTML = head + (d.probe || []).map((x) =>
        `<div class="dm-log-line">${x.can ? "保存できます" : "保存できません"}｜${escD(x.date)} ${escD(x.title)}` +
        `｜Recallの録画：${x.recall ? "あり" : "なし"}｜Muxの録画：${x.mux ? "あり" : "なし"}` +
        `${x.error ? "｜" + escD(x.error) : ""}</div>`
      ).join("");
    } catch (e) {
      st.textContent = "調査に失敗しました：" + e.message;
    }
  }

  // 録画の保存先フォルダを、kinbotのデータどおりに作り直す
  async function rebuildFolders() {
    const st = $d("dmStatus"), log = $d("dmLog"), btn = $d("dmRebuild");
    if (!st) return;
    if (!confirm("録画を「担当者 / ◯月 / ◯日」のフォルダへ並べ替え、空になったフォルダをゴミ箱へ送ります。よろしいですか？")) return;
    stop = false;
    btn.disabled = true;
    log.innerHTML = "";
    let moved = 0, already = 0, offset = 0, total = 0, trashed = 0, loops = 0;
    const addLog = (arr) => (arr || []).slice(0, 5).forEach((m) => {
      const p = document.createElement("div");
      p.className = "dm-log-line";
      p.textContent = m;
      log.appendChild(p);
    });
    try {
      // 1) 正しいフォルダへ移動
      while (!stop && loops < 400) {
        loops++;
        st.innerHTML = `並べ替え中… <b>${moved} 件</b>を移動${total ? `（${offset}/${total} 件を確認）` : ""}`;
        const r = await fetch("/api/drive/rebuild", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ phase: "move", offset, budget: 40, days: 730 }),
        });
        const text = await r.text();
        let d = {};
        try { d = JSON.parse(text); } catch { throw new Error("サーバーの応答が途切れました。もう一度押してください。"); }
        if (!r.ok) throw new Error([d.error, d.hint].filter(Boolean).join(" / ") || `並べ替えに失敗しました（HTTP ${r.status}）`);
        moved += d.moved || 0;
        already += d.already || 0;
        total = d.total || total;
        offset += d.processed || 0;
        addLog(d.errors);
        if (!d.processed || !d.remaining) break;
      }

      // 2) 空になったフォルダをゴミ箱へ
      loops = 0;
      let checked = 0, kept = 0, folders = 0;
      while (!stop && loops < 400) {
        loops++;
        st.innerHTML =
          `空フォルダを片付けています… 確認した数 <b>${checked}</b>／` +
          `ゴミ箱へ <b>${trashed}</b>／中身があり残した <b>${kept}</b>` +
          (folders ? `　（担当者フォルダは残り ${folders} 個）` : "");
        const r = await fetch("/api/drive/rebuild", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ phase: "clean", budget: 40 }),
        });
        const text = await r.text();
        let d = {};
        try { d = JSON.parse(text); } catch { throw new Error("サーバーの応答が途切れました。もう一度押してください。"); }
        if (!r.ok) throw new Error([d.error, d.hint].filter(Boolean).join(" / ") || `片付けに失敗しました（HTTP ${r.status}）`);
        trashed += d.trashed || 0;
        checked += d.checked || 0;
        kept += d.kept || 0;
        folders = d.folders || folders;
        addLog(d.errors);
        if (!d.more) break;
      }

      st.innerHTML =
        `作り直しが終わりました。<br>` +
        `録画の移動：<b>${moved} 件</b>${already ? `（${already} 件はすでに正しい場所）` : ""}<br>` +
        `フォルダの確認：<b>${checked} 個</b>　→　ゴミ箱へ <b>${trashed} 個</b>／中身があり残した <b>${kept} 個</b><br>` +
        (folders ? `いま担当者フォルダは <b>${folders} 個</b>です。まだ重複していれば、もう一度押してください。` : "");
    } catch (e) {
      st.textContent = "作り直しに失敗しました：" + e.message;
    } finally {
      btn.disabled = false;
    }
  }

  // 文字起こしが消えて一覧に出なくなった商談を、ドライブの録画から復元する
  async function restoreHidden() {
    const st = $d("dmStatus"), log = $d("dmLog"), btn = $d("dmRestore");
    if (!st) return;
    btn.disabled = true;
    log.innerHTML = "";
    st.textContent = "一覧に出ていない商談を調べています…";
    try {
      const r = await fetch("/api/meetings/hidden?days=180");
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "調査に失敗しました");
      const items = d.items || [];
      const withDrive = items.filter((x) => x.drive);
      log.innerHTML = items.slice(0, 30).map((x) =>
        `<div class="dm-log-line">${escD(x.date)} ${escD(x.title || x.botId)}｜録画：${x.drive ? "ドライブにあり" : "なし"}</div>`
      ).join("");
      if (!withDrive.length) {
        st.innerHTML = `一覧に出ていない商談は <b>${items.length} 件</b>です。うち録画が残っているものはありませんでした。`;
        return;
      }
      if (!confirm(`${withDrive.length} 件を、ドライブの録画から文字起こしし直します。1件あたり数分かかり、文字起こしの費用が発生します。進めますか？`)) {
        st.innerHTML = `${withDrive.length} 件が復元できます。`;
        return;
      }
      let done = 0;
      for (const x of withDrive) {
        st.innerHTML = `復元中… <b>${done}/${withDrive.length}</b> 件（${escD(x.title || x.botId)}）`;
        try {
          const rr = await fetch(`/api/meetings/${encodeURIComponent(x.botId)}/retranscribe`, { method: "POST" });
          const dd = await rr.json().catch(() => ({}));
          if (!rr.ok) throw new Error(dd.error || "失敗");
          done++;
        } catch (e) {
          const p = document.createElement("div");
          p.className = "dm-log-line";
          p.textContent = `${x.title || x.botId}: ${e.message}`;
          log.appendChild(p);
        }
      }
      st.innerHTML = `復元が終わりました。<b>${done} 件</b>の文字起こし・要約・分析をやり直しました。商談履歴を再読み込みしてください。`;
    } catch (e) {
      st.textContent = "復元に失敗しました：" + e.message;
    } finally {
      btn.disabled = false;
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const rs = $d("dmRestore"); if (rs) rs.addEventListener("click", restoreHidden);
    const rb = $d("dmRebuild"); if (rb) rb.addEventListener("click", rebuildFolders);
    const pb = $d("dmProbe"); if (pb) pb.addEventListener("click", probe);
    const c = $d("dmCheck"); if (c) c.addEventListener("click", check);
    const s = $d("dmStart"); if (s) s.addEventListener("click", start);
    const x = $d("dmStop"); if (x) x.addEventListener("click", () => { stop = true; });
  });
})();

// ===== 送信者名（kinbot名義）の設定を読む =====
async function loadChatConfig() {
  const sp = document.getElementById("chatSpace");
  if (!sp) return;
  try {
    const d = await (await fetch("/api/chat-config")).json();
    sp.value = d.spaceId || "";
    sp.disabled = !!d.spaceFromEnv;
    const state = document.getElementById("chatAppState");
    if (state) {
      if (!d.app || !d.app.configured) {
        state.textContent = "いまはWebhookで送っています（送信者は「Webhook Bot」）。下の手順で鍵を設定すると、kinbot名義に切り替わります。";
      } else if (!d.spaceId) {
        state.textContent = `鍵は設定されています（${d.app.account}）。通知先にスペースのURLを入れると、kinbot名義で送れます。`;
      } else {
        state.textContent = `kinbot名義で送れます（${d.app.account}）。`;
      }
    }
  } catch {}
}

// Chatから操作するための受け口URL
(async () => {
  const el = document.getElementById("ccUrl");
  if (!el) return;
  try {
    const d = await (await fetch("/api/chat/command-info")).json();
    el.value = d.endpoint || "";
    if (!d.endpoint) el.placeholder = "公開URL（PUBLIC_URL）が未設定のため使えません";
  } catch { el.placeholder = "確認できませんでした"; }
  // 呼びかけが届いているか、届いていれば受け取れたかを見る
  const logBtn = document.getElementById("ccLog");
  if (logBtn) logBtn.addEventListener("click", async () => {
    const box = document.getElementById("ccLogBox");
    if (!box) return;
    box.textContent = "確認しています…";
    try {
      const d = await (await fetch("/api/chat/command-log")).json();
      const items = d.items || [];
      if (!items.length) {
        box.innerHTML = "まだ1件も届いていません。<b>Google Cloud の設定でURLが入っているか</b>、" +
          "スペースに kinbot を追加しているかをご確認ください。";
        return;
      }
      box.innerHTML = items.slice(0, 8).map((x) => {
        const t = new Date(x.at).toLocaleString("ja-JP", { hour12: false }).slice(5, 16);
        return x.ok
          ? `✅ ${t}　${x.from || "-"}「${x.said || x.type || ""}」`
          : `⚠️ ${t}　${x.from || "-"}「${x.said || x.type || ""}」… ${x.reason || ""}`;
      }).join("<br>");
    } catch (e) { box.textContent = "確認できませんでした：" + e.message; }
  });

  // Chatと同じ質問を、画面から試す
  const askGo = document.getElementById("ccAskGo");
  const askIn = document.getElementById("ccAsk");
  const runAsk = async () => {
    const box = document.getElementById("ccAskBox");
    if (!box || !askIn || !askIn.value.trim()) return;
    box.textContent = "聞いています…";
    try {
      const r = await fetch("/api/chat/ask", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: askIn.value.trim() }),
      });
      const d = await r.json();
      if (d.error) throw new Error(d.error);
      box.innerHTML = String(d.text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>");
    } catch (e) { box.textContent = "失敗：" + e.message; }
  };
  if (askGo) askGo.addEventListener("click", runAsk);
  if (askIn) askIn.addEventListener("keydown", (e) => { if (e.key === "Enter") runAsk(); });

  const btn = document.getElementById("ccCopy");
  if (btn) btn.addEventListener("click", () => {
    if (!el.value) return;
    navigator.clipboard.writeText(el.value).then(() => {
      const st = document.getElementById("ccStatus");
      if (st) { st.textContent = "コピーしました"; setTimeout(() => (st.textContent = ""), 3000); }
    }).catch(() => {});
  });
})();

// ===== Google Chat 通知先（複数） =====
const CT_KINDS = [
  ["onAssign", "アポ割り振り"],
  ["onMail", "メール"],
  ["onDoc", "資料の閲覧"],
  ["onLaunch", "SF立ち上げ"],
  ["onDeploy", "kinbotの更新"],
  ["onNews", "朝のお知らせ"],
  ["onDev", "開発（朝の通知）"],
  ["onIncentive", "インセンティブの到達"],
  ["onResched", "リスケ・キャンセル"],
  ["onDatechg", "日程変更の連絡"],
  ["onApo", "アポ獲得のお知らせ"],
  ["onValid", "有効商談になったお知らせ"],
  ["onDaily", "デイリー目標（朝8時）"],
  ["onCs", "CS連携（回収MTG）"],
  ["onDevReq", "開発依頼（kinbotチャット）"],
  ["onKxRel", "kinXsの開発の報告"],
];

function ctSay(id, t, ms) {
  const e = document.getElementById(id);
  if (!e) return;
  e.textContent = t || "";
  if (ms) setTimeout(() => { if (e.textContent === t) e.textContent = ""; }, ms);
}

const CT_ESC = (v) => String(v == null ? "" : v).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// 決まった時刻に流す（全体共通）。各カードの中に同じものを入れて、
// どのカードからでも切り替えられるようにする。
let CT_TIMERS = [];

function ctChevron() {
  return '<svg class="ct-chev" viewBox="0 0 20 20" width="14" height="14" aria-hidden="true">' +
    '<path d="M6 8l4 4 4-4" fill="none" stroke="#1d9e75" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round"/></svg>';
}

function ctTimersMarkup() {
  return CT_TIMERS.map((t) => `
    <div class="nt-row">
      <label class="ks-check">
        <input type="checkbox" class="nt-t" data-k="${CT_ESC(t.key)}"${t["入り切り"] ? " checked" : ""} />
        <b>${CT_ESC(t["名前"])}</b>
      </label>
      <span class="nt-note">${CT_ESC(t["説明"])}</span>
      ${t["時刻"] ? `<input type="time" class="nt-time" data-k="${CT_ESC(t.key)}" value="${CT_ESC(t["時刻"])}" />` : ""}
    </div>`).join("");
}

// 種類のうちONのものを、たたんだときの見出しに1行でまとめる
function ctKindSummary(t) {
  const on = CT_KINDS.filter(([k]) => t[k]).map(([, label]) => label);
  if (on.length === CT_KINDS.length) return "すべての種類";
  if (!on.length) return "種類：オフ";
  return on.join("・");
}

// 決まった時刻の設定を保存する。同じ設定が複数のカードに出ているので、
// 保存後に画面のほかのコピーも合わせる。
async function ctSaveTimer(patch, note) {
  try {
    const r = await fetch("/api/notices", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!r.ok) throw new Error("保存できませんでした");
    for (const key of Object.keys(patch)) {
      if (key.endsWith("Time")) {
        const k = key.slice(0, -4);
        document.querySelectorAll(`.nt-time[data-k="${k}"]`).forEach((el) => { el.value = patch[key]; });
      } else {
        document.querySelectorAll(`.nt-t[data-k="${key}"]`).forEach((el) => { el.checked = patch[key] !== false; });
      }
    }
    if (note) { note.textContent = "保存しました"; setTimeout(() => { if (note.textContent === "保存しました") note.textContent = ""; }, 2500); }
  } catch (e) { if (note) note.textContent = "失敗: " + e.message; }
}

function ctWireTimers(scope) {
  scope.querySelectorAll(".nt-t").forEach((c) =>
    c.addEventListener("change", () => {
      const note = c.closest(".ct-body")?.querySelector(".ct-note")
        || document.getElementById("ntStatus");
      ctSaveTimer({ [c.dataset.k]: c.checked }, note);
    })
  );
  scope.querySelectorAll(".nt-time").forEach((inp) =>
    inp.addEventListener("change", () => {
      if (!/^\d{1,2}:\d{2}$/.test(inp.value)) return;
      const note = inp.closest(".ct-body")?.querySelector(".ct-note")
        || document.getElementById("ntStatus");
      ctSaveTimer({ [inp.dataset.k + "Time"]: inp.value }, note);
    })
  );
}

async function loadChatTargets() {
  const box = document.getElementById("ctList");
  if (!box) return;
  try {
    // 送り先と、決まった時刻の設定をまとめて取る
    const [dc, dn] = await Promise.all([
      fetch("/api/chat-targets").then((r) => r.json()),
      fetch("/api/notices").then((r) => r.json()).catch(() => ({})),
    ]);
    CT_TIMERS = dn["定期"] || [];
    const list = dc.targets || [];

    // 「決まった時刻に流す」は全体共通。カードの有無に関わらず、1か所（下の共通欄）に出す。
    const ntBox = document.getElementById("ntTimers");
    if (ntBox) { ntBox.innerHTML = ctTimersMarkup(); ctWireTimers(ntBox); }

    // 送り先が無いときは、カード一覧に案内だけ出す（タイマーは上の共通欄にある）
    if (!list.length) {
      box.innerHTML = '<div class="empty-state">まだ通知先がありません。下の欄から追加してください。</div>';
      return;
    }

    box.innerHTML = list.map((t) => `
      <div class="ct-row${t.active ? "" : " ct-off"}" data-id="${t.id}">
        <div class="ct-head">
          <button type="button" class="ct-toggle" aria-label="開く・閉じる">${ctChevron()}</button>
          <input type="checkbox" class="ct-on" title="この送り先を使う" ${t.active ? "checked" : ""} />
          <b class="ct-name">${CT_ESC(t.name)}</b>
          <span class="ct-via">${CT_ESC(t.via)}</span>
          <span class="ct-meta">送信 ${t.sentCount}件</span>
          <span class="ct-sum">${CT_ESC(ctKindSummary(t))}</span>
          <div class="ct-act">
            <button type="button" class="btn ghost ct-test">テスト送信</button>
            <button type="button" class="btn ghost ct-del">削除</button>
          </div>
        </div>
        <div class="ct-body" hidden>
          <div class="ct-group">
            <div class="ct-group-h">この送り先へ流す種類</div>
            <div class="ct-kinds">
              ${CT_KINDS.map(([k, label]) =>
                `<label class="ks-check"><input type="checkbox" class="ct-kind" data-k="${k}" ${t[k] ? "checked" : ""} /> ${label}</label>`).join("")}
            </div>
          </div>
          ${t.lastError ? `<div class="ct-err">前回のエラー：${CT_ESC(t.lastError)}</div>` : ""}
          <div class="ct-note"></div>
        </div>
      </div>`).join("");

    // 種類・入り切りの保存（この送り先だけ）
    const save = async (row, patch) => {
      const note = row.querySelector(".ct-note");
      try {
        const r = await fetch(`/api/chat-targets/${row.dataset.id}`, {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (!r.ok) throw new Error(((await r.json()) || {}).error || "保存できませんでした");
        if (note) { note.textContent = "保存しました"; setTimeout(() => { if (note.textContent === "保存しました") note.textContent = ""; }, 2500); }
      } catch (e) { if (note) note.textContent = "失敗: " + e.message; }
    };

    // カードの開け閉め
    const toggleCard = (row) => {
      const body = row.querySelector(".ct-body");
      if (!body) return;
      const open = body.hidden;
      body.hidden = !open;
      row.classList.toggle("ct-open", open);
    };
    box.querySelectorAll(".ct-head").forEach((head) =>
      head.addEventListener("click", (ev) => {
        // チェックボックスやボタンを押したときは開け閉めしない
        if (ev.target.closest("input, button.ct-test, button.ct-del")) return;
        toggleCard(head.closest(".ct-row"));
      })
    );

    box.querySelectorAll(".ct-on").forEach((c) =>
      c.addEventListener("change", () => {
        const row = c.closest(".ct-row");
        row.classList.toggle("ct-off", !c.checked);
        save(row, { active: c.checked });
      })
    );
    box.querySelectorAll(".ct-kind").forEach((c) =>
      c.addEventListener("change", () => {
        const row = c.closest(".ct-row");
        save(row, { [c.dataset.k]: c.checked });
        const sum = row.querySelector(".ct-sum");
        if (sum) {
          const t = {};
          row.querySelectorAll(".ct-kind").forEach((x) => { t[x.dataset.k] = x.checked; });
          sum.textContent = ctKindSummary(t);
        }
      })
    );
    box.querySelectorAll(".ct-test").forEach((b) =>
      b.addEventListener("click", async () => {
        const row = b.closest(".ct-row");
        const note = row.querySelector(".ct-note");
        if (row.querySelector(".ct-body").hidden) toggleCard(row);
        b.disabled = true;
        if (note) note.textContent = "送信しています…";
        try {
          const r = await fetch(`/api/chat-targets/${row.dataset.id}/test`, { method: "POST" });
          const d = await r.json();
          if (!r.ok) throw new Error(d.error || "送信できませんでした");
          if (note) note.textContent = d.via === "app" ? "kinbot名義で送信しました" : "送信しました";
        } catch (e) { if (note) note.textContent = "失敗: " + e.message; }
        finally { b.disabled = false; }
      })
    );
    box.querySelectorAll(".ct-del").forEach((b) =>
      b.addEventListener("click", async () => {
        const row = b.closest(".ct-row");
        if (!confirm("この通知先を削除します。よろしいですか？")) return;
        await fetch(`/api/chat-targets/${row.dataset.id}`, { method: "DELETE" });
        loadChatTargets();
      })
    );

  } catch (e) {
    box.innerHTML = '<div class="empty-state">読み込めませんでした。</div>';
  }
}

(function ctInit() {
  const add = document.getElementById("ctAdd");
  if (!add) return;
  add.addEventListener("click", async () => {
    ctSay("ctStatus", "追加しています…");
    try {
      const r = await fetch("/api/chat-targets", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: document.getElementById("ctName").value,
          webhookUrl: document.getElementById("ctUrl").value,
          spaceId: document.getElementById("ctSpace").value,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "追加できませんでした");
      document.getElementById("ctName").value = "";
      document.getElementById("ctUrl").value = "";
      document.getElementById("ctSpace").value = "";
      ctSay("ctStatus", "追加しました", 3000);
      loadChatTargets();
    } catch (e) { ctSay("ctStatus", "失敗: " + e.message); }
  });
})();

// ===== 送信者名を kinbot にする設定 =====
(function chatSpaceInit() {
  const save = document.getElementById("chatSpaceSave");
  if (!save) return;
  const say = (m, ms) => {
    const e = document.getElementById("chatSpaceStatus");
    if (!e) return;
    e.textContent = m;
    if (ms) setTimeout(() => { if (e.textContent === m) e.textContent = ""; }, ms);
  };

  save.addEventListener("click", async () => {
    say("保存しています…");
    try {
      const r = await fetch("/api/chat-config", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ spaceId: document.getElementById("chatSpace").value }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "保存できませんでした");
      say("保存しました", 4000);
      loadChatConfig();
    } catch (e) { say("失敗: " + e.message); }
  });

  document.getElementById("chatSpaceTest").addEventListener("click", async () => {
    const sp = document.getElementById("chatSpace").value.trim();
    if (!sp) { say("スペースを入れてください", 4000); return; }
    say("送信しています…");
    try {
      const r = await fetch("/api/chat-config/test", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ spaceId: sp }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "送信できませんでした");
      say(d.via === "app" ? "kinbot名義で送信しました" : "Webhookで送信しました（アプリの設定を確認してください）", 8000);
    } catch (e) { say("失敗: " + e.message); }
  });
})();

// メニューから ?tab=... で直接そのタブを開けるようにする。
// 「設定 → 外部連携 → …」の3段を、1回で飛べるようにするため。
(function openTabFromUrl() {
  const want = new URLSearchParams(location.search).get("tab");
  if (!want) return;
  const go = () => {
    const item = document.querySelector(`.set-menu-item[data-tab="${CSS.escape(want)}"]`);
    if (item) item.click();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", go);
  else setTimeout(go, 0);
})();


// ───────────────────────────────────────────────────────────
// Google Chatへの知らせ（まとめて設定）
// ───────────────────────────────────────────────────────────
async function ntLoad() {
  if (!document.getElementById("ntTimers")) return;
  try {
    const d = await (await fetch("/api/notices")).json();
    if (d.error) throw new Error(d.error);

    // 決まった時刻に流すもの
    document.getElementById("ntTimers").innerHTML =
      (d["定期"] || []).map((t) => `
        <div class="nt-row">
          <label class="ks-check">
            <input type="checkbox" class="nt-t" data-k="${mbEsc(t.key)}"${t["入り切り"] ? " checked" : ""} />
            <b>${mbEsc(t["名前"])}</b>
          </label>
          <span class="nt-note">${mbEsc(t["説明"])}</span>
          ${t["時刻"] ? `<input type="time" class="nt-time" data-k="${mbEsc(t.key)}" value="${mbEsc(t["時刻"])}" />` : ""}
        </div>`).join("");

  } catch (e) {
    const b = document.getElementById("ntTimers");
    if (b) b.innerHTML = `<div class="note">読み込めませんでした：${mbEsc(e.message)}</div>`;
  }
}

async function ntSave() {
  const st = document.getElementById("ntStatus");
  if (st) st.textContent = "保存しています…";
  try {
    const body = {};
    document.querySelectorAll(".nt-k, .nt-t").forEach((el) => { body[el.dataset.k] = el.checked; });
    document.querySelectorAll(".nt-time").forEach((el) => { body[el.dataset.k + "Time"] = el.value; });
    const r = await fetch("/api/notices", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error("保存できませんでした");
    if (st) { st.textContent = "保存しました"; setTimeout(() => (st.textContent = ""), 4000); }
  } catch (e) { if (st) st.textContent = "失敗：" + e.message; }
}

document.addEventListener("click", (ev) => {
  const t = ev.target && ev.target.closest ? ev.target.closest("button") : null;
  if (!t) return;
  if (t.id === "ntSave") { ev.preventDefault(); ntSave(); }

});


// Salesforceを代わりに更新する人
if (document.getElementById("sfProxy")) {
  (async () => {
    try {
      const d = await (await fetch("/api/sf-proxy")).json();
      document.getElementById("sfProxy").value = d.sfProxyUser || "";
      if (document.getElementById("sfNextType")) document.getElementById("sfNextType").value = d.sfNextActionType || "";
    } catch {}
  })();
  document.getElementById("sfProxySave").addEventListener("click", async () => {
    const st = document.getElementById("sfProxySt");
    st.textContent = "保存しています…";
    try {
      const r = await fetch("/api/sf-proxy", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ sfProxyUser: document.getElementById("sfProxy").value.trim() }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "保存できませんでした");
      document.getElementById("sfProxy").value = d.sfProxyUser || "";
      st.textContent = d["案内"] || "保存しました";
      setTimeout(() => (st.textContent = ""), 8000);
    } catch (e) { st.textContent = "失敗：" + e.message; }
  });
  // ネクストアクションの活動種別
  if (document.getElementById("sfNextSave")) {
    document.getElementById("sfNextSave").addEventListener("click", async () => {
      const st = document.getElementById("sfNextSt");
      st.textContent = "保存しています…";
      try {
        const r = await fetch("/api/sf-proxy", {
          method: "PUT", headers: { "content-type": "application/json" },
          body: JSON.stringify({ sfNextActionType: document.getElementById("sfNextType").value.trim() }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "保存できませんでした");
        document.getElementById("sfNextType").value = d.sfNextActionType || "";
        st.textContent = "保存しました";
        setTimeout(() => (st.textContent = ""), 6000);
      } catch (e) { st.textContent = "失敗：" + e.message; }
    });
  }
}

// ===== アポの「期間内 / 期間外」の基準 =====
(function apoWindowSetting() {
  const modeEl = document.getElementById("apoWinMode");
  const daysEl = document.getElementById("apoWinDays");
  const daysRow = document.getElementById("apoWinDaysRow");
  const saveBtn = document.getElementById("apoWinSave");
  const msg = document.getElementById("apoWinMsg");
  const monthWrap = document.getElementById("apoMonthRows");
  const monthAdd = document.getElementById("apoMonthAdd");
  const monthSave = document.getElementById("apoMonthSave");
  const monthMsg = document.getElementById("apoMonthMsg");
  if (!modeEl || !daysEl || !saveBtn) return;
  const syncRow = () => { if (daysRow) daysRow.style.display = modeEl.value === "days" ? "" : "none"; };

  const monthRow = (key, from, to) => {
    const div = document.createElement("div");
    div.className = "apo-month-row";
    div.style.cssText = "display:flex;gap:8px;align-items:center;margin:4px 0;flex-wrap:wrap;";
    div.innerHTML =
      `<input type="month" class="am-key" value="${key || ""}" style="width:130px" /> ：` +
      `<input type="date" class="am-from" value="${from || ""}" /> <span>〜</span> ` +
      `<input type="date" class="am-to" value="${to || ""}" /> ` +
      `<button type="button" class="btn ghost am-del" style="padding:4px 10px">削除</button>`;
    div.querySelector(".am-del").addEventListener("click", () => div.remove());
    return div;
  };

  (async () => {
    try {
      const d = await (await fetch("/api/calls/apo-window")).json();
      modeEl.value = d.mode === "days" ? "days" : "span";
      daysEl.value = d.days != null ? d.days : 14;
      const months = d.months || {};
      const keys = Object.keys(months).sort();
      if (monthWrap) {
        monthWrap.innerHTML = "";
        if (!keys.length) monthWrap.appendChild(monthRow("", "", ""));
        else keys.forEach((k) => monthWrap.appendChild(monthRow(k, months[k].from, months[k].to)));
      }
    } catch {}
    syncRow();
  })();
  modeEl.addEventListener("change", syncRow);
  if (monthAdd && monthWrap) monthAdd.addEventListener("click", () => monthWrap.appendChild(monthRow("", "", "")));

  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    try {
      const r = await fetch("/api/calls/apo-window", {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: modeEl.value, days: parseInt(daysEl.value, 10) || 14 }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "保存できませんでした");
      if (msg) { msg.hidden = false; setTimeout(() => (msg.hidden = true), 4000); }
    } catch (e) { alert("保存できませんでした：" + e.message); }
    finally { saveBtn.disabled = false; }
  });

  if (monthSave && monthWrap) monthSave.addEventListener("click", async () => {
    const months = {};
    monthWrap.querySelectorAll(".apo-month-row").forEach((row) => {
      const key = row.querySelector(".am-key").value;   // "YYYY-MM"
      const from = row.querySelector(".am-from").value;
      const to = row.querySelector(".am-to").value;
      if (/^\d{4}-\d{2}$/.test(key) && from && to) months[key] = { from, to };
    });
    monthSave.disabled = true;
    try {
      const r = await fetch("/api/calls/apo-window", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ months }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "保存できませんでした");
      if (monthMsg) { monthMsg.hidden = false; setTimeout(() => (monthMsg.hidden = true), 4000); }
    } catch (e) { alert("保存できませんでした：" + e.message); }
    finally { monthSave.disabled = false; }
  });
})();

// kinbotが送ったChatメッセージ（アプリ送信）の一覧・削除
(function () {
  const escCs = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  async function loadChatSent() {
    const box = document.getElementById("csList"); if (!box) return;
    box.innerHTML = '<div class="empty-state">読み込み中…</div>';
    try {
      const d = await (await fetch("/api/chat/sent")).json();
      const items = (d.items || []).filter((x) => x.name);
      if (!items.length) { box.innerHTML = '<div class="empty-state">削除できる送信（kinbot名義）はまだありません。</div>'; return; }
      box.innerHTML = items.map((it) => `<div class="cs-row" data-id="${it.id}"><div class="cs-info"><div class="cs-meta">${escCs(it.sent_label || "")}　${escCs(it.target || "")}${it.kind ? "　" + escCs(it.kind) : ""}</div><div class="cs-text">${escCs((it.text || "").slice(0, 140))}</div></div><button class="btn ghost cs-del" data-id="${it.id}">削除</button></div>`).join("");
      box.querySelectorAll(".cs-del").forEach((b) => b.addEventListener("click", async () => {
        if (!confirm("このメッセージをChatから削除します。よろしいですか。")) return;
        b.disabled = true; b.textContent = "削除中…";
        try { const r = await fetch("/api/chat/sent/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: +b.dataset.id }) }); const dd = await r.json(); if (!r.ok) throw new Error(dd.error || "失敗"); loadChatSent(); }
        catch (e) { b.disabled = false; b.textContent = "削除"; alert("削除に失敗: " + e.message); }
      }));
    } catch { box.innerHTML = '<div class="empty-state">読み込めませんでした</div>'; }
  }
  const rb = document.getElementById("csReload");
  if (rb) rb.addEventListener("click", loadChatSent);
})();


// 商談中のAI提案の入/切（チーム共通・管理者だけ）
(async () => {
  const cb = document.getElementById("liveAiOn"), tx = document.getElementById("liveAiTxt");
  if (!cb) return;
  const show = (on) => { cb.checked = on; if (tx) tx.textContent = on ? "動かしています（トークンを使います）" : "止めています"; };
  try {
    const d = await (await fetch("/api/live-ai")).json();
    show(!!d.on);
    if (!d.admin) { cb.disabled = true; if (tx) tx.textContent += "（管理者だけ変更できます）"; }
  } catch {}
  cb.addEventListener("change", async () => {
    const want = cb.checked;
    cb.disabled = true;
    try {
      const r = await fetch("/api/live-ai", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ on: want }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "変えられませんでした");
      show(!!j.on);
    } catch (e) { alert(e.message); show(!want); }
    finally { cb.disabled = false; }
  });
})();

// 拡張機能（kinbot-ext）の新しい版と、このChromeに入っている版（2026-11-11）
(async function () {
  const el = document.getElementById("extVer"); if (!el) return;
  try { const d = await (await fetch("/api/ext/version")).json(); const have = document.documentElement.dataset.kbExtVer || (document.documentElement.dataset.kxMwExt ? "1.3.2 以前" : "");
    el.textContent = `新しい版：${d.version || "?"}${have ? `／このChromeに入っている版：${have}` : "／このChromeには入っていないか、古い版です"}`;
    setIntegState("kinbotext", have ? `入っている ${have}` : "まだ入っていない", !!have); } catch {}
})();

// メールワイズの読み取り状況（2026-11-11）
async function loadMwStatus() {
  const box = document.getElementById("mwStatus"); if (!box) return;
  try { const d = await (await fetch("/api/kinxs/mailwise/status?rematch=1")).json(); if (d.error) throw new Error(d.error);
    const t = (v) => v ? new Date(v).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
    let dg = null; try { dg = JSON.parse(document.documentElement.dataset.kbMwDiag || "null"); } catch {}
    const diagHtml = dg ? `<div style="background:#F4F8F6;border-radius:10px;padding:8px 10px;margin-bottom:8px">拡張機能の様子：最後に動いた <b>${t(dg.at)}</b>／メールアプリ <b>${dg.apps}</b>個／直近2日の行 <b>${dg.rows}</b>件（まだ読んでいない ${dg.newRows}件・読んだ ${dg.read}件）／kinbot に送った <b>${dg.sent}</b>件${dg.err ? `<br><span style="color:#B4441F">${escapeHtml(dg.err)}</span>` : ""}</div>`
      : (document.documentElement.dataset.kbExtVer ? '<div style="background:#FFF6F2;border-radius:10px;padding:8px 10px;margin-bottom:8px;color:#A2480C">拡張機能はまだ一度もメールワイズを読んでいません。メールワイズのタブを開き直してください（開いてから15秒後に読みます）。</div>' : (document.documentElement.dataset.kxMwExt ? '<div style="background:#FFF6F2;border-radius:10px;padding:8px 10px;margin-bottom:8px;color:#A2480C">このページは、古い拡張機能のまま開かれています。拡張機能を入れ直したあとは、<b>この画面を開き直して（F5）</b>ください。前の拡張機能（「kincall」など）が残っていれば、拡張機能の画面で削除してください。</div>'
        : '<div style="background:#FFF6F2;border-radius:10px;padding:8px 10px;margin-bottom:8px;color:#A2480C">この画面から kinbot-ext が見えません。拡張機能を入れた・入れ直したあとは、<b>この画面を開き直して（F5）</b>ください。拡張機能の画面で kinbot-ext が「オン」になっているかも見てください。</div>'));
    setIntegState("mailwise", d.last ? `最後 ${t(d.last)}` : "まだ届いていない", !!d.last);
    box.innerHTML = diagHtml + `<div style="display:flex;gap:18px;flex-wrap:wrap;margin-bottom:8px"><span>最後に受け取った：<b>${t(d.last)}</b></span><span>この24時間：<b>${d.day}</b>通（会社に結びついた ${d.matched}通）</span><span>これまで：${d.total}通</span></div>` +
      (d.recent && d.recent.length ? `<table class="integ-tbl" style="width:100%;border-collapse:collapse;font-size:12.5px"><tr style="text-align:left;color:#6A7A72"><th>受け取り</th><th>メールアプリ</th><th>件名</th><th>会社</th><th>持ち主</th></tr>${d.recent.map((r) => `<tr style="border-top:1px solid #EEF3F0"><td>${t(r.at)}</td><td>${escapeHtml(r.space || "")}</td><td>${escapeHtml(r.subject || "")}</td><td>${r.account_name ? escapeHtml(r.account_name) : '<span style="color:#A2480C">結びつかず</span>'}</td><td>${escapeHtml(String(r.owner || "").split("@")[0])}</td></tr>`).join("")}</table>`
        : '<div style="color:#A2480C">まだ1通も届いていません。メールワイズのタブを開いて（ログインしたまま）、1分ほど待ってから「読み直す」を押してください。</div>');
  } catch (e) { box.textContent = "読めませんでした：" + e.message; }
}
(function () {
  const r = document.getElementById("mwStReload"); if (r) r.addEventListener("click", loadMwStatus);
  const b = document.getElementById("mwRunTasks"); if (b) b.addEventListener("click", async () => { b.disabled = true; b.textContent = "作っています…";
    try { const d = await (await fetch("/api/kinxs/auto-tasks/run", { method: "POST" })).json(); if (d.error) throw new Error(d.error); const made = (d.results || []).reduce((a, x) => a + (x.made || 0), 0); const read = (d.results || []).reduce((a, x) => a + (x.read || 0), 0); alert(`読んだもの：${read}件／作ったタスク：${made}件`); }
    catch (e) { alert(e.message); } b.disabled = false; b.textContent = "今すぐタスクを作る"; });
  document.querySelectorAll('[data-tab="ext"]').forEach((x) => x.addEventListener("click", () => { showExtGrid(); setTimeout(loadMwStatus, 50); }));
  if (location.hash === "#ext") setTimeout(loadMwStatus, 300);
})();

// ===== 拡張機能タブ：カードの一覧 ⇄ 各カードの中身（外部連携と同じ作り）（2026-11-14 田中さん）=====
// MiiTel・Bales・メールワイズは拡張機能で動くので、外部連携からここへ移した。
function showExtGrid() {
  const grid = document.getElementById("extGrid"), detail = document.getElementById("extDetail");
  if (grid) grid.hidden = false;
  if (detail) detail.hidden = true;
  document.querySelectorAll(".ext-inner").forEach((p) => (p.hidden = true));
  loadMcConfig();
}
function showExtDetail(k) {
  const grid = document.getElementById("extGrid"), detail = document.getElementById("extDetail");
  if (grid) grid.hidden = true;
  if (detail) detail.hidden = false;
  document.querySelectorAll(".ext-inner").forEach((p) => (p.hidden = p.dataset.ext !== k));
  if (k === "miitel" || k === "bales") loadMcConfig();
  if (k === "mailwise") loadMwStatus();
}
(function () {
  document.querySelectorAll("#extGrid .integ-card").forEach((c) => c.addEventListener("click", () => showExtDetail(c.dataset.ext)));
  const back = document.getElementById("extBack"); if (back) back.addEventListener("click", showExtGrid);
})();

// ===== 管理者：kinbot のアカウントをまとめて作る（2026-11-14 田中さん）=====
(function () {
  const box = document.getElementById("mbAcct"); if (!box) return;
  fetch("/api/me").then((r) => r.json()).then((me) => {
    if (me && (me.admin || /^kinya\.tanaka@/i.test(String(me.username || me.email || "")))) box.hidden = false;
  }).catch(() => {});
  const go = document.getElementById("mbAcctGo");
  go.addEventListener("click", async () => {
    const res = document.getElementById("mbAcctRes");
    const pw = document.getElementById("mbAcctPw").value;
    // 「名前 メール」の行を読む。メールは @ を含む語、残りを名前にする
    const accounts = document.getElementById("mbAcctList").value.split(/\n+/).map((l) => l.trim()).filter(Boolean).map((l) => {
      const parts = l.split(/[\s　,，]+/).filter(Boolean);
      const email = parts.find((x) => x.includes("@")) || "";
      return { email, name: parts.filter((x) => x !== email).join(" ") };
    }).filter((a) => a.email);
    if (!accounts.length) { res.textContent = "「名前 メールアドレス」を1行に1人ずつ入れてください。"; return; }
    if (String(pw).length < 8) { res.textContent = "パスワードは8文字以上にしてください。"; return; }
    if (!confirm(`${accounts.length}人のアカウントを作ります。よろしいですか？\n${accounts.map((a) => `${a.name} ${a.email}`).join("\n")}`)) return;
    go.disabled = true; res.textContent = "作っています…";
    try {
      const r = await fetch("/api/admin/accounts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ accounts, password: pw }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || r.status);
      res.innerHTML = d.results.map((x) => `${mbEsc(x.name || "")} ${mbEsc(x.email)}：${x.ok ? "<b>作りました</b>" : `<span style="color:#A2480C">${mbEsc(x.error)}</span>`}`).join("<br>");
      document.getElementById("mbAcctPw").value = "";
    } catch (e) { res.textContent = "作れませんでした：" + e.message; }
    finally { go.disabled = false; }
  });
})();

// DOC / MOCHICA のボタン
(function () {
  const box = document.getElementById("promptBiz"); if (!box) return;
  const paint = () => {
    box.querySelectorAll("[data-pbiz]").forEach((b) => { const on = b.dataset.pbiz === PROMPT_BIZ; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on ? "true" : "false"); });
    const note = document.getElementById("promptBizNote");
    if (note) note.textContent = PROMPT_BIZ === "mochica" ? "いま MOCHICA 用を直しています。SHOBO の要約・御礼メールに使われます（DOC には使われません）。" : "いま DOC 用を直しています。kinbot（DOC）の商談に使われます。";
  };
  box.querySelectorAll("[data-pbiz]").forEach((b) => b.addEventListener("click", () => {
    if (PROMPT_BIZ === b.dataset.pbiz) return;
    PROMPT_BIZ = b.dataset.pbiz; try { if (!/app=mochica/.test(location.search)) localStorage.setItem("kbPromptBiz", PROMPT_BIZ); } catch {}
    paint(); PROMPT_RELOAD.forEach((f) => { try { f(); } catch {} }); loadThanks(); loadThanksPrompt();
  }));
  paint();
})();

// ===== Claude のスキルで kinbot につなぐ（2026-11-18）=====
//   その人専用の合言葉が入った zip をダウンロードする。いまの合言葉の有効・期限を出し、無効にもできる
(function () {
  const dl = document.getElementById("skillDl"); if (!dl) return;
  const off = document.getElementById("skillOff"), st = document.getElementById("skillSt"), host = document.getElementById("skillHost");
  if (host) host.textContent = location.host;
  const fmt = (t) => { if (!t) return ""; const d = new Date(t); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; };
  const load = async () => {
    try { const d = await (await fetch("/api/me/claude-skill")).json(); off.hidden = !d.active; st.textContent = d.active ? `いまの合言葉：${fmt(d.createdAt)} に作成・期限なし` : "まだ作っていません"; } catch { st.textContent = ""; }
  };
  dl.addEventListener("click", async () => {
    dl.disabled = true; st.textContent = "作っています…";
    try {
      const r = await fetch("/api/me/claude-skill/zip", { method: "POST" });
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `作れませんでした（${r.status}）`); }
      const blob = await r.blob(); const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "kinbot-skill.zip"; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      await load(); st.textContent = "ダウンロードしました。Claude の設定 →「機能」→「スキル」でアップロードしてください。" ;
    } catch (e) { st.textContent = e.message; }
    dl.disabled = false;
  });
  off.addEventListener("click", async () => {
    if (!confirm("いまのスキルの合言葉を無効にします。Claude に入れたスキルは使えなくなります。よいですか？")) return;
    try { await fetch("/api/me/claude-skill", { method: "DELETE" }); await load(); st.textContent = "無効にしました"; } catch (e) { st.textContent = e.message; }
  });
  load();
})();

// ===== Claude チャットで読む（読み取り専用スキル）（2026-12-09 田中さん）=====
(function () {
  const dl = document.getElementById("crSkillDl"); if (!dl) return;
  const off = document.getElementById("crSkillOff"), st = document.getElementById("crSkillSt"), ub = document.getElementById("crSkillUrl"), ut = document.getElementById("crSkillUrlT");
  const fmt = (t) => { if (!t) return ""; const d = new Date(t); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
  const load = async () => { try { const d = await (await fetch("/api/me/claude-chat-read")).json(); off.hidden = !d.active; if (ub.hidden) st.textContent = d.active ? `いまの鍵：${fmt(d.createdAt)} に作成${d.lastUsed ? `・最後に読んだのは ${fmt(d.lastUsed)}` : "・まだ読まれていません"}` : "まだ作っていません"; } catch {} };
  dl.addEventListener("click", async () => {
    if (!off.hidden && !confirm("作り直すと、前に入れたスキルの URL は使えなくなります。よいですか？")) return;
    dl.disabled = true; st.textContent = "作っています…";
    try {
      const r = await fetch("/api/me/claude-chat-read/zip", { method: "POST" });
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || "作れませんでした"); }
      const url = decodeURIComponent(r.headers.get("x-read-url") || "");
      const b = await r.blob(); const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = "kinbot-read-skill.zip"; document.body.appendChild(a); a.click(); a.remove();
      if (url) { ut.textContent = url; ub.hidden = false; }
      st.textContent = "ダウンロードしました。Claude の 設定 → 機能 → スキル でアップロードしてください"; off.hidden = false;
    } catch (e) { st.textContent = e.message; }
    dl.disabled = false;
  });
  document.getElementById("crSkillCopy").addEventListener("click", async (ev) => { try { await navigator.clipboard.writeText(ut.textContent); ev.target.textContent = "コピーしました"; setTimeout(() => { ev.target.textContent = "コピー"; }, 1500); } catch {} });
  off.addEventListener("click", async () => {
    if (!confirm("Claude チャットで読むスキルの URL を無効にします。よいですか？")) return;
    try { await fetch("/api/me/claude-chat-read", { method: "DELETE" }); ub.hidden = true; await load(); st.textContent = "無効にしました"; } catch (e) { st.textContent = e.message; }
  });
  load();
})();

// ===== Claude Code でつなぐ（2026-12-08 田中さん「Claudeコードからスキル設定できるようにして」）=====
//   1回だけ使えるコマンド（期限なし）を作って見せる。実行するとパソコンの ~/.claude/skills/kinbot にスキルが入る
(function () {
  const mk = document.getElementById("ccSkillMake"); if (!mk) return;
  const off = document.getElementById("ccSkillOff"), st = document.getElementById("ccSkillSt"), box = document.getElementById("ccSkillCmds");
  const fmt = (t) => { if (!t) return ""; const d = new Date(t); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; };
  const load = async () => { try { const d = await (await fetch("/api/me/claude-code-skill")).json(); off.hidden = !d.active; if (!box.hidden) return; st.textContent = (d.active ? `いまの合言葉：${fmt(d.createdAt)} に作成・期限なし` : "まだ入れていません") + (d.pendingAt ? `（まだ使っていないコマンドがあります：${fmt(d.pendingAt)} に作成）` : ""); } catch {} };
  mk.addEventListener("click", async () => {
    mk.disabled = true; st.textContent = "作っています…";
    try {
      const r = await fetch("/api/me/claude-code-skill/code", { method: "POST" }); const d = await r.json(); if (!r.ok) throw new Error(d.error || "作れませんでした");
      document.getElementById("ccSkillMac").textContent = d.mac; document.getElementById("ccSkillWin").textContent = d.win;
      box.hidden = false; st.textContent = "1回だけ使えます（期限なし）。作り直すと、前のコマンドは使えなくなります";
    } catch (e) { st.textContent = e.message; }
    mk.disabled = false;
  });
  box.querySelectorAll("[data-cc-copy]").forEach((b) => b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(document.getElementById(b.dataset.ccCopy).textContent); b.textContent = "コピーしました"; setTimeout(() => { b.textContent = "コピー"; }, 1500); } catch { b.textContent = "コピーできません"; }
  }));
  off.addEventListener("click", async () => {
    if (!confirm("Claude Code に入れたスキルの合言葉を無効にします。よいですか？")) return;
    try { await fetch("/api/me/claude-code-skill", { method: "DELETE" }); box.hidden = true; await load(); st.textContent = "無効にしました"; } catch (e) { st.textContent = e.message; }
  });
  load();
})();

// ===== Gemini でつなぐ（2026-11-18）=====
//   その人専用の合言葉付きの URL（kinbot・kincall・kinXs）を作ってコピーできるようにする。URL は作ったときだけ見せる（あとから見直せない）
(function () {
  const mk = document.getElementById("gemMake"); if (!mk) return;
  const off = document.getElementById("gemOff"), st = document.getElementById("gemSt"), box = document.getElementById("gemUrls");
  const fmt = (t) => { if (!t) return ""; const d = new Date(t); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; };
  const load = async () => { try { const d = await (await fetch("/api/me/gemini-link")).json(); off.hidden = !d.active; if (!box.hidden) return; st.textContent = d.active ? `いまの URL：${fmt(d.createdAt)} に作成・${fmt(d.expiresAt)} まで有効` : "まだ作っていません"; } catch {} };
  mk.addEventListener("click", async () => {
    if (!off.hidden && !confirm("作り直すと、いま Gemini に入れている URL は使えなくなります。作り直しますか？")) return;
    mk.disabled = true; st.textContent = "作っています…";
    try {
      const r = await fetch("/api/me/gemini-link", { method: "POST" }); const d = await r.json(); if (!r.ok) throw new Error(d.error || "作れませんでした");
      const rows = [["kinbot", "商談・議事録・Salesforce"], ["kincall", "架電・アポ・リスト"], ["kinxs", "導入企業・更新・やること"]];
      box.innerHTML = rows.map(([k, l]) => `<div class="cc-conn"><div class="cc-conn-h"><b>${k === "kinxs" ? "kinXs" : k}</b><span>${l}</span></div><pre class="apidoc-code"><code>${d.urls[k]}</code></pre><button class="btn" type="button" data-gem-copy="${k}">URLをコピー</button></div>`).join("");
      box.hidden = false;
      box.querySelectorAll("[data-gem-copy]").forEach((b) => b.addEventListener("click", async () => { try { await navigator.clipboard.writeText(d.urls[b.dataset.gemCopy]); b.textContent = "コピーしました"; } catch { b.textContent = "コピーできませんでした"; } setTimeout(() => (b.textContent = "URLをコピー"), 1500); }));
      off.hidden = false; st.textContent = "作りました。この URL はこの画面を閉じると見られません。いま Gemini に貼ってください。";
    } catch (e) { st.textContent = e.message; }
    mk.disabled = false;
  });
  off.addEventListener("click", async () => {
    if (!confirm("Gemini 用の URL を無効にします。Gemini に入れたカスタムアプリは使えなくなります。よいですか？")) return;
    try { await fetch("/api/me/gemini-link", { method: "DELETE" }); box.hidden = true; box.innerHTML = ""; await load(); st.textContent = "無効にしました"; } catch (e) { st.textContent = e.message; }
  });
  load();
})();

// ===== Musu でつなぐ（2026-12-21 田中さん「外部連携に musu を追加して。MCP リンクとベアラーキーを作って」）=====
//   URL（合言葉なし）3つと、その人専用のベアラーキー1つを出す。キーは作ったときだけ見せる（あとから見直せない）
(function () {
  const mk = document.getElementById("musuMake"); if (!mk) return;
  const off = document.getElementById("musuOff"), st = document.getElementById("musuSt"), box = document.getElementById("musuOut");
  const fmt = (t) => { if (!t) return ""; const d = new Date(t); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; };
  const esc = (t) => String(t || "").replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
  const load = async () => {
    try { const d = await (await fetch("/api/me/musu-link")).json(); off.hidden = !d.active; if (typeof setIntegState === "function") setIntegState("musu", d.active ? "接続済み" : "未設定", !!d.active); if (!box.hidden) return; st.textContent = d.active ? `いまのキー：${fmt(d.createdAt)} に作成・${fmt(d.expiresAt)} まで` : ""; } catch {}
  };
  const copyBtn = (k, label) => `<button class="btn" type="button" data-musu-copy="${k}">${label}</button>`;
  mk.addEventListener("click", async () => {
    if (!off.hidden && !confirm("作り直すと、いま Musu に入れているキーは使えなくなります。作り直しますか？")) return;
    mk.disabled = true; st.textContent = "作っています…";
    try {
      const r = await fetch("/api/me/musu-link", { method: "POST" }); const d = await r.json(); if (!r.ok) throw new Error(d.error || "作れませんでした");
      const vals = { key: d.key, kinbot: d.urls.kinbot, kincall: d.urls.kincall, kinxs: d.urls.kinxs };
      const rows = [["kinbot", "商談・議事録・Salesforce"], ["kincall", "架電・アポ・リスト"], ["kinxs", "導入企業・更新・やること"]];
      box.innerHTML = `<div class="cc-conn"><div class="cc-conn-h"><b>ベアラーキー</b><span>3つとも同じキー（Authorization: Bearer キー）</span></div><pre class="apidoc-code"><code>${esc(d.key)}</code></pre>${copyBtn("key", "キーをコピー")}</div>`
        + rows.map(([k, l]) => `<div class="cc-conn"><div class="cc-conn-h"><b>${k === "kinxs" ? "kinXs" : k}</b><span>${l}</span></div><pre class="apidoc-code"><code>${esc(vals[k])}</code></pre>${copyBtn(k, "URLをコピー")}</div>`).join("");
      box.hidden = false;
      box.querySelectorAll("[data-musu-copy]").forEach((b) => b.addEventListener("click", async () => { try { await navigator.clipboard.writeText(vals[b.dataset.musuCopy]); b.textContent = "コピーしました"; } catch { b.textContent = "コピーできませんでした"; } }));
      off.hidden = false; st.textContent = "作りました。キーはこの画面を閉じると見られません。いま Musu に入れてください。";
      if (typeof setIntegState === "function") setIntegState("musu", "接続済み", true);
    } catch (e) { st.textContent = e.message; }
    mk.disabled = false;
  });
  off.addEventListener("click", async () => {
    if (!confirm("Musu 用のキーを無効にします。Musu に入れた kinbot・kincall・kinXs は使えなくなります。よいですか？")) return;
    try { await fetch("/api/me/musu-link", { method: "DELETE" }); box.hidden = true; box.innerHTML = ""; await load(); st.textContent = "無効にしました"; } catch (e) { st.textContent = e.message; }
  });
  load();
})();

// ===== Gemini と GitHub でつなぐ（2026-11-18）=====
//   みんな：スキル（SKILL.md）をダウンロードして Gemini に入れる。管理者：リポジトリ・GitHub の合言葉・書き出す人・GitHub アカウントの登録
async function gbLoad() {
  const $ = (id) => document.getElementById(id);
  let d = {}; try { d = await (await fetch("/api/gemini-bridge")).json(); } catch { return; }
  const fmt = (t) => { if (!t) return "まだ"; const x = new Date(t); return `${x.getMonth() + 1}/${x.getDate()} ${String(x.getHours()).padStart(2, "0")}:${String(x.getMinutes()).padStart(2, "0")}`; };
  if ($("gbRepoName")) $("gbRepoName").textContent = d.repo || "（管理者がまだ設定していません）";
  if ($("gbState")) $("gbState").textContent = d.lastExportAt ? `書き出し：${fmt(d.lastExportAt)}${d.lastExportError ? `（一部エラー：${d.lastExportError}）` : ""}${d.enabled ? "" : "・いまは止めています"}` : "まだ書き出していません";
  // ドライブのファイルへのリンク（見られない人が押すと「アクセス権が必要」になる。そのときは管理者に頼む）
  const esc = (t) => String(t || "").replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
  if ($("gbFiles")) $("gbFiles").innerHTML = (d.driveFolder ? `<a href="${esc(d.driveFolder)}" target="_blank" rel="noopener">フォルダを開く</a>` : "") + (d.driveFiles || []).filter((f) => f.link).map((f) => `<a href="${esc(f.link)}" target="_blank" rel="noopener">${esc(f.name)}</a>`).join("");
  const ready = d.enabled && (d.driveFolder || (d.repo && d.hasToken));
  setIntegState("gemini", ready ? "接続済み" : "未設定", !!ready);
  const adm = $("gbAdmin"); if (!adm) return; adm.hidden = !d.canEdit; if (!d.canEdit) return;
  $("gbRepo").value = d.repo || ""; $("gbOwner").value = d.owner || ""; $("gbOn").checked = !!d.enabled;
  $("gbToken").placeholder = d.hasToken ? "設定済み（変えるときだけ入れる）" : "github_pat_…";
  $("gbMap").value = Object.entries(d.map || {}).map(([k, v]) => `${k} ${v}`).join("\n");
  $("gbDrive").checked = d.drive !== false; $("gbReaders").value = (d.driveReaders || []).join("\n");
  $("gbLog").innerHTML = (d.issueLog || []).length ? "最近の issue：<br>" + d.issueLog.map((x) => `#${x.n} ${fmt(x.at)} ${x.who} ${x.ok ? "できた" : "できなかった"}（${String(x.msg || "").replace(/[<>&]/g, "")}）`).join("<br>") : (d.lastIssueError ? `issue を読めませんでした：${String(d.lastIssueError).replace(/[<>&]/g, "")}` : "");
  if (adm._wired) return; adm._wired = true;
  const msg = (t) => { $("gbMsg").textContent = t; };
  $("gbSave").addEventListener("click", async () => {
    const map = {}; for (const line of $("gbMap").value.split(/\n/)) { const [k, v] = line.trim().split(/[\s,，]+/); if (k && v) map[k] = v; }
    const body = { repo: $("gbRepo").value, owner: $("gbOwner").value, enabled: $("gbOn").checked, map, drive: $("gbDrive").checked, driveReaders: $("gbReaders").value }; if ($("gbToken").value.trim()) body.token = $("gbToken").value.trim();
    msg("保存しています…");
    try { const r = await fetch("/api/gemini-bridge", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); $("gbToken").value = ""; msg("保存しました"); gbLoad(); } catch (e) { msg(`保存できませんでした：${e.message}`); }
  });
  $("gbTest").addEventListener("click", async () => {
    msg("確かめています…");
    try { const r = await fetch("/api/gemini-bridge/test", { method: "POST" }); const j = await r.json(); if (!r.ok) throw new Error(j.error); msg(`つながりました（${j.private ? "非公開" : "公開！非公開にしてください"}・書き込み${j.perms && j.perms.push ? "できる" : "できない？"}）`); } catch (e) { msg(`つながりません：${e.message}`); }
  });
  $("gbExport").addEventListener("click", async () => {
    msg("書き出しています（1〜2分）…"); $("gbExport").disabled = true;
    try { const r = await fetch("/api/gemini-bridge/export", { method: "POST" }); const j = await r.json(); if (!j.ok) throw new Error(j.reason || j.error); msg(`書き出しました（${j.files}ファイル${j.drive ? "・ドライブにも置きました" : ""}${j.errors && j.errors.length ? `・うまくいかなかったもの：${j.errors.join(" ／ ")}` : ""}）`); gbLoad(); } catch (e) { msg(`書き出せませんでした：${e.message}`); }
    $("gbExport").disabled = false;
  });
}

// ===== みんなで使うコネクタの合言葉を、画面を開いたときにサーバーから入れる（2026-11-18）=====
//   前は合言葉を画面のファイルにそのまま書いていて、GitHub（公開だった）からも見えていた。ファイルには書かず、ログインした人にだけサーバーから渡す
(async function () {
  const els = document.querySelectorAll("[data-share-path], [data-share-token]"); if (!els.length) return;
  let d = {}; try { d = await (await fetch("/api/connector-share")).json(); } catch {}
  els.forEach((el) => {
    // みんな用の合言葉が無いときは、合言葉なしの URL を出す（Claude.ai などは、つなぐときに kinbot のログインが出て、その人の権限でつながる）
    if (!d.token) { el.textContent = el.hasAttribute("data-share-token") ? "（いまは使えません。管理者に聞いてください）" : `${location.origin}${el.dataset.sharePath}`; return; }
    el.textContent = el.hasAttribute("data-share-token") ? d.token : `${location.origin}${el.dataset.sharePath}?token=${d.token}`;
  });
})();

// ===== パスワードの欄に「見る」ボタン（2026-11-19 田中さん「kinbotの設定でパスワードは見れるようにしたい」）=====
//   入れている途中の文字を目のボタンで見られるようにする。保存してあるパスワードは暗号のような形（元に戻せない形）で
//   しまってあるので、あとから見ることはできない（忘れたときは「ログインできない場合」から作り直す）。
//   あとから出てくる欄にも付くように、画面の変化を見て付ける。もともと「表示」ボタンがある欄（ccToken）には付けない
(function () {
  const EYE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.6A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-3 3.7M6.6 6.6C3.9 8.4 2.5 12 2.5 12S6 18.5 12 18.5c1.6 0 3-.4 4.2-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
  const wire = (inp) => {
    if (inp._kbEye || inp.id === "ccToken" || inp.dataset.noeye != null) return;
    inp._kbEye = true;
    // 横に並んだ欄（flex）の中でも幅が変わらないように、欄の伸び方を外側に引きつぐ
    const pcs = getComputedStyle(inp.parentNode); const inFlex = /flex|grid/.test(pcs.display);
    const wrap = document.createElement("span");
    wrap.style.cssText = `position:relative;display:block;min-width:0;${inFlex ? `flex:${getComputedStyle(inp).flex || "1 1 auto"}` : "width:100%"}`;
    inp.parentNode.insertBefore(wrap, inp); wrap.appendChild(inp);
    inp.style.paddingRight = "38px"; inp.style.boxSizing = "border-box"; if (!inp.style.width) inp.style.width = "100%";
    const b = document.createElement("button");
    b.type = "button"; b.className = "kb-eye"; b.title = "入れた文字を見る"; b.setAttribute("aria-label", "入れた文字を見る"); b.innerHTML = EYE;
    b.style.cssText = "position:absolute;right:6px;top:50%;transform:translateY(-50%);width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:#1d9e75;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0";
    b.addEventListener("click", () => {
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      b.innerHTML = show ? EYE_OFF : EYE; b.title = show ? "隠す" : "入れた文字を見る"; b.setAttribute("aria-label", b.title);
    });
    wrap.appendChild(b);
  };
  const scan = () => document.querySelectorAll('input[type="password"]').forEach(wire);
  scan();
  new MutationObserver(() => scan()).observe(document.body, { childList: true, subtree: true });
})();

// ===== ユーザーフォローの要約の指示（チーム共有・2026-12-01） =====
(function () {
  const ta = document.getElementById("csPrompt");
  const saveBtn = document.getElementById("saveCsPromptBtn");
  const resetBtn = document.getElementById("resetCsPromptBtn");
  const saved = document.getElementById("csPromptSaved");
  if (!ta || !saveBtn) return;
  async function load() { try { const d = await (await fetch("/api/summary-prompt-cs")).json(); ta.value = d.prompt || ""; } catch {} }
  async function save(val) {
    const r = await fetch("/api/summary-prompt-cs", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: val }) });
    if (r.ok) { const d = await r.json().catch(() => ({})); if (d.prompt) ta.value = d.prompt; if (saved) { saved.hidden = false; setTimeout(() => (saved.hidden = true), 1500); } }
  }
  saveBtn.addEventListener("click", () => save(ta.value));
  if (resetBtn) resetBtn.addEventListener("click", () => save(""));
  load();
})();
