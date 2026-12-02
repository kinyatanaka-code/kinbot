// 今日かける100件の枠の割合（2026-11-30 福井さん「リスト割り振りの各種優先順位を編集できるUI」）。
//   既定の割合（db.js の TODAY_MODES）を、管理者がリスト管理の「優先順位」で直せる。
//   直した値は settings.mcAllocPrio.ratios に残し、無い選び方・おかしな値（合計が100でない など）は既定のまま使う。
//   手持ち300件の補充も同じ割合を使うので、ここを直すと補充の種類の配分も変わる。
//   MOCHICALL だけで使う部品なので、みんなで使う db.js ではなくここに置く。DB も通信も使わない（dev/mcprio_test.mjs で直接試せる）

// 割合3つ（ナーチャリング・ホット／ウォーム／コールド）を整える。0〜100の整数で合計100のときだけ返し、ほかは null
export function cleanTodayRatio(r) {
  if (!Array.isArray(r) || r.length !== 3) return null;
  const n = r.map((x) => Math.round(Number(x)));
  if (n.some((x) => !Number.isFinite(x) || x < 0 || x > 100) || n[0] + n[1] + n[2] !== 100) return null;
  return n;
}

// 既定の選び方（base＝TODAY_MODES）に、管理者が直した割合を重ねたもの。base そのものは書き換えない
export function modesWith(base, st) {
  const o = (st && st.mcAllocPrio && st.mcAllocPrio.ratios) || {};
  return Object.fromEntries(Object.entries(base).map(([k, v]) => [k, { ...v, r: cleanTodayRatio(o[k]) || v.r }]));
}
