// リスト管理のデータの作り直し（2026-12-13 福井さん）：段階0「未決事項をデータで決める」の計算
//   管理者だけが読む。何も書かない（結果の控えを mc_rebuild_check に1行置くだけ）。AI・外のサービスは呼ばない。
//
// なぜ作ったか：
//   「会社に番号を付ける」（段階2）の前に、今の「統合」（会社名の鍵か電話のどちらかが同じなら同じ会社）と、
//   新しい決まり（どれか1つでも合えば同じ会社＋3社以上で共有の鍵は使わない＋1回でつながる社数に上限）で、
//   会社の数がどう変わるかを、本番のデータで確かめる。変えてよいかは、この数字を見てオーナーが決める。
//   あわせて「持ち越し（hold）と渡し（handoff）が別の人を指している会社」の数を出す（0なら「1社1人」で確定できる）。
//
// 新しい決まり（2026-12-14 オーナー決定。段階0の数字を見て「実行」。会社の番号（server/mccompany.js）もこの決まりで作る）：
//   鍵は3種類：c＝会社名の鍵／t＝電話の下10けた／d＝会社 URL のドメイン。SF のリード ID は使わない
//     （段階0で、パパスと桔梗ヶ原病院・日野自動車の販売会社どうしなど、別の会社が同じリード ID でつながっていたため）。
//   ・t・d の鍵が3社以上（会社名の鍵が3種類以上）で共有されていたら、その鍵は使わない
//     （コールセンターの番号・グループ共通のドメインで、別々の会社が鎖のようにつながるのを防ぐため）。
//   ・ホームページの貸し場所・求人サイト・SNS などのドメイン（BLOCK_DOMAINS）は、2社だけの共有でも使わない（i-note.jp で中部ホームサービスと森永製菓がつながっていた）。
//   ・支店・グループ会社・子会社は1社にまとめない（名前の形で見分ける。mcmodel_company.js の companyRelation）：
//       電話でつながる2社が「支店」「親子」「グループ」なら、まとめずに関係として残す。
//       ドメインは「会社名の芯も同じ」ときだけ同じ会社。それ以外でドメインが同じものは関係（グループなど）として残す。
//   ・t・d でまとめるときは、まとめたあとの社数（会社名の鍵の種類）が上限を超えるなら、まとめない。
//   ・会社名の鍵が同じなら、いつでも同じ会社（上限の対象外）。
//   ・自社（ネオキャリア）の行・テストや練習の行は会社名の鍵だけでまとめ、その行の電話・ドメインはどの行でも鍵にしない。
//     会社名が無い・「[[Unknown]]」の行は名前の鍵を持たない（2026-12-14 段階2の直し。rowSkipKind）。
//   ・関係の種類は2社の代表の名前で決める。名前に共通点が無ければ、電話は「電話が同じ」、ドメインはグループ。
//   ・電話も、会社名にも共通点があるとき（名前の芯が同じ・終わりの1字だけ違う）だけ同じ会社（2026-12-14 オーナー決定。ドメインと同じ扱い）。
//     名前に共通点の無い電話だけの組（「株式会社一高」と「横田石油株式会社」）は別の会社にして「電話が同じ」（kind=phone）の関係で結ぶ。
//     会社名の無い行は名前からは分からないので、今までどおり電話でつなぐ。
//
// 重い計算（全行を読む）は夜の窓（21:00〜翌7:00）だけ始める。窓の外では前回の結果を返す（mochicall_sf_launch_trial と同じ作り）。
import { dbPool, mcBalesMainKey } from "./db.js";
import { inNight, nightKey, nightRefuse, onNightTick, regNightJob } from "./mcnight.js";
import { companyKeyOf, companyRelation, isPlaceholderName, isOwnCompanyName, OWN_DOMAINS } from "./mcmodel_company.js";
import { phoneTail10 } from "./mcmodel_phone.js";
import { resolveCompanyOwner, holdHandoffPrefer } from "./mcmodel_owner.js";
import { isJunkCompany } from "./mcjunk.js";
import { launchJunkRow } from "./mcmql.js";

const P = () => dbPool();
export const DEFAULTS = { shareMax: 3, cap: 5 };
const KIND_LABEL = { c: "会社名", t: "電話", d: "会社URLのドメイン" };
// 関係の種類（DB の mc_company_rel.kind と同じ言葉）。branch・parent は向きがある（p＝本社・親会社、c＝支店・子会社）
//   phone＝電話が同じだが、2社の会社名に共通点が無い（2026-12-14 段階2の直し）。支店・親子とは言えないので、架電画面のリンクは親子・支店と分けて「電話が同じ」で出す（mccompany.js の relatedOfLead）
export const REL_LABEL = { branch: "支店", parent: "親会社・子会社", branch_sib: "同じ会社の支店どうし", group: "グループ", phone: "電話が同じ（会社名に共通点なし）" };
const REL_PRI = { branch: 4, parent: 3, branch_sib: 2, group: 1, phone: 0 };

// ---- 会社を見分ける鍵に使わない行（2026-12-14 福井さん「データの作り直し」段階2の直し。新しい決まりだけ。今の統合（old）は変えない）----
//   own  ＝自社（ネオキャリア）の名前の行。会社名の鍵だけで番号を付け、電話・ドメインではどこともつながず、関係も作らない。
//          その行の電話・ドメインは自社のものなので、ほかの行でも鍵にしない（お客さまの行の電話欄に自社の番号が入っていることがある）。
//   test ＝テスト・練習・確認用・取り込んだ表の見出しの行（架電画面のリードから外す決まり mcjunk.js の isJunkCompany と、
//          SF に作らない決まり mcmql.js の launchJunkRow の両方。「テスト企業」は SF の決まりだけだと外れないため）。扱いは own と同じ。
//   noname＝会社名が無い・「[[Unknown]]」などの仮置き。その行1つで1社として数え、電話でだけつながる（ドメインではつながない）。今までの「名前の読めない行」と同じ扱い
export function rowSkipKind(co) {
  if (isPlaceholderName(co) || companyKeyOf(co).length < 2) return "noname";
  if (isOwnCompanyName(co)) return "own";
  if (isJunkCompany(co) || launchJunkRow(co)) return "test";
  return "";
}
const ownDomain = (h) => OWN_DOMAINS.some((d) => h === d || h.endsWith("." + d));
// 3社以上で共有して使わない鍵でも、支店・親子の関係だけは拾う（日本赤十字社と各県支部が同じ電話）。社数がこれより多い鍵は見ない（組み合わせが増えすぎるため）
const REL_SHARE_MAX = 200;

// 会社を見分ける鍵に使わないドメイン（2026-12-14 オーナー決定）：ホームページの貸し場所・求人サイト・SNS・地図・口コミ。
//   ここに書いたドメインと、その下のドメイン（tenshoku.mynavi.jp など）は、2社だけの共有でも使わない（会社ではなく場所の名前のため）。
//   job.mynavi.jp は段階0で「3社以上の共有」として外れていたが、求人サイトなので明示しておく。足すときはここだけに書く
export const BLOCK_DOMAINS = [
  // 求人・就活
  "mynavi.jp", "rikunabi.com", "en-japan.com", "en-gage.net", "doda.jp", "indeed.com", "townwork.net", "baitoru.com", "hellowork.mhlw.go.jp",
  "wantedly.com", "green-japan.com", "type.jp", "bizreach.jp", "i-note.jp", "gakujo.ne.jp", "onecareer.jp", "offerbox.jp", "labbase.jp",
  "syukatsu-kaigi.jp", "unistyleinc.com", "career-tasu.jp", "hatarako.net", "airwork.net", "jobcan.jp", "jobcan.ne.jp", "hrmos.co", "herp.cloud",
  "talentio.com", "kyujinbox.com", "stanby.com", "jobtalk.jp", "openwork.jp", "vorkers.com", "en-hyouban.com", "careerconnection.jp", "re-katsu.jp",
  "jobmedley.com", "job-medley.com", "kaigojob.com", "shigoto-in.jp", "jobhouse.jp", "an-pro.jp", "froma.com", "mynavi-agent.jp",
  // ホームページの貸し場所・ブログ
  "jimdo.com", "jimdofree.com", "jimdosite.com", "wixsite.com", "wix.com", "wordpress.com", "fc2.com", "ameblo.jp", "ameba.jp", "amebaownd.com",
  "blogspot.com", "goo.ne.jp", "livedoor.jp", "livedoor.blog", "hatenablog.com", "hatenablog.jp", "note.com", "studio.site", "peraichi.com",
  "crayonsite.net", "crayonsite.com", "weebly.com", "strikingly.com", "google.com", "business.site", "square.site", "shopinfo.jp", "thebase.in",
  "base.shop", "stores.jp", "coocan.jp", "sakura.ne.jp", "xsrv.jp", "lolipop.jp", "main.jp", "chicappa.jp", "heteml.jp", "ocn.ne.jp", "nifty.com",
  "biglobe.ne.jp", "so-net.ne.jp", "plala.or.jp", "dion.ne.jp", "eonet.ne.jp", "yahoo.co.jp", "geocities.jp", "web.fc2.com",
  // SNS・地図・口コミ・会社の名簿
  "facebook.com", "instagram.com", "twitter.com", "x.com", "youtube.com", "line.me", "tiktok.com", "linkedin.com", "goo.gl", "bit.ly",
  "tabelog.com", "hotpepper.jp", "ekiten.jp", "itp.ne.jp", "mapion.co.jp", "navitime.co.jp", "baseconnect.in", "salesnow.jp", "houjin.info",
];
const BLOCK_SET = new Set(BLOCK_DOMAINS);
/** 除外リストのドメインか（そのドメインそのものか、その下のドメイン） */
export function blockedDomain(h) {
  const s = String(h || ""); if (!s) return false;
  for (let i = -1; ; ) { if (BLOCK_SET.has(s.slice(i + 1))) return true; i = s.indexOf(".", i + 1); if (i < 0) return false; }
}

/** 会社 URL からドメインだけを取り出す（www や http:// を落とす。読めなければ空） */
export function urlHost(v) {
  let s = String(v ?? "").trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^www\d*\./, "");
  const h = s.split(/[/?#\s]/)[0].replace(/:\d+$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) ? h : "";
}

/**
 * 行を会社にまとめる。rows＝[{ co（会社名）, ck（会社名の鍵）, tel（下10けた）, dom（ドメイン） }]。残す行を先に並べておく（先の行が代表になる）。
 * rule="old"：会社名の鍵か電話が同じなら同じ会社（今の統合と同じ。除外も上限も無い）。
 * rule="new"：上の新しい決まり。base に old の find を渡すと、old では別だったものが新しくつながった組を events に集める。
 * 返り値の relations＝まとめずに関係として残した会社の組 [{ p, c, kind, via, hint }]（p・c は各会社の代表の行の位置。branch・parent は p が本社・親会社）
 */
export function groupCompanies(rows, { rule = "new", shareMax = DEFAULTS.shareMax, cap = DEFAULTS.cap, base = null } = {}) {
  const n = rows.length, par = new Int32Array(n);
  for (let i = 0; i < n; i++) par[i] = i;
  const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  const isNew = rule === "new";
  // 行の見分け（新しい決まりだけ）：自社・テスト・会社名なし（rowSkipKind）
  const skip = isNew ? rows.map((r) => rowSkipKind(r.co)) : null;
  const named = (i) => (isNew ? skip[i] !== "noname" : !!(rows[i].ck && rows[i].ck.length >= 2));
  const fenced = (i) => isNew && (skip[i] === "own" || skip[i] === "test");   // 会社名の鍵だけでまとめる行
  // 会社名が読めない行は、その行1つで1社として数える（電話だけで共有された鍵を、除外・上限で慎重に扱うため）
  const tok = rows.map((r, i) => (named(i) ? r.ck : `#${i}`));
  // 自社・テストの行にある電話・ドメイン：ほかの行でも鍵にしない（自社の番号・試しの番号で、別々のお客さまの会社がつながらないように）
  const ownKeys = new Set();
  if (isNew) rows.forEach((r, i) => { if (!fenced(i)) return; if (r.tel) ownKeys.add("t" + r.tel); if (r.dom && !blockedDomain(r.dom)) ownKeys.add("d" + r.dom); });
  const skipInfo = { ownRows: 0, testRows: 0, noNameRows: 0, ownPhones: 0, ownDomains: 0, rowsKeyRemoved: 0, ownNames: new Map(), testNames: new Map(), keyRemovedNames: new Map() };
  if (isNew) {
    const bump = (m, k) => { if (m.size < 5000 || m.has(k)) m.set(k, (m.get(k) || 0) + 1); };
    for (const k of ownKeys) { if (k[0] === "t") skipInfo.ownPhones++; else skipInfo.ownDomains++; }
    skip.forEach((s, i) => { if (s === "own") { skipInfo.ownRows++; bump(skipInfo.ownNames, String(rows[i].co).slice(0, 60)); } else if (s === "test") { skipInfo.testRows++; bump(skipInfo.testNames, String(rows[i].co).slice(0, 60)); } else if (s === "noname") skipInfo.noNameRows++; });
    skipInfo.bump = bump;
  }
  const blocked = new Map();   // 除外リストに当たったドメイン → 会社名の鍵の集まり（数えて見せるだけ）
  const keysOf = (r, i) => {
    const ks = [];
    if (r.ck && r.ck.length >= 2 && (!isNew || named(i))) ks.push(["c", r.ck]);
    if (fenced(i)) return ks;   // 自社・テストの行は会社名の鍵だけ
    let removed = false;
    if (r.tel) { if (isNew && ownKeys.has("t" + r.tel)) removed = true; else ks.push(["t", r.tel]); }
    if (isNew && r.dom) {
      if (blockedDomain(r.dom)) { let s = blocked.get(r.dom); if (!s) blocked.set(r.dom, s = new Set()); s.add(tok[i]); }
      else if (ownKeys.has("d" + r.dom) || ownDomain(r.dom)) removed = true;
      else ks.push(["d", r.dom]);
    }
    if (removed) { skipInfo.rowsKeyRemoved++; skipInfo.bump(skipInfo.keyRemovedNames, named(i) ? String(r.co).slice(0, 60) : "（会社名なし）"); }
    return ks;
  };
  const allKeys = rows.map(keysOf);

  // 除外する鍵：c 以外で、3社以上が共有しているもの
  const excluded = new Set(), exInfo = [];
  if (isNew) {
    const share = new Map();
    allKeys.forEach((ks, i) => { for (const [k, v] of ks) { if (k === "c") continue; const id = k + v; let s = share.get(id); if (!s) share.set(id, s = { k, v, toks: new Set(), first: [] }); s.toks.add(tok[i]); if (s.first.length < 3 && !s.first.includes(i)) s.first.push(i); } });
    for (const [id, s] of share) if (s.toks.size >= shareMax) { excluded.add(id); exInfo.push({ kind: s.k, v: s.v, companies: s.toks.size, first: s.first }); }
  }

  const sets = rows.map((_, i) => new Set([tok[i]]));
  // 会社ごとの「名前の読める行」（まだ無ければ -1）。電話で比べるとき、会社名の無い行が先に並んでいても、その会社の名前で比べるため
  const nm = new Int32Array(n); for (let i = 0; i < n; i++) nm[i] = named(i) ? i : -1;
  const join = (a, b) => { if (a > b) [a, b] = [b, a]; const A = sets[a], B = sets[b]; const big = A.size >= B.size ? A : B, small = big === A ? B : A; for (const t of small) big.add(t); sets[a] = big; sets[b] = null; par[b] = a; if (nm[a] < 0) nm[a] = nm[b]; };
  const mergedSize = (a, b) => { const A = sets[a], B = sets[b]; const [big, small] = A.size >= B.size ? [A, B] : [B, A]; let n2 = big.size; for (const t of small) if (!big.has(t)) n2++; return n2; };

  const seen = new Map(), events = new Map(), capEx = [], rels = [], phoneEx = [], splitEx = []; let capped = 0, phoneOnly = 0, phoneSplit = 0;
  for (let i = 0; i < n; i++) {
    for (const [k, v] of allKeys[i]) {
      const id = k + v;
      if (!seen.has(id)) { seen.set(id, i); continue; }
      if (excluded.has(id)) continue;
      const j = seen.get(id), a = find(j), b = find(i);
      if (a === b) continue;
      if (isNew && k !== "c") {
        // 名前の形で、同じ会社か・支店や親子やグループかを見分ける（j が先の行＝a 側）。会社名の無い・仮置きの行は「名前からは分からない」
        let rel;
        if (k === "d") rel = named(j) && named(i) ? companyRelation(rows[j].co, rows[i].co) : { kind: "", unknown: true };
        else {
          //   電話は会社どうしの名前で比べる：行に名前が無ければ、その行がもう入っている会社の名前の読める行（nm）で比べる
          //   （会社名の無い行が先に並んでいると、その行を通して名前の違う2社がまとまってしまうため）
          const x = named(j) ? j : nm[a], y = named(i) ? i : nm[b];
          rel = x >= 0 && y >= 0 ? companyRelation(rows[x].co, rows[y].co) : { kind: "", unknown: true };
        }
        if (k === "d") {
          // ドメインは「会社名の芯も同じ」ときだけ同じ会社。名前が読めない行はつながない。ほかは関係（名前が無関係ならグループ）として残す
          if (rel.unknown) continue;
          if (rel.kind !== "same") { rels.push({ x: j, y: i, kind: rel.kind || "group", top: rel.top, via: k, hint: v }); continue; }
        } else if (rel.kind && rel.kind !== "same") {
          // 電話：支店・親子・グループと分かる2社はまとめない
          rels.push({ x: j, y: i, kind: rel.kind, top: rel.top, via: k, hint: "" }); continue;
        } else if (!rel.unknown && !rel.kind && !rel.near) {
          // 電話：会社名に共通点の無い2社（「株式会社一高」と「横田石油株式会社」）は同じ会社にせず、「電話が同じ」の関係で結ぶ
          //   （2026-12-14 オーナー決定。前は同じ会社にまとめていた＝段階2の本番で 4,656組）。同じ受付に同じ日に2回かけないのは、今日の分の作り方（db.js mcTodayHold）で守る
          phoneSplit++; if (splitEx.length < 10) splitEx.push({ a: j, b: i });
          rels.push({ x: j, y: i, kind: "phone", via: k, hint: "" }); continue;
        }
        //   ここまで来た電話は、名前の芯が同じ・終わりの1字だけ違う（near）・名前が読めない（会社名の無い行）のどれか
        if (mergedSize(a, b) > cap) { capped++; if (capEx.length < 5) capEx.push({ a: j, b: i, kind: k }); continue; }
        // 電話で、名前の終わりの1字だけ違う2社を同じ会社にした数（書き方の揺れとみなす。数えて見せるだけ）
        if (k === "t" && rel.near) { phoneOnly++; if (phoneEx.length < 10) phoneEx.push({ a: j, b: i }); }
      }
      if (base && k !== "c") {
        const x = base(j), y = base(i);
        if (x !== y) { const ek = x < y ? `${x}-${y}` : `${y}-${x}`; let e = events.get(ek); if (!e) events.set(ek, e = { a: Math.min(x, y), b: Math.max(x, y), kinds: new Set(), hint: "" }); e.kinds.add(k); if (k === "d" && !e.hint) e.hint = v; }
      }
      join(a, b);
    }
  }
  // 3社以上で共有して使わなかった鍵からも、支店・親子の関係だけは拾う（グループ・支店どうしは数が増えすぎて役に立たないので拾わない）
  if (isNew && excluded.size) {
    const reps = new Map();   // 鍵 → 会社名の鍵ごとに最初の行
    allKeys.forEach((ks, i) => { for (const [k, v] of ks) { const id = k + v; if (k === "c" || !excluded.has(id)) continue; let m = reps.get(id); if (!m) reps.set(id, m = new Map()); if (m.size <= REL_SHARE_MAX && !m.has(tok[i])) m.set(tok[i], i); } });
    for (const [id, m] of reps) {
      if (m.size > REL_SHARE_MAX) continue;
      const list = [...m.values()];
      for (let x = 0; x < list.length; x++) for (let y = x + 1; y < list.length; y++) {
        if (!named(list[x]) || !named(list[y])) continue;
        const rel = companyRelation(rows[list[x]].co, rows[list[y]].co);
        if (rel.kind === "branch" || rel.kind === "parent") rels.push({ x: list[x], y: list[y], kind: rel.kind, top: rel.top, via: id[0], hint: id[0] === "d" ? id.slice(1) : "", ex: true });
      }
    }
  }
  const root = Array.from({ length: n }, (_, i) => find(i));
  let groups = 0; for (let i = 0; i < n; i++) if (root[i] === i) groups++;
  // 会社の代表の行：その会社で、名前の読める行のうちいちばん先に並んだ行（無ければ先頭の行）。会社の名前はこの行から読む
  //   （前は先頭の行だったので、会社名の無い行や電話でまとまった別の名前の行が代表になり、関係の相手の名前がずれて見えた）
  const rep = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) { const r = root[i]; if (rep[r] === -1 && named(i)) rep[r] = i; }
  for (let i = 0; i < n; i++) if (root[i] === i && rep[i] === -1) rep[i] = i;
  // 関係を会社（代表の行）どうしの組にそろえる。同じ組は強い種類を残す（支店 ＞ 親子 ＞ 支店どうし ＞ グループ ＞ 電話が同じ）。まとまった会社の中の組は捨てる。
  //   種類は2社の代表の名前で決め直す（2026-12-14 段階2の直し）：行どうしは名前が似ていても、電話でまとまった別の名前の行が代表だと、
  //   「トーテックフロンティア」と「TOTO」のような、会社名に共通点の無い2社が親会社・子会社に見えていた。
  //   代表の名前に共通点が無いときは、ドメインならグループ、電話なら「電話が同じ」。3社以上で共有の鍵から拾った組は捨てる
  const relMap = new Map(); let relNoName = 0, relDropped = 0;
  for (const e of rels) {
    const rx = root[e.x], ry = root[e.y]; if (rx === ry) continue;
    let kind = e.kind, top = e.top;
    if (isNew) {
      const px = rep[rx], py = rep[ry];
      const rr = named(px) && named(py) ? companyRelation(rows[px].co, rows[py].co) : { kind: "" };
      if (rr.kind && rr.kind !== "same") { kind = rr.kind; top = rr.top; }   // px は x の会社・py は y の会社なので、top の a／b の向きはそのまま使える
      else if (!rr.kind) {
        if (e.ex) { relDropped++; continue; }
        kind = e.via === "d" ? "group" : "phone"; top = undefined; relNoName++;
      }
      // rr.kind が same（代表の名前は同じ会社に見える。上限などでまとまらなかった）：行どうしで見分けた種類のまま
    }
    const directed = kind === "branch" || kind === "parent";
    const [p, c] = directed ? (top === "a" ? [rx, ry] : [ry, rx]) : (rx < ry ? [rx, ry] : [ry, rx]);
    const key = rx < ry ? `${rx}-${ry}` : `${ry}-${rx}`, cur = relMap.get(key);
    if (!cur || REL_PRI[kind] > REL_PRI[cur.kind]) relMap.set(key, { p, c, kind, via: e.via, hint: e.hint || "" });
  }
  const blockedInfo = [...blocked].map(([d, s]) => ({ domain: d, companies: s.size })).sort((x, y) => y.companies - x.companies);
  delete skipInfo.bump;
  return { n, groups, root, rep, find, excluded: exInfo, capped, capExamples: capEx, events, relations: [...relMap.values()], blocked: blockedInfo,
    skipped: skipInfo, phoneOnly: { count: phoneOnly, examples: phoneEx }, phoneSplit: { count: phoneSplit, examples: splitEx }, relNoName, relDropped };
}

/** 新旧のまとめ方を比べる：件数・新しくつながった組の上位・分かれた古い会社・除外した鍵・上限で止めた数 */
export function compareRules(rows, opt = {}) {
  const shareMax = opt.shareMax ?? DEFAULTS.shareMax, cap = opt.cap ?? DEFAULTS.cap, top = opt.top ?? 20;
  const old = groupCompanies(rows, { rule: "old" });
  const nu = groupCompanies(rows, { rule: "new", shareMax, cap, base: old.find });
  const oldSize = new Map(); for (let i = 0; i < old.n; i++) oldSize.set(old.root[i], (oldSize.get(old.root[i]) || 0) + 1);
  // 行の名前（会社名の無い・仮置きの行は「（会社名なし）」）と、会社の名前（代表の行の名前）
  const name = (i) => { const s = String((rows[i] && rows[i].co) || ""); return isPlaceholderName(s) ? "（会社名なし）" : s.slice(0, 60); };
  const oName = (r) => name(old.rep[r]), nName = (r) => name(nu.rep[r]);
  // 新しくつながった組：つないだ行の数が多い順
  const pairs = [...nu.events.values()].map((e) => ({ a: e.a, b: e.b, kinds: [...e.kinds], hint: e.hint, rows: (oldSize.get(e.a) || 0) + (oldSize.get(e.b) || 0) }))
    .sort((x, y) => y.rows - x.rows).slice(0, top)
    .map((e) => ({ companyA: oName(e.a), companyB: oName(e.b), via: e.kinds.map((k) => KIND_LABEL[k]), domain: e.hint || undefined, rows: e.rows }));
  // 古いまとめでは1社だったのに、新しい決まりでは分かれたもの（除外した鍵・上限でつながらなくなった）
  const split = new Map();
  for (let i = 0; i < old.n; i++) { const o = old.root[i]; let s = split.get(o); if (!s) split.set(o, s = new Set()); s.add(nu.root[i]); }
  let splitGroups = 0, splitExtra = 0; const splitTop = [];
  for (const [o, s] of split) if (s.size > 1) { splitGroups++; splitExtra += s.size - 1; splitTop.push({ o, s }); }
  //   分かれた会社の上位（行の多い順）：旧で1社だったものが、新でどの会社に分かれたか（支店・グループを分けた・除外した鍵でつながらなくなった）
  const splitEx = splitTop.sort((x, y) => (oldSize.get(y.o) || 0) - (oldSize.get(x.o) || 0)).slice(0, top)
    .map(({ o, s }) => ({ company: oName(o), rows: oldSize.get(o) || 0, parts: s.size, into: [...s].slice(0, 4).map(nName) }));
  const byKind = { t: 0, d: 0 }; for (const e of nu.excluded) byKind[e.kind]++;
  const exTop = nu.excluded.sort((x, y) => y.companies - x.companies).slice(0, 10).map((e) => ({ kind: KIND_LABEL[e.kind], companies: e.companies, domain: e.kind === "d" ? e.v : undefined, examples: e.first.map(name) }));
  // 関係として残した組（まとめなかった支店・親子・グループ）：種類ごとの数と、行の多い順の例
  const newSize = new Map(); for (let i = 0; i < nu.n; i++) newSize.set(nu.root[i], (newSize.get(nu.root[i]) || 0) + 1);
  const relByKind = {}; for (const r of nu.relations) { const k = REL_LABEL[r.kind]; relByKind[k] = (relByKind[k] || 0) + 1; }
  const relTop = [...nu.relations].map((r) => ({ ...r, rows: (newSize.get(r.p) || 0) + (newSize.get(r.c) || 0) })).sort((x, y) => y.rows - x.rows).slice(0, top)
    .map((r) => ({ kind: REL_LABEL[r.kind], top: nName(r.p), other: nName(r.c), via: KIND_LABEL[r.via], domain: r.hint || undefined, rows: r.rows }));
  // 会社を見分けるのに使わなかった行（自社・テスト・会社名なし）と、自社・テストの電話・ドメインを外した行（2026-12-14 段階2の直し）
  const sk = nu.skipped, topN = (m, k = 10) => [...m].sort((x, y) => y[1] - x[1]).slice(0, k).map(([company, rows]) => ({ company, rows }));
  const skipped = { ownRows: sk.ownRows, testRows: sk.testRows, noNameRows: sk.noNameRows, ownPhones: sk.ownPhones, ownDomains: sk.ownDomains, rowsKeyRemoved: sk.rowsKeyRemoved,
    ownTop: topN(sk.ownNames), testTop: topN(sk.testNames), keyRemovedTop: topN(sk.keyRemovedNames) };
  return {
    rows: rows.length, params: { shareMax, cap, keys: Object.values(KIND_LABEL), blockDomains: BLOCK_DOMAINS.length },
    old: { companies: old.groups }, new: { companies: nu.groups }, diff: nu.groups - old.groups,
    newlyJoinedPairs: nu.events.size, top: pairs,
    split: { oldCompanies: splitGroups, extraCompanies: splitExtra, top: splitEx },
    excludedKeys: { total: nu.excluded.length + nu.blocked.length, byKind: { 電話: byKind.t, 会社URLのドメイン: byKind.d, 除外リストのドメイン: nu.blocked.length }, top: exTop,
      blockedTop: nu.blocked.slice(0, 10) },
    relations: { total: nu.relations.length, byKind: relByKind, top: relTop, noCommonName: nu.relNoName, droppedNoCommonName: nu.relDropped },
    capped: { count: nu.capped, examples: nu.capExamples.map((e) => ({ companyA: name(e.a), companyB: name(e.b), via: KIND_LABEL[e.kind] })) },
    skipped,
    //   phoneOnlyJoins＝電話でつないだ、名前の終わりの1字だけ違う2社（書き方の揺れ）。phoneSplit＝電話は同じだが会社名に共通点が無いので分けた組（「電話が同じ」の関係）（2026-12-14）
    phoneOnlyJoins: { count: nu.phoneOnly.count, examples: nu.phoneOnly.examples.map((e) => ({ companyA: name(e.a), companyB: name(e.b) })) },
    phoneSplit: { count: nu.phoneSplit.count, examples: nu.phoneSplit.examples.map((e) => ({ companyA: name(e.a), companyB: name(e.b) })) },
    _old: old, _new: nu,
  };
}

/**
 * 持ち越し（hold）と渡し（handoff）が別の人を指している会社を数える。groupRoot[i]＝i 行目の会社の代表。各記録は { i, member, at }。
 * 食い違う会社の担当は mcmodel_owner.js の resolveCompanyOwner（1か所の決め。既定は handoff）で決め、担当にしなかった人は履歴として数える
 */
export function memberConflicts(groupRoot, holds, handoffs, nameOf = () => "", prefer = holdHandoffPrefer()) {
  const by = new Map();
  const norm = (m) => String(m ?? "").normalize("NFKC").trim();
  const put = (arr, f) => { for (const x of arr) { const m = norm(x.member); if (!m || x.i == null) continue; const g = groupRoot[x.i]; let e = by.get(g); if (!e) by.set(g, e = { hold: new Set(), hand: new Set(), hr: [], dr: [], i: x.i }); e[f].add(m); (f === "hold" ? e.hr : e.dr).push({ member: m, at: x.at }); } };
  put(holds, "hold"); put(handoffs, "hand");
  let withHold = 0, withHand = 0, conflict = 0, holdMulti = 0, handMulti = 0, anyMulti = 0, toHandoff = 0, toHold = 0, kept = 0; const samples = [];
  for (const [, e] of by) {
    if (e.hold.size) withHold++; if (e.hand.size) withHand++;
    if (e.hold.size > 1) holdMulti++; if (e.hand.size > 1) handMulti++;
    if (new Set([...e.hold, ...e.hand]).size > 1) anyMulti++;
    if (e.hold.size && e.hand.size && ([...e.hold].some((m) => !e.hand.has(m)) || [...e.hand].some((m) => !e.hold.has(m)))) {
      conflict++;
      const o = resolveCompanyOwner({ holds: e.hr, handoffs: e.dr, prefer });
      if (o.from === "handoff") toHandoff++; else if (o.from === "hold") toHold++;
      if (o.history.length) kept++;
      if (samples.length < 10) samples.push({ company: nameOf(e.i), hold: [...e.hold], handoff: [...e.hand], owner: o.owner, history: o.history });
    }
  }
  return { companiesWithHold: withHold, companiesWithHandoff: withHand, holdVsHandoffDiffer: conflict, holdManyPeople: holdMulti, handoffManyPeople: handMulti, anyManyPeople: anyMulti,
    resolved: { prefer, ownerFromHandoff: toHandoff, ownerFromHold: toHold, historyKept: kept }, samples };
}

// ---- DB から読む ----
const TBL = "mc_rebuild_check";
async function ensureTable() {
  await P().query(`CREATE TABLE IF NOT EXISTS ${TBL} (id INT PRIMARY KEY, result JSONB, made_at TIMESTAMPTZ DEFAULT now())`);
}
/**
 * 会社のまとめに使う行を読む（いま有効な取り込みの行だけ）。withId なら行の番号（段階1の mochica_bales_rows.id）も読む。
 * 元の表で読む：細い写し（mochica_bales_facts）は項目を絞っていて、会社URL を持たないため。夜の窓だけの重い読みなので、元の表でよい
 */
export async function loadRows({ withId = false } = {}) {
  const main = await mcBalesMainKey().catch(() => "");
  const T = "mochica_bales_rows";
  // 並べ方は統合の控え（mcBalesUniEnsure）と同じ：主のリスト → ほかの Bales → CSV・SF。同じ種類の中は新しい取り込みを先に
  const rs = (await P().query(`SELECT r.list_key, r.row_key, ${withId ? "r.id," : ""} COALESCE(r.data->>'companyName', r.data->>'company_name', '') AS co,
      COALESCE(NULLIF(r.data->>'companyTel1',''), NULLIF(r.data->>'company_tel1',''), r.data->>'personalTel', '') AS tel,
      COALESCE(r.data->>'companyUrl', r.data->>'company_url', '') AS url
    FROM ${T} r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at
    WHERE l.status IS DISTINCT FROM 'running'
    ORDER BY (l.list_key = $1) DESC, (COALESCE(l.src,'') NOT IN ('csv','sf')) DESC, l.run_at DESC NULLS LAST, (r.dup_of IS NULL) DESC, r.seq`, [main])).rows;
  return rs.map((r) => ({ lk: r.list_key, rk: r.row_key, ...(withId ? { id: r.id == null ? null : String(r.id) } : {}), co: r.co, ck: companyKeyOf(r.co), tel: phoneTail10(r.tel), dom: urlHost(r.url) }));
}
/** 持ち越し（hold）と渡し（handoff）の記録を、行の位置（idx：「リストの鍵\0行の鍵」→ 位置）に結んで読む */
export async function loadMembers(idx) {
  const out = { holds: [], handoffs: [], lost: 0 };
  for (const [tbl, f] of [["mochica_bales_hold", "holds"], ["mochica_bales_handoff", "handoffs"]]) {
    let rs = []; try { rs = (await P().query(`SELECT list_key, row_key, member, added_at FROM ${tbl}`)).rows; } catch { continue; }
    for (const r of rs) { const i = idx.get(`${r.list_key}\u0000${r.row_key}`); if (i == null) out.lost++; else out[f].push({ i, member: r.member, at: r.added_at }); }
  }
  return out;
}

export async function computeRebuildCheck(opt = {}) {
  const t0 = Date.now();
  const rows = await loadRows();
  const cmp = compareRules(rows, opt);
  const idx = new Map(rows.map((r, i) => [`${r.lk}\u0000${r.rk}`, i]));
  const mem = await loadMembers(idx);
  const nameOf = (i) => String((rows[i] && rows[i].co) || "").slice(0, 60);
  const hh = { new: memberConflicts(cmp._new.root, mem.holds, mem.handoffs, nameOf), old: memberConflicts(cmp._old.root, mem.holds, mem.handoffs, nameOf), unmatchedRecords: mem.lost };
  const { _old, _new, ...res } = cmp;
  hh.oneCompanyOnePerson = hh.new.holdVsHandoffDiffer === 0 && hh.new.holdManyPeople === 0 && hh.new.handoffManyPeople === 0;
  return { ...res, holdHandoff: hh, at: new Date().toISOString(), ms: Date.now() - t0 };
}

// ---- 裏で作る（夜の窓だけ）----
let _job = null, _last = null, _err = "", _autoKey = "";
export function jobState() { return { running: !!_job, startedAt: _job ? _job.startedAt : null, elapsedSec: _job ? Math.round((Date.now() - _job.t0) / 1000) : 0, error: _err }; }
async function readSaved() {
  try { await ensureTable(); const r = (await P().query(`SELECT result, made_at FROM ${TBL} WHERE id = 1`)).rows[0]; return r ? { result: r.result, at: r.made_at } : null; } catch { return null; }
}
export function startJob(opt = {}) {
  if (_job) return false;
  _job = { t0: Date.now(), startedAt: new Date().toISOString() }; _err = "";
  (async () => {
    try {
      const r = await computeRebuildCheck(opt);
      _last = r;
      if (opt.shareMax != null || opt.cap != null) return;   // 設定を変えた試しの結果は、毎晩の正式な控え（id=1）を上書きしない（再起動すると消える）
      await ensureTable();
      await P().query(`INSERT INTO ${TBL} (id, result, made_at) VALUES (1, $1::jsonb, now()) ON CONFLICT (id) DO UPDATE SET result = EXCLUDED.result, made_at = EXCLUDED.made_at`, [JSON.stringify(r)]);
    } catch (e) { _err = String(e && e.message || e).slice(0, 200); console.warn("[mcrebuild] 作り直しの調べを作れませんでした:", _err); }
    finally { _job = null; }
  })();
  return true;
}

/** 読む（API・道具から）。fresh なら、夜の窓の中（か force）なら裏で作り直し、窓の外なら前回の結果を返す */
export async function rebuildCheck(args = {}, req = null) {
  const opt = {}; if (args.shareMax != null) opt.shareMax = Math.max(2, parseInt(args.shareMax, 10) || DEFAULTS.shareMax); if (args.cap != null) opt.cap = Math.max(2, parseInt(args.cap, 10) || DEFAULTS.cap);
  let note = "";
  const wantNew = args.fresh === true || args.fresh === "1" || args.fresh === 1;
  const saved = _last ? { result: _last, at: _last.at } : await readSaved();
  const need = !saved || wantNew || (opt.shareMax != null || opt.cap != null);
  if (need && !_job) {
    const why = nightRefuse(req, "会社のまとめ方の調べ");
    if (!why) { startJob(opt); note = "調べを裏で作っています。数分おいて、もう一度呼ぶと新しい結果が出ます"; }
    else note = saved ? `夜の窓の外なので、前回の結果を返します（新しく作るのは夜の窓の中。今すぐなら force=true）` : `まだ結果がありません。夜の窓（21:00〜翌7:00）に自動で作ります。今すぐ作るなら force=true を付けて呼んでください`;
  } else if (_job) note = "調べを作っている途中です。前回の結果があればそれを返します";
  const ageMin = saved ? Math.round((Date.now() - new Date(saved.at).getTime()) / 60e3) : null;
  return { ok: true, ready: !!saved, job: jobState(), resultAgeMin: ageMin, note, result: saved ? saved.result : null };
}

/** 管理者の API（GET /api/mccall/rebuild-check）。道具 mochicall_rebuild_check はこの API を呼ぶ */
export function registerMcRebuild(app, { adminOnly }) {
  app.get("/api/mccall/rebuild-check", adminOnly(async (req, res) => {
    const q = req.query || {};
    // force は夜の窓の外でも始める（nightRefuse が見る）。窓の外で force が無ければ前回の結果だけ
    res.json(await rebuildCheck({ fresh: q.fresh, shareMax: q.shareMax, cap: q.cap }, req));
  }));
  // 夜の窓の中で、前回から20時間以上たっていたら、その夜に1回だけ自動で作る（段階2を決める数字を毎晩新しくしておく）
  regNightJob("rebuild-check", "会社のまとめ方の調べ", () => ({ running: !!_job, note: _job ? "作っています" : _last ? `前回 ${_last.at}` : "まだありません" }));
  onNightTick(async () => {
    const k = nightKey(); if (_autoKey === k || _job || !inNight()) return;
    _autoKey = k;
    const s = await readSaved();
    if (!s || Date.now() - new Date(s.at).getTime() > 20 * 3600e3) startJob({});
  });
}
