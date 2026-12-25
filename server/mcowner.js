// ===== 会社の所有者を1つにする（2026-12-22 福井さん「MOCHICALL所有者とか kinbot 所有者とかいらない。所有者概念は一つだけに」→「統合して」） =====
//
// なぜ：所有者の印が、MOCHICALL の担当（mc_call_leads.assigned_to・メール）、リスト管理の割り振り（mochica_bales_rows.assign_name・名前）、
//   追加した印（mochica_bales_handoff）、BALES の所有者（取り込んだ古い値）に分かれ、画面ごとに見る順が違って、同じ会社の持ち主が別の人に出ていた。
//
// 決まり（正本は mc_owner の1つ。会社の番号 mc_company_row ごとに1人。番号のまだ無い行は、番号が付くまで行ごと）：
//   ・前からある列は「写し」。書く場所が約40か所に散らばっていて1つずつ直すと必ず漏れるので、DB の決まり（トリガー）が受ける：
//     だれかの印が付いたら、その人を会社の所有者にし、同じ会社のほかの印が別の人ならその人にそろえる（最後に決めた操作が正）。
//     印が外れたら、同じ行のリードの担当も外し、会社に印が1つも残らなければ所有者なしにする。
//     MOCHICALL で担当を外したとき（管理者の操作）は、その会社の印を全部外す。
//   ・BALES の所有者は見ない。いまの持ちが消えないよう、切り替えるときに所有者として書き写す。
//   ・読む側（かける・探してかける・リスト管理・補充・配る）は db.js mcBalesOwnerIndex を通して正本を見る。
//   ・対象はリスト管理の行に結びついたリード（src='bales'）。顧客リスト（CS）・キャリミキ・行の無いリードは、印が assigned_to の1つだけなので触らない。
//   ・配った記録（mochica_bales_hold）は「いつ自動で配ったか」の記録で、所有者の印としては読まない。
//
// 食い違いの決め方（切り替えるとき・夜の点検）：
//   1. 人が決めた掛け直しの約束がある会社は、その人（追いかけをはがさない決まり）
//   2. 外さない・移さない会社（コネクト情報・ジャッジ・ナーチャリング・追いかけ・アポ済み・今日かけた）は、いま追っている人（MOCHICALL の担当。
//      担当のリードが無い行は割り振りの人）。2026-12-25 福井さん「追っている人が割り振りの人と違うときは、追っている人を優先」
//   3. 最後に決めた操作の人  4. BALES の所有者（切り替えるときだけ）
//   未割り振りに戻した行（__none__）に残っていた MOCHICALL の担当は、戻したあとに付いたと分かるものと、2. の会社以外は外す。
//   2. の見方は db.js mcKeepOf の1か所（ここには持たない）。
//   福井さんが決めた会社（下の DECIDED・PICKED）は 1〜4 より先。アカウントの無い人（FREE）が持ち主になる会社は、未割り振りに戻す。
//   守る会社が1社でも外れるか、追っている人から別の人へ移るなら、切り替えは何も書かずに止まる（下見の guard）。
//   同じ会社を2人が追っているときは片方を選ぶしかないので、だれにするかを pick（会社の鍵 → 名前）で人が決めたものだけ通す。
//
// 既定は下見（何も書かない）。confirm で書いて切り替える。書いた中身は mc_owner_log に残し、undo で戻せる（あとで人が変えたものは戻さない）。
// 環境変数 MC_OWNER_ONE_OFF=1 で、読み方もトリガーも前の動きに戻る。AI・有料の API は使わない。
import { dbPool, saveSettings, mcBalesMainKey, mcBalesMainCol, BALES_NONE, mcOwnerIndexReset, ownerAliasMap, listUsers, MC_FREED_DUP, mcKeepOf } from "./db.js";
import { ownerOne, setOwnerOne } from "./mcmodel_owner.js";
import { onNightTick, nightKey, inNight, jstHourNow } from "./mcnight.js";
import { ensureCompanyTables } from "./mccompany.js";

//   2026-12-25 福井さんの決め（切り替えるときの1回だけ使う。切り替えたあとに人が変えたものは戻さない）
//     DECIDED＝2人が追っていて決めきれなかった8社は趙さん。会社の番号は手元で分からないので社名で当てる。
//       同じ社名の別の会社へ広げないよう、趙さんの印がある会社だけに当て、印の無い同じ社名は下見の same に出して人が見る
//     FREE＝大沢さんは kinbot のアカウントが無く、持ち主にしてもだれの「かける」にも出ないため、未割り振りに戻す
export const DECIDED = { who: "趙", cos: ["ケンコーマヨネーズ", "日本システム開発", "太平洋工業", "シンフォニアエンジニアリング", "武田メガネ", "サタケ", "オートバックス関西販売", "アビタシオン"] };
export const FREE = ["大沢 瑛太"];
//   PICKED＝2人が追っていて残っていた17社を、福井さんが1社ずつ決めたもの（2026-12-25）。別の会社かもしれないもの（愛誠会・ニッポー・DAIWA・トラストライフ）も分けずに1人にする。
//     同じ社名の別の会社が多い（ネットワーク・ニッポーなど）ので、本番の下見で確かめた会社の番号で当てる。番号の中身が変わっていたら（社名が合わない）、
//     知らない会社の持ち主を変えないよう切り替えを止める。決めた人がもう追っていなくても、この決めを使う
export const PICKED = {
  c20080: ["愛誠会", "重永 浩汰"], c4841: ["千葉県福祉援護会", "足立"], c26142: ["邑楽館林農業協同組合", "小賀坂"], c2656: ["日本工営都市空間", "趙"],
  c4948: ["ニッポー", "重永 浩汰"], c144262: ["DAIWA", "内藤 賴郁亜"], c10212: ["技研製作所", "小賀坂"], c3046: ["中山組", "内藤 賴郁亜"], c15488: ["東亜工業", "森康晴"],
  c3897: ["ネットワーク", "足立"], c37229: ["鳥取西部農業協同組合", "足立"], c30141: ["トラストライフ", "小賀坂"], c37020: ["大東建託リーシング", "内藤 賴郁亜"],
  c7346: ["オティックス", "小賀坂"], c7440: ["ジャノメ", "小賀坂"], c4441: ["児湯食鳥", "小賀坂"], c5631: ["鎌田建設", "重永 浩汰"],
  //   愛誠会の3つ目のリード（20246）。会社の番号がまだ付いていない行で、上の番号では当たらないため行の鍵で当てる
  "rbales:すべてのリード|c532320ebdb771a3775059d3ab7eb218c6359713": ["愛誠会", "重永 浩汰"],
};
const coKey = (s) => String(s || "").normalize("NFKC").replace(/株式会社|\(株\)|㈱|[\s　]+/g, "");
const P = () => dbPool();
const KEY = "mcOwnerOne", HUMAN = "記録した人が決めた時刻";   // db.js MC_WHY_HUMAN と同じ
const CHUNK = 500;
const fold = (s) => String(s || "").replace(/[\s　]+/g, "");
const low = (s) => String(s || "").trim().toLowerCase();
const ms = (t) => { const v = t ? new Date(t).getTime() : NaN; return Number.isFinite(v) ? v : 0; };
const off = () => process.env.MC_OWNER_ONE_OFF === "1";
const bad = (msg, code) => Object.assign(new Error(msg), { code });

// ---- 表 ----
let _tables = null;
function ensure() {
  if (!_tables) _tables = (async () => {
    await ensureCompanyTables();
    await P().query(`CREATE TABLE IF NOT EXISTS mc_owner (k TEXT PRIMARY KEY, cid BIGINT, lk TEXT, rk TEXT, name TEXT NOT NULL, email TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now(), why TEXT)`);
    await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_owner_cid ON mc_owner (cid)`);
    //   f＝人を引く鍵（空白を外した名前の書き方・メール）。「趙」「趙彩娟」とメールが同じ1人に当たる
    await P().query(`CREATE TABLE IF NOT EXISTS mc_owner_person (f TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT)`);
    await P().query(`CREATE TABLE IF NOT EXISTS mc_owner_meta (id INT PRIMARY KEY, live BOOLEAN NOT NULL DEFAULT false, err TEXT, err_at TIMESTAMPTZ, err_n INT NOT NULL DEFAULT 0)`);
    await P().query(`INSERT INTO mc_owner_meta (id) VALUES (1) ON CONFLICT DO NOTHING`);
    await P().query(`CREATE TABLE IF NOT EXISTS mc_owner_log (id BIGSERIAL PRIMARY KEY, run_id TEXT NOT NULL, kind TEXT NOT NULL, l TEXT, k TEXT, lead_id INT, old JSONB, new JSONB, at TIMESTAMPTZ NOT NULL DEFAULT now(), by_email TEXT)`);
    await P().query(`CREATE INDEX IF NOT EXISTS ix_mc_owner_log_run ON mc_owner_log (run_id, kind)`);
  })().catch((e) => { _tables = null; throw e; });
  return _tables;
}

// MOCHICALL のリードのうち、所有者の印として見るもの（終わった・重複・閉じたリスト・キャリミキは見ない）
const ACTIVE = (c) => `${c}.src = 'bales' AND NOT ${c}.done AND ${c}.dup_of IS NULL
  AND EXISTS (SELECT 1 FROM mc_call_lists zl WHERE zl.id = ${c}.list_id AND NOT COALESCE(zl.closed, false) AND zl.product IS DISTINCT FROM 'careermixer')`;
const CHASE = (c) => `(${c}.next_at IS NOT NULL AND ${c}.next_why = '${HUMAN}')`;
const F = (x) => `regexp_replace(COALESCE(${x},''), '[[:space:]　]+', '', 'g')`;
const LK = (c) => `split_part(${c}.src_key, '|', 1)`, RK = (c) => `substr(${c}.src_key, length(split_part(${c}.src_key, '|', 1)) + 2)`;
const HAS = (x) => `COALESCE(${x},'') NOT IN ('', '${BALES_NONE}')`;

// ---- トリガー ----
async function installFns() {
  const q = (s) => P().query(s);
  // 会社の行の一覧（番号があれば同じ番号の「いまの取り込み」の行ぜんぶ、無ければその行だけ）
  await q(`CREATE OR REPLACE FUNCTION mc_owner_rows(p_l text, p_k text) RETURNS TABLE(l text, k text, c bigint) LANGUAGE sql STABLE AS $f$
    WITH me AS (SELECT m.company_id AS c FROM mochica_bales_rows r JOIN mc_company_row m ON m.row_id = r.id WHERE r.list_key = p_l AND r.row_key = p_k LIMIT 1)
    SELECT r.list_key, r.row_key, me.c FROM me JOIN mc_company_row m ON m.company_id = me.c JOIN mochica_bales_rows r ON r.id = m.row_id
      WHERE (r.list_key = p_l AND r.row_key = p_k) OR EXISTS (SELECT 1 FROM mochica_bales_lists zl WHERE zl.list_key = r.list_key AND zl.run_at = r.run_at)
    UNION ALL SELECT p_l, p_k, NULL::bigint WHERE NOT EXISTS (SELECT 1 FROM me) $f$`);
  // 所有者を決めて、同じ会社の印をその人にそろえる。書き方だけ違う名前（「岩浪大己」と「岩浪 大己」）もそろえる（片方の書き方で数える・全部外すときに漏れないように）
  await q(`CREATE OR REPLACE FUNCTION mc_owner_put(p_l text, p_k text, p_n text, p_e text, p_why text) RETURNS void LANGUAGE plpgsql AS $f$
    DECLARE v_n text; v_e text; v_c bigint; v_ls text[]; v_ks text[]; v_key text;
    BEGIN
      SELECT p.name, p.email INTO v_n, v_e FROM mc_owner_person p WHERE p.f IN (${F("p_n")}, lower(NULLIF(p_e,''))) ORDER BY (p.f = ${F("p_n")}) DESC LIMIT 1;
      IF v_n IS NULL THEN v_n := COALESCE(NULLIF(btrim(p_n),''), lower(NULLIF(p_e,''))); v_e := lower(NULLIF(p_e,'')); END IF;
      IF v_n IS NULL THEN RETURN; END IF;
      SELECT max(x.c), array_agg(x.l), array_agg(x.k) INTO v_c, v_ls, v_ks FROM mc_owner_rows(p_l, p_k) x;
      v_key := CASE WHEN v_c IS NOT NULL THEN 'c' || v_c ELSE 'r' || p_l || '|' || p_k END;
      INSERT INTO mc_owner (k, cid, lk, rk, name, email, at, why) VALUES (v_key, v_c, p_l, p_k, v_n, v_e, now(), p_why)
        ON CONFLICT (k) DO UPDATE SET name = EXCLUDED.name, email = EXCLUDED.email, at = EXCLUDED.at, why = EXCLUDED.why
        WHERE mc_owner.name IS DISTINCT FROM EXCLUDED.name OR mc_owner.email IS DISTINCT FROM EXCLUDED.email;
      UPDATE mochica_bales_rows r SET assign_name = v_n, assign_email = v_e FROM unnest(v_ls, v_ks) AS x(l, k)
        WHERE r.list_key = x.l AND r.row_key = x.k AND ${HAS("r.assign_name")} AND r.assign_name <> v_n;
      UPDATE mochica_bales_handoff h SET member = v_n, email = v_e FROM unnest(v_ls, v_ks) AS x(l, k)
        WHERE h.list_key = x.l AND h.row_key = x.k AND h.member <> v_n;
      UPDATE mc_call_leads c SET assigned_to = v_e FROM unnest(v_ls, v_ks) AS x(l, k)
        WHERE c.src_key = x.l || '|' || x.k AND ${ACTIVE("c")} AND c.assigned_to IS NOT NULL AND lower(c.assigned_to) IS DISTINCT FROM v_e;
    END $f$`);
  // 印が外れたあと：会社に残っている印を見て、無ければ所有者なしにする
  await q(`CREATE OR REPLACE FUNCTION mc_owner_recalc(p_l text, p_k text) RETURNS void LANGUAGE plpgsql AS $f$
    DECLARE v_c bigint; v_ls text[]; v_ks text[]; v_n text; v_e text;
    BEGIN
      SELECT max(x.c), array_agg(x.l), array_agg(x.k) INTO v_c, v_ls, v_ks FROM mc_owner_rows(p_l, p_k) x;
      SELECT z.n, z.e INTO v_n, v_e FROM (
        SELECT 1 AS o, r.assign_name AS n, r.assign_email AS e FROM unnest(v_ls, v_ks) AS x(l, k) JOIN mochica_bales_rows r ON r.list_key = x.l AND r.row_key = x.k WHERE ${HAS("r.assign_name")}
        UNION ALL SELECT 2, h.member, h.email FROM unnest(v_ls, v_ks) AS x(l, k) JOIN mochica_bales_handoff h ON h.list_key = x.l AND h.row_key = x.k
          JOIN mochica_bales_rows r ON r.list_key = x.l AND r.row_key = x.k WHERE COALESCE(r.assign_name,'') = '' AND COALESCE(h.member,'') <> ''
        UNION ALL SELECT 3, NULL, c.assigned_to FROM unnest(v_ls, v_ks) AS x(l, k) JOIN mc_call_leads c ON c.src_key = x.l || '|' || x.k WHERE ${ACTIVE("c")} AND c.assigned_to IS NOT NULL
      ) z ORDER BY z.o LIMIT 1;
      IF FOUND THEN PERFORM mc_owner_put(p_l, p_k, v_n, v_e, 'recalc');
      ELSE DELETE FROM mc_owner WHERE k = CASE WHEN v_c IS NOT NULL THEN 'c' || v_c ELSE 'r' || p_l || '|' || p_k END; END IF;
    END $f$`);
  // 決まりが失敗しても、元の書き込み（架電・割り振り）は止めない。失敗は mc_owner_meta に残し、夜の点検で直す。
  //   mc.owner_skip＝切り替え・点検のまとめ書き（自分で全部そろえて書くので動かさない）。pg_trigger_depth＝そろえる書き込みで自分をもう一度呼ばない
  const wrap = (body) => `DECLARE v_l text; v_k text;
    BEGIN
      IF pg_trigger_depth() > 1 OR COALESCE(current_setting('mc.owner_skip', true), '') = '1' OR NOT EXISTS (SELECT 1 FROM mc_owner_meta WHERE id = 1 AND live) THEN RETURN NULL; END IF;
      BEGIN ${body}
      EXCEPTION WHEN OTHERS THEN UPDATE mc_owner_meta SET err = left(SQLERRM, 300), err_at = now(), err_n = err_n + 1 WHERE id = 1;
      END;
      RETURN NULL;
    END`;
  await q(`CREATE OR REPLACE FUNCTION mc_owner_row_trg_fn() RETURNS trigger LANGUAGE plpgsql AS $f$ ${wrap(`
      IF ${HAS("NEW.assign_name")} THEN
        PERFORM mc_owner_put(NEW.list_key, NEW.row_key, NEW.assign_name, NEW.assign_email, 'row');
      ELSIF TG_OP = 'UPDATE' THEN
        UPDATE mc_call_leads c SET assigned_to = NULL WHERE c.src_key = NEW.list_key || '|' || NEW.row_key AND ${ACTIVE("c")} AND c.assigned_to IS NOT NULL
          AND (NEW.assign_name = '${BALES_NONE}' OR NOT ${CHASE("c")});
        PERFORM mc_owner_recalc(NEW.list_key, NEW.row_key);
      END IF;`)} $f$`);
  await q(`CREATE OR REPLACE FUNCTION mc_owner_ho_trg_fn() RETURNS trigger LANGUAGE plpgsql AS $f$ ${wrap(`
      IF TG_OP = 'DELETE' THEN PERFORM mc_owner_recalc(OLD.list_key, OLD.row_key);
      ELSIF COALESCE(NEW.member,'') <> '' AND NOT EXISTS (SELECT 1 FROM mochica_bales_rows r WHERE r.list_key = NEW.list_key AND r.row_key = NEW.row_key AND r.assign_name = '${BALES_NONE}')
        THEN PERFORM mc_owner_put(NEW.list_key, NEW.row_key, NEW.member, NEW.email, 'handoff'); END IF;`)} $f$`);
  await q(`CREATE OR REPLACE FUNCTION mc_owner_lead_trg_fn() RETURNS trigger LANGUAGE plpgsql AS $f$ ${wrap(`
      IF NEW.src = 'bales' AND position('|' in NEW.src_key) > 1 AND EXISTS (SELECT 1 FROM mc_call_leads c WHERE c.id = NEW.id AND ${ACTIVE("c")}) THEN
        v_l := ${LK("NEW")}; v_k := ${RK("NEW")};
        IF COALESCE(NEW.assigned_to,'') <> '' THEN
          PERFORM mc_owner_put(v_l, v_k, NULL, NEW.assigned_to, 'lead');
          UPDATE mochica_bales_rows r SET assign_name = o.name, assign_email = o.email FROM mc_owner o
            WHERE r.list_key = v_l AND r.row_key = v_k AND NOT (${HAS("r.assign_name")})
              AND o.k = COALESCE((SELECT 'c' || m.company_id FROM mc_company_row m WHERE m.row_id = r.id), 'r' || v_l || '|' || v_k);
        ELSIF TG_OP = 'UPDATE' THEN
          UPDATE mochica_bales_rows r SET assign_name = '${BALES_NONE}', assign_email = NULL FROM mc_owner_rows(v_l, v_k) x
            WHERE r.list_key = x.l AND r.row_key = x.k AND ${HAS("r.assign_name")};
          DELETE FROM mochica_bales_handoff h USING mc_owner_rows(v_l, v_k) x WHERE h.list_key = x.l AND h.row_key = x.k;
          UPDATE mc_call_leads c SET assigned_to = NULL FROM mc_owner_rows(v_l, v_k) x WHERE c.src_key = x.l || '|' || x.k AND ${ACTIVE("c")} AND c.assigned_to IS NOT NULL;
          PERFORM mc_owner_recalc(v_l, v_k);
        END IF;
      END IF;`)} $f$`);
}
// 担当の列が変わったときだけ動く（取り込み・点数の計算などでは動かない）
const TRG = [
  ["mc_owner_row_u", "mochica_bales_rows", `AFTER UPDATE OF assign_name ON mochica_bales_rows FOR EACH ROW WHEN (OLD.assign_name IS DISTINCT FROM NEW.assign_name) EXECUTE FUNCTION mc_owner_row_trg_fn()`],
  ["mc_owner_row_i", "mochica_bales_rows", `AFTER INSERT ON mochica_bales_rows FOR EACH ROW WHEN (NEW.assign_name IS NOT NULL) EXECUTE FUNCTION mc_owner_row_trg_fn()`],
  ["mc_owner_ho", "mochica_bales_handoff", `AFTER INSERT OR UPDATE OF member OR DELETE ON mochica_bales_handoff FOR EACH ROW EXECUTE FUNCTION mc_owner_ho_trg_fn()`],
  ["mc_owner_lead_u", "mc_call_leads", `AFTER UPDATE OF assigned_to ON mc_call_leads FOR EACH ROW WHEN (OLD.assigned_to IS DISTINCT FROM NEW.assigned_to) EXECUTE FUNCTION mc_owner_lead_trg_fn()`],
  ["mc_owner_lead_i", "mc_call_leads", `AFTER INSERT ON mc_call_leads FOR EACH ROW WHEN (NEW.assigned_to IS NOT NULL) EXECUTE FUNCTION mc_owner_lead_trg_fn()`],
];
async function installTriggers() {
  await installFns();
  for (const [name, tbl, body] of TRG) {
    if ((await P().query(`SELECT 1 FROM pg_trigger WHERE tgname = $1 AND tgrelid = to_regclass($2) AND NOT tgisinternal`, [name, tbl])).rowCount) continue;
    // 付ける一瞬だけ書き込みを待たせる。長い取り込みの最中は5秒であきらめて理由を返す（途中まで付いても、live を立てるまでは何もしない）
    const c = await P().connect();
    try { await c.query("BEGIN"); await c.query("SET LOCAL lock_timeout = '5s'"); await c.query(`CREATE TRIGGER ${name} ${body}`); await c.query("COMMIT"); }
    catch (e) { await c.query("ROLLBACK").catch(() => {}); throw new Error(`決まりを付けられませんでした（取り込み中かもしれません。少し待ってもう一度）：${e.message}`); } finally { c.release(); }
  }
}

// ---- 人（名前の書き方とメールを1人に結ぶ） ----
//   _owners＝今日の分で使っている結びつき（mccall.js handoverOwners：所有者の書き方 → メール）
let _owners = null;
async function people(vals) {
  const users = (await listUsers().catch(() => [])).filter((u) => u && u.email).map((u) => ({ e: low(u.email), n: String(u.name || u.email) }));
  const own = _owners ? await _owners().catch(() => new Map()) : new Map();
  const byF = new Map(), canon = new Map(), old = (await P().query(`SELECT f, name, email FROM mc_owner_person`)).rows;
  for (const [n, e] of own) if (e && !canon.has(low(e))) canon.set(low(e), String(n));
  const cnt = new Map(); for (const v of vals) cnt.set(v, (cnt.get(v) || 0) + 1);
  const alias = ownerAliasMap([...cnt.keys()], users.map((u) => u.n));
  const dupName = new Set(users.map((u) => fold(u.n)).filter((f, i, a) => a.indexOf(f) !== i));   // 同じ名前の人が2人いたら、名前では当てない
  for (const u of users) {
    const f = fold(u.n), forms = dupName.has(f) ? [] : [...(alias.get(f) || [f])];
    if (!canon.has(u.e)) {   // 今日の分の結びつきに無い人：いちばん多く使われている書き方、無ければ kinbot の名前
      const best = [...cnt].filter(([v]) => forms.includes(fold(v))).sort((a, b) => b[1] - a[1])[0];
      canon.set(u.e, best ? best[0] : u.n);
    }
    const p = { name: canon.get(u.e), email: u.e };
    byF.set(u.e, p); for (const x of [fold(p.name), ...forms]) if (x && !byF.has(x)) byF.set(x, p);
  }
  for (const [n, e] of own) if (e) byF.set(fold(n), { name: canon.get(low(e)), email: low(e) });
  //   前に当てた書き方は残す（書き方をそろえたあとは、名字だけの書き方が一覧に無くなって別名を作れないため）。メールが今もある人だけ
  for (const x of old) if (!byF.has(x.f) && x.email && byF.has(x.email)) byF.set(x.f, byF.get(x.email));
  //   同じ名前のアカウントが2つある人は、メールが分かっていればそのメールの方（名前だけで当てると、もう片方のアカウントへ書き換わるため。2026-12-25）
  const same = (name, email) => { const p = email ? byF.get(low(email)) : null; return p && fold(p.name) === fold(name) ? p : null; };
  const of = (name, email) => same(name, email) || byF.get(fold(name)) || byF.get(low(email)) || (String(name || "").trim() ? { name: String(name).trim(), email: low(email) || null } : email ? { name: low(email), email: low(email) } : null);
  return { byF, of };
}
async function savePeople(pp) {
  const e = [...pp.byF].filter(([f, p]) => f && p && p.name);
  await P().query(`INSERT INTO mc_owner_person (f, name, email) SELECT * FROM unnest($1::text[], $2::text[], $3::text[])
    ON CONFLICT (f) DO UPDATE SET name = EXCLUDED.name, email = EXCLUDED.email WHERE mc_owner_person.name IS DISTINCT FROM EXCLUDED.name OR mc_owner_person.email IS DISTINCT FROM EXCLUDED.email`,
  [e.map((x) => x[0]), e.map((x) => x[1].name), e.map((x) => x[1].email)]);
}

// ---- いまの印を全部読んで、会社ごとに1人を決める（書かない） ----
//   first＝切り替える前（BALES の所有者も読む。担当を外した会社の、重複で隠した行に残る BALES の所有者は読まない＝外した人に戻さない。db.js MC_FREED_DUP）
async function readMarks(first) {
  const listKey = await mcBalesMainKey(), col = listKey ? await mcBalesMainCol(listKey) : "";
  if (!listKey || !col) throw bad("リスト管理の主のリストが見つかりません", 404);
  const args = first ? [listKey, col] : [];
  const rows = (await P().query(`SELECT r.list_key AS l, r.row_key AS k, m.company_id::text AS c, r.assign_name AS an, r.assign_email AS ae, r.assign_prev AS pv, ${first ? "r.data->>'companyName'" : "NULL"} AS cn,
      ${first ? `CASE WHEN r.list_key = $1 AND NOT ${MC_FREED_DUP} THEN NULLIF(btrim(r.data->>$2),'') END` : "NULL"} AS bo, h.member AS hm, h.email AS he, h.added_at AS hat, d.member AS dm, d.added_at AS dat
    FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at
      LEFT JOIN mc_company_row m ON m.row_id = r.id
      LEFT JOIN mochica_bales_handoff h ON h.list_key = r.list_key AND h.row_key = r.row_key
      LEFT JOIN mochica_bales_hold d ON d.list_key = r.list_key AND d.row_key = r.row_key
    WHERE COALESCE(r.assign_name,'') <> '' OR h.member IS NOT NULL${first ? ` OR (r.list_key = $1 AND btrim(COALESCE(r.data->>$2,'')) <> '')` : ""}`, args)).rows;
  const mv = (await P().query(`SELECT to_regclass('mc_lead_moves') IS NOT NULL AS y`)).rows[0].y;
  const leads = (await P().query(`SELECT c.id, ${LK("c")} AS l, ${RK("c")} AS k, c.company, m.company_id::text AS c, lower(c.assigned_to) AS e, ${CHASE("c")} AS chase, c.today_day::text AS today_day, c.handover_at, c.created_at, c.next_at, c.last_at,
      (r.id IS NOT NULL) AS cur, r.assign_name AS an, r.assign_prev->>'at' AS pat,
      ${mv ? `(SELECT max(x.decided_at) FROM mc_lead_moves x WHERE x.lead_id = c.id AND x.status = 'ok' AND lower(x.to_email) = lower(c.assigned_to))` : "NULL::timestamptz"} AS mvat,
      CASE WHEN c.assigned_to IS NULL THEN (SELECT lower(g.caller) FROM mc_call_logs g WHERE g.lead_id = c.id AND NOT g.undone ORDER BY g.created_at DESC LIMIT 1) END AS lastc
    FROM mc_call_leads c
      LEFT JOIN (SELECT r0.id, r0.list_key, r0.row_key, r0.assign_name, r0.assign_prev FROM mochica_bales_rows r0 JOIN mochica_bales_lists l0 ON l0.list_key = r0.list_key AND l0.run_at = r0.run_at) r
        ON r.list_key = ${LK("c")} AND r.row_key = ${RK("c")}
      LEFT JOIN mc_company_row m ON m.row_id = r.id
    WHERE ${ACTIVE("c")} AND position('|' in c.src_key) > 1 AND (c.assigned_to IS NOT NULL OR ${CHASE("c")})`)).rows;
  return { listKey, col, rows, leads };
}
const keyOf = (x) => (x.c ? `c${x.c}` : `r${x.l}|${x.k}`);
//   守る会社かを調べる行：持ち主の印が2人以上に分かれている会社と、未割り振りに戻した行に担当が残っている会社だけ
//   （ほかの会社は持ち主が変わらない。全部の行を調べると下見が重くなるため）
function keepTargets({ rows, leads }, of) {
  const G = new Map(), add = (x, n, hit) => { const k = keyOf(x); let y = G.get(k); if (!y) G.set(k, y = { n: new Set(), ps: new Map(), hit: false }); y.ps.set(`${x.l}|${x.k}`, { l: x.l, k: x.k }); if (n) y.n.add(n); if (hit) y.hit = true; };
  const nm = (p) => (p ? p.name : "");
  for (const r of rows) add(r, r.an === BALES_NONE ? "" : nm(r.an ? of(r.an, r.ae) : r.hm ? of(r.hm, r.he) : r.bo ? of(r.bo) : null), false);
  for (const c of leads) { const e = c.e || c.lastc; add(c, e ? nm(of("", e)) : "", c.an === BALES_NONE); }
  return [...G.values()].filter((y) => y.hit || y.n.size > 1).flatMap((y) => [...y.ps.values()]);
}
/** 印 → 会社ごとの所有者と、書き直すもの（計算だけ。試験で直接呼ぶ）
 *  keep＝守る理由（"l|k" → [理由]。db.js mcKeepOf）。first＝切り替えるとき（夜の点検では、未割り振りに戻した行の担当を守る印で付け直さない。
 *  切り替えたあとは「外した」が最後の操作なので）。DECIDED・FREE も first のときだけ。pick＝2人が追っている会社で、人が決めた持ち主（会社の鍵 → 名前） */
export function planOwners({ rows, leads }, of, prevAt = new Map(), { keep = new Map(), first = true, pick = {} } = {}) {
  const G = new Map(), g = (k) => { let x = G.get(k); if (!x) G.set(k, x = { cand: [], rows: [], leads: [], hold: [] }); return x; };
  const kp = (x) => keep.get(`${x.l}|${x.k}`) || null;
  const has = (n) => !!n && n !== BALES_NONE;
  const day = (d) => (d ? ms(`${String(d).slice(0, 10)}T00:00:00+09:00`) : 0);
  const lead1 = new Set(leads.filter((c) => c.e || c.lastc).map((c) => `${c.l}|${c.k}`));
  for (const r of rows) {
    const x = g(keyOf(r)); x.rows.push(r);
    if (r.an === BALES_NONE) continue;   // 未割り振りに戻した行は、残っている印・BALES の所有者を数えない
    const a = r.an ? of(r.an, r.ae) : r.hm ? of(r.hm, r.he) : null;
    if (a) {
      const same = (n) => !!n && (of(n) || {}).name === a.name;
      //   守る会社で、追っているリードが無い行は、割り振りの人を守る（リードがあれば下でその担当を守る）
      const w = kp(r), solo = w && !lead1.has(`${r.l}|${r.k}`), at = Math.max(1, same(r.hm) ? ms(r.hat) : 0, same(r.dm) ? ms(r.dat) : 0);
      x.cand.push({ p: a, pr: solo ? PR.keep : PR.op, at, src: "row" }); if (solo) x.hold.push({ p: a, why: w, l: r.l, k: r.k });
    } else if (r.bo) x.cand.push({ p: of(r.bo), pr: PR.bales, at: kp(r) ? 1 : 0, src: "bales", keep: !!kp(r) && !lead1.has(`${r.l}|${r.k}`) });
  }
  for (const c of leads) {
    const x = g(keyOf(c)); x.leads.push(c);
    const e = c.e || c.lastc; if (!e) continue;
    const said = Math.max(ms(c.mvat), day(c.today_day), ms(c.handover_at));
    const why = kp(c) || (c.chase ? ["promise"] : null), old = !c.chase && c.an === BALES_NONE && !(ms(c.pat) && said > ms(c.pat));
    if (old && !(why && first)) { c.stale = true; continue; }
    const p = of("", e); if (why) x.hold.push({ p, why, l: c.l, k: c.k, id: c.id, none: old });
    x.cand.push({ p, pr: c.chase ? PR.chase : why ? PR.keep : PR.op, at: c.chase ? ms(c.next_at) : why ? Math.max(1, said, ms(c.last_at)) : Math.max(1, said, ms(c.created_at)), src: c.chase ? "chase" : why ? "keep" : "lead" });
  }
  const owners = new Map(), W = { rows: [], prev: [], ho: [], leads: [] }, conflicts = [], per = new Map(), kept = [], split = [], pickBad = [], twins = [], freed = [], decided = []; let oldOnly = 0;
  const dw = first ? of(DECIDED.who) : null, dcos = new Set(DECIDED.cos.map(coKey)), isFree = (p) => first && !!p && !p.email && FREE.some((n) => fold(n) === fold(p.name));
  const cnt = (n) => { let y = per.get(n); if (!y) per.set(n, y = { who: n, after: 0, got: 0, lost: 0 }); return y; };
  for (const [k, x] of G) {
    const pa = prevAt.get(k); if (pa) for (const c of x.cand) if (c.pr === PR.op && c.p.name === pa.name) c.at = Math.max(c.at, ms(pa.at));
    x.cand.sort((a, b) => b.pr - a.pr || b.at - a.at);
    const was = [...new Set(x.cand.map((c) => `${c.p.name}（${c.src}）`))];
    //   アカウントの無い人が持ち主になる会社：いま追っているほかの人がいればその人、いなければ未割り振りに戻す
    let free = false;
    if (x.cand[0] && isFree(x.cand[0].p)) {
      const rest = x.cand.filter((c) => !isFree(c.p)); x.hold = x.hold.filter((h) => !isFree(h.p));
      free = !x.hold.length; x.cand = free ? [] : rest;
      freed.push({ k, co: coOf(x), was, to: free ? "" : rest[0].p.name });
    }
    //   福井さんが決めた会社（pick で別の人を渡したときは pick が先）
    let di = -1;
    if (first && dcos.has(coKey(coOf(x)))) {
      di = pick[k] ? -1 : x.cand.findIndex((c) => c.p.name === dw.name); if (di > 0) x.cand.unshift(...x.cand.splice(di, 1));
      if (was.length) decided.push({ k, co: coOf(x), was, to: x.cand[0] ? x.cand[0].p.name : "", ok: di >= 0 });
    }
    //   1社ずつ決めた会社：追っている人の中にいなくてもその人にする。社名が合わない・メールの分からない人なら、当てずに止める
    if (first && PICKED[k] && !pick[k]) {
      const p = of(PICKED[k][1]), good = !!(p && p.email) && coKey(coOf(x)).includes(coKey(PICKED[k][0]));
      if (good) {
        di = x.cand.findIndex((c) => c.p.name === p.name); const at = Math.max(1, ...x.cand.map((c) => c.at));
        x.cand.unshift(di >= 0 ? x.cand.splice(di, 1)[0] : { p, pr: PR.op, at, src: "pick" }); di = 0;
      } else pickBad.push(k);
      decided.push({ k, co: coOf(x), was, to: x.cand[0] ? x.cand[0].p.name : "", want: PICKED[k][1], ok: good,
        //   同じ会社のほかの人のリードも寄るかを、下見で1件ずつ見られるように（約束・追いかけの日付は書き換えないので、担当だけが変わる）
        leads: x.leads.map((c) => ({ id: c.id, from: c.e ? of("", c.e).name : "", next: c.next_at || null, chase: !!c.chase })) });
    }
    //   2人が追っている会社：人が決めた持ち主がいればその人（追っている人の中から選ぶ。書き方が違う・もう追っていない名前なら通さない）
    const hs = [...new Set(x.hold.map((h) => h.p.name))], want = hs.length > 1 && pick[k] ? of(pick[k]) : null, wi = want ? x.cand.findIndex((c) => c.p.name === want.name && hs.includes(want.name)) : -1;
    if (wi > 0) x.cand.unshift(...x.cand.splice(wi, 1)); else if (want && wi < 0) pickBad.push(k);
    const fixed = di >= 0 || wi >= 0;   // 人が決めた会社（追っている人から移っても、切り替えを止めない）
    const top = x.cand[0], w = top ? top.p : null, names = [...new Set(x.cand.map((c) => c.p.name))], f = x.rows[0] || x.leads[0];
    if (w) {
      owners.set(k, { k, cid: f.c || null, l: f.l, rk: f.k, name: w.name, email: w.email || null, at: top.at });
      cnt(w.name).after++;
      if (names.length > 1) {
        cnt(w.name).got++; for (const n of names) if (n !== w.name) cnt(n).lost++;
        conflicts.push({ k, co: coOf(x), owner: w.name, by: top.src, was });
      }
    }
    if (hs.length > 1) split.push({ k, co: coOf(x), owner: w.name, picked: fixed, who: x.hold.map((h) => ({ name: h.p.name, why: h.why, l: h.l, k: h.k })) });
    oldOnly += x.cand.filter((c) => c.keep && c.p.name !== w.name).length;   // 守る印はあるが、古い BALES の所有者しか付いていない行。だれも追っていないので止める材料にはせず、数だけ出す
    for (const h of x.hold) kept.push({ k, co: coOf(x), name: h.p.name, why: h.why, to: w ? w.name : "", picked: fixed, id: h.id || null,
      //   直していなければどうなったか：none＝担当が外れた／move＝別の印の人へ移りえた／""＝もともと変わらない
      saved: h.none ? "none" : names.length > 1 ? "move" : "" });
    const done = new Set();
    for (const r of x.rows) {
      done.add(`${r.l}|${r.k}`);
      if (r.an === BALES_NONE) {   // 取り消すと BALES の所有者へ戻る意味だった控えに、名前を入れる
        if (r.bo && r.pv && !r.pv.n) W.prev.push({ l: r.l, k: r.k, n: of(r.bo).name });
        continue;
      }
      if (free) { W.rows.push({ l: r.l, k: r.k, on: r.an || null, oe: r.ae || null, n: BALES_NONE, e: null, why: "free" }); continue; }
      if (w && r.an !== w.name) W.rows.push({ l: r.l, k: r.k, on: r.an || null, oe: r.ae || null, n: w.name, e: w.email || null, why: has(r.an) ? (of(r.an, r.ae).name === w.name ? "rename" : "fix") : r.hm ? "handoff" : "bales" });
      if (w && r.hm && r.hm !== w.name) W.ho.push({ l: r.l, k: r.k, on: r.hm, oe: r.he || null, n: w.name, e: w.email || null });
    }
    for (const c of x.leads) {
      const to = w ? w.email || null : null, s = `${c.l}|${c.k}`;
      if (c.e && c.e !== to) W.leads.push({ id: c.id, o: c.e, n: to, g: k });
      //   MOCHICALL だけに担当があり、リスト管理の行が空か未割り振りのもの：行にも同じ人を付ける（リスト管理で「未割り振り」に出ないように）
      if (w && c.cur && !c.stale && !has(c.an) && (c.an === BALES_NONE || !done.has(s))) { done.add(s); W.rows.push({ l: c.l, k: c.k, on: c.an || null, oe: null, n: w.name, e: w.email || null, why: "lead" }); }
    }
  }
  //   決めた会社と同じ社名なのに、会社の番号が違うもの（1人に決めたつもりでも、別の会社として別の人に残るため、下見で知らせる）
  if (first) {
    const nk = (v) => coKey(v).replace(/^(社会福祉法人|医療法人)/, ""), G2 = new Map(decided.filter((d) => PICKED[d.k]).map((d) => [nk(d.co), d.k]));
    for (const [k, x] of G) { const d = G2.get(nk(coOf(x))); if (d && d !== k && !PICKED[k]) twins.push({ k, co: coOf(x), of: d, owner: (owners.get(k) || {}).name || "", leads: x.leads.map((c) => c.id) }); }
  }
  const seen = new Set(); W.rows = W.rows.filter((r) => { const s = `${r.l}|${r.k}`; if (seen.has(s)) return false; seen.add(s); return true; });
  //   守る会社が、だれのものでもなくなる・別の人へ移る（人が決めたものを除く）・担当のメールが分からず空になるなら、切り替えを止める材料にする
  const nul = new Map(W.leads.map((x) => [x.id, x.n]));
  const lost = kept.filter((h) => !h.to || (h.id && nul.has(h.id) && !nul.get(h.id))), moved = kept.filter((h) => h.to && h.to !== h.name && !h.picked && !lost.includes(h));
  return { owners, W, conflicts, kept, split, freed, decided, twins, oldOnly, guard: { ok: !lost.length && !moved.length && !pickBad.length, lost, moved, pickBad }, per: [...per.values()].sort((a, b) => b.after - a.after) };
}
const PR = { chase: 4, keep: 3, op: 2, bales: 1 };
const coOf = (x) => (x.leads.find((c) => c.company) || {}).company || (x.rows.find((r) => r.cn) || {}).cn || "";
const WHY = { apo: "アポ済み", promise: "約束の日", cx: "コネクト情報・ジャッジ", nur: "ナーチャリング（営業フォロー・資料送付）", fol: "追いかけ", called: "今日かけた" };
//   1社に理由がいくつもあるときは、上から1つに数える（人ごと・理由ごとの合計が会社の数と合うように）
const whyOf = (w) => WHY[Object.keys(WHY).find((k) => w.includes(k))] || "";
const guardMsg = (g) => `守る会社が、担当から外れる ${g.lost.length}件・追っている人から移る ${g.moved.length}件${g.pickBad.length ? `・pick の名前が合わない ${g.pickBad.length}社` : ""}あるため止めました。何も書いていません。下見の guard・split を見て、2人が追っている会社はだれにするかを pick で渡してください`;
function keptView(p) {
  const by = (rs) => rs.reduce((t, h) => { const x = (t[h.name] = t[h.name] || {}), w = whyOf(h.why); x[w] = (x[w] || 0) + 1; x["計"] = (x["計"] || 0) + 1; return t; }, {});
  const none = p.kept.filter((h) => h.saved === "none"), move = p.kept.filter((h) => h.saved === "move");
  return { note: "前の規則なら担当が外れた（none）・別の印の人へ移りえた（move）のを、追っている人のまま守る数。リードごと", none: none.length, move: move.length, noneBy: by(none), moveBy: by(move) };
}
async function makePlan(first, pick = {}) {
  await ensure();
  const m = await readMarks(first);
  const pp = await people([...m.rows.flatMap((r) => [r.an, r.hm, r.bo])].filter((v) => v && v !== BALES_NONE));
  const prevAt = first ? new Map() : new Map((await P().query(`SELECT k, name, at FROM mc_owner`)).rows.map((x) => [x.k, x]));
  //   守る印を読めなければ、ここで止まる（読めないまま進めると、守る会社を外してしまうため）
  const keep = await mcKeepOf(keepTargets(m, pp.of));
  return { pp, ...planOwners(m, pp.of, prevAt, { keep, first, pick }) };
}
const changesOf = (p) => p.W.rows.length + p.W.ho.length + p.W.leads.length + p.W.prev.length;
const tally = (arr, f) => arr.reduce((t, x) => { const k = f(x); t[k] = (t[k] || 0) + 1; return t; }, {});

//   「かける」に出る件数の前と後（人ごと）。いま出ているリードは関所（mccall.js queueGate）を通したもの。読むだけ
async function kakeView(p) {
  const { queueGateRows } = await import("./mcalloccheck.js");
  const to = new Map(p.W.leads.map((x) => [x.id, x.n])), list = [], per = new Map(), nm = (e) => (p.pp.of("", e) || {}).name || e;
  const at = (e) => { const n = nm(low(e)); let x = per.get(n); if (!x) per.set(n, x = { who: n, before: 0, lost: 0, out: 0, in: 0, after: 0 }); return x; };
  for (const { u, rows, bad } of await queueGateRows()) for (const c of rows) {
    if (bad.has(c.id)) continue;
    const x = at(u); x.before++; if (!to.has(c.id)) continue;
    const n = to.get(c.id); list.push({ id: c.id, co: c.company, from: x.who, to: n ? nm(n) : "" }); if (!n) x.lost++; else { x.out++; at(n).in++; }
  }
  for (const x of per.values()) x.after = x.before - x.lost - x.out + x.in;
  return { per: [...per.values()].sort((a, b) => b.before - a.before), list };
}
//   担当が外れる・人の間で移る会社の数（リードではなく会社で数える。同じ会社に何件あっても1）
function moveView(p) {
  const nm = (e) => (p.pp.of("", e) || {}).name || e, lost = {}, move = {}, L = new Set(), V = new Set(), once = new Set();
  for (const x of p.W.leads) {
    const a = nm(x.o), b = x.n ? nm(x.n) : ""; (b ? V : L).add(x.g);
    const s = `${x.g}|${a}|${b}`; if (once.has(s)) continue; once.add(s);
    if (b) move[`${a}→${b}`] = (move[`${a}→${b}`] || 0) + 1; else lost[a] = (lost[a] || 0) + 1;
  }
  return { lost: L.size, lostBy: lost, moved: V.size, moveBy: move };
}
/** 下見：何も書かない。kake＝「かける」の前後も数える（関所を通すので少し重い） */
export async function ownerPreview({ pick = {}, kake = false } = {}) {
  const p = await makePlan(!ownerOne(), pick), kv = kake ? await kakeView(p) : null;
  const meta = (await P().query(`SELECT live, err, err_at, err_n FROM mc_owner_meta WHERE id=1`)).rows[0];
  return { on: ownerOne(), envOff: off(), meta, changes: changesOf(p), companies: p.owners.size, conflicts: p.conflicts.length, conflictsBy: tally(p.conflicts, (x) => x.by),
    writes: { rows: tally(p.W.rows, (r) => r.why), handoff: p.W.ho.length, leadChange: p.W.leads.filter((x) => x.n).length, leadClear: p.W.leads.filter((x) => !x.n).length, prev: p.W.prev.length },
    leadClearBy: tally(p.W.leads.filter((x) => !x.n), (x) => p.pp.of("", x.o).name), per: p.per,
    noEmail: tally([...p.owners.values()].filter((o) => !o.email), (o) => o.name), sample: p.conflicts.slice(0, 40),
    guard: { ok: p.guard.ok, lost: p.guard.lost.length, moved: p.guard.moved.length, pickBad: p.guard.pickBad, rows: [...p.guard.lost, ...p.guard.moved].slice(0, 200).map((h) => ({ k: h.k, co: h.co, name: h.name, to: h.to, why: whyOf(h.why) })) },
    kept: keptView(p), balesOnlyMoved: p.oldOnly, split: p.split.map((s) => ({ ...s, who: s.who.map((h) => ({ ...h, why: h.why.map((w) => WHY[w]).join("・") })) })),
    leadCos: moveView(p), freed: p.freed, decided: p.decided, twins: p.twins, busy: await busyOf(p),
    ...(kv ? { kake: kv.per, kakeMoves: kv.list } : {}),
    runs: (await P().query(`SELECT run_id, count(*)::int AS n, max(at) AS at FROM mc_owner_log GROUP BY 1 ORDER BY 3 DESC LIMIT 5`)).rows,
    note: ownerOne() ? "所有者は1つになっています（changes は次の夜の点検でそろえる数）" : "下見だけです。confirm=true と expect（changes の数）で切り替えます" };
}

//   いま架電画面で開かれている会社のうち、担当が変わるもの。通話中の人の会社を途中で動かさないよう、1件でもあれば切り替えを始めない。
//   ほかの画面のロックは10分で切れるが、長い通話はそれを超えるので30分見る（会社を閉じる・記録するとロックは外れる）
async function busyOf(p) {
  if (!p.W.leads.length) return [];
  return (await P().query(`SELECT id, company AS co, lower(locked_by) AS who, locked_at AS at FROM mc_call_leads WHERE id = ANY($1::int[]) AND locked_by IS NOT NULL AND locked_at > now() - interval '30 minutes' ORDER BY locked_at`, [p.W.leads.map((x) => x.id)])).rows
    .map((r) => ({ ...r, who: (p.pp.of("", r.who) || {}).name || r.who }));
}
const busyMsg = (b) => `いま架電画面で開かれている会社が、担当の変わる会社に ${b.length}件あるため始めません。何も書いていません（${b.slice(0, 5).map((x) => `${x.co}：${x.who}さん`).join("・")}）。少し待ってもう一度`;
//   書く前の控え：これから書き換えるものの、いまの値ぜんぶ（before-…）。書いた記録（owner-…）とは別に残すので、途中で止まっても、どこまで書いたかを照らせる
async function saveBefore(p, runId, by) {
  const a = [...p.W.rows.map((x) => ["row", x.l, x.k, null, { n: x.on, e: x.oe }, { n: x.n, e: x.e }]), ...p.W.ho.map((x) => ["ho", x.l, x.k, null, { n: x.on, e: x.oe }, { n: x.n, e: x.e }]),
    ...p.W.leads.map((x) => ["lead", null, null, x.id, { e: x.o }, { e: x.n }]), ...p.W.prev.map((x) => ["prev", x.l, x.k, null, { n: "" }, { n: x.n }])];
  const id = runId.replace("owner-", "before-"); let n = 0;
  for (let i = 0; i < a.length; i += 2000) {
    const b = a.slice(i, i + 2000), c = (j) => b.map((x) => x[j]), js = (j) => b.map((x) => JSON.stringify(x[j]));
    n += (await P().query(`INSERT INTO mc_owner_log (run_id, by_email, kind, l, k, lead_id, old, new) SELECT $1, $2, * FROM unnest($3::text[], $4::text[], $5::text[], $6::int[], $7::jsonb[], $8::jsonb[])`, [id, by, c(0), c(1), c(2), c(3), js(4), js(5)])).rowCount;
  }
  if (n !== a.length) throw new Error(`書く前の控えが足りません（${n}/${a.length}）`);
  return n;
}
async function ownerWrite(p, runId, by) {
  const n = { rows: 0, ho: 0, leads: 0, prev: 0 };
  const batch = async (kind, arr, sql, cols) => {
    for (let i = 0; i < arr.length; i += CHUNK) {
      const a = arr.slice(i, i + CHUNK), c = await P().connect();
      try {
        await c.query("BEGIN"); await c.query(`SELECT set_config('mc.owner_skip', '1', true)`);
        n[kind] += (await c.query(sql, [runId, by, ...cols.map((f) => a.map((x) => x[f]))])).rowCount;
        await c.query("COMMIT");
      } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
    }
  };
  // どれも「読んだときのまま」のものだけを書く（読んだあとに人が変えたものは、トリガーがもうそろえている）
  await batch("rows", p.W.rows, `WITH u AS (UPDATE mochica_bales_rows r SET assign_name = x.n, assign_email = x.e FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[]) AS x(l, k, o, oe, n, e)
      WHERE r.list_key = x.l AND r.row_key = x.k AND COALESCE(r.assign_name,'') = COALESCE(x.o,'') RETURNING x.*)
    INSERT INTO mc_owner_log (run_id, by_email, kind, l, k, old, new) SELECT $1, $2, 'row', l, k, jsonb_build_object('n', o, 'e', oe), jsonb_build_object('n', n, 'e', e) FROM u`, ["l", "k", "on", "oe", "n", "e"]);
  await batch("ho", p.W.ho, `WITH u AS (UPDATE mochica_bales_handoff h SET member = x.n, email = x.e FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[]) AS x(l, k, o, oe, n, e)
      WHERE h.list_key = x.l AND h.row_key = x.k AND h.member = x.o RETURNING x.*)
    INSERT INTO mc_owner_log (run_id, by_email, kind, l, k, old, new) SELECT $1, $2, 'ho', l, k, jsonb_build_object('n', o, 'e', oe), jsonb_build_object('n', n, 'e', e) FROM u`, ["l", "k", "on", "oe", "n", "e"]);
  await batch("leads", p.W.leads, `WITH u AS (UPDATE mc_call_leads c SET assigned_to = x.n FROM unnest($3::int[], $4::text[], $5::text[]) AS x(id, o, n)
      WHERE c.id = x.id AND lower(c.assigned_to) = x.o RETURNING x.*)
    INSERT INTO mc_owner_log (run_id, by_email, kind, lead_id, old, new) SELECT $1, $2, 'lead', id, jsonb_build_object('e', o), jsonb_build_object('e', n) FROM u`, ["id", "o", "n"]);
  await batch("prev", p.W.prev, `WITH u AS (UPDATE mochica_bales_rows r SET assign_prev = jsonb_set(r.assign_prev, '{n}', to_jsonb(x.n)) FROM unnest($3::text[], $4::text[], $5::text[]) AS x(l, k, n)
      WHERE r.list_key = x.l AND r.row_key = x.k AND r.assign_name = '${BALES_NONE}' AND COALESCE(r.assign_prev->>'n','') = '' RETURNING x.*)
    INSERT INTO mc_owner_log (run_id, by_email, kind, l, k, old, new) SELECT $1, $2, 'prev', l, k, jsonb_build_object('n', ''), jsonb_build_object('n', n) FROM u`, ["l", "k", "n"]);
  return n;
}
// 正本を入れ直す。since より後にトリガーが決めたものは触らない
async function saveOwners(owners, since) {
  const a = [...owners.values()];
  for (let i = 0; i < a.length; i += 2000) {
    const b = a.slice(i, i + 2000), c = (f) => b.map((x) => x[f]);
    await P().query(`INSERT INTO mc_owner (k, cid, lk, rk, name, email, at, why) SELECT u.k, u.c, u.l, u.r, u.n, u.e, to_timestamp(LEAST(GREATEST(u.t, 1000) / 1000.0, extract(epoch FROM $8::timestamptz) - 1)), 'merge'
        FROM unnest($1::text[], $2::bigint[], $3::text[], $4::text[], $5::text[], $6::text[], $7::float8[]) AS u(k, c, l, r, n, e, t)
      ON CONFLICT (k) DO UPDATE SET cid = EXCLUDED.cid, lk = EXCLUDED.lk, rk = EXCLUDED.rk, name = EXCLUDED.name, email = EXCLUDED.email, at = EXCLUDED.at, why = EXCLUDED.why
        WHERE mc_owner.at < $8::timestamptz AND (mc_owner.name IS DISTINCT FROM EXCLUDED.name OR mc_owner.email IS DISTINCT FROM EXCLUDED.email)`,
    [c("k"), c("cid"), c("l"), c("rk"), c("name"), c("email"), c("at"), since]);
  }
  await P().query(`DELETE FROM mc_owner WHERE at < $2 AND NOT EXISTS (SELECT 1 FROM unnest($1::text[]) AS u(k) WHERE u.k = mc_owner.k)`, [a.map((x) => x.k), since]);
}
const setLive = (v) => P().query(`UPDATE mc_owner_meta SET live = $1 WHERE id = 1`, [v]);
const dbNow = async () => (await P().query(`SELECT now() AS t`)).rows[0].t;

let _busy = false;
/** 切り替える。expect は下見の changes（日中は動くので、2%か20件までのずれは通す） */
export async function ownerMerge({ expect, by = "", pick = {} } = {}) {
  if (off()) throw bad("環境変数 MC_OWNER_ONE_OFF=1 で止めています", 409);
  if (ownerOne()) throw bad("所有者はもう1つになっています", 409);
  if (_busy) throw bad("いま動いています。終わるまで待ってください", 409);
  _busy = true;
  try {
    let p = await makePlan(true, pick); const n = changesOf(p);
    if (!p.guard.ok) throw bad(guardMsg(p.guard), 409);
    if (expect == null || expect === "" || !(Math.abs(Number(expect) - n) <= Math.max(20, n * 0.02))) throw bad(`下見の件数（${n}）を expect に入れてください`, 409);
    let busy = await busyOf(p); if (busy.length) throw bad(busyMsg(busy), 409);
    const runId = `owner-${Date.now()}`;
    await savePeople(p.pp); await installTriggers(); await P().query(`DELETE FROM mc_owner`);
    // 先にトリガーを動かしてから読み直す（読んだあとの操作を取りこぼさないため）
    const since = await dbNow(); await setLive(true);
    let wrote, before;
    try {
      p = await makePlan(true, pick);
      if (!p.guard.ok) { await setLive(false); throw bad(guardMsg(p.guard), 409); }   // 数え直した間に増えた分も通さない（まだ何も書いていない）
      busy = await busyOf(p); if (busy.length) { await setLive(false); throw bad(busyMsg(busy), 409); }
      before = await saveBefore(p, runId, by); wrote = await ownerWrite(p, runId, by); await saveOwners(p.owners, since);
    } catch (e) { if (e.code === 409) throw e; await setLive(false).catch(() => {}); throw new Error(`途中で止まりました（読み方は前のまま。書いた分は undo に runId ${runId} を渡すと戻ります）：${e.message}`); }
    await saveSettings({ [KEY]: { on: true, runId, at: new Date().toISOString(), by } });
    setOwnerOne(true); mcOwnerIndexReset();
    console.log(`[mcowner] 所有者を1つにしました：${p.owners.size}社・食い違い ${p.conflicts.length}社・書き直し ${JSON.stringify(wrote)}（${runId}）by ${by || "?"}`);
    return { runId, on: true, companies: p.owners.size, conflicts: p.conflicts.length, wrote, before };
  } finally { _busy = false; }
}
/** 戻す：読み方とトリガーを止め、書いた中身を戻す（そのあとで人が変えたものはそのまま） */
export async function ownerUndo({ runId, by = "" } = {}) {
  if (!/^owner-\d+$/.test(String(runId || ""))) throw bad("runId（owner-…）を渡してください", 400);
  await ensure(); await setLive(false); await saveSettings({ [KEY]: { on: false, undone: runId, at: new Date().toISOString(), by } }); setOwnerOne(false);
  const u = async (sql) => (await P().query(sql, [runId])).rowCount, r = {};
  r.rows = await u(`UPDATE mochica_bales_rows r SET assign_name = g.old->>'n', assign_email = g.old->>'e' FROM mc_owner_log g WHERE g.run_id = $1 AND g.kind = 'row' AND r.list_key = g.l AND r.row_key = g.k AND r.assign_name = g.new->>'n'`);
  r.ho = await u(`UPDATE mochica_bales_handoff h SET member = g.old->>'n', email = g.old->>'e' FROM mc_owner_log g WHERE g.run_id = $1 AND g.kind = 'ho' AND h.list_key = g.l AND h.row_key = g.k AND h.member = g.new->>'n'`);
  r.leads = await u(`UPDATE mc_call_leads c SET assigned_to = g.old->>'e' FROM mc_owner_log g WHERE g.run_id = $1 AND g.kind = 'lead' AND c.id = g.lead_id AND lower(c.assigned_to) IS NOT DISTINCT FROM g.new->>'e'`);
  r.prev = await u(`UPDATE mochica_bales_rows r SET assign_prev = jsonb_set(r.assign_prev, '{n}', '""') FROM mc_owner_log g WHERE g.run_id = $1 AND g.kind = 'prev' AND r.list_key = g.l AND r.row_key = g.k AND r.assign_prev->>'n' = g.new->>'n'`);
  mcOwnerIndexReset(); console.log(`[mcowner] 所有者の統合を戻しました ${JSON.stringify(r)}（${runId}）by ${by || "?"}`);
  return { on: false, runId, restored: r };
}
/** 夜の点検：会社の番号が付いた・変わった分と、トリガーが取りこぼした分をそろえ直す */
export async function ownerTidy() {
  if (!ownerOne() || _busy) return null; _busy = true;
  try {
    const since = await dbNow(), p = await makePlan(false);
    await savePeople(p.pp); const wrote = await ownerWrite(p, `tidy-${nightKey()}`, "night"); await saveOwners(p.owners, since); mcOwnerIndexReset();
    console.log(`[mcowner] 夜の点検：${p.owners.size}社・食い違い ${p.conflicts.length}社・書き直し ${JSON.stringify(wrote)}`);
    return { companies: p.owners.size, conflicts: p.conflicts.length, wrote };
  } finally { _busy = false; }
}

export async function loadOwnerOne() {
  //   getSettings は、DB の準備の前や読めなかったときに空を返す（＝切り替えていない、と区別できない）。起動のたびに前の読み方へ戻っていたので、
  //   ここでは表を直に読み、読めなければ失敗にして読み直す（2026-12-25）
  if (!P()) throw new Error("DB の準備がまだです");
  const v = off() ? null : ((await P().query(`SELECT data->'${KEY}' AS v FROM settings WHERE id = 1`)).rows[0] || {}).v, on = !!(v && v.on);
  if (on) { await ensure(); await installTriggers(); await setLive(true); }
  else if (off()) { await ensure(); await setLive(false); }
  setOwnerOne(on); mcOwnerIndexReset(); return on;
}
/** 起動のとき：設定を読めるまで繰り返す（画面の登録は DB の準備より先に走るため、1回目はいつも読めない） */
export async function ownerBoot({ wait = 1000 } = {}) {
  for (let i = 0; ; i++) {
    try { const on = await loadOwnerOne(); console.log(`[mcowner] 所有者の読み方：${on ? "1つ（正本）" : "前のまま"}`); return on; }
    catch (e) { if (i % 20 === 5) console.warn("[mcowner] 所有者の設定をまだ読めません。読めるまで繰り返します", e.message); await new Promise((r) => setTimeout(r, Math.min(wait * (i + 1), 15e3)).unref?.()); }
  }
}
export function registerMcOwner(app, { adminOnly, me, owners }) {
  _owners = owners || null;
  ownerBoot();
  const pickOf = (v) => { if (!v) return {}; let j = v; if (typeof v === "string") { try { j = JSON.parse(v); } catch { throw bad("pick は {\"会社の鍵\":\"名前\"} の形で渡してください", 400); } } return j && typeof j === "object" ? j : {}; };
  const run = (fn) => adminOnly(async (req, res) => { try { res.json({ ok: true, ...(await fn(req)) }); } catch (e) { res.status(Number(e.code) >= 400 && Number(e.code) < 500 ? Number(e.code) : 500).json({ error: e.message }); } });
  app.get("/api/mccall/owner-one", run((req) => ownerPreview({ kake: true, pick: pickOf((req.query || {}).pick) })));
  app.post("/api/mccall/owner-one", run((req) => { const b = req.body || {}; if (b.confirm !== true) throw bad("confirm=true と expect（下見の changes）を付けてください", 400); return ownerMerge({ expect: b.expect, by: me(req), pick: pickOf(b.pick) }); }));
  app.post("/api/mccall/owner-one/undo", run((req) => ownerUndo({ runId: (req.body || {}).runId, by: me(req) })));
  let done = "";
  onNightTick(async () => {   // 会社の番号付け（mccompany.js）が終わったあとの、明け方5〜6時台に1回
    const h = jstHourNow(); if (!ownerOne() || !inNight() || h < 5 || h > 6 || done === nightKey()) return;
    done = nightKey(); await ownerTidy().catch((e) => console.warn("[mcowner] 夜の点検に失敗しました", e.message));
  });
}
