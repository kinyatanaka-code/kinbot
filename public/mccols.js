// リスト管理の表の「表示項目」の並びを決める（2026-12-01 福井さん「リスト管理全件で SF みたいな表示項目編集を」「チェックリストで選択」「ログインした人ごと」）
//   SF のリストビューの「表示する項目を選択」と同じ考え方：チェックで出す項目を選び、「表示する順」で並べ替える。
//   前はリスト（取り込み）ごとにブラウザに覚えていたので、統合リード・温度・ステージ・メンバー別と表を移るたびに列が変わり、
//   別のパソコンでは選び直しだった。いまは1つの並びを、リスト管理の全部の表で使い、その人のアカウントに覚える（server/mcprefs.js）。
//   ここは並びを決めるだけで、画面には触らない（画面は public/mcbales.js）。テスト（dev/mccols_test.mjs）からも同じものを読む。
(function (g) {
  // kinbot が足している列（Bales の項目ではないもの）。key は「__」で始めて、Bales の項目の名前とぶつからないようにする
  const VIRT = [
    { key: "__apo", label: "アポ確率", note: "次にかけたときにアポになる確率（毎晩学び直す）" },
    { key: "__sf", label: "SF", note: "SF の商談・リードの状態" },
    { key: "__cr", label: "最終架電結果", note: "MOCHICALL と同じ8つの結果" },
    { key: "__nx", label: "次回アクション", note: "まだ済んでいない次回アクションのいちばん近いもの" },
    { key: "__hot", label: "ホット度", note: "担当者名・ニーズ・検討時期のそろい具合" },
  ];
  const MAX = 30;   // 表が横に長くなりすぎて読めなくならないように。保存できる数の上限（サーバーも同じ数で切る）
  const isVirt = (k) => String(k || "").startsWith("__");
  const vcol = (k) => { const v = VIRT.find((x) => x.key === k); return v ? { key: v.key, label: v.label } : null; };
  // 何も選んでいない人の並び（今までの表と同じ）。Bales の列は見出しの言葉で探す
  const DEF_ORDER = ["__apo", "__sf", "会社名", "電話番号", "担当者名", "最終活動日", "__cr", "最終活動コメント", "__nx", "所有者"];

  // 選べる項目の全部：kinbot の列 → Bales の一覧の列 → そのほか取り込んだ項目（同じ key は1つだけ）
  function choices(l, labelOf) {
    const lb = typeof labelOf === "function" ? labelOf : (k) => k;
    const out = VIRT.map((v) => ({ ...v, grp: "kinbot" })); const seen = new Set(out.map((x) => x.key));
    for (const v of (l && l.view) || []) { if (!v || !v.key || seen.has(v.key)) continue; seen.add(v.key); out.push({ key: v.key, label: v.label || lb(v.key), grp: "view" }); }
    for (const c of (l && l.cols) || []) { if (!c || !c.key || seen.has(c.key)) continue; seen.add(c.key); out.push({ key: c.key, label: lb(c.key), n: c.n, grp: "cols" }); }
    return out;
  }
  // 覚えた1項目が、このリストのどの項目に当たるか。同じ項目でもリストによって key が違うことがある
  //   （電話が companyTel1・personalTel・company_tel1 など）ので、key が無ければ Bales の一覧の見出しが同じものを使う。
  //   「そのほか」の項目の見出しは言葉の当て推量（電話・メール…）で重なりやすいので、見出しでは当てない
  function index(ch) {
    const byKey = new Map(ch.map((c) => [c.key, c])), byLabel = new Map();
    for (const c of ch) if (c.grp === "view" && !byLabel.has(c.label)) byLabel.set(c.label, c);
    return (p) => (p && (byKey.get(p.key) || (!isVirt(p.key) && byLabel.get(p.label)))) || null;
  }
  // 覚えた並びを、開いたリストの列に当てはめる。どちらでも当たらない項目は、そのリストでは出さない（空の列を並べない）
  function resolve(pref, l, labelOf) {
    const find = index(choices(l, labelOf)), out = [], used = new Set();
    for (const p of Array.isArray(pref) ? pref : []) { const c = find(p); if (!c || used.has(c.key)) continue; used.add(c.key); out.push({ key: c.key, label: c.grp === "cols" && p.label ? p.label : c.label }); }
    return out;
  }
  // おすすめの並び。base＝そのリストの Bales の一覧の列（見出し付き）。次回アクションは、入っている行があるときだけ
  function defaults(base, hasNx) {
    const b = Array.isArray(base) ? base : [];
    let t = DEF_ORDER.filter((k) => k !== "__nx" || hasNx).map((k) => (isVirt(k) ? vcol(k) : b.find((c) => c.label === k))).filter(Boolean);
    // Bales の見出しが違う形のリスト（言葉で1つも当たらない）は、そのリストの列をそのまま出す
    if (!t.some((c) => !isVirt(c.key))) t = [vcol("__apo"), vcol("__sf"), ...b, vcol("__cr"), ...(hasNx ? [vcol("__nx")] : [])];
    return t;
  }
  // 前の作り（リストごとにブラウザに覚えた列）の並びを、今の形にする。まだ新しい形で保存していない人は、これまでの列のまま見えるように
  function legacy(saved, hasNx) {
    const s = Array.isArray(saved) ? saved : [];
    const i = s.findIndex((c) => c.label === "最終活動日");
    const t = i >= 0 ? [...s.slice(0, i + 1), vcol("__cr"), ...s.slice(i + 1)] : [...s, vcol("__cr")];
    if (hasNx && !t.some((c) => c.label === "次回アクションコメント")) t.push(vcol("__nx"));
    return [vcol("__apo"), vcol("__sf"), ...t];
  }
  // 保存する形にそろえる（同じ key は1つ・数の上限・長すぎる文字を切る）。サーバーも同じ決まりで受ける（server/mcprefs.js cleanCols）
  function clean(arr) {
    const out = [], seen = new Set();
    for (const x of Array.isArray(arr) ? arr : []) {
      const key = String((x && x.key) || "").trim().slice(0, 200); if (!key || seen.has(key)) continue;
      seen.add(key); out.push({ key, label: String((x && x.label) || key).trim().slice(0, 80) });
      if (out.length >= MAX) break;
    }
    return out;
  }
  // 並べ替え：from 番目を to 番目へ（つまんで動かす・▲▼ の両方で使う）。元の並びは変えずに新しい並びを返す
  function move(arr, from, to) {
    const a = [...arr]; if (from < 0 || from >= a.length) return a;
    const t = Math.max(0, Math.min(a.length - 1, to)); const [x] = a.splice(from, 1); a.splice(t, 0, x); return a;
  }
  g.mcCols = { VIRT, MAX, isVirt, vcol, choices, index, resolve, defaults, legacy, clean, move };
})(typeof window !== "undefined" ? window : globalThis);
