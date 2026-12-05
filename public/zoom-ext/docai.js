// DOC の AI（次面談話）の管理画面：候補者のチャットを読んで kinXs に送る（2026-11-18 田中さん）
//   ・ふだん：「回答レビュー」を開いたら、その中身を自動で送る
//   ・右下の「kinXs に全部取り込む」：Bales のときのように、会社を自動で切りかえ、チャットを1件ずつ選んで回答レビューを読み、全部送る
//   管理画面は Streamlit で作られていて API が無く、読み込み直すとログインし直しになる。なので、ページを読み込み直さずに、
//   人と同じように「企業を選択」→ 表のチェック → 回答レビュー の順に画面を操作する。消す・変えるボタンは押さない
(function () {
  if (window.top !== window || window.__kbDocAi) return; window.__kbDocAi = true;
  const C = { deep: "#0d5b47", main: "#1d9e75", light: "#e8f5ef", line: "#5DCAA5" };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (t) => String(t || "").replace(/ /g, " ").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  const ICO_OK = `<svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><rect x="1" y="1" width="18" height="18" rx="6" fill="${C.main}"/><path d="M5.5 10.2l3 3 6-6.4" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const ICO_NG = `<svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><rect x="1" y="1" width="18" height="18" rx="6" fill="#d9822b"/><rect x="9" y="5" width="2" height="7" rx="1" fill="#fff"/><circle cx="10" cy="14.6" r="1.2" fill="#fff"/></svg>`;
  const ICO_GO = `<svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><rect x="1" y="1" width="18" height="18" rx="6" fill="${C.main}"/><path d="M6 6.5h8M6 10h8M6 13.5h5" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/></svg>`;

  // ===== kinbot とのやりとり（拡張機能の裏側から送る。kinbot のログインのクッキーを使う）=====
  const kb = (path, method = "GET", body) => new Promise((resolve) => {
    try { chrome.runtime.sendMessage({ type: "kb-docai-api", path, method, body }, (r) => resolve(chrome.runtime.lastError || !r ? { ok: false, error: "拡張機能を読み込み直してください" } : r)); }
    catch { resolve({ ok: false, error: "拡張機能を読み込み直してください" }); }
  });

  // ===== 右下のお知らせ =====
  function toast(text, ok) {
    let el = document.getElementById("kbDocAiToast");
    if (!el) { el = document.createElement("div"); el.id = "kbDocAiToast"; el.style.cssText = `position:fixed;right:18px;bottom:64px;z-index:2147483000;display:flex;align-items:center;gap:8px;max-width:360px;background:#fff;border:1.5px solid ${C.line};border-radius:14px;padding:9px 14px;font:600 12.5px/1.5 system-ui,sans-serif;color:${C.deep};box-shadow:0 6px 20px rgba(13,91,71,.16);transition:opacity .4s`; (document.body || document.documentElement).appendChild(el); }
    el.style.borderColor = ok ? C.line : "#e7b37a"; el.style.color = ok ? C.deep : "#7a4310";
    el.innerHTML = `${ok ? ICO_OK : ICO_NG}<span>${text}</span>`; el.style.opacity = "1";
    clearTimeout(el._t); el._t = setTimeout(() => { el.style.opacity = "0"; }, ok ? 4000 : 9000);
  }

  // ===== 画面を読む =====
  // 折りたたみが閉じていると innerText は空になるので、文の塊（Markdown の箱）ごとに textContent で読む
  const BLK = '[data-testid="stMarkdownContainer"], [data-testid="stText"], [data-testid="stCode"], [data-testid="stChatMessage"]';
  function blockText(root) {
    const out = [];
    root.querySelectorAll(BLK).forEach((b) => {
      if (b.parentElement && b.parentElement.closest(BLK)) return;
      const lis = b.querySelectorAll("li");
      if (lis.length) lis.forEach((li) => out.push(`・${norm(li.textContent)}`)); else out.push(norm(b.textContent));
    });
    return out.filter(Boolean);
  }
  function selectBoxOf(word) { return [...document.querySelectorAll('[data-testid="stSelectbox"]')].find((x) => (x.textContent || "").includes(word)); }
  function companyNow() {
    const sel = selectBoxOf("企業を選択");
    // いまの Streamlit の選択欄は、文字を打てる欄（input role=combobox）に選んだ値が入っている（2026-11-18 画面の作りを見て直した）
    const inp = sel && sel.querySelector('input[role="combobox"], input');
    const v = sel && sel.querySelector('[data-baseweb="select"]');
    const t = inp && inp.value ? norm(inp.value) : v ? norm(v.textContent) : "";
    const m = t.match(/[a-z0-9_-]{3,}/i);
    return m ? m[0].toLowerCase() : (new URLSearchParams(location.search).get("company") || "").toLowerCase();
  }
  // いま見えているタブの中身（Streamlit のタブは、見えていない方も画面の中に残っている）
  const PANELS = '[data-testid="stTabPanel"], [role="tabpanel"]';
  function activePanel() { return [...document.querySelectorAll(PANELS)].find((p) => !p.hidden && p.offsetParent !== null && (p.textContent || "").includes("回答レビュー")) || null; }
  function reviewLabel(root) { const t = (root || document.body).textContent || ""; return ((t.match(/セッション\s*[:：]\s*([0-9a-f]{6,}[0-9a-f-]*)/i) || [])[1] || "").toLowerCase(); }
  function readReview(root) {
    root = root || document.body;
    const label = reviewLabel(root); if (!label) return null;
    let profile = { title: "", lines: [] }; const qa = [];
    for (const ex of root.querySelectorAll('[data-testid="stExpander"]')) {
      const sum = ex.querySelector("summary") || ex;
      const title = norm((sum.querySelector('[data-testid="stMarkdownContainer"]') || sum).textContent);
      const body = ex.querySelector('[data-testid="stExpanderDetails"]') || ex;
      const lines = blockText(body).filter((l) => l !== title);
      // 題の前にアイコンの文字（絵文字や「chat」など）が付くので、「質問1:」は題のどこにあっても拾う（2026-11-18 質問が0件だった）
      const qm = title.match(/質問\s*\d+\s*[:：]\s*([\s\S]*)$/);
      // 中身：文の塊に加えて、書きかえ用の欄（textarea）に入っている答えも読む
      const tas = [...body.querySelectorAll("textarea")].map((x) => norm(x.value)).filter(Boolean);
      if (/プロフィール/.test(title)) profile = { title, lines };
      else if (qm) qa.push({ q: norm(qm[1]).replace(/[.…]+$/, ""), a: "" });   // 答えは入れない（田中さん「一旦いらない」）
    }
    const all = root.innerText || root.textContent || ""; const i = all.indexOf("回答レビュー");
    return { company: companyNow(), sessionId: "", sessionLabel: label, profile, qa, raw: i >= 0 ? all.slice(i, i + 30000) : all.slice(0, 30000), url: location.href.split("#")[0] };
  }
  async function send(d) {
    if (!d || (!d.qa.length && !d.profile.lines.length)) return { ok: false, error: "中身が読めませんでした" };
    if (!d.company) return { ok: false, error: "どの企業か分かりませんでした" };
    return kb("/api/kinxs/docai/capture", "POST", d);
  }

  // ===== ふだん：回答レビューを開いたら送る =====
  const sent = new Set(); let timer = null; let crawling = false;
  // ===== ユーザー管理の「ユーザー一覧」（2026-11-25 田中さん「AI の管理者のログイン情報は、管理画面のユーザー管理にメールアドレスと企業IDで出ている」）=====
  //   ユーザー管理を開いたら、一覧のメールアドレス・担当企業（企業ID）・権限・作成日を読んで kinXs に送る。パスワードは管理画面にも出ないので読まない
  const usersSent = new Set();
  async function passiveUsers() {
    if (!/user_management/.test(location.pathname) && !/ユーザー一覧/.test(document.body.innerText || "")) return;
    const t = String(document.body.innerText || ""); const i = t.indexOf("ユーザー一覧"); if (i < 0) return;
    const lines = t.slice(i).split("\n").map((x) => x.trim()).filter(Boolean);
    const rows = []; let cur = null;
    for (const ln of lines.slice(1)) {
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ln)) { if (cur) rows.push(cur); cur = { email: ln.toLowerCase(), cells: [] }; continue; }
      if (cur && cur.cells.length < 4) cur.cells.push(ln);
    }
    if (cur) rows.push(cur);
    const users = rows.map((r) => ({ email: r.email, company: r.cells[0] || "", role: r.cells[1] || "", created: (r.cells.find((c) => /^\d{4}[-/]\d{1,2}/.test(c)) || "").slice(0, 19) }))
      .filter((u) => u.company && u.company.length <= 60).slice(0, 2000);
    if (!users.length) return;
    const sig = JSON.stringify(users); if (usersSent.has(sig)) return; usersSent.add(sig);
    const r = await kb("/api/kinxs/docai/users", "POST", { users });
    if (r.ok) toast(`kinXs に AI のユーザー ${users.length} 人を保存しました`, true); else usersSent.delete(sig);
  }
  async function passive() {
    passiveUsers().catch(() => {});
    if (crawling) return;
    const body = document.body ? document.body.innerText || "" : "";
    if (!/回答レビュー/.test(body) || !/セッション\s*[:：]/.test(body)) return;
    const d = readReview(activePanel() || document.body); if (!d) return;
    const sig = JSON.stringify([d.company, d.sessionLabel, d.qa.map((x) => x.q + x.a.length), d.profile.lines.length]);
    if (sent.has(sig)) return; sent.add(sig);
    const r = await send(d);
    if (r.ok) toast(`kinXs に保存しました（${r.company}・質問 ${r.questions} 件）`, true);
    else { toast(`kinbot：保存できませんでした。${r.error || ""}`, false); sent.delete(sig); }
  }

  // ===== 自動で回る =====
  // 画面の書きかえが落ち着くまで待つ（Streamlit は押すたびに作り直す）
  function quiet(ms = 1200, max = 20000) {
    return new Promise((resolve) => {
      let t = null; const t0 = Date.now();
      const done = () => { ob.disconnect(); clearTimeout(t); clearInterval(iv); resolve(); };
      const arm = () => { clearTimeout(t); t = setTimeout(() => { if (running()) arm(); else done(); }, ms); };
      const ob = new MutationObserver(arm); ob.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
      const iv = setInterval(() => { if (Date.now() - t0 > max) done(); }, 500);
      arm();
    });
  }
  // 「動いています」の印が出ている間は待つ
  const running = () => { const w = document.querySelector('[data-testid="stStatusWidget"]'); return !!(w && /Running|実行中|Stop/i.test(w.textContent || "")); };
  // 人がクリックしたのと同じ並びで、押す・離すを送る
  function press(el, x, y) {
    if (!el) return false;
    const r = el.getBoundingClientRect(); const cx = x !== undefined ? x : r.left + r.width / 2; const cy = y !== undefined ? y : r.top + r.height / 2;
    const o = { bubbles: true, cancelable: true, composed: true, clientX: cx, clientY: cy, button: 0, buttons: 1, pointerId: 1, pointerType: "mouse", isPrimary: true, view: window };
    el.dispatchEvent(new PointerEvent("pointerdown", o)); el.dispatchEvent(new MouseEvent("mousedown", o));
    el.dispatchEvent(new PointerEvent("pointerup", { ...o, buttons: 0 })); el.dispatchEvent(new MouseEvent("mouseup", { ...o, buttons: 0 })); el.dispatchEvent(new MouseEvent("click", { ...o, buttons: 0 }));
    return true;
  }
  // タブは data-testid="stTab"（role="tab" ではなかった）
  const tabBtn = (word) => [...document.querySelectorAll('[data-testid="stTab"], button[role="tab"]')].find((b) => (b.textContent || "").includes(word));
  async function openTab(word) {
    for (let k = 0; k < 3; k++) {
      const b = tabBtn(word); if (!b) return false;
      const sel = () => (tabBtn(word) || b).getAttribute("aria-selected") === "true";
      if (sel()) return true;
      // タブは DIV（role=tab）。押す・離す・クリックを送り、だめなら中の文字のところでも押す
      press(b); await sleep(300); if (sel()) { await sleep(300); return true; }
      try { b.click(); } catch {} const inner = b.querySelector("p, span, div"); if (inner) press(inner);
      await sleep(500); if (sel()) return true;
    }
    return false;
  }
  // 右の画面の題（「株式会社〇〇 チャット管理」）から、いま右に出ている会社の名前を読む
  function mainTitle() { const h = [...document.querySelectorAll("h1, h2")].map((e) => norm(e.textContent)).find((t) => /チャット管理$/.test(t)); return h ? h.replace(/\s*チャット管理$/, "").replace(/^[^\p{L}\p{N}]+/u, "") : ""; }
  //   旧字・異体字は新字にそろえる（2026-12-06 kinXs の「中外鑛業」と管理画面の「中外鉱業」が合わずにとばされていた）
  const KYUJI = { 鑛: "鉱", 﨑: "崎", 嵜: "崎", 髙: "高", 邊: "辺", 邉: "辺", 齋: "斎", 齊: "斉", 澤: "沢", 濱: "浜", 廣: "広", 國: "国", 櫻: "桜", 眞: "真", 德: "徳", 惠: "恵", 榮: "栄", 會: "会", 學: "学", 實: "実", 藝: "芸", 龍: "竜", 瀨: "瀬", 冨: "富", 槇: "槙", 塚: "塚" };
  const nameKey = (t) => String(t || "").normalize("NFKC").replace(/[鑛﨑嵜髙邊邉齋齊澤濱廣國櫻眞德惠榮會學實藝龍瀨冨槇]/g, (ch) => KYUJI[ch] || ch).replace(/株式会社|（株）|\(株\)|有限会社|合同会社|一般社団法人|社会福祉法人|医療法人|[\s　・．.]/g, "").toLowerCase();
  // 会社の名前（kinXs）と右の題が合っているか。名前が無いときは、前の会社の題から変わったかで見る
  let prevTitle = "";
  //   会社は URL の企業ID で開いているので、名前が合わなくても（kinXs と管理画面で呼び名がちがう：サンヨー／サンヨーグループ など）、
  //   前の会社の画面のままでなければ、その会社とみなす（2026-12-06 田中さん「飛ばされてしまうのはどうして？」）
  function titleOk(c, prev) {
    const t = nameKey(mainTitle()); if (!t) return false;
    const n = nameKey(c.name);
    if (n && n.length >= 2 && (t.includes(n) || n.includes(t))) return true;
    return !prev || t !== nameKey(prev);
  }
  // 左のメニューの「チャット管理」へ（ページは読み込み直さない）。force のときは、いま開いていても開き直す
  async function goChatPage(force) {
    if (!force && tabBtn("チャットセッション")) return true;
    const links = [...document.querySelectorAll('a[href], [data-testid="stSidebarNavLink"]')];
    const a = links.find((x) => /chat_curator/.test(x.getAttribute("href") || "") || /チャット管理/.test(x.textContent || ""));
    if (!a) return false;
    // 会社を切りかえたあとは、いったん別のページを開いてから「チャット管理」を開き直す（田中さん「別のタブ押してチャット管理おした方がいいかも」）。
    //   同じページのままだと、右の画面が前の会社のまま残ることがあったため。別のページは、見るだけのダッシュボード（なければヘルプ）
    if (force) {
      const other = links.find((x) => x !== a && /ダッシュボード/.test(x.textContent || "")) || links.find((x) => x !== a && /ヘルプ|サービス案内/.test(x.textContent || ""));
      if (other) { other.click(); await sleep(600); await quiet(1500); }
    }
    a.click(); await sleep(600); await quiet(1500); return !!tabBtn("チャットセッション");
  }
  // 「企業を選択」を切りかえる：開く → 名前を打って絞る → 選ぶ
  // どの場面で URL・右の題・左の会社が変わったかを残す（2026-11-18：2社目で前の会社にもどる原因を見るため）
  const trace = []; const tr = (step) => { if (trace.length < 400) trace.push({ t: Math.round(performance.now()), step, url: location.search.slice(0, 120), title: mainTitle().slice(0, 30), side: companyNow() }); };
  // チャット管理の「更新」ボタン。会社を切りかえたあと、表の中身（前の会社の一覧）が残っていて、
  //   行を押すと前の会社のチャットが選ばれていた（2026-11-18 足あと：2社目の行0を押すと、右が1社目にもどる）。押して一覧を作り直してもらう
  async function clickRefresh() {
    const b = [...document.querySelectorAll('[data-testid="stButton"] button, button')].find((x) => /更新/.test(x.textContent || "") && x.offsetParent !== null && !x.closest("#kbDocAiBox"));
    if (!b) return false; press(b); await sleep(500); await quiet(1500); tr("更新を押した"); return true;
  }
  let lastSel = { typed: "", seen: [] };
  // 管理画面は、アドレス（URL）の ?company= と ?session_id= を見て右の画面を作っている。行を選ぶとその会社・チャットが URL に入り、
  //   左で会社を切りかえても URL の方が勝って、右が前の会社のままになっていた（2026-11-18 診断：回答レビューのチャットがずっと同じだった）。
  //   読み込み直さずに URL だけを書きかえておくと、次に画面が動いたときに Streamlit がそれを読む
  // 2026-11-18 田中さん：URL の書きかえはやめる（手でやるときは書きかえない）。別のページを開いてチャット管理にもどると、URL もきれいになる
  function setUrlCompany() {}
  async function selectCompany(co) {
    setUrlCompany(co);
    if (companyNow() === co) return true;
    const box = selectBoxOf("企業を選択"); if (!box) return false;
    const inp = box.querySelector('input[role="combobox"], input');
    const ctl = box.querySelector('[role="group"]') || inp;
    press(ctl); if (inp) { press(inp); inp.focus(); } await sleep(400);
    // 名前を打って候補を絞る（会社が多いと、見えている候補しか画面に無いため）。
    //   ふつうに打ったのと同じ動きになる insertText を先に使い、だめなら値を直接入れる（2026-11-18：一部の会社しか選べなかった）
    if (inp) {
      inp.select && inp.select();
      let typed = false; try { typed = document.execCommand("insertText", false, co); } catch {}
      if (!typed || inp.value !== co) { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; set.call(inp, co); inp.dispatchEvent(new Event("input", { bubbles: true })); }
      await sleep(800);
    }
    const optsNow = () => [...document.querySelectorAll('[role="option"], [data-baseweb="menu"] li, [role="listbox"] li')];
    const find = () => { const os = optsNow(); return os.find((o) => norm(o.textContent).toLowerCase() === co) || os.find((o) => norm(o.textContent).toLowerCase().includes(co)); };
    let hit = find();
    // まだ見つからなければ、候補の一覧を下へ送りながら探す（一覧は見えている分しか画面に無い）
    if (!hit) {
      const lb = document.querySelector('[role="listbox"]'); const sc = lb && ([lb, ...lb.querySelectorAll("div")].find((e) => e.scrollHeight > e.clientHeight + 10) || lb);
      for (let k = 0; sc && k < 60 && !hit; k++) { const before = sc.scrollTop; sc.scrollTop += Math.max(100, sc.clientHeight - 40); sc.dispatchEvent(new Event("scroll", { bubbles: true })); await sleep(150); hit = find(); if (sc.scrollTop === before) break; }
    }
    lastSel = { typed: inp ? inp.value : "", seen: optsNow().slice(0, 8).map((o) => norm(o.textContent).slice(0, 30)) };
    if (!hit) { if (inp) inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); if (inp) inp.blur(); await sleep(300); return false; }
    press(hit); hit.click && hit.click();
    await sleep(800); await quiet(1500);
    return companyNow() === co;
  }
  // チャットの一覧の表（キャンバスで描かれている）。行の高さ・見出しの高さは Streamlit の決まり（35px）
  const ROW = 35, HEAD = 35;
  function grid() {
    // 画面に見えている表を使う（ほかのタブにも表があり、見えていない表を選ぶと押せない・2026-11-18）
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 50 && r.height > 50; };
    const all = [...document.querySelectorAll('[data-testid="stDataFrame"], [data-testid="stDataEditor"]')].filter(vis);
    const g = all.find((x) => { const p = x.closest(PANELS); return p && (p.textContent || "").includes("セッションが見つかりました"); }) || all[0];
    if (!g) return null;
    const sc = g.querySelector(".dvn-scroller") || g.querySelector('[class*="scroller"]');
    const cvs = [...g.querySelectorAll("canvas")]; const cv = g.querySelector('[data-testid="data-grid-canvas"]') || cvs[0];
    // 見出しの高さ：見出し用のキャンバス（2つめ・高さ36くらい）があればその高さ
    const hc = cvs.find((c) => c !== cv && c.getBoundingClientRect().height > 20 && c.getBoundingClientRect().height < 60);
    return { g, sc, cv, head: hc ? hc.getBoundingClientRect().height : HEAD };
  }
  // 表の文字は、目に見えない読み上げ用の表（glide-cell-列-行）にも入っている。1列目がセッションID（頭だけ）
  const rowId = (i) => { const c = document.querySelector(`[data-testid="glide-cell-1-${i}"]`); return c ? norm(c.textContent).replace(/[.…]+$/, "").toLowerCase() : ""; };
  //   行のメッセージ数（表の「メッセージ」の列）。読み上げ用の表の見出しから列を探し、無ければ 3列目（ID・日付の次）（2026-12-06）
  const rowMsgs = (i) => {
    let col = 3;
    const hs = [...document.querySelectorAll('[data-testid^="glide-column-header"], [role="columnheader"]')];
    const h = hs.find((e) => /メッセージ/.test(e.textContent || "")); if (h) { const m = /(\d+)$/.exec(h.getAttribute("data-testid") || "") || /(\d+)/.exec(h.getAttribute("aria-colindex") || ""); if (m) col = Number(m[1]) - (h.hasAttribute("aria-colindex") ? 1 : 0); }
    const c = document.querySelector(`[data-testid="glide-cell-${col}-${i}"]`); const v = c ? norm(c.textContent) : "";
    return /^\d{1,4}$/.test(v) ? Number(v) : 0;
  };
  const totalRows = () => { const m = (document.body.innerText || "").match(/(\d+)\s*件のセッションが見つかりました/) || (document.body.textContent || "").match(/(\d+)\s*件のセッションが見つかりました/); return m ? Number(m[1]) : 0; };
  // 表の i 行目のチェック（左端）を押す。見えていなければ表を動かしてから押す
  async function toggleRow(i, how) {
    const G = grid(); if (!G || !G.cv) return false;
    if (G.sc) { const want = Math.max(0, (i - 3) * ROW); if (Math.abs(G.sc.scrollTop - want) > ROW * 2 || G.sc.scrollTop > i * ROW) { G.sc.scrollTop = want; G.sc.dispatchEvent(new Event("scroll", { bubbles: true })); await sleep(350); } }
    if (how === "peek") return true;
    //   表が窓の外（下）にあると、その場所の要素が取れずに押せない（2026-12-06 リモートデスクトップの小さい窓で「チャットの表が見つかりません」になっていた）
    { const rr = G.g.getBoundingClientRect(); if (rr.top < 0 || rr.top + G.head + ROW * 2 > window.innerHeight) { G.g.scrollIntoView({ block: "start" }); window.scrollBy(0, -60); await sleep(400); } }
    const base = (G.sc || G.cv).getBoundingClientRect(); const top = G.sc ? G.sc.scrollTop : 0;
    const x = base.left + 16; const y = base.top + G.head + i * ROW - top + ROW / 2;
    if (y > base.bottom - 4) return false;
    // 表は、上にかぶさっている「動かす枠」（.dvn-scroller）で押されたことを受け取る
    if (y > window.innerHeight - 2) return false;
    const el = how === "scroller" ? (G.sc || G.cv) : (document.elementFromPoint(x, y) || G.sc || G.cv);
    return press(el, x, y);
  }
  // 1件読む：行を押す → 回答レビューが変わるのを待つ → 読む → 送る → 行をもう一度押して外す
  let how = "point";
  async function readRow(i, prevLabel, co, msgs) {
    await openTab("チャットセッション");
    // 行を押すと管理画面は URL を読み直すので、押す前に URL の会社をいまの会社にそろえておく（前の会社のチャットの ID が残っていると、前の会社にもどる）
    if (co) setUrlCompany(co);
    tr(`行${i}を押す前`);
    if (!(await toggleRow(i, how))) return { skip: true };
    await sleep(400); await quiet(1200);
    tr(`行${i}を押したあと`);
    let label = reviewLabel(document.body);
    // 押した行のセッションID（表の文字）と、回答レビューのセッションが合えば成功（前と同じチャットでも）
    const want = rowId(i).slice(0, 8); const okRow = () => !!label && (want ? label.slice(0, 8) === want : label !== prevLabel);
    if (!okRow()) {
      // 押し方を変えてもう一度（キャンバスへ直接）
      if (how === "point") { how = "scroller"; await toggleRow(i, how); await sleep(400); await quiet(1200); label = reviewLabel(document.body); if (!okRow()) how = "point"; }
      if (!okRow()) return { fail: true };
    }
    const tabOk = await openTab("回答レビュー"); await sleep(300); tr(`回答レビュー${tabOk ? "を開いた" : "が開けない"}`);
    // AI の答えは、いまは要らない（2026-11-18 田中さん「AIの答えは一旦いらない」）。質問の題だけなら折りたたみを開かずに読めるので速い
    const d = readReview(activePanel() || document.body);
    const r = d ? await send({ ...d, msgs: msgs || 0 }) : { ok: false, error: "読めませんでした" };
    await openTab("チャットセッション");
    await toggleRow(i, how); await sleep(300); await quiet(1000);
    return { label, r };
  }
  // 画面の作りを kinbot に送る（直すため。候補者の文は送らない）
  async function diag(why) {
    const G = grid();
    const outline = (el, depth = 0) => { if (!el || depth > 7) return ""; const tid = el.getAttribute && el.getAttribute("data-testid"); const role = el.getAttribute && el.getAttribute("role"); const cls = String(el.className && el.className.baseVal !== undefined ? el.className.baseVal : el.className || "").split(/\s+/).filter((c) => /dvn|gdg|scroller|glide|st/.test(c)).slice(0, 3).join("."); const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
      return `${"  ".repeat(depth)}<${el.tagName.toLowerCase()}${tid ? ` tid=${tid}` : ""}${role ? ` role=${role}` : ""}${cls ? ` .${cls}` : ""} ${Math.round(r.width)}x${Math.round(r.height)}${el.scrollHeight > el.clientHeight + 5 ? ` scroll=${el.scrollTop}/${el.scrollHeight}` : ""}>\n${[...el.children].slice(0, 12).map((c) => outline(c, depth + 1)).join("")}`; };
    const testids = [...new Set([...document.querySelectorAll("[data-testid]")].map((e) => e.getAttribute("data-testid")))];
    const tabs = [...document.querySelectorAll('[data-testid="stTab"], button[role="tab"]')].map((b) => `${norm(b.textContent)}:${b.getAttribute("aria-selected")}`);
    const sb = selectBoxOf("企業を選択");
    await kb("/api/kinxs/docai/diag", "POST", { why, ver: (() => { try { return chrome.runtime.getManifest().version; } catch { return ""; } })(), href: location.pathname, company: companyNow(), rows: totalRows(), how, cells: [0, 1, 2, 3].map(rowId), label: reviewLabel(document.body), head: G ? G.head : 0, tabAttrs: [...document.querySelectorAll('[data-testid="stTab"]')].slice(0, 6).map((b) => `${b.tagName}:${b.getAttribute("role")}:${b.getAttribute("aria-selected")}`), testids, tabs, grid: G ? outline(G.g) : "（表が見つからない）", select: sb ? outline(sb) : "（企業を選択が見つからない）", options: [...document.querySelectorAll('[role="option"]')].slice(0, 5).map((o) => norm(o.textContent).slice(0, 30)) });
  }

  // ===== 右下のボタンと窓 =====
  const btn = document.createElement("button"); btn.type = "button"; btn.id = "kbDocAiBtn";
  btn.style.cssText = `position:fixed;right:18px;bottom:18px;z-index:2147483000;display:flex;align-items:center;gap:6px;border:1.5px solid ${C.line};background:#fff;color:${C.deep};font:700 12.5px system-ui,sans-serif;border-radius:999px;padding:8px 14px;box-shadow:0 4px 14px rgba(13,91,71,.15);cursor:pointer`;
  btn.innerHTML = `${ICO_GO}<span>kinXs に全部取り込む</span>`;
  const box = document.createElement("div"); box.id = "kbDocAiBox"; box.hidden = true;
  box.style.cssText = `position:fixed;right:18px;bottom:64px;z-index:2147483000;width:340px;background:#fff;border:1.5px solid ${C.line};border-radius:14px;box-shadow:0 8px 28px rgba(13,91,71,.18);padding:14px;font:13px/1.6 system-ui,sans-serif;color:#1f2d29`;
  const mount = () => { if (!document.body) return setTimeout(mount, 300); document.body.appendChild(btn); document.body.appendChild(box); };
  mount();
  let stop = false;
  const show = (html) => { box.innerHTML = `<div style="display:flex;align-items:center;gap:6px;margin-bottom:6px"><b style="color:${C.deep}">kinXs に取り込む</b><button type="button" data-x style="margin-left:auto;border:0;background:none;font-size:16px;color:#5b6b66;cursor:pointer">×</button></div>${html}`; box.querySelector("[data-x]").onclick = () => { box.hidden = true; }; };
  const bar = (p) => `<div style="height:7px;background:${C.light};border-radius:4px;overflow:hidden;margin:8px 0"><i style="display:block;height:7px;width:${Math.round(p * 100)}%;background:${C.main}"></i></div>`;
  btn.onclick = async () => {
    if (!box.hidden && !crawling) { box.hidden = true; return; }
    box.hidden = false; if (crawling) return;
    show(`<div style="color:#5b6b66">会社の一覧を kinbot から読んでいます…</div>`);
    const r = await kb("/api/kinxs/docai/companies");
    if (!r.ok) { show(`<div style="color:#7a4310">${r.error || "読めませんでした"}</div>`); return; }
    const cos = r.companies || []; const cur = companyNow(); const fresh = cos.filter((c) => !c.known.length).length;
    // 会社は「まだ1件も読んでいない会社 → 前に読んだのが古い会社」の順（kinbot が並べて返す）。何社読むかを決めて、上から読む
    const L = (t) => `<label style="display:flex;gap:6px;align-items:flex-start;font-size:12.5px;margin-top:4px">${t}</label>`;
    show(`<div style="color:#5b6b66;font-size:12px">kinXs で「AI 候補者画面」の URL が入っている会社：${cos.length}社（まだ読んでいない会社 ${fresh}社）</div>
      <div style="font-weight:700;font-size:12.5px;margin-top:10px;color:${C.deep}">どの会社を読むか</div>
      ${L(`<input type="radio" name="kbda" value="all" checked style="margin-top:3px"> <span>全社（${cos.length}社。まだ読んでいない会社から順に）</span>`)}
      ${L(`<input type="radio" name="kbda" value="n" style="margin-top:3px"> <span>まだ読んでいない会社から <input type="number" data-n min="1" max="${cos.length}" value="${Math.min(10, cos.length)}" style="width:52px;border:1px solid #cfe6dc;border-radius:6px;padding:1px 4px"> 社</span>`)}
      ${L(`<input type="radio" name="kbda" value="cur" style="margin-top:3px"> <span>いま選んでいる会社だけ（${cur || "未選択"}）</span>`)}
      <div style="font-weight:700;font-size:12.5px;margin-top:10px;color:${C.deep}">1社の中で、どのチャットを読むか</div>
      ${L(`<input type="radio" name="kbdm" value="new" checked style="margin-top:3px"> <span>前回の続きだけ<br><small style="color:#5b6b66">一覧の新しい方から読み、前に読んだチャットまで来たら次の会社へ（速い）</small></span>`)}
      ${L(`<input type="radio" name="kbdm" value="all" style="margin-top:3px"> <span>全部読み直す<br><small style="color:#5b6b66">前に読んだチャットも読む（時間がかかる）</small></span>`)}
      <div style="font-weight:700;font-size:12.5px;margin-top:10px;color:${C.deep}">ログインし直すときに使う（2社目から）</div>
      <input type="email" data-em placeholder="管理画面のメールアドレス" autocomplete="off" style="width:100%;box-sizing:border-box;margin-top:4px;border:1px solid #cfe6dc;border-radius:8px;padding:6px 8px;font:inherit;font-size:12.5px">
      <input type="password" data-pw placeholder="管理画面のパスワード" autocomplete="new-password" style="width:100%;box-sizing:border-box;margin-top:4px;border:1px solid #cfe6dc;border-radius:8px;padding:6px 8px;font:inherit;font-size:12.5px">
      <small style="display:block;color:#5b6b66;font-size:11px;margin-top:3px">パスワードはこのパソコンの拡張機能の中にだけ保存します（kinbot には送りません）。毎朝の自動のログインに使います。確認コードはメールから自動で入れます。<span data-kept></span> <a href="#" data-forget style="color:#7a4310">保存したパスワードを消す</a></small>
      <label style="display:flex;gap:6px;align-items:center;font-size:12.5px;margin-top:10px"><input type="checkbox" data-daily> <span>毎日（平日） <input type="time" data-dtime value="09:00" style="border:1px solid #cfe6dc;border-radius:6px;padding:1px 4px"> を過ぎたら、増えたところだけ自動で読む</span></label>
      <button type="button" data-go style="margin-top:10px;width:100%;border:0;border-radius:10px;background:${C.main};color:#fff;font-weight:700;padding:9px;cursor:pointer">取り込みを始める</button>
      <div style="color:#5b6b66;font-size:11.5px;margin-top:6px">1社読むごとに管理画面を開き直して、ログインし直してから次の会社を読みます（前の会社にもどってしまうのを防ぐため）。終わるまで、このタブはさわらずに置いておいてください（ほかのタブは使えます）。1社で1〜3分ほどかかります（全社だと1〜3時間）。</div>`);
    { const dc = box.querySelector("[data-daily]"), dt = box.querySelector("[data-dtime]");
      const save = () => { try { chrome.runtime.sendMessage({ type: "kb-docai-daily", op: "set", on: dc.checked, time: dt.value }, () => {}); } catch {} };
      try { chrome.runtime.sendMessage({ type: "kb-docai-daily", op: "get" }, (r) => { const d = (r && r.daily) || { on: false, time: "09:00" }; dc.checked = d.on === true; dt.value = d.time || "09:00"; }); } catch {}
      dc.onchange = save; dt.onchange = save; }
    { const em = box.querySelector("[data-em]"); try { chrome.storage.local.get(["kbDocAiEmail"], (st) => { if (st && st.kbDocAiEmail && !em.value) em.value = st.kbDocAiEmail; }); } catch {} }
    { const kept = box.querySelector("[data-kept]"), fg = box.querySelector("[data-forget]");
      const look = () => { try { chrome.runtime.sendMessage({ type: "kb-docai-cred", op: "kept" }, (r) => { kept.textContent = r && r.kept ? "（保存しています。空のままでもログインできます）" : "（まだ保存していません）"; fg.style.display = r && r.kept ? "" : "none"; }); } catch {} };
      look(); fg.onclick = (e) => { e.preventDefault(); if (!confirm("保存したパスワードを消しますか？毎朝の自動のログインは止まります")) return; try { chrome.runtime.sendMessage({ type: "kb-docai-cred", op: "clear", all: true }, () => look()); } catch {} }; }
    box.querySelector("[data-go]").onclick = async () => {
      //   はじめから全社（2026-12-06 田中さん「10社ずつではなく全社読み取って欲しい」）
      const mode = box.querySelector('input[name="kbda"]:checked').value; const n = mode === "all" ? cos.length : Math.max(1, Math.min(cos.length, Number(box.querySelector("[data-n]").value) || 10));
      // ログインし直しに使うメール・パスワード。メールは次も使えるように覚える。パスワードは拡張機能の裏側（Chrome を閉じると消える置き場）にだけ置く
      const em = box.querySelector("[data-em]").value.trim(), pw = box.querySelector("[data-pw]").value;
      const keptNow = await new Promise((r) => { try { chrome.runtime.sendMessage({ type: "kb-docai-cred", op: "kept" }, (x) => r(!!(x && x.kept))); } catch { r(false); } });
      if (mode !== "cur" && n > 1 && (!em || !pw) && !keptNow && !confirm("メールとパスワードが空です。2社目からのログインし直しは、Chrome に保存したパスワードが入るのを待ちます。入らないと止まります。このまま始めますか？")) return;
      try { chrome.storage.local.set({ kbDocAiEmail: em }); } catch {}
      if (em && pw) await new Promise((r) => { try { chrome.runtime.sendMessage({ type: "kb-docai-cred", op: "set", email: em, pw }, () => r()); } catch { r(); } });
      const onlyNew = box.querySelector('input[name="kbdm"]:checked').value === "new";
      crawl(mode === "cur" ? [{ company: cur, name: (cos.find((c) => c.company === cur) || {}).name || "", known: (cos.find((c) => c.company === cur) || {}).known || [], knownMsgs: (cos.find((c) => c.company === cur) || {}).knownMsgs || {} }] : cos.slice(0, n), onlyNew);
    };
  };
  // ===== 1社ずつ、URL（chat_curator?company=企業ID）で開き直して読む（2026-11-18 田中さん「＝もその企業のIDにかえてもらえばいいかな」）=====
  //   画面の中で会社を切りかえると、行を選んだ瞬間に前の会社にもどる（管理画面の動き・手でも同じ）。
  //   なので会社ごとにページを開き直す。ページが変わると拡張機能の中身も消えるので、進み具合は chrome.storage に置いて、開いたページで続きをする
  const RUN = "kbDocAiRun";
  const getRun = () => new Promise((r) => { try { chrome.storage.local.get([RUN], (st) => r((st && st[RUN]) || null)); } catch { r(null); } });
  const setRun = (v) => new Promise((r) => { try { chrome.storage.local.set({ [RUN]: v }, () => r()); } catch { r(); } });
  const delRun = () => new Promise((r) => { try { chrome.storage.local.remove([RUN], () => r()); } catch { r(); } });
  // ページを読み込み直すとログインし直しになる（2026-11-18 田中さん）。なので、読み込み直さずに、管理画面の中のページ移動として
  //   「ダッシュボード → chat_curator?company=企業ID」と動かす（ブラウザの「戻る・進む」と同じ合図＝popstate を送ると、Streamlit がそのページを開く）
  // 送る中身の差しかえ（docai-hook.js）に、いま読む会社を知らせる。空にすると差しかえをやめる
  const setTarget = (co) => { try { window.postMessage({ __kbDocAiTarget: co || "" }, "*"); } catch {} };
  window.addEventListener("message", (e) => { const d = e.data; if (e.source === window && d && d.__kbDocAiHookLog) tr(`差しかえ：${String(d.__kbDocAiHookLog).slice(0, 120)}`); });
  // 会社を開く：差しかえる会社を決める → 左の「企業を選択」→ ダッシュボード → チャット管理（ページは読み込み直さない）
  async function openCompany(co) {
    tr(`${co}を開く`);
    setTarget(co);
    await selectCompany(co); await goChatPage(true); await sleep(800); await quiet(1500);
    tr(`${co}を開いたあと`);
    setTimeout(() => { resume().catch(() => {}); }, 300);
  }
  // 2.2.22 の直しで消えてしまっていた（2026-11-19 田中さん「ボタン押しても動かない」）のを戻す
  const isLogin = () => { const t = document.body ? document.body.innerText || "" : ""; return /パスワード/.test(t) && /ログイン/.test(t) && !/チャット管理|ダッシュボード/.test(t); };
  const esc0 = (t) => String(t || "").replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
  // 1社読んだら、管理画面のはじめのページを開き直してログインし直す（2026-11-19 田中さん「1社読み取ったらこのリンクを再度読み込んで、ログインをしなおす」）。
  //   ページが変わるので、どこまで読んだかは chrome.storage に置き、開いたページで続きをする
  const BASE = "https://casual-interview-api.brainverse-ai.com/";
  async function relogin(run) {
    run.phase = "relogin"; run.loginAt = Date.now(); run.at = Date.now(); await setRun(run);
    setTarget(""); location.href = BASE;
  }
  // ログインできている＝左のメニュー（チャット管理など）が出ている
  const loggedIn = () => !!document.querySelector('[data-testid="stSidebarNavLink"]') || [...document.querySelectorAll("a[href]")].some((a) => /chat_curator/.test(a.getAttribute("href") || "")) || !!selectBoxOf("企業を選択");
  // ログインできるまで待つ。メール・パスワード・確認コードは twofa.js が入れる。
  //   パスワードが無いとき（毎日の自動で、Chrome を開き直したあと）は、この窓で聞く。人が入れるまで待つ（自動のときは3時間まで）
  const credGet = () => new Promise((r) => { try { chrome.runtime.sendMessage({ type: "kb-docai-cred", op: "get" }, (x) => r(x || {})); } catch { r({}); } });
  async function waitLogin(run, msg, paint0) {
    if (run.phase !== "relogin") { run.phase = "relogin"; run.loginAt = Date.now(); await setRun(run); }
    const draw = (m) => show(`<div style="font-size:12.5px">${m}<br><small style="color:#5b6b66">確認コードはメールから自動で入れます</small></div>`);
    let asked = false; const t0 = Date.now(); let limit = 4 * 60000;
    for (;;) {
      if (loggedIn()) return true;
      const r1 = await getRun(); if (!r1 || r1.stop || stop) { await finish(run); return false; }
      const cr = await credGet();
      if (!cr.pw && isLogin() && run.auto) {
        limit = 3 * 3600000;
        if (!asked) {
          asked = true;
          show(`<div style="font-size:12.5px;font-weight:700;color:${C.deep}">毎日の質問の取り込みの時間です</div><div style="font-size:12px;color:#5b6b66;margin:4px 0">ログインに使うメールとパスワードを入れてください（このパソコンの拡張機能に保存し、次の朝からは自動でログインします。kinbot には送りません）</div>
            <input type="email" data-em placeholder="メールアドレス" style="width:100%;box-sizing:border-box;margin-top:4px;border:1px solid #cfe6dc;border-radius:8px;padding:6px 8px;font:inherit;font-size:12.5px"><input type="password" data-pw placeholder="パスワード" autocomplete="new-password" style="width:100%;box-sizing:border-box;margin-top:4px;border:1px solid #cfe6dc;border-radius:8px;padding:6px 8px;font:inherit;font-size:12.5px">
            <button type="button" data-ok style="margin-top:8px;width:100%;border:0;border-radius:10px;background:${C.main};color:#fff;font-weight:700;padding:8px;cursor:pointer">この内容でログインして読む</button>
            <button type="button" data-skip style="margin-top:6px;width:100%;border:1px solid #e7b37a;border-radius:10px;background:#fff;color:#7a4310;padding:6px;cursor:pointer">今日はやめる</button>`);
          const em = box.querySelector("[data-em]"); try { chrome.storage.local.get(["kbDocAiEmail"], (st) => { if (st && st.kbDocAiEmail && !em.value) em.value = st.kbDocAiEmail; }); } catch {}
          box.querySelector("[data-ok]").onclick = () => { const e1 = em.value.trim(), p1 = box.querySelector("[data-pw]").value; if (!e1 || !p1) return; try { chrome.storage.local.set({ kbDocAiEmail: e1 }); chrome.runtime.sendMessage({ type: "kb-docai-cred", op: "set", email: e1, pw: p1 }, () => {}); } catch {} draw(msg); };
          box.querySelector("[data-skip]").onclick = async () => { const r2 = await getRun(); if (r2) await setRun({ ...r2, stop: true }); stop = true; };
        }
      } else if (!asked || cr.pw) { if (paint0) paint0(`${msg}<br><small>確認コードはメールから自動で入れます</small>`); else draw(msg); }
      if (Date.now() - t0 > limit) { run.log.push("ログインし直せませんでした（待ちきれませんでした）。ログインしてから、もう一度押してください"); await finish(run); return false; }
      await sleep(2000);
    }
  }
  async function crawl(list, onlyNew) {
    if (!list.length) return;
    await setRun({ phase: "open", list, i: 0, onlyNew, saved: 0, skipped: 0, failed: 0, log: [], results: [], tries: 0, started: Date.now(), at: Date.now(), stop: false });
    show(`<div style="font-size:12.5px">${esc0(list[0].name || list[0].company)} を開きます…</div>`);
    openCompany(list[0].company);
  }
  let resuming = false;
  async function resume() {
    if (resuming) return; resuming = true;
    try { await resume0(); } finally { resuming = false; }
  }
  async function resume0() {
    const run = await getRun(); if (!run || (!Array.isArray(run.list) && !run.auto)) return;
    if (Date.now() - (run.at || run.started) > (run.auto ? 4 * 60 : 30) * 60 * 1000) { await delRun(); return; }   // 長くさわっていない取り込みは、もう続けない
    crawling = true; box.hidden = false;
    // 毎日の自動の取り込み（拡張機能が朝に開いた窓）：まずログインしてから、kinbot に会社の一覧を聞く。全部の会社の増えたところだけ読む
    if (!Array.isArray(run.list)) {
      const okLogin = await waitLogin(run, "毎日の取り込み：ログインしています…");
      if (!okLogin) return;
      const r = await kb("/api/kinxs/docai/companies");
      if (!r.ok) { run.list = []; run.log.push(`会社の一覧を読めませんでした：${r.error || ""}`); await finish(run); return; }
      run.list = (r.companies || []).map((x) => ({ company: x.company, name: x.name || "", known: x.known || [], knownMsgs: x.knownMsgs || {} }));
      run.phase = "open"; run.at = Date.now(); run.loginOk = Date.now(); await setRun(run);
      if (!run.list.length) { await finish(run); return; }
      openCompany(run.list[0].company); return;
    }
    const c = run.list[run.i]; if (!c) { await finish(run); return; }
    setTarget(c.company);
    const log = run.log; const results = run.results;
    const paint = (msg) => { show(`<div style="font-size:12px;color:#5b6b66">${run.i}/${run.list.length}社　保存 ${run.saved}件・とばした会社 ${run.skipped}</div>${bar(run.list.length ? run.i / run.list.length : 0)}<div style="font-size:12.5px">${msg}</div><button type="button" data-stop style="margin-top:8px;border:1px solid #e7b37a;background:#fff;color:#7a4310;border-radius:9px;padding:5px 12px;cursor:pointer">止める</button>${log.length ? `<div style="font-size:11.5px;color:#7a4310;margin-top:6px;max-height:90px;overflow:auto">${log.slice(-6).map(esc0).join("<br>")}</div>` : ""}`); const sb = box.querySelector("[data-stop]"); if (sb) sb.onclick = async () => { stop = true; sb.disabled = true; sb.textContent = "止めています…"; const r2 = await getRun(); if (r2) await setRun({ ...r2, stop: true }); }; };
    //   ログインは10分もつので、ログインしてから8分のあいだは開き直さずに次の会社へ（2026-12-06 田中さん「毎回読み直さなくてもいいか」）。
    //   前の会社の画面にもどってしまったら（titleOk で分かる）、そのときだけログインし直す
    const next = async () => {
      run.i++; run.tries = 0; run.at = Date.now(); if (stop || run.stop || run.i >= run.list.length) { await finish(run); return; }
      if (run.loginOk && Date.now() - run.loginOk < 8 * 60000 && !isLogin()) { run.phase = "open"; await setRun(run); openCompany(run.list[run.i].company); return; }
      await relogin(run);
    };
    // ログインし直しのあと：ログインできる（左にチャット管理が出る）まで待ってから、その会社を開く。
    //   メール・パスワード・確認コードは twofa.js が入れる（ログインの画面は別の枠の中のこともあるため）
    if (run.phase === "relogin" || isLogin()) {
      if (!(await waitLogin(run, `${esc0(c.name || c.company)} を読むために、ログインし直しています…`, paint))) return;
      run.phase = "open"; run.at = Date.now(); run.loginOk = Date.now(); await setRun(run);
      await sleep(1500); await quiet(1500);
      openCompany(c.company); return;
    }
    try {
      paint(`${esc0(c.name || c.company)}（${esc0(c.company)}）を開いています…`);
      // ページができあがるのを待つ（最大40秒）
      for (let k = 0; k < 40; k++) { if (isLogin() || (mainTitle() && (totalRows() > 0 || /0\s*件のセッション|セッションが見つかりません/.test(document.body.innerText || "")))) break; await sleep(1000); }
      if (isLogin()) { await relogin(run); return; }
      await openTab("チャットセッション"); await quiet(1200);
      if (!titleOk(c, run.prevTitle || "")) {
        if (run.tries < 1) { run.tries++; run.at = Date.now(); await relogin(run); return; }   // もう1回だけ、ログインし直して開き直す
        run.skipped++; results.push({ company: c.company, ok: false, why: "開いても右の画面がその会社にならない", title: mainTitle(), name: c.name }); log.push(`${c.company}：開いても右の画面が「${mainTitle() || "？"}」でした`); await next(); return;
      }
      const known = new Set((c.known || []).map((k) => String(k).slice(0, 8)));
      run.prevTitle = mainTitle();   // 次の会社で「前の会社の画面のまま」かを見るため
      const n = Math.min(totalRows(), 300); results.push({ company: c.company, ok: true, rows: n, title: mainTitle() });
      let prev = reviewLabel(document.body); let failRow = 0;
      for (let i = 0; i < n && !stop; i++) {
        paint(`${esc0(c.name || c.company)}：${i + 1}/${n} 件目を読んでいます`);
        //   前に読んだチャットは、メッセージ数が増えていなければとばす（前は最初に読んだチャットで止めていたので、その下の読めていないチャットを拾えなかった）。
        //   メッセージ数を覚えていない（前の版で読んだ）チャットは1回だけ読み直して覚える（2026-12-06 田中さん「拾えてないものを拾うように」）
        await toggleRow(i, "peek"); const rid = rowId(i).slice(0, 8); const msgs = rowMsgs(i);
        if (run.onlyNew && rid && known.has(rid)) { const km = (c.knownMsgs || {})[rid]; if (km != null && (!msgs || km >= msgs)) continue; }
        const r = await readRow(i, prev, c.company, msgs);
        if (!titleOk(c, "")) {
          tr(`行${i}で右が「${mainTitle()}」になった`);
          if (run.tries < 2) { run.tries++; run.at = Date.now(); await relogin(run); return; }   // ログインし直して、この会社を続きから
          log.push(`${c.company}：行を選ぶと右の画面が「${mainTitle()}」に変わったので、この会社は止めました`); break;
        }
        if (r.skip) { if (i === 0) { log.push(`${c.company}：チャットの表が見つかりませんでした`); await diag("表が見つからない・押せない"); } break; }
        if (r.fail) { failRow++; run.failed++; if (failRow >= 2) { log.push(`${c.company}：表のチェックを押せませんでした`); await diag("表の行を選べない"); break; } continue; }
        prev = r.label;
        if (r.r && r.r.ok) run.saved++; else log.push(`${c.company} ${r.label.slice(0, 8)}：${(r.r && r.r.error) || "送れませんでした"}`);
        if (i % 5 === 4) { run.at = Date.now(); await setRun(run); }
      }
      await next();
    } catch (e) { run.log.push(`止まりました：${e.message}`); await finish(run); }
  }
  async function finish(run) {
    await delRun(); crawling = false; setTarget("");
    // パスワードは、手で始めた取り込みが終わったら消す。毎日の自動のぶんは、Chrome を閉じるまで覚えておく（毎朝聞かないため）
    //   手で始めた取り込みでも、「毎日」に印があれば覚えたまま（次の朝に聞かないため）
    if (!run.auto) { try { chrome.runtime.sendMessage({ type: "kb-docai-daily", op: "get" }, (r) => { if (!(r && r.daily && r.daily.on)) chrome.runtime.sendMessage({ type: "kb-docai-cred", op: "clear" }, () => {}); }); } catch {} }
    else { try { chrome.runtime.sendMessage({ type: "kb-docai-autodone" }, () => {}); } catch {} }
    kb("/api/kinxs/docai/diag", "POST", { why: "取り込みの結果", ver: (() => { try { return chrome.runtime.getManifest().version; } catch { return ""; } })(), saved: run.saved, skipped: run.skipped, failed: run.failed, results: (run.results || []).slice(0, 60), log: (run.log || []).slice(-40), trace: trace.slice(-200) }).catch(() => {});
    box.hidden = false;
    show(`<div style="color:${C.deep};font-weight:700">${run.stop || stop ? "止めました" : "終わりました"}</div><div style="font-size:12.5px;margin-top:4px">${Math.min(run.i, run.list.length)}社を見ました・保存 ${run.saved}件・とばした会社 ${run.skipped}社${run.failed ? `・読めなかった行 ${run.failed}` : ""}</div>${(run.log || []).length ? `<div style="font-size:11.5px;color:#7a4310;margin-top:6px;max-height:120px;overflow:auto">${run.log.slice(-10).map(esc0).join("<br>")}</div>` : ""}<div style="font-size:11.5px;color:#5b6b66;margin-top:6px">kinXs の「DOC連携 → 候補者の質問」で見られます。${run.auto ? "この窓は1分後に閉じます。" : ""}</div>`);
  }
  // Streamlit は画面をあとから書きかえるので、変化が落ち着いてから読む
  const obs = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(passive, 1800); });
  const start = () => { if (!document.body) return setTimeout(start, 300); obs.observe(document.body, { childList: true, subtree: true, characterData: true }); timer = setTimeout(passive, 2500); };
  start();
  setTimeout(() => { resume().catch(() => {}); }, 1500);
})();
