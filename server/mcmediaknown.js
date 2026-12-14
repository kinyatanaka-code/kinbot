// 1社ずつ開かないと社名が分からない媒体（サイトマップには企業ページの番号しか無い）の読み方をそろえる。
//   サイトマップに載っている＝いま掲載中。そのうち前に読んだ会社（ctx.known）は開かずにそのまま返し、新しい会社だけ1回 limit 社まで開く。
//   毎週全社を開き直すと、媒体に何千ページも取りに行くことになり（マイナビ看護学生は robots の2分に1回で1周65時間）、
//   ほかの媒体の番も回ってこない。社名や所在地はめったに変わらないので、前に読んだものを使う
export async function* knownFirst(ctx, ids, { limit = Infinity, open, label = "" }) {
  const unknown = [];
  for (const id of ids) { const k = await ctx.known(id); if (k && k.name) yield { ...k, key: String(id) }; else unknown.push(id); }
  const n = Math.min(unknown.length, limit);
  ctx.pending = (ctx.pending || 0) + unknown.length - n;   // 次の回に回した社数（読み切れていない印。少なすぎる判定に使わない）
  ctx.unknown = (ctx.unknown || 0) + unknown.length;      // 社名の分からない会社の数（開いて社名が分かった分だけ減らす。mc_media_runs.unknown に残る）
  ctx.log(`${label}前に読んだ ${ids.length - unknown.length}社・新しい会社 ${unknown.length}社（今回 ${n}社を開く）`);
  for (const id of unknown.slice(0, n)) { const it = await open(id); if (it && it.name) { yield { ...it, key: String(id) }; ctx.unknown--; } }
}
