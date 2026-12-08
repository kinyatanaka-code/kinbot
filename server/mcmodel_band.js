// 採用人数・従業員数の「帯」の入口。なぜ：同じ区切りが mcicp・mccuts・mctodayout・mcintent_media・db.js に別々に書かれていたため。
// 実装は mcicp.js にあったものをそのまま移した（結果は変えない）。mcicp.js はここを再エクスポートする。DB・通信なし。
const txt = (v) => String(v == null ? "" : v).normalize("NFKC").replace(/\s+/g, " ").trim();

export const HIRE_BANDS = ["1〜2名", "3〜5名", "6〜10名", "11〜20名", "21〜50名", "51名以上"];
export const EMP_BANDS = ["1〜29人", "30〜99人", "100〜299人", "300〜999人", "1000人以上"];

export function hireBand(n) {
  if (!(n > 0)) return null;
  return n <= 2 ? "1〜2名" : n <= 5 ? "3〜5名" : n <= 10 ? "6〜10名" : n <= 20 ? "11〜20名" : n <= 50 ? "21〜50名" : "51名以上";
}
// 従業員数の書き方はいろいろ（「120名」「50～100人未満」「～50人未満」「1,200」）。下の数で帯を決める。
//   「～50人未満」のように下の数が無いときは、上の数が30以下なら「1〜29人」、それ以外は分からない
export function empBand(v) {
  const s = txt(v).replace(/[〜~]/g, "～").replace(/[,，]/g, "");
  if (!s || /不明|^-+$/.test(s)) return null;
  let lo = null;
  const m = s.match(/^(\d+)/);
  if (m) lo = Number(m[1]);
  else { const u = s.match(/～\s*(\d+)\s*人?未満/); if (u && Number(u[1]) <= 30) lo = 1; }
  if (!(lo > 0) || lo > 10000000) return null;
  return lo < 30 ? "1〜29人" : lo < 100 ? "30〜99人" : lo < 300 ? "100〜299人" : lo < 1000 ? "300〜999人" : "1000人以上";
}
// 99名以下か。true＝99名以下・false＝100名以上・null＝分からない（分からない会社は外さない）
export function empSmall99(v) {
  const s = txt(v).replace(/[〜~]/g, "~").replace(/[,，\s]/g, "");
  if (!s || /不明|^-+$/.test(s)) return null;
  const u = s.match(/^(\d*)~(\d+)[人名]?未満$/);
  if (u) return Number(u[2]) <= 100;
  const r = s.match(/^(\d+)~(\d+)[人名]?$/);
  if (r && Number(r[2]) <= 99) return true;
  const m = s.match(/\d+/);
  if (!m) return null;
  const n = Number(m[0]);
  if (!(n > 0)) return null;
  if (n <= 99 && /以上|超|~/.test(s)) return null;
  return n <= 99;
}
