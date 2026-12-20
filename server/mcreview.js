// 口コミ（2026-12-14 福井さん「テレアポ画面に口コミ表示を追加。DB に企業と職種に紐づく形で口コミを追加。収集は Claude in Chrome で」）。
//   出どころは OpenWork・転職会議・就活会議・Indeed の4つ（福井さん「全部」）。
//   残すのは「要点（120字まで）＋元のページへのリンク」だけで、本文は持たない（福井さんの選択。口コミの文章をそのまま写すと転載になるため）。
//   集めるのはサーバーではなく、福井さんのパソコンの Claude in Chrome（手順は dev/mcreview-collect.md）。
//   サーバーは「次に集める会社」を渡し、集めた要点を受け取って会社（会社名の鍵）×職種で持ち、架電画面に出すだけ。
//   AI も外のサービスも呼ばない（お金が増えない）。
import { dbPool, normCompanyKey } from "./db.js";
import { heatOf } from "./mcheat.js";          // 架電画面の「激アツ・アツい」の帯と同じ決め方
import { DOC_BOOK_SQL } from "./mcdocfollow.js";   // 資料（doc-room）の予約画面も日程調整の動きに数える（2026-12-15）
import { leadOfKeys } from "./mcrowlink.js";   // 今日かけるリストの行 → MOCHICALL のリード
import { jstDay } from "./mcnormalize.js";

// 要点の上限。これより長いものは断る（切って残すと、本文の頭をそのまま写したものが残るため）
export const GIST_MAX = 120;
// 1社を見たあと、次に見直すまでの日数（口コミはゆっくりしか増えないので、3か月に1回で足りる）
export const REVIEW_TTL_DAYS = 90;

// 出どころ。hosts はリンクの行き先の確かめ（違うサイトのリンクを混ぜない）、search は会社名で探すページの形（集める手順 dev/mcreview-collect.md が使う。
//   引数つきの URL は集める側の道具で伏せられるので、API では返さず、検索に使う名前 q だけを返す）。
//   kind：employee＝社員の口コミ、student＝学生の選考の口コミ（就活会議）。
//   集める側（Claude in Chrome）の道具は、引数つきの URL を読み取ると伏せてしまうので、口コミの番号（ref）だけを送ってもらい、
//   リンクはここで組み立てる（item＝口コミ1件のページ、page＝その会社の口コミの一覧）。番号の形はサイトで確かめたもの（2026-12-14）
const ID = (re) => (v) => (re.test(String(v == null ? "" : v)) ? String(v) : null);
// Indeed の会社の名前は日本語のこともある（/cmp/株式会社ネオキャリア-8450762b）。区切りの文字だけ断り、URL に入れるときに符号にする
const owId = ID(/^[A-Za-z0-9]{15,18}$/), digits = ID(/^\d{1,12}$/), slug = ID(/^[^/?#\s%]{1,80}$/u);
const SK_SECT = new Set(["screening_experiences/interview", "intern_experiences/interview", "screening_experiences/entry_sheet", "intern_experiences/entry_sheet"]);
export const REVIEW_SOURCES = {
  // 口コミ1件：one_answer.php?vid=（15字）&qco=（質問の番号）。会社：m_id（15字）
  openwork: { name: "OpenWork", kind: "employee", hosts: /(^|\.)(openwork\.jp|vorkers\.com)$/i,
    search: (q) => `https://www.openwork.jp/company_list?field_type=&pref=&src_str=${encodeURIComponent(q)}&sort=1`,
    item: (r) => (owId(r.vid) && digits(r.qco) ? `https://www.openwork.jp/one_answer.php?vid=${r.vid}&qco=${r.qco}` : null),
    page: (r) => (owId(r.mid) ? `https://www.openwork.jp/company_answer.php?m_id=${r.mid}` : null) },
  // 口コミ1件：/companies/会社の番号/answers/口コミの番号
  jobtalk: { name: "転職会議", kind: "employee", hosts: /(^|\.)jobtalk\.jp$/i,
    search: (q) => `https://jobtalk.jp/companies/search?keyword=${encodeURIComponent(q)}&sort=answers_count`,
    item: (r) => (digits(r.cid) && digits(r.aid) ? `https://jobtalk.jp/companies/${r.cid}/answers/${r.aid}` : null),
    page: (r) => (digits(r.cid) ? `https://jobtalk.jp/companies/${r.cid}/answers` : null) },
  // 学生の選考体験記：/companies/会社の番号/screening_experiences/interview/体験記の番号（「口コミ・評判」は転職会議と同じ中身なので集めない）
  syukatsu: { name: "就活会議", kind: "student", hosts: /(^|\.)syukatsu-kaigi\.jp$/i,
    search: (q) => `https://syukatsu-kaigi.jp/companies/search?company_form%5Bq%5D=${encodeURIComponent(q)}`,
    item: (r) => (digits(r.cid) && digits(r.eid) && SK_SECT.has(r.sect || "screening_experiences/interview") ? `https://syukatsu-kaigi.jp/companies/${r.cid}/${r.sect || "screening_experiences/interview"}/${r.eid}` : null),
    page: (r) => (digits(r.cid) ? `https://syukatsu-kaigi.jp/companies/${r.cid}/experiences/interview` : null) },
  // 会社：/cmp/会社の名前/reviews。口コミ1件のページは無いので、会社の口コミの一覧へつなぐ。
  //   Indeed は人の確認（Cloudflare）がよく出る（2026-12-14 は口コミの一覧が確認の画面のままだった）。出たら集めない（確認を押して越えることはしない）。
  //   検索結果には総合評価と口コミ数が出るので、それだけは記録できる
  indeed: { name: "Indeed", kind: "employee", hosts: /(^|\.)indeed\.(com|jp)$/i,
    search: (q) => `https://jp.indeed.com/companies/search?q=${encodeURIComponent(q)}`,
    item: (r) => (slug(r.cmp) ? `https://jp.indeed.com/cmp/${encodeURIComponent(r.cmp)}/reviews` : null),
    page: (r) => (slug(r.cmp) ? `https://jp.indeed.com/cmp/${encodeURIComponent(r.cmp)}/reviews` : null) },
};
// 口コミサイトで探すときの名前：法人格（株式会社など）とかっこ書きを外す（「株式会社ネオキャリア」より「ネオキャリア」のほうが当たる）
export function searchName(company) {
  return String(company || "").normalize("NFKC")
    .replace(/株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|社会福祉法人|医療法人社団|医療法人財団|医療法人|学校法人|\((株|有|同|医|福|社|学)\)|㈱|㈲/g, "")
    .replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
}
// 口コミのリンク：ref（番号）があれば組み立て、無ければ送られた url を使う
export function linkOf(source, x) {
  const def = REVIEW_SOURCES[source]; if (!def || !x) return "";
  if (x.ref && typeof x.ref === "object") { const u = def.item(x.ref); if (u) return u; }
  return String(x.url || "").trim();
}
export function pageOf(source, v) {
  const def = REVIEW_SOURCES[source]; if (!def || !v) return "";
  if (v.ref && typeof v.ref === "object") { const u = def.page(v.ref); if (u) return u; }
  return String(v.url || "").trim();
}

// 職種の分類。サイトごとに職種の書き方がばらばら（「法人営業」「営業職」「セールス」）なので、会社の募集職種と比べられるよう大きな分類にそろえる。
//   上から順に当てる（「看護助手」を販売・サービスにしない、「技術営業」は営業にする、のように先に当てたい分類を上に置く）
const ROLE_CATS = [
  ["医療・福祉", /看護|介護|医療|薬剤|保育|福祉|リハビリ|療法士|医師|歯科|ケアマネ|ヘルパー/],
  ["営業", /営業|セールス|渉外|MR|カウンセラー|アドバイザー/],
  ["エンジニア・IT", /エンジニア|プログラマ|システム|インフラ|ネットワーク|ソフトウェア|アプリ|Web|WEB|IT|SE(?![a-zA-Z])/],
  ["技術・研究", /技術|研究|設計|開発|品質|施工管理|生産管理|機械|電気|電子|化学|分析/],
  ["企画・マーケ", /企画|マーケ|広報|宣伝|PR|プロモーション|編集|バイヤー|MD/],
  ["事務・管理", /事務|総務|人事|経理|財務|法務|労務|秘書|アシスタント|管理部|経営管理|コーポレート/],
  ["製造・現場", /製造|工場|現場|作業|ドライバ|運転|配送|配達|物流|倉庫|整備|建築|土木|職人|オペレーター/],
  ["販売・サービス", /販売|店長|店舗|店員|接客|サービス|ホール|調理|キッチン|美容|ホテル|ブライダル|フロント|コールセンター/],
  ["専門職", /コンサル|弁護士|税理士|会計士|社労士|講師|教員|教師|デザイナ|クリエイ|ディレクター|通訳|翻訳/],
];
export function roleCat(text) {
  const s = String(text || "").normalize("NFKC");
  if (!s.trim()) return "";
  for (const [cat, re] of ROLE_CATS) if (re.test(s)) return cat;
  return "その他";
}
// 会社の募集職種（「営業職・事務職・施工管理」のような1つの文）を分類の集まりにする
export function roleCats(text) {
  const out = new Set();
  for (const p of String(text || "").normalize("NFKC").split(/[、,，・/／\s]+/)) { const c = roleCat(p); if (c && c !== "その他") out.add(c); }
  return out;
}

// 投稿の時期を「2024-03」の形にそろえる（新しい順に並べるため）。読めなければ空にする（作った日で並ぶ）
export function normPosted(v) {
  const s = String(v == null ? "" : v).normalize("NFKC").trim();
  let m = s.match(/(20\d\d)\s*[年/.\-]\s*(\d{1,2})/);
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${String(m[2]).padStart(2, "0")}`;
  m = s.match(/(20\d\d)\s*年?/);
  return m ? m[1] : "";
}

// リンクがその出どころのページか（http/https だけ）
export function urlOk(source, url) {
  const def = REVIEW_SOURCES[source]; if (!def) return false;
  try { const u = new URL(String(url || "")); return /^https?:$/.test(u.protocol) && def.hosts.test(u.hostname); } catch { return false; }
}

// 同じ口コミを2回入れないための印。サイトの口コミの番号（extId）があればそれを使う。
//   無いときは、ページ・職種・時期・評価・要点の頭で作る（集め直して要点の言い回しが変わると別の口コミになるので、extId を渡すのが基本）
function uidOf(source, it) {
  if (it.extId) return `${source}:${it.extId}`;
  const raw = [it.url, it.role, it.posted, it.rating, it.gist.slice(0, 24)].join("|");
  let h = 0; for (let i = 0; i < raw.length; i++) h = (h * 31 + raw.charCodeAt(i)) | 0;
  return `${source}:h${(h >>> 0).toString(36)}${raw.length.toString(36)}`;
}

// 集める側から届いた1件を、そろえて確かめる。だめなら { why } を返す（何を直せば入るかを書く）
export function cleanReviewItem(x) {
  if (!x || typeof x !== "object") return { why: "口コミの形が違います" };
  const source = String(x.source || "").trim();
  const def = REVIEW_SOURCES[source];
  if (!def) return { why: `出どころ「${source}」は受け付けていません（${Object.keys(REVIEW_SOURCES).join("・")} のどれか）` };
  const gist = String(x.gist || "").replace(/\s+/g, " ").trim();   // 要点は書いたまま（全角のかっこなどを半角に変えない）
  if (!gist) return { why: "要点が空です" };
  if (gist.length > GIST_MAX) return { why: `要点が ${gist.length}字あります。${GIST_MAX}字までにまとめ直してください（本文をそのまま写さない）` };
  const url = linkOf(source, x);
  if (!urlOk(source, url)) return { why: x.ref ? `ref（口コミの番号）の形が ${def.name} のものと違います` : `リンクが ${def.name} のページではありません` };
  const r = x.rating == null || x.rating === "" ? null : Number(x.rating);
  const rating = r != null && Number.isFinite(r) && r >= 0 && r <= 5 ? Math.round(r * 10) / 10 : null;
  const role = String(x.role || "").normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 40);
  const extId = String(x.extId || "").replace(/[^\w\-:.]/g, "").slice(0, 80);
  const it = { source, kind: def.kind, role, role_cat: roleCat(role), topic: String(x.topic || "").normalize("NFKC").trim().slice(0, 20),
    rating, gist, url: url.slice(0, 500), posted: normPosted(x.posted), extId };
  it.uid = uidOf(source, it);
  return { it };
}

// 架電画面に出す順：会社の募集職種と同じ分類の口コミを先に、その中は新しい順
export function sortForLead(items, cats) {
  const hit = (x) => (x.role_cat && cats.has(x.role_cat) ? 1 : 0);
  return items.map((x) => ({ ...x, match: !!hit(x) }))
    .sort((a, b) => hit(b) - hit(a) || String(b.posted || "").localeCompare(String(a.posted || "")) || (b.id || 0) - (a.id || 0));
}

// 口コミの要点（2026-12-15 福井さん「口コミがめちゃくちゃ見にくい。テレアポで活用できそうなものに絞り、一目でわかるようにまとめて表示」）。
//   口コミを「テーマ」に分け、テレアポで使える順（採用の困りごと → 選考の進め方 → 働き方 → 良い点）に、テーマごとに代表の1件を出す。
//   分け方は言葉の決まりだけ（AI を呼ばない＝お金は増えない・開くたびに同じ結果になる）。1件が複数のテーマに入ることもある。
//   kind：pain＝採用の困りごと（人材サービスの話につながる）、info＝話のきっかけ、good＝求人で打ち出せる良い点
export const REVIEW_THEMES = [
  { k: "teichaku", label: "定着・離職", kind: "pain", re: /辞め|離職|定着|退職|退社|続かな|入れ替わ|若手が(少|い)な|中堅が育|人の出入り/ },
  { k: "ikusei", label: "教育・育成", kind: "pain", re: /教育|研修|OJT|育成|育た|育ち|教わ|教えて|指導|マニュアル|丸投げ|手探り/ },
  { k: "hitode", label: "人手不足", kind: "pain", re: /人手不足|人が足り|人手が足り|人員|少ない人数|欠員|人材不足|穴埋め|人材を?確保/ },
  { k: "senko", label: "選考の進め方", kind: "info", re: /面接|選考/, topic: /面接|選考/ },
  { k: "hataraki", label: "残業・休み", kind: "info", re: /残業|休日出勤|連勤|有給|有休|年休|休暇|夜勤|交代|拘束|代休|年間休日|土曜も|土日/ },
  { k: "kyuyo", label: "給与・評価", kind: "info", re: /給与|給料|年収|昇給|昇格|評価|賞与|ボーナス|基本給|等級|待遇/ },
  { k: "good", label: "良い点", kind: "good" },   // 評価4以上の口コミ（サイトの5段階）
];
export function themesOf(x) {
  const txt = String(x.gist || ""), tp = String(x.topic || "");
  return REVIEW_THEMES.filter((t) => (t.k === "good" ? x.rating != null && +x.rating >= 4
    : t.k === "senko" ? x.kind === "student" || t.topic.test(tp) || t.re.test(txt) : t.re.test(txt))).map((t) => t.k);
}
//   items は sortForLead のあと（募集職種と同じ → 新しい順）。テーマごとの代表は ids の先頭。
//   困りごとのテーマは評価の低い口コミ（不満がはっきりしたもの）を先に、良い点は評価の高いものを先に。同じ評価なら元の並び
//   （「キャリアのために前向きに辞めた」のような口コミが「定着・離職」の代表に出ないように。2026-12-15 デモで見つけた）
export function digestReviews(items) {
  const by = new Map(REVIEW_THEMES.map((t) => [t.k, []]));
  items.forEach((x, i) => { for (const k of (x.themes || themesOf(x))) by.get(k).push({ id: x.id, i, r: x.rating == null ? 3 : +x.rating }); });
  const order = (kind) => (a, b) => (kind === "pain" ? a.r - b.r : kind === "good" ? b.r - a.r : 0) || a.i - b.i;
  const themes = REVIEW_THEMES.map((t) => ({ k: t.k, label: t.label, kind: t.kind, n: by.get(t.k).length, ids: by.get(t.k).sort(order(t.kind)).map((x) => x.id) })).filter((t) => t.n);
  // 代表（pick）は、ほかのテーマの代表と同じ口コミにしない（1件が「定着」と「教育」の両方に入ると、同じ文が2行並んで見にくいため）。
  //   代わりが無ければ同じものを使う
  const used = new Set();
  for (const t of themes) { t.pick = t.ids.find((id) => !used.has(id)) ?? t.ids[0]; used.add(t.pick); }
  const pains = themes.filter((t) => t.kind === "pain").sort((a, b) => b.n - a.n);
  // トークのきっかけ：困りごとの声が2件以上ある会社だけ、多いテーマ（2つまで）を1文で
  const hook = pains.length && pains.reduce((s, t) => s + t.n, 0) >= 2
    ? `多い困りごと：${pains.slice(0, 2).map((t) => `「${t.label}」`).join("")}。決めつけず「〜でお困りでは？」と聞く形で`
    : "";
  return { themes, hook, used: new Set(themes.flatMap((t) => t.ids)).size };
}

// 次に集める会社を選ぶ（rows はかける順に並んだリード）。会社名の鍵が同じものは1社にまとめ、最近見た会社は飛ばす
export function pickQueue(rows, checked, limit) {
  const out = [], seen = new Set();
  for (const r of rows) {
    const k = normCompanyKey(r.company);
    if (!k || k.length < 2 || seen.has(k) || checked.has(k)) continue;
    seen.add(k); out.push({ ...r, ckey: k });
    if (out.length >= limit) break;
  }
  return out;
}

// 今日かけるリストを優先して集める順（2026-12-15 福井さん「今日かけるリストの中で推定アポ率が高い企業、アツい・激熱の企業を優先的に口コミ調査」）。
//   架電の前に口コミが入っていないと、かける人がトークに使えない。いちばん効くのは「今日かける・アポになりそうな会社」なので、
//   激アツ → アツい（架電画面の帯と同じ heatOf）→ 推定アポ率（apo_p）の高い順 → ホット度の高い順に並べる。
//   rows：今日の分のリード（heat に heatOf の lv を入れたもの）。並べ替えるだけの純粋な関数（試験で直接呼ぶ）
const HEAT_RANK = { max: 2, hot: 1 };
export function rankToday(rows) {
  const n = (v) => (v == null || !Number.isFinite(+v) ? -1 : +v);
  return rows.slice().sort((a, b) => (HEAT_RANK[b.heat] || 0) - (HEAT_RANK[a.heat] || 0) || n(b.apo_p) - n(a.apo_p) || n(b.hot) - n(a.hot) || (a.id || 0) - (b.id || 0));
}
// 今日の分（全員の今日かけるリスト。未割り振りの入れ物は除く）の会社を読むSQL。$1＝日付、$2＝商材。
//   今日の分は、各メンバーが「かける」を開いたときに作られる（毎朝の自動はオフ）。朝いちばんはまだ無いので、
//   その日の分が無ければ、いちばん新しい日の分を使う（2026-12-15 朝、今日の分が0件で一覧が空になった）
//   今日の分の表は「リストの鍵・行の鍵」で持っているので、リードは src_key で引く（重複の印が付いたものより元のリードを先に）
export const TODAY_DAY_SQL = `SELECT max(day) AS day FROM mochica_bales_today WHERE day <= $1 AND right(owner_key, 1) <> '|'`;
export const TODAY_SQL = `WITH td AS (
    SELECT t.list_key AS l, k.v AS k, substr(t.owner_key, strpos(t.owner_key, '|') + 1) AS who FROM mochica_bales_today t,
      jsonb_array_elements_text(CASE WHEN jsonb_typeof(t.keys) = 'array' THEN t.keys ELSE '[]'::jsonb END) AS k(v) WHERE t.day = $1 AND right(t.owner_key, 1) <> '|'
    UNION SELECT e->>0, e->>1, substr(t.owner_key, strpos(t.owner_key, '|') + 1) FROM mochica_bales_today t,
      jsonb_array_elements(CASE WHEN jsonb_typeof(t.ext) = 'array' THEN t.ext ELSE '[]'::jsonb END) AS e WHERE t.day = $1 AND right(t.owner_key, 1) <> '|')
  SELECT DISTINCT ON (c.id) c.id, c.company, c.assigned_to, c.next_at, c.research->>'roles' AS roles, c.research->>'site' AS site,
      c.research->>'location' AS location, c.research->>'biz' AS biz, c.hot, c.apo_p, c.seg, c.xd, c.hearing, c.done, c.dup_of, td.who
    FROM td JOIN LATERAL (SELECT c1.* FROM mc_call_leads c1 WHERE ${leadOfKeys("c1", "td.l", "td.k")} ORDER BY (c1.dup_of IS NULL) DESC, c1.id DESC LIMIT 1) c ON true
    JOIN mc_call_lists l ON l.id = c.list_id
    WHERE l.biz = $2 AND NOT l.closed AND NOT c.done AND c.dup_of IS NULL AND COALESCE(btrim(c.company), '') <> ''
    ORDER BY c.id`;

export function registerMcReviews(app, { guard, adminOnly, leadOk, BIZ = "MOCHICA", pool = null }) {
  const P = () => pool || dbPool();
  let _ready = null;
  const ready = () => (_ready ||= (async () => {
    // 口コミ1件＝1行。会社は会社名の鍵（normCompanyKey）でつなぐ（リードが作り直されても、同じ会社なら同じ口コミが出る）
    await P().query(`CREATE TABLE IF NOT EXISTS mc_reviews (
      id BIGSERIAL PRIMARY KEY, uid TEXT NOT NULL UNIQUE, ckey TEXT NOT NULL, company TEXT NOT NULL,
      source TEXT NOT NULL, kind TEXT NOT NULL, role TEXT, role_cat TEXT, topic TEXT, rating NUMERIC(2,1),
      gist TEXT NOT NULL, url TEXT NOT NULL, posted TEXT, by_who TEXT,
      created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now())`);
    await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_reviews_ckey ON mc_reviews(ckey)`);
    // 会社ごとに「いつ・どのサイトを見たか」（口コミが0件でも残す。見た会社をまた見に行かないため）。
    //   sources は { openwork: { n, score, count, url, none } … }：n＝入れた件数、score・count＝サイトの総合評価と口コミ数、none＝その会社のページが無かった
    await P().query(`CREATE TABLE IF NOT EXISTS mc_review_checks (
      ckey TEXT PRIMARY KEY, company TEXT, sources JSONB NOT NULL DEFAULT '{}'::jsonb, checked_at TIMESTAMPTZ DEFAULT now(), by_who TEXT)`);
  })().catch((e) => { _ready = null; throw e; }));
  const noDb = (res) => { res.status(503).json({ error: "データベースにつながっていません。少し待ってから、もう一度開いてください。" }); };

  // ---- 架電画面：この会社の口コミ ----
  app.get("/api/mccall/leads/:id/reviews", guard(async (req, res) => {
    if (!P()) return noDb(res);
    const id = parseInt(req.params.id, 10);
    const L = (await P().query(`SELECT list_id, company, research FROM mc_call_leads WHERE id=$1`, [id])).rows[0];
    if (!L || !(await leadOk(req, L.list_id, id))) return res.status(404).json({ error: "このリードは見つかりません" });
    await ready();
    const ckey = normCompanyKey(L.company);
    if (!ckey) return res.json({ ok: true, items: [], sources: {}, checkedAt: null });
    const [rs, ck] = await Promise.all([
      P().query(`SELECT id, source, kind, role, role_cat, topic, rating, gist, url, posted FROM mc_reviews WHERE ckey=$1 ORDER BY posted DESC NULLS LAST, id DESC LIMIT 200`, [ckey]),
      P().query(`SELECT sources, checked_at FROM mc_review_checks WHERE ckey=$1`, [ckey]),
    ]);
    const roles = (L.research && L.research.roles) || "";
    const cats = roleCats(roles);
    const items = sortForLead(rs.rows.map((r) => ({ ...r, id: +r.id, rating: r.rating == null ? null : +r.rating, srcName: (REVIEW_SOURCES[r.source] || {}).name || r.source })), cats).slice(0, 30);
    const c = ck.rows[0];
    // サイトごとの総合評価・口コミ数（入れた件数ではなく、サイトに出ていた数）。リンクは http/https でそのサイトのものだけ
    const sources = {};
    for (const [k, v] of Object.entries((c && c.sources) || {})) {
      if (!REVIEW_SOURCES[k] || !v || v.none) continue;
      sources[k] = { name: REVIEW_SOURCES[k].name, score: v.score == null ? null : +v.score, count: v.count == null ? null : +v.count, url: urlOk(k, v.url) ? v.url : "" };
    }
    for (const x of items) x.themes = themesOf(x);
    res.json({ ok: true, items, digest: digestReviews(items), total: rs.rows.length, matchCats: [...cats], roles, sources, checkedAt: c ? c.checked_at : null });
  }));

  // ---- 集める側（Claude in Chrome）：次に集める会社 ----
  //   かける順（配られた会社 → 次にかける時刻が早い会社）に、まだ見ていない・前に見てから90日たった会社を返す。
  //   読むのは最大3,000行まで（足りる数が見つかれば途中でやめる）。管理者だけ
  app.get("/api/mccall/reviews/queue", adminOnly(async (req, res) => {
    if (!P()) return noDb(res);
    await ready();
    const limit = Math.max(1, Math.min(50, parseInt(req.query.limit, 10) || 10));
    // source を付けると、そのサイトをまだ見ていない会社を返す（Indeed が人の確認で止まって飛ばした会社を、あとから Indeed だけ集め直すため）
    const only = REVIEW_SOURCES[req.query.source] ? String(req.query.source) : "";
    // prio=today：今日かけるリストの会社だけを、激アツ → アツい → 推定アポ率の高い順に返す（rankToday）
    const prio = req.query.prio === "today" ? "today" : "";
    const [rows, ck, st] = await Promise.all([
      prio ? todayRows() : P().query(`SELECT c.id, c.company, c.assigned_to, c.next_at, c.research->>'roles' AS roles, c.research->>'site' AS site,
          c.research->>'location' AS location, c.research->>'biz' AS biz
        FROM mc_call_leads c JOIN mc_call_lists l ON l.id = c.list_id
        WHERE l.biz=$1 AND NOT l.closed AND NOT c.done AND c.dup_of IS NULL AND COALESCE(btrim(c.company),'') <> ''
        ORDER BY (c.assigned_to IS NULL), c.next_at NULLS LAST, c.id LIMIT 3000`, [BIZ]),
      P().query(`SELECT ckey FROM mc_review_checks WHERE checked_at > now() - ($1 || ' days')::interval AND ($2 = '' OR sources ? $2)`, [String(REVIEW_TTL_DAYS), only]),
      P().query(`SELECT (SELECT count(*) FROM mc_review_checks) AS checked, (SELECT count(*) FROM mc_reviews) AS reviews,
          (SELECT count(DISTINCT ckey) FROM mc_reviews) AS companies`),
    ]);
    const picked = pickQueue(rows.rows, new Set(ck.rows.map((r) => r.ckey)), limit);
    res.json({ ok: true, gistMax: GIST_MAX, ttlDays: REVIEW_TTL_DAYS, only, prio, ...(prio ? { day: rows.day || "" } : {}), sources: Object.fromEntries(Object.entries(REVIEW_SOURCES).map(([k, v]) => [k, { name: v.name, kind: v.kind }])),
      stats: { checked: +st.rows[0].checked, reviews: +st.rows[0].reviews, companies: +st.rows[0].companies },
      items: picked.map((r) => ({ leadId: r.id, company: r.company, ckey: r.ckey, roles: r.roles || "", site: r.site || "", location: r.location || "", biz: (r.biz || "").slice(0, 80),
        q: searchName(r.company), ...(prio ? { heat: r.heat || "", apoP: r.apo_p == null ? null : +r.apo_p, who: r.who || "" } : {}) })) });
  }));
  // 今日の分のリードに、架電画面と同じ熱さ（最後の記録・14日以内に開いた日程調整メールから）を付けて並べる。
  //   今日の分は全員で数百〜千数百社。記録とメールは1回ずつまとめて読む（会社ごとに聞かない）
  async function todayRows() {
    const day = (await P().query(TODAY_DAY_SQL, [jstDay()])).rows[0]?.day || "";
    if (!day) return { rows: [], day };
    const leads = (await P().query(TODAY_SQL, [day, BIZ])).rows;
    if (!leads.length) return { rows: [], day };
    const ids = leads.map((r) => r.id);
    const [lg, bk, dk] = await Promise.all([
      P().query(`SELECT DISTINCT ON (lead_id) lead_id, outcome, created_at FROM mc_call_logs WHERE lead_id = ANY($1::int[]) AND NOT undone ORDER BY lead_id, created_at DESC`, [ids]).catch(() => ({ rows: [] })),
      P().query(`SELECT lead_id, opened_at, booked_at, open_n FROM mc_book_links WHERE lead_id = ANY($1::int[]) AND opened_at >= now() - interval '14 days'`, [ids]).catch(() => ({ rows: [] })),
      P().query(DOC_BOOK_SQL, [ids]).catch(() => ({ rows: [] })),
    ]);
    const last = new Map(lg.rows.map((r) => [r.lead_id, r])), books = new Map();
    for (const b of [...bk.rows, ...dk.rows]) books.set(b.lead_id, [...(books.get(b.lead_id) || []), b]);
    const withHeat = leads.map((r) => ({ ...r, heat: heatOf({ lead: r, logs: last.has(r.id) ? [last.get(r.id)] : [], books: books.get(r.id) || [] }).lv || "" }));
    return { rows: rankToday(withHeat), day };
  }

  // ---- 集める側：集めた口コミを入れる ----
  //   { companies: [{ leadId, company, sources: { openwork: { score, count, url, none } … }, items: [{ source, extId, role, rating, topic, posted, gist, url }] }] }
  //   1回で20社・1社60件まで。入らなかった口コミは理由を返す（集める側が直して送り直せるように）。
  //   見たサイトは、口コミが0件でも sources に書いて送る（見た印になり、同じ会社をまた見に行かない）
  app.post("/api/mccall/reviews/import", adminOnly(async (req, res) => {
    if (!P()) return noDb(res);
    const cs = Array.isArray(req.body && req.body.companies) ? req.body.companies : null;
    if (!cs || !cs.length) return res.status(400).json({ error: "companies が空です。{ companies: [{ leadId, company, sources, items }] } の形で送ってください" });
    if (cs.length > 20) return res.status(413).json({ error: "1回に送れるのは20社までです。分けて送ってください" });
    await ready();
    const who = String(req.user || "").toLowerCase();
    const out = [];
    for (const c of cs) {
      // リードの番号があれば、そのリードの会社名で鍵を作る（集める側の書き方の揺れで別の会社にしないため）
      let company = String((c && c.company) || "").trim();
      if (c && c.leadId) { const r = (await P().query(`SELECT company FROM mc_call_leads WHERE id=$1`, [parseInt(c.leadId, 10) || 0])).rows[0]; if (r && r.company) company = r.company; }
      const ckey = normCompanyKey(company);
      if (!ckey || ckey.length < 2) { out.push({ company, error: "会社名が分かりません（leadId か company を入れてください）" }); continue; }
      const items = Array.isArray(c.items) ? c.items : [];
      if (items.length > 60) { out.push({ company, error: "1社に送れる口コミは60件までです" }); continue; }
      const bad = [], good = [];
      items.forEach((x, i) => { const r = cleanReviewItem(x); if (r.why) bad.push({ i, why: r.why }); else good.push(r.it); });
      // 見たサイトの印：知らないサイトは捨て、数はそろえる。入れた件数 n はサーバーで数える
      const seenSrc = {};
      for (const [k, v] of Object.entries((c.sources && typeof c.sources === "object") ? c.sources : {})) {
        if (!REVIEW_SOURCES[k]) continue;
        const sc = v && v.score !== "" && v.score != null ? Number(v.score) : null;
        const pu = pageOf(k, v);
        seenSrc[k] = { none: !!(v && v.none), score: sc != null && Number.isFinite(sc) && sc >= 0 && sc <= 5 ? sc : null,
          count: v && v.count != null && v.count !== "" && Number.isFinite(+v.count) ? Math.max(0, Math.round(+v.count)) : null, url: urlOk(k, pu) ? pu.slice(0, 500) : "",
          n: good.filter((g) => g.source === k).length };
      }
      for (const g of good) if (!seenSrc[g.source]) seenSrc[g.source] = { none: false, score: null, count: null, url: "", n: good.filter((x) => x.source === g.source).length };
      const db = typeof P().connect === "function" ? await P().connect() : null;   // 1社の口コミと見た印は、まとめて入れる（途中で落ちても半端に残さない）
      const q = db ? (s, a) => db.query(s, a) : (s, a) => P().query(s, a);
      try {
        if (db) await q("BEGIN");
        for (const g of good) {
          await q(`INSERT INTO mc_reviews (uid, ckey, company, source, kind, role, role_cat, topic, rating, gist, url, posted, by_who)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
            ON CONFLICT (uid) DO UPDATE SET ckey=EXCLUDED.ckey, company=EXCLUDED.company, role=EXCLUDED.role, role_cat=EXCLUDED.role_cat, topic=EXCLUDED.topic,
              rating=EXCLUDED.rating, gist=EXCLUDED.gist, url=EXCLUDED.url, posted=EXCLUDED.posted, by_who=EXCLUDED.by_who, updated_at=now()`,
            [g.uid, ckey, company, g.source, g.kind, g.role || null, g.role_cat || null, g.topic || null, g.rating, g.gist, g.url, g.posted || null, who]);
        }
        // 前に見たサイトの印は残し、今回見たサイトだけ上書きする
        await q(`INSERT INTO mc_review_checks (ckey, company, sources, checked_at, by_who) VALUES ($1,$2,$3::jsonb, now(), $4)
          ON CONFLICT (ckey) DO UPDATE SET company=EXCLUDED.company, sources=mc_review_checks.sources || EXCLUDED.sources, checked_at=now(), by_who=EXCLUDED.by_who`,
          [ckey, company, JSON.stringify(seenSrc), who]);
        if (db) await q("COMMIT");
      } catch (e) { if (db) await q("ROLLBACK").catch(() => {}); throw e; } finally { if (db) db.release(); }
      out.push({ company, ckey, saved: good.length, rejected: bad });
    }
    res.json({ ok: true, results: out });
  }));

  // ---- 違う会社の口コミを消す（同じ名前の別の会社を拾ったとき）。管理者だけ・1件ずつ ----
  app.delete("/api/mccall/reviews/:id", adminOnly(async (req, res) => {
    if (!P()) return noDb(res);
    await ready();
    const r = await P().query(`DELETE FROM mc_reviews WHERE id=$1 RETURNING company, source`, [parseInt(req.params.id, 10) || 0]);
    if (!r.rowCount) return res.status(404).json({ error: "その口コミは見つかりません（もう消えている可能性があります）" });
    res.json({ ok: true, removed: r.rows[0] });
  }));
}
