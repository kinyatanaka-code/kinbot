// マイナビの「会社の印」＝マイナビの社名＋マイナビに載っている問合せ先のメール（2026-12-15 福井さん）
//
// なぜ要るか：社名だけで調べると、同じ名前の別の法人（例：別の県の「株式会社平成」）のマイナビ・公式サイトを拾い、
//   従業員数・採用人数・公式サイトをまちがって入れることがある。マイナビの問合せ先のメールは、その会社の採用担当のアドレスなので、
//   メールのドメイン（@ の後ろ）がリードのメール・Web と同じかで、同じ会社かを見分けられる。
//
// 決まり：
//   ・社名がそろっていて、メールのドメインがリードと同じ → 同じ会社（same）
//   ・社名がそろっていても、ドメインがリードの会社のメール・Web のどれとも違う → 同じ名前の別の会社（other）。その情報は使わない
//   ・マイナビにメールが無い・リードに会社のメールも Web も無い → 分からない（unknown）。今までどおり社名だけで見る
//   フリーメール・プロバイダのメール・採用代行や求人媒体のメールは、会社を見分ける手がかりにならないので数えない
//   （ここで別の会社と言い切ると、そのリードはマイナビの情報を使えなくなる。言い切るのは、手がかりがはっきりしているときだけ）
//
// 文字の扱いは DB を使わない（dev/mcmnid_test.mjs で試す）。DB を読むのは下の leadDomains・mnDomainsOf・markMnOther だけ。
import { companyKeyOf as nameKey } from "./mcmodel_company.js";   // 社名のそろえ方は ckey と同じ（mcsize.js を読むと mcresearch.js と輪になるため、こちらを使う）
//   DB は使うときに読む（媒体の読み取り mcintent_media.js が文字の部品だけを使うので、読み込んだだけで DB の部品を引かないように）
const P = async () => (await import("./db.js")).dbPool();

// 会社を見分ける手がかりにならないメールのドメイン（フリーメール・携帯・プロバイダ）。mcsizeai.js の FREE_MAIL と同じもの＋.or.jp のプロバイダ
//   .ne.jp はプロバイダのことが多いので数えない。.or.jp は病院・社会福祉法人などがよく使う（xxx.or.jp の3つ区切りだけ数える）
const FREE = /^(gmail\.com|googlemail\.com|yahoo\.co\.jp|ymail\.ne\.jp|icloud\.com|me\.com|mac\.com|hotmail\.(com|co\.jp)|outlook\.(com|jp)|live\.(com|jp)|msn\.com|aol\.com|nifty\.com|biglobe\.ne\.jp|ocn\.ne\.jp|so-net\.ne\.jp|docomo\.ne\.jp|ezweb\.ne\.jp|au\.com|softbank\.ne\.jp|i\.softbank\.jp|ybb\.ne\.jp|excite\.co\.jp|zoho\.com|proton\.me|protonmail\.com|infoseek\.jp|mail\.goo\.ne\.jp|.*\.ne\.jp|(.*\.)?plala\.or\.jp|(.*\.)?ccnet\.or\.jp|[^.]+\.[^.]+\.[^.]+\.or\.jp)$/i;
// 求人媒体・採用代行・ATS・うち（ネオキャリア）のドメイン。マイナビの問合せ先にこれが載っていても、その会社のドメインではない
const NOT_ORG = /(^|\.)(mynavi\.jp|mynavi\.co\.jp|rikunabi\.com|recruit\.co\.jp|r-agent\.com|en-japan\.com|en-gage\.net|doda\.jp|indeed\.(com|jp)|wantedly\.com|i-webs\.jp|e2r\.jp|hrmos\.co|jobcan\.(jp|ne\.jp)|herp\.(careers|cloud)|talentio\.com|sonar-ats\.jp|mochica\.jp|neo-career\.co\.jp|c-career\.co\.jp|neocareer\.co\.jp|airwork\.net|arwrk\.net)$/i;

const nk = (s) => String(s ?? "").normalize("NFKC");
// 本文・HTML からメールを拾う（「＠」「(at)」「[at]」の書き方もそろえる）。上限5つ・1つ120字まで（人目に出る値なので長さを切る）
export function mailsIn(text) {
  const s = nk(String(text ?? "").slice(0, 400000)).replace(/\s*[(\[]\s*at\s*[)\]]\s*/gi, "@").replace(/mailto:/gi, " ");
  const out = [];
  for (const m of s.matchAll(/[a-z0-9._%+-]{1,64}@(?:[a-z0-9-]{1,63}\.)+[a-z]{2,24}/gi)) {
    const v = m[0].toLowerCase().replace(/^[._%+-]+/, "");
    if (v.length <= 120 && !out.includes(v)) out.push(v);
    if (out.length >= 5) break;
  }
  return out;
}
// メール・URL・ドメイン → 会社を見分けるのに使えるドメイン（使えなければ ""）
export function orgDomain(v) {
  let s = nk(v).trim().toLowerCase();
  if (!s) return "";
  if (s.includes("@")) s = s.slice(s.lastIndexOf("@") + 1);
  else { try { s = new URL(/^https?:\/\//.test(s) ? s : `http://${s}`).hostname; } catch { return ""; } }
  s = s.replace(/^www\d*\./, "").replace(/\.$/, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$/.test(s)) return "";
  if (FREE.test(s) || NOT_ORG.test(s)) return "";
  return s;
}
// 同じ会社のドメインか（同じか、片方がもう片方の下＝saiyo.abc.co.jp と abc.co.jp）
export const sameOrg = (a, b) => !!a && !!b && (a === b || a.endsWith("." + b) || b.endsWith("." + a));
const uniq = (xs) => [...new Set(xs.filter(Boolean))];
export const orgDomains = (vals) => uniq((vals || []).slice(0, 200).map(orgDomain)).slice(0, 100);

// マイナビの会社とリードが同じ会社か
//   mn   = { name: マイナビの社名（分からなければ ""）, mails: [マイナビのメール] }
//   lead = { name: リードの社名, domains: [リードの会社のメール・Web のドメイン] }
//   返り値 { v: "same"|"other"|"unknown", why, domains: マイナビのメールのドメイン }
export function mnJudge(mn = {}, lead = {}) {
  const domains = orgDomains(mn.mails || []);
  const a = nameKey(mn.name || ""), b = nameKey(lead.name || "");
  //   社名がそろっているか（「山田商事」と「山田商事ホールディングス」のように片方に含まれるものもそろっているとみなす。
  //   ページの見出しが社名でないこともあるので、社名が違うだけでは別の会社と言い切らない）
  const nameOk = a.length < 2 || b.length < 2 || a.includes(b) || b.includes(a);
  if (!domains.length) return { v: "unknown", why: "マイナビに会社のメールが載っていない", domains };
  const mine = orgDomains(lead.domains || []);
  if (!mine.length) return { v: "unknown", why: "リードに会社のメール・Web が無い", domains };
  const hit = domains.find((d) => mine.some((x) => sameOrg(d, x)));
  //   ドメインが同じでも社名が違えば、同じドメインを使うグループの別の会社かもしれないので、同じとは言わない
  if (hit && !nameOk) return { v: "unknown", why: `ドメイン（${hit}）は同じだが社名（${String(mn.name).slice(0, 40)}）が違う（グループの会社かもしれない）`, domains };
  if (hit) return { v: "same", why: `マイナビの問合せ先のメールのドメイン（${hit}）がリードと同じ`, domains };
  return { v: "other", why: `マイナビの問合せ先のメール（${domains.slice(0, 2).join("・")}）とリードのメール・Web（${mine.slice(0, 2).join("・")}）のドメインが違う＝同じ名前の別の会社`, domains };
}
// 公式サイトの候補がマイナビの会社のものか（マイナビのメールのドメインが分からなければ判定しない＝true）
export const siteFitsMn = (site, mnDomains) => {
  const ds = orgDomains(mnDomains || []); if (!ds.length) return true;
  const h = orgDomain(site); return !!h && ds.some((d) => sameOrg(d, h));
};
// マイナビのメールのドメイン → 公式サイトのトップ（採用担当のメールのドメインは、まず会社のドメイン）
export const mnSite = (mnDomains) => { const d = orgDomains(mnDomains || [])[0]; return d ? `https://${d}/` : ""; };

// ───── DB ─────
// その社名の鍵（ckey）のリードが持つ、会社のメール・Web のドメイン（企業調査が検索で見つけたサイトは入れない＝リード自身の手がかりだけ）
//   mc_call_leads の ckey には索引が無いので、マイナビにメールがあったときだけ呼ぶ（呼ぶ回数を絞る）
export async function leadDomains(ckey) {
  if (!ckey) return [];
  const r = await (await P()).query(`SELECT c.info->>'email' AS m, c.info->>'web' AS w FROM mc_call_leads c WHERE c.seg->>'ckey' = $1 LIMIT 50`, [ckey]).catch(() => ({ rows: [] }));
  return orgDomains(r.rows.flatMap((x) => [x.m, x.w]));
}
// 前に読んだマイナビのメールのドメイン（mc_mynavi.data.mailDomains。掲載ありの会社だけ）
export async function mnDomainsOf(ckey) {
  if (!ckey) return [];
  const r = await (await P()).query(`SELECT data->'mailDomains' AS d FROM mc_mynavi WHERE ckey=$1 AND data->>'status' = 'listed'`, [ckey]).catch(() => ({ rows: [] }));
  const d = r.rows[0] && r.rows[0].d; return Array.isArray(d) ? orgDomains(d) : [];
}
// マイナビのメールを残す（同じ会社・分からないとき）／別の会社と分かったら、マイナビの調べを「見つからない」にする
//   「見つからない」にすると、mc_mynavi を読むところ（掲載あり・募集人数・企業ページの URL）がすべて使わなくなる。
//   消さずに、何が別の会社だったかを other・otherUrl に残す（あとで人が確かめられるように）
export async function saveMnMail(ckey, { mails = [], judge = null, url = "" } = {}) {
  if (!ckey) return;
  const domains = judge ? judge.domains : orgDomains(mails);
  if (judge && judge.v === "other") {
    await (await P()).query(`UPDATE mc_mynavi SET data = data || jsonb_build_object('status', 'notfound', 'other', $2::text, 'otherUrl', $3::text, 'mail', $4::text, 'mailDomains', $5::jsonb,
        'note', 'マイナビで見つかったのは同じ名前の別の会社でした', 'checkedAt', now()), at = now() WHERE ckey = $1`,
      [ckey, judge.why, String(url || "").slice(0, 300), mails[0] || "", JSON.stringify(domains)]).catch(() => {});
    //   従業員数の調べ（mcsize.js）がその企業ページを読みに行かないようにする（まだ読んでいない分だけ）
    const id = (String(url).match(/corp(?:Id=)?(\d+)/) || [])[1];
    if (id) await (await P()).query(`UPDATE mc_size SET mynavi_id = NULL WHERE ckey = $1 AND mynavi_id = $2 AND mynavi_at IS NULL`, [ckey, id]).catch(() => {});
    return;
  }
  if (!mails.length) return;
  await (await P()).query(`UPDATE mc_mynavi SET data = data || jsonb_build_object('mail', $2::text, 'mailDomains', $3::jsonb, 'mailMatch', $4::text) WHERE ckey = $1 AND data->>'status' = 'listed'`,
    [ckey, mails[0], JSON.stringify(domains), judge ? judge.v : "unknown"]).catch(() => {});
}
