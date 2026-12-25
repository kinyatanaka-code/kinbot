// server/db.js
// 文字起こし・要約・分析を Postgres に保存する。
// DATABASE_URL が無ければ自動で「保存なし（メモリのみ）」で動く（段階導入のため）。
import pg from "pg";
import crypto from "crypto";
import { judgeHot, HOT_VERSION } from "./mchot.js";

const DATABASE_URL = process.env.DATABASE_URL || "";
let pool = null;

export const dbEnabled = () => !!pool;
// 機能ごとのファイル（例：server/mccall.js）から同じつなぎ口を使うため（2026-11-16 MOCHICA の架電）
export const dbPool = () => pool;
// DB のつなぎの様子（2026-12-01）：ふさがるとログインの確かめも止まるので、DB を使わずに返す（数と、借りているコードの場所だけ。SQL や値は出さない）
let _dbDiag = () => null, _lastDb = null;
export const dbDiag = () => _dbDiag();

// スキーマ作成を1文ずつ独立して実行する。
// 1つ失敗しても残りを作り続け、失敗したものは名前つきで記録する。
// （以前は途中で1つ失敗すると、それ以降のテーブルが一切作られなかった）
const schemaFailures = [];
export function getSchemaFailures() { return schemaFailures.slice(); }

async function sq(sql, params) {
  const label = String(sql).replace(/\s+/g, " ").trim().slice(0, 90);
  try {
    await pool.query(sql, params);
    return true;
  } catch (e) {
    schemaFailures.push({ sql: label, error: e.message });
    console.error(`[db] スキーマ失敗 → ${label}\n        理由: ${e.message}`);
    return false;
  }
}

// 期待するテーブル・カラムが実際にできているかを確認する
const EXPECTED_TABLES = [
  "meetings", "deals", "deal_events", "smart_links", "interns", "users", "settings",
  "apo_mail_log", "gmail_actions", "closer_rotation", "assign_log", "team_rotation", "members", "closer_suspensions",
  "kasasagi_unanswered", "kasasagi_blocked", "kasasagi_reports", "next_actions",
  "doc_files", "doc_links", "doc_views", "doc_events", "sf_autolaunch", "chat_targets", "proposal_files",
];
const EXPECTED_COLUMNS = [
  ["smart_links", "client_email"], ["smart_links", "client_name"],
  ["smart_links", "client_email_source"], ["smart_links", "auto_assigned_at"],
];

export async function schemaReport() {
  if (!pool) return { connected: false, missingTables: [], missingColumns: [], failures: schemaFailures };
  const missingTables = [];
  const missingColumns = [];
  try {
    const { rows } = await pool.query(
      `SELECT table_name FROM information_schema.tables WHERE table_schema='public'`
    );
    const have = new Set(rows.map((r) => r.table_name));
    for (const t of EXPECTED_TABLES) if (!have.has(t)) missingTables.push(t);

    const { rows: cols } = await pool.query(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='public'`
    );
    const haveCol = new Set(cols.map((r) => r.table_name + "." + r.column_name));
    for (const [t, c] of EXPECTED_COLUMNS) if (!haveCol.has(t + "." + c)) missingColumns.push(`${t}.${c}`);
  } catch (e) {
    return { connected: true, error: e.message, failures: schemaFailures };
  }
  return { connected: true, missingTables, missingColumns, failures: schemaFailures };
}

export async function initDb() {
  if (!DATABASE_URL) {
    console.warn("[db] DATABASE_URL 未設定。保存は無効（履歴は残りません）。");
    return;
  }
  // Railway 内部接続(.internal)やローカルは SSL 不要。公開URLは SSL。
  const ssl =
    /localhost|\.internal|sslmode=disable/.test(DATABASE_URL)
      ? false
      : { rejectUnauthorized: false };
  // つなぎの数は 20 まで（2026-12-01 田中さん「kinbot重たくなっている」）。
  //   前は既定の 10 本で、新卒媒体の読み取りが鍵のために何時間も 2 本を持ち続けるなど、長く持つ処理が重なると
  //   10 本がふさがり、ログインの確かめ（セッション）まで待たされて画面が開かなくなっていた
  pool = new pg.Pool({ connectionString: DATABASE_URL, ssl, max: 20 });
  // 待ちが出たらログに残す（ふさがったときに、だれが何本を何秒持っているかを後から見られるように）
  //   2026-12-01：20 本にしても数分でまたふさがったため、借りた場所（呼び出し元のファイルと行）と、DB 側で何を待っているかも出す
  const _held = new Map(); let _heldSeq = 0;
  const _connect = pool.connect.bind(pool);
  pool.connect = function (cb) {
    const site = String(new Error().stack || "").split("\n").slice(2).filter((l) => /server\//.test(l) && !/db\.js:\d+:\d+\)?$/.test(l) || /server\/db\.js/.test(l)).slice(0, 3).map((l) => l.trim().replace(/^at /, "").replace(/\(?file:\/\/[^)]*\/server\//, "").replace(/\)$/, "")).join(" < ");
    const wrap = (c) => { const id = ++_heldSeq; _held.set(id, { site, at: Date.now() }); const rel = c.release.bind(c); let done = false; c.release = (e) => { if (!done) { done = true; _held.delete(id); } return rel(e); }; return c; };
    if (typeof cb === "function") return _connect((err, c, done) => cb(err, c ? wrap(c) : c, done));
    return _connect().then(wrap);
  };
  // 起動のたびに走る「列を足す・索引を作る（IF NOT EXISTS）」で、画面が止まらないようにする（2026-12-01 田中さん「kinbot重たくなっている」）。
  //   ALTER TABLE は列がもうあっても、まず表をまるごと押さえる鍵を取りにいく。そのとき同じ表で長い処理（新卒媒体の読み取りなど）が
  //   動いていると鍵を待ち、その後ろに、その表を読む普通の処理が全部並ぶ。並んだ処理でつなぎが全部ふさがり、ログインの確かめまで止まっていた。
  //   → もう有る列・索引なら DB に聞いて飛ばす（鍵を取らない）。本当に作るときも鍵は 5 秒しか待たない（待てなければ失敗にして、次の呼び出しでやり直す）
  const _query = pool.query.bind(pool);
  const _ddlSkip = new Set();
  pool.query = function (text, ...rest) {
    if (typeof text !== "string" || rest.length > 1 || typeof rest[0] === "function") return _query(text, ...rest);
    const sql = text.trim();
    const isAlter = /^ALTER\s+TABLE\b/i.test(sql), isIdx = /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?!CONCURRENTLY)/i.test(sql);
    if (!isAlter && !isIdx) return _query(text, ...rest);
    return (async () => {
      if (_ddlSkip.has(sql)) return { rows: [], rowCount: 0 };
      // もう有るかを確かめる（鍵は取らない）
      if (isAlter) {
        const m = sql.match(/^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?"?(\w+)"?\s+([\s\S]*)$/i);
        const body = m ? m[2] : "";
        const adds = [...body.matchAll(/\bADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+"?(\w+)"?/gi)].map((x) => x[1].toLowerCase());
        const onlyAdds = m && adds.length && (body.match(/\bADD\b/gi) || []).length === adds.length && !/\b(DROP|ALTER\s+COLUMN|RENAME|SET|VALIDATE|CONSTRAINT|PRIMARY|ENABLE|DISABLE|OWNER|ATTACH|DETACH)\b/i.test(body.replace(/DEFAULT\s+[^,]*/gi, ""));
        if (onlyAdds) {
          const r = await _query(`SELECT count(DISTINCT column_name)::int AS n FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = ANY($2)`, [m[1].toLowerCase(), adds]);
          if (r.rows[0].n === new Set(adds).size) { _ddlSkip.add(sql); return { rows: [], rowCount: 0 }; }
        }
      } else {
        const m = sql.match(/\bIF\s+NOT\s+EXISTS\s+"?(\w+)"?/i);
        if (m) {
          const r = await _query(`SELECT 1 FROM pg_class WHERE relname = $1 AND relkind IN ('i','I') LIMIT 1`, [m[1].toLowerCase()]);
          if (r.rows.length) { _ddlSkip.add(sql); return { rows: [], rowCount: 0 }; }
        }
      }
      // 本当に作る：鍵は 5 秒だけ待つ
      const c = await pool.connect();
      try { await c.query(`SET lock_timeout = '5s'`); const r = await c.query(text); _ddlSkip.add(sql); return r; }
      catch (e) { if (/lock timeout/i.test(e.message)) console.warn("[db] 表の作り替えは、使用中なので後にしました：", sql.slice(0, 80)); throw e; }
      finally { await c.query(`RESET lock_timeout`).catch(() => {}); c.release(); }
    })();
  };
  let _lastDump = 0;
  _dbDiag = () => ({ total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, held: [..._held.values()].sort((a, b) => a.at - b.at).slice(0, 20).map((h) => ({ sec: Math.round((Date.now() - h.at) / 1000), site: h.site })), db: _lastDb });
  setInterval(async () => {
    try {
      if (!pool || pool.waitingCount <= 0) return;
      console.warn(`[db] つなぎ待ち：使用 ${pool.totalCount - pool.idleCount}/${pool.totalCount}・待ち ${pool.waitingCount}`);
      if (Date.now() - _lastDump < 120000) return; _lastDump = Date.now();
      const top = [..._held.values()].sort((a, b) => a.at - b.at).slice(0, 12);
      for (const h of top) console.warn(`[db] 持っている ${Math.round((Date.now() - h.at) / 1000)}秒：${h.site}`);
      // DB 側の様子（プールを使わず別につなぐ）。中身の値は出さず、SQL の頭と待っているものだけ
      const cl = new pg.Client({ connectionString: DATABASE_URL, ssl }); await cl.connect();
      try {
        const r = await cl.query(`SELECT pid, state, wait_event_type, wait_event, EXTRACT(EPOCH FROM now()-COALESCE(xact_start, query_start))::int AS sec, left(regexp_replace(query, '\\s+', ' ', 'g'), 90) AS q, pg_blocking_pids(pid) AS by
          FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() ORDER BY sec DESC NULLS LAST LIMIT 25`);
        _lastDb = { at: new Date().toISOString(), rows: r.rows.map((x) => ({ pid: x.pid, state: x.state, wait: `${x.wait_event_type || ""}:${x.wait_event || ""}`, sec: x.sec, by: x.by })) };
        for (const x of r.rows) console.warn(`[db] DB ${x.pid} ${x.state} ${x.wait_event_type || ""}:${x.wait_event || ""} ${x.sec}秒 by[${(x.by || []).join(",")}] ${x.q}`);
      } finally { await cl.end().catch(() => {}); }
    } catch (e) { console.warn("[db] 様子を読めませんでした", e.message); }
  }, 30000).unref();

  await sq(`
    CREATE TABLE IF NOT EXISTS meetings (
      bot_id      TEXT PRIMARY KEY,
      meeting_url TEXT,
      rep_name    TEXT,
      created_at  TIMESTAMPTZ DEFAULT now(),
      updated_at  TIMESTAMPTZ DEFAULT now(),
      transcript  JSONB DEFAULT '[]'::jsonb,
      summary     JSONB,
      suggestions JSONB
    );
  `);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS feedback JSONB;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS title TEXT;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS analysis JSONB;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS owner TEXT;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS round_no INT;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS phase TEXT;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS category TEXT;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS deal_kind TEXT;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS status TEXT;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS mux_playback_id TEXT;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS sf_recorded_at TIMESTAMPTZ;`);
  // 既存のSF紐づけ済み商談（1日より前）は「記録済み」とみなす一度きりの目印。
  // これまで重複記録していたぶんを、これ以上増やさないため（過去分の再記録を止める）。
  await sq(`UPDATE meetings SET sf_recorded_at = now()
            WHERE sf_recorded_at IS NULL AND sf_url IS NOT NULL AND created_at < now() - interval '1 day';`).catch(() => {});
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS custom_analysis TEXT;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS ai_log JSONB;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS metrics JSONB;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS chapters JSONB;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS drive_file_id TEXT;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS drive_link TEXT;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS account TEXT;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS note TEXT;`);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS apo_setter TEXT;`);
  // 手で入力したアポ獲得者は、照合(自動)で消したり上書きしたりしない目印。
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS apo_setter_manual BOOLEAN NOT NULL DEFAULT false;`);
  // 録音から手で取り込んだ印（文字起こしが作れなくても履歴に出すため）
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS imported_at TIMESTAMPTZ;`);
  await sq(`
    CREATE TABLE IF NOT EXISTS accounts (
      key TEXT PRIMARY KEY,
      site_url TEXT,
      official_name TEXT,
      owner TEXT,
      profile JSONB,
      updated_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS owner TEXT;`);
  // 商談フェーズ自動判定の結果（1商談1行）
  await sq(`
    CREATE TABLE IF NOT EXISTS phase_judgments (
      bot_id TEXT PRIMARY KEY,
      rep_name TEXT,
      rep_email TEXT,
      meeting_date DATE,
      phase1_reached BOOLEAN,
      phase1_evidence TEXT,
      phase1_reasoning TEXT,
      phase2_reached BOOLEAN,
      phase2_evidence TEXT,
      phase2_reasoning TEXT,
      phase3_reached BOOLEAN,
      phase3_evidence TEXT,
      phase3_reasoning TEXT,
      phase4_reached BOOLEAN,
      phase4_evidence TEXT,
      phase4_reasoning TEXT,
      current_phase INTEGER,
      next_action TEXT,
      risk TEXT,
      judged_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  for (const n of [1, 2, 3, 4]) {
    await sq(`ALTER TABLE phase_judgments ADD COLUMN IF NOT EXISTS phase${n}_reasoning TEXT;`);
  }
  await sq(`CREATE INDEX IF NOT EXISTS idx_pj_meeting_date ON phase_judgments(meeting_date);`);
  await sq(`CREATE INDEX IF NOT EXISTS idx_pj_rep ON phase_judgments(rep_name);`);
  // 案件単位のフェーズ判定（その案件の全商談をまとめて判定した結果）
  await sq(`
    CREATE TABLE IF NOT EXISTS account_phase_judgments (
      account_key TEXT PRIMARY KEY,
      rep_name TEXT,
      meeting_date DATE,
      based_on INTEGER,
      phase1_reached BOOLEAN,
      phase1_evidence TEXT,
      phase1_reasoning TEXT,
      phase2_reached BOOLEAN,
      phase2_evidence TEXT,
      phase2_reasoning TEXT,
      phase3_reached BOOLEAN,
      phase3_evidence TEXT,
      phase3_reasoning TEXT,
      phase4_reached BOOLEAN,
      phase4_evidence TEXT,
      phase4_reasoning TEXT,
      current_phase INTEGER,
      next_action TEXT,
      risk TEXT,
      judged_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  for (const n of [1, 2, 3, 4]) {
    await sq(`ALTER TABLE account_phase_judgments ADD COLUMN IF NOT EXISTS phase${n}_reasoning TEXT;`);
  }
  // 担当者→チーム→グループ のマスタ
  await sq(`
    CREATE TABLE IF NOT EXISTS rep_team_mapping (
      rep_name TEXT PRIMARY KEY,
      team_name TEXT NOT NULL,
      group_name TEXT NOT NULL DEFAULT '直販'
    );
  `);
  // 担当者が所属するプロダクト（DOC / MOCHICA）。空は未設定＝「全体」タブでのみ表示。
  await sq(`ALTER TABLE rep_team_mapping ADD COLUMN IF NOT EXISTS product TEXT;`);
  // 初期データ（既存があれば上書きしない）
  for (const [rep, team] of [["植野", "浦林チーム"], ["江田", "浦林チーム"], ["田中", "中澤チーム"], ["森田", "中澤チーム"]]) {
    await sq(`INSERT INTO rep_team_mapping (rep_name, team_name, group_name) VALUES ($1,$2,'直販') ON CONFLICT (rep_name) DO NOTHING`, [rep, team]);
  }
  // インターン生（アポ獲得者）マスタ：名前＋Googleカレンダーのメールアドレス
  await sq(`
    CREATE TABLE IF NOT EXISTS interns (
      email      TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  // インサイドの出勤シフト（管理者が1ヶ月分まとめて入力・開始/終了は分単位）
  // メンバーごとのトークスクリプト（group_id が NULL＝その人の基本の台本）
  await sq(`
    CREATE TABLE IF NOT EXISTS talk_scripts (
      id         SERIAL PRIMARY KEY,
      owner      TEXT NOT NULL,
      group_id   INTEGER,
      text       TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE UNIQUE INDEX IF NOT EXISTS ux_talk_scripts_owner_group ON talk_scripts (lower(owner), COALESCE(group_id, 0));`);
  await sq(`
    CREATE TABLE IF NOT EXISTS inside_shifts (
      email      TEXT NOT NULL,
      name       TEXT,
      day        DATE NOT NULL,
      start_min  INT,
      end_min    INT,
      updated_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (email, day)
    );
  `);
  // 欠勤を前もって付けられるように（2026-10-27）。今までは日付を過ぎて架電が無いときだけ欠勤あつかいだった
  await sq(`ALTER TABLE inside_shifts ADD COLUMN IF NOT EXISTS absent BOOLEAN NOT NULL DEFAULT false;`);
  // シフト提出のロック状態（人×月。提出したら本人は編集不可）
  await sq(`
    CREATE TABLE IF NOT EXISTS shift_submissions (
      person       TEXT NOT NULL,
      ym           TEXT NOT NULL,
      submitted_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (person, ym)
    );
  `);
  // その日のアポ目標（メンバー名ごと・日ごと）
  await sq(`
    CREATE TABLE IF NOT EXISTS daily_apo_targets (
      who        TEXT NOT NULL,
      day        DATE NOT NULL,
      target     INT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (who, day)
    );
  `);
  // その日の稼働時間の手動上書き（メンバー名ごと・日ごと・時間）。自動計算より優先する。
  await sq(`
    CREATE TABLE IF NOT EXISTS daily_hours (
      who        TEXT NOT NULL,
      day        DATE NOT NULL,
      hours      NUMERIC NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (who, day)
    );
  `);
  // 事前ブリーフのキャッシュ（会社ごと。再作成で上書き）
  await sq(`
    CREATE TABLE IF NOT EXISTS deal_briefs (
      company_key  TEXT PRIMARY KEY,
      company_name TEXT,
      brief        JSONB,
      based_on     INT DEFAULT 0,
      generated_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS win_insights (
      scope_key    TEXT PRIMARY KEY,
      scope_label  TEXT,
      insight      JSONB,
      won_count    INT DEFAULT 0,
      lost_count   INT DEFAULT 0,
      generated_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS notion_sent (
      owner TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      page_url TEXT,
      sent_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (owner, bot_id)
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS action_items (
      id          SERIAL PRIMARY KEY,
      account     TEXT NOT NULL,
      bot_id      TEXT,
      text        TEXT NOT NULL,
      owner       TEXT,
      done        BOOLEAN DEFAULT false,
      due_date    DATE,
      source      TEXT DEFAULT 'manual',
      created_at  TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS idx_action_items_account ON action_items(account);`);
  await sq(`
    CREATE TABLE IF NOT EXISTS deal_status (
      account     TEXT PRIMARY KEY,
      status      TEXT NOT NULL DEFAULT '進行中',
      manual      BOOLEAN DEFAULT false,
      note        TEXT,
      updated_at  TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS knowledge (
      id         SERIAL PRIMARY KEY,
      category   TEXT,
      title      TEXT,
      body       TEXT,
      owner      TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS source_type TEXT;`);
  await sq(`ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS source_ref TEXT;`);
  await sq(`ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS folder TEXT DEFAULT '';`);
  // 商談から自動で集めた「質問と回答」
  await sq(`
    CREATE TABLE IF NOT EXISTS qa_bank (
      id         SERIAL PRIMARY KEY,
      question   TEXT NOT NULL,
      answer     TEXT NOT NULL,
      topic      TEXT,
      keywords   TEXT,
      bot_id     TEXT,
      company    TEXT,
      rep_name   TEXT,
      good       INTEGER DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS qa_bank_created_idx ON qa_bank (created_at DESC);`);
  // 利用状況（どの画面のどこが押されているか）
  await sq(`
    CREATE TABLE IF NOT EXISTS usage_events (
      id         BIGSERIAL PRIMARY KEY,
      owner      TEXT,
      page       TEXT,
      kind       TEXT,
      label      TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS usage_events_created_idx ON usage_events (created_at DESC);`);
  // 商談後にやること（御礼メール・次回アクション・SF更新）の進み具合
  await sq(`
    CREATE TABLE IF NOT EXISTS meeting_followup (
      bot_id       TEXT PRIMARY KEY,
      thanks_done  BOOLEAN DEFAULT FALSE,
      next_done    BOOLEAN DEFAULT FALSE,
      sf_done      BOOLEAN DEFAULT FALSE,
      next_date    DATE,
      next_type    TEXT,
      next_memo    TEXT,
      updated_at   TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS kb_folders (
      path       TEXT PRIMARY KEY,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS knowledge_chunks (
      id           SERIAL PRIMARY KEY,
      knowledge_id INTEGER REFERENCES knowledge(id) ON DELETE CASCADE,
      chunk_index  INTEGER,
      title        TEXT,
      category     TEXT,
      text         TEXT,
      embedding    TEXT,
      created_at   TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS settings (
      id   INT PRIMARY KEY,
      data JSONB
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS calendar_bots (
      event_id   TEXT PRIMARY KEY,
      bot_id     TEXT,
      start_time TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS auto_join_meetings (
      id         SERIAL PRIMARY KEY,
      owner      TEXT NOT NULL,
      meeting_id TEXT NOT NULL,
      url        TEXT NOT NULL,
      label      TEXT DEFAULT '',
      enabled    BOOLEAN DEFAULT TRUE,
      last_joined_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS idx_auto_join_meeting ON auto_join_meetings(meeting_id);`);
  await sq(`ALTER TABLE auto_join_meetings ADD COLUMN IF NOT EXISTS calendar_any BOOLEAN DEFAULT FALSE;`);
  await sq(`
    CREATE TABLE IF NOT EXISTS users (
      email      TEXT PRIMARY KEY,
      name       TEXT,
      pass_hash  TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS google_accounts (
      owner         TEXT PRIMARY KEY,
      refresh_token TEXT,
      google_email  TEXT,
      updated_at    TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS salesforce_accounts (
      owner         TEXT PRIMARY KEY,
      refresh_token TEXT,
      instance_url  TEXT,
      sf_user       TEXT,
      updated_at    TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS sf_url TEXT;`);
  await sq(`
    CREATE TABLE IF NOT EXISTS user_settings (
      owner      TEXT PRIMARY KEY,
      data       JSONB DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS set_analysis_cache (
      key         TEXT PRIMARY KEY,
      fingerprint TEXT,
      result      JSONB,
      updated_at  TIMESTAMPTZ DEFAULT now()
    );
  `);
  // ===== Feature A: 新営業プロセス（案件＝会社名ベース、イベントログ方式） =====
  await sq(`
    CREATE TABLE IF NOT EXISTS deals (
      deal_id            TEXT PRIMARY KEY,
      company_name       TEXT,
      owner              TEXT,
      team               TEXT,
      first_meeting_date DATE,
      status             TEXT,
      created_at         TIMESTAMPTZ DEFAULT now(),
      updated_at         TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`ALTER TABLE deals ADD COLUMN IF NOT EXISTS auto_lose_deadline DATE;`);
  // ステッパー上で人が手動で進める進捗（AIの判定とは独立して持つ）。JSONBで {stage:1-5, updated_by, updated_at}。
  await sq(`ALTER TABLE deals ADD COLUMN IF NOT EXISTS manual_progress JSONB;`);
  await sq(`
    CREATE TABLE IF NOT EXISTS deal_events (
      id                     BIGSERIAL PRIMARY KEY,
      deal_id                TEXT,
      bot_id                 TEXT,
      event_date             DATE,
      event_type             TEXT,
      meeting_kind           TEXT,
      schedule_choice        TEXT,
      schedule_choice_detail TEXT,
      apply_timing           TEXT,
      judgment_month         TEXT,
      next_meeting_scheduled BOOLEAN,
      next_meeting_date      DATE,
      result                 TEXT,
      reported_date          DATE,
      apply_date             DATE,
      usage_start_date       DATE,
      confidence             TEXT,
      judgment_basis         TEXT,
      needs_review           BOOLEAN DEFAULT false,
      raw_extraction         JSONB,
      created_at             TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS idx_deal_events_deal ON deal_events(deal_id);`);
  await sq(`CREATE INDEX IF NOT EXISTS idx_deal_events_date ON deal_events(event_date);`);
  await sq(`CREATE INDEX IF NOT EXISTS idx_deal_events_bot ON deal_events(bot_id);`);

  // ===== Feature C: 商談特徴タグ =====
  await sq(`
    CREATE TABLE IF NOT EXISTS deal_feature_tags (
      deal_id                  TEXT PRIMARY KEY,
      first_meeting_date       DATE,
      owner                    TEXT,
      team                     TEXT,
      customer_employee_size   TEXT,
      target_hire_count        TEXT,
      hiring_type_need         TEXT,
      customer_hq_region       TEXT,
      customer_industry        TEXT,
      target_job_type          JSONB,
      customer_response_status TEXT,
      decision_maker_present   BOOLEAN,
      competitor_mentioned     BOOLEAN,
      key_pain_points          JSONB,
      appeal_points_used       JSONB,
      talk_patterns            JSONB,
      talk_example             TEXT,
      meeting_stages           JSONB,
      discovery_items_covered  JSONB,
      objection_handling_style TEXT,
      objections_raised        JSONB,
      tag_confidence           TEXT,
      result                   TEXT,
      raw_extraction           JSONB,
      updated_at               TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS idx_dft_owner ON deal_feature_tags(owner);`);
  await sq(`CREATE INDEX IF NOT EXISTS idx_dft_date ON deal_feature_tags(first_meeting_date);`);
  await sq(`CREATE INDEX IF NOT EXISTS idx_dft_result ON deal_feature_tags(result);`);
  await sq(`
    CREATE TABLE IF NOT EXISTS enterprise_attributes (
      company_name         TEXT PRIMARY KEY,
      industry             TEXT,
      industry_confidence  TEXT,
      recruiting_job_types JSONB,
      job_type_confidence  TEXT,
      last_enriched_at     TIMESTAMPTZ DEFAULT now()
    );
  `);

  // ===== OAuth（Claude.aiのカスタムコネクタ用。RFC7591動的クライアント登録 + 認可コードフロー） =====
  await sq(`
    CREATE TABLE IF NOT EXISTS oauth_clients (
      client_id      TEXT PRIMARY KEY,
      client_name    TEXT,
      redirect_uris  JSONB,
      created_at     TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS oauth_codes (
      code            TEXT PRIMARY KEY,
      client_id       TEXT,
      redirect_uri    TEXT,
      owner           TEXT,
      is_admin        BOOLEAN DEFAULT false,
      code_challenge  TEXT,
      expires_at      TIMESTAMPTZ,
      created_at      TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS oauth_tokens (
      access_token   TEXT PRIMARY KEY,
      refresh_token  TEXT,
      client_id      TEXT,
      owner          TEXT,
      is_admin       BOOLEAN DEFAULT false,
      expires_at     TIMESTAMPTZ,
      created_at     TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS idx_oauth_tokens_refresh ON oauth_tokens(refresh_token);`);
  // Claude Code にスキルを入れるコマンドの番号（2026-12-08）。期限なし・1回きり・1人1つ（作り直すと前の番号は消える）。
  //   サーバーが入れ替わっても使えるよう DB に置く。番号そのものは持たず、ハッシュだけ持つ
  // Claude チャットで読む（読み取り専用）の鍵（2026-12-09）。1人1つ・作り直すと前のは使えない。ハッシュだけ持つ
  await sq(`CREATE TABLE IF NOT EXISTS cc_read_keys (
      key_hash   TEXT PRIMARY KEY,
      owner      TEXT NOT NULL,
      is_admin   BOOLEAN DEFAULT false,
      created_at TIMESTAMPTZ DEFAULT now(),
      last_used  TIMESTAMPTZ
    );`);
  await sq(`CREATE TABLE IF NOT EXISTS cc_skill_codes (
      code_hash  TEXT PRIMARY KEY,
      owner      TEXT NOT NULL,
      is_admin   BOOLEAN DEFAULT false,
      created_at TIMESTAMPTZ DEFAULT now()
    );`);

  // ===== 日程調整ページ =====
  // お客様に「空いている時間から選んでもらう」URL。
  // 誰にも配れる共通URL（Pardot用）と、相手ごとのURLの両方を作れる。
  await sq(`
    CREATE TABLE IF NOT EXISTS book_pages (
      id          SERIAL PRIMARY KEY,
      slug        TEXT UNIQUE NOT NULL,
      title       TEXT,
      owner       TEXT,
      shared_link BOOLEAN NOT NULL DEFAULT false,
      company     TEXT,
      person      TEXT,
      email       TEXT,
      minutes     INT NOT NULL DEFAULT 30,
      days_ahead  INT NOT NULL DEFAULT 14,
      from_hour   INT NOT NULL DEFAULT 10,
      to_hour     INT NOT NULL DEFAULT 19,
      note        TEXT,
      closed      BOOLEAN NOT NULL DEFAULT false,
      created_by  TEXT,
      created_at  TIMESTAMPTZ DEFAULT now()
    );
  `);
  // 開かれた記録（誰が見たか・予約まで進んだか）
  await sq(`
    CREATE TABLE IF NOT EXISTS book_views (
      id         SERIAL PRIMARY KEY,
      page_id    INT REFERENCES book_pages(id) ON DELETE CASCADE,
      viewer_email TEXT,
      viewer_name  TEXT,
      booked     BOOLEAN NOT NULL DEFAULT false,
      slot_at    TIMESTAMPTZ,
      ua         TEXT,
      at         TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_book_views_page ON book_views(page_id, at DESC);`);

  // ===== 更新の記録 =====
  // kinbotが新しくなったときの内容を貯めておき、翌朝まとめて知らせる。
  await sq(`
    CREATE TABLE IF NOT EXISTS deploy_log (
      id       SERIAL PRIMARY KEY,
      message  TEXT,
      commit   TEXT,
      build    TEXT,
      ok       BOOLEAN NOT NULL DEFAULT true,
      at       TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_deploy_log_at ON deploy_log(at DESC);`);

  // ===== 転送URL（外部の日程調整などを、記録してから転送する） =====
  // レセプショニストなど、ほかのサービスのURLをそのまま使いたいときに、
  // kinbotをいったん通すことで「誰が開いたか」を記録できるようにする。
  await sq(`
    CREATE TABLE IF NOT EXISTS jump_links (
      id          SERIAL PRIMARY KEY,
      slug        TEXT UNIQUE NOT NULL,
      title       TEXT,
      target_url  TEXT NOT NULL,
      owner       TEXT,
      shared_link BOOLEAN NOT NULL DEFAULT false,
      company     TEXT,
      person      TEXT,
      email       TEXT,
      closed      BOOLEAN NOT NULL DEFAULT false,
      created_by  TEXT,
      created_at  TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS jump_views (
      id        SERIAL PRIMARY KEY,
      link_id   INT REFERENCES jump_links(id) ON DELETE CASCADE,
      viewer_email TEXT,
      viewer_name  TEXT,
      ua        TEXT,
      at        TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_jump_views_link ON jump_views(link_id, at DESC);`);

  // ===== コールリスト（インターン生の架電） =====
  // どのリードに、誰が、いつかけて、どうだったか。
  // Salesforceへ送る前に、まずここに残す（通信が切れても消えないように）。
  await sq(`
    CREATE TABLE IF NOT EXISTS call_lists (
      id         SERIAL PRIMARY KEY,
      name       TEXT NOT NULL,
      owner      TEXT,
      note       TEXT,
      closed     BOOLEAN NOT NULL DEFAULT false,
      created_by TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  // リストのグループ（中途リスト・新卒リスト など）
  await sq(`
    CREATE TABLE IF NOT EXISTS call_list_groups (
      id         SERIAL PRIMARY KEY,
      name       TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`ALTER TABLE call_lists ADD COLUMN IF NOT EXISTS group_id INTEGER;`);
  // リストの種別。'recycle_revival'＝グループ×担当のリサイクル復活リスト（通常リストと区別）
  await sq(`ALTER TABLE call_lists ADD COLUMN IF NOT EXISTS kind TEXT;`);
  // リストの非表示。true にすると、決められた人以外の画面から見えなくなる（データは消さない）
  await sq(`ALTER TABLE call_lists ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT false;`);
  await sq(`ALTER TABLE call_lists ADD COLUMN IF NOT EXISTS planned BOOLEAN NOT NULL DEFAULT false;`);   // 追加予定（取り込んだだけで、まだだれにも配っていないリスト）（2026-12-22 田中さん）
  await sq(`ALTER TABLE call_lists ADD COLUMN IF NOT EXISTS list_kind TEXT, ADD COLUMN IF NOT EXISTS list_cat TEXT;`);

  await sq(`
    CREATE TABLE IF NOT EXISTS call_targets (
      id          SERIAL PRIMARY KEY,
      list_id     INT REFERENCES call_lists(id) ON DELETE CASCADE,
      lead_id     TEXT,
      company     TEXT,
      person      TEXT,
      phone       TEXT,
      email       TEXT,
      industry    TEXT,
      area        TEXT,
      memo        TEXT,
      assigned_to TEXT,
      done        BOOLEAN NOT NULL DEFAULT false,
      sort_order  INT DEFAULT 0,
      created_at  TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_call_targets_list ON call_targets(list_id, done, sort_order);`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_call_targets_who ON call_targets(assigned_to, done);`);
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS owner_name TEXT;`);
  // CSVの元の列を丸ごと持っておく（かける一覧で自由に列として出せるように）
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS extra JSONB;`);
  // 担当者名のふりがな（かける一覧で名前の上に出す・編集可）
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS person_kana TEXT;`);
  // Salesforceのリードの項目（ステージ＝レコードタイプ、最終ステータス＝リード状態）
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS stage TEXT;`);
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS status TEXT;`);
  // SFのリードの状態を、そのまま持っておく（一覧に出すため）
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS stage TEXT;`);
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS status TEXT;`);
  // 次回の架電予定日時（記録時に残す）。この時刻が来たら、かける一覧で上に出す。
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS next_call_at TIMESTAMPTZ;`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_call_targets_next ON call_targets(next_call_at) WHERE next_call_at IS NOT NULL;`);

  // ── リスト供給①・再架電スケジューラ②用の列（まず箱だけ。ロジックは未実装） ──
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS posted_media   TEXT;`);          // 掲載媒体（doda・エン等）
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS posted_active  BOOLEAN NOT NULL DEFAULT false;`); // 掲載中
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS emp_size       INT;`);           // 従業員数
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS score          INT NOT NULL DEFAULT 0;`); // スコア
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS score_breakdown JSONB;`);        // スコア内訳
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS excluded       BOOLEAN NOT NULL DEFAULT false;`); // 恒久除外
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS excluded_reason TEXT;`);         // 除外理由（死番/候補者専用番号等）
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS block_reception BOOLEAN NOT NULL DEFAULT false;`); // 受付ブロック（死番とは別）
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS consecutive_absent INT NOT NULL DEFAULT 0;`); // 連続不通回数
  //   一度でもジャッジ（営業フォロー）にした印（2026-12-07 田中さん「ジャッジにしていた場合はどんな架電ステータスでも他の人にうつさないで」）。
  //   あとで断り・不在・不通になってステージが変わっても、この印があるリードは他の人へ移さず、リサイクルにもしない
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS judged_at TIMESTAMPTZ;`);
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS absent_rank TEXT;`);        // 担当者不在ランク A/B/C
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS absent_rank_at TIMESTAMPTZ;`); // そのランクを付けた日時（リサイクル移動の起点）
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS employees INT;`);        // 従業員数（kincall内・SF非連動）
  await sq(`ALTER TABLE call_targets ALTER COLUMN employees TYPE TEXT USING employees::text;`); // 「-」（取れなかった印）も入れられるようTEXTへ
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS hires INT;`);            // 採用人数
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS media_tags TEXT;`);      // 媒体掲載（有料求人サイトのタグ・カンマ区切り）
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS enrich_at TIMESTAMPTZ;`); // 自動取得した日時
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS reject_tag     TEXT;`);          // 直近の断り理由タグ（recycle_rules.tag）
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS temperature    TEXT;`);          // 温度 A/B/C/卒業/連携
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS recall_count   INT NOT NULL DEFAULT 0;`); // 再架電回数
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS partner_route  BOOLEAN NOT NULL DEFAULT false;`);
  // ナーチャリングへ移したとき、元のリストを覚えておく（一覧にバッジ表示・元へ戻す用）
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS nurture_from_id   INTEGER;`);
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS nurture_from_name TEXT;`);
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS origin_list_id INT;`);     // 復活などで移す前にいたリスト
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS origin_list_name TEXT;`);
  // リストの移り変わり（どこからどこへ・いつ）を残す（2026-11-04）。架電の記録（call_logs）はリードについているので、移しても残る
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS list_trail JSONB;`);
  await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS nurture_moved_at TIMESTAMPTZ;`); // ナーチャリングへ入れた日時（日次・週次の集計用） // 担当ルート/既存取引＝社内連携
  await sq(`CREATE INDEX IF NOT EXISTS ix_call_targets_score ON call_targets(list_id, score DESC);`);
  // 求人情報（会社名で架電先に紐づける外部データ）
  await sq(`CREATE TABLE IF NOT EXISTS recruit_info (
    company_key TEXT PRIMARY KEY,
    company     TEXT,
    data        JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  );`);
  // 各社の営業時間（Google Placesから取得してキャッシュ）。会社名の正規化キーで持つ。
  await sq(`CREATE TABLE IF NOT EXISTS place_hours (
    company_key TEXT PRIMARY KEY,
    company     TEXT,
    place_id    TEXT,
    periods     JSONB,
    weekday_desc JSONB,
    business_status TEXT,
    found       BOOLEAN DEFAULT false,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  );`);
  await sq(`ALTER TABLE place_hours ADD COLUMN IF NOT EXISTS source TEXT;`);   // place（Googleビジネス）/ ai（Gemini検索）
  // アポの目標（ダッシュボード用）。subject＝group/sales/inside またはメンバーのメール、
  // period＝day/week/month、period_key＝その期間のキー（例 2026-09-01 / 2026-09 / 週の開始日）。
  await sq(`CREATE TABLE IF NOT EXISTS apo_goals (
    subject    TEXT NOT NULL,
    period     TEXT NOT NULL,
    period_key TEXT NOT NULL,
    goal       INT  NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (subject, period, period_key)
  );`);
  // 目標を項目（コール/接触/アポ）別に持てるように metric 列を足し、主キーに含める。
  await sq(`ALTER TABLE apo_goals ADD COLUMN IF NOT EXISTS metric TEXT NOT NULL DEFAULT 'アポ';`);
  await sq(`ALTER TABLE apo_goals DROP CONSTRAINT IF EXISTS apo_goals_pkey;`);
  await sq(`ALTER TABLE apo_goals ADD PRIMARY KEY (subject, period, period_key, metric);`);
  await sq(`
    CREATE TABLE IF NOT EXISTS call_logs (
      id         SERIAL PRIMARY KEY,
      target_id  INT REFERENCES call_targets(id) ON DELETE CASCADE,
      lead_id    TEXT,
      company    TEXT,
      result     TEXT NOT NULL,
      memo       TEXT,
      caller     TEXT,
      sf_task_id TEXT,
      sf_error   TEXT,
      at         TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_call_logs_at ON call_logs(at DESC);`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_call_logs_target ON call_logs(target_id, at DESC);`);
  // Salesforce側の活動のID（二重に表示しないために使う）
  await sq(`ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS sf_task_id TEXT;`);
  // Zoom Phoneの通話ID（履歴の重複取り込み防止）
  await sq(`ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS zoom_call_id TEXT;`);
  await sq(`ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS zoom_rec_id TEXT;`);   // 通話録音の要約を反映済みのZoom録音ID
  // Zoomの通話録音の要約（録音ごとに1回だけ作る。記録に使ったら log_id を入れる）
  await sq(`
    CREATE TABLE IF NOT EXISTS zoom_rec_summaries (
      rec_id     TEXT PRIMARY KEY,
      target_id  INTEGER,
      caller     TEXT,
      at         TIMESTAMPTZ,
      duration   INTEGER,
      summary    TEXT,
      log_id     INTEGER,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`ALTER TABLE zoom_rec_summaries ADD COLUMN IF NOT EXISTS download_url TEXT;`);   // 再生用（Zoomの録音URL）
  await sq(`CREATE UNIQUE INDEX IF NOT EXISTS ux_call_logs_zoom ON call_logs(zoom_call_id) WHERE zoom_call_id IS NOT NULL;`);
  // ── 再架電スケジューラ②用（まず箱だけ。ロジックは未実装） ──
  await sq(`ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS recall_at     TIMESTAMPTZ;`);   // この記録から決めた再架電予定
  await sq(`ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS recall_reason TEXT;`);          // 再架電理由（戻り時間/週明け/◯月再検討 等）
  await sq(`ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS reject_tag    TEXT;`);          // この架電の断り理由タグ
  await sq(`ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS stage_before  TEXT;`);          // かけた時点のステージ（掛け合わせのアポ率用）
  await sq(`ALTER TABLE call_logs ADD COLUMN IF NOT EXISTS time_bucket   TEXT;`);          // 架電した時間帯（時間帯サジェスト集計用）

  // ===== Salesforceの更新の記録 =====
  // どの商談を、いつ、どのステージにしたか。
  // 「SF更新まだ」を正しく数えるために使う。
  await sq(`
    CREATE TABLE IF NOT EXISTS sf_updates (
      id         SERIAL PRIMARY KEY,
      bot_id     TEXT,
      opp_id     TEXT,
      stage      TEXT,
      note       TEXT,
      owner      TEXT,
      at         TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_sf_updates_bot ON sf_updates(bot_id, at DESC);`);

  // ===== 週のボード（ホワイトボードの代わり） =====
  // 月曜の朝礼までに「テーマ・定量目標・具体的な施策」を書き、
  // 金曜の終礼で「振り返り」を書く。1人1週で1枚。
  await sq(`
    CREATE TABLE IF NOT EXISTS weekly_board (
      id          SERIAL PRIMARY KEY,
      week_start  DATE NOT NULL,
      member      TEXT NOT NULL,
      member_name TEXT,
      theme       TEXT,
      targets     TEXT,
      actions     TEXT,
      review      TEXT,
      updated_by  TEXT,
      created_at  TIMESTAMPTZ DEFAULT now(),
      updated_at  TIMESTAMPTZ DEFAULT now(),
      UNIQUE (week_start, member)
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_weekly_week ON weekly_board(week_start);`);
  // 施策は「タスクのカード」で持つ。1つずつ、できた・できなかったと振り返りを書けるようにする。
  await sq(`ALTER TABLE weekly_board ADD COLUMN IF NOT EXISTS items JSONB;`);

  // ===== 開発メモ（直したいこと・要望・自動で拾ったエラー） =====
  // 気づいたときにChatへ一言送るだけで溜まり、朝にまとめて届くようにする。
  await sq(`
    CREATE TABLE IF NOT EXISTS dev_notes (
      id         SERIAL PRIMARY KEY,
      dedupe_key TEXT UNIQUE,
      kind       TEXT NOT NULL DEFAULT 'request',
      title      TEXT NOT NULL,
      detail     TEXT,
      source     TEXT,
      status     TEXT NOT NULL DEFAULT 'new',
      hits       INT NOT NULL DEFAULT 1,
      created_by TEXT,
      first_at   TIMESTAMPTZ DEFAULT now(),
      last_at    TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_dev_notes_status ON dev_notes(status, last_at DESC);`);
  // チャットに知らせた時刻（2026-11-20 田中さん「皆葉の開発メモがチャットで連携こない」）。
  //   ロボからの要望は3分待ってから知らせるが、その間にサーバーが入れ替わる（デプロイ）と知らせが消えていた。
  //   知らせたら印を付け、印の無いものはあとから見回りで知らせる
  await sq(`ALTER TABLE dev_notes ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ;`);
  await sq(`ALTER TABLE dev_notes ADD COLUMN IF NOT EXISTS page TEXT;`);   // どの画面から書かれたか（kinXs の要望を kinXs立ち上げチャットへ知らせるため・2026-12-23）

  // 見送った案の題名だけを覚えておく。
  // 一覧からは消すが、同じ案がまた出てくるのを防ぐために使う。
  await sq(`
    CREATE TABLE IF NOT EXISTS dev_dismissed (
      id      SERIAL PRIMARY KEY,
      title   TEXT NOT NULL,
      detail  TEXT,
      kind    TEXT,
      source  TEXT,
      at      TIMESTAMPTZ DEFAULT now()
    );
  `);

  // ===== カレンダーで気づいたこと（同じ予定で何度も通知しないため） =====
  await sq(`
    CREATE TABLE IF NOT EXISTS calendar_notice (
      event_id   TEXT NOT NULL,
      kind       TEXT NOT NULL,
      title      TEXT,
      at         TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (event_id, kind)
    );
  `);

  // ===== ライブ中継の宛先（中継サーバーが尋ねてくる） =====
  // メモリだけに持っていると、kinbotが再起動したときに失われ、
  // 中継サーバーが宛先を引けなくなって映像が届かなくなる。
  await sq(`
    CREATE TABLE IF NOT EXISTS live_relay (
      token      TEXT PRIMARY KEY,
      dest       TEXT NOT NULL,
      bot_id     TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);

  // ===== カレンダーの変更をGoogleから即時に受け取るための監視 =====
  await sq(`
    CREATE TABLE IF NOT EXISTS calendar_watch (
      channel_id   TEXT PRIMARY KEY,
      resource_id  TEXT,
      calendar_id  TEXT,
      token_owner  TEXT,
      expires_at   TIMESTAMPTZ,
      created_at   TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`ALTER TABLE chat_targets ADD COLUMN IF NOT EXISTS on_deploy BOOLEAN NOT NULL DEFAULT true;`);
  // 朝の「新しくなりました」も、送り先ごとに選べるようにする
  await sq(`ALTER TABLE chat_targets ADD COLUMN IF NOT EXISTS on_news BOOLEAN NOT NULL DEFAULT true;`);
  await sq(`ALTER TABLE chat_targets ADD COLUMN IF NOT EXISTS on_incentive BOOLEAN NOT NULL DEFAULT true;`);
  // リスケ・キャンセルの通知。送り先ごとにON/OFFできるようにする（既定ON＝これまでどおり）
  await sq(`ALTER TABLE chat_targets ADD COLUMN IF NOT EXISTS on_resched BOOLEAN NOT NULL DEFAULT true;`);
  await sq(`ALTER TABLE chat_targets ADD COLUMN IF NOT EXISTS on_datechg BOOLEAN NOT NULL DEFAULT false;`);   // 日程変更の連絡（既定OFF＝チェックしたチャットだけ）
  // アポ獲得のお知らせ（メルマガ等）
  await sq(`ALTER TABLE chat_targets ADD COLUMN IF NOT EXISTS on_apo BOOLEAN NOT NULL DEFAULT true;`);
  await sq(`ALTER TABLE chat_targets ADD COLUMN IF NOT EXISTS on_dev BOOLEAN NOT NULL DEFAULT false;`);
  await sq(`ALTER TABLE chat_targets ADD COLUMN IF NOT EXISTS on_valid BOOLEAN NOT NULL DEFAULT true;`);
  await sq(`ALTER TABLE chat_targets ADD COLUMN IF NOT EXISTS on_daily BOOLEAN NOT NULL DEFAULT true;`);
  // CS連携（回収MTG＝キックオフの完了・御礼メールの下書き）。チェックした送り先（OBスレなど）にだけ送るので既定OFF
  await sq(`ALTER TABLE chat_targets ADD COLUMN IF NOT EXISTS on_cs BOOLEAN NOT NULL DEFAULT false;`);
  await sq(`ALTER TABLE chat_targets ADD COLUMN IF NOT EXISTS on_devreq BOOLEAN NOT NULL DEFAULT false;`);
  // kinXs の開発の報告（要望に応えたものを、kinXs立ち上げチャットへ）（2026-11-06）
  await sq(`ALTER TABLE chat_targets ADD COLUMN IF NOT EXISTS on_kxrel BOOLEAN NOT NULL DEFAULT false;`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_calendar_watch_cal ON calendar_watch(calendar_id);`);

  // ===== スマートリンク（担当者切り替えに追随する共有Zoom URL） =====
  await sq(`
    CREATE TABLE IF NOT EXISTS smart_links (
      slug           TEXT PRIMARY KEY,
      label          TEXT,
      current_owner  TEXT,
      created_by     TEXT,
      created_at     TIMESTAMPTZ DEFAULT now(),
      updated_at     TIMESTAMPTZ DEFAULT now()
    );
  `);
  // アポ振り分け：スマートリンクをカレンダーの1予定に紐づける（重複発行を防ぐ）
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS event_id TEXT;`);
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS setter TEXT;`);
  // アポ獲得者のメールアドレス。
  // 「自分で取ったアポ」かどうかを名前ではなくメールで判定するために持つ。
  // 名前だけだと表記ゆれで外れ、同じ商談の予定がもう1つ作られてしまう。
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS setter_email TEXT;`);
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS start_time TIMESTAMPTZ;`);
  // kinbotの画面で日程変更したときの印（カレンダーのスキャンで元の日時に戻さないため）
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS start_time_manual TIMESTAMPTZ;`);
  // 商談日時が最後に変わった時刻（手動・カレンダーどちらでも）。これより前に送ったリマインドは「前の日程の分」とみなす
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS start_changed_at TIMESTAMPTZ;`);
  // アポを取った日時（カレンダー予定を作った時刻）。
  // created_at はkinbotが拾った時刻なので、実際にアポを取った日とずれる。
  // プロセスシートは「アポを取った日」の列に入れるため、こちらを使う。
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS apo_at TIMESTAMPTZ;`);
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS end_time TIMESTAMPTZ;`);
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS invite_event_id TEXT;`);
  // 商談予定をどのアカウントのカレンダーに作ったか。
  // 担当が変わったときに、前の担当のカレンダーから消すために必要。
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS invite_event_owner TEXT;`);
  // アポ獲得者が元の予定の説明欄に書いた内容。商談担当の予定にもそのまま引き継ぐ。
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS source_note TEXT;`);
  await sq(`CREATE UNIQUE INDEX IF NOT EXISTS uq_smart_links_event ON smart_links(event_id) WHERE event_id IS NOT NULL;`);

  // アポメール自動送付：お客様の宛先（カレンダーのゲストから自動取得、手入力で補完）
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS client_email TEXT;`);
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS client_name TEXT;`);
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS client_email_source TEXT;`);
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS client_cc TEXT;`);          // お客様側のCC（カンマ区切り）
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS client_cc_source TEXT;`);   // manual＝手で入れた（スキャンで上書きしない）
  // 送信ログ。status='sent' / 'draft' に一意制約をかけて、同じアポへの二重作成を防ぐ。
  await sq(`
    CREATE TABLE IF NOT EXISTS apo_mail_log (
      id          BIGSERIAL PRIMARY KEY,
      slug        TEXT NOT NULL,
      kind        TEXT NOT NULL,
      to_email    TEXT,
      from_owner  TEXT,
      subject     TEXT,
      status      TEXT NOT NULL,
      error       TEXT,
      message_id  TEXT,
      created_at  TIMESTAMPTZ DEFAULT now()
    );
  `);
  // 送信済み・下書き作成済みの両方で二重作成を防ぐ（旧インデックスは作り直す）
  await sq(`DROP INDEX IF EXISTS uq_apo_mail_sent;`);
  await sq(`CREATE UNIQUE INDEX IF NOT EXISTS uq_apo_mail_done ON apo_mail_log(slug, kind) WHERE status IN ('sent','draft');`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_apo_mail_slug ON apo_mail_log(slug);`);
  // 届かずに戻ってきた（跳ね返った）かどうか
  await sq(`ALTER TABLE apo_mail_log ADD COLUMN IF NOT EXISTS bounced BOOLEAN NOT NULL DEFAULT false;`);
  await sq(`ALTER TABLE apo_mail_log ADD COLUMN IF NOT EXISTS bounce_note TEXT;`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_apo_mail_at ON apo_mail_log(created_at DESC);`);

  // Gmail操作ログ：誰がどのスレッドをアーカイブ／ゴミ箱に入れたかを残す。
  // 元に戻すときの手がかりになり、チームで使う以上あとから追える状態にしておく。
  await sq(`
    CREATE TABLE IF NOT EXISTS gmail_actions (
      id         BIGSERIAL PRIMARY KEY,
      owner      TEXT NOT NULL,
      thread_id  TEXT NOT NULL,
      action     TEXT NOT NULL,
      subject    TEXT,
      from_addr  TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_gmail_actions_owner ON gmail_actions(owner, created_at DESC);`);

  // クローザーの割り振りローテーション。
  // sort_order が回る順番（植野1→田中2→江田3→森田4）。
  // priority=true は「代打で飛ばされた人」で、次のアポで最優先に戻す印。
  await sq(`
    CREATE TABLE IF NOT EXISTS closer_rotation (
      email            TEXT PRIMARY KEY,
      name             TEXT,
      sort_order       INT NOT NULL,
      active           BOOLEAN NOT NULL DEFAULT true,
      priority         BOOLEAN NOT NULL DEFAULT false,
      daily_cap        INT,
      last_assigned_at TIMESTAMPTZ,
      assigned_count   INT NOT NULL DEFAULT 0,
      created_at       TIMESTAMPTZ DEFAULT now(),
      updated_at       TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_closer_rotation_order ON closer_rotation(sort_order);`);

  // 割り振りの記録。誰がなぜ選ばれた／飛ばされたかを残す（順番がおかしいときの調査用）
  await sq(`
    CREATE TABLE IF NOT EXISTS assign_log (
      id         BIGSERIAL PRIMARY KEY,
      slug       TEXT NOT NULL,
      assigned   TEXT,
      reason     TEXT,
      skipped    JSONB,
      actor      TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_assign_log_slug ON assign_log(slug, created_at DESC);`);
  // 予定1件につき1回だけ自動割り振りする（重複割り当ての防止）
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS auto_assigned_at TIMESTAMPTZ;`);

  // クローザーの所属チーム。チーム単位でも均等に配れるようにする。
  await sq(`ALTER TABLE closer_rotation ADD COLUMN IF NOT EXISTS team TEXT;`);
  // 予備（フォールバック）。通常のローテーションには入らず、他の全員が埋まっているときだけ回す。
  // チームリーダーのように「他が空いていなければ自分が出る」運用のため。
  await sq(`ALTER TABLE closer_rotation ADD COLUMN IF NOT EXISTS fallback BOOLEAN NOT NULL DEFAULT false;`);
  // 担当事業（DOC / MOCHICA）。アポ振り分けを事業ごとに分けるために使う。
  await sq(`ALTER TABLE closer_rotation ADD COLUMN IF NOT EXISTS businesses JSONB NOT NULL DEFAULT '[]'::jsonb;`);
  // 過去の実績（スプレッドシート等からの取り込み分）。均等化の計算に足して使う。
  await sq(`ALTER TABLE closer_rotation ADD COLUMN IF NOT EXISTS baseline_count INT NOT NULL DEFAULT 0;`);
  // そのアポがどちらの事業のものか（アポ獲得者の担当事業から決まる。画面で変更もできる）
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS business TEXT;`);
  // メルマガ由来のアポ（タイトルが「メルマガ…」）。合計には数えるが、コールのアポには数えない。
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS mailmaga BOOLEAN NOT NULL DEFAULT false;`);
  // どのチームに配ったかを割り振り履歴にも残す
  await sq(`ALTER TABLE assign_log ADD COLUMN IF NOT EXISTS team TEXT;`);
  // テストで作ったアポを、件数の集計から外すための印。
  // 予定や記録は残したまま、実績・均等化・通知の数から除く。
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS excluded BOOLEAN NOT NULL DEFAULT false;`);
  // 理由（リスケ・キャンセル・テスト など）。数え方を理由で分けるので、はじめから用意しておく
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS excluded_reason TEXT;`);
  // リスケで作り直したアポに、元のアポの slug を入れる（実績は元のアポの取った月で1件だけ数える）
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS resched_of TEXT;`);

  // 同じカレンダー予定を二度登録しないようにする。
  // スキャンが重なったときに、同じ予定が何件もできてしまうのを防ぐ。
  try {
    await pool.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS ux_smart_links_event
         ON smart_links(event_id) WHERE event_id IS NOT NULL`);
  } catch {
    // すでに重複があると索引を作れない。
    // 情報が多いものを1件だけ残して片付けてから、もう一度作る。
    try {
      const r = await pool.query(`
        DELETE FROM smart_links s USING (
          SELECT slug FROM (
            SELECT slug, row_number() OVER (
              PARTITION BY event_id
              ORDER BY (current_owner IS NOT NULL) DESC,
                       (client_email IS NOT NULL) DESC,
                       (auto_assigned_at IS NOT NULL) DESC,
                       created_at ASC
            ) AS rn
              FROM smart_links WHERE event_id IS NOT NULL
          ) t WHERE rn > 1
        ) d WHERE s.slug = d.slug`);
      if (r.rowCount) console.warn(`[db] 重複していたアポを ${r.rowCount}件 片付けました。`);
      await pool.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS ux_smart_links_event
           ON smart_links(event_id) WHERE event_id IS NOT NULL`);
    } catch (e2) {
      console.warn("[db] 二重登録の防止をかけられませんでした:", e2.message);
    }
  }
  await sq(`CREATE INDEX IF NOT EXISTS ix_smart_links_excluded ON smart_links(excluded) WHERE excluded;`);
  // 前日リマインドを送らない、と決めたアポ。ホームから切り替えられる。
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS no_reminder BOOLEAN NOT NULL DEFAULT false;`);

  // Google Chatの通知先。複数のスペースに送れるようにする。
  // 種類ごと（アポ割り振り／メール／資料の閲覧）にON・OFFを持つ。
  await sq(`
    CREATE TABLE IF NOT EXISTS chat_targets (
      id           SERIAL PRIMARY KEY,
      name         TEXT NOT NULL,
      webhook_url  TEXT,
      space_id     TEXT,
      on_assign    BOOLEAN NOT NULL DEFAULT true,
      on_mail      BOOLEAN NOT NULL DEFAULT true,
      on_doc       BOOLEAN NOT NULL DEFAULT true,
      on_launch    BOOLEAN NOT NULL DEFAULT true,
      on_deploy    BOOLEAN NOT NULL DEFAULT true,
      active       BOOLEAN NOT NULL DEFAULT true,
      last_error   TEXT,
      sent_count   INT NOT NULL DEFAULT 0,
      created_at   TIMESTAMPTZ DEFAULT now()
    );
  `);
  // kinbotがChatアプリ経由で送ったメッセージのID（あとから削除するため）
  await sq(`
    CREATE TABLE IF NOT EXISTS chat_sent (
      id         SERIAL PRIMARY KEY,
      name       TEXT UNIQUE,
      space      TEXT,
      target     TEXT,
      kind       TEXT,
      text       TEXT,
      sent_at    TIMESTAMPTZ DEFAULT now(),
      deleted_at TIMESTAMPTZ
    );
  `);
  // 期間ごとの正確な件数は smart_links から集計するが、通算はここに持って画面表示を速くする。
  await sq(`
    CREATE TABLE IF NOT EXISTS team_rotation (
      team_name        TEXT PRIMARY KEY,
      sort_order       INT NOT NULL DEFAULT 1,
      active           BOOLEAN NOT NULL DEFAULT true,
      priority         BOOLEAN NOT NULL DEFAULT false,
      assigned_count   INT NOT NULL DEFAULT 0,
      last_assigned_at TIMESTAMPTZ,
      created_at       TIMESTAMPTZ DEFAULT now(),
      updated_at       TIMESTAMPTZ DEFAULT now()
    );
  `);
  // チームごとの「次に回ってくる人」。全体で1つのポインタだとチーム内が偏るため、チーム別に持つ。
  await sq(`ALTER TABLE team_rotation ADD COLUMN IF NOT EXISTS next_email TEXT;`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_team_rotation_order ON team_rotation(sort_order);`);

  // 割り振り停止の履歴。停止していた期間は「稼働日」から除くため、
  // 停止で件数が少なくなった人を、あとから優先して埋め合わせることをしない。
  await sq(`
    CREATE TABLE IF NOT EXISTS closer_suspensions (
      id         BIGSERIAL PRIMARY KEY,
      email      TEXT NOT NULL,
      start_date DATE NOT NULL,
      end_date   DATE,
      reason     TEXT,
      created_by TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_suspensions_email ON closer_suspensions(email, start_date);`);

  // かささぎが答えられなかった質問。あとから社内で答えを書き、ナレッジに反映する。
  await sq(`
    CREATE TABLE IF NOT EXISTS kasasagi_unanswered (
      id          BIGSERIAL PRIMARY KEY,
      bot_id      TEXT,
      title       TEXT,
      asked_by    TEXT,
      question    TEXT NOT NULL,
      answer      TEXT,
      answered_by TEXT,
      answered_at TIMESTAMPTZ,
      created_at  TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_ks_unanswered ON kasasagi_unanswered(answered_at NULLS FIRST, created_at DESC);`);

  // 次回アクション。種別と内容を分けて持ち、チェックで完了にする。
  // Salesforceの活動記録とは別に、kinbot側のやることリストとして扱う。
  await sq(`
    CREATE TABLE IF NOT EXISTS next_actions (
      id         BIGSERIAL PRIMARY KEY,
      bot_id     TEXT,
      company    TEXT,
      title      TEXT,
      kind       TEXT NOT NULL,
      content    TEXT NOT NULL,
      due_date   DATE,
      done       BOOLEAN NOT NULL DEFAULT false,
      done_at    TIMESTAMPTZ,
      done_by    TEXT,
      owner      TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_next_actions ON next_actions(done, due_date NULLS LAST, created_at DESC);`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_next_actions_company ON next_actions(company);`);

  // ===== 資料の閲覧トラッキング =====
  // 送った資料が「いつ・何ページまで・どれくらいの時間」見られたかを記録する。
  // Railwayはファイルが消えるので、PDFはDBに入れる（2〜3種・数MBを想定）。
  await sq(`
    CREATE TABLE IF NOT EXISTS doc_files (
      id          SERIAL PRIMARY KEY,
      name        TEXT NOT NULL,
      filename    TEXT,
      mime        TEXT DEFAULT 'application/pdf',
      bytes       BYTEA,
      size        INT,
      active      BOOLEAN NOT NULL DEFAULT true,
      uploaded_by TEXT,
      created_at  TIMESTAMPTZ DEFAULT now()
    );
  `);
  // 資料は入れた人のものにする。チームに見せたいものだけ「共有」にする。
  // 既定は共有（これまでの資料が急に見えなくなると困るため）。
  await sq(`ALTER TABLE doc_files ADD COLUMN IF NOT EXISTS shared BOOLEAN NOT NULL DEFAULT true;`);
  // 資料の区分：常時資料(true)＝毎回使う資料として上に固定、会社ごと(false)＝個別に送る資料。
  // 既定は false（会社ごと）。挙動は変えず並び順と分類だけに使う。既存資料はすべて会社ごと扱いになる。
  await sq(`ALTER TABLE doc_files ADD COLUMN IF NOT EXISTS standing BOOLEAN NOT NULL DEFAULT false;`);
  // テンプレ資料（使い回す資料）か、その商談だけの資料か。
  // 既定は true＝テンプレ（これまで資料タブに登録してきた既存資料はすべてテンプレ扱いにする）。
  // 商談ごとの「＋追加」でその場アップロードしたものは false にして、テンプレの一覧・選択欄に出さない。
  await sq(`ALTER TABLE doc_files ADD COLUMN IF NOT EXISTS is_template BOOLEAN NOT NULL DEFAULT true;`);
  // 大きい資料（25MB超）は中身をアップロードした人の Google ドライブに置き、ここにはファイルの ID と持ち主だけを残す（2026-12-09）
  await sq(`ALTER TABLE doc_files ADD COLUMN IF NOT EXISTS drive_file_id TEXT;`);
  await sq(`ALTER TABLE doc_files ADD COLUMN IF NOT EXISTS drive_owner TEXT;`);
  // kincloud（kinXs の資料置き場）：この資料をどの会社（kinXs の会社 ID）のカードに入れたか（2026-12-15 田中さん）。空ならどの会社にも入れていない
  await sq(`ALTER TABLE doc_files ADD COLUMN IF NOT EXISTS kc_account TEXT;`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_doc_files_kc ON doc_files(kc_account) WHERE kc_account IS NOT NULL;`);
  // kincloud のフォルダ（会社のカードの中に作る）（2026-12-15 田中さん「フォルダも作れるようにして」）。資料は kc_folder でどのフォルダに入っているかを持つ（空ならフォルダの外）
  await sq(`CREATE TABLE IF NOT EXISTS kc_folders (id SERIAL PRIMARY KEY, account_id TEXT NOT NULL, name TEXT NOT NULL, created_by TEXT, created_at TIMESTAMPTZ DEFAULT now());`);
  await sq(`ALTER TABLE doc_files ADD COLUMN IF NOT EXISTS kc_folder INT;`);
  // kincloud のカードに入れた資料は、別の表（会社×資料）で持つ（2026-12-15 田中さん「フォルダは過去に送ったリンクに格納されている資料も入れれるように」）。
  //   送った資料はテンプレ（何社にも送るもの）のことがあり、資料1つに会社1つ（doc_files.kc_account）では、ほかの会社のカードから消えてしまうため。
  //   はじめの kc_account・kc_folder に入っていた分は、こちらに写す（列は消さない）
  // 空間エディタ：ホットスポットを書きかえる前の中身を残す（元に戻すため）（2026-12-16 田中さん「空間のプレビューからコンテンツを追加したり移動させたり編集できるようにしたい」）
  await sq(`CREATE TABLE IF NOT EXISTS space_backups (id SERIAL PRIMARY KEY, site TEXT NOT NULL, post_id INT NOT NULL, title TEXT, content TEXT, acf JSONB, by_user TEXT, created_at TIMESTAMPTZ DEFAULT now());`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_space_backups ON space_backups(site, post_id, created_at DESC);`);
  // 空間の Editor：ホットスポットのグループ（画像・動画・ボタンを一緒に動かす）。お客様の WordPress には書かず、kinbot 側だけに持つ（2026-12-17 田中さん）
  await sq(`CREATE TABLE IF NOT EXISTS space_groups (id SERIAL PRIMARY KEY, site TEXT NOT NULL, scene_id TEXT, name TEXT, ids INT[] NOT NULL, by_user TEXT, created_at TIMESTAMPTZ DEFAULT now());`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_space_groups ON space_groups(site);`);
  // 制作タスク（2026-12-17 田中さん：AI・DOC空間の制作の依頼を、企業番号つきで一覧にする）。営業の資料作成・請求書は入れない
  await sq(`CREATE TABLE IF NOT EXISTS kx_prod_cos (no SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE, account_id TEXT, created_at TIMESTAMPTZ DEFAULT now());`);
  await sq(`CREATE TABLE IF NOT EXISTS kx_prod_tasks (id SERIAL PRIMARY KEY, co_no INT, co_name TEXT, account_id TEXT, request TEXT, kind TEXT, due DATE, assignee TEXT, status TEXT DEFAULT '対応前', requested_on DATE DEFAULT (now() AT TIME ZONE 'Asia/Tokyo')::date, ball_at TIMESTAMPTZ, next_note TEXT, done_on DATE, created_by TEXT, created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now(), deleted BOOLEAN DEFAULT false);`);
  // 空間の修正の依頼で要るもの（2026-12-17 田中さん・声で）：シーン名・作業（設置/入れ替え/削除/移動/遷移先の変更）・置く場所の指定があるか・どの辺か
  await sq(`ALTER TABLE kx_prod_tasks ADD COLUMN IF NOT EXISTS scene TEXT;`);
  await sq(`ALTER TABLE kx_prod_tasks ADD COLUMN IF NOT EXISTS work_type TEXT;`);
  await sq(`ALTER TABLE kx_prod_tasks ADD COLUMN IF NOT EXISTS place_spec TEXT;`);
  await sq(`ALTER TABLE kx_prod_tasks ADD COLUMN IF NOT EXISTS place_note TEXT;`);
  // 待ちの期日（2026-12-23 鶴川さん「お客様に伝えている期日と、ブレインバースに依頼する期日やお客様の素材依頼の期日が別日になる」）。お客さまへの期日は今までどおり due
  await sq(`ALTER TABLE kx_prod_tasks ADD COLUMN IF NOT EXISTS due_material DATE, ADD COLUMN IF NOT EXISTS due_confirm DATE, ADD COLUMN IF NOT EXISTS due_bv DATE;`);
  // 議事録・メール・メールワイズから自動で作ったときの出どころ（同じものを二重に作らないための印も）
  await sq(`ALTER TABLE kx_prod_tasks ADD COLUMN IF NOT EXISTS src TEXT;`);
  await sq(`ALTER TABLE kx_prod_tasks ADD COLUMN IF NOT EXISTS src_key TEXT;`);
  await sq(`ALTER TABLE kx_prod_tasks ADD COLUMN IF NOT EXISTS src_note TEXT;`);
  // 種別の呼び名を「DOC空間」から「空間」に（2026-12-17 田中さん「DOC空間というよりは空間でいい」）
  await sq(`UPDATE kx_prod_tasks SET kind = '空間' WHERE kind = 'DOC空間';`);
  // 制作タスクの「更新」（書き込み・@で呼ぶ）・付けたファイル・動きの記録（2026-12-17 田中さん：monday の「更新／ファイル／アクティビティログ」のように）
  await sq(`CREATE TABLE IF NOT EXISTS kx_prod_updates (id SERIAL PRIMARY KEY, task_id INT NOT NULL, body TEXT, by_user TEXT, mentions TEXT[], created_at TIMESTAMPTZ DEFAULT now(), deleted BOOLEAN DEFAULT false);`);
  await sq(`CREATE INDEX IF NOT EXISTS kx_prod_updates_task ON kx_prod_updates (task_id);`);
  await sq(`CREATE TABLE IF NOT EXISTS kx_prod_files (id SERIAL PRIMARY KEY, task_id INT NOT NULL, update_id INT, name TEXT, mime TEXT, size INT, data BYTEA, by_user TEXT, created_at TIMESTAMPTZ DEFAULT now(), deleted BOOLEAN DEFAULT false);`);
  await sq(`CREATE INDEX IF NOT EXISTS kx_prod_files_task ON kx_prod_files (task_id);`);
  await sq(`CREATE TABLE IF NOT EXISTS kx_prod_log (id SERIAL PRIMARY KEY, task_id INT NOT NULL, by_user TEXT, field TEXT, old_val TEXT, new_val TEXT, created_at TIMESTAMPTZ DEFAULT now());`);
  await sq(`CREATE INDEX IF NOT EXISTS kx_prod_log_task ON kx_prod_log (task_id);`);
  await sq(`CREATE TABLE IF NOT EXISTS kc_items (id SERIAL PRIMARY KEY, account_id TEXT NOT NULL, doc_id INT NOT NULL REFERENCES doc_files(id) ON DELETE CASCADE, folder_id INT, created_by TEXT, created_at TIMESTAMPTZ DEFAULT now(), UNIQUE (account_id, doc_id));`);
  await sq(`INSERT INTO kc_items (account_id, doc_id, folder_id) SELECT kc_account, id, kc_folder FROM doc_files WHERE kc_account IS NOT NULL ON CONFLICT (account_id, doc_id) DO NOTHING;`);

  // リサイクル復活ルール（断り理由タグごとの設定マスタ）。まだロジックは動かさず、設定を貯める箱。
  await sq(`
    CREATE TABLE IF NOT EXISTS recycle_rules (
      id            SERIAL PRIMARY KEY,
      tag           TEXT UNIQUE NOT NULL,   -- 断り理由タグ
      temperature   TEXT,                   -- 温度 A/B/C/卒業/連携
      revive_weeks_min INT,                 -- 復活までの目安(週) 下限（調整可）
      revive_weeks_max INT,                 -- 上限
      revive_note   TEXT,                    -- 復活までの目安 補足（指定時期・復活なし等）
      trigger_note  TEXT,                    -- 復活トリガー
      next_owner    TEXT,                    -- 次回の担当
      time_slot     TEXT,                    -- 次回の時間帯
      talk_axis     TEXT,                    -- 次回のトーク軸
      graduation    TEXT,                    -- 卒業/アーカイブ条件
      sort_order    INT NOT NULL DEFAULT 0,
      updated_at    TIMESTAMPTZ DEFAULT now()
    );
  `);
  // 初期投入（空のときだけ。アップロードのルール表そのまま）
  try {
    const { rows: cnt } = await pool.query(`SELECT count(*)::int AS n FROM recycle_rules`);
    if (!cnt[0].n) {
      const seed = [
        ["採用が足りている（充足）", "B", 6, 8, "", "経過日数", "同一", "接触率が高い15〜16時", "もっと採る話でなく“工数削減・効率化”に振る", "3回連続で充足→アーカイブ"],
        ["押せば取れそう（メモ付き）", "A", 1, 2, "", "最優先で自動復活", "同一（関係構築済）", "前回つながった時間", "あと一押し。工数削減で背中を押す", "獲得 or 2回目の明確断りで解除"],
        ["予算・費用がネック", "B", 8, 10, "指定時期があればその時期／なければ8〜10週", "指定月 or 経過", "同一", "15〜16時", "次期の検討材料・低コスト訴求", "2期連続で予算なし→アーカイブ"],
        ["タイミングが悪い（時期改め）", "B", null, null, "指定時期", "指定日で自動復活", "同一", "指定時間／午前", "前回の続きから", "2回先送り→温度Cへ降格"],
        ["他媒体で足りる（HW等）", "B", 4, 6, "", "経過日数", "同一 or 別", "15〜16時", "無料枠に乗らない層を拾う“併用”提案", "2回拒否→アーカイブ"],
        ["今は募集していない", "B", 8, 8, "", "経過日数", "同一", "15〜16時", "次の募集前の情報提供として", "3回連続で募集なし→アーカイブ"],
        ["既存取引・他社利用中", "C", 10, 12, "または社内連携へ", "経過 or 連携フラグ", "ネオ既存担当へ連携", "—", "競合でなく“掲載効果を足す”オプション", "窓口一本化の明確拒否→アーカイブ"],
        ["担当ルート指定（担当から案内希望）", "連携", null, null, "既存担当の接点時", "社内連携フラグ", "ネオ担当", "—", "既存担当経由でDOCを乗せる", "連携完了で卒業"],
        ["興味・ニーズなし", "C", 10, 12, "またはアーカイブ", "経過日数", "別担当推奨", "午前を試す", "別角度で1回だけ当てる", "2回目の興味なし→アーカイブ"],
        ["冒頭即断り（そっけない）", "C", 1, 2, "", "短期で再挑戦", "別担当推奨", "別時間（午前）", "冒頭を変える／受付突破を強化", "3回冒頭NG→アーカイブ"],
        ["明確拒否（今後は結構／新規お断り）", "卒業", null, null, "復活なし", "—", "—", "—", "—", "即アーカイブ（リサイクル卒業）"],
      ];
      let i = 0;
      for (const r of seed) {
        await pool.query(
          `INSERT INTO recycle_rules (tag,temperature,revive_weeks_min,revive_weeks_max,revive_note,trigger_note,next_owner,time_slot,talk_axis,graduation,sort_order)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (tag) DO NOTHING`,
          [...r, i++]);
      }
      console.log("[db] recycle_rules を初期投入しました");
    }
  } catch (e) { console.error("[db] recycle_rules seed", e.message); }

  // 宛先ごとに1本ずつURLを発行する。誰が見たかを特定するため。
  await sq(`
    CREATE TABLE IF NOT EXISTS doc_links (
      id         SERIAL PRIMARY KEY,
      slug       TEXT UNIQUE NOT NULL,
      doc_id     INT REFERENCES doc_files(id) ON DELETE CASCADE,
      company    TEXT,
      contact    TEXT,
      email      TEXT,
      owner      TEXT,
      note       TEXT,
      revoked    BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_doc_links_doc ON doc_links(doc_id, created_at DESC);`);

  // 1回の閲覧（開いて閉じるまで）を1行にする
  await sq(`
    CREATE TABLE IF NOT EXISTS doc_views (
      id         SERIAL PRIMARY KEY,
      link_id    INT REFERENCES doc_links(id) ON DELETE CASCADE,
      started_at TIMESTAMPTZ DEFAULT now(),
      last_at    TIMESTAMPTZ DEFAULT now(),
      seconds    INT NOT NULL DEFAULT 0,
      max_page   INT NOT NULL DEFAULT 0,
      pages      JSONB NOT NULL DEFAULT '{}'::jsonb,
      ua         TEXT,
      referrer   TEXT,
      ip_hash    TEXT,
      notified   BOOLEAN NOT NULL DEFAULT false
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_doc_views_link ON doc_views(link_id, started_at DESC);`);
  // 資料を閉じたかどうか。閉じた時点の滞在時間で通知するために使う。
  await sq(`ALTER TABLE doc_views ADD COLUMN IF NOT EXISTS ended BOOLEAN NOT NULL DEFAULT false;`);

  // 送ったURLに、期限・合言葉・お名前確認を付けられるようにする。
  //   expires_at … この日時をすぎたら開けない（空なら期限なし）
  //   pass_hash  … 合言葉（そのままは保存せず、変換して持つ）
  //   ask_name   … 開く前に、お名前とメールをうかがう
  await sq(`ALTER TABLE doc_links ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;`);
  await sq(`ALTER TABLE doc_links ADD COLUMN IF NOT EXISTS pass_hash TEXT;`);
  await sq(`ALTER TABLE doc_links ADD COLUMN IF NOT EXISTS ask_name BOOLEAN NOT NULL DEFAULT false;`);
  // いくつかの資料を1つのリンクにまとめる（2026-10-28）：親（送るリンク）に、まとめた資料のリンクの slug を順に持つ。子は親の slug を持つ
  await sq(`ALTER TABLE doc_links ADD COLUMN IF NOT EXISTS bundle_slugs JSONB;`);
  await sq(`ALTER TABLE doc_links ADD COLUMN IF NOT EXISTS bundle_parent TEXT;`);
  // kincloud のフォルダのリンク：どのフォルダの中身を見せるか（あとから入れた資料も同じリンクで見られるように）（2026-12-22 田中さん）
  await sq(`ALTER TABLE doc_links ADD COLUMN IF NOT EXISTS kc_folder_id INT;`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_doc_links_kcfolder ON doc_links(kc_folder_id) WHERE kc_folder_id IS NOT NULL;`);
  // 見た人が名乗ってくれた内容
  await sq(`ALTER TABLE doc_views ADD COLUMN IF NOT EXISTS viewer_name TEXT;`);
  await sq(`ALTER TABLE doc_views ADD COLUMN IF NOT EXISTS viewer_email TEXT;`);
  // 共通URL（メルマガ用）で開いた人。差し込みタグから受け取る。
  await sq(`ALTER TABLE doc_views ADD COLUMN IF NOT EXISTS viewer_email TEXT;`);
  await sq(`ALTER TABLE doc_views ADD COLUMN IF NOT EXISTS viewer_name TEXT;`);

  // 開封（画像の読み込み）とリンクのクリック
  await sq(`
    CREATE TABLE IF NOT EXISTS doc_events (
      id      SERIAL PRIMARY KEY,
      link_id INT REFERENCES doc_links(id) ON DELETE CASCADE,
      kind    TEXT NOT NULL,
      url     TEXT,
      ua      TEXT,
      at      TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`CREATE INDEX IF NOT EXISTS ix_doc_events_link ON doc_events(link_id, at DESC);`);

  // Salesforceの自動立ち上げの結果。通せなかった理由をホームに出すために持つ。
  await sq(`
    CREATE TABLE IF NOT EXISTS sf_autolaunch (
      slug        TEXT PRIMARY KEY,
      bot_id      TEXT,
      title       TEXT,
      company     TEXT,
      person      TEXT,
      ok          BOOLEAN NOT NULL DEFAULT false,
      reason      TEXT,
      detail      TEXT,
      lead_id     TEXT,
      opp_id      TEXT,
      filled_url  TEXT,
      tried_at    TIMESTAMPTZ DEFAULT now()
    );
  `);

  // かささぎが言ってはいけない語を止めた記録（週次の点検用）
  await sq(`ALTER TABLE sf_autolaunch ADD COLUMN IF NOT EXISTS opp_name TEXT;`);
  await sq(`ALTER TABLE sf_autolaunch ADD COLUMN IF NOT EXISTS opp_stage TEXT;`);
  await sq(`ALTER TABLE sf_autolaunch ADD COLUMN IF NOT EXISTS linked_at TIMESTAMPTZ;`);
  await sq(`ALTER TABLE sf_autolaunch ADD COLUMN IF NOT EXISTS linked_by TEXT;`);
  await sq(`ALTER TABLE sf_autolaunch ADD COLUMN IF NOT EXISTS valid_notified_at TIMESTAMPTZ;`);
  await sq(`ALTER TABLE sf_autolaunch ADD COLUMN IF NOT EXISTS doc_notified_at TIMESTAMPTZ;`);   // 申込書回収(SS06)通知の済み
  // 会社（商談履歴の会社カード）を、SFの商談に手でひも付ける保存先。
  // cross-status（会社名検索）で見つからない/取り違えるときの上書きに使う。
  await sq(`
    CREATE TABLE IF NOT EXISTS company_sf_link (
      norm_key   TEXT PRIMARY KEY,
      company    TEXT,
      opp_id     TEXT,
      opp_name   TEXT,
      opp_stage  TEXT,
      linked_by  TEXT,
      linked_at  TIMESTAMPTZ DEFAULT now()
    );
  `);
  await sq(`
    CREATE TABLE IF NOT EXISTS kasasagi_blocked (
      id         BIGSERIAL PRIMARY KEY,
      bot_id     TEXT,
      word       TEXT,
      text       TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    );
  `);

  // 商談ごとのかささぎの記録（営業へのフィードバックと次アクション）
  await sq(`
    CREATE TABLE IF NOT EXISTS kasasagi_reports (
      bot_id      TEXT PRIMARY KEY,
      title       TEXT,
      owner       TEXT,
      feedback    TEXT,
      next_action TEXT,
      spoken      INT DEFAULT 0,
      answered    INT DEFAULT 0,
      unanswered  INT DEFAULT 0,
      created_at  TIMESTAMPTZ DEFAULT now()
    );
  `);

  // 社内ナレッジの公開範囲。かささぎが商談で使ってよいものだけを絞る。
  await sq(`ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'both';`);

  // ===== メンバー管理（登録元をここ1つにまとめる） =====
  // 事業（DOC / MOCHICA）・チーム・役割（クローザー／インサイド／予備）をここで持ち、
  // closer_rotation・interns・rep_team_mapping へ同期する。
  // 既存機能はこれまでのテーブルを見続けるので、動きは変わらない。
  await sq(`
    CREATE TABLE IF NOT EXISTS members (
      email       TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      businesses  JSONB NOT NULL DEFAULT '[]'::jsonb,
      team        TEXT,
      roles       JSONB NOT NULL DEFAULT '[]'::jsonb,
      active      BOOLEAN NOT NULL DEFAULT true,
      daily_cap   INT,
      sort_order  INT NOT NULL DEFAULT 1,
      note        TEXT,
      created_at  TIMESTAMPTZ DEFAULT now(),
      updated_at  TIMESTAMPTZ DEFAULT now()
    );
  `);
  // 署名・Zoom情報など、人によって変わる項目。
  // メールの差し込みタグ（{{担当者電話}} など）から使う。
  await sq(`ALTER TABLE members ADD COLUMN IF NOT EXISTS profile JSONB NOT NULL DEFAULT '{}'::jsonb;`);
  // 事業ごとの役割（{"DOC":["closer"],"MOCHICA":["inside"]}）。
  // roles だけだと DOC と MOCHICA の役割が混ざり、DOC の毎日の報告に MOCHICA のセールスが入ってしまった（2026-11-19 田中さん）。
  // 空（{}）の人は、これまでの roles を「入っている事業の役割」として読む（memberRolesFor）。
  await sq(`ALTER TABLE members ADD COLUMN IF NOT EXISTS biz_roles JSONB NOT NULL DEFAULT '{}'::jsonb;`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_members_order ON members(sort_order);`);

  // 提案資料テーブル
  await sq(`
    CREATE TABLE IF NOT EXISTS proposal_files (
      id SERIAL PRIMARY KEY,
      deal_id TEXT,
      slide_url TEXT NOT NULL,
      slide_id TEXT,
      filename TEXT,
      uploaded_by TEXT,
      uploaded_at TIMESTAMPTZ DEFAULT NOW(),
      summary TEXT,
      extracted_text TEXT,
      tags JSONB DEFAULT '{}',
      company_name TEXT,
      industry TEXT,
      employee_size TEXT,
      region TEXT,
      result TEXT
    )
  `);

  // 初回だけ既存の登録から members を作り、そのあと各テーブルへ同期する。
  // これで closer_rotation の事業・チーム・予備がメンバー管理の内容に揃う。
  try {
    await seedMembersFromLegacy();
    await syncMembersToLegacy();
  } catch (e) { console.error("[members] 起動時の同期に失敗", e.message); }

  // スキーマの作成結果をまとめて出す。ここを見れば何が足りないか一目で分かる。
  const rep = await schemaReport();
  if (schemaFailures.length) {
    console.error(`[db] スキーマ作成で ${schemaFailures.length} 件失敗しました（上のログを確認してください）`);
  }
  if (rep.missingTables && rep.missingTables.length) {
    console.error("[db] 作られていないテーブル:", rep.missingTables.join(", "));
  }
  if (rep.missingColumns && rep.missingColumns.length) {
    console.error("[db] 作られていないカラム:", rep.missingColumns.join(", "));
  }
  if (!schemaFailures.length && !(rep.missingTables || []).length && !(rep.missingColumns || []).length) {
    console.log("[db] スキーマは最新です（不足なし）。");
  }
  console.log("[db] Postgres に接続しました（履歴を保存します）。");
}

// 商談名だけを更新する。回数（round_no）は、商談名から読み取れたときだけ入れる。
// updateMeetingMeta は round_no を必ず書き換えてしまうので、補完用にはこちらを使う。
export async function setMeetingTitle(botId, title) {
  if (!pool || !botId) return;
  const r = roundFromTitle(title);
  try {
    if (r != null) {
      await pool.query(`UPDATE meetings SET title=$2, round_no=$3, updated_at=now() WHERE bot_id=$1`, [botId, title || "", r]);
    } else {
      await pool.query(`UPDATE meetings SET title=$2, updated_at=now() WHERE bot_id=$1`, [botId, title || ""]);
    }
  } catch (e) {
    console.error("[db] setMeetingTitle", e.message);
  }
}

// 商談のowner/rep_nameだけを更新する（営業担当の後付け設定に使う）
export async function setMeetingOwner(botId, { owner, repName } = {}) {
  if (!pool || !botId) return;
  const sets = [], vals = [botId];
  let i = 2;
  if (owner !== undefined) { sets.push(`owner=$${i}`); vals.push(owner || ""); i++; }
  if (repName !== undefined) { sets.push(`rep_name=$${i}`); vals.push(repName || ""); i++; }
  if (!sets.length) return;
  try { await pool.query(`UPDATE meetings SET ${sets.join(", ")}, updated_at=now() WHERE bot_id=$1`, vals); }
  catch (e) { console.error("[db] setMeetingOwner", e.message); }
}

export async function createMeeting(botId, { meetingUrl, repName, title, owner, muxPlaybackId }) {
  if (!pool) return;
  const round = roundFromTitle(title); // 商談名から回数を自動判定（【新/ヒ】【初回/】=1、【n回目】=n）
  try {
    await pool.query(
      `INSERT INTO meetings (bot_id, meeting_url, rep_name, title, owner, mux_playback_id, round_no)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (bot_id) DO NOTHING`,
      [botId, meetingUrl || "", repName || "", title || "", owner || "", muxPlaybackId || null, round]
    );
  } catch (e) {
    console.error("[db] createMeeting", e.message);
  }
}

// 取り込んだ議事録などで、商談の日時を指定の日に合わせる。
export async function setMeetingCreatedAt(botId, iso) {
  if (!pool || !botId || !iso) return;
  try { await pool.query(`UPDATE meetings SET created_at=$2, updated_at=now() WHERE bot_id=$1`, [botId, iso]); }
  catch (e) { console.error("[db] setMeetingCreatedAt", e.message); }
}
export async function saveMeeting(botId, { transcript, summary, suggestions, aiLog, metrics }) {
  if (!pool) return;
  try {
    const sets = ["transcript=$2", "summary=$3", "suggestions=$4", "updated_at=now()"];
    const vals = [
      botId,
      JSON.stringify(transcript || []),
      summary ? JSON.stringify(summary) : null,
      suggestions ? JSON.stringify(suggestions) : null,
    ];
    if (aiLog !== undefined) {
      vals.push(JSON.stringify(aiLog || []));
      sets.push(`ai_log=$${vals.length}`);
    }
    if (metrics !== undefined) {
      vals.push(JSON.stringify(metrics || {}));
      sets.push(`metrics=$${vals.length}`);
    }
    await pool.query(`UPDATE meetings SET ${sets.join(", ")} WHERE bot_id=$1`, vals);
  } catch (e) {
    console.error("[db] saveMeeting", e.message);
  }
}

export async function listMeetings({ owner, isAdmin, from, to, limit, light } = {}) {
  if (!pool) return [];
  // light=true のときは、一覧に必要な項目だけを返す（全期間を一度に読めるように軽くする）
  const cols = light
    ? `m.bot_id, m.meeting_url, m.rep_name, m.title, m.owner,
       m.round_no, m.phase, m.status, m.created_at, m.updated_at,
       jsonb_build_object('overview', m.summary->'overview') AS summary,
       left(COALESCE(m.custom_analysis,''), 400) AS custom_head,
       m.sf_url, m.sf_recorded_at, m.drive_file_id, m.mux_playback_id,
       COALESCE(m.account,'') AS account, m.category, m.deal_kind,
       m.apo_setter, m.apo_setter_manual, u.name AS owner_name`
    : `m.bot_id, m.meeting_url, m.rep_name, m.title, m.owner,
       m.round_no, m.phase, m.status, m.created_at, m.updated_at, m.summary, m.analysis, m.note,
       m.metrics, m.sf_url, m.sf_recorded_at, m.drive_file_id, m.drive_link, m.mux_playback_id,
       COALESCE(m.account,'') AS account, m.category, m.deal_kind,
       m.apo_setter, m.apo_setter_manual, u.name AS owner_name`;
  const base = `SELECT ${cols} FROM meetings m LEFT JOIN users u ON u.email = m.owner`;
  // 文字起こしが無い（空配列/NULL）の商談は履歴に残さない。
  // ただし、録音から手で取り込んだもの（imported_at あり）は、文字起こしが作れなくても履歴に出す。
  const hasTranscript = `((jsonb_typeof(m.transcript)='array' AND jsonb_array_length(m.transcript) > 0) OR m.imported_at IS NOT NULL)`;
  const conds = [hasTranscript];
  const vals = [];
  if (!isAdmin && owner) {
    vals.push(owner);
    conds.push(`(m.owner=$${vals.length} OR m.owner IS NULL OR m.owner='')`);
  }
  // 商談日でしぼる（日本時間の日付で比較）
  if (from) { vals.push(from); conds.push(`(m.created_at AT TIME ZONE 'Asia/Tokyo')::date >= $${vals.length}::date`); }
  if (to)   { vals.push(to);   conds.push(`(m.created_at AT TIME ZONE 'Asia/Tokyo')::date <= $${vals.length}::date`); }
  const lim = Math.max(1, Math.min(20000, Number(limit) || 300));
  const { rows } = await pool.query(
    `${base} WHERE ${conds.join(" AND ")} ORDER BY m.created_at DESC LIMIT ${lim}`, vals
  );
  return rows;
}

// 指定商談のAI提案ログ（刺さったトーク・懸念）をまとめて取得
export async function getAiLogsByIds(ids) {
  if (!pool || !Array.isArray(ids) || !ids.length) return [];
  try {
    const { rows } = await pool.query(
      `SELECT m.bot_id, m.title, m.owner, m.created_at, m.ai_log, u.name AS owner_name
         FROM meetings m LEFT JOIN users u ON u.email = m.owner
        WHERE m.bot_id = ANY($1)`,
      [ids]
    );
    return rows;
  } catch (e) {
    console.error("[db] getAiLogsByIds", e.message);
    return [];
  }
}

// 商談名から会社名を推定（案件のグルーピング用）。
// 例: 「【新/ヒ】豊長自動車販売株式会社　秋山様」→「豊長自動車販売株式会社」
export function companyFromTitle(title) {
  // 全角の記号は半角にそろえてから見る（／→/、：→: など）
  let t = String(title || "").normalize("NFKC").trim();
  if (!t) return "(無題)";
  t = t.replace(/^[\s　・※•◆◇■□▶▷*\-–—✉⊠]+/u, "");           // 先頭記号
  t = t.replace(/[【\[［][^】\]］]*[】\]］]/gu, " ");              // 【…】[…]ラベル除去
  // 末尾の「担当者様」を落とす。
  // 区切りは / ／ | ｜ : ： ・ 、 , と空白のどれでもよく、前後に空白があってもよい。
  const SEP = "[\\s　/／|｜:：・、,]";
  t = t.replace(new RegExp(`${SEP}+[^\\s　/／|｜:：・、,]{0,16}\\s*(?:様|さま|さん|殿)(?:\\s*[・,、]\\s*[^\\s　/／|｜]{0,16}\\s*(?:様|さま|さん|殿))*\\s*$`, "u"), "");
  t = t.replace(/[^\s　/／|｜:：・、,]{0,16}\s*(?:様|さま|さん|殿)\s*$/u, "");   // 区切り無しの 末尾○○様
  t = t.replace(/[\s　/／|｜:：・、,]+$/u, "");                                  // 区切りの名残
  t = t.replace(/\s+/g, " ").trim();

  // 会社名部分だけを抽出。日本の主要な法人形態を網羅し、
  //   「〇〇株式会社」（後置）や「株式会社〇〇」（前置）を検出。
  //   両方マッチした場合は長い方を採用（誤検知を減らす）。
  //   どれもマッチしない場合はクリーニング後の文字列をそのまま返す（役所・県など）。
  const suffix = "(?:株式会社|有限会社|合同会社|合名会社|合資会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|特定非営利活動法人|NPO法人|医療法人(?:社団|財団)?|学校法人|宗教法人|社会福祉法人|独立行政法人|生活協同組合|農業協同組合|漁業協同組合|信用金庫|信用組合)";
  const prePattern = new RegExp("(" + suffix + "[^\\s(（/／|｜:：,、]+)");
  const postPattern = new RegExp("([^\\s(（/／|｜:：,、]+" + suffix + ")");
  const preMatch = t.match(prePattern);
  const postMatch = t.match(postPattern);
  if (preMatch && postMatch) return preMatch[0].length >= postMatch[0].length ? preMatch[0] : postMatch[0];
  if (preMatch) return preMatch[0];
  if (postMatch) return postMatch[0];
  return t || String(title || "(無題)").trim();
}

// 商談名（タイトル）から「何回目」を推定する。全角半角の違いはNFKCで吸収。
//   【新/ヒ】 → 1回目（【新/ヒ/コールド】のように後ろに区分が付いてもよい）
//   【初回…】 → 1回目（【初回/】【初回/コールド】【初回/過去失注】など）
//   【2回目…】 など 【n回目…】 → n回目
//   判定できなければ null
export function roundFromTitle(title) {
  const t = String(title || "").normalize("NFKC");
  // 【n回目…】を先に判定（「初回」より具体的な指定を優先する）
  const m = t.match(/【[^】]*?(\d+)\s*回目/);
  if (m) {
    const n = parseInt(m[1], 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  if (/【[^】]*初回[^】]*】/.test(t)) return 1;        // 【初回】【初回/】【初回/コールド】【初回/過去失注】
  if (/【[^】]*(?:新|ヒ)[^】]*】/.test(t)) return 1;     // 【新/ヒ】【新】【ヒ】【新規】
  return null;
}

// 文字起こしが無い古い商談を一括削除（定期クリーンアップ用）
export async function deleteEmptyMeetings(minutes = 180) {
  if (!pool) return 0;
  try {
    const { rowCount } = await pool.query(
      `DELETE FROM meetings
        WHERE (transcript IS NULL OR jsonb_typeof(transcript) <> 'array' OR jsonb_array_length(transcript) = 0)
          AND created_at < now() - ($1 || ' minutes')::interval`,
      [String(minutes)]
    );
    return rowCount || 0;
  } catch (e) {
    console.error("[db] deleteEmptyMeetings", e.message);
    return 0;
  }
}

// 商談の「何回目」「フェーズ」「商談名」「営業担当(owner)」を更新（undefinedの項目は変更しない）
export async function updateMeetingMeta(botId, { round, phase, title, owner, createdAt, account, category, dealKind }) {
  if (!pool) return;
  // roundが未指定で、タイトルが渡された場合は商談名から回数を推定する
  let r = round;
  if ((r === undefined || r === null) && title !== undefined) {
    const fromTitle = roundFromTitle(title);
    if (fromTitle != null) r = fromTitle;
  }
  const sets = ["round_no=$2"];
  const vals = [botId, r ?? null];
  let idx = 3;
  if (phase !== undefined) {
    sets.push(`phase=$${idx}`);
    vals.push(phase || null);
    idx++;
  }
  if (title !== undefined) {
    sets.push(`title=$${idx}`);
    vals.push(title || "");
    idx++;
  }
  if (owner !== undefined) {
    sets.push(`owner=$${idx}`);
    vals.push(owner || "");
    idx++;
  }
  if (createdAt) {
    sets.push(`created_at=$${idx}`);
    vals.push(createdAt);
    idx++;
  }
  if (account !== undefined) {
    sets.push(`account=$${idx}`);
    vals.push(account || "");
    idx++;
  }
  if (category !== undefined) {
    sets.push(`category=$${idx}`);
    vals.push(category || null);
    idx++;
  }
  if (dealKind !== undefined) {
    sets.push(`deal_kind=$${idx}`);
    vals.push(dealKind || null);
    idx++;
  }
  try {
    await pool.query(`UPDATE meetings SET ${sets.join(", ")}, updated_at=now() WHERE bot_id=$1`, vals);
  } catch (e) {
    console.error("[db] updateMeetingMeta", e.message);
  }
}

// 企業アカウント情報（プロフィール）
export async function getAccount(key) {
  if (!pool || !key) return null;
  try {
    const { rows } = await pool.query(`SELECT key, site_url, official_name, owner, profile FROM accounts WHERE key=$1`, [key]);
    return rows[0] || null;
  } catch (e) { console.error("[db] getAccount", e.message); return null; }
}
export async function listAccounts() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`SELECT key, site_url, official_name, owner, profile FROM accounts`);
    return rows;
  } catch { return []; }
}
export async function saveAccount(key, { siteUrl, officialName, owner, profile } = {}) {
  if (!pool || !key) return;
  const cols = [], vals = [key], setParts = [];
  let i = 2;
  if (siteUrl !== undefined) { cols.push("site_url"); setParts.push(`site_url=$${i}`); vals.push(siteUrl || null); i++; }
  if (officialName !== undefined) { cols.push("official_name"); setParts.push(`official_name=$${i}`); vals.push(officialName || null); i++; }
  if (owner !== undefined) { cols.push("owner"); setParts.push(`owner=$${i}`); vals.push(owner || null); i++; }
  if (profile !== undefined) { cols.push("profile"); setParts.push(`profile=$${i}`); vals.push(profile ? JSON.stringify(profile) : null); i++; }
  if (!cols.length) return;
  const placeholders = cols.map((_, k) => "$" + (k + 2)).join(", ");
  try {
    await pool.query(
      `INSERT INTO accounts (key, ${cols.join(", ")}, updated_at) VALUES ($1, ${placeholders}, now())
       ON CONFLICT (key) DO UPDATE SET ${setParts.join(", ")}, updated_at=now()`,
      vals
    );
  } catch (e) { console.error("[db] saveAccount", e.message); }
}

// ===== 商談フェーズ自動判定 =====
export async function savePhaseJudgment(botId, j = {}) {
  if (!pool || !botId) return;
  try {
    await pool.query(
      `INSERT INTO phase_judgments
        (bot_id, rep_name, rep_email, meeting_date,
         phase1_reached, phase1_evidence, phase1_reasoning,
         phase2_reached, phase2_evidence, phase2_reasoning,
         phase3_reached, phase3_evidence, phase3_reasoning,
         phase4_reached, phase4_evidence, phase4_reasoning,
         current_phase, next_action, risk, judged_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19, now())
       ON CONFLICT (bot_id) DO UPDATE SET
         rep_name=$2, rep_email=$3, meeting_date=$4,
         phase1_reached=$5, phase1_evidence=$6, phase1_reasoning=$7,
         phase2_reached=$8, phase2_evidence=$9, phase2_reasoning=$10,
         phase3_reached=$11, phase3_evidence=$12, phase3_reasoning=$13,
         phase4_reached=$14, phase4_evidence=$15, phase4_reasoning=$16,
         current_phase=$17, next_action=$18, risk=$19, judged_at=now()`,
      [
        botId, j.rep_name || null, j.rep_email || null, j.meeting_date || null,
        !!j.phase1_reached, j.phase1_evidence || null, j.phase1_reasoning || null,
        !!j.phase2_reached, j.phase2_evidence || null, j.phase2_reasoning || null,
        !!j.phase3_reached, j.phase3_evidence || null, j.phase3_reasoning || null,
        !!j.phase4_reached, j.phase4_evidence || null, j.phase4_reasoning || null,
        j.current_phase || null, j.next_action || null, j.risk || null,
      ]
    );
  } catch (e) { console.error("[db] savePhaseJudgment", e.message); }
}
export async function getPhaseJudgment(botId) {
  if (!pool || !botId) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM phase_judgments WHERE bot_id=$1`, [botId]);
    return rows[0] || null;
  } catch { return null; }
}
// 案件単位の判定（全商談まとめ）
export async function saveAccountPhase(key, j = {}) {
  if (!pool || !key) return;
  try {
    await pool.query(
      `INSERT INTO account_phase_judgments
        (account_key, rep_name, meeting_date, based_on,
         phase1_reached, phase1_evidence, phase1_reasoning,
         phase2_reached, phase2_evidence, phase2_reasoning,
         phase3_reached, phase3_evidence, phase3_reasoning,
         phase4_reached, phase4_evidence, phase4_reasoning,
         current_phase, next_action, risk, judged_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19, now())
       ON CONFLICT (account_key) DO UPDATE SET
         rep_name=$2, meeting_date=$3, based_on=$4,
         phase1_reached=$5, phase1_evidence=$6, phase1_reasoning=$7,
         phase2_reached=$8, phase2_evidence=$9, phase2_reasoning=$10,
         phase3_reached=$11, phase3_evidence=$12, phase3_reasoning=$13,
         phase4_reached=$14, phase4_evidence=$15, phase4_reasoning=$16,
         current_phase=$17, next_action=$18, risk=$19, judged_at=now()`,
      [
        key, j.rep_name || null, j.meeting_date || null, j.based_on || null,
        !!j.phase1_reached, j.phase1_evidence || null, j.phase1_reasoning || null,
        !!j.phase2_reached, j.phase2_evidence || null, j.phase2_reasoning || null,
        !!j.phase3_reached, j.phase3_evidence || null, j.phase3_reasoning || null,
        !!j.phase4_reached, j.phase4_evidence || null, j.phase4_reasoning || null,
        j.current_phase || null, j.next_action || null, j.risk || null,
      ]
    );
  } catch (e) { console.error("[db] saveAccountPhase", e.message); }
}
export async function getAccountPhase(key) {
  if (!pool || !key) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM account_phase_judgments WHERE account_key=$1`, [key]);
    return rows[0] || null;
  } catch { return null; }
}
// 案件一覧のカード表示用：全案件ぶんのフェーズ判定を一括取得
export async function listAccountPhases() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`SELECT account_key, current_phase, based_on, judged_at FROM account_phase_judgments`);
    return rows;
  } catch { return []; }
}

// 案件単位×種別（コールド/過去失注/通常）×チームの集計用の行を返す。
// 種別は、その案件に属する商談の deal_kind（保存済み）または商談名からの推定で判定（過去失注 > コールド > 通常）。
// クエリ時に算出するので、商談履歴で種別を変えれば常に最新の値になる。
export async function accountKindRows({ from, to } = {}) {
  if (!pool) return [];
  const cond = [], vals = [];
  let i = 1;
  if (from) { cond.push(`apj.meeting_date >= $${i++}`); vals.push(from); }
  if (to) { cond.push(`apj.meeting_date <= $${i++}`); vals.push(to); }
  const where = cond.length ? "WHERE " + cond.join(" AND ") : "";
  try {
    const { rows } = await pool.query(
      `SELECT apj.account_key, apj.rep_name, apj.current_phase,
              apj.phase1_reached, apj.phase2_reached, apj.phase3_reached, apj.phase4_reached,
              COALESCE(rtm.team_name,'未分類') AS team_name,
              k.deal_kind
       FROM account_phase_judgments apj
       LEFT JOIN rep_team_mapping rtm ON apj.rep_name = rtm.rep_name
       LEFT JOIN LATERAL (
         SELECT CASE
           WHEN bool_or(COALESCE(m.deal_kind,'')='過去失注' OR m.title ~ '(過去失注|既存失注|失注済|再アプローチ|掘り起こし)') THEN '過去失注'
           WHEN bool_or(COALESCE(m.deal_kind,'')='コールド' OR m.title ~* '(コールド|cold|新規開拓|テレアポ|飛び込み)') THEN 'コールド'
           ELSE '通常'
         END AS deal_kind
         FROM meetings m
         WHERE COALESCE(NULLIF(m.account,''), m.title) = apj.account_key
       ) k ON true
       ${where}`,
      vals
    );
    return rows;
  } catch (e) { console.error("[db] accountKindRows", e.message); return []; }
}
// 期間内の判定結果（チーム/グループ名を結合）— ダッシュボードの集計用
export async function phaseRows({ from, to } = {}) {
  if (!pool) return [];
  const cond = [], vals = [];
  let i = 1;
  if (from) { cond.push(`pj.meeting_date >= $${i++}`); vals.push(from); }
  if (to) { cond.push(`pj.meeting_date <= $${i++}`); vals.push(to); }
  const where = cond.length ? "WHERE " + cond.join(" AND ") : "";
  try {
    const { rows } = await pool.query(
      `SELECT pj.bot_id, pj.rep_name, pj.rep_email, pj.meeting_date, pj.current_phase,
              pj.phase1_reached, pj.phase2_reached, pj.phase3_reached, pj.phase4_reached,
              pj.next_action, pj.risk,
              COALESCE(rtm.team_name,'未分類') AS team_name,
              COALESCE(rtm.group_name,'直販') AS group_name
       FROM phase_judgments pj
       LEFT JOIN rep_team_mapping rtm ON pj.rep_name = rtm.rep_name
       ${where}
       ORDER BY pj.meeting_date`,
      vals
    );
    return rows;
  } catch (e) { console.error("[db] phaseRows", e.message); return []; }
}
// 期間粒度ごとのフェーズ3到達率の推移（SQL集計）
export async function phaseTrend({ granularity = "week", from, to } = {}) {
  if (!pool) return [];
  const gran = ["day", "week", "month"].includes(granularity) ? granularity : "week";
  const cond = [], vals = [];
  let i = 1;
  if (from) { cond.push(`meeting_date >= $${i++}`); vals.push(from); }
  if (to) { cond.push(`meeting_date <= $${i++}`); vals.push(to); }
  const where = cond.length ? "WHERE " + cond.join(" AND ") : "";
  try {
    const { rows } = await pool.query(
      `SELECT DATE_TRUNC('${gran}', meeting_date) AS period,
              COUNT(*)::int AS total,
              SUM(CASE WHEN phase3_reached THEN 1 ELSE 0 END)::int AS phase3_count
       FROM phase_judgments
       ${where}
       GROUP BY period ORDER BY period`,
      vals
    );
    return rows;
  } catch (e) { console.error("[db] phaseTrend", e.message); return []; }
}
export async function listRepTeams() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`SELECT rep_name, team_name, group_name, COALESCE(product,'') AS product FROM rep_team_mapping ORDER BY group_name, team_name, rep_name`);
    return rows;
  } catch { return []; }
}
// 担当者名 → プロダクト（DOC / MOCHICA）のマッピング
export async function listRepProducts() {
  if (!pool) return {};
  try {
    const { rows } = await pool.query(`SELECT rep_name, COALESCE(product,'') AS product FROM rep_team_mapping`);
    const m = {};
    for (const r of rows) if (r.product) m[(r.rep_name || '').trim()] = r.product;
    return m;
  } catch { return {}; }
}
// 判定結果に出てくる担当者名（マッピング候補）
export async function listJudgmentReps() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`SELECT rep_name, COUNT(*)::int AS n FROM phase_judgments WHERE rep_name IS NOT NULL AND rep_name <> '' GROUP BY rep_name ORDER BY n DESC`);
    return rows;
  } catch { return []; }
}
export async function upsertRepTeam(repName, teamName, groupName = "直販", product = "") {
  if (!pool || !repName) return;
  try {
    await pool.query(
      `INSERT INTO rep_team_mapping (rep_name, team_name, group_name, product) VALUES ($1,$2,$3,$4)
       ON CONFLICT (rep_name) DO UPDATE SET team_name=$2, group_name=$3, product=$4`,
      [repName, teamName || "未分類", groupName || "直販", product || null]
    );
  } catch (e) { console.error("[db] upsertRepTeam", e.message); }
}
export async function deleteRepTeam(repName) {
  if (!pool || !repName) return;
  try { await pool.query(`DELETE FROM rep_team_mapping WHERE rep_name=$1`, [repName]); } catch {}
}

// ===== 事前ブリーフのキャッシュ =====
export async function getDealBrief(companyKey) {
  if (!pool || !companyKey) return null;
  try {
    const { rows } = await pool.query(`SELECT company_key, company_name, brief, based_on, generated_at FROM deal_briefs WHERE company_key=$1`, [companyKey]);
    return rows[0] || null;
  } catch { return null; }
}
export async function saveDealBrief(companyKey, companyName, brief, basedOn) {
  if (!pool || !companyKey) return;
  try {
    await pool.query(
      `INSERT INTO deal_briefs (company_key, company_name, brief, based_on, generated_at)
       VALUES ($1,$2,$3::jsonb,$4,now())
       ON CONFLICT (company_key) DO UPDATE SET company_name=$2, brief=$3::jsonb, based_on=$4, generated_at=now()`,
      [companyKey, companyName || "", JSON.stringify(brief || {}), basedOn || 0]
    );
  } catch (e) { console.error("[db] saveDealBrief", e.message); }
}
export async function listInterns() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`SELECT email, name FROM interns ORDER BY name`);
    return rows;
  } catch { return []; }
}
// ===== インサイド出勤シフト =====
export async function listInsideShifts(fromDay, toDay) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT email, name, to_char(day,'YYYY-MM-DD') AS day, start_min, end_min, COALESCE(absent,false) AS absent
         FROM inside_shifts WHERE day >= $1 AND day <= $2 ORDER BY day, name`,
      [fromDay, toDay]);
    return rows;
  } catch (e) { console.error("[db] listInsideShifts", e.message); return []; }
}
// シフト提出（インターン専用リンク）まわり。person は "shift:<名前>"、name は表示名。
export async function listShiftPersonNames() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`SELECT DISTINCT name FROM inside_shifts WHERE email LIKE 'shift:%' AND COALESCE(name,'') <> '' ORDER BY name`);
    return rows.map((r) => r.name);
  } catch (e) { console.error("[db] listShiftPersonNames", e.message); return []; }
}
export async function isShiftSubmitted(person, ym) {
  if (!pool) return false;
  try { const { rows } = await pool.query(`SELECT 1 FROM shift_submissions WHERE person=$1 AND ym=$2`, [person, ym]); return !!rows.length; }
  catch (e) { console.error("[db] isShiftSubmitted", e.message); return false; }
}
export async function setShiftSubmitted(person, ym, on) {
  if (!pool) return;
  try {
    if (on) await pool.query(`INSERT INTO shift_submissions (person, ym) VALUES ($1,$2) ON CONFLICT (person, ym) DO UPDATE SET submitted_at=now()`, [person, ym]);
    else await pool.query(`DELETE FROM shift_submissions WHERE person=$1 AND ym=$2`, [person, ym]);
  } catch (e) { console.error("[db] setShiftSubmitted", e.message); }
}
// その人のその月のシフトを丸ごと置き換える（提出/保存で使う）。ロック中は呼ばない。
export async function replaceMonthShifts(person, name, ym, items) {
  if (!pool) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`DELETE FROM inside_shifts WHERE email=$1 AND to_char(day,'YYYY-MM')=$2`, [person, ym]);
    for (const it of (items || [])) {
      const day = String(it.day || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const sm = it.start_min == null ? null : parseInt(it.start_min, 10);
      const em = it.end_min == null ? null : parseInt(it.end_min, 10);
      const ok = sm != null && em != null && !isNaN(sm) && !isNaN(em) && em > sm;
      await client.query(
        `INSERT INTO inside_shifts (email, name, day, start_min, end_min, updated_at) VALUES ($1,$2,$3,$4,$5,now())
         ON CONFLICT (email, day) DO UPDATE SET name=$2, start_min=$4, end_min=$5, updated_at=now()`,
        [person, name || "", day, ok ? sm : null, ok ? em : null]);
    }
    await client.query("COMMIT");
  } catch (e) { try { await client.query("ROLLBACK"); } catch {} console.error("[db] replaceMonthShifts", e.message); }
  finally { client.release(); }
}
export async function listMonthShifts(person, ym) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT to_char(day,'YYYY-MM-DD') AS day, start_min, end_min FROM inside_shifts WHERE email=$1 AND to_char(day,'YYYY-MM')=$2 ORDER BY day`,
      [person, ym]);
    return rows;
  } catch (e) { console.error("[db] listMonthShifts", e.message); return []; }
}

export async function upsertInsideShift(email, name, day, startMin, endMin) {
  if (!pool || !email || !day) return;
  const em = String(email).trim().toLowerCase();
  try {
    if (startMin == null || endMin == null) {
      await pool.query(`DELETE FROM inside_shifts WHERE email=$1 AND day=$2 AND COALESCE(absent,false)=false`, [em, day]);
      await pool.query(`UPDATE inside_shifts SET start_min=NULL, end_min=NULL, updated_at=now() WHERE email=$1 AND day=$2`, [em, day]).catch(() => {});
    } else {
      await pool.query(
        `INSERT INTO inside_shifts (email, name, day, start_min, end_min, updated_at)
         VALUES ($1,$2,$3,$4,$5,now())
         ON CONFLICT (email, day) DO UPDATE SET name=$2, start_min=$4, end_min=$5, updated_at=now()`,
        [em, String(name || "").trim(), day, startMin, endMin]);
    }
  } catch (e) { console.error("[db] upsertInsideShift", e.message); }
}
// ある期間の出勤予定をまとめて消す（PDF取り込みで「置き換える」ときに使う）。emails を渡すとその人たちだけ。
export async function deleteInsideShiftsBetween(fromDay, toDay, emails = null) {
  if (!pool || !fromDay || !toDay) return 0;
  try {
    const r = emails && emails.length
      ? await pool.query(`DELETE FROM inside_shifts WHERE day >= $1::date AND day <= $2::date AND email = ANY($3)`, [fromDay, toDay, emails.map((e) => String(e).toLowerCase())])
      : await pool.query(`DELETE FROM inside_shifts WHERE day >= $1::date AND day <= $2::date`, [fromDay, toDay]);
    return r.rowCount || 0;
  } catch (e) { console.error("[db] deleteInsideShiftsBetween", e.message); return 0; }
}
// ===== デイリーのアポ目標 =====
export async function getDailyTargets(day) {
  if (!pool) return {};
  try {
    const { rows } = await pool.query(`SELECT who, target FROM daily_apo_targets WHERE day=$1`, [day]);
    const out = {}; for (const r of rows) out[r.who] = r.target; return out;
  } catch { return {}; }
}
export async function setDailyTarget(who, day, target) {
  if (!pool || !who || !day) return;
  try {
    await pool.query(
      `INSERT INTO daily_apo_targets (who, day, target, updated_at) VALUES ($1,$2,$3,now())
       ON CONFLICT (who, day) DO UPDATE SET target=$3, updated_at=now()`,
      [String(who), day, Math.max(0, parseInt(target, 10) || 0)]);
  } catch (e) { console.error("[db] setDailyTarget", e.message); }
}
// 稼働時間の手動上書き（時間）。
export async function getDailyHours(day) {
  if (!pool) return {};
  try {
    const { rows } = await pool.query(`SELECT who, hours FROM daily_hours WHERE day=$1`, [day]);
    const out = {}; for (const r of rows) out[r.who] = Number(r.hours); return out;
  } catch { return {}; }
}
// 稼働時間の手入力を消す（カレンダーから読み直すとき）
export async function clearDailyHours(day, whos) {
  if (!pool || !day || !whos || !whos.length) return 0;
  try { const r = await pool.query(`DELETE FROM daily_hours WHERE day=$1 AND who = ANY($2)`, [day, whos.map(String)]); return r.rowCount || 0; }
  catch (e) { console.error("[db] clearDailyHours", e.message); return 0; }
}
export async function setDailyHours(who, day, hours) {
  if (!pool || !who || !day) return;
  const h = Math.max(0, Math.round((Number(hours) || 0) * 100) / 100);
  try {
    await pool.query(
      `INSERT INTO daily_hours (who, day, hours, updated_at) VALUES ($1,$2,$3,now())
       ON CONFLICT (who, day) DO UPDATE SET hours=$3, updated_at=now()`,
      [String(who), day, h]);
  } catch (e) { console.error("[db] setDailyHours", e.message); }
}
// 架電ログから、かけた人×日ごとの最初/最後の架電時刻（JST・HH:MM）と件数を返す（出退勤の推定に使う）。
export async function callSpansByDay(fromDay, toDay) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT lower(caller) AS caller,
              to_char(at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD') AS day,
              to_char(min(at) AT TIME ZONE 'Asia/Tokyo','HH24:MI') AS first_hm,
              to_char(max(at) AT TIME ZONE 'Asia/Tokyo','HH24:MI') AS last_hm,
              count(*)::int AS cnt
         FROM call_logs
        WHERE at >= ($1)::date AND at < (($2)::date + INTERVAL '1 day') AND COALESCE(caller,'') <> '' AND COALESCE(result,'') <> '資料送付'
        GROUP BY 1,2`,
      [fromDay, toDay]);
    return rows;
  } catch (e) { console.error("[db] callSpansByDay", e.message); return []; }
}
export async function upsertIntern(email, name) {
  if (!pool || !email) return;
  const em = String(email).trim().toLowerCase();
  try {
    await pool.query(
      `INSERT INTO interns (email, name) VALUES ($1,$2)
       ON CONFLICT (email) DO UPDATE SET name=$2`,
      [em, String(name || "").trim() || em]
    );
  } catch (e) { console.error("[db] upsertIntern", e.message); }
}
export async function deleteIntern(email) {
  if (!pool || !email) return;
  try { await pool.query(`DELETE FROM interns WHERE email=$1`, [String(email).trim().toLowerCase()]); } catch {}
}

// 録音から取り込んだ印を付ける（履歴に必ず出すため）
export async function markMeetingImported(botId) {
  if (!pool || !botId) return;
  try { await pool.query(`UPDATE meetings SET imported_at=now(), updated_at=now() WHERE bot_id=$1`, [botId]); }
  catch (e) { console.error("[db] markMeetingImported", e.message); }
}

// 商談にアポ獲得者（インターン名）を記録する。manual=true なら「手入力」の印を付け、照合で消えない。
// 割り振りの「札」：同じアポを、別々のサーバー（デプロイ中の新旧など）から同時に割り振らないために、DBで1つだけ取れる札を使う。
// 取れたら true。3分たった札は、落ちた処理のものとみなして取り直せる。
export async function claimAssign(slug, { force = false } = {}) {
  if (!pool || !slug) return true;
  try {
    await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS assign_claim_at TIMESTAMPTZ;`).catch(() => {});
    const { rows } = await pool.query(
      `UPDATE smart_links SET assign_claim_at = now()
        WHERE slug = $1 AND (assign_claim_at IS NULL OR assign_claim_at < now() - interval '3 minutes')
          AND ($2 OR auto_assigned_at IS NULL OR COALESCE(current_owner,'') = '')
        RETURNING slug`, [slug, !!force]);
    return rows.length > 0;
  } catch (e) { console.error("[db] claimAssign", e.message); return true; }
}
export async function releaseAssign(slug) {
  if (!pool || !slug) return;
  try { await pool.query(`UPDATE smart_links SET assign_claim_at = NULL WHERE slug = $1`, [slug]); } catch {}
}
export async function setMeetingApoSetter(botId, name, manual = false) {
  if (!pool || !botId) return;
  const val = name == null || name === "" ? null : String(name);
  try {
    if (manual) {
      // 手入力：印を立てる（未設定に戻す場合は印も外す）
      await pool.query(`UPDATE meetings SET apo_setter=$2, apo_setter_manual=$3, updated_at=now() WHERE bot_id=$1`,
        [botId, val, val != null]);
    } else {
      // 自動：手入力済みの商談は上書きしない
      await pool.query(`UPDATE meetings SET apo_setter=$2, updated_at=now() WHERE bot_id=$1 AND apo_setter_manual IS NOT TRUE`,
        [botId, val]);
    }
  } catch (e) { console.error("[db] setMeetingApoSetter", e.message); }
}
// 照合し直す前に、対象期間のアポ獲得者を一度クリアする（手入力は消さない）。
export async function clearApoSetters({ from, to } = {}) {
  if (!pool) return;
  const cond = ["apo_setter_manual IS NOT TRUE"], vals = []; let i = 1;
  if (from) { cond.push(`created_at >= $${i++}`); vals.push(from); }
  if (to) { cond.push(`created_at < ($${i++}::date + interval '1 day')`); vals.push(to); }
  const where = "WHERE " + cond.join(" AND ");
  try { await pool.query(`UPDATE meetings SET apo_setter=NULL ${where}`, vals); } catch (e) { console.error("[db] clearApoSetters", e.message); }
}
// ダッシュボード用：期間内の実施済み商談（文字起こしあり・商談カテゴリ）と記録済みアポ獲得者を返す
export async function listApoMeetings({ from, to } = {}) {
  if (!pool) return [];
  const cond = [
    `(jsonb_typeof(transcript)='array' AND jsonb_array_length(transcript) > 0)`,
    `(category IS NULL OR category = '商談')`,
  ];
  const vals = []; let i = 1;
  if (from) { cond.push(`created_at >= $${i++}`); vals.push(from); }
  if (to) { cond.push(`created_at < ($${i++}::date + interval '1 day')`); vals.push(to); }
  const where = "WHERE " + cond.join(" AND ");
  try {
    const { rows } = await pool.query(
      `SELECT bot_id, title, created_at, apo_setter, owner FROM meetings ${where} ORDER BY created_at DESC`, vals);
    return rows;
  } catch (e) { console.error("[db] listApoMeetings", e.message); return []; }
}

// Notion送信済みの記録（ユーザー単位・重複防止用）
export async function listNotionSent(owner) {
  if (!pool) return new Set();
  try {
    const { rows } = await pool.query(`SELECT bot_id FROM notion_sent WHERE owner=$1`, [owner || ""]);
    return new Set(rows.map((r) => r.bot_id));
  } catch (e) {
    console.error("[db] listNotionSent", e.message);
    return new Set();
  }
}
export async function markNotionSent(owner, botId, pageUrl) {
  if (!pool) return;
  try {
    await pool.query(
      `INSERT INTO notion_sent (owner, bot_id, page_url) VALUES ($1,$2,$3)
       ON CONFLICT (owner, bot_id) DO UPDATE SET page_url=$3, sent_at=now()`,
      [owner || "", botId, pageUrl || ""]
    );
  } catch (e) {
    console.error("[db] markNotionSent", e.message);
  }
}

// Mux再生ID（アップロード動画のVOD）を保存
export async function setMeetingMux(botId, playbackId) {
  if (!pool) return;
  try {
    await pool.query(`UPDATE meetings SET mux_playback_id=$2, updated_at=now() WHERE bot_id=$1`, [botId, playbackId || ""]);
  } catch (e) {
    console.error("[db] setMeetingMux", e.message);
  }
}

// 商談メモ（手入力）を保存
export async function saveMeetingNote(botId, note) {
  if (!pool) return;
  try {
    await pool.query(`UPDATE meetings SET note=$2, updated_at=now() WHERE bot_id=$1`, [botId, note || ""]);
  } catch (e) {
    console.error("[db] saveMeetingNote", e.message);
  }
}

// ===== ネクストアクション（案件単位） =====
export async function syncAccountActionItems(account) {
  if (!pool || !account) return;
  try {
    const { rows } = await pool.query(
      `SELECT bot_id, summary FROM meetings WHERE COALESCE(NULLIF(account,''), title) = $1`,
      [account]
    );
    for (const r of rows) {
      const items = (r.summary && r.summary.action_items) || [];
      for (const t of items) {
        const text = String(t || "").trim();
        if (!text) continue;
        await pool.query(
          `INSERT INTO action_items (account, bot_id, text, source)
           SELECT $1,$2,$3,'ai'
           WHERE NOT EXISTS (SELECT 1 FROM action_items WHERE account=$1 AND bot_id=$2 AND text=$3)`,
          [account, r.bot_id, text]
        );
      }
    }
  } catch (e) {
    console.error("[db] syncAccountActionItems", e.message);
  }
}
export async function listActionItems(account) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT * FROM action_items WHERE account=$1 ORDER BY done ASC, due_date ASC NULLS LAST, created_at ASC`,
      [account]
    );
    return rows;
  } catch {
    return [];
  }
}
export async function addActionItem({ account, botId, text, owner, source, due }) {
  if (!pool || !account || !text) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO action_items (account, bot_id, text, owner, source, due_date) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [account, botId || null, text, owner || "", source || "manual", due || null]
    );
    return rows[0]?.id || null;
  } catch (e) {
    console.error("[db] addActionItem", e.message);
    return null;
  }
}
export async function updateActionItem(id, { done, text, due }) {
  if (!pool) return;
  const sets = [];
  const vals = [id];
  if (done !== undefined) { vals.push(!!done); sets.push(`done=$${vals.length}`); }
  if (text !== undefined) { vals.push(text); sets.push(`text=$${vals.length}`); }
  if (due !== undefined) { vals.push(due || null); sets.push(`due_date=$${vals.length}`); }
  if (!sets.length) return;
  try {
    await pool.query(`UPDATE action_items SET ${sets.join(", ")} WHERE id=$1`, vals);
  } catch (e) {
    console.error("[db] updateActionItem", e.message);
  }
}
export async function deleteActionItem(id) {
  if (!pool) return;
  try { await pool.query(`DELETE FROM action_items WHERE id=$1`, [id]); } catch (e) { console.error("[db] deleteActionItem", e.message); }
}

// ===== 案件ステータス =====
const VALID_STATUS = ["進行中", "受注", "失注", "保留"];
export async function listDealStatuses() {
  if (!pool) return {};
  try {
    const { rows } = await pool.query(`SELECT account, status, manual FROM deal_status`);
    const map = {};
    for (const r of rows) map[r.account] = { status: r.status, manual: r.manual };
    return map;
  } catch {
    return {};
  }
}
export async function setDealStatus(account, { status, manual, note }) {
  if (!pool || !account) return;
  if (status && !VALID_STATUS.includes(status)) return;
  try {
    await pool.query(
      `INSERT INTO deal_status (account, status, manual, note, updated_at)
       VALUES ($1, COALESCE($2,'進行中'), COALESCE($3,false), $4, now())
       ON CONFLICT (account) DO UPDATE SET
         status = COALESCE($2, deal_status.status),
         manual = COALESCE($3, deal_status.manual),
         note = COALESCE($4, deal_status.note),
         updated_at = now()`,
      [account, status || null, manual === undefined ? null : manual, note || null]
    );
  } catch (e) {
    console.error("[db] setDealStatus", e.message);
  }
}
// AI自動更新：手動上書きされていない案件だけ更新
export async function setDealStatusAuto(account, status) {
  if (!pool || !account || !VALID_STATUS.includes(status)) return;
  try {
    await pool.query(
      `INSERT INTO deal_status (account, status, manual, updated_at)
       VALUES ($1, $2, false, now())
       ON CONFLICT (account) DO UPDATE SET
         status = CASE WHEN deal_status.manual THEN deal_status.status ELSE $2 END,
         updated_at = now()`,
      [account, status]
    );
  } catch (e) {
    console.error("[db] setDealStatusAuto", e.message);
  }
}

// 登録ユーザー一覧（営業担当の付け替え用）
export async function listUsers() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`SELECT email, name FROM users ORDER BY name NULLS LAST, email`);
    return rows;
  } catch {
    return [];
  }
}

// カスタム分析（ユーザー定義プロンプトの実行結果）を商談に保存
export async function saveCustomAnalysis(botId, text) {
  if (!pool) return;
  try {
    await pool.query(`UPDATE meetings SET custom_analysis=$2 WHERE bot_id=$1`, [botId, text || null]);
  } catch (e) { console.error("[db] saveCustomAnalysis", e.message); }
}

export async function getMeeting(botId) {
  if (!pool) return null;
  const { rows } = await pool.query(`SELECT * FROM meetings WHERE bot_id=$1`, [botId]);
  return rows[0] || null;
}

// 商談を削除
export async function deleteMeeting(botId) {
  if (!pool) return;
  try {
    await pool.query(`DELETE FROM meetings WHERE bot_id=$1`, [botId]);
  } catch (e) {
    console.error("[db] deleteMeeting", e.message);
    throw e;
  }
}

// アップロード処理の状態（processing/done/error）
export async function setMeetingStatus(botId, status) {
  if (!pool) return;
  try {
    await pool.query(`UPDATE meetings SET status=$2, updated_at=now() WHERE bot_id=$1`, [botId, status || null]);
  } catch (e) {
    console.error("[db] setMeetingStatus", e.message);
  }
}

// 履歴画面からの再生成（要約＋営業フィードバック）を保存
export async function saveAnalysis(botId, { summary, feedback }) {
  if (!pool) return { persisted: false };
  try {
    await pool.query(
      `UPDATE meetings SET summary=$2, feedback=$3, updated_at=now() WHERE bot_id=$1`,
      [botId, summary ? JSON.stringify(summary) : null, feedback ? JSON.stringify(feedback) : null]
    );
    return { persisted: true };
  } catch (e) {
    console.error("[db] saveAnalysis", e.message);
    return { persisted: false };
  }
}

// 深掘り分析（スコア・BANT等）を保存
export async function saveDeepAnalysis(botId, analysis) {
  if (!pool) return { persisted: false };
  try {
    await pool.query(`UPDATE meetings SET analysis=$2, updated_at=now() WHERE bot_id=$1`, [
      botId,
      analysis ? JSON.stringify(analysis) : null,
    ]);
    return { persisted: true };
  } catch (e) {
    console.error("[db] saveDeepAnalysis", e.message);
    return { persisted: false };
  }
}

// ---- アプリ設定（DB保存＋メモリfallback） ----
let memSettings = {}; // DB未設定時の一時保存

export async function getSettings() {
  if (!pool) return { ...memSettings };
  try {
    const { rows } = await pool.query(`SELECT data FROM settings WHERE id=1`);
    return rows[0]?.data || {};
  } catch {
    return {};
  }
}

export async function saveSettings(obj) {
  memSettings = { ...memSettings, ...obj };
  if (!pool) return { persisted: false };
  try {
    await pool.query(
      `INSERT INTO settings (id, data) VALUES (1, $1)
       ON CONFLICT (id) DO UPDATE SET data = settings.data || $1`,
      [JSON.stringify(obj)]
    );
    return { persisted: true };
  } catch (e) {
    console.error("[db] saveSettings", e.message);
    return { persisted: false };
  }
}

// 判定（deal_events）がまだ無い商談を返す。定期スイープで自動判定するために使う。
// 文字起こしがあり、区分が「商談」（または未設定）のものだけ。新しい順。
export async function listUnjudgedMeetings(limit = 5) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT m.bot_id FROM meetings m
       LEFT JOIN deal_events e ON e.bot_id = m.bot_id
       WHERE e.id IS NULL
         AND (m.category IS NULL OR m.category = '' OR m.category = '商談')
         AND m.transcript IS NOT NULL AND jsonb_array_length(m.transcript) > 3
       ORDER BY m.created_at DESC
       LIMIT $1`,
      [limit]
    );
    return rows.map((r) => r.bot_id);
  } catch (e) { console.error("[db] listUnjudgedMeetings", e.message); return []; }
}

// 勝ち/負けパターン分析（インサイト）のキャッシュ
export async function getWinInsight(scopeKey) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM win_insights WHERE scope_key=$1`, [scopeKey]);
    return rows[0] || null;
  } catch { return null; }
}
export async function saveWinInsight(scopeKey, scopeLabel, insight, wonCount, lostCount) {
  if (!pool) return;
  try {
    await pool.query(
      `INSERT INTO win_insights (scope_key, scope_label, insight, won_count, lost_count, generated_at)
       VALUES ($1,$2,$3,$4,$5, now())
       ON CONFLICT (scope_key) DO UPDATE SET scope_label=$2, insight=$3, won_count=$4, lost_count=$5, generated_at=now()`,
      [scopeKey, scopeLabel || "", JSON.stringify(insight), wonCount || 0, lostCount || 0]
    );
  } catch (e) { console.error("[db] saveWinInsight", e.message); }
}

// ---- カレンダー予約Botの重複防止（event_id → bot_id） ----
const memScheduled = new Map();

export async function isScheduled(eventId) {
  if (!pool) return memScheduled.has(eventId);
  try {
    const { rows } = await pool.query(`SELECT 1 FROM calendar_bots WHERE event_id=$1`, [eventId]);
    return rows.length > 0;
  } catch {
    return false;
  }
}

export async function markScheduled(eventId, botId, startTime) {
  memScheduled.set(eventId, botId);
  if (!pool) return;
  try {
    await pool.query(
      `INSERT INTO calendar_bots (event_id, bot_id, start_time)
       VALUES ($1,$2,$3) ON CONFLICT (event_id) DO NOTHING`,
      [eventId, botId, startTime || null]
    );
  } catch (e) {
    console.error("[db] markScheduled", e.message);
  }
}

// ---- 自動入室するZoom URLの登録（会議開始Webサイトで検知して入室） ----
export async function listAutoJoin(owner) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT id, owner, meeting_id, url, label, enabled, calendar_any, last_joined_at FROM auto_join_meetings WHERE owner=$1 ORDER BY created_at DESC`,
      [owner]
    );
    return rows;
  } catch { return []; }
}
// 会議IDから、登録している全ユーザーの行を引く（Webhook処理用）
export async function findAutoJoinByMeetingId(meetingId) {
  if (!pool || !meetingId) return [];
  try {
    const { rows } = await pool.query(
      `SELECT id, owner, meeting_id, url, label, enabled, calendar_any, last_joined_at FROM auto_join_meetings WHERE meeting_id=$1 AND enabled=TRUE`,
      [String(meetingId)]
    );
    return rows;
  } catch { return []; }
}
export async function addAutoJoin(owner, { meetingId, url, label }) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO auto_join_meetings (owner, meeting_id, url, label) VALUES ($1,$2,$3,$4) RETURNING id`,
      [owner, String(meetingId), url, label || ""]
    );
    return rows[0] && rows[0].id;
  } catch (e) { console.error("[db] addAutoJoin", e.message); return null; }
}
export async function removeAutoJoin(owner, id) {
  if (!pool) return;
  try {
    await pool.query(`DELETE FROM auto_join_meetings WHERE id=$1 AND owner=$2`, [Number(id), owner]);
  } catch (e) { console.error("[db] removeAutoJoin", e.message); }
}
export async function setAutoJoinEnabled(owner, id, enabled) {
  if (!pool) return;
  try {
    await pool.query(`UPDATE auto_join_meetings SET enabled=$3 WHERE id=$1 AND owner=$2`, [Number(id), owner, !!enabled]);
  } catch (e) { console.error("[db] setAutoJoinEnabled", e.message); }
}
export async function setAutoJoinCalendarAny(owner, id, val) {
  if (!pool) return;
  try {
    await pool.query(`UPDATE auto_join_meetings SET calendar_any=$3 WHERE id=$1 AND owner=$2`, [Number(id), owner, !!val]);
  } catch (e) { console.error("[db] setAutoJoinCalendarAny", e.message); }
}
export async function touchAutoJoin(id) {
  if (!pool) return;
  try { await pool.query(`UPDATE auto_join_meetings SET last_joined_at=now() WHERE id=$1`, [Number(id)]); } catch {}
}
// カレンダー監視用：全ユーザーの有効な登録を取得
export async function listAllAutoJoinEnabled() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT id, owner, meeting_id, url, label, calendar_any, last_joined_at FROM auto_join_meetings WHERE enabled=TRUE`
    );
    return rows;
  } catch { return []; }
}

// ---- ユーザー（メール＋パスワード登録） ----
export async function dbGetUser(email) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM users WHERE email=$1`, [email]);
    return rows[0] || null;
  } catch (e) {
    console.error("[db] dbGetUser", e.message);
    return null;
  }
}

export async function dbCreateUser(email, name, passHash) {
  if (!pool) throw new Error("DB未設定（DATABASE_URLが必要）");
  await pool.query(
    `INSERT INTO users (email, name, pass_hash) VALUES ($1,$2,$3)`,
    [email, name || "", passHash]
  );
}

// アカウント設定：表示名・パスワードの更新
export async function dbUpdateUser(email, { name, passHash } = {}) {
  if (!pool) throw new Error("DB未設定（DATABASE_URLが必要）");
  const sets = [], vals = [email];
  let i = 2;
  if (name !== undefined) { sets.push(`name=$${i}`); vals.push(name || ""); i++; }
  if (passHash !== undefined) { sets.push(`pass_hash=$${i}`); vals.push(passHash); i++; }
  if (!sets.length) return;
  await pool.query(`UPDATE users SET ${sets.join(", ")} WHERE email=$1`, vals);
}

// ---- ユーザーごとのGoogleカレンダー連携 ----
export async function saveGoogleToken(owner, refreshToken, googleEmail) {
  if (!pool) return;
  try {
    await pool.query(
      `INSERT INTO google_accounts (owner, refresh_token, google_email, updated_at)
       VALUES ($1,$2,$3,now())
       ON CONFLICT (owner) DO UPDATE SET refresh_token=$2, google_email=$3, updated_at=now()`,
      [owner, refreshToken || null, googleEmail || null]
    );
  } catch (e) {
    console.error("[db] saveGoogleToken", e.message);
  }
}
export async function getGoogleToken(owner) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM google_accounts WHERE owner=$1`, [owner]);
    return rows[0] || null;
  } catch {
    return null;
  }
}
// Google連携済みのユーザー一覧（カレンダー照合の実行者を選ぶために使う）
export async function listGoogleConnectedOwners() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`SELECT owner, google_email FROM google_accounts WHERE refresh_token IS NOT NULL ORDER BY owner`);
    return rows;
  } catch { return []; }
}
export async function deleteGoogleToken(owner) {
  if (!pool) return;
  try {
    await pool.query(`DELETE FROM google_accounts WHERE owner=$1`, [owner]);
  } catch (e) {
    console.error("[db] deleteGoogleToken", e.message);
  }
}
export async function listGoogleAccounts() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT owner, refresh_token, google_email FROM google_accounts WHERE refresh_token IS NOT NULL`
    );
    return rows;
  } catch {
    return [];
  }
}

// ---- まとめ分析のキャッシュ ----
export async function getSetCache(key) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM set_analysis_cache WHERE key=$1`, [key]);
    return rows[0] || null;
  } catch {
    return null;
  }
}
export async function saveSetCache(key, fingerprint, result) {
  if (!pool) return;
  try {
    await pool.query(
      `INSERT INTO set_analysis_cache (key, fingerprint, result, updated_at)
       VALUES ($1,$2,$3,now())
       ON CONFLICT (key) DO UPDATE SET fingerprint=$2, result=$3, updated_at=now()`,
      [key, fingerprint, JSON.stringify(result)]
    );
  } catch (e) {
    console.error("[db] saveSetCache", e.message);
  }
}

// ---- ユーザー別の設定（動作設定・登録リンク・御礼メール例文など） ----
export async function getUserSettings(owner) {
  if (!owner) return {};
  if (!pool) return { ...(memUserSettings[owner] || {}) };
  try {
    const { rows } = await pool.query(`SELECT data FROM user_settings WHERE owner=$1`, [owner]);
    return rows[0]?.data || {};
  } catch {
    return {};
  }
}
const memUserSettings = {};
export async function saveUserSettings(owner, obj) {
  if (!owner) return { persisted: false };
  memUserSettings[owner] = { ...(memUserSettings[owner] || {}), ...obj };
  if (!pool) return { persisted: false };
  try {
    await pool.query(
      `INSERT INTO user_settings (owner, data) VALUES ($1, $2)
       ON CONFLICT (owner) DO UPDATE SET data = user_settings.data || $2`,
      [owner, JSON.stringify(obj)]
    );
    return { persisted: true };
  } catch (e) {
    console.error("[db] saveUserSettings", e.message);
    return { persisted: false };
  }
}

// ---- Salesforce 連携トークン ----
export async function saveSalesforceToken(owner, { refreshToken, instanceUrl, sfUser }) {
  if (!pool) return;
  try {
    await pool.query(
      `INSERT INTO salesforce_accounts (owner, refresh_token, instance_url, sf_user, updated_at)
       VALUES ($1,$2,$3,$4,now())
       ON CONFLICT (owner) DO UPDATE SET
         refresh_token = COALESCE($2, salesforce_accounts.refresh_token),
         instance_url  = COALESCE($3, salesforce_accounts.instance_url),
         sf_user       = COALESCE($4, salesforce_accounts.sf_user),
         updated_at    = now()`,
      [owner, refreshToken || null, instanceUrl || null, sfUser || null]
    );
  } catch (e) {
    console.error("[db] saveSalesforceToken", e.message);
  }
}
export async function getSalesforceToken(owner) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM salesforce_accounts WHERE owner=$1`, [owner]);
    return rows[0] || null;
  } catch {
    return null;
  }
}
export async function deleteSalesforceToken(owner) {
  if (!pool) return;
  try {
    await pool.query(`DELETE FROM salesforce_accounts WHERE owner=$1`, [owner]);
  } catch (e) {
    console.error("[db] deleteSalesforceToken", e.message);
  }
}

// 商談に紐づくSalesforce商談URLを保存
export async function setMeetingSfUrl(botId, url) {
  if (!pool) return;
  try {
    await pool.query(`UPDATE meetings SET sf_url=$2, updated_at=now() WHERE bot_id=$1`, [botId, url || null]);
  } catch (e) {
    console.error("[db] setMeetingSfUrl", e.message);
  }
}

// 商談後のSF活動記録が済んだ印。once記録したら二度と自動記録しない（重複防止）。
export async function setMeetingSfRecorded(botId, at) {
  if (!pool) return;
  try {
    await pool.query(`UPDATE meetings SET sf_recorded_at=$2 WHERE bot_id=$1`, [botId, at || new Date()]);
  } catch (e) {
    console.error("[db] setMeetingSfRecorded", e.message);
  }
}

// カレンダー予定ID群から、その予定に紐づくアポ（smart-link）を引く。
// event_id（アポ作成元）と invite_event_id（作成した商談予定）の両方で照合する。
export async function smartLinksByEventIds(ids) {
  if (!pool || !Array.isArray(ids) || !ids.length) return [];
  try {
    const r = await pool.query(
      `SELECT s.slug, s.current_owner, s.event_id, s.invite_event_id, a.opp_id
         FROM smart_links s
         LEFT JOIN sf_autolaunch a ON a.slug = s.slug
        WHERE s.event_id = ANY($1::text[]) OR s.invite_event_id = ANY($1::text[])`, [ids]);
    return r.rows || [];
  } catch (e) { console.error("[db] smartLinksByEventIds", e.message); return []; }
}

// ---- 自社ナレッジ（チーム共有） ----
export async function listKnowledge() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT id, category, title, body, owner, source_type, source_ref, COALESCE(folder,'') AS folder, created_at FROM knowledge ORDER BY folder, category, id`
    );
    return rows;
  } catch {
    return [];
  }
}
export async function addKnowledge({ category, title, body, owner, sourceType, sourceRef, folder }) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO knowledge (category, title, body, owner, source_type, source_ref, folder) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [category || "その他", title || "", body || "", owner || "", sourceType || "text", sourceRef || "", folder || ""]
    );
    return rows[0]?.id || null;
  } catch (e) {
    console.error("[db] addKnowledge", e.message);
    return null;
  }
}
export async function updateKnowledge(id, { category, title, body, folder }) {
  if (!pool) return;
  try {
    // 渡された項目だけ更新（folderのみの移動も可能に）
    const sets = [];
    const vals = [id];
    if (category !== undefined) { vals.push(category); sets.push(`category=$${vals.length}`); }
    if (title !== undefined) { vals.push(title); sets.push(`title=$${vals.length}`); }
    if (body !== undefined) { vals.push(body); sets.push(`body=$${vals.length}`); }
    if (folder !== undefined) { vals.push(folder || ""); sets.push(`folder=$${vals.length}`); }
    if (!sets.length) return;
    await pool.query(`UPDATE knowledge SET ${sets.join(", ")} WHERE id=$1`, vals);
  } catch (e) {
    console.error("[db] updateKnowledge", e.message);
  }
}

// ---- ナレッジのフォルダ ----
export async function listKbFolders() {
  if (!pool) return [];
  try {
    const a = await pool.query(`SELECT path FROM kb_folders`);
    const b = await pool.query(`SELECT DISTINCT COALESCE(folder,'') AS path FROM knowledge WHERE COALESCE(folder,'') <> ''`);
    const set = new Set();
    for (const r of [...a.rows, ...b.rows]) {
      // 中間パスも全て登録（例 "競合/B社" → "競合" も）
      const parts = String(r.path).split("/").filter(Boolean);
      let acc = "";
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        set.add(acc);
      }
    }
    return [...set].sort();
  } catch {
    return [];
  }
}
export async function addKbFolder(path) {
  if (!pool || !path) return;
  try {
    await pool.query(`INSERT INTO kb_folders (path) VALUES ($1) ON CONFLICT (path) DO NOTHING`, [path]);
  } catch (e) {
    console.error("[db] addKbFolder", e.message);
  }
}
export async function deleteKbFolder(path) {
  if (!pool || !path) return { ok: false, reason: "no path" };
  try {
    // 配下に資料/サブフォルダがあれば削除しない（安全）
    const items = await pool.query(
      `SELECT COUNT(*)::int AS n FROM knowledge WHERE COALESCE(folder,'')=$1 OR COALESCE(folder,'') LIKE $2`,
      [path, path + "/%"]
    );
    const subs = await pool.query(`SELECT COUNT(*)::int AS n FROM kb_folders WHERE path LIKE $1`, [path + "/%"]);
    if ((items.rows[0]?.n || 0) > 0 || (subs.rows[0]?.n || 0) > 0) {
      return { ok: false, reason: "not_empty" };
    }
    await pool.query(`DELETE FROM kb_folders WHERE path=$1`, [path]);
    return { ok: true };
  } catch (e) {
    console.error("[db] deleteKbFolder", e.message);
    return { ok: false, reason: e.message };
  }
}
export async function deleteKnowledge(id) {
  if (!pool) return;
  try {
    await pool.query(`DELETE FROM knowledge WHERE id=$1`, [id]);
  } catch (e) {
    console.error("[db] deleteKnowledge", e.message);
  }
}
// プロンプトに差し込む自社ナレッジ文脈（文字数上限つき）
export async function getKnowledgeContext(maxChars = 6000) {
  if (!pool) return "";
  try {
    const { rows } = await pool.query(
      `SELECT category, title, body FROM knowledge ORDER BY category, id`
    );
    if (!rows.length) return "";
    let out = "";
    for (const r of rows) {
      const line = `[${r.category || "その他"}] ${r.title || ""}: ${(r.body || "").replace(/\s+/g, " ").trim()}\n`;
      if (out.length + line.length > maxChars) break;
      out += line;
    }
    return out.trim();
  } catch {
    return "";
  }
}

// ---- ナレッジのチャンク（RAG用） ----
export async function replaceKnowledgeChunks(knowledgeId, chunks) {
  if (!pool) return;
  try {
    await pool.query(`DELETE FROM knowledge_chunks WHERE knowledge_id=$1`, [knowledgeId]);
    let i = 0;
    for (const c of chunks) {
      await pool.query(
        `INSERT INTO knowledge_chunks (knowledge_id, chunk_index, title, category, text, embedding)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [knowledgeId, i++, c.title || "", c.category || "", c.text || "", c.embedding ? JSON.stringify(c.embedding) : null]
      );
    }
  } catch (e) {
    console.error("[db] replaceKnowledgeChunks", e.message);
  }
}
export async function deleteKnowledgeChunks(knowledgeId) {
  if (!pool) return;
  try {
    await pool.query(`DELETE FROM knowledge_chunks WHERE knowledge_id=$1`, [knowledgeId]);
  } catch (e) {
    console.error("[db] deleteKnowledgeChunks", e.message);
  }
}
// 全チャンク取得（embeddingはJSONパースして返す）
export async function listKnowledgeChunks() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT id, knowledge_id, title, category, text, embedding FROM knowledge_chunks`
    );
    return rows.map((r) => ({
      id: r.id,
      knowledgeId: r.knowledge_id,
      title: r.title,
      category: r.category,
      text: r.text,
      embedding: r.embedding ? safeParse(r.embedding) : null,
    }));
  } catch {
    return [];
  }
}
function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
export async function countEmbeddedChunks() {
  if (!pool) return 0;
  try {
    const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM knowledge_chunks WHERE embedding IS NOT NULL`);
    return rows[0]?.n || 0;
  } catch {
    return 0;
  }
}

// ===== Feature A: deals / deal_events の操作 =====

// 会社名を正規化（表記ゆれ吸収）してマッチ用キーにする
// 会社名の表記ゆれをそろえる（地名・人名によく出るもの）
//   ヶ・ケ・ヵ・が・ガ（〇ヶ崎／〇が崎／〇ガ崎）、ノ・之・の・乃・廼（〇ノ内／〇之内／〇の内）、
//   異体字（髙→高、﨑・嵜・碕→崎、嶋・嶌→島、齋・齊・斉→斎、邊・邉→辺、澤→沢、濱・濵→浜 など）
const _CO_VARIANTS = [
  [/[ヶケヵがガｹ]/g, "ケ"],
  [/[ノ之の乃廼ﾉ]/g, "ノ"],
  [/[髙]/g, "高"], [/[﨑嵜碕埼]/g, "崎"], [/[嶋嶌]/g, "島"], [/[齋齊斉]/g, "斎"],
  [/[邊邉]/g, "辺"], [/[澤]/g, "沢"], [/[濱濵]/g, "浜"], [/[廣]/g, "広"], [/[冨]/g, "富"],
  [/[國]/g, "国"], [/[德]/g, "徳"], [/[瀨]/g, "瀬"], [/[櫻]/g, "桜"], [/[龍]/g, "竜"],
  [/[惠]/g, "恵"], [/[條]/g, "条"], [/[榮]/g, "栄"], [/[藪籔]/g, "薮"], [/[淵渊]/g, "渕"],
  [/[槇]/g, "槙"], [/[曾]/g, "曽"], [/[萬]/g, "万"], [/[壽]/g, "寿"], [/[實]/g, "実"],
  [/[眞]/g, "真"], [/[關]/g, "関"], [/[驛]/g, "駅"], [/[會]/g, "会"], [/[學]/g, "学"],
];
export function foldCompanyVariants(s) {
  let v = String(s || "");
  for (const [re, to] of _CO_VARIANTS) v = v.replace(re, to);
  return v;
}
// 全角英数字・半角カナなどの違いは NFKC でそろえる（SFは半角、kincallは全角、のような違いで一致しないのを防ぐ）
export function normCompanyKey(name) {
  return foldCompanyVariants(String(name || "")
    .normalize("NFKC")
    .replace(/株式会社|（株）|\(株\)|㈱|有限会社|（有）|\(有\)|合同会社|合資会社|一般社団法人|公益社団法人|社会福祉法人|学校法人/g, "")
    .replace(/[\s　]+/g, "")
    .replace(/様$/u, "")
    .trim()
    .toLowerCase());
}

// さらにゆるい会社名キー（「怪しい」一致の判定用）：ひらがな→カタカナ、小さいカナ→大きいカナ、
// 長音・中黒・記号の除去、法人格・支店名などを広めに除く。
const _SMALL_KANA = { "ァ": "ア", "ィ": "イ", "ゥ": "ウ", "ェ": "エ", "ォ": "オ", "ッ": "ツ", "ャ": "ヤ", "ュ": "ユ", "ョ": "ヨ", "ヮ": "ワ", "ヴ": "ブ", "ヰ": "イ", "ヱ": "エ" };
export function looseCompanyKey(name) {
  let v = String(name || "").normalize("NFKC")
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));   // ひらがな→カタカナ
  v = v.replace(/(株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|社団法人|財団法人|社会福祉法人|医療法人社団|医療法人財団|医療法人|学校法人|宗教法人|特定非営利活動法人|NPO法人|生活協同組合|協同組合|\(株\)|\(有\)|\(同\)|\(医\)|\(福\)|\(社\)|\(学\))/gi, "");
  v = v.replace(/(本社|本店|支店|支社|営業所|事業所|出張所)$/u, "");
  v = foldCompanyVariants(v).replace(/[ァィゥェォッャュョヮヴヰヱ]/g, (c) => _SMALL_KANA[c] || c);
  v = v.replace(/[\sー‐‑‒–—―−\-~〜・･,.、。'"’‘`「」『』【】\[\]()（）〔〕<>＜＞:;!?！？&＆+＋\/／\\|｜_＿*＊#＃@＠]/g, "");
  return v.replace(/様$/u, "").toLowerCase();
}

// SFの会社名の集まりに対して「一致」「怪しい一致」を判定する入れ物。
//   exact：normCompanyKey が同じ
//   loose：looseCompanyKey が同じ（表記ゆれ）
//   part ：ゆるいキーの片方がもう片方を含む（4文字以上。グループ会社・支店名つき等）
export function makeCompanyMatcher(names = []) {
  const exact = new Set(), loose = new Set(), subs = new Set(), looseList = new Set();
  for (const n of names) {
    const e = normCompanyKey(n); if (e) exact.add(e);
    const l = looseCompanyKey(n); if (!l) continue;
    loose.add(l); looseList.add(l);
    // 部分文字列は4〜16文字だけ持つ（メモリを抑える。これより長い会社名がまるごと含まれるケースはまれ）
    if (l.length >= 4) for (let i = 0; i < l.length; i++) for (let j = i + 4; j <= Math.min(l.length, i + 16); j++) subs.add(l.slice(i, j));
  }
  const match = (name) => {
    const e = normCompanyKey(name);
    if (e && exact.has(e)) return "exact";
    const l = looseCompanyKey(name);
    if (!l) return null;
    if (loose.has(l)) return "loose";
    if (l.length >= 4 && l.length <= 16 && subs.has(l)) return "part";          // kincall側がSF側に含まれる
    for (let i = 0; i < l.length; i++) for (let j = i + 4; j <= l.length; j++) {
      if ((i > 0 || j < l.length) && looseList.has(l.slice(i, j))) return "part";   // SF側がkincall側に含まれる
    }
    return null;
  };
  return { exact, match, size: exact.size };
}

// 会社名キーの作り方を変えた（NFKC）ので、保存済みのキーを新しいキーに付け替える（起動時・1回だけ。変わる行だけ）。
// 新しいキーの行がすでにあるときは、そちらを残して古い行はそのまま（消さない）。
export async function migrateCompanyKeysNfkc() {
  if (!pool) return { moved: 0 };
  const tables = [
    { t: "deal_briefs", k: "company_key", n: "company_name" },
    { t: "recruit_info", k: "company_key", n: "company" },
    { t: "place_hours", k: "company_key", n: "company" },
    { t: "company_sf_link", k: "norm_key", n: "company" },
  ];
  let moved = 0;
  for (const { t, k, n } of tables) {
    try {
      const { rows } = await pool.query(`SELECT ${k} AS key, ${n} AS name FROM ${t} WHERE ${n} IS NOT NULL AND ${n} <> ''`);
      for (const r of rows) {
        const nk = normCompanyKey(r.name);
        if (!nk || nk === r.key) continue;
        const u = await pool.query(
          `UPDATE ${t} SET ${k} = $2 WHERE ${k} = $1 AND NOT EXISTS (SELECT 1 FROM ${t} WHERE ${k} = $2)`, [r.key, nk]);
        moved += u.rowCount || 0;
      }
    } catch (e) { console.warn(`[db] 会社名キーの付け替え ${t}`, e.message); }
  }
  if (moved) console.log(`[db] 会社名キーをNFKCに付け替えました：${moved}件`);
  return { moved };
}

// ===== 求人情報（kincallの架電先に、会社名で紐づける外部データ）=====
// CSV/スプレッドシートから取り込み、会社名の正規化キーで各架電先に付ける。
// data は {資本金, 媒体記載業種, 採用人数, 掲載終了日, ...} を丸ごと入れるJSONB。
export async function ensureRecruitTable() {
  if (!pool) return;
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS recruit_info (
      company_key TEXT PRIMARY KEY,
      company TEXT,
      data JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
  } catch (e) { console.error("[db] ensureRecruitTable", e.message); }
}

// 取り込み（会社名の正規化キーでupsert）。rows=[{company, data}]
export async function upsertRecruitInfo(rows = []) {
  if (!pool || !Array.isArray(rows) || !rows.length) return { saved: 0, skipped: 0 };
  await ensureRecruitTable();
  let saved = 0, skipped = 0;
  for (const r of rows) {
    const company = String((r && r.company) || "").trim();
    const key = normCompanyKey(company);
    if (!key) { skipped++; continue; }
    try {
      await pool.query(
        `INSERT INTO recruit_info (company_key, company, data, updated_at)
         VALUES ($1,$2,$3,now())
         ON CONFLICT (company_key) DO UPDATE SET company=EXCLUDED.company, data=EXCLUDED.data, updated_at=now()`,
        [key, company, JSON.stringify(r.data || {})]);
      saved++;
    } catch (e) { console.error("[db] upsertRecruitInfo", e.message); skipped++; }
  }
  return { saved, skipped };
}

// 会社名の配列から、正規化キーで求人情報をまとめて引く。返り値: { 正規化キー: data }
export async function getRecruitByCompanies(companies = []) {
  if (!pool || !companies.length) return {};
  const keys = [...new Set(companies.map((c) => normCompanyKey(c)).filter(Boolean))];
  if (!keys.length) return {};
  try {
    const { rows } = await pool.query(
      `SELECT company_key, data FROM recruit_info WHERE company_key = ANY($1)`, [keys]);
    const out = {};
    for (const r of rows) out[r.company_key] = r.data || {};
    return out;
  } catch (e) { console.error("[db] getRecruitByCompanies", e.message); return {}; }
}

export async function recruitInfoCount() {
  if (!pool) return 0;
  try { await ensureRecruitTable(); const { rows } = await pool.query(`SELECT count(*)::int n FROM recruit_info`); return rows[0] ? rows[0].n : 0; }
  catch { return 0; }
}

// アポ目標：ある期間(period,periodKey)の全subjectの目標を { subject: goal } で返す
export async function getApoGoals(period, periodKey) {
  if (!pool) return {};
  try {
    const { rows } = await pool.query(
      `SELECT subject, goal FROM apo_goals WHERE period=$1 AND period_key=$2`, [period, periodKey]);
    const out = {};
    for (const r of rows) out[r.subject] = Number(r.goal) || 0;
    return out;
  } catch (e) { console.error("[db] getApoGoals", e.message); return {}; }
}
export async function setApoGoal(subject, period, periodKey, metricOrGoal, goalMaybe) {
  // 後方互換：4引数(subject,period,periodKey,goal)と5引数(…,metric,goal)の両対応
  let metric = "アポ", goal = metricOrGoal;
  if (goalMaybe !== undefined) { metric = String(metricOrGoal || "アポ"); goal = goalMaybe; }
  if (!pool || !subject || !period || !periodKey) return false;
  try {
    await pool.query(
      `INSERT INTO apo_goals (subject, period, period_key, metric, goal, updated_at)
       VALUES ($1,$2,$3,$4,$5,now())
       ON CONFLICT (subject, period, period_key, metric) DO UPDATE SET goal=EXCLUDED.goal, updated_at=now()`,
      [subject, period, periodKey, metric, Math.max(0, parseInt(goal, 10) || 0)]);
    return true;
  } catch (e) { console.error("[db] setApoGoal", e.message); return false; }
}

// 日次目標を期間で取る。返り値 { subject: { "YYYY-MM-DD": { metric: goal } } }。
export async function getApoGoalsInRange(from, to) {
  if (!pool || !from || !to) return {};
  try {
    const { rows } = await pool.query(
      `SELECT subject, period_key, metric, goal FROM apo_goals
        WHERE period='day' AND period_key BETWEEN $1 AND $2`, [from, to]);
    const out = {};
    for (const r of rows) {
      const s = (out[r.subject] = out[r.subject] || {});
      const d = (s[r.period_key] = s[r.period_key] || {});
      d[r.metric || "アポ"] = Number(r.goal) || 0;
    }
    return out;
  } catch (e) { console.error("[db] getApoGoalsInRange", e.message); return {}; }
}

// 指定した期間(day/week/month)とキーの集合で目標を引く。返り値 { subject: { key: { metric: goal } } }。
export async function getApoGoalsByKeys(period, keys = []) {
  if (!pool || !period || !keys.length) return {};
  try {
    const { rows } = await pool.query(
      `SELECT subject, period_key, metric, goal FROM apo_goals WHERE period=$1 AND period_key = ANY($2)`,
      [period, keys]);
    const out = {};
    for (const r of rows) {
      const s = (out[r.subject] = out[r.subject] || {});
      const k = (s[r.period_key] = s[r.period_key] || {});
      k[r.metric || "アポ"] = Number(r.goal) || 0;
    }
    return out;
  } catch (e) { console.error("[db] getApoGoalsByKeys", e.message); return {}; }
}

// 営業時間キャッシュ：会社名の正規化キーで引く。返り値 { key: {periods, weekday_desc, business_status, found} }
export async function getPlaceHoursByCompanies(companies = []) {
  if (!pool || !companies.length) return {};
  const keys = [...new Set(companies.map((c) => normCompanyKey(c)).filter(Boolean))];
  if (!keys.length) return {};
  try {
    const { rows } = await pool.query(
      `SELECT company_key, periods, weekday_desc, business_status, found, source, updated_at
         FROM place_hours WHERE company_key = ANY($1)`, [keys]);
    const out = {};
    for (const r of rows) out[r.company_key] = { periods: r.periods || [], weekday_desc: r.weekday_desc || [], business_status: r.business_status || "", found: !!r.found, source: r.source || "", updated_at: r.updated_at };
    return out;
  } catch (e) { console.error("[db] getPlaceHoursByCompanies", e.message); return {}; }
}
export async function upsertPlaceHours(company, data = {}) {
  if (!pool) return false;
  const key = normCompanyKey(company);
  if (!key) return false;
  try {
    await pool.query(
      `INSERT INTO place_hours (company_key, company, place_id, periods, weekday_desc, business_status, found, source, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())
       ON CONFLICT (company_key) DO UPDATE SET company=EXCLUDED.company, place_id=EXCLUDED.place_id,
         periods=EXCLUDED.periods, weekday_desc=EXCLUDED.weekday_desc, business_status=EXCLUDED.business_status,
         found=EXCLUDED.found, source=EXCLUDED.source, updated_at=now()`,
      [key, company, data.place_id || null, JSON.stringify(data.periods || []),
       JSON.stringify(data.weekday_desc || []), data.business_status || "", !!data.found, data.source || ""]);
    return true;
  } catch (e) { console.error("[db] upsertPlaceHours", e.message); return false; }
}
// まだ取得していない/古い（既定30日）会社キーを返す。company配列から絞る。
export async function placeHoursMissing(companies = [], staleDays = 30, { onlyNotFound = false } = {}) {
  if (!pool || !companies.length) return [];
  const map = {};   // key -> company（元の表記）
  for (const c of companies) { const k = normCompanyKey(c); if (k && !map[k]) map[k] = c; }
  const keys = Object.keys(map);
  if (!keys.length) return [];
  try {
    // onlyNotFound=true：営業時間が取れた(found=true)ものは対象外にし、未取得＋取れなかった分を取り直す。
    const cond = onlyNotFound
      ? `updated_at > now() - ($2 || ' days')::interval AND found = true`
      : `updated_at > now() - ($2 || ' days')::interval`;
    const { rows } = await pool.query(
      `SELECT company_key FROM place_hours WHERE company_key = ANY($1) AND ${cond}`,
      [keys, String(staleDays)]);
    const skip = new Set(rows.map((r) => r.company_key));
    return keys.filter((k) => !skip.has(k)).map((k) => map[k]);
  } catch (e) { console.error("[db] placeHoursMissing", e.message); return keys.map((k) => map[k]); }
}

// 電話番号（数字だけで比較）で架電先を探す。かけた人の担当ぶんを優先。
export async function findCallTargetByPhone(phone, { caller = "" } = {}) {
  if (!pool) return null;
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length < 6) return null;
  const last9 = digits.slice(-9);   // 国番号や市外局番のゆれを吸収して末尾で照合
  try {
    const { rows } = await pool.query(
      `SELECT id, lead_id, company, assigned_to, phone
         FROM call_targets
        WHERE regexp_replace(coalesce(phone,''), '\\D', '', 'g') LIKE '%' || $1
        ORDER BY (lower(coalesce(assigned_to,'')) = lower($2)) DESC, id DESC
        LIMIT 1`, [last9, String(caller || "").toLowerCase()]);
    return rows[0] || null;
  } catch (e) { console.error("[db] findCallTargetByPhone", e.message); return null; }
}

// Zoom録音の要約キャッシュ
export async function getZoomRecSummary(recId) {
  if (!pool || !recId) return null;
  try { const { rows } = await pool.query(`SELECT * FROM zoom_rec_summaries WHERE rec_id = $1`, [String(recId)]); return rows[0] || null; }
  catch { return null; }
}
export async function saveZoomRecSummary({ recId, targetId, caller = "", at = null, duration = 0, summary = "", downloadUrl = "" }) {
  if (!pool || !recId) return;
  try {
    await pool.query(
      `INSERT INTO zoom_rec_summaries (rec_id, target_id, caller, at, duration, summary, download_url) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (rec_id) DO UPDATE SET summary = EXCLUDED.summary, target_id = EXCLUDED.target_id,
         download_url = COALESCE(NULLIF(EXCLUDED.download_url, ''), zoom_rec_summaries.download_url)`,
      [String(recId), targetId || null, String(caller || "").toLowerCase(), at || null, Math.round(Number(duration) || 0), String(summary || ""), String(downloadUrl || "")]);
  } catch (e) { console.error("[db] saveZoomRecSummary", e.message); }
}
// 記録に使った録音として印を付ける（記録の zoom_rec_id と、キャッシュの log_id）
export async function markZoomRecUsed(recId, logId) {
  if (!pool || !recId || !logId) return;
  try {
    await pool.query(`UPDATE call_logs SET zoom_rec_id = $1 WHERE id = $2`, [String(recId), logId]);
    await pool.query(`UPDATE zoom_rec_summaries SET log_id = $2 WHERE rec_id = $1`, [String(recId), logId]);
  } catch (e) { console.error("[db] markZoomRecUsed", e.message); }
}
// 記録（ログID/SF活動ID）→ Zoom録音ID の対応（履歴で再生ボタンを出すため）
export async function zoomRecMapForTarget(targetId, leadId = "") {
  const out = { byLog: {}, byTask: {} };
  if (!pool) return out;
  try {
    const { rows } = await pool.query(
      `SELECT id, sf_task_id, zoom_rec_id FROM call_logs
        WHERE (target_id = $1 OR ($2 <> '' AND lead_id = $2)) AND zoom_rec_id IS NOT NULL`, [targetId || 0, String(leadId || "")]);
    for (const r of rows) { out.byLog[r.id] = r.zoom_rec_id; if (r.sf_task_id) out.byTask[r.sf_task_id] = r.zoom_rec_id; }
  } catch {}
  return out;
}
// 録音IDごとの長さ（秒）。履歴に「録音 0:27」を出すため
export async function zoomRecDurations(ids = []) {
  const out = {};
  const list = [...new Set((ids || []).filter(Boolean).map(String))];
  if (!pool || !list.length) return out;
  try {
    const { rows } = await pool.query(`SELECT rec_id, duration FROM zoom_rec_summaries WHERE rec_id = ANY($1::text[])`, [list]);
    for (const r of rows) out[r.rec_id] = Number(r.duration || 0);
  } catch {}
  return out;
}
// その相手の、まだ記録に使っていない要約（新しい順・since以降）
export async function findUnusedZoomSummary(targetId, sinceIso) {
  if (!pool || !targetId) return null;
  try {
    const { rows } = await pool.query(
      `SELECT * FROM zoom_rec_summaries s WHERE s.target_id = $1 AND s.log_id IS NULL AND coalesce(s.summary,'') <> ''
          AND s.at >= $2::timestamptz
          AND NOT EXISTS (SELECT 1 FROM call_logs l WHERE l.zoom_rec_id = s.rec_id)
        ORDER BY s.at DESC LIMIT 1`, [targetId, sinceIso]);
    return rows[0] || null;
  } catch (e) { console.error("[db] findUnusedZoomSummary", e.message); return null; }
}

// Zoomの通話録音：反映済みか
export async function isZoomRecProcessed(recId) {
  if (!pool || !recId) return false;
  try { const { rows } = await pool.query(`SELECT 1 FROM call_logs WHERE zoom_rec_id = $1 LIMIT 1`, [String(recId)]); return !!rows.length; }
  catch { return false; }
}
// 録音を載せる記録を探す：①同じ相手で通話時刻の前後60分に本人が付けた記録（手入力）→ ②Zoom同期で作られた記録
export async function findCallLogForZoom({ targetId, at, zoomCallIds = [] } = {}) {
  if (!pool || !targetId) return null;
  try {
    const t = at ? new Date(at) : new Date();
    const { rows } = await pool.query(
      `SELECT id, memo, result, sf_task_id, caller, zoom_rec_id FROM call_logs
        WHERE target_id = $1 AND zoom_call_id IS NULL AND zoom_rec_id IS NULL
          AND at BETWEEN $2::timestamptz - interval '60 minutes' AND $2::timestamptz + interval '60 minutes'
        ORDER BY abs(extract(epoch from (at - $2::timestamptz))) LIMIT 1`, [targetId, t.toISOString()]);
    if (rows[0]) return rows[0];
    const ids = (zoomCallIds || []).filter(Boolean).map((x) => "zoom:" + x);
    if (ids.length) {
      const r2 = await pool.query(
        `SELECT id, memo, result, sf_task_id, caller, zoom_rec_id FROM call_logs WHERE zoom_call_id = ANY($1::text[]) AND zoom_rec_id IS NULL LIMIT 1`, [ids]);
      if (r2.rows[0]) return r2.rows[0];
    }
    return null;
  } catch (e) { console.error("[db] findCallLogForZoom", e.message); return null; }
}
// 記録の説明（memo）の末尾に、通話録音の要約を足す
export async function appendZoomSummary(logId, recId, summary) {
  if (!pool || !logId) return null;
  try {
    // 見出し「【通話録音の要約】」は付けない。会話が無かった（留守電・不在など）ときは何も足さない（2026-11-07 田中さん：パッと見て結果が分かりにくいため）
    let text = String(summary || "").trim();
    if (/^・?\s*会話なし/.test(text) && text.split("\n").filter((l) => l.trim()).length <= 1) text = "";
    const { rows } = await pool.query(
      `UPDATE call_logs SET memo = CASE WHEN $3 = '' THEN memo WHEN coalesce(btrim(memo),'') = '' THEN $3 ELSE memo || E'\n' || $3 END, zoom_rec_id = $2
        WHERE id = $1 RETURNING id, memo, result, sf_task_id, caller`,
      [logId, String(recId), text]);
    return rows[0] || null;
  } catch (e) { console.error("[db] appendZoomSummary", e.message); return null; }
}

// Zoom Phoneの通話を、kincallの架電記録として入れる（zoom_call_idで重複防止）。
export async function addZoomCallLog({ zoomCallId, targetId, leadId = "", company = "", result, memo = "", caller = "", at = null }) {
  if (!pool || !zoomCallId || !targetId || !result) return { ok: false };
  try {
    const { rowCount } = await pool.query(
      `INSERT INTO call_logs (target_id, lead_id, company, result, memo, caller, zoom_call_id, at)
       VALUES ($1,$2,$3,$4,$5,$6,$7, COALESCE($8, now()))
       ON CONFLICT (zoom_call_id) WHERE zoom_call_id IS NOT NULL DO NOTHING`,
      [targetId, leadId || null, company || "", result, memo || "", caller || "", zoomCallId, at]);
    return { ok: true, inserted: rowCount > 0 };
  } catch (e) { console.error("[db] addZoomCallLog", e.message); return { ok: false, error: e.message }; }
}

// 会社名から既存dealを探す（正規化キー一致）。無ければ作成。
export async function resolveDeal({ companyName, owner, team, firstMeetingDate }) {
  if (!pool) return null;
  const key = normCompanyKey(companyName);
  if (!key) return null;
  // 既存を全件から正規化一致で探す（件数は多くないため）
  const { rows } = await pool.query(`SELECT * FROM deals`);
  const found = rows.find((d) => normCompanyKey(d.company_name) === key);
  if (found) return found;
  const dealId = "deal_" + key.replace(/[^a-z0-9ぁ-んァ-ヶ一-龠]/gi, "").slice(0, 40) + "_" + Date.now().toString(36);
  const ins = await pool.query(
    `INSERT INTO deals (deal_id, company_name, owner, team, first_meeting_date, status)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [dealId, companyName || "", owner || "", team || "", firstMeetingDate || null, "進行中"]
  );
  return ins.rows[0];
}

// 同じ会社（正規化キーが同一）で複数のdealsレコードができてしまっている場合に統合する。
// 最も新しく更新されたレコードを正として残し、他のレコードのdeal_eventsをそこへ付け替えて、重複レコードは削除する。
export async function mergeDuplicateDeals() {
  if (!pool) return { merged: 0 };
  const { rows } = await pool.query(`SELECT * FROM deals ORDER BY updated_at DESC`);
  const groups = {};
  for (const d of rows) {
    const key = normCompanyKey(d.company_name);
    if (!key) continue;
    (groups[key] = groups[key] || []).push(d);
  }
  let merged = 0;
  for (const key of Object.keys(groups)) {
    const list = groups[key];
    if (list.length < 2) continue;
    const primary = list[0]; // updated_at DESC なので先頭が最新
    for (const dup of list.slice(1)) {
      try {
        await pool.query(`UPDATE deal_events SET deal_id=$1 WHERE deal_id=$2`, [primary.deal_id, dup.deal_id]);
        await pool.query(`DELETE FROM deals WHERE deal_id=$1`, [dup.deal_id]);
        merged++;
      } catch (e) { console.error("[db] mergeDuplicateDeals", e.message); }
    }
  }
  return { merged };
}

// 受注した日（won_at）。受注になったときに記録し、受注でなくなったら消す。
// 前からある受注は、受注の再商談の日 → 無ければ案件の最終更新日 で一度だけ埋める。
let _wonAtReady = false;
async function ensureDealWonAt() {
  if (!pool) return;
  if (!_wonAtReady) { await sq(`ALTER TABLE deals ADD COLUMN IF NOT EXISTS won_at DATE;`).catch(() => {}); _wonAtReady = true; }
  // 受注なのに受注日が無いもの（前からある受注・はじめから受注で作られた案件）を埋める
  await pool.query(
    `UPDATE deals d SET won_at = COALESCE(
        (SELECT max(e.event_date) FROM deal_events e WHERE e.deal_id = d.deal_id AND e.result = '受注'),
        (d.updated_at AT TIME ZONE 'Asia/Tokyo')::date)
      WHERE d.status = '受注' AND d.won_at IS NULL`).catch((e) => console.error("[db] won_at の埋め直し", e.message));
}
// dealのステータス・更新日時を更新（受注になった日も残す）
export async function updateDealStatus(dealId, status, autoLoseDeadline) {
  if (!pool || !dealId) return;
  try {
    if (!_wonAtReady) await ensureDealWonAt();
    const won = `won_at = CASE WHEN $2 = '受注' THEN COALESCE(CASE WHEN status = '受注' THEN won_at END, (now() AT TIME ZONE 'Asia/Tokyo')::date) ELSE NULL END`;
    if (autoLoseDeadline !== undefined) {
      await pool.query(`UPDATE deals SET ${won}, status=$2, auto_lose_deadline=$3, updated_at=now() WHERE deal_id=$1`, [dealId, status, autoLoseDeadline]);
    } else {
      await pool.query(`UPDATE deals SET ${won}, status=$2, updated_at=now() WHERE deal_id=$1`, [dealId, status]);
    }
  } catch (e) { console.error("[db] updateDealStatus", e.message); }
}
// 期間内に受注した案件（受注した日で数える）
export async function listWonDealsBetween(fromDay, toDay) {
  if (!pool) return [];
  try {
    await ensureDealWonAt();
    const { rows } = await pool.query(
      `SELECT deal_id, company_name, owner, to_char(won_at,'YYYY-MM-DD') AS won_day
         FROM deals WHERE status = '受注' AND won_at >= $1::date AND won_at <= $2::date
        ORDER BY won_at`, [fromDay, toDay]);
    return rows;
  } catch (e) { console.error("[db] listWonDealsBetween", e.message); return []; }
}
// リスト別の実績用：期間内の架電を、かけた人×リスト（とそのグループ）ごとに数える。
//   コール＝架電記録の数、接触＝担当者接触の数、アポ＝アポ獲得になったリードの数（同じリードは1回）
export async function callFrameStatsByCaller(fromDay, toDay) {
  if (!pool) return [];
  try {
    // pj＝その架電より前に、そのリードがジャッジ・営業フォローになっていた（＝ナーチャリングの架電）
    const { rows } = await pool.query(
      `WITH x AS (
         SELECT lower(COALESCE(l.caller,'')) AS caller, l.target_id, l.result, cl.id AS list_id, cl.name AS list_name, t.source AS lead_source,
                (SELECT g.name FROM call_list_groups g WHERE g.id = cl.group_id) AS group_name,
                -- 元のリスト（ナーチャリングへ移す前にいたリスト）。ソースが「要確認」のとき、ここから新規・過去を決める
                COALESCE(ofl.name, t.nurture_from_name, t.origin_list_name) AS origin_name,
                (SELECT g.name FROM call_list_groups g WHERE g.id = ofl.group_id) AS origin_group,
                -- ナーチャリング＝その架電の前にジャッジ・営業フォローになっていた、またはナーチャリングのリストに入っている
                (EXISTS (SELECT 1 FROM call_logs p WHERE p.target_id = l.target_id AND p.at < l.at AND p.result ~ 'ジャッジ|営業フォロー')
                  OR COALESCE(cl.kind,'') = 'nurture' OR cl.name LIKE '%ナーチャリング%') AS pj
           FROM call_logs l
           JOIN call_targets t ON t.id = l.target_id
           JOIN call_lists cl ON cl.id = t.list_id
           LEFT JOIN call_lists ofl ON ofl.id = COALESCE(t.nurture_from_id, t.origin_list_id)
          WHERE COALESCE(l.caller,'') <> ''
            AND (l.at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date AND (l.at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date)
       SELECT caller, list_id, list_name, group_name, lead_source, origin_name, origin_group,
              count(*) FILTER (WHERE NOT pj)::int AS calls,
              count(*) FILTER (WHERE NOT pj AND result ~ '接触')::int AS contacts,
              count(DISTINCT target_id) FILTER (WHERE NOT pj AND result ~ 'アポ獲得')::int AS apos,
              count(*) FILTER (WHERE pj)::int AS nur_calls,
              count(*) FILTER (WHERE pj AND result ~ '接触')::int AS nur_contacts,
              count(DISTINCT target_id) FILTER (WHERE pj AND result ~ 'アポ獲得')::int AS nur_apos
         FROM x GROUP BY 1,2,3,4,5,6,7`, [fromDay, toDay]);
    return rows;
  } catch (e) { console.error("[db] callFrameStatsByCaller", e.message); return []; }
}
// 新規リストのリードが、はじめてナーチャリング（ジャッジ・営業フォロー）になった件数を、そのときかけた人ごとに数える
export async function nurtureInflowByCaller(fromDay, toDay, sources) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT caller, count(*)::int AS n FROM (
          SELECT DISTINCT ON (l.target_id) l.target_id, (l.at AT TIME ZONE 'Asia/Tokyo')::date AS d,
                 lower(COALESCE(l.caller,'')) AS caller, t.source
            FROM call_logs l JOIN call_targets t ON t.id = l.target_id
           WHERE l.result ~ 'ジャッジ|営業フォロー'
           ORDER BY l.target_id, l.at
        ) f
       WHERE d >= $1::date AND d <= $2::date AND source = ANY($3) AND caller <> ''
       GROUP BY 1`, [fromDay, toDay, sources]);
    return rows;
  } catch (e) { console.error("[db] nurtureInflowByCaller", e.message); return []; }
}
// 期間内のアポ獲得を、リスト（とそのグループ）ごと・かけた人ごとに数える（同じリードは1回）。
// 新規リスト（グループ名・リスト名から決まるソースが「新規リスト」の枠）のアポ数に使う。
export async function apoByCallerAndList(fromDay, toDay) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT lower(COALESCE(l.caller,'')) AS caller, cl.id AS list_id, cl.name AS list_name,
              (SELECT g.name FROM call_list_groups g WHERE g.id = cl.group_id) AS group_name,
              count(DISTINCT l.target_id)::int AS apos
         FROM call_logs l
         JOIN call_targets t ON t.id = l.target_id
         JOIN call_lists cl ON cl.id = t.list_id
        WHERE l.result ~ 'アポ獲得' AND COALESCE(l.caller,'') <> ''
          AND (l.at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date AND (l.at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date
        GROUP BY 1,2,3,4`, [fromDay, toDay]);
    return rows;
  } catch (e) { console.error("[db] apoByCallerAndList", e.message); return []; }
}

// 案件名（company_name）を書き換える。会社名抽出ロジックを強化したときに、
// 既存案件を新しい抽出結果で置き換えるバックフィル用。
export async function updateDealCompanyName(dealId, newName) {
  if (!pool || !dealId || !newName) return;
  try {
    await pool.query(`UPDATE deals SET company_name=$2, updated_at=now() WHERE deal_id=$1`, [dealId, newName]);
  } catch (e) { console.error("[db] updateDealCompanyName", e.message); }
}

// ステッパー上で人が進めた進捗を保存する。stage=null で解除（AI判定に戻る）。
export async function setDealManualProgress(dealId, stage, updatedBy) {
  if (!pool || !dealId) return;
  try {
    if (stage == null) {
      await pool.query(`UPDATE deals SET manual_progress=NULL, updated_at=now() WHERE deal_id=$1`, [dealId]);
    } else {
      const payload = { stage: Number(stage), updated_by: updatedBy || "", updated_at: new Date().toISOString() };
      await pool.query(`UPDATE deals SET manual_progress=$2, updated_at=now() WHERE deal_id=$1`, [dealId, JSON.stringify(payload)]);
    }
  } catch (e) { console.error("[db] setDealManualProgress", e.message); }
}

// 「進行中(未設定)」のうち、auto_lose_deadline を過ぎたものを自動で「失注(未定)」に切り替える。
// 戻り値は切り替えた件数。
export async function applyAutoLoseDeadlines(asOf) {
  if (!pool) return 0;
  try {
    const { rowCount } = await pool.query(
      `UPDATE deals SET status='失注(未定)', updated_at=now()
       WHERE status='進行中(未設定)' AND auto_lose_deadline IS NOT NULL AND auto_lose_deadline < $1`,
      [asOf || new Date().toISOString().slice(0, 10)]
    );
    return rowCount || 0;
  } catch (e) { console.error("[db] applyAutoLoseDeadlines", e.message); return 0; }
}

// 同じ商談(bot_id)由来の既存イベントを削除（再抽出時に重複しないように）
export async function deleteDealEventsByBot(botId) {
  if (!pool || !botId) return;
  try { await pool.query(`DELETE FROM deal_events WHERE bot_id=$1`, [botId]); } catch (e) { console.error("[db] deleteDealEventsByBot", e.message); }
}

// 初回商談イベント（deal_events）の指定フィールドを更新する。人が判定を微修正するために使う。
// eventId で1件を対象にする。judgment_month_basis は raw_extraction 側に保存する。
export async function updateDealEventFields(eventId, fields) {
  if (!pool || !eventId) return;
  const sets = [], vals = [eventId];
  let i = 2;
  for (const [k, v] of Object.entries(fields || {})) {
    if (k === "raw_extraction") {
      sets.push(`raw_extraction = COALESCE(raw_extraction, '{}'::jsonb) || $${i}::jsonb`);
      vals.push(JSON.stringify(v));
    } else {
      sets.push(`${k}=$${i}`);
      vals.push(v);
    }
    i++;
  }
  if (!sets.length) return;
  try { await pool.query(`UPDATE deal_events SET ${sets.join(", ")} WHERE id=$1`, vals); }
  catch (e) { console.error("[db] updateDealEventFields", e.message); }
}

// イベントを1件追記
export async function insertDealEvent(ev) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO deal_events
        (deal_id, bot_id, event_date, event_type, meeting_kind, schedule_choice, schedule_choice_detail,
         apply_timing, judgment_month, next_meeting_scheduled, next_meeting_date, result,
         reported_date, apply_date, usage_start_date, confidence, judgment_basis, needs_review, raw_extraction)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       RETURNING *`,
      [
        ev.deal_id || null, ev.bot_id || null, ev.event_date || null, ev.event_type || null,
        ev.meeting_kind || null, ev.schedule_choice || null, ev.schedule_choice_detail || null,
        ev.apply_timing || null, ev.judgment_month || null,
        ev.next_meeting_scheduled == null ? null : !!ev.next_meeting_scheduled,
        ev.next_meeting_date || null, ev.result || null,
        ev.reported_date || null, ev.apply_date || null, ev.usage_start_date || null,
        ev.confidence || null, ev.judgment_basis || null,
        ev.needs_review == null ? false : !!ev.needs_review,
        ev.raw_extraction ? JSON.stringify(ev.raw_extraction) : null,
      ]
    );
    return rows[0];
  } catch (e) { console.error("[db] insertDealEvent", e.message); return null; }
}

// 案件一覧（フィルタ: owner/team/status/期間）
export async function listDeals({ owner, team, status, from, to } = {}) {
  if (!pool) return [];
  const cond = [], vals = []; let i = 1;
  if (owner) { cond.push(`owner=$${i++}`); vals.push(owner); }
  if (team) { cond.push(`team=$${i++}`); vals.push(team); }
  if (status) { cond.push(`status=$${i++}`); vals.push(status); }
  if (from) { cond.push(`first_meeting_date >= $${i++}`); vals.push(from); }
  if (to) { cond.push(`first_meeting_date <= $${i++}`); vals.push(to); }
  const where = cond.length ? "WHERE " + cond.join(" AND ") : "";
  try {
    const { rows } = await pool.query(`SELECT * FROM deals ${where} ORDER BY updated_at DESC`, vals);
    return rows;
  } catch (e) { console.error("[db] listDeals", e.message); return []; }
}

// 1案件＋その履歴
export async function getDealWithEvents(dealId) {
  if (!pool) return null;
  try {
    const d = await pool.query(`SELECT * FROM deals WHERE deal_id=$1`, [dealId]);
    if (!d.rows.length) return null;
    const ev = await pool.query(`SELECT * FROM deal_events WHERE deal_id=$1 ORDER BY event_date, id`, [dealId]);
    return { ...d.rows[0], events: ev.rows };
  } catch (e) { console.error("[db] getDealWithEvents", e.message); return null; }
}

// イベントログ取得（集計元。フィルタ: from/to/owner/team/kind）
export async function listDealEvents({ from, to, owner, team, kind } = {}) {
  if (!pool) return [];
  const cond = [], vals = []; let i = 1;
  if (from) { cond.push(`e.event_date >= $${i++}`); vals.push(from); }
  if (to) { cond.push(`e.event_date <= $${i++}`); vals.push(to); }
  if (kind) { cond.push(`e.meeting_kind = $${i++}`); vals.push(kind); }
  if (owner) { cond.push(`d.owner = $${i++}`); vals.push(owner); }
  // team は deals.team カラムに依存しない（チーム編集後の反映漏れを防ぐため、
  // 呼び出し側で resolveDisplayName + rep_team_mapping を使ってJS側でフィルタする）
  const where = cond.length ? "WHERE " + cond.join(" AND ") : "";
  try {
    const { rows } = await pool.query(
      `SELECT e.*, d.company_name, d.owner, d.team, d.status AS deal_status, d.auto_lose_deadline,
              m.owner AS meeting_owner,
              COALESCE(NULLIF(m.deal_kind,''), '通常') AS deal_kind
       FROM deal_events e
       LEFT JOIN deals d ON d.deal_id = e.deal_id
       LEFT JOIN meetings m ON m.bot_id = e.bot_id
       ${where} ORDER BY e.event_date, e.id`, vals);
    return rows;
  } catch (e) { console.error("[db] listDealEvents", e.message); return []; }
}

// イベントの手動修正（要確認レコードの上書き→needs_review解除）
export async function updateDealEvent(id, patch) {
  if (!pool || !id) return null;
  const allowed = ["schedule_choice", "schedule_choice_detail", "apply_timing", "judgment_month",
    "next_meeting_scheduled", "next_meeting_date", "result", "reported_date", "apply_date",
    "usage_start_date", "confidence", "judgment_basis", "needs_review", "meeting_kind"];
  const sets = [], vals = [id]; let i = 2;
  for (const k of allowed) {
    if (patch[k] !== undefined) { sets.push(`${k}=$${i++}`); vals.push(patch[k] === "" ? null : patch[k]); }
  }
  if (!sets.length) return null;
  try {
    const { rows } = await pool.query(`UPDATE deal_events SET ${sets.join(", ")} WHERE id=$1 RETURNING *`, vals);
    return rows[0];
  } catch (e) { console.error("[db] updateDealEvent", e.message); return null; }
}

// チーム解決（rep_team_mapping から担当者名→チーム）
export async function teamForRep(repName) {
  if (!pool || !repName) return "";
  try {
    const { rows } = await pool.query(`SELECT team_name FROM rep_team_mapping WHERE rep_name=$1`, [repName]);
    return rows[0]?.team_name || "";
  } catch { return ""; }
}

// ===== OAuth（Claude.aiカスタムコネクタ用） =====
export async function registerOauthClient({ client_id, client_name, redirect_uris }) {
  if (!pool) return;
  await pool.query(
    `INSERT INTO oauth_clients (client_id, client_name, redirect_uris) VALUES ($1,$2,$3)
     ON CONFLICT (client_id) DO UPDATE SET client_name=$2, redirect_uris=$3`,
    [client_id, client_name || "", JSON.stringify(redirect_uris || [])]
  );
}
export async function getOauthClient(client_id) {
  if (!pool) return null;
  const { rows } = await pool.query(`SELECT * FROM oauth_clients WHERE client_id=$1`, [client_id]);
  return rows[0] || null;
}
export async function saveOauthCode({ code, client_id, redirect_uri, owner, is_admin, code_challenge, expiresInSec = 600 }) {
  if (!pool) return;
  await pool.query(
    `INSERT INTO oauth_codes (code, client_id, redirect_uri, owner, is_admin, code_challenge, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6, now() + interval '1 second' * $7)`,
    [code, client_id, redirect_uri, owner, !!is_admin, code_challenge || null, expiresInSec]
  );
}
export async function consumeOauthCode(code) {
  if (!pool) return null;
  const { rows } = await pool.query(`SELECT * FROM oauth_codes WHERE code=$1 AND expires_at > now()`, [code]);
  if (!rows[0]) return null;
  await pool.query(`DELETE FROM oauth_codes WHERE code=$1`, [code]);
  return rows[0];
}
export async function saveOauthToken({ access_token, refresh_token, client_id, owner, is_admin, expiresInSec = 86400 * 90 }) {
  if (!pool) return;
  await pool.query(
    `INSERT INTO oauth_tokens (access_token, refresh_token, client_id, owner, is_admin, expires_at)
     VALUES ($1,$2,$3,$4,$5, now() + interval '1 second' * $6)`,
    [access_token, refresh_token || null, client_id, owner, !!is_admin, expiresInSec]
  );
}
export async function getOauthToken(access_token) {
  if (!pool) return null;
  const { rows } = await pool.query(`SELECT * FROM oauth_tokens WHERE access_token=$1 AND expires_at > now()`, [access_token]);
  return rows[0] || null;
}
export async function getOauthTokenByRefresh(refresh_token) {
  if (!pool) return null;
  const { rows } = await pool.query(`SELECT * FROM oauth_tokens WHERE refresh_token=$1`, [refresh_token]);
  return rows[0] || null;
}
// Claude のスキル用に発行した合言葉（client_id で見分ける）を、人ごとに見る・消す（2026-11-17）
export async function listOauthTokensFor(owner, client_id) {
  if (!pool) return [];
  return (await pool.query(`SELECT created_at, expires_at FROM oauth_tokens WHERE owner=$1 AND client_id=$2 AND expires_at > now() ORDER BY created_at DESC`, [owner, client_id])).rows;
}
export async function deleteOauthTokensFor(owner, client_id) {
  if (!pool) return 0;
  try { return (await pool.query(`DELETE FROM oauth_tokens WHERE owner=$1 AND client_id=$2`, [owner, client_id])).rowCount; } catch { return 0; }
}
export async function deleteOauthToken(access_token) {
  if (!pool) return;
  try { await pool.query(`DELETE FROM oauth_tokens WHERE access_token=$1`, [access_token]); } catch {}
}

// ===== スマートリンク（担当者切り替えに追随する共有Zoom URL） =====
export async function createSmartLink({ slug, label, owner, createdBy, eventId, setter, setterEmail, startTime, endTime, apoAt, mailmaga = false }) {
  if (!pool) return null;
  // 同じカレンダー予定からは1件しか作らない。
  // スキャンが重なっても、二重に登録されないようにする。
  if (eventId) {
    // まず「同じ予定ID」で探す。kinbot側で日程変更した場合、開始時刻は変わっているので
    // 予定名＋時刻では見つからず、二重にアポができてしまう（＝変更が戻ったように見える）。
    {
      const { rows: byId } = await pool.query(
        `SELECT * FROM smart_links WHERE event_id = $1 AND NOT COALESCE(excluded,false) LIMIT 1`, [eventId]);
      if (byId[0]) {
        // カレンダー側で日時が動いていれば、その日時に合わせる。
        // ただし kinbot 側で手動変更したもの（start_time_manual あり）は上書きしない
        // ＝せっかく変えた日程が、スキャンで元に戻ってしまうのを防ぐ。
        const 手動 = byId[0].start_time_manual ? true : false;
        if (!手動 && startTime && String(byId[0].start_time) !== String(startTime)) {
          try {
            await pool.query(`UPDATE smart_links SET start_time=$2, end_time=COALESCE($3, end_time), updated_at=now() WHERE slug=$1`,
              [byId[0].slug, startTime, endTime || null]);
            byId[0].start_time = startTime;
          } catch {}
        }
        return byId[0];
      }
    }
    // 同じ予定名・同じ開始時刻のアポが既にあれば、それを使う。
    // 予定を作り直すとIDが変わるため、IDだけでは重複を防げない。
    if (label && startTime) {
      const { rows: same } = await pool.query(
        `SELECT * FROM smart_links
          WHERE label = $1 AND start_time = $2 AND NOT COALESCE(excluded,false)
          ORDER BY created_at ASC LIMIT 1`, [label, startTime]);
      if (same[0]) {
        // 予定のIDが変わっていたら、新しいIDに付け替える
        if (same[0].event_id !== eventId) {
          try { await pool.query(`UPDATE smart_links SET event_id=$2 WHERE slug=$1`, [same[0].slug, eventId]); } catch {}
        }
        return same[0];
      }
      // 手動で日程変更したアポは、時刻が一致しないので上では見つからない。
      // 同じ予定名で「手動変更済み」のものがあれば、それを使う（作り直しで二重にしない）。
      try {
        const { rows: man } = await pool.query(
          `SELECT * FROM smart_links
            WHERE label = $1 AND start_time_manual IS NOT NULL AND NOT COALESCE(excluded,false)
            ORDER BY start_time_manual DESC LIMIT 1`, [label]);
        if (man[0]) {
          if (man[0].event_id !== eventId) {
            try { await pool.query(`UPDATE smart_links SET event_id=$2 WHERE slug=$1`, [man[0].slug, eventId]); } catch {}
          }
          return man[0];
        }
      } catch { /* 列がまだ無い環境では気にしない */ }
    }
    const { rows } = await pool.query(
      `INSERT INTO smart_links (slug, label, current_owner, created_by, event_id, setter, setter_email, start_time, end_time, apo_at, mailmaga)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (event_id) WHERE event_id IS NOT NULL DO NOTHING
       RETURNING *`,
      [slug, label || "", owner || null, createdBy || "", eventId, setter || null,
       (setterEmail || "").toLowerCase() || null, startTime || null, endTime || null, apoAt || null, !!mailmaga]
    );
    if (rows[0]) return rows[0];
    // すでにあった場合は、そちらを返す
    const { rows: cur } = await pool.query(`SELECT * FROM smart_links WHERE event_id=$1 LIMIT 1`, [eventId]);
    return cur[0] || null;
  }
  const { rows } = await pool.query(
    `INSERT INTO smart_links (slug, label, current_owner, created_by, event_id, setter, setter_email, start_time, end_time, apo_at, mailmaga)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [slug, label || "", owner || null, createdBy || "", eventId || null, setter || null,
     (setterEmail || "").toLowerCase() || null, startTime || null, endTime || null, apoAt || null, !!mailmaga]
  );
  return rows[0];
}

// 招待予定（kinbotが作成したGoogleカレンダー予定）のIDを保存
// 浦林さん対応で、本来の担当のカレンダーに作った予定（"email|eventId"）
export async function setSmartLinkUraEvent(slug, val) {
  if (!pool || !slug) return;
  try {
    await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS ura_event TEXT;`).catch(() => {});
    await pool.query(`UPDATE smart_links SET ura_event=$2 WHERE slug=$1`, [slug, val || null]);
  } catch (e) { console.error("[db] setSmartLinkUraEvent", e.message); }
}
export async function getSmartLinkUraEvent(slug) {
  if (!pool || !slug) return "";
  try {
    await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS ura_event TEXT;`).catch(() => {});
    const { rows } = await pool.query(`SELECT ura_event FROM smart_links WHERE slug=$1`, [slug]);
    return (rows[0] && rows[0].ura_event) || "";
  } catch { return ""; }
}
// 浦林さん対応の「件数を付ける人」を直す（本来の担当を間違えて記録していたとき）
export async function fixUraAssignLog(slug, email, reason) {
  if (!pool || !slug || !email) return 0;
  try {
    const r = await pool.query(
      `UPDATE assign_log SET assigned = $2, reason = $3
        WHERE slug = $1 AND reason LIKE '%浦林さん対応%' AND lower(COALESCE(assigned,'')) <> lower($2)`, [slug, email, reason]);
    return r.rowCount || 0;
  } catch (e) { console.error("[db] fixUraAssignLog", e.message); return 0; }
}
// これからの商談で、浦林さん対応の予定を作ってあるもの（本来の担当の付け間違いを直すのに使う）
// アポ獲得者の照合用：アポ一覧（獲得者の名前があるもの）。獲得者のメールが無い古いアポも入れる。
// テスト・キックオフ・人が手で外したものは入れない（リスケ・キャンセルで外れたものは入れる：その日に商談していることがあるため）
export async function listApoForMatch(sinceDays = 200) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT label, setter, start_time FROM smart_links
        WHERE COALESCE(setter,'') <> '' AND start_time IS NOT NULL
          AND (NOT COALESCE(excluded,false) OR COALESCE(excluded_reason,'') IN ('リスケ','キャンセル'))
          AND start_time > now() - ($1 || ' days')::interval`, [String(sinceDays)]);
    return rows;
  } catch (e) { console.error("[db] listApoForMatch", e.message); return []; }
}
// アポの名前（予定名）を変える
export async function setSmartLinkLabel(slug, label) {
  if (!pool || !slug || !label) return null;
  try {
    const { rows } = await pool.query(`UPDATE smart_links SET label = $2, updated_at = now() WHERE slug = $1 RETURNING *`, [slug, label]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setSmartLinkLabel", e.message); return null; }
}
// その月に取ったアポ（予定名の付け直し用）。外したものも含めて全部
export async function aposTakenInMonthAll(fromDay, toDay) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT * FROM smart_links
        WHERE (COALESCE(apo_at, created_at) AT TIME ZONE 'Asia/Tokyo')::date BETWEEN $1::date AND $2::date
          AND COALESCE(setter,'') <> '' AND NOT COALESCE(mailmaga,false)
        ORDER BY COALESCE(apo_at, created_at)`, [fromDay, toDay]);
    return rows;
  } catch (e) { console.error("[db] aposTakenInMonthAll", e.message); return []; }
}
// アポの元のリード（kincallのリード）を探す：獲得者がアポ獲得を記録したリードのうち、取った日の前後のもの
export async function apoLeadCandidates({ setterEmail, takenAt }) {
  if (!pool || !setterEmail || !takenAt) return [];
  try {
    const { rows } = await pool.query(
      `SELECT t.id, t.company, t.source, cl.name AS list_name,
              (SELECT g.name FROM call_list_groups g WHERE g.id = cl.group_id) AS group_name, l.at
         FROM call_logs l JOIN call_targets t ON t.id = l.target_id LEFT JOIN call_lists cl ON cl.id = t.list_id
        WHERE lower(COALESCE(l.caller,'')) = lower($1) AND l.result ~ 'アポ獲得'
          AND l.at BETWEEN $2::timestamptz - interval '4 days' AND $2::timestamptz + interval '2 days'
        ORDER BY abs(extract(epoch FROM (l.at - $2::timestamptz)))`, [setterEmail, takenAt]);
    return rows;
  } catch (e) { console.error("[db] apoLeadCandidates", e.message); return []; }
}
// 会社名でリードを探す（記録から見つからないとき）
export async function leadsByCompanyLike(core, limit = 30) {
  if (!pool || !core) return [];
  try {
    const { rows } = await pool.query(
      `SELECT t.id, t.company, t.source, cl.name AS list_name,
              (SELECT g.name FROM call_list_groups g WHERE g.id = cl.group_id) AS group_name
         FROM call_targets t LEFT JOIN call_lists cl ON cl.id = t.list_id
        WHERE t.company ILIKE '%' || $1 || '%' ORDER BY t.id DESC LIMIT $2`, [core, limit]);
    return rows;
  } catch (e) { console.error("[db] leadsByCompanyLike", e.message); return []; }
}
// 直近に商談した（またはこれから商談がある）会社：アポ（テスト・キックオフ以外）と kinbot の商談記録から。
// 返り値：[{ company, day, kind }]（day は商談日 YYYY-MM-DD）
export async function recentMeetingCompanies(pastDays = 60, futureDays = 120) {
  if (!pool) return [];
  try {
    const out = [];
    const { rows: a } = await pool.query(
      `SELECT label, to_char(start_time AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD') AS day, start_time
         FROM smart_links
        WHERE start_time >= now() - ($1 || ' days')::interval AND start_time < now() + ($2 || ' days')::interval
          AND (NOT COALESCE(excluded,false) OR COALESCE(excluded_reason,'') IN ('リスケ','キャンセル'))`,
      [String(pastDays), String(futureDays)]);
    for (const r of a) out.push({ company: r.label, day: r.day, kind: new Date(r.start_time) > new Date() ? "これから商談" : "商談済み", fromLabel: true });
    const { rows: b } = await pool.query(
      `SELECT d.company_name, to_char(max(e.event_date),'YYYY-MM-DD') AS day
         FROM deal_events e JOIN deals d ON d.deal_id = e.deal_id
        WHERE e.event_date >= (now() AT TIME ZONE 'Asia/Tokyo')::date - ($1 || ' days')::interval
        GROUP BY d.company_name`, [String(pastDays)]).catch(() => ({ rows: [] }));
    for (const r of b) out.push({ company: r.company_name, day: r.day, kind: "商談済み" });
    return out;
  } catch (e) { console.error("[db] recentMeetingCompanies", e.message); return []; }
}
export async function upcomingUraApos(limit = 200) {
  if (!pool) return [];
  try {
    await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS ura_event TEXT;`).catch(() => {});
    const { rows } = await pool.query(
      `SELECT * FROM smart_links WHERE COALESCE(ura_event,'') <> '' AND NOT COALESCE(excluded,false)
          AND start_time > now() ORDER BY start_time LIMIT $1`, [limit]);
    return rows;
  } catch (e) { console.error("[db] upcomingUraApos", e.message); return []; }
}
export async function hasUraAssignLog(slug) {
  if (!pool || !slug) return false;
  try { const { rows } = await pool.query(`SELECT 1 FROM assign_log WHERE slug=$1 AND reason LIKE '%浦林さん対応%' LIMIT 1`, [slug]); return rows.length > 0; }
  catch { return false; }
}
export async function setSmartLinkInviteEvent(slug, eventId, eventOwner = null) {
  if (!pool || !slug) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE smart_links SET invite_event_id=$2, invite_event_owner=$3, updated_at=now()
        WHERE slug=$1 RETURNING *`,
      [slug, eventId || null, eventOwner || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setSmartLinkInviteEvent", e.message); return null; }
}
// 同じ商談日のメルマガのアポ（自分より先にできたもの）を返す。同じ会社の予定が2つ入ったときに、2つ目を重ねないため（2026-12-10）
export async function mailmagaSameStart(slug, startTime) {
  if (!pool || !slug || !startTime) return [];
  try {
    const { rows } = await pool.query(
      `SELECT o.slug, o.label FROM smart_links o, smart_links me
        WHERE me.slug=$1 AND o.slug<>me.slug AND COALESCE(o.mailmaga,false) AND NOT COALESCE(o.excluded,false)
          AND o.start_time=$2 AND o.created_at <= me.created_at
        ORDER BY o.created_at`, [slug, startTime]);
    return rows;
  } catch { return []; }
}

export async function getSmartLinkByEvent(eventId) {
  if (!pool || !eventId) return null;
  const { rows } = await pool.query(`SELECT * FROM smart_links WHERE event_id=$1`, [eventId]);
  return rows[0] || null;
}
// お客様側のCCを入れる（source=manual は手入力。スキャンでは上書きしない）
export async function setSmartLinkClientCc(slug, cc, source = "") {
  if (!pool || !slug) return null;
  const list = [...new Set(String(cc || "").split(/[,\s、;；]+/).map((x) => x.trim().toLowerCase()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)))].slice(0, 10);
  try {
    const { rows } = await pool.query(`UPDATE smart_links SET client_cc=$2, client_cc_source=$3, updated_at=now() WHERE slug=$1 RETURNING *`, [slug, list.join(", ") || null, source || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setSmartLinkClientCc", e.message); return null; }
}
// リマインドに足りないところを、その場で補う。
//   宛先（メール）と、担当セールスを入れられる。
export async function fixApoForReminder(slug, { email, owner } = {}) {
  if (!pool || !slug) return null;
  const sets = [], vals = [slug];
  if (email !== undefined) { vals.push(String(email || "").trim()); sets.push(`client_email = $${vals.length}`); }
  if (owner !== undefined) { vals.push(String(owner || "").trim()); sets.push(`current_owner = $${vals.length}`); }
  if (!sets.length) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE smart_links SET ${sets.join(", ")} WHERE slug = $1
       RETURNING slug, label, client_email, current_owner`, vals);
    return rows[0] || null;
  } catch (e) { console.error("[db] fixApoForReminder", e.message); return null; }
}

// アポ（商談）の日時を変える。リマインドは新しい日時を基準に送られる。
export async function updateApoStartTime(slug, startISO, endISO = null) {
  if (!pool || !slug || !startISO) return null;
  try {
    await pool.query(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS start_time_manual TIMESTAMPTZ;`).catch(() => {});
    const { rows } = await pool.query(
      `UPDATE smart_links SET start_time = $2, start_time_manual = now(), end_time = COALESCE($3::timestamptz, end_time),
              start_changed_at = CASE WHEN start_time IS DISTINCT FROM $2::timestamptz THEN now() ELSE start_changed_at END, updated_at = now() WHERE slug = $1
       RETURNING *`,
      [slug, startISO, endISO]);
    return rows[0] || null;
  } catch (e) { console.error("[db] updateApoStartTime", e.message); return null; }
}
// カレンダー側で日程が動いていたときに、アポの日時を合わせる（手動で変えた印は付けない）。
// 変わったら start_changed_at を入れるので、前の日程で送ったリマインドがあっても、新しい日程でもう一度送れる。
export async function syncApoStartFromCalendar(slug, startISO, endISO = null) {
  if (!pool || !slug || !startISO) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE smart_links SET start_time = $2::timestamptz, end_time = COALESCE($3::timestamptz, end_time),
              start_changed_at = now(), updated_at = now()
        WHERE slug = $1 AND start_time IS DISTINCT FROM $2::timestamptz
        RETURNING *`, [slug, startISO, endISO]);
    return rows[0] || null;
  } catch (e) { console.error("[db] syncApoStartFromCalendar", e.message); return null; }
}

// 前日リマインドを送る／送らないを切り替える
export async function setNoReminder(slug, off) {
  if (!pool || !slug) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE smart_links SET no_reminder = $2 WHERE slug = $1
       RETURNING slug, label, no_reminder`, [slug, !!off]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setNoReminder", e.message); return null; }
}

// ===== 更新の記録 =====

// 更新の内容を1件残す（同じ内容が続けて来たら足さない）
export async function logDeploy({ message, commit, build, ok = true }) {
  if (!pool) return null;
  try {
    const msg = String(message || "").split("\n")[0].slice(0, 300);
    if (!msg) return null;
    const { rows: last } = await pool.query(
      `SELECT message FROM deploy_log ORDER BY at DESC LIMIT 1`);
    if (last[0] && last[0].message === msg) return null;
    const { rows } = await pool.query(
      `INSERT INTO deploy_log (message, commit, build, ok) VALUES ($1,$2,$3,$4) RETURNING *`,
      [msg, String(commit || "").slice(0, 40), String(build || "").slice(0, 120), !!ok]);
    return rows[0] || null;
  } catch (e) { console.error("[db] logDeploy", e.message); return null; }
}

// 前の営業日から今までの更新を取る。
// 月曜の朝は、金曜の朝からの3日ぶんをまとめて出す。
export async function deploysSince(hours) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT * FROM deploy_log
        WHERE at > now() - interval '1 hour' * $1
        ORDER BY at`, [Math.max(1, Math.min(240, Number(hours) || 24))]);
    return rows;
  } catch { return []; }
}

// ===== 転送URL =====

// 転送URLを作る（共通URLは、同じ行き先に1本だけ使い回す）
export async function createJumpLink(x = {}) {
  if (!pool) return null;
  const url = String(x.targetUrl || "").trim();
  if (!/^https?:\/\//.test(url)) return null;
  try {
    if (x.shared) {
      const { rows: found } = await pool.query(
        `SELECT * FROM jump_links
          WHERE target_url = $1 AND shared_link = true AND NOT closed
          ORDER BY created_at LIMIT 1`, [url]);
      if (found[0]) return found[0];
    }
    const slug = Math.random().toString(36).slice(2, 10);
    const { rows } = await pool.query(
      `INSERT INTO jump_links (slug, title, target_url, owner, shared_link, company, person, email, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [slug, String(x.title || "日程調整").slice(0, 120), url,
       String(x.owner || "").toLowerCase(), !!x.shared,
       x.company || "", x.person || "", x.email || "", x.createdBy || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] createJumpLink", e.message); return null; }
}

export async function getJumpLink(slug) {
  if (!pool || !slug) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM jump_links WHERE slug = $1`, [slug]);
    return rows[0] || null;
  } catch { return null; }
}

export async function listJumpLinks(owner) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT j.*,
              (SELECT count(*) FROM jump_views v WHERE v.link_id = j.id) AS 閲覧,
              (SELECT count(DISTINCT COALESCE(NULLIF(v.viewer_email,''),'-'))
                 FROM jump_views v WHERE v.link_id = j.id) AS 人数
         FROM jump_links j
        WHERE ($1 = '' OR j.owner = $1)
        ORDER BY j.created_at DESC LIMIT 50`, [String(owner || "").toLowerCase()]);
    return rows;
  } catch { return []; }
}

export async function recordJumpView(linkId, { email, name, ua } = {}) {
  if (!pool || !linkId) return null;
  try {
    await pool.query(
      `INSERT INTO jump_views (link_id, viewer_email, viewer_name, ua) VALUES ($1,$2,$3,$4)`,
      [linkId, String(email || "").trim() || null, String(name || "").trim() || null,
       String(ua || "").slice(0, 200)]);
    return true;
  } catch (e) { console.error("[db] recordJumpView", e.message); return null; }
}

export async function listJumpViewers(linkId, limit = 300) {
  if (!pool || !linkId) return [];
  try {
    const { rows } = await pool.query(
      `SELECT COALESCE(NULLIF(viewer_email,''), '（名乗りなし）') AS 相手,
              max(viewer_name) AS 名前,
              count(*)::int AS 回数,
              min(at) AS 最初, max(at) AS 最後
         FROM jump_views WHERE link_id = $1
        GROUP BY 1 ORDER BY 最後 DESC LIMIT $2`, [linkId, limit]);
    return rows;
  } catch { return []; }
}

// ===== 日程調整ページ =====

// ページを作る（共通URLは資料と同じく、1つだけ使い回す）
export async function createBookPage(x = {}) {
  if (!pool) return null;
  try {
    if (x.shared) {
      const { rows: found } = await pool.query(
        `SELECT * FROM book_pages
          WHERE owner = $1 AND shared_link = true AND NOT closed
          ORDER BY created_at LIMIT 1`, [String(x.owner || "").toLowerCase()]);
      if (found[0]) return found[0];
    }
    const slug = Math.random().toString(36).slice(2, 10);
    const { rows } = await pool.query(
      `INSERT INTO book_pages
         (slug, title, owner, shared_link, company, person, email, minutes, days_ahead, from_hour, to_hour, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [slug, String(x.title || "打ち合わせの日程調整").slice(0, 120),
       String(x.owner || "").toLowerCase(), !!x.shared,
       x.company || "", x.person || "", x.email || "",
       Math.min(180, Math.max(15, Number(x.minutes) || 30)),
       Math.min(60, Math.max(1, Number(x.daysAhead) || 14)),
       Math.min(23, Math.max(0, Number(x.fromHour) ?? 10)),
       Math.min(23, Math.max(1, Number(x.toHour) ?? 19)),
       String(x.note || "").slice(0, 500), x.createdBy || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] createBookPage", e.message); return null; }
}

export async function getBookPage(slug) {
  if (!pool || !slug) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM book_pages WHERE slug = $1`, [slug]);
    return rows[0] || null;
  } catch { return null; }
}

export async function listBookPages(owner) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT p.*,
              (SELECT count(*) FROM book_views v WHERE v.page_id = p.id) AS 閲覧,
              (SELECT count(*) FROM book_views v WHERE v.page_id = p.id AND v.booked) AS 予約
         FROM book_pages p
        WHERE ($1 = '' OR p.owner = $1)
        ORDER BY p.created_at DESC LIMIT 50`, [String(owner || "").toLowerCase()]);
    return rows;
  } catch { return []; }
}

// 開かれたことを残す（誰が見たかは、Pardotの差し込みから受け取る）
export async function recordBookView(pageId, { email, name, ua } = {}) {
  if (!pool || !pageId) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO book_views (page_id, viewer_email, viewer_name, ua)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [pageId, String(email || "").trim() || null, String(name || "").trim() || null,
       String(ua || "").slice(0, 200)]);
    return rows[0] || null;
  } catch (e) { console.error("[db] recordBookView", e.message); return null; }
}

// 予約されたことを残す
export async function markBooked(viewId, slotAt) {
  if (!pool || !viewId) return null;
  try {
    await pool.query(`UPDATE book_views SET booked = true, slot_at = $2 WHERE id = $1`,
      [viewId, slotAt || null]);
    return true;
  } catch { return null; }
}

// 誰が見たか・誰が予約したかの一覧
export async function listBookViewers(pageId, limit = 300) {
  if (!pool || !pageId) return [];
  try {
    const { rows } = await pool.query(
      `SELECT COALESCE(NULLIF(viewer_email,''), '（名乗りなし）') AS 相手,
              max(viewer_name) AS 名前,
              count(*)::int AS 回数,
              bool_or(booked) AS 予約した,
              max(slot_at) AS 予約日時,
              max(at) AS 最後
         FROM book_views WHERE page_id = $1
        GROUP BY 1 ORDER BY 最後 DESC LIMIT $2`, [pageId, limit]);
    return rows;
  } catch { return []; }
}

// ===== コールリスト =====

// 次回の架電予定日時を残す（null で消す）
export async function setCallTargetNextCall(id, iso) {
  if (!pool || !id) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE call_targets SET next_call_at = $2 WHERE id = $1 RETURNING id, next_call_at`,
      [id, iso || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setCallTargetNextCall", e.message); return null; }
}

// リストの架電先を、指定メンバーへランダムに割り振り直す（担当＝assigned_to を付け替える）。
// plan: [{email, count}]（count 未指定は均等）。onlyPending=true で未架電だけが対象。
// リストの架電先を、メンバーごとの「別々の新しいリスト」に分けて移す。
// これで、1人ずつ独立したリストになり、片方を消しても他の人のリストは消えない。
// plan: [{email, count, listName}]（count 未指定は均等・余りは指定なしの人へ／listName はそのメンバーの新リスト名）
// アーカイブのリード（ステージにアーカイブ・使われていない番号）。割り振りの対象から必ず外す（2026-12-08）
export const KC_ARCHIVE_SQL = `(COALESCE(stage,'') ILIKE '%アーカイブ%' OR COALESCE(status,'') ~ '使われて|現在使わ|現アナ|欠番|不通' OR COALESCE(stage,'') ~ '使われて|現在使わ|現アナ|欠番|不通')`;
export async function redistributeListTargets(listId, plan, { onlyPending = true, dryRun = false, includeJudge = false, neverCalled = false } = {}) {
  if (!pool || !listId) return { total: 0, byMember: {}, lists: [] };
  const members = (plan || []).map((p) => String(p.email || "").trim().toLowerCase()).filter(Boolean);
  if (!members.length) return { total: 0, byMember: {}, lists: [] };
  // neverCalled=true：一度も架電していない先だけ（「済み」の印が付かないリストでも、まだかけていない先を選べるように）。
  const where = (onlyPending ? "AND done = false" : "") +
    (neverCalled ? " AND NOT EXISTS (SELECT 1 FROM call_logs c WHERE c.target_id = call_targets.id)" : "");
  // Salesforceで「ジャッジ」（リード状況＝stageに「ジャッジ」を含む）のリードは、既定では別担当に割り振らない。
  // includeJudge=true のときは、ジャッジも含めて割り振る（画面で選べる）。
  const judgeFilter = includeJudge ? "" : "AND COALESCE(stage,'') NOT ILIKE '%ジャッジ%' AND judged_at IS NULL";
  //   アーカイブ（使われていない番号も）は、どんな場合も割り振り直さない（2026-12-08 田中さん「アーカイブになったやつはぜったいに割り振りしなおさないで」）
  const { rows } = await pool.query(
    `SELECT id FROM call_targets WHERE list_id = $1 ${where} ${judgeFilter} AND NOT ${KC_ARCHIVE_SQL}`, [listId]);
  let judgeKept = 0;
  if (!includeJudge) {
    const { rows: jr } = await pool.query(
      `SELECT count(*)::int AS n FROM call_targets WHERE list_id = $1 ${where} AND (COALESCE(stage,'') ILIKE '%ジャッジ%' OR judged_at IS NOT NULL)`, [listId]);
    judgeKept = jr[0] ? jr[0].n : 0;
  }
  const ids = rows.map((r) => r.id);
  for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }

  const assign = new Map();
  const nameOf = new Map();
  const targetOf = new Map();   // email -> 既存の追加先リストID（0なら新規）
  for (const p of plan) {
    const em = String(p.email || "").trim().toLowerCase();
    assign.set(em, []);
    nameOf.set(em, String(p.listName || "").trim());
    targetOf.set(em, parseInt(p.toListId, 10) || 0);
  }
  let pos = 0;
  for (const p of plan) {
    const em = String(p.email || "").trim().toLowerCase();
    const c = Math.max(0, parseInt(p.count, 10) || 0);
    for (let k = 0; k < c && pos < ids.length; k++, pos++) assign.get(em).push(ids[pos]);
  }
  let r = 0;
  // 余りの扱い：
  //  ・件数を入れなかった人がいれば、その人へ余りを回す（＝残りを受ける人）。
  //  ・全員が件数を指定していれば、余りは配らず、元のリストにそのまま残す。
  const 余り先 = plan.filter((p) => !(parseInt(p.count, 10) > 0)).map((p) => String(p.email || "").trim().toLowerCase());
  if (余り先.length) {
    while (pos < ids.length) { assign.get(余り先[r % 余り先.length]).push(ids[pos]); pos++; r++; }
  }
  const 残す = ids.length - pos;   // どこにも割り振らず、元のリストに残る件数

  const { rows: lr } = await pool.query(`SELECT name FROM call_lists WHERE id=$1`, [listId]);
  const baseName = (lr[0] && lr[0].name) || "リスト";

  const byMember = {}; const lists = [];
  for (const [em, arr] of assign) {
    byMember[em] = arr.length;
    if (dryRun || !arr.length) continue;
    let 先id = targetOf.get(em) || 0;
    let 先name = "";
    if (先id) {
      // すでにあるリストへ移す
      const { rows: er } = await pool.query(`SELECT name FROM call_lists WHERE id=$1`, [先id]);
      if (!er[0]) 先id = 0; else 先name = er[0].name;
    }
    if (!先id) {
      // 既存指定が無ければ、その人のリストを1つ作って（同名直近は使い回す）移す
      const nm = nameOf.get(em) || `${String(baseName).split(" - ")[0]} - ${em}`;
      let nl = await findRecentListByNameOwner(nm, em).catch(() => null);
      if (!nl) nl = await createCallList({ name: nm, owner: em, createdBy: em });
      if (!nl) continue;
      先id = nl.id; 先name = nl.name;
    }
    // 別のリストへ移す（list_id を変え、担当もそのメンバーにする）
    await pool.query(`UPDATE call_targets SET ${trailSql("$2")}, list_id = $2, assigned_to = $3 WHERE id = ANY($1::int[])`, [arr, 先id, em]);
    lists.push({ email: em, listId: 先id, name: 先name, count: arr.length });
  }
  return { total: ids.length, 割り振った: pos, 残した: 残す, ジャッジ除外: judgeKept, byMember, lists, dryRun: !!dryRun };
}

// リストを作る
export async function createCallList({ name, owner, note, createdBy, planned = false }) {
  if (!pool) return null;
  try {
    // 追加予定（2026-12-22 田中さん）：持ち主なし・非表示で作る。非表示にしておくと、かける画面・探す・自動の割り振りのどれにも出ない
    if (planned) {
      const { rows } = await pool.query(`INSERT INTO call_lists (name, owner, note, created_by, hidden, planned) VALUES ($1,NULL,$2,$3,true,true) RETURNING *`,
        [String(name || "コールリスト").slice(0, 120), String(note || "").slice(0, 300), createdBy || null]);
      return rows[0] || null;
    }
    const { rows } = await pool.query(
      `INSERT INTO call_lists (name, owner, note, created_by) VALUES ($1,$2,$3,$4) RETURNING *`,
      [String(name || "コールリスト").slice(0, 120), owner || null,
       String(note || "").slice(0, 300), createdBy || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] createCallList", e.message); return null; }
}

// 指定した call_target を新しいリストへ「移動」する（list_id を付け替え）。
// 担当(assigned_to)・従業員数・履歴などの列はそのまま。所有者は owner に持たせる。
export async function extractTargetsToNewList({ name, ids, owner = null, createdBy = null, note = "", reassign = false }) {
  if (!pool || !Array.isArray(ids) || !ids.length) return null;
  const nums = [...new Set(ids.map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n)))];
  if (!nums.length) return null;
  const own = owner ? String(owner).trim().toLowerCase() : null;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `INSERT INTO call_lists (name, owner, note, created_by) VALUES ($1,$2,$3,$4) RETURNING id, name`,
      [String(name || "抜き出しリスト").slice(0, 120), own, String(note || "").slice(0, 300), createdBy || null]);
    const listId = rows[0].id;
    // reassign=true のときは、リストの持ち主に合わせて担当(assigned_to)もそろえる
    const upd = (reassign && own)
      ? await client.query(`UPDATE call_targets SET ${trailSql("$1")}, list_id = $1, assigned_to = $3 WHERE id = ANY($2::int[])`, [listId, nums, own])
      : await client.query(`UPDATE call_targets SET ${trailSql("$1")}, list_id = $1 WHERE id = ANY($2::int[])`, [listId, nums]);
    await client.query("COMMIT");
    return { listId, name: rows[0].name, moved: upd.rowCount };
  } catch (e) {
    try { await client.query("ROLLBACK"); } catch {}
    console.error("[db] extractTargetsToNewList", e.message);
    return null;
  } finally { client.release(); }
}

// リストに宛先を足す（何件でもまとめて）
// 架電先が同じかどうかを見分けるためのカギ（リードID・電話・会社名）
// 重複を見るための電話番号（全角→半角、+81 → 0、数字だけ。9けた未満は使わない）（2026-11-04）
export function dedupeTel(v) {
  let d = String(v || "").normalize("NFKC").replace(/[^\d+]/g, "");
  if (d.startsWith("+81")) d = "0" + d.slice(3); else if (d.startsWith("81") && d.length >= 11) d = "0" + d.slice(2);
  d = d.replace(/\D/g, "");
  return d.length >= 9 ? d.slice(-10) : "";
}
function callDedupeKeys(leadId, phone, company) {
  const keys = [];
  const lid = String(leadId || "").trim();
  if (lid) keys.push("lead:" + lid);
  const tel = dedupeTel(phone);
  if (tel) keys.push("tel:" + tel);
  const co = String(company || "")
    .replace(/[\s　]/g, "")
    .replace(/(株式会社|（株）|\(株\)|㈱|有限会社|合同会社|一般社団法人|社会福祉法人|学校法人)/g, "")
    .toLowerCase();
  if (co) keys.push("co:" + co);
  return keys;
}

// 会社名の欄に電話番号が入ってしまったとき（取り込みで列がずれた）、追加の列の「企業名」などから会社名を戻す
const PHONE_LIKE = /^[\s0-9０-９+＋\-－ー‐()（）]{9,}$/;
const CO_KEYS = /^(企業名|会社名|取引先名|社名|法人名|取引先)$/;
function fixPhoneAsCompany(x) {
  if (!x || !PHONE_LIKE.test(String(x.company || "").trim())) return x;
  const ex = (x.extra && typeof x.extra === "object") ? x.extra : {};
  const k = Object.keys(ex).find((kk) => CO_KEYS.test(String(kk).normalize("NFKC").replace(/[\s　]/g, "")) && String(ex[kk] || "").trim() && !PHONE_LIKE.test(String(ex[kk]).trim()));
  if (!k) return x;
  const phoneWas = String(x.company).trim();
  return { ...x, company: String(ex[k]).trim(), phone: String(x.phone || "").trim() || phoneWas };
}
// すでに入っている架電先も直す（会社名が電話番号の形で、追加の列に企業名などがあるもの）。何度動かしても同じ結果。
export async function repairPhoneAsCompany() {
  if (!pool) return 0;
  try {
    const { rows } = await pool.query(
      `SELECT id, company, phone, extra FROM call_targets
        WHERE company ~ '^[[:space:]0-9０-９+＋－ー‐()（）-]{9,}$' AND extra IS NOT NULL`);
    let n = 0;
    for (const r of rows) {
      const ex = typeof r.extra === "string" ? (() => { try { return JSON.parse(r.extra); } catch { return {}; } })() : (r.extra || {});
      const fx = fixPhoneAsCompany({ company: r.company, phone: r.phone, extra: ex });
      if (fx.company === r.company) continue;
      await pool.query(`UPDATE call_targets SET company = $2, phone = $3 WHERE id = $1`, [r.id, fx.company, fx.phone]);
      n++;
    }
    return n;
  } catch (e) { console.error("[db] repairPhoneAsCompany", e.message); return 0; }
}
// 直前の addCallTargets で、ほかのリストから移した数（takeOver のとき）
export const lastAddStats = { moved: 0, banned: 0, bannedNames: [], skippedIds: [] };   // skippedIds＝ほかのリストにあったので入れなかったリード（あとで引っ張れるように）
export async function addCallTargets(listId, items = [], { dedupe = false, takeOver = false } = {}) {
  lastAddStats.moved = 0; lastAddStats.banned = 0; lastAddStats.bannedNames = []; lastAddStats.skippedIds = [];
  if (!pool || !listId || !items.length) return 0;
  // アプローチ禁止の名簿が読めないときは、1件も入れない（読めないまま入れると禁止の会社が混ざるため）
  try { await loadApproachBans(); } catch (e) { console.error("[db] addCallTargets 禁止名簿が読めないため取り込みを止めました", e.message); return 0; }
  try {
    // 重複を外す場合、これまで作ったkincallの全リスト（済み・未済みを問わず）の
    // 架電先をカギにして持っておく。過去に一度でもどこかのリストに入れた先とは重複させない。
    const seen = new Map();   // カギ → 既存の架電先（無い＝バッチ内で新規に見たもの）
    if (dedupe) {
      const { rows } = await pool.query(`SELECT id, list_id, lead_id, phone, company, email, person FROM call_targets`);
      for (const r of rows) for (const k of callDedupeKeys(r.lead_id, r.phone, r.company)) { if (!seen.has(k)) seen.set(k, r); }
    }
    let n = 0, sort = 0;
    for (const x0 of items) {
      const x = fixPhoneAsCompany(x0 || {});
      // アプローチ禁止の会社は、新しく入れることも、ほかのリストから移すこともしない
      if (approachBanHitSync(x)) {
        lastAddStats.banned++;
        if (lastAddStats.bannedNames.length < 50) lastAddStats.bannedNames.push(String(x.company || x.phone || ""));
        continue;
      }
      if (dedupe) {
        const keys = callDedupeKeys(x.leadId, x.phone, x.company);
        const hit = keys.map((k) => seen.get(k)).find(Boolean);
        if (hit && hit.id && takeOver && Number(hit.list_id) !== Number(listId)) {
          // 指定があれば（2026-11-02）：すでにほかのリストにあるリードを、このリストへ移す。
          //   CSVの情報で空の項目を埋め、列データ（extra）は足し合わせる。担当はCSVの割り振りがあればそれ、無ければそのまま。もう一度かけられるように「済み」を外す
          await pool.query(
            `UPDATE call_targets SET ${trailSql("$2")}, list_id = $2,
                person = CASE WHEN COALESCE(person,'') = '' THEN $3 ELSE person END,
                phone = CASE WHEN COALESCE(phone,'') = '' THEN $4 ELSE phone END,
                email = CASE WHEN COALESCE(email,'') = '' THEN $5 ELSE email END,
                industry = CASE WHEN COALESCE(industry,'') = '' THEN $6 ELSE industry END,
                area = CASE WHEN COALESCE(area,'') = '' THEN $7 ELSE area END,
                extra = COALESCE(extra, '{}'::jsonb) || COALESCE($8::jsonb, '{}'::jsonb),
                assigned_to = COALESCE($9, assigned_to), done = false
              WHERE id = $1`,
            [hit.id, listId, String(x.person || "").trim() || null, String(x.phone || "").trim() || null, String(x.email || "").trim() || null,
             String(x.industry || "").trim() || null, String(x.area || "").trim() || null, x.extra && typeof x.extra === "object" ? JSON.stringify(x.extra) : null,
             x.assignedTo ? String(x.assignedTo).toLowerCase() : null]);
          hit.list_id = listId; lastAddStats.moved++;
          continue;
        }
        if (hit) {
          // 既にある＝重複なので入れない。ただし、既存側で空のメール・担当者があれば補う
          // （同じCSVを入れ直したときに、メールだけ後から入る）。
          if (hit.id) {
            if (Number(hit.list_id) !== Number(listId)) lastAddStats.skippedIds.push(hit.id);
            const 埋メール = !String(hit.email || "").trim() && String(x.email || "").trim() ? String(x.email).trim() : null;
            const 埋担当 = !String(hit.person || "").trim() && String(x.person || "").trim() ? String(x.person).trim() : null;
            if (埋メール || 埋担当) {
              await pool.query(`UPDATE call_targets SET email = COALESCE($2, email), person = COALESCE($3, person) WHERE id = $1`,
                [hit.id, 埋メール, 埋担当]);
              hit.email = 埋メール || hit.email; hit.person = 埋担当 || hit.person;
            }
          }
          continue;
        }
        for (const k of keys) if (!seen.has(k)) seen.set(k, { id: null });   // このリスト内の重複も外す
      }
      await pool.query(
        `INSERT INTO call_targets
           (list_id, lead_id, company, person, phone, email, industry, area, memo, assigned_to, sort_order, stage, status, owner_name, extra)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [listId, x.leadId || null, x.company || "", x.person || "", x.phone || "",
         x.email || "", x.industry || "", x.area || "", x.memo || "",
         String(x.assignedTo || "").toLowerCase() || null, sort,
         x.stage || "", x.status || "", x.ownerName || "",
         (x.extra && typeof x.extra === "object" && Object.keys(x.extra).length) ? JSON.stringify(x.extra) : null]);
      n++; sort++;
    }
    return n;
  } catch (e) { console.error("[db] addCallTargets", e.message); return 0; }
}

// リストの一覧（残り件数つき）
// 全メンバーのリストをまとめて返す（リスト整理タブのプルダウン用）。
// アーカイブ／リサイクルの実データ件数（どのリストにあっても、ステージ/ステータスで横断集計）。
// かける画面の「アーカイブ／リサイクル（まとめ）」と同じ考え方。
// 「かける」ステージ（2026-11-26 田中さん「ステージ別のリスト。かける＝ステージが空白・-・NEW・担当者未接触・コネクト情報獲得・ジャッジ」）
export const KAKERU_STAGE_SQL = `(btrim(COALESCE(t.stage,'')) IN ('', '-', '－', 'ー', '―') OR COALESCE(t.stage,'') ILIKE '%NEW%' OR COALESCE(t.stage,'') ~ '新規|担当者未接触|コネクト情報獲得|ジャッジ|コールド|潜在顧客')`;   // 新規・コールド・潜在顧客も、かける（2026-11-28）
// ステージ別の件数を数えるための、軽い一覧（id・リード・電話・会社・ステージ・ステータスだけ）（2026-11-26）
//   開いたときの一覧（listStageTargets）と同じく、リストに関係なく全部の架電先から
// 従業員数が対象外（空白・-・99以下・501以上）か（2026-11-26 田中さん「かける・リサイクルの中で、従業員数が空白・-・99以下・501以上のものは対象外に」）
//   「100〜300」のような書き方は、最初の数で見る
export const EMP_NUM_SQL = `NULLIF(regexp_replace(split_part(split_part(COALESCE(t.employees,''),'〜',1),'~',1),'[^0-9]','','g'),'')`;
export const EMP_OUT_SQL = `(${EMP_NUM_SQL} IS NULL OR length(${EMP_NUM_SQL}) > 7 OR ${EMP_NUM_SQL}::numeric <= 99 OR ${EMP_NUM_SQL}::numeric >= 501)`;
// 協同組合・病院・市役所は、従業員数に関係なく対象外（2026-11-27 田中さん）
export const KC_OUT_NAME_RE = /協同組合|病院|市役所/;
export const KC_OUT_SQL = `(${EMP_OUT_SQL} OR COALESCE(t.company,'') ~ '協同組合|病院|市役所')`;
export function empOutJs(v) {
  const n = String(v == null ? "" : v).split(/[〜~]/)[0].replace(/[^0-9]/g, "");
  if (!n || n.length > 7) return true; const k = Number(n); return k <= 99 || k >= 501;
}
export const UNASSIGNED_LIST_SQL = `(COALESCE(btrim(cl.owner),'') = '' AND NOT COALESCE(cl.hidden,false) AND NOT COALESCE(cl.closed,false) AND btrim(COALESCE(cl.name,'')) NOT IN ('アーカイブ','リサイクル'))`;
export async function stageLeadsLight() {
  if (!pool) return [];
  await pool.query(`ALTER TABLE call_lists ADD COLUMN IF NOT EXISTS list_kind TEXT, ADD COLUMN IF NOT EXISTS list_cat TEXT`).catch(() => {});
  const { rows } = await pool.query(`SELECT t.id, t.lead_id, t.phone, t.company, t.stage, t.status, t.employees, t.list_id, cl.name AS list_name, cl.list_kind, cl.owner AS list_owner, (t.list_id IS NOT NULL AND ${UNASSIGNED_LIST_SQL}) AS unassigned, CASE WHEN COALESCE(t.stage,'') ILIKE '%リサイクル%' THEN (SELECT cl.memo FROM call_logs cl WHERE cl.target_id = t.id AND coalesce(btrim(cl.memo),'') <> '' ORDER BY cl.at DESC LIMIT 1) END AS last_memo FROM call_targets t LEFT JOIN call_lists cl ON cl.id = t.list_id WHERE ${KC_INLIST_SQL}`);   // すべてのリストと同じ母数（閉じていないリストのもの）（2026-11-28）
  return rows;
}
// 追加予定のリストと、その中のリード（箱に分けるのに要る列は stageLeadsLight と同じ）
export async function plannedLists(id = null) {
  if (!pool) return [];
  const { rows } = await pool.query(`SELECT id, name, note, created_by, created_at, list_kind, list_cat FROM call_lists WHERE planned AND NOT COALESCE(closed,false) AND ($1::int IS NULL OR id = $1) ORDER BY created_at DESC, id DESC`, [id]);
  return rows;
}
export async function plannedLeads(listIds) {
  if (!pool || !listIds.length) return [];
  const { rows } = await pool.query(`SELECT t.id, t.lead_id, t.phone, t.company, t.stage, t.status, t.employees, t.list_id, l.name AS list_name, l.list_kind, NULL AS list_owner, true AS unassigned FROM call_targets t JOIN call_lists l ON l.id = t.list_id WHERE t.list_id = ANY($1::int[])`, [listIds]);
  return rows;
}
// 追加予定に入れたあとの片づけ：ほかのリストから移したリードの担当を外す（前の担当の「全てのリード」に出たままにしない）。CSV に従業員数の列があれば、空のところを埋める
let _skipReady = null;
function ensureSkips() { if (!_skipReady) _skipReady = pool.query(`CREATE TABLE IF NOT EXISTS kc_import_skips (list_id INT NOT NULL REFERENCES call_lists(id) ON DELETE CASCADE, target_id INT NOT NULL REFERENCES call_targets(id) ON DELETE CASCADE, at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_id, target_id))`).catch((e) => { _skipReady = null; throw e; }); return _skipReady; }
// 取り込みのときに、ほかのリストにあって入らなかったリード（いまも外にあるものだけ）
export async function importSkips(listIds) {
  if (!pool || !listIds.length) return []; await ensureSkips();
  return (await pool.query(`SELECT s.list_id, s.target_id FROM kc_import_skips s JOIN call_targets t ON t.id = s.target_id JOIN call_lists l ON l.id = t.list_id WHERE s.list_id = ANY($1::int[]) AND t.list_id <> s.list_id AND NOT COALESCE(l.closed,false)`, [listIds])).rows;
}
// 会社名・電話・メールの並び（rows）か、リードの番号（ids）から、ほかのリストにあるリードを探す（2026-12-23 田中さん「後から他のリストにあったものをメルマガリストに引っ張って来れるように」）
//   突き合わせは取り込みの重複と同じカギ（リードID・電話・会社名）に、メールアドレスを足したもの
export async function findTargetsElsewhere(listId, { rows = [], ids = [] } = {}) {
  if (!pool) return { hits: [], notFound: [], inList: 0 };
  const { rows: all } = await pool.query(`SELECT t.id, t.list_id, t.lead_id, t.phone, t.company, t.email FROM call_targets t JOIN call_lists l ON l.id = t.list_id WHERE NOT COALESCE(l.closed,false)`);
  const keysOf = (lead, phone, company, email) => { const k = callDedupeKeys(lead, phone, company); const e = String(email || "").trim().toLowerCase(); if (/^[^\s@]+@[^\s@]+$/.test(e)) k.push("mail:" + e); return k; };
  const HOW = { lead: "リードID", tel: "電話番号", co: "会社名", mail: "メールアドレス" };
  const found = new Map(), notFound = []; let inList = 0;
  if (ids.length) { const want = new Set(ids.map(Number)); for (const t of all) if (want.has(t.id) && t.list_id !== Number(listId)) found.set(t.id, { how: "取り込みで入らなかった", row: "t" + t.id }); }
  if (rows.length) {
    const map = new Map(); for (const t of all) for (const k of keysOf(t.lead_id, t.phone, t.company, t.email)) { if (!map.has(k)) map.set(k, []); map.get(k).push(t); }
    rows.forEach((r, i) => {
      const hs = new Map(); for (const k of keysOf(r.leadId, r.phone, r.company, r.email)) for (const t of map.get(k) || []) if (!hs.has(t.id)) hs.set(t.id, { t, how: HOW[k.split(":")[0]] });
      if (!hs.size) { notFound.push(String(r.company || r.email || r.phone || "")); return; }
      if ([...hs.values()].some((h) => h.t.list_id === Number(listId))) { inList++; return; }   // もうこのリストに入っている会社は、二重に入れない
      for (const [id, h] of hs) if (!found.has(id)) found.set(id, { how: h.how, row: i });
    });
  }
  if (!found.size) return { hits: [], notFound, inList };
  const { rows: ds } = await pool.query(`SELECT t.id, t.lead_id, t.phone, t.company, t.person, t.stage, t.status, t.employees, t.list_id, l.name AS list_name, l.list_kind, l.owner AS list_owner, COALESCE(l.planned,false) AS planned, false AS unassigned, (SELECT max(c.at) FROM call_logs c WHERE c.target_id = t.id) AS last_at FROM call_targets t JOIN call_lists l ON l.id = t.list_id WHERE t.id = ANY($1::int[])`, [[...found.keys()]]);
  return { hits: ds.map((d) => ({ ...d, ...found.get(d.id) })), notFound, inList };
}
// ほかのリストから、このリストへ移す。もう一度かけられるように「済み」を外す（取り込みのときの「移す」と同じ）
export async function pullTargets(listId, ids) {
  const r = await moveCallTargets(ids, listId, { keepStage: true }); if (r.error) throw new Error(r.error);
  await pool.query(`UPDATE call_targets SET done = false WHERE list_id = $1 AND id = ANY($2::int[])`, [listId, ids]);
  return r.moved || 0;
}
export async function plannedAfterAdd(listId, skipped = []) {
  if (!pool || !listId) return;
  const { rows: l } = await pool.query(`SELECT 1 FROM call_lists WHERE id = $1 AND planned`, [listId]); if (!l[0]) return;
  if (skipped.length) { await ensureSkips(); await pool.query(`INSERT INTO kc_import_skips (list_id, target_id) SELECT $1, x FROM unnest($2::int[]) x ON CONFLICT DO NOTHING`, [listId, [...new Set(skipped)]]); }
  await pool.query(`UPDATE call_targets SET assigned_to = NULL WHERE list_id = $1 AND assigned_to IS NOT NULL`, [listId]);
  const { rows } = await pool.query(`SELECT id, extra FROM call_targets WHERE list_id = $1 AND COALESCE(btrim(employees),'') = '' AND extra::text LIKE '%従業員%'`, [listId]);
  for (const r of rows) {
    const k = Object.keys(r.extra || {}).find((x) => /従業員/.test(x) && /\d/.test(String(r.extra[x])));
    const n = k ? parseInt(String(r.extra[k]).normalize("NFKC").replace(/[,\s]/g, "").match(/\d+/)[0], 10) : 0;
    if (n > 0 && n < 1e7) await pool.query(`UPDATE call_targets SET employees = $2 WHERE id = $1`, [r.id, String(n)]);
  }
}
// 追加予定をやめて、ふつうの未割り当てのリストにする。同じ名前の未割り当てのリストがあればそこへまとめる。中が空なら閉じる
export async function releasePlannedList(id) {
  const { rows: [l] } = await pool.query(`SELECT id, name FROM call_lists WHERE id = $1 AND planned AND NOT COALESCE(closed,false)`, [id]); if (!l) return { left: 0 };
  const { rows: ts } = await pool.query(`SELECT id FROM call_targets WHERE list_id = $1`, [id]);
  if (ts.length) {
    const { rows: [same] } = await pool.query(`SELECT id FROM call_lists WHERE COALESCE(btrim(owner),'') = '' AND name = $1 AND id <> $2 AND NOT COALESCE(closed,false) AND NOT COALESCE(hidden,false) ORDER BY id LIMIT 1`, [l.name, id]);
    if (!same) { await pool.query(`UPDATE call_lists SET planned = false, hidden = false WHERE id = $1`, [id]); return { left: ts.length, listId: id }; }
    const r = await moveCallTargets(ts.map((x) => x.id), same.id); if (r.error) throw new Error(r.error);
    await pool.query(`UPDATE call_lists SET planned = false, closed = true WHERE id = $1`, [id]);
    return { left: ts.length, listId: same.id };
  }
  await pool.query(`UPDATE call_lists SET planned = false, closed = true WHERE id = $1`, [id]);
  return { left: 0 };
}
// 追加予定を取り消す。今回新しく入れたリードは消し、ほかのリストから移してきたリードは元のリストへ戻す（架電の記録を消さないため）
export async function cancelPlannedList(id) {
  const { rows: [l] } = await pool.query(`SELECT id, name FROM call_lists WHERE id = $1 AND planned AND NOT COALESCE(closed,false)`, [id]); if (!l) return null;
  const { rows } = await pool.query(`SELECT t.id, t.origin_list_id, t.list_trail->-1->>'from' AS from_name, EXISTS (SELECT 1 FROM call_logs c WHERE c.target_id = t.id) AS logged FROM call_targets t WHERE t.list_id = $1`, [id]);
  let back = 0; const dest = new Map();
  for (const t of rows.filter((x) => x.from_name || x.logged)) {
    const key = `${t.from_name || ""}|${t.origin_list_id || ""}`;
    if (!dest.has(key)) {
      const { rows: [d] } = await pool.query(`SELECT id FROM call_lists WHERE id <> $1 AND NOT COALESCE(closed,false) AND NOT planned AND (name = $2 OR id = $3) ORDER BY (name = $2) DESC, COALESCE(hidden,false), id DESC LIMIT 1`, [id, t.from_name || "", t.origin_list_id || 0]);
      dest.set(key, d ? d.id : (await findOrCreateNamedList(null, t.from_name || l.name, "kinbot"))?.id);
    }
    const to = dest.get(key); if (!to) throw new Error("移してきたリードの戻し先が見つからないため、取り消しませんでした");
    const r = await moveCallTargets([t.id], to, { keepStage: true }); if (r.error) throw new Error(r.error); back += r.moved || 0;
  }
  const { rows: left } = await pool.query(`SELECT 1 FROM call_targets t WHERE t.list_id = $1 AND EXISTS (SELECT 1 FROM call_logs c WHERE c.target_id = t.id) LIMIT 1`, [id]);
  if (left[0]) throw new Error("架電の記録があるリードが残っているため、取り消しませんでした");
  const { rowCount } = await pool.query(`DELETE FROM call_targets WHERE list_id = $1`, [id]);
  await pool.query(`UPDATE call_lists SET planned = false, closed = true WHERE id = $1`, [id]);
  return { back, deleted: rowCount || 0 };
}
export async function stageSummaryCounts() {
  if (!pool) return { archive: 0, recycle: 0 };
  try {
    const { rows } = await pool.query(
      `SELECT
         count(*) FILTER (WHERE COALESCE(t.stage,'') ILIKE '%アーカイブ%' OR COALESCE(t.status,'') ~ '現在使われて|現アナ|欠番|不通|使われていない番号') AS archive,
         count(*) FILTER (WHERE COALESCE(t.stage,'') ILIKE '%リサイクル%') AS recycle,
         count(*) FILTER (WHERE COALESCE(t.stage,'') ILIKE '%クロス失注%' OR COALESCE(t.status,'') ILIKE '%クロス失注%') AS crosslost
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE NOT COALESCE(l.closed, false) AND NOT COALESCE(l.hidden, false)`);
    const r = rows[0] || {};
    // すべてのリスト（非表示のリストも含む）でのステージ別の件数（2026-11-26）
    const { rows: ra } = await pool.query(
      `SELECT
         count(*) FILTER (WHERE ${KAKERU_STAGE_SQL}) AS kakeru,
         count(*) FILTER (WHERE COALESCE(t.stage,'') ILIKE '%リサイクル%') AS recycle,
         count(*) FILTER (WHERE COALESCE(t.stage,'') ILIKE '%アーカイブ%' OR COALESCE(t.status,'') ~ '現在使われて|現アナ|欠番|不通|使われていない番号') AS archive
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE NOT COALESCE(l.closed, false)`).catch(() => ({ rows: [{}] }));
    const a = ra[0] || {};
    return { archive: Number(r.archive || 0), recycle: Number(r.recycle || 0), crosslost: Number(r.crosslost || 0),
      all: { kakeru: Number(a.kakeru || 0), recycle: Number(a.recycle || 0), archive: Number(a.archive || 0) } };
  } catch (e) { console.error("[db] stageSummaryCounts", e.message); return { archive: 0, recycle: 0, crosslost: 0 }; }
}

// クロス失注のリード数を、担当(assigned_to、無ければ持ち主 owner)ごとに返す（管理タブのメンバーカード用）。
export async function crosslostCountsByMember() {
  if (!pool) return {};
  try {
    const { rows } = await pool.query(
      `SELECT lower(COALESCE(NULLIF(btrim(t.assigned_to), ''), l.owner)) AS email, count(*)::int AS n
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE (COALESCE(t.stage,'') ILIKE '%クロス失注%' OR COALESCE(t.status,'') ILIKE '%クロス失注%')
          AND NOT COALESCE(l.closed, false) AND NOT COALESCE(l.hidden, false)
        GROUP BY lower(COALESCE(NULLIF(btrim(t.assigned_to), ''), l.owner))`);
    const out = {};
    for (const r of rows) if (r.email) out[r.email] = Number(r.n || 0);
    return out;
  } catch (e) { console.error("[db] crosslostCountsByMember", e.message); return {}; }
}

let _viewOrderReady = false;
// リストごとに「4回以上架電したリード」の数（2026-12-08 田中さん／中澤さん「つながりづらいリストにずっとかけている状態をなくしたい」）。
//   kincall の架電記録（call_logs）を数える。アーカイブ（使われていない番号も）は分子・分母の両方から外す
export async function listCallManyCounts(min = 4) {
  if (!pool) return {};
  const { rows } = await pool.query(
    `WITH c AS (SELECT target_id, count(*) AS n FROM call_logs GROUP BY target_id)
     SELECT t.list_id, count(*)::int AS all_n, count(*) FILTER (WHERE COALESCE(c.n,0) >= $1)::int AS many
       FROM call_targets t LEFT JOIN c ON c.target_id = t.id
      WHERE NOT ${KC_ARCHIVE_SQL.replace(/\b(stage|status)\b/g, "t.$1")}
      GROUP BY t.list_id`, [min]);
  const out = {};
  for (const r of rows) out[String(r.list_id)] = { all: r.all_n, many: r.many };
  return out;
}
export async function listAllCallLists() {
  if (!pool) return [];
  try {
    if (!_viewOrderReady) {
      await pool.query(`ALTER TABLE call_lists ADD COLUMN IF NOT EXISTS view_order INT`).catch(() => {});
      //   リスト登録（2026-11-28 田中さん）：種類（新卒リストなど）と、新規リストか過去失注リストかを手で決められるように
      await pool.query(`ALTER TABLE call_lists ADD COLUMN IF NOT EXISTS list_kind TEXT, ADD COLUMN IF NOT EXISTS list_cat TEXT`).catch(() => {});
      _viewOrderReady = true;
    }   // リスト管理での並び順（2026-11-08）
    const { rows } = await pool.query(
      `SELECT l.id, l.name, l.owner, l.group_id, COALESCE(l.hidden, false) AS hidden, l.view_order, l.list_kind, l.list_cat, l.created_at,
              (SELECT g.name FROM call_list_groups g WHERE g.id = l.group_id) AS group_name,
              (SELECT count(*) FROM call_targets t WHERE t.list_id = l.id) AS 全部,
              (SELECT count(*) FROM call_targets t WHERE t.list_id = l.id AND t.done) AS 済み,
              (SELECT count(*) FROM call_targets t WHERE t.list_id = l.id
                 AND (COALESCE(t.status,'')='' OR t.status ILIKE '%担当者不在%')
                 AND COALESCE(t.stage,'')  !~ 'ユーザー|失注|アーカイブ|リサイクル|ジャッジ|営業フォロー'
                 AND COALESCE(t.status,'') !~ '営業フォロー|アポ獲得|使われて|現在使わ|現アナ|欠番|不通') AS 残ステータス,
              (SELECT count(*) FROM call_targets t WHERE t.list_id = l.id
                 AND ( COALESCE(t.stage,'') ILIKE '%ジャッジ%' OR COALESCE(t.status,'') ILIKE '%営業フォロー%' OR COALESCE(t.stage,'') ILIKE '%営業フォロー%' )
                 AND COALESCE(t.stage,'')  !~ 'アポ|ユーザー|失注|アーカイブ|リサイクル'
                 AND COALESCE(t.status,'') !~ 'アポ獲得|使われて|現在使わ|現アナ|欠番|不通') AS ナーチャリング
         FROM call_lists l
        WHERE NOT COALESCE(l.closed, false) AND NOT COALESCE(l.planned, false)   -- 追加予定は別の枠に出す。非表示のリストも返す（リスト管理で見えるように。かける画面は別の処理で除外）
        ORDER BY l.owner, l.name`);
    return rows;
  } catch (e) { console.error("[db] listAllCallLists", e.message); return []; }
}

// あるグループに属するリストを、メンバー横断でまとめて返す（グループ別ビュー用）。
export async function listCallListsByGroup(groupId) {
  if (!pool || !groupId) return [];
  try {
    const { rows } = await pool.query(
      `SELECT l.*,
              (SELECT g.name FROM call_list_groups g WHERE g.id = l.group_id) AS group_name,
              (SELECT count(*) FROM call_targets t WHERE t.list_id = l.id) AS 全部,
              (SELECT count(*) FROM call_targets t WHERE t.list_id = l.id AND t.done) AS 済み
         FROM call_lists l
        WHERE l.group_id = $1 AND NOT COALESCE(l.closed, false) AND NOT COALESCE(l.hidden, false)
        ORDER BY l.owner, l.name`, [groupId]);
    return rows;
  } catch (e) { console.error("[db] listCallListsByGroup", e.message); return []; }
}
export async function listCallLists({ owner = "", includeClosed = false, ownerOnly = false, includeHidden = false } = {}) {
  if (!pool) return [];
  try {
    // ownerOnly=true のときは「そのリストを作った人」だけで絞る。
    // （中身を配られただけの人のカードに、他人のリストが出てしまうのを防ぐ）
    // ownerOnly=true でも「自分に配られたぶんがあるリスト」は出す。
    // （リストを作った人は別でも、分配された人のカードに出したいため）
    // 所有者なし（その他／未割り当て）のリストは、自分の担当リードがあっても かける には出さない。
    // かける画面に出すのは、リスト管理でその人に振り分けた（持ち主がその人の）リストだけ。
    // 他の人のリストに自分が担当のリードが混ざっていても、そのリストは出さない。
    const scope = `($1 = '' OR l.owner = $1 OR l.name IN ('アーカイブ', 'リサイクル'))`;
    const { rows } = await pool.query(
      `SELECT l.*,
              (SELECT g.name FROM call_list_groups g WHERE g.id = l.group_id) AS group_name,
              (SELECT count(*) FROM call_targets t WHERE t.list_id = l.id) AS 全部,
              (SELECT count(*) FROM call_targets t WHERE t.list_id = l.id AND t.done) AS 済み,
              (SELECT count(*) FROM call_targets t WHERE t.list_id = l.id AND t.assigned_to = $1) AS 自分のぶん
         FROM call_lists l
        WHERE ${scope}
          AND ($2 OR NOT l.closed)
          AND ($3 OR NOT COALESCE(l.hidden, false))
        ORDER BY l.created_at DESC LIMIT 200`,
      [String(owner || "").toLowerCase(), !!includeClosed, !!includeHidden]);
    return rows;
  } catch (e) { console.error("[db] listCallLists", e.message); return []; }
}

// ステージ（リード状況）が「アーカイブ」「リサイクル」になった架電先を、
// 共有の専用リスト（同名・owner無し）へ移す。担当(assigned_to)はそのまま残す。
// listId を渡すとそのリスト内だけ、省略で全体を対象にする。
export async function sweepStageLists(listId = null) {
  if (!pool) return {};
  const out = {};
  const ensure = async (name) => {
    const { rows } = await pool.query(`SELECT id FROM call_lists WHERE name=$1 AND owner IS NULL ORDER BY id LIMIT 1`, [name]);
    if (rows[0]) return rows[0].id;
    const { rows: ir } = await pool.query(`INSERT INTO call_lists (name, owner, created_by) VALUES ($1, NULL, 'system') RETURNING id`, [name]);
    return ir[0] ? ir[0].id : null;
  };
  const lid = listId ? parseInt(listId, 10) : null;
  for (const [kw, name] of [["アーカイブ", "アーカイブ"], ["リサイクル", "リサイクル"]]) {
    try {
      // まず対象があるか確認（無ければ空リストを作らない）
      const chkParams = [`%${kw}%`, name];
      let chkSql = `SELECT 1 FROM call_targets WHERE COALESCE(stage,'') ILIKE $1
                      AND list_id NOT IN (SELECT id FROM call_lists WHERE name=$2 AND owner IS NULL)`;
      if (lid) { chkParams.push(lid); chkSql += ` AND list_id = $3`; }
      chkSql += ` LIMIT 1`;
      const chk = await pool.query(chkSql, chkParams);
      if (!chk.rows.length) { out[name] = 0; continue; }
      const dest = await ensure(name);
      if (!dest) { out[name] = 0; continue; }
      const params = [dest, `%${kw}%`];
      let sql = `UPDATE call_targets SET list_id = $1 WHERE COALESCE(stage,'') ILIKE $2 AND list_id <> $1`;
      if (lid) { params.push(lid); sql += ` AND list_id = $3`; }
      const { rowCount } = await pool.query(sql, params);
      out[name] = rowCount || 0;
    } catch (e) { console.error("[db] sweepStageLists", name, e.message); out[name] = 0; }
  }
  return out;
}

// ステージ（リード状況）が…（上の sweepStageLists）

// ステージ（リード状況）で横断して架電先を集める（アーカイブ/リサイクルのカード用）。

// ===== 架電先の検索（会社名・担当者・電話・メール） =====
// 空白（全角も）・ハイフン類を取り除き、大文字小文字をそろえて比べる。
// 「イナゾウ 株式会社」「03-1234-5678」のような表記の違いで見つからないのを防ぐ。
const _Q_STRIP_RE = /[\s\u3000\-\uFF0D\u2010\u2011\u2012\u2013\u2014\u2212]/g;
export function normCallQuery(q) {
  return String(q || "").replace(/[%_\\]/g, "").replace(_Q_STRIP_RE, "").toLowerCase();
}
const _qn = (col) => `regexp_replace(lower(coalesce(${col},'')), '[[:space:]\u3000\uFF0D\u2010\u2011\u2012\u2013\u2014\u2212-]', '', 'g')`;
// $n を使った検索条件（t. の列）
function callQueryWhere(n, alias = "t") {
  return `(${_qn(alias + ".company")} LIKE $${n} OR ${_qn(alias + ".person")} LIKE $${n}
           OR ${_qn(alias + ".phone")} LIKE $${n} OR ${_qn(alias + ".email")} LIKE $${n})`;
}

// ステージ別の数え方をそろえる（2026-11-28 田中さん「すべてのリストとステージ別の合計は一緒になってる？」）
//   ・数えるのは「閉じていないリストに入っている」リードだけ（すべてのリストの件数と同じ母数）
//   ・使われていない番号（現アナなど）はアーカイブだけに数え、かける・リサイクル・対象外には入れない（1件は1つの箱だけ）
export const KC_DEAD_SQL = `COALESCE(t.status,'') ~ '(現在使われて|現アナ|欠番|不通|使われていない番号)'`;
export const KC_INLIST_SQL = `(t.list_id IS NOT NULL AND cl.id IS NOT NULL AND NOT COALESCE(cl.closed, false) AND NOT COALESCE(cl.planned, false))`;   // 追加予定のリストは、配るまでどの箱にも数えない（2026-12-22）
export async function listStageTargets(keyword, { q = "", limit = 2000, statusMatch = [], owner = "", extraIds = [], ownerStrict = false, unassigned = false, inLists = false } = {}) {
  if (!pool || !keyword) return [];
  try {
    const p = [`%${keyword}%`];
    //   keyword が "__kakeru__" のときは「かける」ステージ（空白・-・NEW・担当者未接触・コネクト情報獲得・ジャッジ）
    //   "__kakeru__"・"__recycle_in__" は従業員数が対象（100〜500）のものだけ、"__taishogai__" はかける・リサイクルのうち従業員数が対象外のもの
    let stageOr = keyword === "__kakeru__" ? `(${KAKERU_STAGE_SQL} AND NOT ${KC_OUT_SQL} AND $1::text IS NOT NULL)`
      : keyword === "__recycle_in__" ? `(COALESCE(t.stage,'') ILIKE '%リサイクル%' AND NOT ${KC_OUT_SQL} AND $1::text IS NOT NULL)`
      : keyword === "__unassigned_in__" ? `(${KAKERU_STAGE_SQL} AND NOT ${KC_OUT_SQL} AND $1::text IS NOT NULL)`
      : keyword === "__taishogai__" ? `((${KAKERU_STAGE_SQL} OR COALESCE(t.stage,'') ILIKE '%リサイクル%') AND ${KC_OUT_SQL} AND $1::text IS NOT NULL)`
      : `COALESCE(t.stage,'') ILIKE $1`;
    // ステージだけでなく、指定したステータス（例：現在使われていない）も「その仮想ビュー」に含める
    for (const k of statusMatch) { p.push(`%${k}%`); stageOr += ` OR COALESCE(t.status,'') ILIKE $${p.length}`; }
    // ステータスに関係なく含めたい架電先（例：SFのクロス失注商談と会社名が一致したもの）
    const xs = [...new Set((extraIds || []).map((x) => parseInt(x, 10)).filter(Boolean))];
    if (xs.length) { p.push(xs); stageOr += ` OR t.id = ANY($${p.length}::int[])`; }
    let where = `(${stageOr})`;
    //   ステージ別の箱（かける・リサイクル・対象外・未割り当て）：閉じていないリストのものだけ、使われていない番号は除く
    if (/^__(kakeru|recycle_in|taishogai|unassigned_in)__$/.test(keyword)) where += ` AND ${KC_INLIST_SQL} AND NOT ${KC_DEAD_SQL}`;
    else if (inLists) where += ` AND ${KC_INLIST_SQL}`;
    //   unassigned：リスト管理の「未割り当て」と同じリストだけ（持ち主なし・表示中・閉じていない・名前がアーカイブ／リサイクルでない）（2026-11-27）
    if (unassigned) where += ` AND t.list_id IS NOT NULL AND ${UNASSIGNED_LIST_SQL}`;
    const own = String(owner || "").trim().toLowerCase();
    // ownerStrict：かける画面用。持ち主がその人のリストにあるものだけ（他の人のリストは出さない）
    if (own) { p.push(own); where += ownerStrict ? ` AND lower(COALESCE(cl.owner,'')) = $${p.length}` : ` AND lower(COALESCE(NULLIF(btrim(t.assigned_to), ''), cl.owner)) = $${p.length}`; }
    if (q) {
      const nq = normCallQuery(q);
      if (nq) { p.push(`%${nq}%`); where += ` AND ${callQueryWhere(p.length)}`; }
    }
    p.push(Math.max(1, Math.min(20000, limit)));
    const { rows } = await pool.query(
      `SELECT t.*,
              cl.owner AS _list_owner, cl.group_id AS _list_group_id, cl.name AS _list_name,
              (SELECT g.name FROM call_list_groups g WHERE g.id = cl.group_id) AS _list_group_name,
              (SELECT count(*) FROM call_logs l WHERE l.target_id = t.id) AS 履歴数,
              (SELECT count(*) FROM call_logs l WHERE l.target_id = t.id AND l.sf_task_id IS NULL) AS 未送信数,
              (SELECT l.result FROM call_logs l WHERE l.target_id = t.id ORDER BY l.at DESC LIMIT 1) AS 最終結果,
              (SELECT l.at FROM call_logs l WHERE l.target_id = t.id ORDER BY l.at DESC LIMIT 1) AS 最終日時,
              (SELECT l.memo FROM call_logs l WHERE l.target_id = t.id AND coalesce(btrim(l.memo),'') <> '' ORDER BY l.at DESC LIMIT 1) AS 最終メモ
         FROM call_targets t LEFT JOIN call_lists cl ON cl.id = t.list_id
        WHERE ${where}
        ORDER BY t.id DESC
        LIMIT $${p.length}`, p);
    return rows;
  } catch (e) { console.error("[db] listStageTargets", e.message); return []; }
}

// 持ち主と名前でリストを探し、無ければ作る（「クロス失注」リストの用意に使う）
export async function findOrCreateNamedList(owner, name, createdBy = "") {
  if (!pool || !name) return null;
  const own = owner ? String(owner).trim().toLowerCase() : null;
  try {
    const q = own
      ? await pool.query(`SELECT id, name, owner FROM call_lists WHERE lower(owner) = $1 AND name = $2 AND NOT COALESCE(closed,false) AND NOT COALESCE(hidden,false) ORDER BY id LIMIT 1`, [own, name])
      : await pool.query(`SELECT id, name, owner FROM call_lists WHERE COALESCE(owner,'') = '' AND name = $1 AND NOT COALESCE(closed,false) AND NOT COALESCE(hidden,false) ORDER BY id LIMIT 1`, [name]);
    if (q.rows[0]) return { ...q.rows[0], created: false };
    const { rows } = await pool.query(`INSERT INTO call_lists (name, owner, note, created_by) VALUES ($1,$2,$3,$4) RETURNING id, name, owner`,
      [name, own, "過去リスト（クロス失注）の移動先", createdBy || null]);
    return rows[0] ? { ...rows[0], created: true } : null;
  } catch (e) { console.error("[db] findOrCreateNamedList", e.message); return null; }
}
// 架電先を別のリストへ移す。担当が空なら member を担当にして、かける人が変わらないようにする。
export async function moveTargetsKeepAssignee(ids, listId, member) {
  if (!pool || !listId) return 0;
  const nums = [...new Set((ids || []).map((x) => parseInt(x, 10)).filter(Boolean))];
  if (!nums.length) return 0;
  try {
    const r = await pool.query(
      `UPDATE call_targets SET list_id = $2, assigned_to = COALESCE(NULLIF(btrim(assigned_to),''), $3) WHERE id = ANY($1::int[])`,
      [nums, listId, member ? String(member).toLowerCase() : null]);
    return r.rowCount;
  } catch (e) { console.error("[db] moveTargetsKeepAssignee", e.message); return 0; }
}

// ===== リスト管理ハブ用 =====
// 期間内の架電数（かけた人ごと）
export async function callCountsSince(sinceIso) {
  const out = {};
  if (!pool) return out;
  try {
    const { rows } = await pool.query(`SELECT lower(coalesce(caller,'')) AS who, count(*)::int AS n FROM call_logs WHERE at >= $1::timestamptz AND COALESCE(result,'') <> '資料送付' GROUP BY 1`, [sinceIso]);
    for (const r of rows) if (r.who) out[r.who] = r.n;
  } catch (e) { console.error("[db] callCountsSince", e.message); }
  return out;
}
// リサイクルの候補（有効なリスト・復活リスト以外・過去失注グループ以外）。入った日＝最後の架電日（無ければ作成日）
export async function listRecycleCandidates() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT t.id, t.company, t.person, t.phone, t.reject_tag, t.temperature, t.assigned_to, l.owner AS list_owner, l.name AS list_name,
              COALESCE(t.origin_list_name, t.nurture_from_name) AS origin_name,
              l.group_id, (SELECT g.name FROM call_list_groups g WHERE g.id = l.group_id) AS group_name,
              COALESCE((SELECT max(cl.at) FROM call_logs cl WHERE cl.target_id = t.id), t.created_at) AS since
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE COALESCE(t.stage,'') ILIKE '%リサイクル%'
          AND NOT COALESCE(l.closed,false) AND COALESCE(l.kind,'') <> 'recycle_revival'
          AND NOT EXISTS (SELECT 1 FROM call_list_groups pg WHERE pg.id = l.group_id AND pg.name LIKE '%過去失注%')
        LIMIT 20000`);
    return rows;
  } catch (e) { console.error("[db] listRecycleCandidates", e.message); return []; }
}
// 今週の復活リストへ移す：その人の復活リスト（無ければ作る）へ、担当をその人にして、未済みに戻す
export async function moveToWeeklyRevival({ email, name, ids, createdBy, groupId = null }) {
  if (!pool || !email || !ids || !ids.length) return 0;
  const nums = [...new Set(ids.map((x) => parseInt(x, 10)).filter(Boolean))];
  try {
    const gid = groupId ? parseInt(groupId, 10) : null;
    let { rows } = await pool.query(
      `SELECT id FROM call_lists WHERE kind='recycle_revival' AND lower(owner)=lower($1) AND name=$2 AND COALESCE(group_id,0)=COALESCE($3,0) AND NOT COALESCE(closed,false) LIMIT 1`,
      [email, name, gid]);
    let listId = rows[0] && rows[0].id;
    if (!listId) {
      const ins = await pool.query(`INSERT INTO call_lists (name, owner, created_by, kind, group_id) VALUES ($1,$2,$3,'recycle_revival',$4) RETURNING id`, [name.slice(0, 120), String(email).toLowerCase(), createdBy || null, gid]);
      listId = ins.rows[0].id;
    } else {
      await pool.query(`UPDATE call_lists SET hidden = false WHERE id = $1`, [listId]);
    }
    // 元のリストを残してから移す（すでに記録があれば上書きしない＝最初の元リストを保つ）
    const r = await pool.query(
      `UPDATE call_targets t SET
          origin_list_id   = COALESCE(t.origin_list_id, t.list_id),
          origin_list_name = COALESCE(t.origin_list_name, (SELECT name FROM call_lists WHERE id = t.list_id)),
          list_id = $2, assigned_to = $3, done = false, stage = 'NEW'   -- 復活させたらステージは全部 NEW
        WHERE t.id = ANY($1::int[])`, [nums, listId, String(email).toLowerCase()]);
    return r.rowCount;
  } catch (e) { console.error("[db] moveToWeeklyRevival", e.message); return 0; }
}
// 配ったリサイクル復活（kind=recycle_revival のリスト）の中身を、リサイクルに戻す。
//   元のリストが分かる（origin_list_id が有効なリスト）→ 元のリストへ。
//   分からない → 復活リストと同じグループの「リサイクル（戻し）」リスト（担当なし）へ。グループも無ければ「リサイクル（戻し）」。
//   担当は外す。ステージは変えない。空になった復活リストは非表示にする。
// グループの「リサイクル」リスト（担当なし）を探し、無ければ作る。以前の「リサイクル（戻し）- グループ」があればそれを使う
export async function findOrCreateGroupRecycleList(groupId, groupName, createdBy = null) {
  if (!pool) return null;
  const gid = groupId ? parseInt(groupId, 10) : null;
  const names = gid ? [`リサイクル - ${groupName || "グループ"}`, `リサイクル（戻し）- ${groupName || "グループ"}`] : ["リサイクル（グループなし）", "リサイクル（戻し）"];
  const q = await pool.query(
    `SELECT id FROM call_lists WHERE name = ANY($1::text[]) AND COALESCE(group_id,0) = COALESCE($2,0) AND COALESCE(owner,'') = '' AND NOT COALESCE(closed,false)
      ORDER BY (name = $3) DESC, id LIMIT 1`, [names, gid, names[0]]);
  if (q.rows[0]) { await pool.query(`UPDATE call_lists SET name = $2, hidden = false WHERE id = $1`, [q.rows[0].id, names[0]]); return q.rows[0].id; }
  const ins = await pool.query(`INSERT INTO call_lists (name, owner, note, created_by, group_id) VALUES ($1, NULL, $2, $3, $4) RETURNING id`,
    [names[0].slice(0, 120), "グループのリサイクル（復活を配る元）", createdBy, gid]);
  return ins.rows[0].id;
}
// 配ったリサイクル復活（kind=recycle_revival のリスト）の中身を、グループごとの「リサイクル - グループ名」リストへ戻す。
//   グループ＝復活リストのグループ（無ければ元のリストのグループ）。どちらも無ければ「リサイクル（グループなし）」。
//   担当は外す。ステージは変えない。空になった復活リストは非表示にする。
export async function revertRevivalToRecycle({ dryRun = true, createdBy = null } = {}) {
  if (!pool) return null;
  const { rows } = await pool.query(
    `SELECT t.id, t.list_id, l.owner AS rev_owner,
            COALESCE(l.group_id, o.group_id) AS gid,
            (SELECT g.name FROM call_list_groups g WHERE g.id = COALESCE(l.group_id, o.group_id)) AS gname
       FROM call_targets t JOIN call_lists l ON l.id = t.list_id
       LEFT JOIN call_lists o ON o.id = t.origin_list_id
      WHERE l.kind = 'recycle_revival' AND NOT COALESCE(l.closed,false)`);
  const byOwner = {}, byGroup = {}, lists = new Set();
  for (const r of rows) {
    const k = String(r.rev_owner || "").toLowerCase(); byOwner[k] = (byOwner[k] || 0) + 1;
    const g = r.gname || "（グループなし）"; byGroup[g] = (byGroup[g] || 0) + 1;
    lists.add(r.list_id);
  }
  if (dryRun) return { dryRun: true, total: rows.length, lists: lists.size, byOwner, byGroup };
  const byG = new Map();
  for (const r of rows) { const g = r.gid || 0; if (!byG.has(g)) byG.set(g, { name: r.gname || "", ids: [] }); byG.get(g).ids.push(r.id); }
  let moved = 0;
  for (const [gid, v] of byG) {
    const lid = await findOrCreateGroupRecycleList(gid || null, v.name, createdBy);
    if (!lid) continue;
    const u = await pool.query(`UPDATE call_targets SET list_id = $2, assigned_to = NULL WHERE id = ANY($1::int[])`, [v.ids, lid]);
    moved += u.rowCount;
  }
  const hid = await pool.query(
    `UPDATE call_lists l SET hidden = true WHERE l.kind = 'recycle_revival' AND NOT COALESCE(l.hidden,false)
        AND NOT EXISTS (SELECT 1 FROM call_targets t WHERE t.list_id = l.id)`);
  return { dryRun: false, total: rows.length, moved, hiddenLists: hid.rowCount, byOwner, byGroup };
}

// 架電記録（対象の架電先ぶん）
export async function callLogsForTargets(ids) {
  if (!pool || !ids || !ids.length) return [];
  try {
    const { rows } = await pool.query(`SELECT target_id, at, result FROM call_logs WHERE target_id = ANY($1::int[])`, [[...new Set(ids.map(Number).filter(Boolean))]]);
    return rows;
  } catch (e) { console.error("[db] callLogsForTargets", e.message); return []; }
}
// 期限切れのナーチャリングを移したとき、次回架電を今にそろえる
export async function bumpLateNextCall(ids) {
  if (!pool || !ids || !ids.length) return 0;
  try {
    // 今日の9:00（日本時間）。もう9時を過ぎていれば今の時刻
    const r = await pool.query(
      `UPDATE call_targets SET next_call_at = GREATEST(now(), (date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') + interval '9 hours') AT TIME ZONE 'Asia/Tokyo')
        WHERE id = ANY($1::int[]) AND next_call_at IS NOT NULL AND next_call_at < now()`, [[...new Set(ids.map(Number).filter(Boolean))]]);
    return r.rowCount;
  } catch (e) { console.error("[db] bumpLateNextCall", e.message); return 0; }
}

// トークスクリプト（メンバーごと）
export async function listTalkScripts(owner) {
  if (!pool || !owner) return [];
  try {
    const { rows } = await pool.query(
      `SELECT s.group_id, s.text, s.updated_at, (SELECT g.name FROM call_list_groups g WHERE g.id = s.group_id) AS group_name
         FROM talk_scripts s WHERE lower(s.owner) = lower($1) ORDER BY s.group_id NULLS FIRST`, [owner]);
    return rows;
  } catch (e) { console.error("[db] listTalkScripts", e.message); return []; }
}
// 台本を登録している人の一覧（件数つき）
export async function listTalkScriptOwners() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT lower(s.owner) AS email, count(*)::int AS n, max(s.updated_at) AS updated,
              (SELECT u.name FROM users u WHERE lower(u.email) = lower(s.owner) LIMIT 1) AS name
         FROM talk_scripts s WHERE coalesce(btrim(s.text),'') <> '' GROUP BY lower(s.owner) ORDER BY max(s.updated_at) DESC`);
    return rows;
  } catch (e) { console.error("[db] listTalkScriptOwners", e.message); return []; }
}
export async function saveTalkScript(owner, groupId, text) {
  if (!pool || !owner) return false;
  const gid = groupId ? parseInt(groupId, 10) : null;
  const t = String(text || "");
  try {
    if (!t.trim()) { await pool.query(`DELETE FROM talk_scripts WHERE lower(owner) = lower($1) AND COALESCE(group_id,0) = COALESCE($2,0)`, [owner, gid]); return true; }
    await pool.query(
      `INSERT INTO talk_scripts (owner, group_id, text, updated_at) VALUES (lower($1), $2, $3, now())
       ON CONFLICT (lower(owner), COALESCE(group_id, 0)) DO UPDATE SET text = EXCLUDED.text, updated_at = now()`, [owner, gid, t.slice(0, 20000)]);
    return true;
  } catch (e) { console.error("[db] saveTalkScript", e.message); return false; }
}

// 「過去失注」グループのリストか（DOC過去失注など）。かけるの見せ方・自動移動を変える。
// MO失注のリストか（リスト名かグループ名に「MO失注」）
export async function isMoLostList(listId) {
  if (!pool || !listId) return false;
  try {
    const { rows } = await pool.query(
      `SELECT 1 FROM call_lists l LEFT JOIN call_list_groups g ON g.id = l.group_id
        WHERE l.id = $1 AND (l.name ~* 'MO\s*失注' OR COALESCE(g.name,'') ~* 'MO\s*失注') LIMIT 1`, [listId]);
    return !!rows.length;
  } catch { return false; }
}
export async function isPastLostList(listId) {
  if (!pool || !listId) return false;
  try {
    const { rows } = await pool.query(
      `SELECT 1 FROM call_lists l JOIN call_list_groups g ON g.id = l.group_id WHERE l.id = $1 AND g.name LIKE '%過去失注%' LIMIT 1`, [listId]);
    return !!rows.length;
  } catch { return false; }
}

// 有効なリストにある架電先の id と会社名（SFの会社名と突き合わせるため）
export async function listActiveTargetCompanies() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT t.id, t.company FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE COALESCE(t.company,'') <> '' AND NOT COALESCE(l.closed,false) AND NOT COALESCE(l.hidden,false)`);
    return rows;
  } catch (e) { console.error("[db] listActiveTargetCompanies", e.message); return []; }
}

// 以前つくってしまった物理リスト「アーカイブ」「リサイクル」（owner無し）を安全に消す。
// 中身の架電先は消さず、担当が持つ別リストへ戻してから、空になったリストを消す。
export async function cleanupPhysicalStageLists() {
  if (!pool) return { deleted: 0, moved: 0 };
  let deleted = 0, moved = 0;
  try {
    const { rows: lists } = await pool.query(
      `SELECT id FROM call_lists WHERE name IN ('アーカイブ','リサイクル') AND owner IS NULL`);
    for (const L of lists) {
      const { rows: ts } = await pool.query(`SELECT id, assigned_to FROM call_targets WHERE list_id=$1`, [L.id]);
      for (const t of ts) {
        const owner = String(t.assigned_to || "").toLowerCase();
        const { rows: dl } = await pool.query(
          `SELECT id FROM call_lists WHERE lower(coalesce(owner,''))=$1 AND id<>$2
             AND name NOT IN ('アーカイブ','リサイクル') ORDER BY created_at DESC LIMIT 1`, [owner, L.id]);
        if (dl[0]) { await pool.query(`UPDATE call_targets SET list_id=$1 WHERE id=$2`, [dl[0].id, t.id]); moved++; }
      }
      const { rows: cnt } = await pool.query(`SELECT count(*)::int n FROM call_targets WHERE list_id=$1`, [L.id]);
      if (cnt[0] && cnt[0].n === 0) { await pool.query(`DELETE FROM call_lists WHERE id=$1`, [L.id]); deleted++; }
    }
  } catch (e) { console.error("[db] cleanupPhysicalStageLists", e.message); }
  return { deleted, moved };
}

// 架電記録を新しい順で取る（AIチャット分析用）。会社名・結果・メモ・かけた人を含む。
export async function recentCallLogs({ from = "", to = "", caller = "", limit = 400 } = {}) {
  if (!pool) return [];
  try {
    const p = [];
    let where = "1=1";
    if (from) { p.push(from); where += ` AND (l.at AT TIME ZONE 'Asia/Tokyo')::date >= $${p.length}::date`; }
    if (to) { p.push(to); where += ` AND (l.at AT TIME ZONE 'Asia/Tokyo')::date <= $${p.length}::date`; }
    if (caller) { p.push(String(caller).toLowerCase()); where += ` AND lower(l.caller) = $${p.length}`; }
    p.push(Math.max(1, Math.min(2000, limit)));
    const { rows } = await pool.query(
      `SELECT l.at, l.result, l.memo, l.caller, t.company, t.person, t.stage, t.source,
              (SELECT cl.name FROM call_lists cl WHERE cl.id = t.list_id) AS list_name,
              (l.result ~ 'ジャッジ|営業フォロー' AND NOT EXISTS (
                 SELECT 1 FROM call_logs p WHERE p.target_id = l.target_id AND p.at < l.at AND p.result ~ 'ジャッジ|営業フォロー')) AS first_nurture
         FROM call_logs l LEFT JOIN call_targets t ON t.id = l.target_id
        WHERE ${where}
        ORDER BY l.at DESC
        LIMIT $${p.length}`, p);
    return rows;
  } catch (e) { console.error("[db] recentCallLogs", e.message); return []; }
}

// 全リストの現状をまとめて集計する（コネクタでの分析用）。
// リストごとに、件数・架電済み/未架電・アポ獲得・ステージ内訳・結果内訳・担当別の件数を返す。
// ===== リードのソース（どこから来たリードか） =====
// リスト（入れ物）とは別に、リード1件ずつに「ソース」を持たせる。付け替えでリストを移ってもソースは変わらない。
// まずは今あるリードに、リストのグループ名 → リスト名 の順で自動で付ける。決められないものは「要確認」。
export const LEAD_SOURCES = ["インターン最新版", "フロッグ", "DOC過去失注", "MO過去失注", "過去失注（〜2026/2）", "クロス失注（2026/3〜）", "6月直販コールド", "ベールズ", "エキスポ", "メルマガ"];
export const SOURCE_UNKNOWN = "要確認";
// MO失注のリストのリード（いまMO失注のリストにいる・ナーチャリングへ移す前にMO失注のリストにいた）で、ソースが「要確認」のものを「MO失注」にする。何度動かしても同じ。
export async function fillMoLostSource() {
  if (!pool) return 0;
  try {
    const r = await pool.query(
      `UPDATE call_targets t SET source = 'MO失注'
         FROM call_lists l LEFT JOIN call_list_groups g ON g.id = l.group_id
        WHERE COALESCE(t.source, '要確認') <> 'MO失注'
          AND (COALESCE(t.source, '要確認') = '要確認' OR (l.id = t.list_id AND l.name ~* 'MO\s*失注'))   -- いまMO失注のリストにいれば、グループから付いたソース（過去失注など）も直す
          AND l.id IN (t.list_id, COALESCE(t.nurture_from_id, -1), COALESCE(t.origin_list_id, -1))
          AND (l.name ~* 'MO\s*失注' OR COALESCE(g.name,'') ~* 'MO\s*失注')
          AND NOT (l.name ~* 'MO過去失注')`);
    const r2 = await pool.query(
      `UPDATE call_targets SET source = 'MO失注'
        WHERE COALESCE(source, '要確認') = '要確認'
          AND (COALESCE(nurture_from_name,'') ~* 'MO\s*失注' OR COALESCE(origin_list_name,'') ~* 'MO\s*失注')`);
    return (r.rowCount || 0) + (r2.rowCount || 0);
  } catch (e) { console.error("[db] fillMoLostSource", e.message); return 0; }
}
export function classifySourceName(raw) {
  const s = String(raw || "").normalize("NFKC").replace(/【\s*復活\s*】/g, "").replace(/\s+-\s+.*$/, "").trim();
  if (!s) return "";
  if (/MO過去失注/.test(s)) return "MO過去失注";
  if (/MO\s*失注/i.test(s)) return "MO失注";   // 「MO失注 - ○○」「MO失注202510-202603」「MO失注リサイクル」など（新規リストの枠）
  if (/過去の失注|〜\s*2026\/2|~\s*2026\/2/.test(s)) return "過去失注（〜2026/2）";
  if (/クロス失注|過去リスト/.test(s)) return "クロス失注（2026/3〜）";
  if (/DOC過去失注|インターン用過去失注|過去失注/.test(s)) return "DOC過去失注";
  if (/ディーラー/.test(s)) return "ディーラー";   // 業界ごとに分けたディーラーのリストは、新規リストの扱い（2026-11-04 田中さん）
  if (/(^|[^A-Za-z])LINE/i.test(s)) return "LINE";
  if (/ホテル/.test(s)) return "ホテル";
  if (/販売\s*[・･/／]?\s*接客|接客/.test(s)) return "販売・接客";   // 新規リストの扱い（2026-11-04 田中さん）
  if (/不動産/.test(s)) return "不動産";   // 業界ごとに分けたホテルのリストも新規リストの扱い（2026-11-04 田中さん）   // LINEリストも新規リストの扱い（2026-11-04 田中さん。ONLINE などには当てない）
  if (/フロッグ/.test(s)) return "フロッグ";
  if (/インターン/.test(s)) return "インターン最新版";
  if (/直販新規コールド|6月直販/.test(s)) return "6月直販コールド";
  if (/ベールズ/.test(s)) return "ベールズ";
  if (/エキスポ/.test(s)) return "エキスポ";
  if (/メルマガ/.test(s)) return "メルマガ";
  return "";
}
// グループ名（ナーチャリング・リサイクル復活のような「状態」のグループは見ない）→ リスト名 → 要確認
export function classifyListSource(listName, groupName) {
  const g = String(groupName || "");
  // MO失注のリストは、どのグループに入っていても新規リスト（ソース「MO失注」）として数える（2026-10-15 田中さん）
  { const ln = String(listName || ""); if (/MO\s*失注/i.test(ln) && !/MO過去失注/.test(ln)) return "MO失注"; }
  if (g && !/ナーチャリング|リサイクル|復活/.test(g)) { const v = classifySourceName(g); if (v) return v; }
  return classifySourceName(listName) || SOURCE_UNKNOWN;
}
// まだソースが無いリードに付ける（何度動かしても同じ。付いているものは変えない）
export async function fillLeadSources() {
  if (!pool) return { updated: 0 };
  try {
    await sq(`ALTER TABLE call_targets ADD COLUMN IF NOT EXISTS source TEXT;`).catch(() => {});
    await sq(`CREATE INDEX IF NOT EXISTS ix_call_targets_source ON call_targets(source);`).catch(() => {});
    const { rows } = await pool.query(
      `SELECT l.id, l.name, g.name AS group_name
         FROM call_lists l LEFT JOIN call_list_groups g ON g.id = l.group_id
        WHERE EXISTS (SELECT 1 FROM call_targets t WHERE t.list_id = l.id AND t.source IS NULL)`);
    let updated = 0;
    for (const r of rows) {
      const src = classifyListSource(r.name, r.group_name);
      const u = await pool.query(`UPDATE call_targets SET source = $1 WHERE list_id = $2 AND source IS NULL`, [src, r.id]);
      updated += u.rowCount || 0;
    }
    // ディーラーのリスト（名前かグループに「ディーラー」）にいるリードは、ほかのリストから移ってきたものも新規リスト（ソース「ディーラー」）にそろえる
    try {
      // ディーラー・LINE のリストにいるリードは、ほかのリストから移ってきたものも、そのソース（新規リスト）にそろえる
      const { rows: dl } = await pool.query(`SELECT l.id, l.name, g.name AS group_name FROM call_lists l LEFT JOIN call_list_groups g ON g.id = l.group_id WHERE l.name LIKE '%ディーラー%' OR g.name LIKE '%ディーラー%' OR l.name ILIKE '%LINE%' OR g.name ILIKE '%LINE%' OR l.name LIKE '%ホテル%' OR g.name LIKE '%ホテル%' OR l.name LIKE '%接客%' OR g.name LIKE '%接客%' OR l.name LIKE '%不動産%' OR g.name LIKE '%不動産%'`);
      for (const src of ["ディーラー", "LINE", "ホテル", "販売・接客", "不動産"]) {
        const ids = dl.filter((r) => classifyListSource(r.name, r.group_name) === src).map((r) => r.id);
        if (!ids.length) continue;
        const u = await pool.query(`UPDATE call_targets SET source = $2 WHERE list_id = ANY($1::int[]) AND COALESCE(source,'') <> $2`, [ids, src]);
        if (u.rowCount) { updated += u.rowCount; console.log(`[kincall] ${src}のリストのリードを新規リスト（${src}）にそろえました：${u.rowCount}件`); }
      }
    } catch {}
    if (updated) console.log(`[kincall] リードにソースを付けました：${updated}件`);
    return { updated };
  } catch (e) { console.error("[db] fillLeadSources", e.message); return { updated: 0, error: e.message }; }
}
// ソースごとの件数（担当ごと・未割り当て・未架電つき）と、「要確認」になったリスト
export async function leadSourceSummary() {
  if (!pool) return { sources: [], unknownLists: [] };
  try {
    const { rows } = await pool.query(
      `SELECT COALESCE(t.source, '（未設定）') AS source,
              COALESCE(NULLIF(btrim(t.assigned_to),''), '') AS assigned,
              count(*)::int AS n,
              count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM call_logs cl WHERE cl.target_id = t.id))::int AS untouched,
              count(*) FILTER (WHERE ${LEAD_NURTURE_SQL})::int AS nurture,
              count(*) FILTER (WHERE ${LEAD_DISTRIBUTABLE_SQL})::int AS distributable,
              count(*) FILTER (WHERE ${LEAD_NURTURE_SQL} AND ${LEAD_LIVE_SQL})::int AS nurture_live
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE NOT COALESCE(l.closed, false)
        GROUP BY 1, 2`);
    const bySrc = new Map();
    for (const r of rows) {
      if (!bySrc.has(r.source)) bySrc.set(r.source, { source: r.source, 件数: 0, 未架電: 0, 未割り当て: 0, ナーチャリング: 0, 配れる未割り当て: 0, 担当別: {} });
      const o = bySrc.get(r.source);
      o.件数 += r.n; o.未架電 += r.untouched; o.ナーチャリング += r.nurture;
      if (!r.assigned) { o.配れる未割り当て += r.distributable; o.配れるナーチャリング未割り当て = (o.配れるナーチャリング未割り当て || 0) + r.nurture_live; }
      if (!r.assigned) o.未割り当て += r.n; else o.担当別[r.assigned] = (o.担当別[r.assigned] || 0) + r.n;
    }
    const { rows: unk } = await pool.query(
      `SELECT l.id, l.name, count(t.id)::int AS n
         FROM call_lists l JOIN call_targets t ON t.list_id = l.id
        WHERE t.source = $1 AND NOT COALESCE(l.closed, false)
        GROUP BY l.id, l.name ORDER BY n DESC LIMIT 100`, [SOURCE_UNKNOWN]);
    const sources = [...bySrc.values()].sort((a, b) => b.件数 - a.件数);
    // 大きな枠ごとの合計（ナーチャリングはどのソースからも集める）
    const frames = Object.entries(LEAD_FRAMES).map(([key, f]) => ({ key, label: f.label, 件数: 0, 配れる未割り当て: 0 }));
    const fr = Object.fromEntries(frames.map((x) => [x.key, x]));
    for (const x of sources) {
      const k = frameOfSource(x.source);
      if (fr[k]) { fr[k].件数 += x.件数 - x.ナーチャリング; fr[k].配れる未割り当て += x.配れる未割り当て; }
      fr.nurture.件数 += x.ナーチャリング; fr.nurture.配れる未割り当て += x.配れるナーチャリング未割り当て || 0;
      x.枠 = k;
    }
    return { sources, frames, unknownLists: unk };
  } catch (e) { console.error("[db] leadSourceSummary", e.message); return { sources: [], unknownLists: [], error: e.message }; }
}
// ナーチャリング＝ステージか最終ステータスが「ジャッジ」または「営業フォロー」のリード（タグとして数える）
export const LEAD_NURTURE_SQL = `(COALESCE(t.stage,'') ILIKE '%ジャッジ%' OR COALESCE(t.status,'') ILIKE '%ジャッジ%' OR COALESCE(t.stage,'') ILIKE '%営業フォロー%' OR COALESCE(t.status,'') ILIKE '%営業フォロー%')`;
// もう配らないリード：アポ・ユーザー・失注・アーカイブ・リサイクル・使われていない番号
export const LEAD_LIVE_SQL = `(COALESCE(t.stage,'') !~ 'アポ|ユーザー|失注|アーカイブ|リサイクル'
  AND COALESCE(t.status,'') !~ 'アポ獲得|ユーザー|失注|使われて|現在使わ|現アナ|欠番|不通')`;
// 配れるリード（新規・過去の枠）：ナーチャリングでなく、まだ生きているもの
export const LEAD_DISTRIBUTABLE_SQL = `(NOT ${LEAD_NURTURE_SQL} AND ${LEAD_LIVE_SQL})`;

// ===== 大きな枠（新規リスト／過去リスト／ナーチャリング） =====
// ナーチャリングはタグ：どのソースでも、ジャッジ・営業フォローならナーチャリングの枠に入り、新規・過去からは外す。
export const LEAD_FRAMES = {
  new: { label: "新規リスト", sources: ["インターン最新版", "フロッグ", "6月直販コールド", "ベールズ", "エキスポ", "メルマガ", "MO失注", "ディーラー", "LINE", "ホテル", "販売・接客", "不動産"] },   // MO失注は新規リストとして数える（2026-10-15〜）
  past: { label: "過去リスト", sources: ["DOC過去失注", "MO過去失注", "過去失注（〜2026/2）", "クロス失注（2026/3〜）"] },
  nurture: { label: "ナーチャリング", sources: [] },
};
export function frameOfSource(src) {
  for (const [k, f] of Object.entries(LEAD_FRAMES)) if (f.sources.includes(src)) return k;
  return "other";
}
// 「src:ソース名」か「frame:new|past|nurture」の範囲を、SQLの条件にする。forDistribute=true は配れるものだけ
function scopeSql(key, p, forDistribute) {
  const k = String(key || "");
  if (k.startsWith("frame:")) {
    const f = k.slice(6);
    if (f === "nurture") return forDistribute ? `(${LEAD_NURTURE_SQL} AND ${LEAD_LIVE_SQL})` : LEAD_NURTURE_SQL;
    const fr = LEAD_FRAMES[f]; if (!fr) return "false";
    p.push(fr.sources);
    return `(t.source = ANY($${p.length}) AND ${forDistribute ? LEAD_DISTRIBUTABLE_SQL : `NOT ${LEAD_NURTURE_SQL}`})`;
  }
  if (k.startsWith("list:")) {   // 1つのリストの中だけ
    p.push(parseInt(k.slice(5), 10) || 0);
    return `(t.list_id = $${p.length}${forDistribute ? ` AND ${LEAD_DISTRIBUTABLE_SQL}` : ""})`;
  }
  const src = k.startsWith("src:") ? k.slice(4) : k;
  p.push(src);
  return `(t.source = $${p.length}${forDistribute ? ` AND ${LEAD_DISTRIBUTABLE_SQL}` : ""})`;
}

// ソースから配るリードの候補（from：'' は未割り当て、メールならその人の担当分）。未架電を先に、古い順。
export async function sourceDistributeCandidates(source, { from = "", limit = 5000 } = {}) {
  if (!pool || !source) return [];
  const p = [];
  const scope = scopeSql(source, p, true);
  let who = `COALESCE(NULLIF(btrim(t.assigned_to),''),'') = ''`;
  if (from) { p.push(String(from).toLowerCase()); who = `lower(COALESCE(t.assigned_to,'')) = $${p.length}`; }
  p.push(Math.max(1, Math.min(20000, limit)));
  const { rows } = await pool.query(
    `SELECT t.id, EXISTS (SELECT 1 FROM call_logs cl WHERE cl.target_id = t.id) AS called
       FROM call_targets t JOIN call_lists l ON l.id = t.list_id
      WHERE ${scope} AND ${who} AND NOT COALESCE(l.closed,false)
      ORDER BY called, t.id
      LIMIT $${p.length}`, p);
  return rows;
}
// そのソースでの、人ごとのアポ率（直近 days 日の架電記録から：アポ獲得の数 ÷ かけた数）
export async function sourceMemberRates(source, emails, days = 60) {
  if (!pool || !source || !emails || !emails.length) return {};
  const p = [];
  const scope = scopeSql(source, p, false);
  p.push(emails.map((e) => String(e).toLowerCase())); const ie = p.length;
  p.push(String(days)); const id = p.length;
  const { rows } = await pool.query(
    `SELECT lower(l.caller) AS caller, count(*)::int AS calls,
            count(*) FILTER (WHERE l.result ~ 'アポ獲得')::int AS apos
       FROM call_logs l JOIN call_targets t ON t.id = l.target_id
      WHERE ${scope} AND lower(l.caller) = ANY($${ie}) AND l.at >= now() - ($${id} || ' days')::interval
      GROUP BY 1`, p);
  const out = {};
  for (const r of rows) out[r.caller] = { calls: r.calls, apos: r.apos, rate: r.calls ? r.apos / r.calls : 0 };
  return out;
}
// アポ率の構成（枠→ソース→時期→リスト、メンバー×枠）の元データ。期間内の架電を、まとまりごとに数える。
// 時期：過去リストは失注日の月、それ以外はリストを作った月。ナーチャリング：その架電の前にジャッジ・営業フォローの結果がある、
// または今ジャッジ・営業フォローのリード（アポになったものは前の結果で判定）。
export async function apoStructureRows(fromJst, toJst) {
  if (!pool) return [];
  const { rows } = await pool.query(
    `SELECT COALESCE(t.source, '（未設定）') AS source,
            ( EXISTS (SELECT 1 FROM call_logs p WHERE p.target_id = l.target_id AND p.at < l.at AND p.result ~ 'ジャッジ|営業フォロー')
              OR (${LEAD_NURTURE_SQL} AND COALESCE(t.status,'') !~ 'アポ獲得') ) AS nurture,
            cl.id AS list_id, cl.name AS list_name,
            COALESCE(substring(COALESCE(t.extra->>'失注日','') from '(\d{4}[-/年]\d{1,2})'), to_char(cl.created_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM')) AS origin,
            (t.extra->>'失注日') IS NOT NULL AS by_lost,
            to_char(l.at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM') AS ym,
            lower(COALESCE(l.caller,'')) AS caller,
            count(*)::int AS calls,
            count(*) FILTER (WHERE l.result ~ 'アポ獲得')::int AS apos
       FROM call_logs l
       JOIN call_targets t ON t.id = l.target_id
       JOIN call_lists cl ON cl.id = t.list_id
      WHERE (l.at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date AND (l.at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8`, [fromJst, toJst]);
  return rows;
}

// 新規リストからのナーチャリングの増え方（日ごと）。
// その日に「はじめて」ジャッジ・営業フォローの結果になったリードを数える（同じリードの2回目以降は数えない）。
// あわせて、その日の新規リストのコール数・結果（接触・アポの判定は呼び出し側で）も返す。
export async function nurtureInflowDaily(fromJst, toJst, sources) {
  if (!pool) return { inflow: [], calls: [] };
  const p = [fromJst, toJst, sources];
  const { rows: inflow } = await pool.query(
    `SELECT d, COALESCE(source,'（未設定）') AS source, count(*)::int AS n FROM (
        SELECT DISTINCT ON (l.target_id) l.target_id, (l.at AT TIME ZONE 'Asia/Tokyo')::date AS d, t.source
          FROM call_logs l JOIN call_targets t ON t.id = l.target_id
         WHERE l.result ~ 'ジャッジ|営業フォロー'
         ORDER BY l.target_id, l.at
      ) f
     WHERE d >= $1::date AND d <= $2::date AND source = ANY($3)
     GROUP BY 1, 2 ORDER BY 1`, p);
  const { rows: calls } = await pool.query(
    `SELECT (l.at AT TIME ZONE 'Asia/Tokyo')::date AS d, l.result, count(*)::int AS n
       FROM call_logs l JOIN call_targets t ON t.id = l.target_id
      WHERE COALESCE(l.result,'') <> '資料送付' AND (l.at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date AND (l.at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date
        AND t.source = ANY($3)
        AND NOT EXISTS (SELECT 1 FROM call_logs p WHERE p.target_id = l.target_id AND p.at < l.at AND p.result ~ 'ジャッジ|営業フォロー')
      GROUP BY 1, 2`, p);
  return { inflow, calls };
}

// ある日に「はじめて」ナーチャリング（ジャッジ・営業フォロー）になったリードの明細（新規リストのソースだけ）
export async function nurtureInflowDetail(dayJst, sources) {
  if (!pool) return [];
  const { rows } = await pool.query(
    `SELECT l.at, lower(COALESCE(l.caller,'')) AS caller, l.result, t.company, t.person, t.source,
            (SELECT cl.name FROM call_lists cl WHERE cl.id = t.list_id) AS list_name
       FROM call_logs l JOIN call_targets t ON t.id = l.target_id
      WHERE (l.at AT TIME ZONE 'Asia/Tokyo')::date = $1::date
        AND l.result ~ 'ジャッジ|営業フォロー' AND t.source = ANY($2)
        AND NOT EXISTS (SELECT 1 FROM call_logs p WHERE p.target_id = l.target_id AND p.at < l.at AND p.result ~ 'ジャッジ|営業フォロー')
      ORDER BY l.at DESC`, [dayJst, sources]);
  return rows;
}

// ナーチャリングのアポ率＝ジャッジ・営業フォローにしたリードの数のうち、そのあとアポになった数（リード数で割る。コール数ではない）。
// 対象：直近 months か月のうちにはじめてジャッジ・営業フォローの結果になったリード＋いまジャッジ・営業フォローのリード。
// 人ごとは、そのリードの担当（担当が空ならリストの持ち主）で数える。
export async function nurtureConversion(months = 3) {
  if (!pool) return { all: { leads: 0, apos: 0 }, byMember: {}, bySource: {} };
  const since = new Date(Date.now() - Math.max(1, months) * 31 * 86400000).toISOString();
  const { rows } = await pool.query(
    `WITH firstn AS (
        SELECT target_id, min(at) AS t0 FROM call_logs WHERE result ~ 'ジャッジ|営業フォロー' GROUP BY target_id
     ), base AS (
        SELECT t.id, COALESCE(t.source,'（未設定）') AS source,
               lower(COALESCE(NULLIF(btrim(t.assigned_to),''), l.owner, '')) AS who, f.t0
          FROM call_targets t JOIN call_lists l ON l.id = t.list_id
          LEFT JOIN firstn f ON f.target_id = t.id
         WHERE f.t0 >= $1 OR ${LEAD_NURTURE_SQL}
     )
     SELECT who, source, count(*)::int AS leads,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM call_logs a WHERE a.target_id = base.id AND a.result ~ 'アポ獲得' AND (base.t0 IS NULL OR a.at > base.t0)))::int AS apos
       FROM base GROUP BY 1, 2`, [since]);
  const all = { leads: 0, apos: 0 }, byMember = {}, bySource = {};
  for (const r of rows) {
    all.leads += r.leads; all.apos += r.apos;
    const m = byMember[r.who] || (byMember[r.who] = { leads: 0, apos: 0 }); m.leads += r.leads; m.apos += r.apos;
    const so = bySource[r.source] || (bySource[r.source] = { leads: 0, apos: 0 }); so.leads += r.leads; so.apos += r.apos;
  }
  return { all, byMember, bySource };
}

// 選んだリストの中身（リードのID）。keepNurture：ジャッジ・営業フォローは残す、keepDone：アポ・失注などの終わったものは残す
export async function listContentIds(listIds, { keepNurture = true, keepDone = true } = {}) {
  if (!pool || !listIds || !listIds.length) return [];
  const conds = ["t.list_id = ANY($1)"];
  if (keepNurture) conds.push(`NOT ${LEAD_NURTURE_SQL}`);
  if (keepDone) conds.push(`(${LEAD_NURTURE_SQL} OR ${LEAD_LIVE_SQL})`);
  const { rows } = await pool.query(`SELECT t.id FROM call_targets t WHERE ${conds.join(" AND ")} ORDER BY t.id`, [listIds]);
  return rows.map((r) => r.id);
}

// ステージの区分（掛け合わせのアポ率用）：NEW／なし／担当者未接触／ジャッジ／リサイクル／その他
export const STAGE_BUCKET_SQL = (col) => `CASE WHEN ${col} ~ 'ジャッジ|営業フォロー' THEN 'ジャッジ'
  WHEN ${col} ~ 'リサイクル' THEN 'リサイクル' WHEN ${col} ~ '未接触' THEN '担当者未接触'
  WHEN btrim(COALESCE(${col},'')) = '' THEN 'なし' WHEN ${col} ~* '^\\s*(new|(LS:)?\\s*01\\s*[：:　 ]?\\s*(新規|new))\\s*$' THEN 'NEW' ELSE 'その他' END`;
// ↑「01：新規」「LS:01　New」も NEW に数える（2026-11-24 SF のリードの状況を7つの表記にそろえたため）
export function stageBucket(stage) {
  const st = String(stage || "").trim();
  if (/ジャッジ|営業フォロー/.test(st)) return "ジャッジ";
  if (/リサイクル/.test(st)) return "リサイクル";
  if (/未接触/.test(st)) return "担当者未接触";
  if (!st) return "なし";
  if (/^(new|(LS:)?\s*01\s*[：:　 ]?\s*(新規|new))$/i.test(st)) return "NEW";   // 「01：新規」「LS:01　New」も NEW（2026-11-24）
  return "その他";
}
// ソース × かけた時点のステージ ごとの、コール数とアポ数（直近 months か月）。
// かけた時点のステージは、記録に残っていればそれ（2026-10-05から記録）、無ければ前の結果から推し量る：
//   前にジャッジ・営業フォロー → ジャッジ／前にかけたことがある → 担当者未接触／【復活】リスト → リサイクル／はじめて → 今のステージが空なら「なし」、ほかは NEW
export async function segmentCallRates(months = 3) {
  if (!pool) return [];
  const since = new Date(Date.now() - Math.max(1, months) * 31 * 86400000).toISOString();
  const { rows } = await pool.query(
    `SELECT COALESCE(t.source,'（未設定）') AS source,
            CASE WHEN COALESCE(l.stage_before,'') <> '' THEN ${STAGE_BUCKET_SQL("l.stage_before")}
                 WHEN EXISTS (SELECT 1 FROM call_logs p WHERE p.target_id = l.target_id AND p.at < l.at AND p.result ~ 'ジャッジ|営業フォロー') THEN 'ジャッジ'
                 WHEN EXISTS (SELECT 1 FROM call_logs p WHERE p.target_id = l.target_id AND p.at < l.at) THEN '担当者未接触'
                 WHEN cl.name ~ '【\s*復活\s*】' THEN 'リサイクル'
                 WHEN btrim(COALESCE(t.stage,'')) = '' THEN 'なし'
                 ELSE 'NEW' END AS bucket,
            count(*)::int AS calls, count(*) FILTER (WHERE l.result ~ 'アポ獲得')::int AS apos
       FROM call_logs l JOIN call_targets t ON t.id = l.target_id JOIN call_lists cl ON cl.id = t.list_id
      WHERE l.at >= $1
      GROUP BY 1, 2`, [since]);
  return rows;
}

// 今かけられるリード（ナーチャリング以外は生きているもの）の、ソース × 今のステージ ごとの件数
export async function segmentLiveCounts() {
  if (!pool) return [];
  const { rows } = await pool.query(
    `SELECT COALESCE(t.source,'（未設定）') AS source, ${STAGE_BUCKET_SQL("t.stage")} AS bucket, count(*)::int AS n
       FROM call_targets t JOIN call_lists l ON l.id = t.list_id
      WHERE NOT COALESCE(l.closed,false) AND NOT COALESCE(l.hidden,false) AND (${LEAD_NURTURE_SQL} OR ${LEAD_LIVE_SQL})
      GROUP BY 1, 2`);
  return rows;
}

// メルマガ由来の会社（kincallでソースがメルマガ、またはリスト名にメルマガが入るリードの会社名）
export async function mailmagaCompanyNames() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT t.company FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE COALESCE(t.source,'') = 'メルマガ' OR l.name ~ 'メルマガ'`);
    return rows.map((r) => r.company).filter(Boolean);
  } catch { return []; }
}

// リストごとの主なソース（いちばん件数が多いソース）
export async function listMainSources() {
  if (!pool) return {};
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT ON (list_id) list_id, COALESCE(source,'（未設定）') AS source, count(*) AS n
         FROM call_targets GROUP BY list_id, source ORDER BY list_id, n DESC`);
    const out = {}; for (const r of rows) out[String(r.list_id)] = r.source; return out;
  } catch (e) { return {}; }
}

// ソースごとのリスト（ソースの中で、そのリードが入っているリストと件数・担当）
export async function leadSourceLists() {
  if (!pool) return {};
  try {
    const { rows } = await pool.query(
      `SELECT COALESCE(t.source,'（未設定）') AS source, l.id, l.name, l.owner,
              count(*)::int AS n,
              count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM call_logs cl WHERE cl.target_id = t.id))::int AS untouched,
              count(*) FILTER (WHERE COALESCE(NULLIF(btrim(t.assigned_to),''),'') = '' AND ${LEAD_DISTRIBUTABLE_SQL})::int AS dist,
              count(*) FILTER (WHERE ${LEAD_NURTURE_SQL})::int AS nurture,
              jsonb_object_agg(COALESCE(NULLIF(lower(btrim(t.assigned_to)),''),'__none__'), 1) AS who
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE NOT COALESCE(l.closed,false) AND NOT COALESCE(l.hidden,false)
        GROUP BY 1, 2, 3, 4`);
    // 担当ごとの件数（上の who は人の一覧だけなので、件数は別に数える）
    const { rows: ws } = await pool.query(
      `SELECT COALESCE(t.source,'（未設定）') AS source, t.list_id AS id, lower(COALESCE(NULLIF(btrim(t.assigned_to),''),'')) AS who, count(*)::int AS n
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE NOT COALESCE(l.closed,false) AND NOT COALESCE(l.hidden,false)
        GROUP BY 1, 2, 3`);
    const wmap = new Map();
    for (const w of ws) { const k = `${w.source}|${w.id}`; if (!wmap.has(k)) wmap.set(k, {}); wmap.get(k)[w.who || ""] = w.n; }
    const out = {};
    for (const r of rows) {
      (out[r.source] || (out[r.source] = [])).push({ id: r.id, name: r.name, owner: r.owner, 件数: r.n, 未架電: r.untouched, 配れる: r.dist, ナーチャリング: r.nurture, 担当別: wmap.get(`${r.source}|${r.id}`) || {} });
    }
    for (const k of Object.keys(out)) out[k].sort((a, b) => b.件数 - a.件数);
    return out;
  } catch (e) { console.error("[db] leadSourceLists", e.message); return {}; }
}

// リストのリードのソースを手で決める（「要確認」を直す）
export async function setListLeadSource(listId, source) {
  if (!pool || !listId || !source) return 0;
  const r = await pool.query(`UPDATE call_targets SET source = $1 WHERE list_id = $2`, [String(source), listId]);
  return r.rowCount || 0;
}

export async function callListOverview({ limit = 60 } = {}) {
  if (!pool) return [];
  try {
    const { rows: lists } = await pool.query(
      `SELECT l.id, l.name, l.owner, l.created_at,
              (SELECT count(*) FROM call_targets t WHERE t.list_id = l.id) AS 件数
         FROM call_lists l
        WHERE COALESCE(l.closed,false) = false
        ORDER BY l.created_at DESC
        LIMIT $1`, [Math.max(1, Math.min(200, limit))]);
    const out = [];
    for (const L of lists) {
      const { rows: agg } = await pool.query(
        `SELECT
           count(*)::int AS 件数,
           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM call_logs cl WHERE cl.target_id = t.id))::int AS 架電済み,
           count(*) FILTER (WHERE COALESCE(t.status,'') ILIKE '%アポ獲得%')::int AS アポ獲得,
           count(*) FILTER (WHERE COALESCE(t.stage,'') ILIKE '%アーカイブ%')::int AS アーカイブ,
           count(*) FILTER (WHERE COALESCE(t.stage,'') ILIKE '%リサイクル%')::int AS リサイクル,
           count(*) FILTER (WHERE COALESCE(t.status,'') ILIKE '%お断り%')::int AS お断り,
           count(*) FILTER (WHERE COALESCE(t.status,'') ILIKE '%不在%')::int AS 不在,
           count(DISTINCT t.assigned_to)::int AS 担当人数
         FROM call_targets t WHERE t.list_id = $1`, [L.id]);
      const { rows: byOwner } = await pool.query(
        `SELECT COALESCE(NULLIF(t.assigned_to,''),'(未割当)') AS 担当, count(*)::int AS 件数,
                count(*) FILTER (WHERE EXISTS (SELECT 1 FROM call_logs cl WHERE cl.target_id = t.id))::int AS 架電済み
           FROM call_targets t WHERE t.list_id = $1 GROUP BY 1 ORDER BY 2 DESC LIMIT 12`, [L.id]);
      const { rows: byStage } = await pool.query(
        `SELECT COALESCE(NULLIF(t.stage,''),'(なし)') AS ステージ, count(*)::int AS 件数
           FROM call_targets t WHERE t.list_id = $1 GROUP BY 1 ORDER BY 2 DESC LIMIT 12`, [L.id]);
      const { rows: bySrc } = await pool.query(
        `SELECT COALESCE(t.source,'（未設定）') AS ソース, count(*)::int AS 件数
           FROM call_targets t WHERE t.list_id = $1 GROUP BY 1 ORDER BY 2 DESC LIMIT 12`, [L.id]).catch(() => ({ rows: [] }));
      const a = agg[0] || {};
      out.push({
        リスト: L.name, id: L.id, 作成者: L.owner || "", 作成日: L.created_at,
        件数: a.件数 || 0, 架電済み: a.架電済み || 0, 未架電: (a.件数 || 0) - (a.架電済み || 0),
        アポ獲得: a.アポ獲得 || 0, お断り: a.お断り || 0, 不在: a.不在 || 0,
        アーカイブ: a.アーカイブ || 0, リサイクル: a.リサイクル || 0,
        担当人数: a.担当人数 || 0,
        進捗率: (a.件数 ? Math.round((a.架電済み / a.件数) * 1000) / 10 : 0),
        担当別: byOwner, ステージ内訳: byStage, ソース内訳: bySrc,
      });
    }
    return out;
  } catch (e) { console.error("[db] callListOverview", e.message); return []; }
}

// リストの名前だけを取る（軽量）
export async function getCallListName(listId) {
  if (!pool || !listId) return "";
  try { const { rows } = await pool.query(`SELECT name FROM call_lists WHERE id=$1`, [listId]); return rows[0] ? String(rows[0].name || "") : ""; }
  catch { return ""; }
}

// リストの中身を、かける人へ配る。
//   均等に配る（人数で割る）／まとめて一人に渡す、の両方ができる。
export async function assignCallTargets(listId, emails = [], { onlyUnassigned = true } = {}) {
  if (!pool || !listId) return { assigned: 0, judgeKept: 0 };
  const who = emails.map((x) => String(x || "").toLowerCase()).filter(Boolean);
  if (!who.length) return { assigned: 0, judgeKept: 0 };
  try {
    // まだ済んでいないものを、順番に並べて取る。
    // Salesforceで「ジャッジ」のリード（stageに「ジャッジ」を含む）は、別担当に配らない（要望：植野）。
    const { rows } = await pool.query(
      `SELECT id FROM call_targets
        WHERE list_id = $1 AND NOT done
          AND COALESCE(stage,'') NOT ILIKE '%ジャッジ%'
          AND NOT ${KC_ARCHIVE_SQL}
          ${onlyUnassigned ? "AND assigned_to IS NULL" : ""}
        ORDER BY sort_order, id`, [listId]);
    const { rows: jr } = await pool.query(
      `SELECT count(*)::int AS n FROM call_targets
        WHERE list_id = $1 AND NOT done AND COALESCE(stage,'') ILIKE '%ジャッジ%'
          ${onlyUnassigned ? "AND assigned_to IS NULL" : ""}`, [listId]);
    let n = 0;
    for (let i = 0; i < rows.length; i++) {
      // 上から順に、かける人を代わりばんこに割り当てる
      await pool.query(`UPDATE call_targets SET assigned_to = $2 WHERE id = $1`,
        [rows[i].id, who[i % who.length]]);
      n++;
    }
    return { assigned: n, judgeKept: jr[0] ? jr[0].n : 0 };
  } catch (e) { console.error("[db] assignCallTargets", e.message); return { assigned: 0, judgeKept: 0 }; }
}

// リストの中身を、条件に当てはまるものだけ消す。
//   ステージ・最終ステータス・履歴の有無で選べる。
// 選んだ架電先を、別のリストへそのまま移す（コピーではなく移動）。
// 担当（assigned_to）は、移行先リストの持ち主に付け替える。
// リストを移すときに、元のリスト（最初のもの）と移り変わりを残す SQL の部品。toExpr＝移す先のリストIDを表す式（$2 など）
export function trailSql(toExpr) {
  return `origin_list_id = COALESCE(call_targets.origin_list_id, call_targets.list_id),
    origin_list_name = COALESCE(call_targets.origin_list_name, (SELECT name FROM call_lists WHERE id = call_targets.list_id)),
    list_trail = COALESCE(call_targets.list_trail, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('from', (SELECT name FROM call_lists WHERE id = call_targets.list_id), 'to', (SELECT name FROM call_lists WHERE id = (${toExpr})::int), 'at', now()))`;
}
// keepStage=true のときは、復活のリストへ移してもステージを変えない（もともと復活のリストにあるリードを、人だけ替えて配り直すとき）
export async function moveCallTargets(ids = [], toListId, { keepStage = false } = {}) {
  if (!pool || !toListId) return { moved: 0 };
  const idList = [...new Set((ids || []).map((x) => parseInt(x, 10)).filter(Boolean))];
  if (!idList.length) return { moved: 0 };
  try {
    const { rows: lr } = await pool.query(`SELECT owner, kind, name FROM call_lists WHERE id = $1`, [toListId]);
    if (!lr[0]) return { moved: 0, error: "移行先のリストが見つかりません" };
    const owner = String(lr[0].owner || "").toLowerCase() || null;
    // 復活のリストへ移したときは、ステージを全部 NEW にする（2026-10-18 田中さん）
    const toRevival = !keepStage && (lr[0].kind === "recycle_revival" || /【\s*復活\s*】/.test(String(lr[0].name || "")));
    const { rowCount } = await pool.query(
      `UPDATE call_targets SET ${trailSql("$2")}, list_id = $2, assigned_to = $3${toRevival ? ", stage = 'NEW', done = false" : ""} WHERE id = ANY($1::int[]) AND list_id <> $2`,
      [idList, toListId, owner]);
    return { moved: rowCount || 0 };
  } catch (e) { console.error("[db] moveCallTargets", e.message); return { moved: 0, error: e.message }; }
}

// 指定リスト内の重複リードを削除する。同一キー（リードID、無ければ 会社＋担当＋電話）でまとめ、
// 履歴（call_logs）が最も多いものを1件だけ残して、他を削除（call_logs は ON DELETE CASCADE で一緒に消える）。
// 同じ会社の重複リードを1つにまとめる（2026-12-14 田中さん「重複を一つの履歴にまとめてほしい。最終架電日が直近の企業に」）
//   残すのは最後にかけた日がいちばん新しいリード。ほかのリードの架電の記録（履歴）は残すリードへ付け替えてから、ほかのリードを消す。
//   同じ会社（会社名か電話番号が同じ）とつながらないものは、まとめない（間違えて別の会社の履歴を混ぜないため）。dryRun で中身だけ。
export async function mergeCallTargets(ids, { dryRun = false } = {}) {
  const list = [...new Set((ids || []).map((x) => parseInt(x, 10)).filter(Number.isFinite))];
  if (!pool || list.length < 2) throw new Error("まとめるリードを2件以上選んでください");
  const { rows } = await pool.query(
    `SELECT t.id, t.company, t.phone, t.lead_id, t.list_id, l.name AS list_name,
            (SELECT max(cl.at) FROM call_logs cl WHERE cl.target_id = t.id) AS last_at,
            (SELECT count(*) FROM call_logs cl WHERE cl.target_id = t.id)::int AS logs
       FROM call_targets t LEFT JOIN call_lists l ON l.id = t.list_id WHERE t.id = ANY($1::int[])`, [list]);
  if (rows.length < 2) throw new Error("リードが見つかりません");
  const co = (r) => normCompanyKey(r.company || ""), tel = (r) => dedupeTel(r.phone);
  const first = rows[0];
  for (const r of rows.slice(1)) {
    const same = (co(r) && co(r) === co(first)) || (tel(r) && tel(r) === tel(first));
    if (!same) throw new Error(`同じ会社ではないのでまとめません：${first.company} と ${r.company}`);
  }
  const t = (r) => (r.last_at ? new Date(r.last_at).getTime() : 0);
  const sorted = [...rows].sort((a, b) => (t(b) - t(a)) || (b.logs - a.logs) || (a.id - b.id));
  const keep = sorted[0], losers = sorted.slice(1);
  const out = { keep: { id: keep.id, list: keep.list_name, last_at: keep.last_at }, merged: losers.map((r) => ({ id: r.id, list: r.list_name, logs: r.logs })), logs: losers.reduce((n, r) => n + r.logs, 0) };
  if (dryRun) return out;
  const lids = losers.map((r) => r.id);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`UPDATE call_logs SET target_id = $1 WHERE target_id = ANY($2::int[])`, [keep.id, lids]);
    await c.query(`UPDATE zoom_rec_summaries SET target_id = $1 WHERE target_id = ANY($2::int[])`, [keep.id, lids]).catch(() => {});
    await c.query(`UPDATE smart_links SET origin_target_id = $1 WHERE origin_target_id = ANY($2::int[])`, [keep.id, lids]).catch(() => {});
    await c.query(`UPDATE mailmaga_sends SET target_id = $1 WHERE target_id = ANY($2::int[])`, [keep.id, lids]).catch(() => {});
    //   今日の箱：残すリードがもう入っている日の分は消し、そうでない日は付け替える
    await c.query(`DELETE FROM call_boxes b WHERE b.target_id = ANY($2::int[]) AND EXISTS (SELECT 1 FROM call_boxes k WHERE k.day = b.day AND k.target_id = $1)`, [keep.id, lids]).catch(() => {});
    await c.query(`UPDATE call_boxes SET target_id = $1 WHERE target_id = ANY($2::int[])`, [keep.id, lids]).catch(() => {});
    //   残すリードに SF のリードが無ければ、まとめた方のものを引き継ぐ
    const lead = losers.map((r) => r.lead_id).find(Boolean);
    if (!keep.lead_id && lead) await c.query(`UPDATE call_targets SET lead_id = $2 WHERE id = $1`, [keep.id, lead]);
    await c.query(`DELETE FROM call_targets WHERE id = ANY($1::int[])`, [lids]);
    await c.query("COMMIT");
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; }
  finally { c.release(); }
  return out;
}

export async function dedupeTargetsInLists(listIds) {
  if (!pool || !Array.isArray(listIds) || !listIds.length) return 0;
  const ids = [...new Set(listIds.map((x) => parseInt(x, 10)).filter(Number.isFinite))];
  if (!ids.length) return 0;
  const norm = (s) => String(s || "").replace(/[\s　]/g, "").replace(/(株式会社|（株）|\(株\)|㈱|有限会社|合同会社|一般社団法人|社会福祉法人|学校法人)/g, "").toLowerCase();
  try {
    const { rows } = await pool.query(
      `SELECT t.id, t.lead_id, t.company, t.person, t.phone,
              (SELECT count(*) FROM call_logs cl WHERE cl.target_id = t.id)::int AS logs
         FROM call_targets t WHERE t.list_id = ANY($1::int[])`, [ids]);
    // 2026-11-04：電話番号が同じものも重複とみなす（リードID・電話番号・会社＋担当 のどれかでつながれば1つのまとまり）
    const parent = new Map(rows.map((r) => [r.id, r.id]));
    const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    const unite = (a2, b2) => { const ra = find(a2), rb = find(b2); if (ra !== rb) parent.set(rb, ra); };
    const firstOf = new Map();
    for (const r of rows) {
      const keys = [];
      const lid = String(r.lead_id || "").trim(); if (lid) keys.push("lead:" + lid);
      const t = dedupeTel(r.phone); if (t) keys.push("tel:" + t);
      const cp = norm(r.company) + "|" + String(r.person || "").replace(/[\s　]/g, ""); if (norm(r.company)) keys.push("cp:" + cp);
      for (const k of keys) { if (firstOf.has(k)) unite(firstOf.get(k), r.id); else firstOf.set(k, r.id); }
    }
    const groups = new Map();
    for (const r of rows) { const g = find(r.id); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(r); }
    const losers = [];
    for (const arr of groups.values()) {
      if (arr.length < 2) continue;
      arr.sort((a, b) => (Number(b.logs || 0) - Number(a.logs || 0)) || (Number(a.id) - Number(b.id)));   // 履歴多→古い を残す
      for (let i = 1; i < arr.length; i++) losers.push(arr[i].id);
    }
    if (!losers.length) return 0;
    const r = await pool.query(`DELETE FROM call_targets WHERE id = ANY($1::int[])`, [losers]);
    return r.rowCount || 0;
  } catch (e) { console.error("[db] dedupeTargetsInLists", e.message); return 0; }
}

// 選んだリストから、ほかのリストにもある会社（会社名が同じ、または電話番号が同じ）を省く。
// scope=past：過去リスト（失注）のソース同士で比べる／all：すべての開いているリストと比べる。
// 選んだリストの方にだけ架電の記録があって、ほかのリストの方には無いものは残す（記録を消さないため）。dryRun で件数と例だけ。
export async function dedupeAgainstOtherLists(listIds, { scope = "past", dryRun = false } = {}) {
  if (!pool || !Array.isArray(listIds) || !listIds.length) return { removed: 0, examples: [] };
  const ids = [...new Set(listIds.map((x) => parseInt(x, 10)).filter(Number.isFinite))];
  const pastSrc = LEAD_FRAMES.past.sources;
  const tel = (v) => dedupeTel(v);
  const { rows: mine } = await pool.query(
    `SELECT t.id, t.company, t.phone, t.list_id, (SELECT count(*) FROM call_logs cl WHERE cl.target_id = t.id)::int AS logs
       FROM call_targets t WHERE t.list_id = ANY($1::int[])`, [ids]);
  const otherWhere = scope === "all" ? "" : "AND t.source = ANY($2)";
  const { rows: others } = await pool.query(
    `SELECT t.id, t.company, t.phone, l.name AS list_name, (SELECT count(*) FROM call_logs cl WHERE cl.target_id = t.id)::int AS logs
       FROM call_targets t JOIN call_lists l ON l.id = t.list_id
      WHERE NOT (t.list_id = ANY($1::int[])) AND NOT COALESCE(l.closed,false) ${otherWhere}`, scope === "all" ? [ids] : [ids, pastSrc]);
  const byCo = new Map(), byTel = new Map();
  for (const o of others) {
    const k = normCompanyKey(o.company || ""); if (k && k.length >= 2) { if (!byCo.has(k)) byCo.set(k, []); byCo.get(k).push(o); }
    const t = tel(o.phone); if (t) { if (!byTel.has(t)) byTel.set(t, []); byTel.get(t).push(o); }
  }
  // 選んだリストの中での重複も、ほかと同じく1件だけ残す（記録の多い方）
  const seen = new Map();
  const losers = [], examples = [];
  const sorted = [...mine].sort((a, b) => (b.logs - a.logs) || (a.id - b.id));
  for (const r of sorted) {
    const k = normCompanyKey(r.company || ""), t = tel(r.phone);
    const hits = [...((k && byCo.get(k)) || []), ...((t && byTel.get(t)) || [])];
    const inSame = (k && seen.get("c:" + k)) || (t && seen.get("t:" + t));
    if (hits.length) {
      if (r.logs > 0 && !hits.some((h) => h.logs > 0)) { if (k) seen.set("c:" + k, true); if (t) seen.set("t:" + t, true); continue; }   // こちらにだけ記録がある
      losers.push(r.id);
      if (examples.length < 20) examples.push({ 会社: r.company || "", 重複先: [...new Set(hits.map((h) => h.list_name))].slice(0, 3).join("、") });
      continue;
    }
    if (inSame) { losers.push(r.id); if (examples.length < 20) examples.push({ 会社: r.company || "", 重複先: "このリストの中" }); continue; }
    if (k) seen.set("c:" + k, true); if (t) seen.set("t:" + t, true);
  }
  if (dryRun || !losers.length) return { removed: 0, count: losers.length, examples };
  const del = await pool.query(`DELETE FROM call_targets WHERE id = ANY($1::int[])`, [losers]);
  return { removed: del.rowCount || 0, count: losers.length, examples };
}

export async function deleteCallTargets(listId, { stages = [], statuses = [], hist = "" } = {}) {
  if (!pool || !listId) return 0;
  try {
    const p = [listId];
    const w = ["list_id = $1"];
    if (stages.length) { p.push(stages); w.push(`COALESCE(stage,'') = ANY($${p.length}::text[])`); }
    if (statuses.length) { p.push(statuses); w.push(`COALESCE(status,'') = ANY($${p.length}::text[])`); }
    if (hist === "none") w.push(`NOT EXISTS (SELECT 1 FROM call_logs l WHERE l.target_id = call_targets.id)`);
    if (hist === "some") w.push(`EXISTS (SELECT 1 FROM call_logs l WHERE l.target_id = call_targets.id)`);
    const { rowCount } = await pool.query(
      `DELETE FROM call_targets WHERE ${w.join(" AND ")}`, p);
    return rowCount || 0;
  } catch (e) { console.error("[db] deleteCallTargets", e.message); return 0; }
}

// 消す前に、何件消えるかを数える
export async function countCallTargets(listId, { stages = [], statuses = [], hist = "" } = {}) {
  if (!pool || !listId) return 0;
  try {
    const p = [listId];
    const w = ["list_id = $1"];
    if (stages.length) { p.push(stages); w.push(`COALESCE(stage,'') = ANY($${p.length}::text[])`); }
    if (statuses.length) { p.push(statuses); w.push(`COALESCE(status,'') = ANY($${p.length}::text[])`); }
    if (hist === "none") w.push(`NOT EXISTS (SELECT 1 FROM call_logs l WHERE l.target_id = call_targets.id)`);
    if (hist === "some") w.push(`EXISTS (SELECT 1 FROM call_logs l WHERE l.target_id = call_targets.id)`);
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM call_targets WHERE ${w.join(" AND ")}`, p);
    return rows[0] ? rows[0].n : 0;
  } catch { return 0; }
}

// リストそのものを消す（中身もまとめて消える）
export async function deleteCallList(listId) {
  if (!pool || !listId) return false;
  try {
    await pool.query(`DELETE FROM call_lists WHERE id = $1`, [listId]);
    return true;
  } catch (e) { console.error("[db] deleteCallList", e.message); return false; }
}

// 名前の一部＋直近の作成時刻で、リストを探す（一括削除の下調べ用）
export async function findListsByNameSince(nameLike, sinceMinutes = 180) {
  if (!pool || !nameLike) return [];
  try {
    const { rows } = await pool.query(
      `SELECT l.id, l.name, l.owner, l.created_at,
              (SELECT count(*) FROM call_targets t WHERE t.list_id = l.id) AS 件数
         FROM call_lists l
        WHERE l.name ILIKE '%' || $1 || '%'
          AND l.created_at > now() - ($2 || ' minutes')::interval
        ORDER BY l.created_at DESC`,
      [nameLike, String(Math.max(1, parseInt(sinceMinutes, 10) || 180))]);
    return rows;
  } catch (e) { console.error("[db] findListsByNameSince", e.message); return []; }
}

// 同じ名前・持ち主で、直近に作ったリストを返す（かたまり取り込みでの重複作成を防ぐ）
export async function findRecentListByNameOwner(name, owner, sinceMinutes = 120) {
  if (!pool || !name) return null;
  try {
    const { rows } = await pool.query(
      `SELECT * FROM call_lists
        WHERE name = $1 AND lower(coalesce(owner,'')) = lower($2)
          AND created_at > now() - ($3 || ' minutes')::interval
        ORDER BY created_at DESC LIMIT 1`,
      [name, String(owner || ""), String(Math.max(1, parseInt(sinceMinutes, 10) || 120))]);
    return rows[0] || null;
  } catch (e) { console.error("[db] findRecentListByNameOwner", e.message); return null; }
}

// リストの名前を変える
export async function renameCallList(listId, name) {
  if (!pool || !listId) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE call_lists SET name = $2 WHERE id = $1 RETURNING *`,
      [listId, String(name || "").slice(0, 120)]);
    return rows[0] || null;
  } catch (e) { console.error("[db] renameCallList", e.message); return null; }
}

// リストの中身にある、ステージと最終ステータスの種類を数える
export async function callListFacets(listId) {
  if (!pool || !listId) return { stages: [], statuses: [] };
  try {
    const a = await pool.query(
      `SELECT COALESCE(stage,'') AS v, count(*)::int AS n FROM call_targets
        WHERE list_id = $1 GROUP BY 1 ORDER BY 1`, [listId]);
    const b = await pool.query(
      `SELECT COALESCE(status,'') AS v, count(*)::int AS n FROM call_targets
        WHERE list_id = $1 GROUP BY 1 ORDER BY 1`, [listId]);
    return { stages: a.rows, statuses: b.rows };
  } catch { return { stages: [], statuses: [] }; }
}

// 誰に何件配ったか
export async function callAssignCounts(listId) {
  if (!pool || !listId) return [];
  try {
    const { rows } = await pool.query(
      `SELECT COALESCE(assigned_to, '') AS 誰,
              count(*)::int AS 全部,
              count(*) FILTER (WHERE done)::int AS 済み
         FROM call_targets WHERE list_id = $1
        GROUP BY 1 ORDER BY 1`, [listId]);
    return rows;
  } catch { return []; }
}

// 配ったものを全部戻す
export async function clearCallAssign(listId) {
  if (!pool || !listId) return 0;
  try {
    const { rowCount } = await pool.query(
      `UPDATE call_targets SET assigned_to = NULL WHERE list_id = $1 AND NOT done`, [listId]);
    return rowCount || 0;
  } catch { return 0; }
}

// リストの中身を、表として全部返す（SFのリードレポートのような見た目にする）
export async function listCallTargets(listId, { q = "", limit = 500, assignedTo = "" } = {}) {
  if (!pool || !listId) return [];
  try {
    const p = [listId];
    let where = `t.list_id = $1`;
    if (q) {
      const nq = normCallQuery(q);
      if (nq) { p.push(`%${nq}%`); where += ` AND ${callQueryWhere(p.length)}`; }
    }
    // 担当で絞る場合：その人に割り振られたぶん＋まだ誰にも割り振られていないぶん（担当が付いた
    // 他の人のぶんは出さない）。これで、割り振り済みのリストで全件が出てしまうのを防ぐ。
    const who = String(assignedTo || "").trim().toLowerCase();
    if (who) {
      p.push(who);
      where += ` AND (lower(coalesce(t.assigned_to,'')) = $${p.length} OR coalesce(t.assigned_to,'') = '')`;
    }
    p.push(Math.max(1, Math.min(20000, limit)));
    const { rows } = await pool.query(
      `SELECT t.*,
              (SELECT count(*) FROM call_logs l WHERE l.target_id = t.id) AS 履歴数,
              -- Salesforceへまだ送れていないもの（履歴に出すぶん）
              (SELECT count(*) FROM call_logs l
                WHERE l.target_id = t.id AND l.sf_task_id IS NULL) AS 未送信数,
              (SELECT l.result FROM call_logs l WHERE l.target_id = t.id
                ORDER BY l.at DESC LIMIT 1) AS 最終結果,
              (SELECT l.at FROM call_logs l WHERE l.target_id = t.id
                ORDER BY l.at DESC LIMIT 1) AS 最終日時,
              (SELECT l.memo FROM call_logs l WHERE l.target_id = t.id AND coalesce(btrim(l.memo),'') <> ''
                ORDER BY l.at DESC LIMIT 1) AS 最終メモ
         FROM call_targets t
        WHERE ${where}
        ORDER BY t.done, t.sort_order, t.id
        LIMIT $${p.length}`, p);
    return rows;
  } catch (e) { console.error("[db] listCallTargets", e.message); return []; }
}

// 全メンバー横断で架電先を検索する（田中だけが使う。検索語が無いときは何も返さない）。
export async function searchAllLeadsGlobal({ q = "", limit = 2000 } = {}) {
  if (!pool) return [];
  const term = String(q || "").trim();
  if (!term) return [];
  try {
    if (!normCallQuery(term)) return [];
    const p = [`%${normCallQuery(term)}%`];
    const { rows } = await pool.query(
      `SELECT t.*,
              (SELECT count(*) FROM call_logs cl WHERE cl.target_id = t.id) AS 履歴数,
              (SELECT count(*) FROM call_logs cl WHERE cl.target_id = t.id AND cl.sf_task_id IS NULL) AS 未送信数,
              (SELECT cl.result FROM call_logs cl WHERE cl.target_id = t.id ORDER BY cl.at DESC LIMIT 1) AS 最終結果,
              (SELECT cl.at FROM call_logs cl WHERE cl.target_id = t.id ORDER BY cl.at DESC LIMIT 1) AS 最終日時,
              (SELECT cl.memo FROM call_logs cl WHERE cl.target_id = t.id AND coalesce(btrim(cl.memo),'') <> '' ORDER BY cl.at DESC LIMIT 1) AS 最終メモ,
              l.owner AS リスト所有者, l.name AS リスト名
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE NOT l.closed AND NOT COALESCE(l.hidden, false)
          AND ${callQueryWhere(1)}
        ORDER BY t.done, t.id
        LIMIT 5000`, p);
    const seen = new Set(); const out = [];
    const norm = (s) => String(s || "").replace(/[\s　]/g, "").replace(/(株式会社|（株）|\(株\)|㈱|有限会社|合同会社|一般社団法人|社会福祉法人|学校法人)/g, "").toLowerCase();
    for (const r of rows) {
      const keys = []; const lid = String(r.lead_id || "").trim(); if (lid) keys.push("lead:" + lid);
      const tel = String(r.phone || "").replace(/[^\d]/g, ""); const co = norm(r.company);
      if (tel.length >= 9 && co) keys.push("cp:" + co + "|" + tel);
      if (keys.length && keys.some((k) => seen.has(k))) continue;
      for (const k of keys) seen.add(k);
      out.push(r);
      if (out.length >= Math.max(1, Math.min(20000, limit))) break;
    }
    return out;
  } catch (e) { console.error("[db] searchAllLeadsGlobal", e.message); return []; }
}

// 「全てのリード」用：そのメンバーが持ち主（作成者）の全リストの架電先を、まとめて返す。
// 重複（同じ会社＋電話／同じリード）は1件にまとめる。実体のリストではなく、横断表示用。
export async function listAllLeadsForMember(member, { q = "", limit = 2000 } = {}) {
  if (!pool || !member) return [];
  try {
    const p = [String(member).toLowerCase()];
    // そのメンバーが「持ち主のリスト」＋「自分に配られた（担当の）架電先」を対象にする。
    // これで、リストを所有していない人（配られただけの人）でもまとまって出る。
    // ☆全てのリード＝自分が持ち主のリスト。例外は、ナーチャリングで担当を自分へ移されたリードだけ。
    // 2026-10-05〜：担当（空ならリストの持ち主）がこの人のリードを全部。付け替え（担当だけ変えて、リストは移さない）にも対応する。
    //   自分のリストでも、ほかの人の担当にしたものは出さない。自分で非表示にしたリストは出さない。
    let where = `NOT l.closed AND NOT (lower(COALESCE(l.owner,'')) = $1 AND COALESCE(l.hidden, false))
      AND lower(COALESCE(NULLIF(btrim(t.assigned_to),''), l.owner, '')) = $1`;
    if (q) {
      const nq = normCallQuery(q);
      if (nq) { p.push(`%${nq}%`); where += ` AND ${callQueryWhere(p.length)}`; }
    }
    const { rows } = await pool.query(
      `SELECT t.*,
              l.owner AS _list_owner, l.group_id AS _list_group_id, l.name AS _list_name,
              (SELECT g.name FROM call_list_groups g WHERE g.id = l.group_id) AS _list_group_name,
              (SELECT count(*) FROM call_logs cl WHERE cl.target_id = t.id) AS 履歴数,
              (SELECT count(*) FROM call_logs cl WHERE cl.target_id = t.id AND cl.sf_task_id IS NULL) AS 未送信数,
              (SELECT cl.result FROM call_logs cl WHERE cl.target_id = t.id ORDER BY cl.at DESC LIMIT 1) AS 最終結果,
              (SELECT cl.at FROM call_logs cl WHERE cl.target_id = t.id ORDER BY cl.at DESC LIMIT 1) AS 最終日時,
              (SELECT cl.memo FROM call_logs cl WHERE cl.target_id = t.id AND coalesce(btrim(cl.memo),'') <> '' ORDER BY cl.at DESC LIMIT 1) AS 最終メモ
         FROM call_targets t
         JOIN call_lists l ON l.id = t.list_id
        WHERE ${where}
        ORDER BY t.done, t.next_call_at NULLS LAST, t.id
        LIMIT 5000`, p);
    // 重複をまとめる（本当に同じ架電先だけ）。
    //   ・同じリード（lead_id）
    //   ・または 会社＋電話 が一致
    // 会社名だけの一致では潰さない（同じ会社の別担当・別番号は別件として残す）。
    const seen = new Set();
    const out = [];
    const norm = (s) => String(s || "").replace(/[\s　]/g, "")
      .replace(/(株式会社|（株）|\(株\)|㈱|有限会社|合同会社|一般社団法人|社会福祉法人|学校法人)/g, "").toLowerCase();
    for (const r of rows) {
      const keys = [];
      const lid = String(r.lead_id || "").trim();
      if (lid) keys.push("lead:" + lid);
      const tel = String(r.phone || "").replace(/[^\d]/g, "");
      const co = norm(r.company);
      if (tel.length >= 9 && co) keys.push("cp:" + co + "|" + tel);
      // カギが1つも無い（リードも電話も無い）ものは、潰さずそのまま残す
      if (keys.length && keys.some((k) => seen.has(k))) continue;
      for (const k of keys) seen.add(k);
      out.push(r);
      if (out.length >= Math.max(1, Math.min(2000, limit))) break;
    }
    return out;
  } catch (e) { console.error("[db] listAllLeadsForMember", e.message); return []; }
}

// 1件ぶんの情報（記録のモーダルで使う）
export async function getCallTarget(id) {
  if (!pool || !id) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM call_targets WHERE id = $1`, [id]);
    return rows[0] || null;
  } catch { return null; }
}

// SFにまだ結びついていない（lead_id が無い）架電先を、少しずつ取り出す
export async function listTargetsNeedingSf(listId, { limit = 20, exclude = [] } = {}) {
  if (!pool || !listId) return [];
  try {
    // exclude：同じ実行で一度失敗した架電先（毎回先頭で試し直して、同じ失敗を数え続けないように）
    const ex = (Array.isArray(exclude) ? exclude : []).map((x) => parseInt(x, 10)).filter(Number.isFinite);
    const { rows } = await pool.query(
      `SELECT id, company, person, phone, email, status, stage
         FROM call_targets
        WHERE list_id = $1 AND (lead_id IS NULL OR lead_id = '') AND NOT (id = ANY($3::int[]))
        ORDER BY id LIMIT $2`,
      [listId, Math.max(1, parseInt(limit, 10) || 20), ex]);
    return rows;
  } catch (e) { console.error("[db] listTargetsNeedingSf", e.message); return []; }
}
export async function countTargetsNeedingSf(listId) {
  if (!pool || !listId) return 0;
  try {
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM call_targets WHERE list_id = $1 AND (lead_id IS NULL OR lead_id = '')`, [listId]);
    return rows[0] ? rows[0].n : 0;
  } catch { return 0; }
}
export async function setCallTargetLead(id, leadId, { ownerName, assignedTo } = {}) {
  if (!pool || !id) return null;
  try {
    const sets = ["lead_id = $2"]; const vals = [id, leadId || null];
    if (ownerName !== undefined) { vals.push(ownerName || ""); sets.push(`owner_name = $${vals.length}`); }
    if (assignedTo !== undefined) { vals.push(assignedTo || null); sets.push(`assigned_to = $${vals.length}`); }
    const { rows } = await pool.query(
      `UPDATE call_targets SET ${sets.join(", ")} WHERE id = $1 RETURNING id`, vals);
    return rows[0] || null;
  } catch (e) { console.error("[db] setCallTargetLead", e.message); return null; }
}

// ステージ・最終ステータスを書き換える
export async function setCallTargetStatus(id, { stage, status } = {}) {
  if (!pool || !id) return null;
  const sets = [], vals = [id];
  if (stage !== undefined) { vals.push(String(stage || "").slice(0, 60)); sets.push(`stage = $${vals.length}`); }
  if (status !== undefined) { vals.push(String(status || "").slice(0, 120)); sets.push(`status = $${vals.length}`); }
  if (!sets.length) return null;
  //   ジャッジ・営業フォローにしたら、一度ジャッジにした印を付ける（消さない）
  if (/ジャッジ|営業フォロー/.test(`${stage || ""} ${status || ""}`)) sets.push(`judged_at = COALESCE(judged_at, now())`);
  try {
    const { rows } = await pool.query(
      `UPDATE call_targets SET ${sets.join(", ")} WHERE id = $1 RETURNING *`, vals);
    return rows[0] || null;
  } catch (e) { console.error("[db] setCallTargetStatus", e.message); return null; }
}

// 会社名・担当者名・電話番号・メールアドレスを書き換える（編集モーダル用）
export async function updateCallTargetFields(id, { company, person, kana, phone, email } = {}) {
  if (!pool || !id) return null;
  const sets = [], vals = [id];
  if (company !== undefined) { vals.push(String(company || "").slice(0, 200)); sets.push(`company = $${vals.length}`); }
  if (person  !== undefined) { vals.push(String(person  || "").slice(0, 120)); sets.push(`person = $${vals.length}`); }
  if (kana    !== undefined) { vals.push(String(kana    || "").slice(0, 120)); sets.push(`person_kana = $${vals.length}`); }
  if (phone   !== undefined) { vals.push(String(phone   || "").slice(0, 60));  sets.push(`phone = $${vals.length}`); }
  if (email   !== undefined) { vals.push(String(email   || "").slice(0, 200)); sets.push(`email = $${vals.length}`); }
  if (!sets.length) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE call_targets SET ${sets.join(", ")} WHERE id = $1 RETURNING *`, vals);
    return rows[0] || null;
  } catch (e) { console.error("[db] updateCallTargetFields", e.message); return null; }
}

// 架電したあと、リードの状態を書き戻す
export async function setTargetStatus(targetId, status) {
  if (!pool || !targetId) return null;
  try {
    await pool.query(`UPDATE call_targets SET status = $2 WHERE id = $1`,
      [targetId, String(status || "").slice(0, 80)]);
    return true;
  } catch { return null; }
}

// 次にかける1件を出す（自分に割り当てられたもの／割り当てなしも拾う）
export async function nextCallTarget(listId, caller) {
  if (!pool || !listId) return null;
  try {
    const { rows } = await pool.query(
      `SELECT * FROM call_targets
        WHERE list_id = $1 AND NOT done
          AND (assigned_to IS NULL OR assigned_to = $2)
        ORDER BY sort_order, id LIMIT 1`,
      [listId, String(caller || "").toLowerCase()]);
    return rows[0] || null;
  } catch (e) { console.error("[db] nextCallTarget", e.message); return null; }
}

// その相手に、これまで何をしたか
export async function callHistory(targetId, leadId, limit = 5) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT id, result, memo, caller, at, sf_task_id, zoom_rec_id FROM call_logs
        WHERE target_id = $1 OR ($2 <> '' AND lead_id = $2)
        ORDER BY at DESC LIMIT $3`,
      [targetId || 0, String(leadId || ""), limit]);
    return rows;
  } catch { return []; }
}

// 架電の結果を残す
export async function recordCall({ targetId, leadId, company, result, memo, caller }) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO call_logs (target_id, lead_id, company, result, memo, caller, stage_before)
       VALUES ($1,$2,$3,$4,$5,$6, (SELECT COALESCE(stage,'') FROM call_targets WHERE id = $1)) RETURNING *`,
      [targetId || null, leadId || null, company || "", result,
       String(memo || "").slice(0, 1000), caller || null]);
    // 記録しても「済み」にしない。
    // 同じリストを何度も使い回すので、相手が消えたり並び順が変わったりしないようにする。
    return rows[0] || null;
  } catch (e) { console.error("[db] recordCall", e.message); return null; }
}

// 記録した架電ログに、再架電スケジューラ用の情報を後追記する（挙動は変えず、データを残すだけ）。
export async function updateCallLogRecall(logId, { recallAt, recallReason, rejectTag, timeBucket } = {}) {
  if (!pool || !logId) return;
  const sets = [], vals = []; let i = 1;
  if (recallAt !== undefined) { sets.push(`recall_at = $${i++}`); vals.push(recallAt || null); }
  if (recallReason !== undefined) { sets.push(`recall_reason = $${i++}`); vals.push(recallReason ? String(recallReason).slice(0, 200) : null); }
  if (rejectTag !== undefined) { sets.push(`reject_tag = $${i++}`); vals.push(rejectTag || null); }
  if (timeBucket !== undefined) { sets.push(`time_bucket = $${i++}`); vals.push(timeBucket || null); }
  if (!sets.length) return;
  vals.push(logId);
  try { await pool.query(`UPDATE call_logs SET ${sets.join(", ")} WHERE id = $${i}`, vals); }
  catch (e) { console.error("[db] updateCallLogRecall", e.message); }
}

// リスト内で、1つの lead_id が「異なる会社名」の複数ターゲットに付いているものを探す。
// これは誤った紐づけ（会社名検索が外れて最新リードが全件に付いた等）の目印。
// 同じ会社の別担当が同じリードを共有するのは正常なので、会社名が2種類以上のものだけ返す。
export async function leadDupInList(listId) {
  if (!pool || !listId) return [];
  try {
    const { rows } = await pool.query(
      `SELECT lead_id,
              count(*)::int AS targets,
              count(DISTINCT company)::int AS companies,
              (array_agg(DISTINCT company))[1:5] AS sample
         FROM call_targets
        WHERE list_id = $1 AND lead_id IS NOT NULL AND lead_id <> '' AND lead_id <> 'SKIP'
        GROUP BY lead_id
       HAVING count(DISTINCT company) >= 2
        ORDER BY count(*) DESC`,
      [listId]);
    return rows;
  } catch (e) { console.error("[db] leadDupInList", e.message); return []; }
}

// 上の「誤った紐づけ」に該当するターゲットの lead_id を空に戻す（会社名で紐づけ直せるように）。
// 記録済みの call_logs は触らない（過去ログはそのまま、履歴は target_id で残る）。
export async function clearBadLeadsInList(listId) {
  if (!pool || !listId) return { cleared: 0, leads: 0 };
  try {
    const { rows } = await pool.query(
      `WITH bad AS (
         SELECT lead_id FROM call_targets
          WHERE list_id = $1 AND lead_id IS NOT NULL AND lead_id <> '' AND lead_id <> 'SKIP'
          GROUP BY lead_id HAVING count(DISTINCT company) >= 2
       )
       UPDATE call_targets t SET lead_id = NULL
        WHERE t.list_id = $1 AND t.lead_id IN (SELECT lead_id FROM bad)
       RETURNING t.id`,
      [listId]);
    const leads = new Set();
    return { cleared: rows.length, leads: leads.size };
  } catch (e) { console.error("[db] clearBadLeadsInList", e.message); return { cleared: 0, leads: 0 }; }
}

// 1件の架電記録（ログ）を取る
export async function getCallLog(logId) {
  if (!pool || !logId) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM call_logs WHERE id = $1`, [logId]);
    return rows[0] || null;
  } catch { return null; }
}

// 架電記録（ログ）の結果・メモを直す
export async function updateCallLog(logId, { result, memo } = {}) {
  if (!pool || !logId) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE call_logs
          SET result = COALESCE($2, result),
              memo   = COALESCE($3, memo)
        WHERE id = $1 RETURNING *`,
      [logId, result === undefined ? null : String(result),
       memo === undefined ? null : String(memo).slice(0, 1000)]);
    return rows[0] || null;
  } catch (e) { console.error("[db] updateCallLog", e.message); return null; }
}

// Salesforceへ送れた／送れなかったを記録する
export async function markCallSynced(logId, { taskId, error } = {}) {
  if (!pool || !logId) return null;
  try {
    await pool.query(
      `UPDATE call_logs SET sf_task_id = $2, sf_error = $3 WHERE id = $1`,
      [logId, taskId || null, String(error || "").slice(0, 300) || null]);
    return true;
  } catch { return null; }
}

// まだSalesforceへ送れていないぶん
export async function pendingCallLogs(limit = 50) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT * FROM call_logs
        WHERE sf_task_id IS NULL AND lead_id IS NOT NULL
        ORDER BY at LIMIT $1`, [limit]);
    return rows;
  } catch { return []; }
}

// その日の結果を数える
// 架電の数（コール・接触・アポ）には「資料送付」の記録を入れない。資料送付メールを送ったときに自動で残る記録で、電話ではないため（2026-12-04 田中さん「資料送付はコール数に数えない」）
export async function callStats(dateJst, caller = "") {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT caller, result, count(*)::int AS n
         FROM call_logs
        WHERE (at AT TIME ZONE 'Asia/Tokyo')::date = $1::date AND COALESCE(result,'') <> '資料送付'
          AND ($2 = '' OR caller = $2)
        GROUP BY caller, result`,
      [dateJst, String(caller || "").toLowerCase()]);
    return rows;
  } catch { return []; }
}

// 期間（日・週・月）で数える。fromJst〜toJst（両端を含む）。
export async function callStatsRange(fromJst, toJst, caller = "") {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT caller, result, count(*)::int AS n
         FROM call_logs
        WHERE COALESCE(result,'') <> '資料送付' AND (at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date
          AND (at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date
          AND ($3 = '' OR caller = $3)
        GROUP BY caller, result`,
      [fromJst, toJst, String(caller || "").toLowerCase()]);
    return rows;
  } catch { return []; }
}

// ===== Salesforceの更新の記録 =====
export async function recordSfUpdate({ botId, oppId, stage, note, owner }) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO sf_updates (bot_id, opp_id, stage, note, owner)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [botId || null, oppId || null, stage || null, String(note || "").slice(0, 500), owner || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] recordSfUpdate", e.message); return null; }
}

// 指定した商談たちについて、SFを更新済みかどうかを返す
export async function sfUpdatedMap(botIds = []) {
  if (!pool || !botIds.length) return {};
  try {
    const { rows } = await pool.query(
      `SELECT bot_id, max(at) AS at, max(stage) AS stage
         FROM sf_updates WHERE bot_id = ANY($1::text[]) GROUP BY bot_id`,
      [botIds]);
    const out = {};
    for (const r of rows) out[r.bot_id] = { at: r.at, stage: r.stage || "" };
    return out;
  } catch { return {}; }
}

// ===== 週のボード =====
export async function listWeekly(weekStart) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT * FROM weekly_board WHERE week_start = $1::date ORDER BY member_name, member`,
      [weekStart]);
    return rows;
  } catch (e) { console.error("[db] listWeekly", e.message); return []; }
}

export async function saveWeekly({ weekStart, member, memberName, theme, targets, actions, review, items, updatedBy }) {
  if (!pool || !weekStart || !member) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO weekly_board (week_start, member, member_name, theme, targets, actions, review, items, updated_by)
       VALUES ($1::date,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
       ON CONFLICT (week_start, member) DO UPDATE SET
         member_name = COALESCE(EXCLUDED.member_name, weekly_board.member_name),
         theme   = COALESCE(EXCLUDED.theme,   weekly_board.theme),
         targets = COALESCE(EXCLUDED.targets, weekly_board.targets),
         actions = COALESCE(EXCLUDED.actions, weekly_board.actions),
         review  = COALESCE(EXCLUDED.review,  weekly_board.review),
         items   = COALESCE(EXCLUDED.items,   weekly_board.items),
         updated_by = EXCLUDED.updated_by,
         updated_at = now()
       RETURNING *`,
      [weekStart, String(member).toLowerCase(), memberName || null,
       theme ?? null, targets ?? null, actions ?? null, review ?? null,
       items === undefined ? null : JSON.stringify(items || []), updatedBy || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] saveWeekly", e.message); return null; }
}

// 前の週の内容（次の週を書くときの参考に出す）
export async function weeklyFor(weekStart, member) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(
      `SELECT * FROM weekly_board WHERE week_start = $1::date AND member = $2`,
      [weekStart, String(member).toLowerCase()]);
    return rows[0] || null;
  } catch { return null; }
}

// ===== 開発メモ =====
// 同じ内容は1件にまとめ、回数だけ増やす（同じエラーが並ばないように）
export async function addDevNote({ key, kind = "request", title, detail = "", source = "", createdBy = "", page = "" }) {
  if (!pool || !title) return null;
  const k = String(key || `${kind}:${title}`).slice(0, 200);
  try {
    const { rows } = await pool.query(
      `INSERT INTO dev_notes (dedupe_key, kind, title, detail, source, created_by, page)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (dedupe_key) DO UPDATE
         SET hits = dev_notes.hits + 1,
             last_at = now(),
             detail = CASE WHEN dev_notes.detail IS NULL OR dev_notes.detail = ''
                           THEN EXCLUDED.detail ELSE dev_notes.detail END,
             status = CASE WHEN dev_notes.status = 'done' THEN 'new' ELSE dev_notes.status END
       RETURNING *`,
      [k, kind, String(title).slice(0, 300), String(detail || "").slice(0, 4000),
       String(source || "").slice(0, 80), String(createdBy || "").slice(0, 120), String(page || "").slice(0, 200) || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] addDevNote", e.message); return null; }
}

export async function listDevNotes({ status = "", limit = 200 } = {}) {
  if (!pool) return [];
  try {
    const p = [];
    let where = "1=1";
    if (status) { p.push(status); where += ` AND status = $${p.length}`; }
    p.push(Math.max(1, Math.min(500, limit)));
    const { rows } = await pool.query(
      `SELECT * FROM dev_notes WHERE ${where}
        ORDER BY (status='new') DESC, hits DESC, last_at DESC LIMIT $${p.length}`, p);
    return rows;
  } catch (e) { console.error("[db] listDevNotes", e.message); return []; }
}

export async function updateDevNote(id, patch = {}) {
  if (!pool || !id) return null;
  const cols = [], vals = [];
  for (const [k, col] of Object.entries({ status: "status", title: "title", detail: "detail", kind: "kind" })) {
    if (patch[k] !== undefined) { vals.push(patch[k]); cols.push(`${col} = $${vals.length}`); }
  }
  if (!cols.length) return null;
  vals.push(id);
  try {
    const { rows } = await pool.query(
      `UPDATE dev_notes SET ${cols.join(", ")} WHERE id = $${vals.length} RETURNING *`, vals);
    return rows[0] || null;
  } catch (e) { console.error("[db] updateDevNote", e.message); return null; }
}

// 見送る＝一覧から消す。ただし題名は覚えておく（同じ案がまた出ないように）。
export async function dismissDevNote(id) {
  if (!pool || !id) return 0;
  try {
    const { rows } = await pool.query(`SELECT * FROM dev_notes WHERE id = $1`, [id]);
    const r = rows[0];
    if (!r) return 0;
    await pool.query(
      `INSERT INTO dev_dismissed (title, detail, kind, source) VALUES ($1,$2,$3,$4)`,
      [r.title, String(r.detail || "").slice(0, 500), r.kind, r.source]);
    await pool.query(`DELETE FROM dev_notes WHERE id = $1`, [id]);
    // 覚えておくのは新しい500件まで（増え続けないように）
    await pool.query(
      `DELETE FROM dev_dismissed WHERE id NOT IN (
         SELECT id FROM dev_dismissed ORDER BY at DESC LIMIT 500)`);
    return 1;
  } catch (e) { console.error("[db] dismissDevNote", e.message); return 0; }
}

// 見送った案の題名（似ているかを調べるために使う）
export async function listDismissed(limit = 500) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT title, detail FROM dev_dismissed ORDER BY at DESC LIMIT $1`, [limit]);
    return rows;
  } catch { return []; }
}

export async function deleteDevNote(id) {
  if (!pool || !id) return 0;
  try {
    const { rowCount } = await pool.query(`DELETE FROM dev_notes WHERE id = $1`, [id]);
    return rowCount;
  } catch { return 0; }
}

// ===== 会社の調べの控え（2026-12-18 田中さん「一度調べた会社の情報は覚えておいて、同じ会社は調べ直さないようにする」） =====
// SF の立ち上げで会社の情報（公式サイト・所在地・従業員数）を Google 検索つきの AI で調べた答えを、会社ごとに控えておく。
//   立ち上げられないアポは数分ごとにやり直していて、そのたびに同じ会社を調べ直し、1週間で約7,200回・1日約1,000円かかっていた
let _ccP = null;
function ensureCompanyCache() {
  if (!pool) return Promise.resolve();
  if (!_ccP) _ccP = pool.query(`CREATE TABLE IF NOT EXISTS company_lookup_cache (key TEXT NOT NULL, kind TEXT NOT NULL, data JSONB, at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (key, kind))`).catch((e) => { _ccP = null; throw e; });
  return _ccP;
}
// maxDays より新しい控えがあれば { data } を返す（見つからなかった答えも控えるので、data が null のこともある）。無ければ null
export async function companyCacheGet(key, kind, maxDays = 30) {
  if (!pool || !key || !kind) return null;
  try {
    await ensureCompanyCache();
    const { rows } = await pool.query(`SELECT data FROM company_lookup_cache WHERE key = $1 AND kind = $2 AND at > now() - ($3::int * interval '1 day')`, [String(key), String(kind), Math.max(1, Math.round(maxDays))]);
    return rows.length ? { data: rows[0].data } : null;
  } catch (e) { console.warn("[db] companyCacheGet", e.message); return null; }
}
export async function companyCacheSet(key, kind, data) {
  if (!pool || !key || !kind) return;
  try {
    await ensureCompanyCache();
    await pool.query(`INSERT INTO company_lookup_cache (key, kind, data, at) VALUES ($1,$2,$3,now()) ON CONFLICT (key, kind) DO UPDATE SET data = EXCLUDED.data, at = now()`, [String(key), String(kind), data == null ? null : JSON.stringify(data)]);
  } catch (e) { console.warn("[db] companyCacheSet", e.message); }
}

// ===== カレンダーで気づいたこと =====
// 同じ予定で何度も通知しないよう、1回目だけ true を返す
export async function noticeOnce(eventId, kind, title = "") {
  if (!pool || !eventId || !kind) return false;
  try {
    const { rowCount } = await pool.query(
      `INSERT INTO calendar_notice (event_id, kind, title) VALUES ($1,$2,$3)
       ON CONFLICT (event_id, kind) DO NOTHING`,
      [String(eventId), String(kind), String(title || "").slice(0, 200)]);
    return rowCount > 0;
  } catch (e) { console.error("[db] noticeOnce", e.message); return false; }
}

// これから先のアポ（カレンダーと突き合わせて、消えたものを見つけるため）
// これからの商談で、担当の商談予定（kinbotが作った予定）があるもの。担当側で日程を動かしたかを見るのに使う。
export async function upcomingInviteApos(days = 21, limit = 400) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT * FROM smart_links
        WHERE invite_event_id IS NOT NULL AND NOT COALESCE(excluded,false)
          AND start_time >= now() - interval '2 hours' AND start_time < now() + ($1 || ' days')::interval
        ORDER BY start_time LIMIT $2`, [String(days), limit]);
    return rows;
  } catch (e) { console.error("[db] upcomingInviteApos", e.message); return []; }
}
export async function futureApos(fromJst, limit = 500) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT slug, label, setter, setter_email, current_owner, event_id, start_time, business
         FROM smart_links
        WHERE event_id IS NOT NULL
          AND NOT COALESCE(excluded,false)
          AND (start_time AT TIME ZONE 'Asia/Tokyo')::date >= $1::date
        ORDER BY start_time
        LIMIT $2`, [fromJst, limit]);
    return rows;
  } catch (e) { console.error("[db] futureApos", e.message); return []; }
}

// リスケで作り直したアポを、元のアポにつなぐ（resched_of に元の slug）。何度動かしても同じ結果。
// 元のアポ＝「リスケ」で外れたアポ。そのあとに同じ獲得者が同じ会社で取ったアポのうち、いちばん早いものを作り直しとみなす。
function apoCoKeyOfLabel(label) {
  let t = String(label || "").normalize("NFKC").replace(/【[^】]*】/g, "").replace(/^\s*(初回|再商談)\s*/, "");
  t = t.split(/[\/／]/)[0].replace(/[\s　]+[^\s　]*(様|さん)\s*$/, "").replace(/(様|さん)\s*$/, "").trim();
  return normCompanyKey(t);
}
// 新しくできたアポが、リスケで作り直したものかをその場で見る（Chatで新しいアポとして数えないため）。
// 同じ獲得者・同じ会社で、前に取ったアポがあり、それが
//   ・「リスケ」で外れている、または
//   ・まだ外れておらず、商談日がこれから（＝まだ商談していない）
// なら作り直しとみなして resched_of に元の slug を入れる。元の slug を返す（違えば null）。
export async function markReschedIfAny(slug) {
  if (!pool || !slug) return null;
  try {
    const { rows: me } = await pool.query(
      `SELECT slug, label, lower(COALESCE(setter_email,'')) AS em, COALESCE(setter,'') AS setter, resched_of,
              COALESCE(apo_at, created_at) AS taken FROM smart_links WHERE slug = $1`, [slug]);
    const n = me[0];
    if (!n || n.resched_of) return n ? n.resched_of || null : null;
    const k = apoCoKeyOfLabel(n.label); if (!k) return null;
    const { rows } = await pool.query(
      `SELECT slug, label, COALESCE(excluded,false) AS excluded, COALESCE(excluded_reason,'') AS reason, start_time,
              COALESCE(apo_at, created_at) AS taken
         FROM smart_links
        WHERE slug <> $1 AND COALESCE(setter,'') <> ''
          AND (lower(COALESCE(setter_email,'')) = $2 AND $2 <> '' OR ($2 = '' AND setter = $3))
          AND COALESCE(apo_at, created_at) <= $4 AND COALESCE(apo_at, created_at) >= $4::timestamptz - interval '120 days'
          AND resched_of IS DISTINCT FROM $1
          AND NOT EXISTS (SELECT 1 FROM smart_links z WHERE z.resched_of = smart_links.slug)
        ORDER BY COALESCE(apo_at, created_at) DESC`, [slug, n.em, n.setter, n.taken]);
    const now = Date.now();
    const old = rows.find((r) => apoCoKeyOfLabel(r.label) === k &&
      ((r.excluded && r.reason === "リスケ") || (!r.excluded && r.start_time && new Date(r.start_time).getTime() > now)));
    if (!old) return null;
    await pool.query(`UPDATE smart_links SET resched_of = $2 WHERE slug = $1 AND resched_of IS NULL`, [slug, old.slug]);
    console.log(`[apo] リスケの作り直しとみなしました：${n.label}（元：${old.label}）`);
    return old.slug;
  } catch (e) { console.error("[db] markReschedIfAny", e.message); return null; }
}
export async function linkReschedPairs({ days = 150 } = {}) {
  if (!pool) return { linked: 0 };
  try {
    const { rows } = await pool.query(
      `SELECT slug, label, lower(COALESCE(setter_email,'')) AS em, COALESCE(setter,'') AS setter,
              COALESCE(excluded,false) AS excluded, COALESCE(excluded_reason,'') AS reason, resched_of,
              COALESCE(apo_at, created_at) AS taken
         FROM smart_links
        WHERE COALESCE(setter,'') <> '' AND COALESCE(apo_at, created_at) >= now() - ($1 || ' days')::interval
        ORDER BY COALESCE(apo_at, created_at) ASC`, [String(days)]);
    const who = (r) => r.em || "name:" + String(r.setter).replace(/[\s　]/g, "");
    const used = new Set(rows.filter((r) => r.resched_of).map((r) => r.resched_of));   // もうつないである元
    const taken = new Set(rows.filter((r) => r.resched_of).map((r) => r.slug));        // もう作り直しとして使われたもの
    let linked = 0;
    for (const o of rows) {
      if (!o.excluded || o.reason !== "リスケ" || used.has(o.slug)) continue;
      const k = apoCoKeyOfLabel(o.label); if (!k) continue;
      const n = rows.find((r) => r.slug !== o.slug && !taken.has(r.slug) && !r.resched_of && who(r) === who(o)
        && new Date(r.taken) > new Date(o.taken) && new Date(r.taken) - new Date(o.taken) < 120 * 86400000
        && apoCoKeyOfLabel(r.label) === k);
      if (!n) continue;
      await pool.query(`UPDATE smart_links SET resched_of = $2 WHERE slug = $1 AND resched_of IS NULL`, [n.slug, o.slug]);
      n.resched_of = o.slug; taken.add(n.slug); used.add(o.slug); linked++;
      console.log(`[apo] リスケの作り直しとしてつなぎました：${n.label}（元：${o.label}）`);
    }
    return { linked };
  } catch (e) { console.error("[db] linkReschedPairs", e.message); return { linked: 0, error: e.message }; }
}
// アポを数から外す（テスト・リスケ・キャンセル・カレンダーから消えたとき）
export async function excludeApo(slug, reason = "") {
  if (!pool || !slug) return null;
  try {
    // なぜ外れたのかを後から追えるよう、理由も残す
    await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS excluded_reason TEXT;`).catch(() => {});
    const { rows } = await pool.query(
      `UPDATE smart_links SET excluded = true, excluded_reason = $2, updated_at = now()
        WHERE slug = $1 RETURNING slug, label, setter, current_owner, start_time`, [slug, String(reason || "")]);
    if (rows[0]) console.log(`[apo] 数から外しました ${rows[0].label || slug}（${reason}）`);
    return rows[0] || null;
  } catch (e) { console.error("[db] excludeApo", e.message); return null; }
}

// 2026-10-02 に【キックオフ】の予定がアポとして取り込まれてしまった分を、数から外す（何度動かしても同じ結果）。
// 【初回】【新】【ヒ】の印が付いていない、キックオフだけの予定が対象。カレンダーの予定は消さない（相手に取り消しが届くため）。
export async function excludeKickoffApos() {
  if (!pool) return [];
  try {
    await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS excluded_reason TEXT;`).catch(() => {});
    const { rows } = await pool.query(
      `UPDATE smart_links SET excluded = true, excluded_reason = 'キックオフ（初回アポではない）', updated_at = now()
        WHERE label ILIKE '%キックオフ%'
          AND label !~ '【[^】]*(初回|新|ヒ)[^】]*】'
          AND NOT COALESCE(excluded, false)
          AND NOT COALESCE(force_count, false)
          AND created_at >= '2026-10-01T15:00:00Z'
        RETURNING slug, label, setter, current_owner, invite_event_id, invite_event_owner, start_time`);
    for (const r of rows) console.log(`[apo] キックオフを数から外しました ${r.label}`);
    return rows;
  } catch (e) { console.error("[db] excludeKickoffApos", e.message); return []; }
}
// 手で「アポとして数える」アポにする（キックオフでも数える例外）。外していたら戻し、
// 今日の割り振り記録が無ければ1件足して、アポ通知の数（本日・今週・今月）にも入るようにする。何度動かしても同じ結果。
export async function forceCountApoByLabel(text, reason = "手で数える") {
  if (!pool || !text) return null;
  try {
    await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS force_count BOOLEAN DEFAULT false;`).catch(() => {});
    const { rows } = await pool.query(
      `SELECT slug, label, current_owner, excluded, force_count FROM smart_links
        WHERE label ILIKE $1 ORDER BY created_at DESC LIMIT 1`, [`%${String(text).replace(/[%_]/g, "")}%`]);
    const l = rows[0];
    if (!l) return null;
    await pool.query(`UPDATE smart_links SET excluded = false, excluded_reason = NULL, force_count = true, updated_at = now() WHERE slug = $1`, [l.slug]);
    const { rows: lg } = await pool.query(
      `SELECT 1 FROM assign_log WHERE slug = $1
         AND created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo' LIMIT 1`, [l.slug]);
    let added = false;
    if (!lg.length) {
      await pool.query(`INSERT INTO assign_log (slug, assigned, reason, actor) VALUES ($1, $2, $3, 'system')`, [l.slug, l.current_owner || "", reason]);
      added = true;
    }
    console.log(`[apo] 手でアポとして数えます：${l.label}${added ? "（通知の数にも1件足しました）" : ""}`);
    return { slug: l.slug, label: l.label, added };
  } catch (e) { console.error("[db] forceCountApoByLabel", e.message); return null; }
}
export async function forcedApoLabels() {
  if (!pool) return [];
  try { const { rows } = await pool.query(`SELECT label FROM smart_links WHERE COALESCE(force_count, false)`); return rows.map((r) => r.label); }
  catch { return []; }
}
export async function listKickoffApos() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT slug, label, setter, current_owner, invite_event_id, invite_event_owner, start_time, excluded, excluded_reason, created_at
         FROM smart_links WHERE label ILIKE '%キックオフ%' AND created_at >= '2026-10-01T15:00:00Z' ORDER BY created_at DESC LIMIT 200`);
    return rows;
  } catch (e) { return []; }
}

// ===== ライブ中継の宛先 =====
export async function saveLiveRelay(token, dest, botId = "") {
  if (!pool || !token || !dest) return null;
  try {
    await pool.query(
      `INSERT INTO live_relay (token, dest, bot_id) VALUES ($1,$2,$3)
       ON CONFLICT (token) DO UPDATE SET dest = EXCLUDED.dest, bot_id = EXCLUDED.bot_id`,
      [token, dest, botId || null]);
    // 古いものは片付ける（2日）
    await pool.query(`DELETE FROM live_relay WHERE created_at < now() - interval '2 days'`);
    return true;
  } catch (e) { console.error("[db] saveLiveRelay", e.message); return null; }
}

export async function getLiveRelay(token) {
  if (!pool || !token) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM live_relay WHERE token = $1`, [token]);
    return rows[0] || null;
  } catch { return null; }
}

export async function countLiveRelay() {
  if (!pool) return 0;
  try {
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM live_relay`);
    return rows[0] ? rows[0].n : 0;
  } catch { return 0; }
}

// ===== カレンダー監視（プッシュ通知）の記録 =====
export async function listCalendarWatches() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT * FROM calendar_watch ORDER BY calendar_id`);
    return rows;
  } catch { return []; }
}

export async function saveCalendarWatch({ channelId, resourceId, calendarId, tokenOwner, expiresAt }) {
  if (!pool || !channelId) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO calendar_watch (channel_id, resource_id, calendar_id, token_owner, expires_at)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (channel_id) DO UPDATE
         SET resource_id = EXCLUDED.resource_id, calendar_id = EXCLUDED.calendar_id,
             token_owner = EXCLUDED.token_owner, expires_at = EXCLUDED.expires_at
       RETURNING *`,
      [channelId, resourceId || null, calendarId || null, tokenOwner || null, expiresAt || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] saveCalendarWatch", e.message); return null; }
}

export async function deleteCalendarWatch(channelId) {
  if (!pool || !channelId) return 0;
  try {
    const { rowCount } = await pool.query(`DELETE FROM calendar_watch WHERE channel_id = $1`, [channelId]);
    return rowCount;
  } catch { return 0; }
}

export async function getCalendarWatch(channelId) {
  if (!pool || !channelId) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM calendar_watch WHERE channel_id = $1`, [channelId]);
    return rows[0] || null;
  } catch { return null; }
}

// 予定名＋開始時刻が同じアポを探す。
// 予定を作り直すと予定IDが変わるので、「同じ商談か」を見分けるのに使う。
export async function findSmartLinkByLabelStart(label, startTime) {
  if (!pool || !label || !startTime) return null;
  try {
    const { rows } = await pool.query(
      `SELECT * FROM smart_links
        WHERE label = $1 AND start_time = $2 AND NOT COALESCE(excluded,false)
        ORDER BY created_at ASC LIMIT 1`, [label, startTime]);
    return rows[0] || null;
  } catch { return null; }
}

export async function getSmartLink(slug) {
  if (!pool) return null;
  const { rows } = await pool.query(`SELECT * FROM smart_links WHERE slug=$1`, [slug]);
  return rows[0] || null;
}
export async function listSmartLinks(createdBy) {
  if (!pool) return [];
  try {
    const { rows } = createdBy
      ? await pool.query(`SELECT * FROM smart_links WHERE created_by=$1 ORDER BY updated_at DESC`, [createdBy])
      : await pool.query(`SELECT * FROM smart_links ORDER BY updated_at DESC`);
    return rows;
  } catch { return []; }
}

// アポ実績用：期間内のアポ（smart_links）を、アポ獲得者(setter)・会社名・紐づくSF商談(opp_id/opp_stageスナップショット)つきで返す。
// mailmaga（メルマガ）と集計除外(excluded)は外す。期間は取得日(apo_at)優先、無ければ商談日(start_time)。
export async function listApoPerf({ from = null, to = null } = {}) {
  if (!pool) return [];
  const cond = ["s.setter IS NOT NULL", "s.setter <> ''", "NOT COALESCE(s.mailmaga,false)", apoCountedSql("s")];
  const vals = []; let i = 1;
  if (from) { cond.push(`COALESCE(s.apo_at, s.start_time) >= $${i++}`); vals.push(from); }
  if (to) { cond.push(`COALESCE(s.apo_at, s.start_time) < $${i++}`); vals.push(to); }
  const where = "WHERE " + cond.join(" AND ");
  try {
    const { rows } = await pool.query(
      `SELECT s.slug, s.label, s.setter, s.setter_email, s.business, s.start_time, s.apo_at,
              a.opp_id, a.opp_name, a.opp_stage,
              EXISTS(
                SELECT 1 FROM calendar_bots cb JOIN meetings mt ON mt.bot_id = cb.bot_id
                 WHERE cb.event_id = s.event_id OR cb.event_id = s.invite_event_id
              ) AS conducted,
              (SELECT array_agg(DISTINCT cb.bot_id) FROM calendar_bots cb JOIN meetings mt ON mt.bot_id = cb.bot_id
                 WHERE cb.event_id = s.event_id OR cb.event_id = s.invite_event_id) AS conducted_bots
         FROM smart_links s
         LEFT JOIN sf_autolaunch a ON a.slug = s.slug
         ${where}
         ORDER BY COALESCE(s.apo_at, s.start_time) DESC NULLS LAST
         LIMIT 5000`, vals);
    return rows;
  } catch (e) { console.error("[db] listApoPerf", e.message); return []; }
}
export async function setSmartLinkOwner(slug, owner) {
  if (!pool) return null;
  const { rows } = await pool.query(
    `UPDATE smart_links SET current_owner=$2, updated_at=now() WHERE slug=$1 RETURNING *`,
    [slug, owner || null]
  );
  return rows[0] || null;
}
export async function deleteSmartLink(slug) {
  if (!pool) return;
  try { await pool.query(`DELETE FROM smart_links WHERE slug=$1`, [slug]); } catch {}
}

// ===== アポメール自動送付 =====
// お客様の宛先を保存する。force=false のときは、既に入っている値を上書きしない
// （手入力で直したアドレスを、あとからカレンダーの自動取得で戻さないため）。
export async function setSmartLinkClient(slug, { email, name, source } = {}, force = true) {
  if (!pool || !slug) return null;
  try {
    const addr = String(email || "").trim().toLowerCase();
    const { rows } = await pool.query(
      `UPDATE smart_links
          SET client_email        = CASE WHEN $4 OR COALESCE(client_email,'')='' THEN $2 ELSE client_email END,
              client_name         = CASE WHEN $4 OR COALESCE(client_name,'')=''  THEN $3 ELSE client_name  END,
              client_email_source = CASE WHEN $4 OR COALESCE(client_email,'')='' THEN $5 ELSE client_email_source END,
              updated_at = now()
        WHERE slug=$1 RETURNING *`,
      [slug, addr || null, String(name || "").trim() || null, force, String(source || "") || null]
    );
    return rows[0] || null;
  } catch (e) { console.error("[db] setSmartLinkClient", e.message); return null; }
}

// 送信済みかどうか（status='sent' の行があるか）
// このアポの事業（DOC / MOCHICA）を保存する
// 元の予定の説明欄を保存する（すでに入っていれば上書きしない＝手で直した内容を守る）
// 直近に商談予定を作った（または作り直した）アポの一覧。取り消し画面で使う。
// 自分へ割り振られているアポ（ホーム画面用）。
// mode="day"（既定） … その日のぶんだけ
// mode="from"        … その日以降ぜんぶ
// 自分のアポ。
//   ・自分に割り振られたもの（担当者が自分）
//   ・自分で取ったもの（アポ獲得者が自分）
// 自分で取ったアポは、担当が入る前でも自分の予定なので、一覧に出す。
// 名前は表記ゆれ（「田中 欽也」と「田中欽也」）を無視して比べる。
export async function myAssignedApos(owner, dateJst, mode = "day", limit = 200, setterName = "") {
  if (!pool || !owner) return [];
  try {
    // 「自分のアポ」は、その日に“取った”アポを並べる（商談日ではない）。
    // 何件取れたかを見る場所なので、日付はアポを取った日で数える。
    const day = `(COALESCE(apo_at, created_at) AT TIME ZONE 'Asia/Tokyo')::date`;
    const cond = mode === "day" ? `${day} = $2::date` : `${day} >= $2::date`;
    const nm = String(setterName || "").replace(/[\s　]/g, "");
    const { rows } = await pool.query(
      `SELECT *,
              (lower(COALESCE(setter_email,'')) = $1
                OR ($4 <> '' AND regexp_replace(COALESCE(setter,''), '[[:space:]　]', '', 'g') = $4)
              ) AS self_got
         FROM smart_links
        WHERE ${cond}
          AND NOT COALESCE(excluded, false)
          AND (
            lower(COALESCE(current_owner,'')) = $1
            OR lower(COALESCE(setter_email,'')) = $1
            OR ($4 <> '' AND regexp_replace(COALESCE(setter,''), '[[:space:]　]', '', 'g') = $4)
          )
        ORDER BY COALESCE(apo_at, created_at) DESC, start_time
        LIMIT $3`,
      [String(owner).toLowerCase(), dateJst, Math.max(1, Math.min(500, limit)), nm]);
    return rows;
  } catch (e) { console.error("[db] myAssignedApos", e.message); return []; }
}

// 期間のアポを、担当者や獲得者で絞らずに集める（チーム全体の質問に答えるため）。
// business を渡すと、その事業だけにできる。
export async function aposInRange({ from, to, business = "", limit = 500 } = {}) {
  if (!pool) return [];
  try {
    const p = [from, to || from];
    let where = `(start_time AT TIME ZONE 'Asia/Tokyo')::date BETWEEN $1::date AND $2::date
                 AND NOT COALESCE(excluded,false)`;
    if (business) { p.push(business); where += ` AND business = $${p.length}`; }
    p.push(Math.max(1, Math.min(1000, limit)));
    const { rows } = await pool.query(
      `SELECT slug, label, setter, setter_email, current_owner, business,
              start_time, apo_at, created_at, client_email, invite_event_id
         FROM smart_links
        WHERE ${where}
        ORDER BY start_time
        LIMIT $${p.length}`, p);
    return rows;
  } catch (e) { console.error("[db] aposInRange", e.message); return []; }
}

// アポを「取った日」で集める（実績の質問に答えるため）
// アポの実績として数えるか（取った月の実績として残す、の決まり）。
//   ・外していないアポ → 数える
//   ・あとでリスケ・キャンセルになったアポ → 取った月の実績として数える（excluded_reason が リスケ／キャンセル）
//   ・テスト・キックオフ・人が手で外したもの → 数えない
//   ・リスケで作り直したアポ（resched_of あり）→ 元のアポで数えているので数えない
export function apoCountedSql(alias = "") {
  const a = `${alias || "smart_links"}.`;
  // 作り直し（resched_of あり）は、元のアポが数えられているときだけ数えない。
  // 元のアポをテスト・手で外した（＝二重登録の片方を外した）ときは、作り直し側を数える。
  return `((NOT COALESCE(${a}excluded,false)) OR COALESCE(${a}excluded_reason,'') IN ('リスケ','キャンセル'))
    AND (${a}resched_of IS NULL OR NOT EXISTS (
          SELECT 1 FROM smart_links o WHERE o.slug = ${a}resched_of
             AND ((NOT COALESCE(o.excluded,false)) OR COALESCE(o.excluded_reason,'') IN ('リスケ','キャンセル'))))`;
}
export async function aposTakenInRange({ from, to, business = "", limit = 1000 } = {}) {
  if (!pool) return [];
  try {
    const p = [from, to || from];
    let where = `(COALESCE(apo_at, created_at) AT TIME ZONE 'Asia/Tokyo')::date BETWEEN $1::date AND $2::date
                 AND ${apoCountedSql()}`;
    if (business) { p.push(business); where += ` AND business = $${p.length}`; }
    p.push(Math.max(1, Math.min(2000, limit)));
    const { rows } = await pool.query(
      `SELECT slug, label, setter, setter_email, current_owner, business, start_time, COALESCE(mailmaga,false) AS mailmaga,
              COALESCE(apo_at, created_at) AS taken_at,
              CASE WHEN COALESCE(excluded,false) THEN excluded_reason ELSE NULL END AS later_state
         FROM smart_links
        WHERE ${where}
        ORDER BY taken_at
        LIMIT $${p.length}`, p);
    return rows;
  } catch (e) { console.error("[db] aposTakenInRange", e.message); return []; }
}

export async function recentInvites(hours = 24) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT slug, label, setter, current_owner, start_time, business,
              invite_event_id, invite_event_owner, updated_at
         FROM smart_links
        WHERE COALESCE(invite_event_id,'') <> ''
          AND updated_at >= now() - ($1 || ' hours')::interval
        ORDER BY updated_at DESC
        LIMIT 200`, [String(Math.max(1, Math.min(720, hours)))]);
    return rows;
  } catch (e) { console.error("[db] recentInvites", e.message); return []; }
}

// いま有効な商談予定のID一覧（取り残しの判定に使う）
export async function activeInviteEventIds() {
  if (!pool) return new Set();
  try {
    const { rows } = await pool.query(
      `SELECT invite_event_id FROM smart_links WHERE COALESCE(invite_event_id,'') <> ''`);
    return new Set(rows.map((r) => r.invite_event_id));
  } catch { return new Set(); }
}

// カレンダーから消した予定を、kinbotの管理からも外す（次に作り直されないように）
export async function clearInviteEvent(eventId) {
  if (!pool || !eventId) return 0;
  try {
    const { rowCount } = await pool.query(
      `UPDATE smart_links SET invite_event_id = NULL, invite_event_owner = NULL, updated_at = now()
        WHERE invite_event_id = $1`, [eventId]);
    return rowCount;
  } catch (e) { console.error("[db] clearInviteEvent", e.message); return 0; }
}

export async function setSmartLinkSetterEmail(slug, email) {
  if (!pool || !slug || !email) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE smart_links SET setter_email = $2, updated_at = now()
        WHERE slug = $1 AND COALESCE(setter_email,'') = '' RETURNING *`,
      [slug, String(email).toLowerCase()]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setSmartLinkSetterEmail", e.message); return null; }
}

// アポ獲得者（setter）を手で変える。名前とメールの両方を上書きする（空にもできる）。
// カレンダー予定が消えたアポも一覧に出すため、DB上のアポ（smart_links）を期間で引く。
export async function listApoSmartLinks({ from, to } = {}) {
  if (!pool) return [];
  try {
    // 後から足した列が無い環境でも落ちないように、先に用意しておく
    await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS excluded_reason TEXT;`).catch(() => {});
    await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS client_cc TEXT;`).catch(() => {});
    await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS origin TEXT;`).catch(() => {});
    const { rows } = await pool.query(
      `SELECT slug, label, setter, setter_email, current_owner, event_id,
              start_time, end_time, business, client_email, client_name, client_cc, excluded, excluded_reason,
              COALESCE(mailmaga,false) AS mailmaga,
              COALESCE(apo_at, created_at) AS taken_at
         FROM smart_links
        WHERE start_time IS NOT NULL
          AND start_time >= $1 AND start_time <= $2
          AND COALESCE(origin,'') <> 'cs'   -- CSの確認MTGのリンクはアポではないので出さない
        ORDER BY start_time`, [from, to]);
    return rows;
  } catch (e) { console.error("[db] listApoSmartLinks", e.message); throw e; }
}
export async function setSmartLinkEventId(slug, eventId) {
  if (!pool || !slug) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE smart_links SET event_id = $2, updated_at = now() WHERE slug = $1 RETURNING *`,
      [slug, eventId || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setSmartLinkEventId", e.message); return null; }
}
// アポがどこから来たか（kincall の「アポ獲得」から作ったもの＝"kincall"）と、元の架電先を残す。
// 獲得者が同じアポを手でカレンダーにも入れてしまったとき、二重に数えないための目印にする。
async function ensureSmartLinkOriginCols() {
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS origin TEXT;`).catch(() => {});
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS origin_target_id INT;`).catch(() => {});
  await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS client_phone TEXT;`).catch(() => {});
}
// 先方につながる電話番号（kincallでかけてつながった番号など）。商談予定の説明欄に載せる。
export async function setSmartLinkClientPhone(slug, phone) {
  if (!pool || !slug) return null;
  try {
    await ensureSmartLinkOriginCols();
    const { rows } = await pool.query(
      `UPDATE smart_links SET client_phone=$2, updated_at=now() WHERE slug=$1 RETURNING *`,
      [slug, String(phone || "").trim() || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setSmartLinkClientPhone", e.message); return null; }
}
export async function setSmartLinkOrigin(slug, origin, targetId = null) {
  if (!pool || !slug) return null;
  try {
    await ensureSmartLinkOriginCols();
    const { rows } = await pool.query(
      `UPDATE smart_links SET origin=$2, origin_target_id=$3, updated_at=now() WHERE slug=$1 RETURNING *`,
      [slug, origin || null, targetId || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setSmartLinkOrigin", e.message); return null; }
}
// 同じ獲得者・同じ開始時刻で、kincall から作ったアポを探す（二重押し・カレンダーへの手入力の重複よけ）
export async function findOriginApos({ setterEmail, startTime, origin = "kincall" }) {
  if (!pool || !setterEmail || !startTime) return [];
  try {
    await ensureSmartLinkOriginCols();
    const { rows } = await pool.query(
      `SELECT * FROM smart_links
        WHERE origin = $1 AND lower(setter_email) = lower($2) AND start_time = $3
          AND NOT COALESCE(excluded,false)
        ORDER BY created_at ASC`, [origin, setterEmail, startTime]);
    return rows;
  } catch (e) { console.error("[db] findOriginApos", e.message); return []; }
}
// アワード（受注数）用：会社ごとに「誰がアポを取ったか」を引くための、アポの一覧（予定名・獲得者）。
export async function listApoSetters({ sinceDays = 400 } = {}) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT label, setter, lower(setter_email) AS setter_email, start_time
         FROM smart_links
        WHERE NOT COALESCE(excluded,false) AND COALESCE(setter_email,'') <> ''
          AND COALESCE(start_time, created_at) > now() - ($1 || ' days')::interval
        ORDER BY COALESCE(start_time, created_at) ASC`, [String(sinceDays)]);
    return rows;
  } catch (e) { console.error("[db] listApoSetters", e.message); return []; }
}
// アポの取得日時（apo_at）を直す。取得日でカウントされるので、実際に取った日に合わせられる。
export async function setSmartLinkApoAt(slug, iso) {
  if (!pool || !slug) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE smart_links SET apo_at = $2, updated_at = now() WHERE slug = $1 RETURNING *`,
      [slug, iso || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setSmartLinkApoAt", e.message); return null; }
}
export async function setSmartLinkSetter(slug, name, email) {
  if (!pool || !slug) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE smart_links SET setter = $2, setter_email = $3, updated_at = now()
        WHERE slug = $1 RETURNING *`,
      [slug, String(name || "").trim() || null, String(email || "").trim().toLowerCase() || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setSmartLinkSetter", e.message); return null; }
}

// kinbotが作った商談予定が付いているアポの一覧。
// 「アポを取った人＝担当者」なら、本人のカレンダーに元の予定があるので、
// kinbotが作った予定は余分（同じ商談が2つ並ぶ）。それを見つけるために使う。
export async function linksWithInvite(limit = 500) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT slug, label, setter, setter_email, current_owner, start_time,
              event_id, invite_event_id, invite_event_owner
         FROM smart_links
        WHERE COALESCE(invite_event_id,'') <> ''
          AND NOT COALESCE(excluded,false)
        ORDER BY start_time DESC NULLS LAST
        LIMIT $1`, [limit]);
    return rows;
  } catch (e) { console.error("[db] linksWithInvite", e.message); return []; }
}

export async function setSmartLinkSourceNote(slug, note, force = false) {
  if (!pool || !slug) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE smart_links
          SET source_note = CASE WHEN $3 OR COALESCE(source_note,'')='' THEN $2 ELSE source_note END,
              updated_at = now()
        WHERE slug=$1 RETURNING *`,
      [slug, String(note || "").slice(0, 4000) || null, force]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setSmartLinkSourceNote", e.message); return null; }
}

export async function setSmartLinkBusiness(slug, business) {
  if (!pool || !slug) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE smart_links SET business=$2, updated_at=now() WHERE slug=$1 RETURNING *`,
      [slug, business || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setSmartLinkBusiness", e.message); return null; }
}

// 今日のアポで、確定メールがまだ送れていないものを探す。
// 18時半のお知らせに使う（送り忘れをその日のうちに気づけるように）。
export async function aposMailPending(dateJst, limit = 200) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT s.slug, s.label, s.setter, s.current_owner, s.start_time, s.client_email,
              COALESCE(s.apo_at, s.created_at) AS taken_at
         FROM smart_links s
        WHERE (COALESCE(s.apo_at, s.created_at) AT TIME ZONE 'Asia/Tokyo')::date = $1::date
          AND NOT COALESCE(s.excluded, false)
          AND NOT EXISTS (
            SELECT 1 FROM apo_mail_log m
             WHERE m.slug = s.slug AND m.kind = 'confirm' AND m.status IN ('sent','draft')
          )
        ORDER BY taken_at
        LIMIT $2`, [dateJst, limit]);
    return rows;
  } catch (e) { console.error("[db] aposMailPending", e.message); return []; }
}

export async function apoMailSentRow(slug, kind) {
  if (!pool || !slug) return null;
  try {
    // リマインドは「いまの日程」で送ったものだけ見る（日程が変わったら、新しい日程でもう一度送れる）
    const { rows } = await pool.query(
      kind === "reminder"
        ? `SELECT l.* FROM apo_mail_log l JOIN smart_links s ON s.slug = l.slug
            WHERE l.slug=$1 AND l.kind=$2 AND l.status='sent'
              AND l.created_at > COALESCE(s.start_changed_at, '-infinity'::timestamptz) LIMIT 1`
        : `SELECT * FROM apo_mail_log WHERE slug=$1 AND kind=$2 AND status='sent' LIMIT 1`, [slug, kind]
    );
    return rows[0] || null;
  } catch { return null; }
}

// 送ったメールの一覧（誰に・いつ・届いたか）
export async function listApoMails({ from, to, kind = "", owner = "", limit = 300 } = {}) {
  if (!pool) return [];
  try {
    const p = [];
    const w = [];
    if (from) { p.push(from); w.push(`(l.created_at AT TIME ZONE 'Asia/Tokyo')::date >= $${p.length}::date`); }
    if (to) { p.push(to); w.push(`(l.created_at AT TIME ZONE 'Asia/Tokyo')::date <= $${p.length}::date`); }
    if (kind) { p.push(kind); w.push(`l.kind = $${p.length}`); }
    if (owner) { p.push(String(owner).toLowerCase()); w.push(`lower(l.from_owner) = $${p.length}`); }
    p.push(Math.max(1, Math.min(1000, limit)));
    const { rows } = await pool.query(
      `SELECT l.*, s.label, s.start_time
         FROM apo_mail_log l
         LEFT JOIN smart_links s ON s.slug = l.slug
        ${w.length ? "WHERE " + w.join(" AND ") : ""}
        ORDER BY l.created_at DESC LIMIT $${p.length}`, p);
    return rows;
  } catch (e) { console.error("[db] listApoMails", e.message); return []; }
}

// 跳ね返りを記録する
export async function markBounced(toEmail, note) {
  if (!pool || !toEmail) return 0;
  try {
    // 直近2週間に、そのアドレスへ送ったものを跳ね返り扱いにする
    const { rowCount } = await pool.query(
      `UPDATE apo_mail_log
          SET bounced = true, bounce_note = $2
        WHERE lower(to_email) = lower($1)
          AND status = 'sent'
          AND created_at > now() - interval '14 days'
          AND NOT bounced`,
      [String(toEmail).trim(), String(note || "").slice(0, 200)]);
    return rowCount || 0;
  } catch (e) { console.error("[db] markBounced", e.message); return 0; }
}

export async function logApoMail({ slug, kind, toEmail, fromOwner, subject, status, error, messageId }) {
  if (!pool || !slug) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO apo_mail_log (slug, kind, to_email, from_owner, subject, status, error, message_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [slug, kind, toEmail || null, fromOwner || null, (subject || "").slice(0, 300),
       status, error ? String(error).slice(0, 500) : null, messageId || null]
    );
    return rows[0];
  } catch (e) {
    // 一意制約に当たった＝既に送信済み。エラーにはしない。
    if (/uq_apo_mail_(sent|done)/.test(e.message)) return null;
    console.error("[db] logApoMail", e.message);
    return null;
  }
}

// 複数slugぶんの送信状況をまとめて返す： { slug: { confirm: row, reminder: row } }
export async function listApoMailStatus(slugs) {
  const out = {};
  if (!pool || !Array.isArray(slugs) || !slugs.length) return out;
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT ON (slug, kind) * FROM apo_mail_log
        WHERE slug = ANY($1::text[]) ORDER BY slug, kind, created_at DESC`, [slugs]
    );
    for (const r of rows) {
      out[r.slug] = out[r.slug] || {};
      out[r.slug][r.kind] = { status: r.status, at: r.created_at, to: r.to_email, error: r.error, bounced: !!r.bounced, bounceNote: r.bounce_note || "" };
    }
  } catch (e) { console.error("[db] listApoMailStatus", e.message); }
  return out;
}

// ===== クローザーのローテーション =====
export async function listClosers({ activeOnly = false, business = "" } = {}) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT * FROM closer_rotation ${activeOnly ? "WHERE active" : ""} ORDER BY sort_order, email`
    );
    let list = rows.map((r) => ({
      ...r,
      businesses: Array.isArray(r.businesses) ? r.businesses : [],
    }));
    // 事業の指定があれば、その事業を担当する人だけに絞る。
    // 事業が未設定の人は、どの事業でも対象にする（設定漏れで割り振りが止まらないように）。
    const b = String(business || "").trim();
    if (b) list = list.filter((c) => !c.businesses.length || c.businesses.includes(b));
    return list;
  } catch { return []; }
}

// 画面から並び順ごと保存する。渡されなかったクローザーは削除する。
export async function saveClosers(list) {
  if (!pool) return [];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const emails = list.map((c) => String(c.email || "").toLowerCase()).filter(Boolean);
    if (emails.length) {
      await client.query(`DELETE FROM closer_rotation WHERE email <> ALL($1::text[])`, [emails]);
    } else {
      await client.query(`DELETE FROM closer_rotation`);
    }
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const email = String(c.email || "").toLowerCase();
      if (!email) continue;
      const cap = Number.isFinite(+c.daily_cap) && +c.daily_cap > 0 ? +c.daily_cap : null;
      await client.query(
        `INSERT INTO closer_rotation (email, name, sort_order, active, daily_cap, team, fallback)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (email) DO UPDATE
           SET name=$2, sort_order=$3, active=$4, daily_cap=$5, team=$6, fallback=$7, updated_at=now()`,
        [email, String(c.name || "").trim() || email, i + 1, c.active !== false, cap,
         String(c.team || "").trim() || null, c.fallback === true]
      );
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    console.error("[db] saveClosers", e.message);
  } finally { client.release(); }
  return listClosers();
}

// 割り当て確定：件数を進め、最優先フラグを外す
// 並び順だけを更新する（メンバーの増減はメンバー管理で行うため、ここでは触らない）
export async function saveCloserOrder(emails) {
  if (!pool || !Array.isArray(emails)) return listClosers();
  try {
    for (let i = 0; i < emails.length; i++) {
      await pool.query(`UPDATE closer_rotation SET sort_order=$2, updated_at=now() WHERE email=$1`,
        [String(emails[i]).toLowerCase(), i + 1]);
    }
  } catch (e) { console.error("[db] saveCloserOrder", e.message); }
  return listClosers();
}

export async function markCloserAssigned(email) {
  if (!pool || !email) return;
  try {
    await pool.query(
      `UPDATE closer_rotation
          SET assigned_count = assigned_count + 1, last_assigned_at = now(),
              priority = false, updated_at = now()
        WHERE email = $1`, [email]
    );
  } catch (e) { console.error("[db] markCloserAssigned", e.message); }
}

// 代打で飛ばされた人に、次のアポで最優先に戻る印をつける
export async function markCloserSkipped(emails) {
  if (!pool || !Array.isArray(emails) || !emails.length) return;
  try {
    await pool.query(
      `UPDATE closer_rotation SET priority = true, updated_at = now() WHERE email = ANY($1::text[])`,
      [emails]
    );
  } catch (e) { console.error("[db] markCloserSkipped", e.message); }
}

// その日にすでに割り当てた件数（1日の上限判定に使う。JST基準）
// 最優先フラグを全員分クリアする（順番をリセットするとき）
export async function clearCloserPriority() {
  if (!pool) return;
  try { await pool.query(`UPDATE closer_rotation SET priority=false, updated_at=now() WHERE priority`); } catch {}
}

export async function countAssignedOnDate(email, jstDate) {
  if (!pool || !email) return 0;
  try {
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM smart_links
        WHERE current_owner = $1
          AND NOT excluded
          AND (start_time AT TIME ZONE 'Asia/Tokyo')::date = $2::date`,
      [email, jstDate]
    );
    return rows[0] ? rows[0].n : 0;
  } catch { return 0; }
}

// その日に「割り振られた」件数を数える（自分で取ったアポは含めない）。
// 割り振りの平等は、商談の開催日（start_time）ではなく“配られた日”で見るのが正しい。
// これまで start_time で数えていたため、先の日付の商談だと当日の配布数として増えず、
// 同じ人が「今日0件」のまま何度も積み増される不具合が起きていた。
export async function countDistributedOnDate(email, jstDate) {
  if (!pool || !email) return 0;
  try {
    const { rows } = await pool.query(
      `SELECT COUNT(DISTINCT slug)::int AS n FROM assign_log
        WHERE assigned = $1
          AND (created_at AT TIME ZONE 'Asia/Tokyo')::date = $2::date
          AND COALESCE(reason,'') NOT LIKE '%自分で獲得%'
          AND COALESCE(reason,'') NOT LIKE '%割り振りなし%'`,
      [email, jstDate]
    );
    return rows[0] ? rows[0].n : 0;
  } catch { return 0; }
}

// kincallの架電先から、会社の電話番号を探す（SF商談の立ち上げで電話番号を埋めるのに使う）。
// メールアドレスが同じ架電先 → 会社名（表記ゆれをそろえたキー）が同じ架電先、の順。最近のものを優先。
export async function findCallTargetPhone({ company = "", email = "" } = {}) {
  if (!pool) return "";
  try {
    const em = String(email || "").trim().toLowerCase();
    if (em) {
      const { rows } = await pool.query(
        `SELECT phone FROM call_targets WHERE lower(COALESCE(email,'')) = $1 AND COALESCE(phone,'') <> '' ORDER BY id DESC LIMIT 1`, [em]);
      if (rows[0] && rows[0].phone) return String(rows[0].phone).trim();
    }
    const key = normCompanyKey(company);
    if (!key || key.length < 2) return "";
    const core = String(company || "").replace(/株式会社|有限会社|合同会社|医療法人社団|医療法人|社会福祉法人|一般社団法人|学校法人|\(株\)|（株）|㈱/g, "").replace(/[\s　]+/g, "").trim();
    if (core.length < 2) return "";
    const { rows } = await pool.query(
      `SELECT company, phone FROM call_targets WHERE company ILIKE $1 AND COALESCE(phone,'') <> '' ORDER BY id DESC LIMIT 200`,
      [`%${core.replace(/[%_]/g, "")}%`]);
    const hit = rows.find((r) => normCompanyKey(r.company) === key);
    return hit ? String(hit.phone).trim() : "";
  } catch (e) { console.error("[db] findCallTargetPhone", e.message); return ""; }
}

// 期間内に「割り振った」件数（人ごと）。自分で取ったアポ・割り振りなしは数えない。外したアポも数えない。
// 割り振りの均等化に使う（商談日ではなく、配った日で数える）。過去の実績（取り込み分）も足す。
export async function countDistributedBetween(fromISO, toISO) {
  if (!pool) return {};
  try {
    const params = [];
    let where = "";
    if (fromISO && toISO) { params.push(fromISO, toISO); where = `AND a.created_at >= $1 AND a.created_at < $2`; }
    const { rows } = await pool.query(
      `SELECT lower(a.assigned) AS email, COUNT(DISTINCT a.slug)::int AS n
         FROM assign_log a JOIN smart_links s ON s.slug = a.slug
        WHERE COALESCE(a.assigned,'') <> '' AND NOT COALESCE(s.excluded, false)
          AND COALESCE(a.reason,'') NOT LIKE '%自分で獲得%'
          AND COALESCE(a.reason,'') NOT LIKE '%割り振りなし%'
          AND (lower(COALESCE(s.current_owner,'')) = lower(a.assigned) OR COALESCE(a.reason,'') LIKE '%浦林さん対応%')   -- 浦林さん対応は本来の担当の件数
          ${where}
        GROUP BY 1`, params);
    const out = {};
    for (const r of rows) out[r.email] = r.n;
    const { rows: bs } = await pool.query(`SELECT lower(email) AS email, baseline_count FROM closer_rotation WHERE baseline_count > 0`);
    for (const r of bs) out[r.email] = (out[r.email] || 0) + r.baseline_count;
    return out;
  } catch (e) { console.error("[db] countDistributedBetween", e.message); return {}; }
}

// テストで作ったアポを、集計から外す／戻す
// 複数のアポを、まとめて集計から外す／戻す
// 同じカレンダー予定から作られた重複を片付ける。
// 情報が多いもの（担当・宛先・処理済み）を1件だけ残して、残りを消す。
export async function dedupeSmartLinksByEvent({ dryRun = true } = {}) {
  if (!pool) return { groups: 0, remove: 0, samples: [] };
  try {
    const { rows } = await pool.query(
      `SELECT event_id, count(*)::int AS n
         FROM smart_links
        WHERE event_id IS NOT NULL
        GROUP BY event_id HAVING count(*) > 1
        ORDER BY count(*) DESC LIMIT 500`);
    let remove = 0;
    const samples = [];
    for (const g of rows) {
      const { rows: dup } = await pool.query(
        `SELECT slug, label, current_owner, client_email, auto_assigned_at, created_at
           FROM smart_links WHERE event_id = $1
          ORDER BY (current_owner IS NOT NULL) DESC,
                   (client_email IS NOT NULL) DESC,
                   (auto_assigned_at IS NOT NULL) DESC,
                   created_at ASC`, [g.event_id]);
      const keep = dup[0];
      const drop = dup.slice(1).map((d) => d.slug);
      if (!drop.length) continue;
      remove += drop.length;
      if (samples.length < 10) {
        samples.push({ label: keep.label, keep: keep.slug, removed: drop.length });
      }
      if (!dryRun) {
        await pool.query(`DELETE FROM smart_links WHERE slug = ANY($1::text[])`, [drop]);
      }
    }
    // 予定を作り直してIDが変わったぶんも片付ける（予定名＋開始時刻が同じもの）
    const { rows: same } = await pool.query(
      `SELECT label, start_time, count(*)::int AS n
         FROM smart_links
        WHERE COALESCE(label,'') <> '' AND start_time IS NOT NULL
        GROUP BY label, start_time HAVING count(*) > 1
        ORDER BY count(*) DESC LIMIT 500`);
    for (const g of same) {
      const { rows: dup } = await pool.query(
        `SELECT slug, label, current_owner, client_email, auto_assigned_at
           FROM smart_links WHERE label = $1 AND start_time = $2
          ORDER BY (current_owner IS NOT NULL) DESC,
                   (client_email IS NOT NULL) DESC,
                   (auto_assigned_at IS NOT NULL) DESC,
                   created_at ASC`, [g.label, g.start_time]);
      const drop = dup.slice(1).map((d) => d.slug);
      if (!drop.length) continue;
      remove += drop.length;
      if (samples.length < 10) samples.push({ label: g.label, keep: dup[0].slug, removed: drop.length });
      if (!dryRun) await pool.query(`DELETE FROM smart_links WHERE slug = ANY($1::text[])`, [drop]);
    }

    return { groups: rows.length + same.length, remove, samples };
  } catch (e) {
    console.error("[db] dedupeSmartLinksByEvent", e.message);
    return { groups: 0, remove: 0, samples: [], error: e.message };
  }
}

export async function setApoExcludedMany(slugs, excluded) {
  if (!pool || !Array.isArray(slugs) || !slugs.length) return 0;
  try {
    const { rowCount } = await pool.query(
      `UPDATE smart_links SET excluded = $2 WHERE slug = ANY($1::text[])`,
      [slugs, !!excluded]);
    return rowCount || 0;
  } catch (e) { console.error("[db] setApoExcludedMany", e.message); return 0; }
}

// 集計から外れているアポの一覧（理由つき）。なぜ外れたのかを追うため。
export async function listExcludedApos(days = 30, limit = 200) {
  if (!pool) return [];
  try {
    await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS excluded_reason TEXT;`).catch(() => {});
    const { rows } = await pool.query(
      `SELECT slug, label, setter, setter_email, current_owner, start_time, excluded_reason,
              COALESCE(apo_at, created_at) AS taken_at, updated_at
         FROM smart_links
        WHERE COALESCE(excluded,false) = true
          AND COALESCE(apo_at, created_at) >= now() - ($1 || ' days')::interval
        ORDER BY updated_at DESC NULLS LAST
        LIMIT $2`, [String(days), limit]);
    return rows;
  } catch (e) { console.error("[db] listExcludedApos", e.message); return []; }
}

export async function setApoExcluded(slug, excluded, reason = "") {
  if (!pool || !slug) return null;
  try {
    await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS excluded_reason TEXT;`).catch(() => {});
    const { rows } = await pool.query(
      `UPDATE smart_links SET excluded=$2, excluded_reason=$3 WHERE slug=$1 RETURNING slug, label, excluded, excluded_reason`,
      [slug, !!excluded, excluded ? String(reason || "人が操作") : ""]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setApoExcluded", e.message); return null; }
}

export async function logAssign({ slug, assigned, reason, skipped, actor, team }) {
  if (!pool || !slug) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO assign_log (slug, assigned, reason, skipped, actor, team)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [slug, assigned || null, (reason || "").slice(0, 300), JSON.stringify(skipped || []), actor || null,
       team || null]
    );
    return rows[0];
  } catch (e) { console.error("[db] logAssign", e.message); return null; }
}

// そのアポの、いちばん新しい「割り振れなかった」記録の、最初に試した人（本来の担当になるはずだった人）
export async function intendedCloserOf(slug) {
  if (!pool || !slug) return null;
  try {
    const { rows } = await pool.query(
      `SELECT skipped FROM assign_log WHERE slug = $1 AND COALESCE(assigned,'') = '' AND skipped IS NOT NULL ORDER BY created_at DESC LIMIT 1`, [slug]);
    const sk = rows[0] && rows[0].skipped;
    const arr = Array.isArray(sk) ? sk : [];
    const hit = arr.find((x) => x && x.email);
    return hit ? { email: String(hit.email).toLowerCase(), name: hit.name || hit.email } : null;
  } catch { return null; }
}
export async function listAssignLog(limit = 50) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`SELECT * FROM assign_log ORDER BY created_at DESC LIMIT $1`, [limit]);
    return rows;
  } catch { return []; }
}

// 自動割り振り済みの印（同じ予定を二重に割り当てないため）
// 処理済みの印を外す。メール・SF立ち上げ・通知をやり直すときに使う。
export async function clearAutoAssigned(slug) {
  if (!pool || !slug) return;
  try { await pool.query(`UPDATE smart_links SET auto_assigned_at = NULL WHERE slug=$1`, [slug]); } catch {}
}

export async function markAutoAssigned(slug) {
  if (!pool || !slug) return;
  try { await pool.query(`UPDATE smart_links SET auto_assigned_at = now() WHERE slug=$1`, [slug]); } catch {}
}

// ===== 割り振り停止の履歴 =====
// 停止していた期間は稼働日に数えない。そのため「停止で減った分」を
// あとから優先して取り戻すような動きにはならない。
export async function listSuspensions(email = "") {
  if (!pool) return [];
  try {
    // 名前も一緒に返す（事業タブによって候補一覧に居ない人でも画面に名前が出るように）
    const sql = `SELECT s.*, COALESCE(c.name, m.name, s.email) AS name
                   FROM closer_suspensions s
                   LEFT JOIN closer_rotation c ON c.email = s.email
                   LEFT JOIN members m         ON m.email = s.email
                  ${email ? "WHERE s.email = $1" : ""}
                  ORDER BY s.start_date DESC`;
    const { rows } = email
      ? await pool.query(sql, [String(email).toLowerCase()])
      : await pool.query(sql);
    return rows;
  } catch (e) { console.error("[db] listSuspensions", e.message); return []; }
}

export async function addSuspension({ email, startDate, endDate, reason, createdBy }) {
  if (!pool || !email || !startDate) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO closer_suspensions (email, start_date, end_date, reason, created_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [String(email).toLowerCase(), startDate, endDate || null,
       String(reason || "").slice(0, 200) || null, createdBy || null]);
    return rows[0];
  } catch (e) { console.error("[db] addSuspension", e.message); return null; }
}

export async function deleteSuspension(id) {
  if (!pool) return;
  try { await pool.query(`DELETE FROM closer_suspensions WHERE id=$1`, [id]); } catch {}
}

// 今この人が停止中か（自動割り振りの対象から外すため）
export async function suspendedNow() {
  if (!pool) return {};
  try {
    const { rows } = await pool.query(
      `SELECT email, reason FROM closer_suspensions
        WHERE start_date <= (now() AT TIME ZONE 'Asia/Tokyo')::date
          AND (end_date IS NULL OR end_date >= (now() AT TIME ZONE 'Asia/Tokyo')::date)`);
    const out = {};
    for (const r of rows) out[r.email] = r.reason || "停止中";
    return out;
  } catch { return {}; }
}

// 期間内の「稼働日数」をクローザーごとに返す。
// 停止期間と、登録前の期間は差し引く。fromISO が無い場合は運用開始日から数える。
export async function eligibleDays(fromISO, toISO) {
  if (!pool) return {};
  try {
    // 稼働日 = 期間の日数 − 停止日数。
    // closer_rotation.created_at は「kinbotに登録した日」であって稼働開始日ではないため使わない
    // （同期した当日だと全員1日になってしまう）。
    // 停止日数は相関サブクエリで求める。停止の登録が無い人は 0 になる。
    const { rows } = await pool.query(
      `WITH win AS (
         SELECT COALESCE($1::date, (now() AT TIME ZONE 'Asia/Tokyo')::date - 90) AS f,
                LEAST(COALESCE($2::date, (now() AT TIME ZONE 'Asia/Tokyo')::date + 1),
                      (now() AT TIME ZONE 'Asia/Tokyo')::date + 1)               AS t
       )
       SELECT c.email,
              GREATEST(0, (w.t - w.f))::int AS raw_days,
              COALESCE((
                SELECT SUM(GREATEST(0,
                         LEAST(COALESCE(s.end_date + 1, w.t), w.t)
                         - GREATEST(s.start_date, w.f)))
                  FROM closer_suspensions s
                 WHERE s.email = c.email
                   AND s.start_date < w.t
                   AND COALESCE(s.end_date + 1, w.t) > w.f
              ), 0)::int AS suspended_days
         FROM closer_rotation c CROSS JOIN win w`,
      [fromISO || null, toISO || null]);
    const out = {};
    for (const r of rows) {
      const days = Math.max(0, r.raw_days - r.suspended_days);
      out[r.email] = { days, rawDays: r.raw_days, suspendedDays: r.suspended_days };
    }
    return out;
  } catch (e) { console.error("[db] eligibleDays", e.message); return {}; }
}

// ===== Google Chatの通知先（複数） =====
export async function listChatTargets({ onlyActive = false } = {}) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT * FROM chat_targets ${onlyActive ? "WHERE active" : ""} ORDER BY id`);
    return rows;
  } catch { return []; }
}
// kinbotが送ったChatメッセージのログ（削除用）
export async function logChatSent({ name, space, target, kind, text }) {
  if (!pool || !name) return;
  try {
    await pool.query(
      `INSERT INTO chat_sent (name, space, target, kind, text) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (name) DO NOTHING`,
      [name, space || "", target || "", kind || "", String(text || "").slice(0, 500)]);
  } catch (e) { console.error("[db] logChatSent", e.message); }
}
export async function listChatSent(limit = 50) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT id, name, space, target, kind, text, to_char(sent_at AT TIME ZONE 'Asia/Tokyo','MM/DD HH24:MI') AS sent_label, deleted_at
         FROM chat_sent WHERE deleted_at IS NULL ORDER BY sent_at DESC LIMIT $1`, [Math.min(200, limit)]);
    return rows;
  } catch { return []; }
}
export async function getChatSent(id) {
  if (!pool) return null;
  try { const { rows } = await pool.query(`SELECT * FROM chat_sent WHERE id=$1`, [id]); return rows[0] || null; } catch { return null; }
}
export async function markChatSentDeleted(id) {
  if (!pool) return;
  try { await pool.query(`UPDATE chat_sent SET deleted_at=now() WHERE id=$1`, [id]); } catch {}
}

export async function addChatTarget({ name, webhookUrl, spaceId }) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO chat_targets (name, webhook_url, space_id) VALUES ($1,$2,$3) RETURNING *`,
      [String(name || "通知先").slice(0, 80), webhookUrl || null, spaceId || null]);
    return rows[0];
  } catch (e) { console.error("[db] addChatTarget", e.message); return null; }
}

export async function updateChatTarget(id, patch) {
  if (!pool || !id) return null;
  const cols = { name: "name", webhookUrl: "webhook_url", spaceId: "space_id",
    onAssign: "on_assign", onMail: "on_mail", onDoc: "on_doc", onLaunch: "on_launch",
    onNews: "on_news",
    onDev: "on_dev",
    onIncentive: "on_incentive",
    onResched: "on_resched",
    onDatechg: "on_datechg",
    onApo: "on_apo",
    onValid: "on_valid",
    onDaily: "on_daily",
    onCs: "on_cs",
    onDevReq: "on_devreq",
    onKxRel: "on_kxrel",
    onDeploy: "on_deploy", active: "active" };
  const sets = [], vals = [id];
  for (const [k, col] of Object.entries(cols)) {
    if (patch[k] === undefined) continue;
    vals.push(patch[k]);
    sets.push(`${col} = $${vals.length}`);
  }
  if (!sets.length) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE chat_targets SET ${sets.join(", ")} WHERE id = $1 RETURNING *`, vals);
    return rows[0] || null;
  } catch (e) { console.error("[db] updateChatTarget", e.message); return null; }
}

export async function deleteChatTarget(id) {
  if (!pool) return;
  try { await pool.query(`DELETE FROM chat_targets WHERE id=$1`, [id]); } catch {}
}

// 送った結果を残す（画面で「前回のエラー」を出すため）
export async function markChatTarget(id, { ok, error = "" }) {
  if (!pool || !id) return;
  try {
    if (ok) await pool.query(`UPDATE chat_targets SET sent_count = sent_count + 1, last_error = NULL WHERE id=$1`, [id]);
    else await pool.query(`UPDATE chat_targets SET last_error=$2 WHERE id=$1`, [id, String(error).slice(0, 300)]);
  } catch {}
}

// ===== Salesforceの自動立ち上げ =====
// 割り振りの件数（本日・今週・今月）。通知に添えて、進み具合が分かるようにする。
// メールアドレスから営業担当の名前を引く。通知に「kinya.tanaka」ではなく
// 「田中欽也」と出すために使う。見つからなければアドレスの@より前を返す。
export async function displayNameOf(email) {
  const e = String(email || "").trim().toLowerCase();
  if (!e) return "";
  if (pool) {
    try {
      const { rows } = await pool.query(`SELECT name FROM members WHERE lower(email)=$1`, [e]);
      if (rows[0]?.name) return rows[0].name;
    } catch {}
    try {
      const { rows } = await pool.query(`SELECT name FROM users WHERE lower(email)=$1`, [e]);
      if (rows[0]?.name) return rows[0].name;
    } catch {}
  }
  return e.split("@")[0];
}

// アポ獲得の実績を、獲得者ごと・取得日ごとに数える。
// 商談日が期間内かどうかで、期内・期外を分ける。
// SFのレポートには商談日が無いので、kinbotが持っているアポの記録を使う。
// 期内かどうかの条件（SQLの式）。
//   fixed … 決めた期間（termFrom〜termTo）に商談日が入っていれば期内
//   auto  … アポを取った月と、商談の月が同じなら期内（毎月の設定変更が要らない）
// どちらでも、商談日が未定のものは期内にしない。
export function apoInTermSql(mode = "fixed") {
  return String(mode) === "auto"
    ? `date_trunc('month', start_time AT TIME ZONE 'Asia/Tokyo')
       = date_trunc('month', COALESCE(apo_at, created_at) AT TIME ZONE 'Asia/Tokyo')`
    : `(start_time AT TIME ZONE 'Asia/Tokyo')::date BETWEEN $1::date AND $2::date`;
}

export async function apoCountsBySetter({ termFrom, termTo, business = "", mode = "fixed" } = {}) {
  if (!pool) return [];
  try {
    const p = [termFrom, termTo];
    let where = `COALESCE(setter,'') <> '' AND ${apoCountedSql()}`;
    if (business) { p.push(business); where += ` AND business = $${p.length}`; }
    const inTerm = apoInTermSql(mode);
    // 日付は「アポを取った日」。分からないものだけ、kinbotが拾った日で代用する。
    const { rows } = await pool.query(
      `SELECT setter,
              to_char(COALESCE(apo_at, created_at) AT TIME ZONE 'Asia/Tokyo', 'FMMM/FMDD') AS day,
              count(*) FILTER (WHERE start_time IS NOT NULL AND ${inTerm})::int AS in_term,
              count(*) FILTER (WHERE start_time IS NOT NULL AND NOT (${inTerm}))::int AS out_term,
              count(*) FILTER (WHERE start_time IS NULL)::int AS undecided
         FROM smart_links
        WHERE ${where}
        GROUP BY 1, 2`, p);
    return rows;
  } catch (e) { console.error("[db] apoCountsBySetter", e.message); return []; }
}

// 商談日（start_time）が入っていないアポを探す。
// カレンダーから拾って補うために使う。
export async function apoMissingStart(limit = 200) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT slug, label, setter, event_id, invite_event_id, current_owner, created_by
         FROM smart_links
        WHERE start_time IS NULL
          AND COALESCE(setter,'') <> ''
          AND NOT COALESCE(excluded,false)
        ORDER BY created_at DESC
        LIMIT $1`, [limit]);
    return rows;
  } catch (e) { console.error("[db] apoMissingStart", e.message); return []; }
}

// アポを取った日時が入っていないものを探す（カレンダーから補うため）
export async function apoMissingApoAt(limit = 300) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT slug, label, setter, event_id, invite_event_id, current_owner, created_by
         FROM smart_links
        WHERE apo_at IS NULL
          AND event_id IS NOT NULL
          AND COALESCE(setter,'') <> ''
          AND NOT COALESCE(excluded,false)
        ORDER BY created_at DESC
        LIMIT $1`, [limit]);
    return rows;
  } catch (e) { console.error("[db] apoMissingApoAt", e.message); return []; }
}

export async function setApoAt(slug, atISO) {
  if (!pool || !slug || !atISO) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE smart_links SET apo_at = $2 WHERE slug = $1 AND apo_at IS NULL
        RETURNING slug, label, apo_at`, [slug, atISO]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setApoAt", e.message); return null; }
}

export async function setApoStartTime(slug, startISO) {
  if (!pool || !slug || !startISO) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE smart_links SET start_time = $2 WHERE slug = $1 AND start_time IS NULL
        RETURNING slug, label, start_time`, [slug, startISO]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setApoStartTime", e.message); return null; }
}

// アポ1件ずつの内訳。なぜ期外になったのかを画面で確かめるために使う。
export async function apoDetailBySetter({ termFrom, termTo, limit = 200, mode = "fixed" } = {}) {
  if (!pool) return [];
  try {
    const inTerm = apoInTermSql(mode);
    const { rows } = await pool.query(
      `SELECT slug, setter,
              to_char(COALESCE(apo_at, created_at) AT TIME ZONE 'Asia/Tokyo', 'FMMM/FMDD') AS day,
              to_char(COALESCE(apo_at, created_at) AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD HH24:MI') AS created_jst,
              (apo_at IS NULL) AS apo_at_missing,
              to_char(start_time AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS meeting_date,
              label,
              CASE
                WHEN start_time IS NULL THEN '商談日が未定'
                WHEN ${inTerm} THEN '期内'
                ELSE '期外'
              END AS term
         FROM smart_links
        WHERE COALESCE(setter,'') <> '' AND NOT COALESCE(excluded,false)
        ORDER BY COALESCE(apo_at, created_at) DESC
        LIMIT $3`, [termFrom, termTo, limit]);
    return rows;
  } catch (e) { console.error("[db] apoDetailBySetter", e.message); return []; }
}

// アポ集計の期間キー（この単位が変わると、手修正はリセットされる）
export function apoPeriodKeys(now = new Date()) {
  const j = new Date(now.getTime() + 9 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  const y = j.getUTCFullYear(), m = j.getUTCMonth(), d = j.getUTCDate();
  const today = `${y}-${pad(m + 1)}-${pad(d)}`;
  const off = (j.getUTCDay() + 6) % 7; // 月曜起点
  const wk = new Date(Date.UTC(y, m, d - off));
  const week = `${wk.getUTCFullYear()}-${pad(wk.getUTCMonth() + 1)}-${pad(wk.getUTCDate())}`;
  const month = `${y}-${pad(m + 1)}`;
  return { today, week, month };
}

// 実数だけを数える（手修正を含まない）
export async function assignCountsRaw(business = "") {
  if (!pool) return { today: 0, week: 0, month: 0 };
  try {
    const cond = business ? `AND s.business = $1` : "";
    const p = business ? [business] : [];
    const q = async (from) => {
      const { rows } = await pool.query(
        `SELECT count(*)::int AS n FROM assign_log a
           JOIN smart_links s ON s.slug = a.slug
          WHERE a.created_at >= ${from} AND NOT s.excluded ${cond}`, p);
      return rows[0]?.n || 0;
    };
    const [today, week, month] = await Promise.all([
      q("date_trunc('day',   now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo'"),
      q("date_trunc('week',  now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo'"),
      q("date_trunc('month', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo'"),
    ]);
    return { today, week, month };
  } catch (e) { console.error("[db] assignCountsRaw", e.message); return { today: 0, week: 0, month: 0 }; }
}

// 通知や表示に使うカウント。実数に「手修正（調整値）」を足して返す。
// 調整値は期間キーが今と一致するときだけ効く（期間が変われば実数に戻る）。
export async function assignCounts(business = "") {
  const raw = await assignCountsRaw(business);
  try {
    const st = await getSettings();
    const adj = ((st.apoCountAdjust || {})[business]) || {};
    const keys = apoPeriodKeys();
    const out = {};
    for (const per of ["today", "week", "month"]) {
      let n = raw[per];
      const a = adj[per];
      if (a && a.key === keys[per]) n = Math.max(0, n + (Number(a.delta) || 0));
      out[per] = n;
    }
    return out;
  } catch { return raw; }
}

//   kinbot for PS から立ち上げた（立ち上げようとした）記録（slug が ps: で始まる）（2026-12-07）
export async function psSfLaunchList(limit = 200) {
  if (!pool) return [];
  return (await pool.query(`SELECT slug, company, person, ok, reason, detail, opp_id, tried_at FROM sf_autolaunch WHERE slug LIKE 'ps:%' ORDER BY tried_at DESC LIMIT $1`, [limit])).rows;
}
export async function saveAutolaunch(r) {
  if (!pool || !r?.slug) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO sf_autolaunch (slug, bot_id, title, company, person, ok, reason, detail, lead_id, opp_id, filled_url, tried_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now())
       ON CONFLICT (slug) DO UPDATE SET
         bot_id=$2, title=$3, company=$4, person=$5, ok=$6, reason=$7, detail=$8,
         lead_id=$9, opp_id=$10, filled_url=$11, tried_at=now()
       RETURNING *`,
      [r.slug, r.botId || null, r.title || null, r.company || null, r.person || null,
       !!r.ok, r.reason || null, r.detail || null, r.leadId || null, r.oppId || null, r.filledUrl || null]);
    return rows[0];
  } catch (e) { console.error("[db] saveAutolaunch", e.message); return null; }
}

export async function getAutolaunch(slug) {
  if (!pool || !slug) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM sf_autolaunch WHERE slug=$1`, [slug]);
    return rows[0] || null;
  } catch { return null; }
}

// 会社名から、その会社のアポ(smart_links)・商談(meetings)の候補（担当者名・予定名）を新しい順で返す。
export async function contactCandidatesForCompany(company) {
  if (!pool || !company) return [];
  const noSpace = String(company).replace(/[\s　]/g, "");
  const core = noSpace.replace(/(株式会社|有限会社|合同会社|合資会社|㈱|（株）|\(株\)|一般社団法人|一般財団法人|公益社団法人|公益財団法人|医療法人|社会福祉法人|学校法人|協同組合|組合)/g, "");
  const like = `%${core || noSpace || company}%`;
  const out = [];
  try {
    const a = await pool.query(
      `SELECT client_name, label, company FROM smart_links
        WHERE COALESCE(label,'') ILIKE $1 OR COALESCE(company,'') ILIKE $1
        ORDER BY created_at DESC NULLS LAST LIMIT 8`, [like]);
    for (const r of a.rows || []) out.push({ client_name: r.client_name || "", label: r.label || "", company: r.company || "" });
  } catch {}
  try {
    const m = await pool.query(
      `SELECT title, account FROM meetings
        WHERE COALESCE(account,'') ILIKE $1 OR COALESCE(title,'') ILIKE $1
        ORDER BY created_at DESC NULLS LAST LIMIT 8`, [like]);
    for (const r of m.rows || []) out.push({ client_name: "", label: r.title || "", company: r.account || "" });
  } catch {}
  return out;
}

// 「有効商談」通知の対象候補：ひも付いたSF商談があり、獲得者(setter_email)がいて、まだ通知していないアポ。
export async function listApoValidCandidates() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT a.slug, a.opp_id, a.company, a.title, s.setter_email, s.setter, s.label
         FROM sf_autolaunch a
         LEFT JOIN smart_links s ON s.slug = a.slug
        WHERE a.opp_id IS NOT NULL
          AND a.valid_notified_at IS NULL
          AND COALESCE(s.setter_email,'') <> ''
        ORDER BY a.tried_at DESC NULLS LAST
        LIMIT 800`);
    return rows || [];
  } catch { return []; }
}
export async function markValidNotified(slug) {
  if (!pool || !slug) return;
  try { await pool.query(`UPDATE sf_autolaunch SET valid_notified_at=now() WHERE slug=$1`, [slug]); } catch {}
}
// 申込書回収（SS06）通知の候補：まだ申込書回収通知をしていないもの（獲得者・営業担当つき）。
export async function listApoDocCandidates() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT a.slug, a.opp_id, a.company, a.title, s.setter_email, s.setter, s.label, s.current_owner
         FROM sf_autolaunch a
         LEFT JOIN smart_links s ON s.slug = a.slug
        WHERE a.opp_id IS NOT NULL
          AND a.doc_notified_at IS NULL
          AND COALESCE(s.setter_email,'') <> ''
        ORDER BY a.tried_at DESC NULLS LAST
        LIMIT 800`);
    return rows || [];
  } catch { return []; }
}
export async function markDocNotified(slug) {
  if (!pool || !slug) return;
  try { await pool.query(`UPDATE sf_autolaunch SET doc_notified_at=now() WHERE slug=$1`, [slug]); } catch {}
}

// 商談(bot_id)にひも付いたSF商談(opp_id)を引く。
export async function autolaunchByBotId(botId) {
  if (!pool || !botId) return null;
  try {
    const { rows } = await pool.query(
      `SELECT * FROM sf_autolaunch WHERE bot_id=$1 AND opp_id IS NOT NULL ORDER BY linked_at DESC NULLS LAST, tried_at DESC LIMIT 1`, [botId]);
    return rows[0] || null;
  } catch { return null; }
}

// 会社名（正規化キー）ごとに、アポ(sf_autolaunch)がひも付けているSF商談IDを返す。最新優先。
// 自動立ち上げ・バックフィル・手動、どの経路で紐付いたアポでも拾える。
export async function getApoOppsByCompanies(keys) {
  if (!pool || !keys || !keys.length) return {};
  try {
    const { rows } = await pool.query(
      `SELECT company, opp_id, opp_name, opp_stage FROM sf_autolaunch
        WHERE opp_id IS NOT NULL AND COALESCE(company,'') <> ''
        ORDER BY linked_at DESC NULLS LAST, tried_at DESC NULLS LAST`);
    const want = new Set(keys);
    const out = {};
    for (const r of rows) {
      const k = normCompanyKey(r.company);
      if (!want.has(k) || out[k]) continue;
      out[k] = { opp_id: r.opp_id, opp_name: r.opp_name || "", opp_stage: r.opp_stage || "" };
    }
    return out;
  } catch { return {}; }
}

// 会社名から、ひも付いたSF商談(opp_id)を引く（bot_idで引けないときの橋渡し）。
// coreは法人格・スペースを除いた核。ILIKEで拾い、呼び出し側で厳密一致を確認する。
export async function autolaunchLinkedByCompany(core) {
  if (!pool || !core || String(core).length < 2) return [];
  try {
    const { rows } = await pool.query(
      `SELECT slug, company, opp_id, opp_name, opp_stage FROM sf_autolaunch
        WHERE opp_id IS NOT NULL AND company ILIKE '%'||$1||'%'
        ORDER BY linked_at DESC NULLS LAST, tried_at DESC LIMIT 20`, [String(core)]);
    return rows;
  } catch { return []; }
}

// 予定（アポ）に、立ち上げたSF商談（Opportunity）をひも付ける。以後は会社名検索をせず、このIDで直接見る。
export async function setApoOppLink(slug, { oppId, name = "", stage = "", by = "", botId = null, title = null, company = null } = {}) {
  if (!pool || !slug || !oppId) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO sf_autolaunch (slug, bot_id, title, company, ok, reason, opp_id, opp_name, opp_stage, linked_at, linked_by, tried_at)
       VALUES ($1,$2,$3,$4,true,'linked',$5,$6,$7, now(), $8, now())
       ON CONFLICT (slug) DO UPDATE SET
         ok=true, opp_id=$5, opp_name=$6, opp_stage=$7, linked_at=now(), linked_by=$8,
         bot_id=COALESCE($2, sf_autolaunch.bot_id),
         title=COALESCE($3, sf_autolaunch.title),
         company=COALESCE($4, sf_autolaunch.company)
       RETURNING *`,
      [slug, botId, title, company, oppId, name || null, stage || null, by || null]);
    return rows[0];
  } catch (e) { console.error("[db] setApoOppLink", e.message); return null; }
}

// ひも付けを外す（IDだけ消す。会社名検索のフォールバックに戻る）
export async function clearApoOppLink(slug) {
  if (!pool || !slug) return;
  try {
    await pool.query(`UPDATE sf_autolaunch SET opp_id=NULL, opp_name=NULL, opp_stage=NULL, linked_at=NULL WHERE slug=$1`, [slug]);
  } catch (e) { console.error("[db] clearApoOppLink", e.message); }
}

// ===== 会社（商談履歴のカード）→ SF商談 の手動ひも付け =====
export async function setCompanySfLink(normKey, { oppId, name = "", stage = "", company = "", by = "" } = {}) {
  if (!pool || !normKey || !oppId) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO company_sf_link (norm_key, company, opp_id, opp_name, opp_stage, linked_by, linked_at)
       VALUES ($1,$2,$3,$4,$5,$6, now())
       ON CONFLICT (norm_key) DO UPDATE SET company=$2, opp_id=$3, opp_name=$4, opp_stage=$5, linked_by=$6, linked_at=now()
       RETURNING *`,
      [normKey, company || null, oppId, name || null, stage || null, by || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setCompanySfLink", e.message); return null; }
}
export async function clearCompanySfLink(normKey) {
  if (!pool || !normKey) return;
  try { await pool.query(`DELETE FROM company_sf_link WHERE norm_key=$1`, [normKey]); }
  catch (e) { console.error("[db] clearCompanySfLink", e.message); }
}
export async function getCompanySfLinks(normKeys) {
  if (!pool || !Array.isArray(normKeys) || !normKeys.length) return {};
  try {
    const { rows } = await pool.query(
      `SELECT norm_key, company, opp_id, opp_name, opp_stage FROM company_sf_link WHERE norm_key = ANY($1::text[])`, [normKeys]);
    const out = {};
    for (const r of rows) out[r.norm_key] = r;
    return out;
  } catch (e) { console.error("[db] getCompanySfLinks", e.message); return {}; }
}

// 立ち上げたときに分かったステージ名などを、ひも付けに反映（表示を最新に保つ）
export async function refreshApoOppMeta(slug, { name = "", stage = "" } = {}) {
  if (!pool || !slug) return;
  try {
    await pool.query(`UPDATE sf_autolaunch SET opp_name=COALESCE($2, opp_name), opp_stage=COALESCE($3, opp_stage) WHERE slug=$1`,
      [slug, name || null, stage || null]);
  } catch {}
}

// 会社名から、kinbotが立ち上げた記録を引く。
// Salesforce側で見つからなくても、立ち上げ済みだと分かるようにするため。
// 直近の自動立ち上げの結果（診断で使う）
// 自動で立ち上げられなかったものを一覧にする。
// 通知を追いかけなくても、ここを見れば取りこぼしが分かるようにする。
export async function pendingAutolaunch({ limit = 200, includeDone = false } = {}) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT a.*, s.start_time, s.current_owner, s.client_email, s.business, s.excluded
         FROM sf_autolaunch a
         LEFT JOIN smart_links s ON s.slug = a.slug
        WHERE ${includeDone ? "true" : "NOT a.ok"}
          AND COALESCE(s.excluded, false) = false
        ORDER BY a.tried_at DESC
        LIMIT $1`, [limit]);
    return rows;
  } catch (e) { console.error("[db] pendingAutolaunch", e.message); return []; }
}

// SF立ち上げの成功・失敗を数えて、エラー率を出す（分析の利用状況に出す）。
// 同じslugは最後の試行だけを見る（何度も試したものを二重に数えない）。
export async function sfLaunchStats(days = 14) {
  if (!pool) return { total: 0, ok: 0, error: 0, errorRate: 0, reasons: [] };
  try {
    const { rows } = await pool.query(
      `WITH latest AS (
         SELECT DISTINCT ON (slug) slug, ok, reason, tried_at
         FROM sf_autolaunch
         WHERE tried_at >= now() - ($1 || ' days')::interval
         ORDER BY slug, tried_at DESC
       )
       SELECT ok, reason FROM latest`, [String(days)]);
    const total = rows.length;
    const ok = rows.filter((r) => r.ok).length;
    const error = total - ok;
    const reasonCount = {};
    for (const r of rows) if (!r.ok) {
      const k = String(r.reason || "その他");
      reasonCount[k] = (reasonCount[k] || 0) + 1;
    }
    const reasons = Object.entries(reasonCount).sort((a, b) => b[1] - a[1])
      .map(([reason, n]) => ({ reason, n }));
    return { total, ok, error, errorRate: total ? Math.round((error / total) * 1000) / 10 : 0, reasons };
  } catch (e) { console.error("[db] sfLaunchStats", e.message); return { total: 0, ok: 0, error: 0, errorRate: 0, reasons: [] }; }
}

export async function listAutolaunch(limit = 20) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT * FROM sf_autolaunch ORDER BY tried_at DESC LIMIT $1`, [limit]);
    return rows;
  } catch { return []; }
}

export async function autolaunchByCompanies(names) {
  if (!pool || !Array.isArray(names) || !names.length) return {};
  const core = (v) => String(v || "")
    .replace(/(株式会社|有限会社|合同会社|合資会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|医療法人|学校法人|社会福祉法人|㈱|\(株\)|（株）)/g, "")
    .replace(/[\s　]/g, "").trim();
  try {
    const { rows } = await pool.query(
      `SELECT * FROM sf_autolaunch WHERE ok AND opp_id IS NOT NULL ORDER BY tried_at DESC LIMIT 500`);
    const out = {};
    for (const r of rows) {
      const k = core(r.company);
      if (k && !out[k]) out[k] = r;
    }
    return out;
  } catch { return {}; }
}

export async function autolaunchForSlugs(slugs) {
  if (!pool || !Array.isArray(slugs) || !slugs.length) return {};
  try {
    const { rows } = await pool.query(`SELECT * FROM sf_autolaunch WHERE slug = ANY($1::text[])`, [slugs]);
    const out = {};
    for (const r of rows) out[r.slug] = r;
    return out;
  } catch { return {}; }
}

// ===== 資料の閲覧トラッキング =====
export async function addDocFile({ name, filename, mime, buf, uploadedBy, isTemplate = true }) {
  if (!pool || !buf) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO doc_files (name, filename, mime, bytes, size, uploaded_by, is_template)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, name, filename, mime, size, active, is_template, created_at`,
      [String(name || filename || "資料").slice(0, 200), filename || null,
       mime || "application/pdf", buf, buf.length, uploadedBy || null, !!isTemplate]);
    return rows[0];
  } catch (e) { console.error("[db] addDocFile", e.message); return null; }
}

// 大きい資料（中身はドライブ）を登録する
export async function addDocFileDrive({ name, filename, mime, size, driveFileId, driveOwner, uploadedBy, isTemplate = true }) {
  if (!pool || !driveFileId) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO doc_files (name, filename, mime, bytes, size, uploaded_by, is_template, drive_file_id, drive_owner)
       VALUES ($1,$2,$3,NULL,$4,$5,$6,$7,$8) RETURNING id, name, filename, mime, size, active, is_template, created_at`,
      [String(name || filename || "資料").slice(0, 200), filename || null, mime || "application/octet-stream",
       Number(size) || 0, uploadedBy || null, !!isTemplate, driveFileId, driveOwner || uploadedBy || null]);
    return rows[0];
  } catch (e) { console.error("[db] addDocFileDrive", e.message); return null; }
}

// 一覧では中身（bytes）を返さない。重いので。
// 資料の一覧。
//   owner を渡すと「自分が入れたもの＋チームに共有されているもの」だけを返す。
//   all=true なら全部（管理用）。
export async function listDocFiles({ owner = "", all = false } = {}) {
  if (!pool) return [];
  try {
    const p = [];
    let where = "1=1";
    if (owner && !all) {
      p.push(String(owner).toLowerCase());
      where = `(lower(COALESCE(f.uploaded_by,'')) = $${p.length} OR COALESCE(f.shared,true) = true)`;
    }
    const { rows } = await pool.query(
      `SELECT f.id, f.name, f.filename, f.mime, f.size, f.active, f.uploaded_by, f.shared, f.standing, f.is_template, f.created_at,
              (SELECT count(*) FROM doc_links l WHERE l.doc_id = f.id) AS links,
              (SELECT count(*) FROM doc_views v JOIN doc_links l ON l.id = v.link_id
                WHERE l.doc_id = f.id) AS views
         FROM doc_files f
        WHERE ${where}
        ORDER BY f.active DESC, f.standing DESC, f.created_at DESC`, p);
    return rows;
  } catch { return []; }
}

// 資料の大きさ（バイト）をまとめて返す。25MB を超える資料を送るURLだけ期限を付けるために使う（2026-12-09 田中さん）
export async function docSizesOf(ids) {
  if (!pool || !ids || !ids.length) return [];
  try {
    const { rows } = await pool.query(`SELECT id, COALESCE(size,0)::bigint AS size FROM doc_files WHERE id = ANY($1::int[])`, [ids]);
    return rows.map((r) => ({ id: r.id, size: Number(r.size) || 0 }));
  } catch { return []; }
}

export async function getDocBytes(id) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(`SELECT name, filename, mime, bytes, size, drive_file_id, drive_owner FROM doc_files WHERE id=$1`, [id]);
    return rows[0] || null;
  } catch { return null; }
}

// 資料の名前を変える（文字化けを直すときにも使う）
export async function renameDocFile(id, name) {
  if (!pool || !id || !name) return;
  try { await pool.query(`UPDATE doc_files SET name=$2, filename=$2 WHERE id=$1`, [id, String(name).slice(0, 200)]); }
  catch (e) { console.error("[db] renameDocFile", e.message); }
}

export async function setDocActive(id, active) {
  if (!pool) return;
  try { await pool.query(`UPDATE doc_files SET active=$2 WHERE id=$1`, [id, !!active]); } catch {}
}
export async function deleteDocFile(id) {
  if (!pool) return;
  try { await pool.query(`DELETE FROM doc_files WHERE id=$1`, [id]); } catch {}
}

// 宛先ごとのリンクをまとめて発行する
export async function addDocLinks(docId, rows, owner, opt = {}) {
  if (!pool || !docId || !Array.isArray(rows) || !rows.length) return [];
  const out = [];
  // 期限・合言葉・お名前確認（指定がなければ今まで通り）
  const expires = opt.expiresAt || null;
  const passHash = opt.pass ? hashPass(opt.pass) : null;
  const askName = !!opt.askName;
  for (const r of rows) {
    const slug = randomSlug(12);   // 当てられにくいよう長めにする
    try {
      const { rows: ins } = await pool.query(
        `INSERT INTO doc_links (slug, doc_id, company, contact, email, owner, note,
                                expires_at, pass_hash, ask_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [slug, docId, (r.company || "").slice(0, 200) || null, (r.contact || "").slice(0, 100) || null,
         (r.email || "").slice(0, 200) || null, owner || null, (r.note || "").slice(0, 300) || null,
         expires, passHash, askName]);
      out.push(ins[0]);
    } catch (e) { console.error("[db] addDocLinks", e.message); }
  }
  return out;
}

// 合言葉はそのまま持たず、変換して保存する
export function hashPass(pw) {
  const salt = crypto.randomBytes(16).toString("hex");
  const h = crypto.scryptSync(String(pw), salt, 32).toString("hex");
  return `s1:${salt}:${h}`;
}
export function checkPass(pw, stored) {
  try {
    const [v, salt, h] = String(stored || "").split(":");
    if (v !== "s1" || !salt || !h) return false;
    const t = crypto.scryptSync(String(pw), salt, 32).toString("hex");
    return crypto.timingSafeEqual(Buffer.from(t, "hex"), Buffer.from(h, "hex"));
  } catch { return false; }
}

// 見た人が名乗ってくれた内容を控える
export async function setViewerIdentity(viewId, name, email) {
  if (!pool || !viewId) return false;
  try {
    await pool.query(`UPDATE doc_views SET viewer_name=$2, viewer_email=$3 WHERE id=$1`,
      [viewId, String(name || "").slice(0, 100) || null, String(email || "").slice(0, 200) || null]);
    return true;
  } catch (e) { console.error("[db] setViewerIdentity", e.message); return false; }
}

function randomSlug(n = 10) {
  const c = "abcdefghijkmnpqrstuvwxyz23456789";
  let s = "";
  for (let i = 0; i < n; i++) s += c[Math.floor(Math.random() * c.length)];
  return s;
}

// 一覧。閲覧回数・合計秒数・最終閲覧・最大ページ・開封・クリックをまとめて出す。
// 会社名から、その会社向けに発行ずみの資料URLを引く。
// 御礼メールに差し込むときに使う。
export async function docLinksForCompany(company, limit = 5) {
  if (!pool || !company) return [];
  const core = (v) => String(v || "")
    .replace(/(株式会社|有限会社|合同会社|合資会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|医療法人|学校法人|社会福祉法人|㈱|\(株\)|（株）)/g, "")
    .replace(/[\s　]/g, "").trim();
  try {
    const { rows } = await pool.query(
      `SELECT l.*, f.name AS doc_name
         FROM doc_links l JOIN doc_files f ON f.id = l.doc_id
        WHERE NOT l.revoked
        ORDER BY l.created_at DESC LIMIT 500`);
    const key = core(company);
    if (!key) return [];
    return rows
      .filter((r) => { const c = core(r.company); return c && (c.includes(key) || key.includes(c)); })
      .slice(0, limit);
  } catch (e) { console.error("[db] docLinksForCompany", e.message); return []; }
}

// この会社あての宛先（メールアドレス）を探す。
// 御礼メールの「宛先」を自動で入れるために使う。
//   1. アポの記録（カレンダーのゲスト・説明欄から取ったもの）
//   2. 資料URLを発行したときの宛先
export async function clientEmailForCompany(company) {
  if (!pool || !company) return null;
  const core = (v) => String(v || "")
    .replace(/(株式会社|有限会社|合同会社|合資会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|医療法人|学校法人|社会福祉法人|㈱|\(株\)|（株）)/g, "")
    .replace(/[\s　]/g, "").trim();
  const key = core(company);
  if (!key || key.length < 2) return null;
  try {
    const { rows } = await pool.query(
      `SELECT label, client_email, client_name, updated_at
         FROM smart_links
        WHERE COALESCE(client_email,'') <> '' AND NOT COALESCE(excluded,false)
        ORDER BY updated_at DESC LIMIT 500`);
    for (const r of rows) {
      const c = core(String(r.label || "").replace(/【[^】]*】/g, "").split(/[／\/|]/)[0]);
      if (c && (c.includes(key) || key.includes(c))) {
        return { email: r.client_email, name: r.client_name || "", source: "アポの記録" };
      }
    }
  } catch {}
  try {
    const { rows } = await pool.query(
      `SELECT company, contact, email FROM doc_links
        WHERE COALESCE(email,'') <> '' AND NOT revoked
        ORDER BY created_at DESC LIMIT 500`);
    for (const r of rows) {
      const c = core(r.company);
      if (c && (c.includes(key) || key.includes(c))) {
        return { email: r.email, name: r.contact || "", source: "資料URLの宛先" };
      }
    }
  } catch {}
  return null;
}

// 資料を「自分だけ」「チームに共有」に切り替える
// メルマガ用の「みんな共通のURL」を1本だけ用意する。
// すでにあれば、それを使い回す（同じ資料に何本も作らない）。
export async function getOrCreateSharedLink(docId, owner) {
  if (!pool || !docId) return null;
  try {
    const { rows: found } = await pool.query(
      `SELECT * FROM doc_links
        WHERE doc_id = $1 AND shared_link = true AND NOT revoked
        ORDER BY created_at LIMIT 1`, [docId]);
    if (found[0]) return found[0];
    const slug = Math.random().toString(36).slice(2, 10);
    const { rows } = await pool.query(
      `INSERT INTO doc_links (slug, doc_id, company, contact, email, owner, shared_link)
       VALUES ($1,$2,'（メルマガ用の共通URL）','','',$3,true) RETURNING *`,
      [slug, docId, owner || null]);
    return rows[0] || null;
  } catch (e) {
    // 列がまだ無いときは、その場で足してからもう一度試す
    if (/shared_link/.test(e.message)) {
      try {
        await pool.query(`ALTER TABLE doc_links ADD COLUMN IF NOT EXISTS shared_link BOOLEAN NOT NULL DEFAULT false`);
        const slug = Math.random().toString(36).slice(2, 10);
        const { rows } = await pool.query(
          `INSERT INTO doc_links (slug, doc_id, company, contact, email, owner, shared_link)
           VALUES ($1,$2,'（メルマガ用の共通URL）','','',$3,true) RETURNING *`,
          [slug, docId, owner || null]);
        return rows[0] || null;
      } catch (e2) { console.error("[db] getOrCreateSharedLink(再)", e2.message); return null; }
    }
    console.error("[db] getOrCreateSharedLink", e.message);
    return null;
  }
}

// 共通URLで開いた人を記録する
// 共通URLを、誰が開いたかの一覧
export async function listSharedViewers(linkId, limit = 500) {
  if (!pool || !linkId) return [];
  try {
    const { rows } = await pool.query(
      `SELECT COALESCE(NULLIF(viewer_email,''), '（名乗りなし）') AS 相手,
              max(viewer_name) AS 名前,
              count(*) AS 回数,
              sum(COALESCE(seconds,0)) AS 秒,
              max(COALESCE(max_page,0)) AS 到達,
              max(started_at) AS 最後
         FROM doc_views
        WHERE link_id = $1
        GROUP BY 1
        ORDER BY 最後 DESC
        LIMIT $2`, [linkId, limit]);
    return rows;
  } catch (e) { console.error("[db] listSharedViewers", e.message); return []; }
}

export async function setViewerInfo(viewId, { email, name } = {}) {
  if (!pool || !viewId) return null;
  try {
    await pool.query(
      `UPDATE doc_views SET viewer_email = COALESCE(NULLIF($2,''), viewer_email),
                            viewer_name  = COALESCE(NULLIF($3,''), viewer_name)
        WHERE id = $1`,
      [viewId, String(email || "").trim(), String(name || "").trim()]);
    return true;
  } catch (e) { console.error("[db] setViewerInfo", e.message); return null; }
}

export async function setDocShared(id, shared) {
  if (!pool || !id) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE doc_files SET shared = $2 WHERE id = $1 RETURNING id, name, shared`,
      [id, !!shared]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setDocShared", e.message); return null; }
}

// 資料の区分（常時=true／会社ごと=false）を切り替える。並び順・分類にのみ使う。
export async function setDocStanding(id, standing) {
  if (!pool || !id) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE doc_files SET standing = $2 WHERE id = $1 RETURNING id, name, standing`,
      [id, !!standing]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setDocStanding", e.message); return null; }
}

export async function listDocLinks({ docId = 0, onlyViewed = false, limit = 500 } = {}) {
  if (!pool) return [];
  try {
    const p = [];
    let where = "NOT l.revoked";
    if (docId) { p.push(docId); where += ` AND l.doc_id = $${p.length}`; }
    p.push(limit);
    const { rows } = await pool.query(
      `SELECT l.*, f.name AS doc_name,
              COALESCE(v.cnt,0)      AS view_count,
              COALESCE(v.secs,0)     AS total_seconds,
              COALESCE(v.max_page,0) AS max_page,
              v.last_at,
              COALESCE(e.opens,0)    AS opens,
              COALESCE(e.clicks,0)   AS clicks,
              COALESCE(e.downloads,0) AS downloads
         FROM doc_links l
         JOIN doc_files f ON f.id = l.doc_id
         LEFT JOIN (SELECT link_id, count(*) cnt, sum(seconds) secs,
                           max(max_page) max_page, max(last_at) last_at
                      FROM doc_views GROUP BY link_id) v ON v.link_id = l.id
         LEFT JOIN (SELECT link_id,
                           count(*) FILTER (WHERE kind='open')  opens,
                           count(*) FILTER (WHERE kind='click') clicks,
                           count(*) FILTER (WHERE kind='download') downloads
                      FROM doc_events GROUP BY link_id) e ON e.link_id = l.id
        WHERE ${where}
        ORDER BY v.last_at DESC NULLS LAST, l.created_at DESC
        LIMIT $${p.length}`, p);
    return onlyViewed ? rows.filter((r) => +r.view_count > 0) : rows;
  } catch (e) { console.error("[db] listDocLinks", e.message); return []; }
}

// 商談履歴と同じ並べ方で商談を出し、各商談の会社に発行ずみの資料を「初回(常時)/会社ごと」に分けて添える。
// 会社名は account が空なら商談名(title)から companyFromTitle() で推定。突き合わせは normCompanyKey。
export async function listDealDocTracking({ owner = "", isAdmin = false, q = "", limit = 80 } = {}) {
  if (!pool) return [];
  try {
    const hasTranscript = `((jsonb_typeof(m.transcript)='array' AND jsonb_array_length(m.transcript) > 0) OR m.imported_at IS NOT NULL)`;
    const conds = [hasTranscript];
    const vals = [];
    if (!isAdmin && owner) {
      vals.push(owner);
      conds.push(`(m.owner=$${vals.length} OR m.owner IS NULL OR m.owner='')`);
    }
    if (q) {
      vals.push("%" + q + "%");
      conds.push(`(COALESCE(m.title,'') ILIKE $${vals.length} OR COALESCE(m.account,'') ILIKE $${vals.length})`);
    }
    const lim = Math.min(Math.max(parseInt(limit, 10) || 80, 1), 300);
    const { rows: mtgs } = await pool.query(
      `SELECT m.bot_id, m.title, m.owner, u.name AS owner_name, m.created_at,
              COALESCE(m.account,'') AS account, m.round_no, m.phase
         FROM meetings m LEFT JOIN users u ON u.email = m.owner
        WHERE ${conds.join(" AND ")}
        ORDER BY m.created_at DESC
        LIMIT ${lim}`, vals);
    if (!mtgs.length) return [];
    const lp = [];
    let lwhere = "NOT l.revoked";   // 「使わない」にした資料でも、送った記録・閲覧の記録は商談ごとに出す（2026-11-02）
    if (owner && !isAdmin) {
      lp.push(String(owner).toLowerCase());
      lwhere += ` AND (lower(COALESCE(f.uploaded_by,'')) = $${lp.length} OR COALESCE(f.shared,true) = true)`;
    }
    const { rows: links } = await pool.query(
      `SELECT l.slug, l.doc_id, l.company, l.contact, l.email, l.created_at, l.expires_at,
              f.name AS doc_name, COALESCE(f.standing,false) AS standing,
              COALESCE(v.cnt,0) AS view_count, COALESCE(v.secs,0) AS total_seconds,
              COALESCE(v.max_page,0) AS max_page, v.last_at AS viewed_at
         FROM doc_links l
         JOIN doc_files f ON f.id = l.doc_id
         LEFT JOIN (SELECT link_id, count(*) cnt, sum(seconds) secs,
                           max(max_page) max_page, max(last_at) last_at
                      FROM doc_views GROUP BY link_id) v ON v.link_id = l.id
        WHERE ${lwhere}
        ORDER BY l.created_at DESC
        LIMIT 5000`, lp);
    const byKey = new Map();
    for (const l of links) {
      const k = normCompanyKey(l.company);
      if (!k) continue;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(l);
    }
    return mtgs.map((m) => {
      const company = (m.account && m.account.trim()) || companyFromTitle(m.title);
      const ls = byKey.get(normCompanyKey(company)) || [];
      return {
        bot_id: m.bot_id,
        title: m.title || "(無題)",
        company,
        owner_name: m.owner_name || "",
        created_at: m.created_at,
        round_no: m.round_no,
        standing: ls.filter((x) => x.standing),
        per_company: ls.filter((x) => !x.standing),
      };
    });
  } catch (e) { console.error("[db] listDealDocTracking", e.message); return []; }
}

export async function getDocLink(slug) {
  if (!pool || !slug) return null;
  try {
    const { rows } = await pool.query(
      `SELECT l.*, f.name AS doc_name, f.mime, f.filename
         FROM doc_links l JOIN doc_files f ON f.id = l.doc_id
        WHERE l.slug = $1 AND NOT l.revoked`, [slug]);   // 「使わない」にした資料も、発行済みのURLからは開ける（一覧から隠すだけ）（2026-11-02）
    return rows[0] || null;
  } catch { return null; }
}

export async function revokeDocLink(id) {
  if (!pool) return;
  try { await pool.query(`UPDATE doc_links SET revoked=true WHERE id=$1`, [id]); } catch {}
}

// 発行したURLと、その閲覧の記録をまるごと消す。
// 一覧から消えるだけでなく、そのURLも開けなくなる。
// （doc_views／doc_events は ON DELETE CASCADE で一緒に消える）
export async function deleteDocLink(id) {
  if (!pool || !id) return { deleted: 0 };
  try {
    const { rowCount } = await pool.query(`DELETE FROM doc_links WHERE id = $1`, [id]);
    return { deleted: rowCount };
  } catch (e) { console.error("[db] deleteDocLink", e.message); return { deleted: 0 }; }
}

// 閲覧・開封の記録だけを消す（URLはそのまま使える）
export async function clearDocLinkHistory(id) {
  if (!pool || !id) return { views: 0, events: 0 };
  try {
    const a = await pool.query(`DELETE FROM doc_views WHERE link_id = $1`, [id]);
    const b = await pool.query(`DELETE FROM doc_events WHERE link_id = $1`, [id]);
    return { views: a.rowCount, events: b.rowCount };
  } catch (e) { console.error("[db] clearDocLinkHistory", e.message); return { views: 0, events: 0 }; }
}

// 閲覧を開始する（1回の閲覧＝1行）
export async function startDocView(linkId, { ua, referrer, ipHash } = {}) {
  if (!pool || !linkId) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO doc_views (link_id, ua, referrer, ip_hash) VALUES ($1,$2,$3,$4) RETURNING *`,
      [linkId, (ua || "").slice(0, 300), (referrer || "").slice(0, 300), ipHash || null]);
    return rows[0];
  } catch (e) { console.error("[db] startDocView", e.message); return null; }
}

// 数秒おきに進捗を上書きする
export async function beatDocView(viewId, { seconds, maxPage, pages }) {
  if (!pool || !viewId) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE doc_views
          SET seconds = GREATEST(seconds, $2),
              max_page = GREATEST(max_page, $3),
              pages = $4::jsonb,
              last_at = now()
        WHERE id = $1 RETURNING *`,
      [viewId, Math.max(0, Math.min(60 * 60 * 6, parseInt(seconds, 10) || 0)),
       Math.max(0, parseInt(maxPage, 10) || 0), JSON.stringify(pages || {})]);
    return rows[0] || null;
  } catch (e) { console.error("[db] beatDocView", e.message); return null; }
}

export async function endDocView(viewId) {
  if (!pool || !viewId) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE doc_views SET ended = true, last_at = now() WHERE id = $1 RETURNING *`, [viewId]);
    return rows[0] || null;
  } catch { return null; }
}

// 閉じる合図が届かなかった閲覧を拾う（タブごと落ちた場合など）。
// しばらく進捗が来ていないものは、終わったとみなす。
export async function staleDocViews(idleSeconds = 90) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT v.*, l.slug FROM doc_views v JOIN doc_links l ON l.id = v.link_id
        WHERE NOT v.notified AND NOT v.ended
          AND v.last_at < now() - ($1 || ' seconds')::interval
        LIMIT 50`, [String(Math.max(30, idleSeconds))]);
    return rows;
  } catch { return []; }
}

export async function markDocViewNotified(viewId) {
  if (!pool) return;
  try { await pool.query(`UPDATE doc_views SET notified=true WHERE id=$1`, [viewId]); } catch {}
}

// この宛先が、これまで何回この資料を見たか（今回を除く）と、
// 前回いつ見たかを返す。通知の文言を変えるために使う。
// 短すぎる閲覧（開いてすぐ閉じた分）は数えない。
export async function priorDocViews(linkId, currentViewId, minSeconds = 20) {
  if (!pool || !linkId) return { count: 0, lastAt: null };
  try {
    const { rows } = await pool.query(
      `SELECT count(*)::int AS cnt,
              max(COALESCE(last_at, started_at)) AS last_at
         FROM doc_views
        WHERE link_id = $1 AND id <> $2 AND seconds >= $3`,
      [linkId, currentViewId || 0, Math.max(0, parseInt(minSeconds, 10) || 0)]);
    return { count: rows[0]?.cnt || 0, lastAt: rows[0]?.last_at || null };
  } catch (e) { console.error("[db] priorDocViews", e.message); return { count: 0, lastAt: null }; }
}

export async function addDocEvent(linkId, kind, { url, ua } = {}) {
  if (!pool || !linkId) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO doc_events (link_id, kind, url, ua) VALUES ($1,$2,$3,$4) RETURNING *`,
      [linkId, String(kind).slice(0, 20), (url || "").slice(0, 600) || null, (ua || "").slice(0, 300)]);
    return rows[0];
  } catch { return null; }
}

// 1件のリンクの詳しい記録（閲覧ごとの明細）
export async function docLinkDetail(slug) {
  if (!pool || !slug) return null;
  try {
    const link = await getDocLink(slug);
    if (!link) return null;
    const { rows: views } = await pool.query(
      `SELECT * FROM doc_views WHERE link_id=$1 ORDER BY started_at DESC LIMIT 50`, [link.id]);
    const { rows: events } = await pool.query(
      `SELECT * FROM doc_events WHERE link_id=$1 ORDER BY at DESC LIMIT 100`, [link.id]);
    return { link, views, events };
  } catch { return null; }
}

// ===== 次回アクション（やることリスト） =====
export const NEXT_ACTION_KINDS = [
  "電話", "メール", "再商談", "資料送付", "見積提出", "社内確認", "稟議待ち", "その他",
];

export async function addNextAction({ botId, company, title, kind, content, dueDate, owner }) {
  if (!pool || !kind || !content) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO next_actions (bot_id, company, title, kind, content, due_date, owner)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [botId || null, company || null, title || null, String(kind).slice(0, 40),
       String(content).slice(0, 1000), dueDate || null, owner || null]);
    return rows[0];
  } catch (e) { console.error("[db] addNextAction", e.message); return null; }
}

export async function listNextActions({ company = "", botId = "", owner = "", onlyOpen = false, limit = 200 } = {}) {
  if (!pool) return [];
  try {
    const w = [], p = [];
    if (company) { p.push(company); w.push(`company = $${p.length}`); }
    if (botId) { p.push(botId); w.push(`bot_id = $${p.length}`); }
    if (owner) { p.push(owner); w.push(`owner = $${p.length}`); }
    if (onlyOpen) w.push("NOT done");
    p.push(limit);
    const { rows } = await pool.query(
      `SELECT * FROM next_actions
        ${w.length ? "WHERE " + w.join(" AND ") : ""}
        ORDER BY done, due_date NULLS LAST, created_at DESC
        LIMIT $${p.length}`, p);
    return rows;
  } catch (e) { console.error("[db] listNextActions", e.message); return []; }
}

// チェックの入り／外しで完了・未完了を切り替える
export async function setNextActionDone(id, done, by) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE next_actions
          SET done = $2,
              done_at = CASE WHEN $2 THEN now() ELSE NULL END,
              done_by = CASE WHEN $2 THEN $3 ELSE NULL END
        WHERE id = $1 RETURNING *`, [id, !!done, by || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setNextActionDone", e.message); return null; }
}

export async function deleteNextAction(id) {
  if (!pool) return;
  try { await pool.query(`DELETE FROM next_actions WHERE id=$1`, [id]); } catch {}
}

// ===== かささぎ =====
// 答えられなかった質問をためる
export async function addUnanswered({ botId, title, askedBy, question }) {
  if (!pool || !question) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO kasasagi_unanswered (bot_id, title, asked_by, question)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [botId || null, title || null, askedBy || null, String(question).slice(0, 1000)]);
    return rows[0];
  } catch (e) { console.error("[db] addUnanswered", e.message); return null; }
}

export async function listUnanswered({ onlyOpen = false, limit = 200 } = {}) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT * FROM kasasagi_unanswered
        ${onlyOpen ? "WHERE answered_at IS NULL" : ""}
        ORDER BY answered_at NULLS FIRST, created_at DESC LIMIT $1`, [limit]);
    return rows;
  } catch { return []; }
}

export async function answerUnanswered(id, { answer, answeredBy }) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE kasasagi_unanswered SET answer=$2, answered_by=$3, answered_at=now()
        WHERE id=$1 RETURNING *`,
      [id, String(answer || "").slice(0, 4000), answeredBy || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] answerUnanswered", e.message); return null; }
}

// 言ってはいけない語で止めた記録
export async function addBlocked({ botId, word, text }) {
  if (!pool) return;
  try {
    await pool.query(`INSERT INTO kasasagi_blocked (bot_id, word, text) VALUES ($1,$2,$3)`,
      [botId || null, word || null, String(text || "").slice(0, 1000)]);
  } catch {}
}
export async function listBlocked(limit = 100) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT * FROM kasasagi_blocked ORDER BY created_at DESC LIMIT $1`, [limit]);
    return rows;
  } catch { return []; }
}

// 商談ごとの記録（営業へのフィードバックと次アクション）
export async function saveKasasagiReport(r) {
  if (!pool || !r?.botId) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO kasasagi_reports (bot_id, title, owner, feedback, next_action, spoken, answered, unanswered)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (bot_id) DO UPDATE SET title=$2, owner=$3, feedback=$4, next_action=$5,
         spoken=$6, answered=$7, unanswered=$8
       RETURNING *`,
      [r.botId, r.title || null, r.owner || null, r.feedback || null, r.nextAction || null,
       r.spoken || 0, r.answered || 0, r.unanswered || 0]);
    return rows[0];
  } catch (e) { console.error("[db] saveKasasagiReport", e.message); return null; }
}
export async function getKasasagiReport(botId) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM kasasagi_reports WHERE bot_id=$1`, [botId]);
    return rows[0] || null;
  } catch { return null; }
}

// かささぎが商談で使ってよいナレッジだけを返す
export async function knowledgeForKasasagi(limit = 40) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT id, title, category, body FROM knowledge
        WHERE COALESCE(visibility,'both') IN ('both','kasasagi')
        ORDER BY updated_at DESC NULLS LAST, id DESC LIMIT $1`, [limit]);
    return rows;
  } catch { return []; }
}

// ===== メンバー管理 =====
// 役割: closer（クローザー）／inside（インサイド＝アポ獲得）／fallback（予備）／cs（CS＝カスタマーサクセス）
// kincall だけ … kincall以外の画面に入れない人（DOC のインターン生など）
// mochicall … MOCHICALL（SHOBO の架電）だけを使う人（MOCHICA のインターン生）（2026-11-23 田中さん「kincall は DOC だけだから、MOCHICALL だけを入れて」）
// cs … CS連携（回収MTG）の担当になれる人。割り振り・均等化には入らない
export const MEMBER_ROLES = ["closer", "inside", "fallback", "cs", "kincall", "mochicall"];
export const MEMBER_BUSINESSES = ["DOC", "MOCHICA"];

function normRoles(v) {
  const a = Array.isArray(v) ? v : [];
  return MEMBER_ROLES.filter((r) => a.includes(r));
}
function normBusinesses(v) {
  const a = Array.isArray(v) ? v : [];
  return MEMBER_BUSINESSES.filter((b) => a.includes(b));
}

// 事業ごとに分ける役割（kincallだけ は事業に関係ないので roles のまま持つ）
const BIZ_ROLE_KEYS = ["closer", "inside", "fallback", "cs"];
function normBizRoles(v, businesses) {
  const src = (v && typeof v === "object" && !Array.isArray(v)) ? v : {};
  const out = {};
  for (const b of businesses) {
    if (!Array.isArray(src[b])) continue;
    out[b] = BIZ_ROLE_KEYS.filter((r) => src[b].includes(r));
  }
  return out;
}

// その人の「ある事業での役割」を返す。
//   ・その事業に入っていない人 … 役割なし（MOCHICA だけの人を DOC の報告に入れないため）
//   ・事業ごとの役割を保存してある人 … それを使う
//   ・まだ分けて保存していない人 … これまでの roles をそのまま使う（今までと同じ動き）
//   ・事業が未設定の人 … これまでどおり、どの事業でも roles を使う
export function memberRolesFor(m, biz) {
  if (!m) return [];
  const b = Array.isArray(m.businesses) ? m.businesses : [];
  if (b.length && !b.includes(biz)) return [];
  const br = (m.biz_roles && typeof m.biz_roles === "object") ? m.biz_roles : {};
  if (Array.isArray(br[biz])) return br[biz];
  return (Array.isArray(m.roles) ? m.roles : []).filter((r) => BIZ_ROLE_KEYS.includes(r));
}
export function memberHasRole(m, role, biz) {
  return memberRolesFor(m, biz).includes(role);
}

// 署名・Zoom情報として保存する項目。想定外のキーは捨てる。
// 姓は名前から自動で判定する。自動判定が合わないときだけ shortName で上書きする。
// Zoomの情報は「設定 → 登録リンク」（myZoomLink）から取るので持たない。
export const MEMBER_PROFILE_FIELDS = [
  "shortName",   // 姓の上書き（空欄なら名前から自動で判定する）
  "nameRoman",   // ローマ字（例：Kinya Tanaka）
  "phone",       // 電話番号
  "dept",        // 部署（例：事業統括本部 事業開発部）
  "unit",        // ユニット・グループ（例：DOCユニット FSグループ）
  "docSignature", // 資料送付メールの署名（本人が手で書いたもの。空ならメンバー管理の項目から作る）（2026-11-20 田中さん）
];
function normProfile(v) {
  const src = (v && typeof v === "object") ? v : {};
  const out = {};
  for (const k of MEMBER_PROFILE_FIELDS) {
    const val = String(src[k] == null ? "" : src[k]).trim();
    // 署名は何行にもなるので長めに持つ
    if (val) out[k] = val.slice(0, k === "docSignature" ? 2000 : 300);
  }
  return out;
}

// 本人が自分の資料送付の署名だけを書きかえる（メンバー管理のほかの項目にはさわらない）。空なら消す＝自動の署名に戻す
export async function setMemberDocSignature(email, text) {
  if (!pool || !email) return false;
  const v = String(text || "").replace(/\r\n/g, "\n").trim().slice(0, 2000);
  const { rowCount } = await pool.query(
    v ? `UPDATE members SET profile = COALESCE(profile, '{}'::jsonb) || jsonb_build_object('docSignature', $2::text), updated_at = now() WHERE lower(email) = lower($1)`
      : `UPDATE members SET profile = COALESCE(profile, '{}'::jsonb) - 'docSignature', updated_at = now() WHERE lower(email) = lower($1)`,
    v ? [email, v] : [email]);
  return rowCount > 0;
}

// メールの差し込みに使うため、メールアドレス → プロフィール の対応を返す
export async function memberProfiles() {
  if (!pool) return {};
  try {
    const { rows } = await pool.query(`SELECT email, name, profile FROM members`);
    const out = {};
    for (const r of rows) {
      out[r.email] = { name: r.name, ...((r.profile && typeof r.profile === "object") ? r.profile : {}) };
    }
    return out;
  } catch { return {}; }
}

export async function listMembers() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`SELECT * FROM members ORDER BY sort_order, name`);
    return rows.map((r) => ({
      ...r,
      businesses: Array.isArray(r.businesses) ? r.businesses : [],
      roles: Array.isArray(r.roles) ? r.roles : [],
      profile: (r.profile && typeof r.profile === "object") ? r.profile : {},
    })).map((m) => {
      // 画面で事業ごとに見せるため、入っている事業の役割をいつも埋めて返す（保存前の人も、今の roles から）
      const br = {};
      for (const b of m.businesses) br[b] = memberRolesFor(m, b);
      return { ...m, biz_roles: br };
    });
  } catch { return []; }
}

// 画面から一覧まるごと保存する。渡されなかったメンバーは削除。
export async function saveMembers(list) {
  if (!pool || !Array.isArray(list)) return listMembers();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const emails = list.map((m) => String(m.email || "").trim().toLowerCase()).filter(Boolean);
    if (emails.length) await client.query(`DELETE FROM members WHERE email <> ALL($1::text[])`, [emails]);
    else await client.query(`DELETE FROM members`);
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      const email = String(m.email || "").trim().toLowerCase();
      if (!email) continue;
      const cap = Number.isFinite(+m.daily_cap) && +m.daily_cap > 0 ? +m.daily_cap : null;
      const biz = normBusinesses(m.businesses);
      const br = normBizRoles(m.biz_roles, biz);
      // roles は「どこかの事業での役割」をまとめたもの（権限の判定など、事業を問わない所が使う）。
      // 事業ごとの役割が来たときは、そこから作り直す。来なければ今までどおり roles をそのまま保存する。
      let roles = normRoles(m.roles);
      if (biz.length && Object.keys(br).length) {
        const keep = roles.filter((r) => !BIZ_ROLE_KEYS.includes(r));   // kincallだけ など
        const fromBiz = biz.flatMap((b) => Array.isArray(br[b]) ? br[b] : memberRolesFor({ ...m, biz_roles: {} }, b));
        roles = normRoles([...keep, ...fromBiz]);
      }
      await client.query(
        `INSERT INTO members (email, name, businesses, team, roles, active, daily_cap, sort_order, note, profile, biz_roles)
         VALUES ($1,$2,$3::jsonb,$4,$5::jsonb,$6,$7,$8,$9,$10::jsonb,$11::jsonb)
         ON CONFLICT (email) DO UPDATE
           SET name=$2, businesses=$3::jsonb, team=$4, roles=$5::jsonb,
               active=$6, daily_cap=$7, sort_order=$8, note=$9, profile=$10::jsonb, biz_roles=$11::jsonb, updated_at=now()`,
        [email, String(m.name || "").trim() || email,
         JSON.stringify(biz), String(m.team || "").trim() || null,
         JSON.stringify(roles), m.active !== false, cap, i + 1,
         String(m.note || "").slice(0, 300) || null,
         JSON.stringify(normProfile(m.profile)), JSON.stringify(br)]
      );
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    console.error("[db] saveMembers", e.message);
  } finally { client.release(); }
  await syncMembersToLegacy();
  return listMembers();
}

export async function deleteMember(email) {
  if (!pool || !email) return;
  try { await pool.query(`DELETE FROM members WHERE email=$1`, [String(email).toLowerCase()]); } catch {}
  await syncMembersToLegacy();
}

// メンバー管理の内容を、既存の3テーブルへ反映する。
//  closer_rotation … クローザー／予備の人（ローテーションの状態は保ったまま）
//  interns         … インサイドの人（アポ獲得者マスタ）
//  rep_team_mapping… 担当者名→チーム（実績のチーム別集計用）
export async function syncMembersToLegacy() {
  if (!pool) return { closers: 0, interns: 0, teams: 0 };
  const out = { closers: 0, interns: 0, teams: 0 };
  try {
    const members = await listMembers();
    // メンバーが1人も登録されていないときに同期すると、既存の
    // クローザー設定やインターン登録を消してしまうため何もしない。
    if (!members.length) {
      console.log("[members] 未登録のため同期しません（既存の設定はそのまま）");
      return { ...out, skipped: true };
    }

    // MOCHICA だけの人は、DOC のアポ振り分け（クローザーの順番・インサイドのカレンダー照合）に入れない。
    // 入れると、MOCHICA のインサイドのカレンダーまで読んで、アポを自動で割り振ってしまった（2026-11-14 田中さん「暴走した」）。
    // MOCHICA は SHOBO の別の箱で扱う。DOC が付いている人と、事業が未設定の人（今までどおり）だけを入れる。
    const forDocApo = (m) => { const b = Array.isArray(m.businesses) ? m.businesses : []; return !b.length || b.includes("DOC"); };
    const skipped = members.filter((m) => !forDocApo(m) && (m.roles.includes("closer") || m.roles.includes("fallback") || m.roles.includes("inside")));
    // DOC の役割だけで見る（MOCHICA でクローザーの人を DOC の順番に入れない）（2026-11-19）
    const docHas = (m, r) => memberHasRole(m, r, "DOC");
    if (skipped.length) console.log(`[members] MOCHICA だけの人はアポ振り分けに入れません：${skipped.map((m) => m.name || m.email).join("・")}`);

    // --- クローザー（closer / fallback） ---
    const closers = members.filter((m) => forDocApo(m) && (docHas(m, "closer") || docHas(m, "fallback")));
    for (let i = 0; i < closers.length; i++) {
      const m = closers[i];
      await pool.query(
        `INSERT INTO closer_rotation (email, name, sort_order, active, daily_cap, team, fallback, businesses)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
         ON CONFLICT (email) DO UPDATE
           SET name=$2, active=$4, daily_cap=$5, team=$6, fallback=$7, businesses=$8::jsonb, updated_at=now()`,
        [m.email, m.name, i + 1, m.active !== false, m.daily_cap,
         m.team || null, docHas(m, "fallback"), JSON.stringify(m.businesses || [])]
      );
    }
    const cEmails = closers.map((m) => m.email);
    if (cEmails.length) await pool.query(`DELETE FROM closer_rotation WHERE email <> ALL($1::text[])`, [cEmails]);
    else await pool.query(`DELETE FROM closer_rotation`);
    out.closers = closers.length;

    // --- インサイド（アポ獲得者） ---
    const insides = members.filter((m) => forDocApo(m) && docHas(m, "inside"));
    for (const m of insides) {
      await pool.query(
        `INSERT INTO interns (email, name) VALUES ($1,$2)
         ON CONFLICT (email) DO UPDATE SET name=$2`, [m.email, m.name]);
    }
    const iEmails = insides.map((m) => m.email);
    if (iEmails.length) await pool.query(`DELETE FROM interns WHERE email <> ALL($1::text[])`, [iEmails]);
    else await pool.query(`DELETE FROM interns`);
    out.interns = insides.length;

    // --- 担当者名→チーム（実績のチーム別集計） ---
    for (const m of members) {
      if (!m.team) continue;
      await pool.query(
        `INSERT INTO rep_team_mapping (rep_name, team_name, group_name, product)
         VALUES ($1,$2,'直販',$3)
         ON CONFLICT (rep_name) DO UPDATE SET team_name=$2, product=$3`,
        [m.name, m.team, m.businesses[0] || null]);
      out.teams++;
    }
    // チームが変わったので team_rotation も作り直す
    await syncTeamsFromClosers();
    console.log(`[members] 同期しました（クローザー${out.closers}名・インサイド${out.interns}名・チーム設定${out.teams}件）`);
  } catch (e) {
    console.error("[db] syncMembersToLegacy", e.message);
  }
  return out;
}

// メンバー未登録だが、システム内に名前が出ている人を拾う（登録漏れの案内用）
// 初回だけ：既存の closer_rotation・interns・rep_team_mapping から members を作る。
// これまでの登録を引き継ぐので、メンバー管理を開いた時点で一覧が埋まっている。
export async function seedMembersFromLegacy() {
  if (!pool) return { seeded: 0 };
  try {
    const { rows: has } = await pool.query(`SELECT 1 FROM members LIMIT 1`);
    if (has.length) return { seeded: 0, skipped: true };

    const [{ rows: closers }, { rows: interns }, { rows: maps }] = await Promise.all([
      pool.query(`SELECT * FROM closer_rotation ORDER BY sort_order`),
      pool.query(`SELECT * FROM interns ORDER BY name`),
      pool.query(`SELECT rep_name, team_name, COALESCE(product,'') AS product FROM rep_team_mapping`),
    ]);
    if (!closers.length && !interns.length) return { seeded: 0, empty: true };

    // 名前 → チーム・プロダクト（rep_team_mapping は名前で持っているため部分一致も見る）
    const findMap = (name) => {
      const n = String(name || "").trim();
      let hit = maps.find((m) => String(m.rep_name).trim() === n);
      if (!hit) hit = maps.find((m) => n && (n.includes(String(m.rep_name).trim()) || String(m.rep_name).trim().includes(n)));
      return hit || null;
    };

    const byEmail = new Map();
    const put = (email, name, role) => {
      const e = String(email || "").trim().toLowerCase();
      if (!e) return;
      const cur = byEmail.get(e) || { email: e, name: String(name || "").trim() || e, roles: [], businesses: [], team: null, daily_cap: null, active: true };
      if (!cur.roles.includes(role)) cur.roles.push(role);
      if (!cur.name || cur.name === e) cur.name = String(name || "").trim() || cur.name;
      byEmail.set(e, cur);
    };

    for (const c of closers) {
      put(c.email, c.name, c.fallback ? "fallback" : "closer");
      const m = byEmail.get(String(c.email).toLowerCase());
      m.team = c.team || m.team;
      m.daily_cap = c.daily_cap ?? m.daily_cap;
      m.active = c.active !== false;
      const bs = Array.isArray(c.businesses) ? c.businesses : [];
      if (bs.length) m.businesses = bs;
    }
    for (const i of interns) put(i.email, i.name, "inside");

    // チーム・プロダクトを名前から補う
    let n = 0;
    for (const m of byEmail.values()) {
      const hit = findMap(m.name);
      if (hit) {
        if (!m.team) m.team = hit.team_name || null;
        if (!m.businesses.length && hit.product) m.businesses = [hit.product];
      }
      n++;
      await pool.query(
        `INSERT INTO members (email, name, businesses, team, roles, active, daily_cap, sort_order)
         VALUES ($1,$2,$3::jsonb,$4,$5::jsonb,$6,$7,$8)
         ON CONFLICT (email) DO NOTHING`,
        [m.email, m.name, JSON.stringify(m.businesses), m.team,
         JSON.stringify(m.roles), m.active, m.daily_cap, n]
      );
    }
    console.log(`[members] 既存の登録から ${n}名を取り込みました（クローザー${closers.length}名・インターン${interns.length}名）`);
    return { seeded: n };
  } catch (e) {
    console.error("[db] seedMembersFromLegacy", e.message);
    return { seeded: 0, error: e.message };
  }
}

export async function memberCandidates() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`
      SELECT u.email, COALESCE(u.name, u.email) AS name, 'ユーザー' AS src FROM users u
       WHERE NOT EXISTS (SELECT 1 FROM members m WHERE m.email = u.email)
      UNION
      SELECT i.email, i.name, 'インターン登録' AS src FROM interns i
       WHERE NOT EXISTS (SELECT 1 FROM members m WHERE m.email = i.email)
      ORDER BY name`);
    return rows;
  } catch { return []; }
}

// ===== チーム単位のローテーション =====
// closer_rotation.team に入っているチーム名ぶんだけ、team_rotation に行を用意する。
export async function syncTeamsFromClosers() {
  if (!pool) return [];
  try {
    await pool.query(`
      INSERT INTO team_rotation (team_name, sort_order)
      SELECT DISTINCT COALESCE(NULLIF(TRIM(team), ''), '未設定'),
             ROW_NUMBER() OVER (ORDER BY MIN(sort_order))
        FROM closer_rotation
       GROUP BY COALESCE(NULLIF(TRIM(team), ''), '未設定')
      ON CONFLICT (team_name) DO NOTHING`);
    // クローザーが1人もいなくなったチームは外す
    await pool.query(`
      DELETE FROM team_rotation t
       WHERE NOT EXISTS (
         SELECT 1 FROM closer_rotation c
          WHERE COALESCE(NULLIF(TRIM(c.team), ''), '未設定') = t.team_name)`);
  } catch (e) { console.error("[db] syncTeamsFromClosers", e.message); }
  return listTeams();
}

export async function listTeams() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`SELECT * FROM team_rotation ORDER BY sort_order, team_name`);
    return rows;
  } catch { return []; }
}

export async function saveTeams(list) {
  if (!pool || !Array.isArray(list)) return listTeams();
  try {
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const name = String(t.team_name || "").trim();
      if (!name) continue;
      await pool.query(
        `INSERT INTO team_rotation (team_name, sort_order, active)
         VALUES ($1,$2,$3)
         ON CONFLICT (team_name) DO UPDATE SET sort_order=$2, active=$3, updated_at=now()`,
        [name, i + 1, t.active !== false]
      );
    }
  } catch (e) { console.error("[db] saveTeams", e.message); }
  return listTeams();
}

// そのチームで次に回ってくる人を記録する
export async function setTeamNext(team, email) {
  if (!pool) return;
  const name = String(team || "").trim() || "未設定";
  try {
    await pool.query(
      `INSERT INTO team_rotation (team_name, next_email) VALUES ($1,$2)
       ON CONFLICT (team_name) DO UPDATE SET next_email=$2, updated_at=now()`,
      [name, email || null]
    );
  } catch (e) { console.error("[db] setTeamNext", e.message); }
}

export async function markTeamAssigned(team) {
  if (!pool) return;
  const name = String(team || "").trim() || "未設定";
  try {
    await pool.query(
      `INSERT INTO team_rotation (team_name, assigned_count, last_assigned_at)
       VALUES ($1, 1, now())
       ON CONFLICT (team_name) DO UPDATE
         SET assigned_count = team_rotation.assigned_count + 1,
             last_assigned_at = now(), priority = false, updated_at = now()`,
      [name]
    );
  } catch (e) { console.error("[db] markTeamAssigned", e.message); }
}

// 飛ばされたチームに「次は優先」の印をつける
export async function markTeamsSkipped(teams) {
  if (!pool || !Array.isArray(teams) || !teams.length) return;
  try {
    await pool.query(
      `UPDATE team_rotation SET priority=true, updated_at=now() WHERE team_name = ANY($1::text[])`,
      [teams.map((t) => String(t || "").trim() || "未設定")]
    );
  } catch (e) { console.error("[db] markTeamsSkipped", e.message); }
}

export async function clearTeamPriority() {
  if (!pool) return;
  try { await pool.query(`UPDATE team_rotation SET priority=false, updated_at=now() WHERE priority`); } catch {}
}

// チーム別の実績。期間は商談日（start_time）のJST基準。
// 通算だけでなく人数も返すので、1人あたりの件数でも比べられる。
export async function teamAssignStats(fromISO, toISO, business = "") {
  if (!pool) return [];
  try {
    const params = [];
    let where = "";
    if (fromISO && toISO) { params.push(fromISO, toISO); where = `AND sl.start_time >= $1 AND sl.start_time < $2`; }
    // 事業の絞り込み。事業が未設定の人はどの事業でも対象にする（設定漏れで消えないように）。
    const b = String(business || "").trim();
    let bizWhere = "", bizMembers = "", bizDays = "";
    if (b) {
      params.push(b);
      const n = params.length;
      bizWhere = `AND (jsonb_array_length(cr.businesses) = 0 OR cr.businesses ? $${n})`;
      bizMembers = `WHERE (jsonb_array_length(businesses) = 0 OR businesses ? $${n})`;
      bizDays = `AND (jsonb_array_length(c.businesses) = 0 OR c.businesses ? $${n})`;
    }
    // 稼働日の計算に使う期間。通算のときは開始日を渡してもらう（無ければ90日前）。
    params.push(fromISO || null, toISO || null);
    const fromParam = `COALESCE($${params.length - 1}::date, (now() AT TIME ZONE 'Asia/Tokyo')::date - 90)`;
    const toParam = `LEAST(COALESCE($${params.length}::date, (now() AT TIME ZONE 'Asia/Tokyo')::date + 1), (now() AT TIME ZONE 'Asia/Tokyo')::date + 1)`;
    const { rows } = await pool.query(`
      WITH members AS (
        SELECT COALESCE(NULLIF(TRIM(team), ''), '未設定') AS team,
               COUNT(*)::int                                             AS members,
               -- 1人あたりの計算では、予備メンバーは通常の頭数に入れない
               COUNT(*) FILTER (WHERE active AND NOT fallback)::int      AS active_members,
               COUNT(*) FILTER (WHERE fallback)::int                     AS fallback_members
          FROM closer_rotation ${bizMembers} GROUP BY 1
      ), counts AS (
        SELECT COALESCE(NULLIF(TRIM(cr.team), ''), '未設定') AS team,
               COUNT(*)::int AS cnt
          FROM smart_links sl
          JOIN closer_rotation cr ON cr.email = sl.current_owner
         -- 予備（フォールバック）に振られたアポは、均等化の件数に数えない。
         -- 稼働人日（分母）も予備を除いているので、これで分子・分母がそろう。
         WHERE COALESCE(sl.current_owner,'') <> '' AND NOT sl.excluded
               AND NOT cr.fallback ${where} ${bizWhere}
         GROUP BY 1
      ), base AS (
        -- 過去の実績（取り込み分）。kinbotで配る前の件数も均等化に反映させる。
        -- ここも予備（フォールバック）ぶんは数えない。
        SELECT COALESCE(NULLIF(TRIM(team), ''), '未設定') AS team,
               COALESCE(SUM(baseline_count) FILTER (WHERE NOT fallback), 0)::int AS base
          FROM closer_rotation ${bizMembers} GROUP BY 1
      ), days AS (
        -- 稼働人日：期間の日数から停止日数を引いた「配れた日数」の合計。
        -- 停止で件数が減った人・チームを、あとから優先して埋め合わせないための分母。
        SELECT COALESCE(NULLIF(TRIM(c.team), ''), '未設定') AS team,
               COALESCE(SUM(
                 GREATEST(0, (${toParam} - ${fromParam}))
                 - COALESCE((
                     SELECT SUM(GREATEST(0,
                              LEAST(COALESCE(s.end_date + 1, ${toParam}), ${toParam})
                              - GREATEST(s.start_date, ${fromParam})))
                       FROM closer_suspensions s
                      WHERE s.email = c.email
                        AND s.start_date < ${toParam}
                        AND COALESCE(s.end_date + 1, ${toParam}) > ${fromParam}
                   ), 0)
               ), 0)::int AS person_days
          FROM closer_rotation c
         WHERE c.active AND NOT c.fallback ${bizDays}
         GROUP BY 1
      )
      SELECT m.team,
             m.members, m.active_members, m.fallback_members,
             COALESCE(c.cnt, 0) + COALESCE(bs.base, 0) AS cnt,
             COALESCE(c.cnt, 0) AS cnt_kinbot,
             COALESCE(bs.base, 0) AS base_cnt,
             COALESCE(dy.person_days, 0) AS person_days,
             COALESCE(t.assigned_count, 0) AS total_all_time,
             COALESCE(t.active, true)      AS active,
             COALESCE(t.priority, false)   AS priority,
             COALESCE(t.sort_order, 1)     AS sort_order,
             t.last_assigned_at
        FROM members m
        LEFT JOIN counts c       ON c.team = m.team
        LEFT JOIN base   bs      ON bs.team = m.team
        LEFT JOIN days   dy      ON dy.team = m.team
        LEFT JOIN team_rotation t ON t.team_name = m.team
       ORDER BY COALESCE(t.sort_order, 1), m.team`, params);
    return rows.map((r) => ({
      team: r.team, members: r.members, activeMembers: r.active_members,
      fallbackMembers: r.fallback_members,
      count: r.cnt, countKinbot: r.cnt_kinbot, baseline: r.base_cnt,
      personDays: r.person_days,
      // 稼働1日あたりの件数。停止期間は分母から除かれている。
      perDay: r.person_days ? +(r.cnt / r.person_days).toFixed(3) : null,
      totalAllTime: r.total_all_time,
      perHead: r.active_members ? +(r.cnt / r.active_members).toFixed(2) : null,
      active: r.active, priority: r.priority, sortOrder: r.sort_order,
      lastAssignedAt: r.last_assigned_at,
    }));
  } catch (e) { console.error("[db] teamAssignStats", e.message); return []; }
}

// クローザー別の件数（同じ期間で、チーム内の偏りも見られるように）
export async function closerAssignStats(fromISO, toISO) {
  if (!pool) return {};
  try {
    const params = [];
    let where = "";
    if (fromISO && toISO) { params.push(fromISO, toISO); where = `AND start_time >= $1 AND start_time < $2`; }
    const { rows } = await pool.query(
      `SELECT current_owner AS email, COUNT(*)::int AS cnt FROM smart_links
        WHERE COALESCE(current_owner,'') <> '' AND NOT excluded ${where} GROUP BY 1`, params);
    const out = {};
    for (const r of rows) out[r.email] = r.cnt;
    // 過去の実績（取り込み分）を足す
    const { rows: bs } = await pool.query(
      `SELECT email, baseline_count FROM closer_rotation WHERE baseline_count > 0`);
    for (const r of bs) out[r.email] = (out[r.email] || 0) + r.baseline_count;
    return out;
  } catch { return {}; }
}

// 過去の実績を保存する（メールアドレス → 件数）
export async function saveBaselineCounts(map) {
  if (!pool || !map || typeof map !== "object") return listClosers();
  try {
    for (const [email, n] of Object.entries(map)) {
      const v = Math.max(0, parseInt(n, 10) || 0);
      await pool.query(
        `UPDATE closer_rotation SET baseline_count=$2, updated_at=now() WHERE email=$1`,
        [String(email).toLowerCase(), v]);
    }
  } catch (e) { console.error("[db] saveBaselineCounts", e.message); }
  return listClosers();
}

// ===== Gmail操作ログ =====
export async function logGmailAction({ owner, threadId, action, subject, fromAddr }) {
  if (!pool) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO gmail_actions (owner, thread_id, action, subject, from_addr)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [owner || "", threadId || "", action, (subject || "").slice(0, 300), (fromAddr || "").slice(0, 200)]
    );
    return rows[0];
  } catch (e) { console.error("[db] logGmailAction", e.message); return null; }
}

// 直近の操作履歴（元に戻したいときに使う）
export async function listGmailActions(owner, limit = 50) {
  if (!pool) return [];
  try {
    const { rows } = owner
      ? await pool.query(`SELECT * FROM gmail_actions WHERE owner=$1 ORDER BY created_at DESC LIMIT $2`, [owner, limit])
      : await pool.query(`SELECT * FROM gmail_actions ORDER BY created_at DESC LIMIT $1`, [limit]);
    return rows;
  } catch { return []; }
}

// 前日リマインドの対象：指定の時間帯に商談があり、担当・宛先が揃っていて、まだ送っていないもの
// 前日リマインドの対象を取る。
//   forList = true … 画面に出す用。宛先が無いもの・送信済みのものも含めて全部返す
//                     （「なぜ送られないのか」を見せるため）
//   forList = false … 実際に送る用。宛先があり、まだ送っていないものだけ
// 確定メールを送ってから、まだ日が浅いアポは、リマインドを出さない。
// 「今日アポを取って明日商談」のとき、案内とリマインドが続けて届いてしまうため。
export const REMIND_GAP_HOURS = 20;

export async function listApoReminderTargets(fromISO, toISO, { forList = false, gapHours } = {}) {
  if (!pool) return [];
  try {
    const gap = Math.max(0, Math.min(72, Number(gapHours ?? REMIND_GAP_HOURS)));
    const cond = forList
      ? ""
      : `AND NOT COALESCE(s.no_reminder, false)
         AND COALESCE(s.current_owner,'') <> ''
         AND COALESCE(s.client_email,'') <> ''
         -- 確定メールを送ったばかりのものは出さない（案内とリマインドが続けて届くため）
         AND NOT EXISTS (
               SELECT 1 FROM apo_mail_log c
                WHERE c.slug = s.slug AND c.kind = 'confirm'
                  AND c.status IN ('sent','draft')
                  AND c.created_at > now() - interval '1 hour' * ${gap})
         AND NOT EXISTS (
               SELECT 1 FROM apo_mail_log l
                WHERE l.slug = s.slug AND l.kind = 'reminder' AND l.status IN ('sent','draft')
                  AND l.created_at > COALESCE(s.start_changed_at, '-infinity'::timestamptz))`;
    const { rows } = await pool.query(
      `SELECT s.*,
              EXISTS (SELECT 1 FROM apo_mail_log l
                       WHERE l.slug = s.slug AND l.kind = 'reminder'
                         AND l.status IN ('sent','draft')
                         AND l.created_at > COALESCE(s.start_changed_at, '-infinity'::timestamptz)) AS reminded,
              EXISTS (SELECT 1 FROM apo_mail_log c
                       WHERE c.slug = s.slug AND c.kind = 'confirm'
                         AND c.status IN ('sent','draft')
                         AND c.created_at > now() - interval '1 hour' * ${gap}) AS just_confirmed
         FROM smart_links s
        WHERE s.start_time >= $1 AND s.start_time < $2
          AND NOT COALESCE(s.excluded, false)
          ${cond}
        ORDER BY s.start_time`,
      [fromISO, toISO]
    );
    return rows;
  } catch (e) { console.error("[db] listApoReminderTargets", e.message); return []; }
}
// ===== Feature C: 商談特徴タグ =====
// 1案件=1レコード。判定完了時と手動バックフィルの両方から呼ばれる。
// UPSERTなので何度呼んでも冪等。resultは呼び出し側で案件ステータスから決めて渡す想定。
export async function upsertDealFeatureTags(dealId, tags) {
  if (!pool || !dealId) return;
  const cols = [
    "deal_id","first_meeting_date","owner","team",
    "customer_employee_size","target_hire_count","hiring_type_need","customer_hq_region",
    "customer_industry","target_job_type",
    "customer_response_status","decision_maker_present","competitor_mentioned","key_pain_points",
    "appeal_points_used","talk_patterns","talk_example","meeting_stages","discovery_items_covered","objection_handling_style",
    "objections_raised","tag_confidence","result","raw_extraction","updated_at",
  ];
  const jsonCols = new Set(["target_job_type","key_pain_points","appeal_points_used","talk_patterns","meeting_stages","discovery_items_covered","objections_raised","raw_extraction"]);
  const boolCols = new Set(["decision_maker_present","competitor_mentioned"]);
  const dateCols = new Set(["first_meeting_date"]);
  const vals = [dealId];
  const placeholders = ["$1"];
  cols.slice(1).forEach((c, i) => {
    const idx = i + 2;
    if (c === "updated_at") { placeholders.push("now()"); return; }
    let v = tags[c];
    if (v === undefined) v = null;
    // 型の正規化
    if (jsonCols.has(c) && v != null) v = JSON.stringify(v);
    if (boolCols.has(c)) v = v === true ? true : v === false ? false : null;
    if (dateCols.has(c)) {
      // "Wed Jul 01" や "" や undefined → null or YYYY-MM-DD
      if (!v || v === "" || v === "undefined" || v === "null") { v = null; }
      else if (typeof v === "string" && !/^\d{4}-\d{2}-\d{2}/.test(v)) {
        const parsed = new Date(v);
        v = isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
      } else if (v instanceof Date) {
        v = v.toISOString().slice(0, 10);
      }
    }
    vals.push(v);
    placeholders.push(`$${idx}`);
  });
  const updateSet = cols.slice(1).map((c) => c === "updated_at" ? `updated_at=now()` : `${c}=EXCLUDED.${c}`).join(", ");
  const sql = `
    INSERT INTO deal_feature_tags (${cols.join(", ")})
    VALUES (${placeholders.join(", ")})
    ON CONFLICT (deal_id) DO UPDATE SET ${updateSet}
  `;
  try {
    await pool.query(sql, vals);
  } catch (e) {
    console.error("[db] upsertDealFeatureTags FAILED:", e.message);
    console.error("[db] upsertDealFeatureTags SQL:", sql.replace(/\s+/g, " ").trim().slice(0, 300));
    console.error("[db] upsertDealFeatureTags vals count:", vals.length, "placeholders count:", placeholders.length);
    console.error("[db] upsertDealFeatureTags deal_id:", dealId, "sample vals:", JSON.stringify(vals.slice(0, 5)));
    throw e;
  }
}

// 集計用に一括取得。owner/期間で絞り込み可能。
export async function listDealFeatureTags({ owner, from, to } = {}) {
  if (!pool) return [];
  const cond = [], vals = [];
  let i = 1;
  if (owner) { cond.push(`owner = $${i++}`); vals.push(owner); }
  if (from)  { cond.push(`first_meeting_date >= $${i++}`); vals.push(from); }
  if (to)    { cond.push(`first_meeting_date <= $${i++}`); vals.push(to); }
  const where = cond.length ? `WHERE ${cond.join(" AND ")}` : "";
  try {
    const { rows } = await pool.query(`SELECT * FROM deal_feature_tags ${where}`, vals);
    return rows;
  } catch (e) { console.error("[db] listDealFeatureTags", e.message); return []; }
}

// バックフィル用：deal_feature_tagsテーブルに未登録の初回商談を持つ案件を列挙する
export async function listDealsNeedingFeatureTags({ limit = 1000 } = {}) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`
      SELECT d.deal_id, d.company_name, d.owner, d.team, d.status,
             (SELECT ev.bot_id FROM deal_events ev WHERE ev.deal_id=d.deal_id AND ev.event_type='初回商談' AND ev.meeting_kind='初回商談' ORDER BY ev.event_date DESC LIMIT 1) AS bot_id,
             (SELECT ev.event_date FROM deal_events ev WHERE ev.deal_id=d.deal_id AND ev.event_type='初回商談' AND ev.meeting_kind='初回商談' ORDER BY ev.event_date DESC LIMIT 1) AS first_meeting_date
      FROM deals d
      WHERE d.deal_id NOT IN (
        SELECT deal_id FROM deal_feature_tags
        WHERE customer_employee_size IS DISTINCT FROM '不明'
           OR target_hire_count IS DISTINCT FROM '未定'
           OR hiring_type_need IS NOT NULL
      )
      LIMIT $1
    `, [limit]);
    return rows.filter((r) => r.bot_id);
  } catch (e) { console.error("[db] listDealsNeedingFeatureTags", e.message); return []; }
}

// ===== Feature C フェーズ3: 企業属性マスタ（依頼書5.2） =====
export async function upsertEnterpriseAttributes(companyName, attrs) {
  if (!pool || !companyName) return;
  try {
    await pool.query(`
      INSERT INTO enterprise_attributes (company_name, industry, industry_confidence, recruiting_job_types, job_type_confidence, last_enriched_at)
      VALUES ($1, $2, $3, $4, $5, now())
      ON CONFLICT (company_name) DO UPDATE SET
        industry = EXCLUDED.industry,
        industry_confidence = EXCLUDED.industry_confidence,
        recruiting_job_types = EXCLUDED.recruiting_job_types,
        job_type_confidence = EXCLUDED.job_type_confidence,
        last_enriched_at = now()
    `, [companyName, attrs.industry || null, attrs.industry_confidence || null,
        attrs.recruiting_job_types ? JSON.stringify(attrs.recruiting_job_types) : null,
        attrs.job_type_confidence || null]);
  } catch (e) { console.error("[db] upsertEnterpriseAttributes", e.message); }
}

export async function getEnterpriseAttributesMap() {
  if (!pool) return {};
  try {
    const { rows } = await pool.query(`SELECT * FROM enterprise_attributes`);
    const map = {};
    for (const r of rows) map[r.company_name] = r;
    return map;
  } catch { return {}; }
}

// エンリッチメント対象：dealsに登場する会社のうち、属性未取得 or 6ヶ月以上前に取得した会社
export async function listCompaniesNeedingEnrichment({ limit = 20, staleDays = 180 } = {}) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`
      SELECT DISTINCT d.company_name
      FROM deals d
      LEFT JOIN enterprise_attributes ea ON ea.company_name = d.company_name
      WHERE d.company_name IS NOT NULL AND d.company_name <> ''
        AND (ea.company_name IS NULL OR ea.last_enriched_at < now() - ($2 || ' days')::interval)
      LIMIT $1
    `, [limit, String(staleDays)]);
    return rows.map((r) => r.company_name);
  } catch (e) { console.error("[db] listCompaniesNeedingEnrichment", e.message); return []; }
}

// Feature C: タグを全件削除（再抽出用）
export async function clearAllDealFeatureTags() {
  if (!pool) return 0;
  try {
    const r = await pool.query(`DELETE FROM deal_feature_tags`);
    return r.rowCount || 0;
  } catch (e) { console.error("[db] clearAllDealFeatureTags", e.message); return 0; }
}

// Feature C: 会社プロフィールから業界をタグテーブルに一括反映
export async function fillIndustryFromProfiles() {
  if (!pool) return { updated: 0 };
  try {
    const deals = await pool.query(`SELECT deal_id, company_name FROM deals`);
    const accounts = await pool.query(`SELECT key, profile FROM accounts`);
    const profMap = {};
    for (const a of accounts.rows) {
      const p = a.profile;
      if (p) profMap[a.key] = p;
    }
    let updated = 0;
    for (const d of deals.rows) {
      const prof = profMap[d.company_name];
      if (!prof) continue;
      const sets = [];
      const vals = [];
      let i = 1;
      // 業界：プロフィールにあれば上書き（タグ側が「不明」や空なら）
      if (prof.industry) {
        sets.push(`customer_industry = $${i++}`);
        vals.push(prof.industry);
      }
      // 従業員規模：プロフィールの従業員数から規模区分に変換
      if (prof.employees) {
        const size = employeeCountToSize(prof.employees);
        if (size) {
          sets.push(`customer_employee_size = $${i++}`);
          vals.push(size);
        }
      }
      // 本社地域：プロフィールの住所から都道府県を抽出
      if (prof.location) {
        const m = String(prof.location).match(/^(北海道|東京都|大阪府|京都府|.{2,3}県)/);
        if (m) {
          sets.push(`customer_hq_region = $${i++}`);
          vals.push(m[1]);
        }
      }
      if (!sets.length) continue;
      vals.push(d.deal_id);
      const r = await pool.query(
        `UPDATE deal_feature_tags SET ${sets.join(", ")} WHERE deal_id = $${i} AND (customer_industry IS NULL OR customer_industry = '' OR customer_industry = '不明' OR customer_employee_size IS NULL OR customer_employee_size = '不明' OR customer_hq_region IS NULL OR customer_hq_region = '不明')`,
        vals
      );
      if (r.rowCount > 0) updated++;
    }
    return { updated, total: deals.rows.length };
  } catch (e) { console.error("[db] fillIndustryFromProfiles", e.message); return { updated: 0, error: e.message }; }
}

// 従業員数の文字列（"600名"、"300人"、"1,200名"等）を規模区分に変換
function employeeCountToSize(empStr) {
  if (!empStr) return "";
  const num = parseInt(String(empStr).replace(/^約/, "").replace(/[,，]/g, "").replace(/[名人].*$/, ""), 10);
  if (isNaN(num)) return "";
  if (num <= 50) return "〜50人";
  if (num <= 200) return "51〜200人";
  if (num <= 500) return "201〜500人";
  if (num <= 1000) return "501〜1000人";
  return "1001人以上";
}

// ===== 提案資料 =====
export async function insertProposalFile(data) {
  if (!pool) return null;
  const { rows } = await pool.query(
    `INSERT INTO proposal_files (deal_id, slide_url, slide_id, filename, uploaded_by, summary, extracted_text, tags, company_name, industry, employee_size, region, result)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [data.deal_id, data.slide_url, data.slide_id, data.filename, data.uploaded_by,
     data.summary, data.extracted_text, JSON.stringify(data.tags || {}),
     data.company_name, data.industry, data.employee_size, data.region, data.result]
  );
  return rows[0];
}

export async function listProposalFiles({ deal_id, search, industry, employee_size, region, result } = {}) {
  if (!pool) return [];
  let sql = `SELECT * FROM proposal_files WHERE 1=1`;
  const vals = [];
  if (deal_id) { vals.push(deal_id); sql += ` AND deal_id = $${vals.length}`; }
  if (industry) { vals.push(industry); sql += ` AND industry = $${vals.length}`; }
  if (employee_size) { vals.push(employee_size); sql += ` AND employee_size = $${vals.length}`; }
  if (region) { vals.push(region); sql += ` AND region = $${vals.length}`; }
  if (result) { vals.push(result); sql += ` AND result = $${vals.length}`; }
  if (search) { vals.push(`%${search}%`); sql += ` AND (extracted_text ILIKE $${vals.length} OR summary ILIKE $${vals.length} OR company_name ILIKE $${vals.length} OR filename ILIKE $${vals.length})`; }
  sql += ` ORDER BY uploaded_at DESC LIMIT 100`;
  const { rows } = await pool.query(sql, vals);
  return rows;
}

export async function deleteProposalFile(id) {
  if (!pool) return;
  await pool.query(`DELETE FROM proposal_files WHERE id = $1`, [id]);
}

// ===== 顧客の温度感ランキング用 =====
// 見出しだけを取る（文字起こしは重いので含めない）
// days に 0 以下を渡すと期間でしぼらず全件が対象になる
export async function listRecentMeetingHeads({ days = 0, limit = 400 } = {}) {
  if (!pool) return [];
  const cols = `m.bot_id, m.title, m.rep_name, m.owner, m.created_at, m.updated_at,
                m.round_no, m.phase, COALESCE(m.account,'') AS account, u.name AS owner_name`;
  const from = `FROM meetings m LEFT JOIN users u ON u.email = m.owner`;
  const hasTr = `jsonb_typeof(m.transcript)='array' AND jsonb_array_length(m.transcript) > 0`;
  if (days > 0) {
    const { rows } = await pool.query(
      `SELECT ${cols} ${from} WHERE ${hasTr} AND m.created_at >= now() - make_interval(days => $1)
       ORDER BY m.created_at DESC LIMIT $2`, [days, limit]);
    return rows;
  }
  const { rows } = await pool.query(
    `SELECT ${cols} ${from} WHERE ${hasTr} ORDER BY m.created_at DESC LIMIT $1`, [limit]);
  return rows;
}

// 指定した商談の文字起こしだけを取る
export async function getTranscriptsByIds(ids) {
  if (!pool || !ids || !ids.length) return [];
  const { rows } = await pool.query(
    `SELECT bot_id, transcript FROM meetings WHERE bot_id = ANY($1::text[])`,
    [ids]
  );
  return rows;
}

// 文字起こしが無い（＝履歴一覧に出ない）商談を調べる用
export async function listMeetingsWithoutTranscript({ days = 30, limit = 50 } = {}) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT m.bot_id, m.title, m.owner, m.rep_name, m.meeting_url, m.created_at,
              m.drive_file_id, m.drive_link, m.mux_playback_id,
              (m.transcript IS NULL) AS no_transcript_col
         FROM meetings m
        WHERE m.created_at >= now() - make_interval(days => $1)
          AND NOT (jsonb_typeof(m.transcript)='array' AND jsonb_array_length(m.transcript) > 0)
        ORDER BY m.created_at DESC LIMIT $2`,
      [days, limit]
    );
    return rows;
  } catch (e) {
    console.error("[db] listMeetingsWithoutTranscript", e.message);
    return [];
  }
}


// ===== 商談から集めた「質問と回答」 =====

// 質問から検索用のキーワードを取り出す（助詞などを落とす）
export function qaKeywords(text) {
  // 日本語は分かち書きが無いので、漢字・カタカナ・英数字のまとまりを内容語として取り出す
  const hits = String(text || "").match(/[一-龥々]{2,}|[ァ-ヺー]{2,}|[A-Za-z0-9]{2,}/g) || [];
  const stop = new Set(["御社", "弊社", "場合", "確認", "対応", "実際", "今回", "以下", "以上", "内容", "感じ"]);
  const out = [];
  for (const w of hits) {
    const v = w.trim();
    if (!v || v.length < 2 || stop.has(v)) continue;
    if (!out.includes(v)) out.push(v);
  }
  return out.slice(0, 12);
}

export async function addQaPairs(pairs, { botId, company, repName } = {}) {
  if (!pool || !Array.isArray(pairs) || !pairs.length) return 0;
  let n = 0;
  for (const p of pairs) {
    const q = String(p.question || "").trim();
    const a = String(p.answer || "").trim();
    if (q.length < 5 || a.length < 5) continue;
    try {
      // 同じ商談で同じ質問は入れない
      const dup = await pool.query(
        `SELECT id FROM qa_bank WHERE bot_id=$1 AND question=$2 LIMIT 1`, [botId || "", q]
      );
      if (dup.rows.length) continue;
      await pool.query(
        `INSERT INTO qa_bank (question, answer, topic, keywords, bot_id, company, rep_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [q, a, p.topic || "", qaKeywords(q).join(" "), botId || "", company || "", repName || ""]
      );
      n++;
    } catch (e) {
      console.error("[qa_bank] 保存", e.message);
    }
  }
  return n;
}

// 質問に近い過去の質問と回答を探す（キーワードの一致数で並べる）
export async function searchQaBank(question, limit = 5) {
  if (!pool) return [];
  const keys = qaKeywords(question);
  if (!keys.length) return [];
  try {
    const { rows } = await pool.query(
      `SELECT id, question, answer, topic, keywords, company, rep_name, good, created_at
         FROM qa_bank ORDER BY created_at DESC LIMIT 800`
    );
    const scored = rows.map((r) => {
      const rk = String(r.keywords || "").split(" ").filter(Boolean);
      let score = 0;
      for (const k of keys) {
        if (rk.includes(k)) score += 2;
        else if (rk.some((x) => x.includes(k) || k.includes(x))) score += 1;
      }
      score += Math.min(3, Number(r.good) || 0);
      return { ...r, score };
    }).filter((r) => r.score >= 2);
    scored.sort((a, b) => b.score - a.score || new Date(b.created_at) - new Date(a.created_at));
    return scored.slice(0, limit);
  } catch (e) {
    console.error("[qa_bank] 検索", e.message);
    return [];
  }
}

// 一覧（設定画面用）。よく出る質問の順に並べる。
export async function listQaBank({ q = "", limit = 200 } = {}) {
  if (!pool) return [];
  try {
    const where = q ? `WHERE question ILIKE $2 OR answer ILIKE $2` : "";
    const vals = q ? [limit, "%" + q + "%"] : [limit];
    const { rows } = await pool.query(
      `SELECT id, question, answer, topic, company, rep_name, good, created_at
         FROM qa_bank ${where} ORDER BY created_at DESC LIMIT $1`, vals
    );
    return rows;
  } catch { return []; }
}

export async function deleteQaBank(id) {
  if (!pool) return;
  try { await pool.query(`DELETE FROM qa_bank WHERE id=$1`, [id]); } catch {}
}
export async function markQaGood(id, delta = 1) {
  if (!pool) return;
  try { await pool.query(`UPDATE qa_bank SET good = COALESCE(good,0) + $2 WHERE id=$1`, [id, delta]); } catch {}
}


// すでに取り込み済みの商談ID
export async function qaBankBotIds() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`SELECT DISTINCT bot_id FROM qa_bank WHERE bot_id <> ''`);
    return rows.map((r) => r.bot_id);
  } catch { return []; }
}

// これまでに録音した会議URLの使用回数（よく使うZoom部屋を判定するため）
export async function recentMeetingUrls(limit = 600) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT meeting_url, owner, created_at FROM meetings
        WHERE meeting_url IS NOT NULL AND meeting_url <> ''
        ORDER BY created_at DESC LIMIT $1`, [limit]
    );
    return rows;
  } catch { return []; }
}


// ===== 利用状況 =====
export async function addUsageEvents(owner, events) {
  if (!pool || !Array.isArray(events) || !events.length) return 0;
  const rows = events.slice(0, 100);
  try {
    const vals = [];
    const ph = rows.map((e, i) => {
      const b = i * 4;
      vals.push(owner || "", String(e.page || "").slice(0, 60), String(e.kind || "click").slice(0, 20), String(e.label || "").slice(0, 120));
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4})`;
    }).join(",");
    await pool.query(`INSERT INTO usage_events (owner, page, kind, label) VALUES ${ph}`, vals);
    return rows.length;
  } catch (e) {
    console.error("[usage]", e.message);
    return 0;
  }
}

export async function usageSummary(days = 14, owner = "") {
  if (!pool) return null;
  const d = Math.max(1, Math.min(180, Number(days) || 14));
  const since = `now() - make_interval(days => ${d})`;
  const own = String(owner || "").trim();
  // ownerを指定したときだけ、その人に絞る。ユーザー入力なのでパラメータ化（$1）で安全に。
  const oc = own ? " AND owner = $1" : "";
  const op = own ? [own] : [];
  const q = async (sql, params = []) => { try { return (await pool.query(sql, params)).rows; } catch { return []; } };
  const [byDay, byPage, topActions, byUser, total] = await Promise.all([
    q(`SELECT to_char(created_at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD') AS day,
              COUNT(*) AS events, COUNT(DISTINCT owner) AS users
         FROM usage_events WHERE created_at >= ${since}${oc}
        GROUP BY 1 ORDER BY 1`, op),
    q(`SELECT page, COUNT(*) FILTER (WHERE kind='page') AS views, COUNT(*) FILTER (WHERE kind='click') AS clicks
         FROM usage_events WHERE created_at >= ${since}${oc}
        GROUP BY page ORDER BY views DESC NULLS LAST, clicks DESC LIMIT 30`, op),
    q(`SELECT page, label, COUNT(*) AS n
         FROM usage_events WHERE created_at >= ${since} AND kind='click' AND label <> ''${oc}
        GROUP BY page, label ORDER BY n DESC LIMIT 40`, op),
    // メンバー別（選ぶ側）は、絞り込みに関係なく常に全員を返す
    q(`SELECT owner, COUNT(*) AS events,
              COUNT(DISTINCT to_char(created_at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD')) AS days,
              MAX(created_at) AS last_at
         FROM usage_events WHERE created_at >= ${since} AND owner <> ''
        GROUP BY owner ORDER BY events DESC LIMIT 50`),
    q(`SELECT COUNT(*) AS events, COUNT(DISTINCT owner) AS users FROM usage_events WHERE created_at >= ${since}${oc}`, op),
  ]);
  return { days: d, owner: own, byDay, byPage, topActions, byUser, total: total[0] || { events: 0, users: 0 } };
}

// 使われていない機能を出すために、押された操作名の一覧を返す（ownerで絞れる）
export async function usageLabels(days = 30, owner = "") {
  if (!pool) return [];
  const d = Math.max(1, Math.min(180, Number(days) || 30));
  const own = String(owner || "").trim();
  const oc = own ? " AND owner = $1" : "";
  const op = own ? [own] : [];
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT label FROM usage_events
        WHERE created_at >= now() - make_interval(days => ${d}) AND kind='click' AND label <> ''${oc}`,
      op
    );
    return rows.map((r) => r.label);
  } catch { return []; }
}


// ===== 商談後にやること =====
export async function getFollowup(botId) {
  if (!pool || !botId) return null;
  try {
    const { rows } = await pool.query(`SELECT * FROM meeting_followup WHERE bot_id=$1`, [botId]);
    return rows[0] || null;
  } catch { return null; }
}

export async function saveFollowup(botId, f = {}) {
  if (!pool || !botId) return;
  const sets = [], vals = [botId];
  const put = (col, v) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
  if (f.thanksDone !== undefined) put("thanks_done", !!f.thanksDone);
  if (f.nextDone !== undefined) put("next_done", !!f.nextDone);
  if (f.sfDone !== undefined) put("sf_done", !!f.sfDone);
  if (f.nextDate !== undefined) put("next_date", f.nextDate || null);
  if (f.nextType !== undefined) put("next_type", f.nextType || "");
  if (f.nextMemo !== undefined) put("next_memo", f.nextMemo || "");
  if (!sets.length) return;
  try {
    await pool.query(
      `INSERT INTO meeting_followup (bot_id) VALUES ($1) ON CONFLICT (bot_id) DO NOTHING`, [botId]
    );
    await pool.query(
      `UPDATE meeting_followup SET ${sets.join(", ")}, updated_at=now() WHERE bot_id=$1`, vals
    );
  } catch (e) {
    console.error("[followup]", e.message);
  }
}

// まだ終わっていない商談後のフォロー（ホームの表示用）
export async function listOpenFollowups(days = 3) {
  if (!pool) return [];
  const d = Math.max(1, Math.min(30, Number(days) || 3));
  try {
    const { rows } = await pool.query(
      `SELECT m.bot_id, m.title, m.owner, m.created_at, u.name AS owner_name,
              COALESCE(f.thanks_done,false) AS thanks_done,
              COALESCE(f.next_done,false)   AS next_done,
              COALESCE(f.sf_done,false)     AS sf_done
         FROM meetings m
         LEFT JOIN meeting_followup f ON f.bot_id = m.bot_id
         LEFT JOIN users u ON u.email = m.owner
        WHERE m.created_at >= now() - make_interval(days => ${d})
          AND jsonb_typeof(m.transcript)='array' AND jsonb_array_length(m.transcript) > 0
          AND NOT (COALESCE(f.thanks_done,false) AND COALESCE(f.next_done,false) AND COALESCE(f.sf_done,false))
        ORDER BY m.created_at DESC LIMIT 50`
    );
    return rows;
  } catch { return []; }
}


// 商談の段階（章）を保存・取得
export async function saveChapters(botId, chapters) {
  if (!pool || !botId) return;
  try {
    await pool.query(`UPDATE meetings SET chapters=$2, updated_at=now() WHERE bot_id=$1`,
      [botId, JSON.stringify(chapters || [])]);
  } catch (e) { console.error("[chapters]", e.message); }
}


// 録画のGoogleドライブ保存先を記録する
export async function saveDriveFile(botId, { fileId, link }) {
  if (!pool || !botId) return;
  try {
    await pool.query(`UPDATE meetings SET drive_file_id=$2, drive_link=$3, updated_at=now() WHERE bot_id=$1`,
      [botId, fileId || null, link || null]);
  } catch (e) { console.error("[drive]", e.message); }
}


// ライブ配信を使った商談の本数と、おおよその配信時間（Muxの費用の目安）
export async function muxLiveUsage(days = 30) {
  if (!pool) return null;
  const d = Math.max(1, Math.min(365, Number(days) || 30));
  try {
    const { rows } = await pool.query(
      `SELECT bot_id, created_at, updated_at, mux_playback_id,
              jsonb_array_length(COALESCE(transcript,'[]'::jsonb)) AS n
         FROM meetings
        WHERE created_at >= now() - make_interval(days => ${d})`
    );
    let live = 0, all = 0, minutes = 0;
    for (const r of rows) {
      all++;
      if (!r.mux_playback_id) continue;
      live++;
      // 開始から最終更新までを配信時間の目安にする（取れなければ45分とみなす）
      const st = r.created_at ? new Date(r.created_at).getTime() : 0;
      const en = r.updated_at ? new Date(r.updated_at).getTime() : 0;
      const m = st && en && en > st ? Math.min(240, (en - st) / 60000) : 45;
      minutes += m;
    }
    return { days: d, meetings: all, liveMeetings: live, estimatedLiveMinutes: Math.round(minutes), estimatedLiveHours: Math.round((minutes / 60) * 10) / 10 };
  } catch { return null; }
}

// Salesforceを連携しているアカウント一覧（トークンを切らさないための巡回に使う）
export async function listSalesforceOwners() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`SELECT owner FROM salesforce_accounts WHERE refresh_token IS NOT NULL`);
    return rows.map((r) => r.owner).filter(Boolean);
  } catch { return []; }
}


// 分けているリストから、その人に配られたぶんだけを取り除く
export async function removeMyCallTargets(listId, email) {
  if (!pool) return 0;
  try {
    const { rowCount } = await pool.query(
      `DELETE FROM call_targets WHERE list_id = $1 AND lower(assigned_to) = $2`,
      [listId, String(email || "").toLowerCase()]);
    return rowCount || 0;
  } catch (e) { console.error("[db] removeMyCallTargets", e.message); return 0; }
}

// リストの持ち主（owner）を読む／付け替える。
// 「割り振り先が残っているのに、自分が消すと丸ごと消える」のを防ぐため、
// 自分のぶんだけ外して owner を残った人に渡すのに使う。
export async function getCallListOwner(listId) {
  if (!pool || !listId) return null;
  try { const { rows } = await pool.query(`SELECT owner FROM call_lists WHERE id=$1`, [listId]); return rows[0] ? (rows[0].owner || null) : null; }
  catch { return null; }
}
export async function setCallListOwner(listId, owner, { reassign = false } = {}) {
  if (!pool || !listId) return null;
  const em = String(owner || "").trim().toLowerCase() || null;
  try {
    const { rows } = await pool.query(`UPDATE call_lists SET owner=$2 WHERE id=$1 RETURNING id, name, owner`, [listId, em]);
    if (reassign && em) await pool.query(`UPDATE call_targets SET assigned_to=$2 WHERE list_id=$1`, [listId, em]).catch(() => {});
    return rows[0] || null;
  } catch (e) { console.error("[db] setCallListOwner", e.message); return null; }
}

// 連続不在の回数を記録する（5回で自動リサイクル送りの判定に使う）
export async function setCallTargetAbsent(id, n) {
  if (!pool || !id) return;
  try { await pool.query(`UPDATE call_targets SET consecutive_absent=$2 WHERE id=$1`, [id, Math.max(0, parseInt(n, 10) || 0)]); }
  catch (e) { console.error("[db] setCallTargetAbsent", e.message); }
}
// 編集画面から、kincall内だけの項目を保存する。SFには書き戻さない。
// 従業員数・採用人数・媒体掲載に加え、会社名(company)・担当(assigned_to)もCSV取り込みで更新する。
export async function setCallTargetFields(id, { employees, hires, media_tags, company, assigned_to, person, industry } = {}) {
  if (!pool || !id) return;
  const sets = [], vals = [id]; let i = 2;
  const num = (v) => { if (v === "" || v == null) return null; const n = parseInt(v, 10); return isFinite(n) ? n : null; };
  // 従業員数はTEXT。数字はそのまま、「-」（取れなかった印）も許可。空はnull。
  if (employees !== undefined) { const ev = (employees === "" || employees == null) ? null : String(employees).trim(); sets.push(`employees = $${i++}`); vals.push(ev); }
  if (hires !== undefined) { sets.push(`hires = $${i++}`); vals.push(num(hires)); }
  if (media_tags !== undefined) { sets.push(`media_tags = $${i++}`); vals.push(media_tags == null ? null : String(media_tags)); }
  if (industry !== undefined) { sets.push(`industry = $${i++}`); vals.push(industry ? String(industry).slice(0, 60) : null); }
  if (company !== undefined && company !== "" && company != null) { sets.push(`company = $${i++}`); vals.push(String(company)); }
  if (assigned_to !== undefined && assigned_to !== "" && assigned_to != null) { sets.push(`assigned_to = $${i++}`); vals.push(String(assigned_to).toLowerCase()); }
  if (person !== undefined && person != null && String(person).trim() !== "") { sets.push(`person = $${i++}`); vals.push(String(person).trim().slice(0, 200)); }
  if (!sets.length) return;
  try { await pool.query(`UPDATE call_targets SET ${sets.join(", ")} WHERE id = $1`, vals); }
  catch (e) { console.error("[db] setCallTargetFields", e.message); }
}
// 担当者不在ランク（A/B/C）を記録する。付けた日時も残す（リサイクル移動の起点にする）。
export async function setCallTargetAbsentRank(id, rank) {
  if (!pool || !id) return;
  const r = ["A", "B", "C"].includes(String(rank || "").toUpperCase()) ? String(rank).toUpperCase() : null;
  try { await pool.query(`UPDATE call_targets SET absent_rank=$2, absent_rank_at=now() WHERE id=$1`, [id, r]); }
  catch (e) { console.error("[db] setCallTargetAbsentRank", e.message); }
}
// リードの所属グループで働いている人たち（assigned_to）を返す（ローテーションの候補・メール昇順）。
export async function groupPeersForTarget(id) {
  if (!pool || !id) return [];
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT lower(ct.assigned_to) AS em
         FROM call_targets ct
         JOIN call_lists cl ON cl.id = ct.list_id
        WHERE cl.group_id = (SELECT cl2.group_id FROM call_targets ct2 JOIN call_lists cl2 ON cl2.id = ct2.list_id WHERE ct2.id = $1)
          AND COALESCE(ct.assigned_to,'') <> ''
        ORDER BY 1`, [id]);
    return rows.map((r) => r.em).filter(Boolean);
  } catch (e) { console.error("[db] groupPeersForTarget", e.message); return []; }
}
// 一度ジャッジにした印を、まだ付いていないリードに付ける（SF のステージがジャッジ・前の架電で営業フォロー・ナーチャリングに入ったことがある）
//   full：前の架電の記録（営業フォロー）からも拾う（重いので最初の1回だけ。あとは今のステージ・最終ステータスだけ見る）
export async function markJudgedTargets({ full = false } = {}) {
  if (!pool) return 0;
  try {
    const r = full
      ? await pool.query(`UPDATE call_targets t SET judged_at = COALESCE(j.at, now())
          FROM (SELECT target_id, min(at) AS at FROM call_logs WHERE result ~ '営業フォロー|ジャッジ' AND target_id IS NOT NULL GROUP BY 1) j
         WHERE t.id = j.target_id AND t.judged_at IS NULL`)
      : await pool.query(`UPDATE call_targets t SET judged_at = now()
         WHERE t.judged_at IS NULL AND ( COALESCE(t.stage,'') ~ 'ジャッジ|営業フォロー' OR COALESCE(t.status,'') ~ 'ジャッジ|営業フォロー' OR t.nurture_from_id IS NOT NULL )`);
    if (r.rowCount) console.log(`[kincall] 一度ジャッジにした印を ${r.rowCount}件に付けました`);
    return r.rowCount;
  } catch (e) { console.error("[db] markJudgedTargets", e.message); return 0; }
}
// リサイクル移動の対象：担当者不在ランクCのみ（1ヶ月経過）。A・Bは移動しない。ナーチャリングに入っているものは移動しない。
export async function listRankRecycleDue() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT t.id, t.assigned_to, t.absent_rank
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE t.done = false AND t.absent_rank = 'C' AND t.absent_rank_at IS NOT NULL
          AND t.absent_rank_at <= now() - INTERVAL '1 month'
          AND t.judged_at IS NULL   -- 一度ジャッジにしたリードは、不在が続いても他の人へ回さない（2026-12-07）
          AND COALESCE(l.kind,'') <> 'nurture' AND l.name NOT LIKE '【ナーチャリング】%'
          AND NOT EXISTS (SELECT 1 FROM call_list_groups pg WHERE pg.id = l.group_id AND pg.name LIKE '%過去失注%')
        LIMIT 500`);
    return rows;
  } catch (e) { console.error("[db] listRankRecycleDue", e.message); return []; }
}
// リサイクル・ローテーション移動：担当を次の人へ、ステージをリサイクルへ、温度A（リサイクルA）、ランク解除。
export async function recycleRotateLead(id, nextAssignee, recycleStage) {
  if (!pool || !id) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE call_targets
          SET assigned_to = COALESCE($2, assigned_to),
              stage = $3, temperature = 'A',
              absent_rank = NULL, absent_rank_at = NULL, consecutive_absent = 0,
              done = false
        WHERE id = $1 RETURNING id, assigned_to`, [id, nextAssignee || null, recycleStage]);
    return rows[0] || null;
  } catch (e) { console.error("[db] recycleRotateLead", e.message); return null; }
}

// 断り理由タグと温度（A/B/C）を記録する。リサイクル復活の優先順に使う。
export async function setCallTargetRecycleInfo(id, { rejectTag, temperature } = {}) {
  if (!pool || !id) return;
  const sets = [], vals = []; let i = 1;
  if (rejectTag !== undefined) { sets.push(`reject_tag = $${i++}`); vals.push(rejectTag || null); }
  if (temperature !== undefined) { sets.push(`temperature = $${i++}`); vals.push(temperature || null); }
  if (!sets.length) return;
  vals.push(id);
  try { await pool.query(`UPDATE call_targets SET ${sets.join(", ")} WHERE id = $${i}`, vals); }
  catch (e) { console.error("[db] setCallTargetRecycleInfo", e.message); }
}


// 日ごと・人ごとに数える（実績を並べて比べるため）
export async function callStatsByDay(fromJst, toJst) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT to_char(at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD') AS 日,
              caller, result, count(*)::int AS n
         FROM call_logs
        WHERE COALESCE(result,'') <> '資料送付' AND (at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date
          AND (at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date
        GROUP BY 1, 2, 3`,
      [fromJst, toJst]);
    return rows;
  } catch (e) { console.error("[db] callStatsByDay", e.message); return []; }
}


// 商談日（start_time）が範囲内のアポ予定（smart_link）を引く。プロセス（設定数/実施数）で使う。
export async function aposByMeetingDate(fromJst, toJst) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT slug, label, setter, setter_email, current_owner, invite_event_owner, start_time,
              COALESCE(apo_at, created_at) AS taken_at
         FROM smart_links
        WHERE start_time IS NOT NULL
          AND NOT COALESCE(excluded,false)
          AND (start_time AT TIME ZONE 'Asia/Tokyo')::date >= $1::date
          AND (start_time AT TIME ZONE 'Asia/Tokyo')::date <= $2::date
        ORDER BY start_time`, [fromJst, toJst]);
    return rows;
  } catch (e) { console.error("[db] aposByMeetingDate", e.message); return []; }
}

// kincallの架電ログで「アポ獲得」になった件を、かけた人・会社名つきで取る（インサイドの実獲得を数えるため）。
export async function apoWonCallsInRange(fromJst, toJst) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT l.caller,
              to_char(l.at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD') AS 日,
              COALESCE(t.company,'') AS company
         FROM call_logs l
         LEFT JOIN call_targets t ON t.id = l.target_id
        WHERE l.result ~ 'アポ獲得'
          AND (l.at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date
          AND (l.at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date`,
      [fromJst, toJst]);
    return rows;
  } catch (e) { console.error("[db] apoWonCallsInRange", e.message); return []; }
}

// ===== リストのグループ（中途リスト・新卒リストなど） =====
export async function listGroups() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT g.id, g.name,
              (SELECT count(*) FROM call_lists l WHERE l.group_id = g.id)::int AS リスト数,
              (SELECT string_agg(l.name, '、' ORDER BY l.id) FROM call_lists l WHERE l.group_id = g.id) AS リスト名
         FROM call_list_groups g ORDER BY g.id`);
    return rows;
  } catch (e) { console.error("[db] listGroups", e.message); return []; }
}
export async function addGroup(name) {
  if (!pool || !name) return null;
  try {
    const { rows } = await pool.query(
      `INSERT INTO call_list_groups (name) VALUES ($1) RETURNING id, name`, [String(name).trim()]);
    return rows[0] || null;
  } catch (e) { console.error("[db] addGroup", e.message); return null; }
}
export async function renameGroup(id, name) {
  if (!pool || !id) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE call_list_groups SET name=$2 WHERE id=$1 RETURNING id, name`, [id, String(name || "").trim()]);
    return rows[0] || null;
  } catch (e) { console.error("[db] renameGroup", e.message); return null; }
}
export async function deleteGroup(id) {
  if (!pool || !id) return false;
  try {
    await pool.query(`UPDATE call_lists SET group_id = NULL WHERE group_id = $1`, [id]);
    await pool.query(`DELETE FROM call_list_groups WHERE id = $1`, [id]);
    return true;
  } catch (e) { console.error("[db] deleteGroup", e.message); return false; }
}
export async function setListGroup(listId, groupId) {
  if (!pool || !listId) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE call_lists SET group_id=$2 WHERE id=$1 RETURNING id, name, group_id`,
      [listId, groupId || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setListGroup", e.message); return null; }
}
// グループ別の集計のもと（グループ×結果ごとの件数）
export async function callStatsByGroup(fromJst, toJst) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT g.id AS group_id, g.name AS group_name, l.result, count(*)::int AS n
         FROM call_logs l
         JOIN call_targets t ON t.id = l.target_id
         JOIN call_lists cl  ON cl.id = t.list_id
         JOIN call_list_groups g ON g.id = cl.group_id
        WHERE COALESCE(l.result,'') <> '資料送付' AND (l.at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date
          AND (l.at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date
        GROUP BY g.id, g.name, l.result`, [fromJst, toJst]);
    return rows;
  } catch (e) { console.error("[db] callStatsByGroup", e.message); return []; }
}
// その期間に「アポ獲得」になった会社を、グループごとに返す（ファネルの母数にする）
export async function apoCompaniesByGroup(fromJst, toJst) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT g.id AS group_id, g.name AS group_name, t.company,
              min((l.at AT TIME ZONE 'Asia/Tokyo')::date) AS apo_date
         FROM call_logs l
         JOIN call_targets t ON t.id = l.target_id
         JOIN call_lists cl  ON cl.id = t.list_id
         JOIN call_list_groups g ON g.id = cl.group_id
        WHERE l.result ~ 'アポ獲得'
          AND COALESCE(t.company,'') <> ''
          AND (l.at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date
          AND (l.at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date
        GROUP BY g.id, g.name, t.company`, [fromJst, toJst]);
    return rows;
  } catch (e) { console.error("[db] apoCompaniesByGroup", e.message); return []; }
}

// あるグループで、期間内に「アポ獲得」と記録された架電（1件ずつ）。リスト別のアポ数と同じ数え方。
// groupId を 0/null にすると全グループ（グループ未設定のリストも含む）
export async function listGroupApoLogs(groupId, fromJst, toJst) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT l.id, l.at, l.result, l.memo, lower(COALESCE(l.caller,'')) AS caller,
              t.id AS target_id, t.company, t.person, t.phone, t.lead_id,
              COALESCE(t.extra->>'リードソース', t.extra->>'LeadSource', t.extra->>'Lead Source') AS src_extra,
              cl.id AS list_id, cl.name AS list_name, cl.group_id,
              (SELECT g.name FROM call_list_groups g WHERE g.id = cl.group_id) AS group_name
         FROM call_logs l
         JOIN call_targets t ON t.id = l.target_id
         JOIN call_lists cl  ON cl.id = t.list_id
        WHERE ($1::int IS NULL OR cl.group_id = $1)
          AND l.result ~ 'アポ獲得'
          AND (l.at AT TIME ZONE 'Asia/Tokyo')::date >= $2::date
          AND (l.at AT TIME ZONE 'Asia/Tokyo')::date <= $3::date
        ORDER BY l.at DESC
        LIMIT 5000`, [groupId ? Number(groupId) : null, fromJst, toJst]);
    return rows;
  } catch (e) { console.error("[db] listGroupApoLogs", e.message); return []; }
}

// リードソース別の実績用：期間内の架電を「架電先×結果」でまとめて返す（グループ未設定のリストも含む）
export async function callStatsByTarget(fromJst, toJst) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT t.id AS target_id, t.lead_id, t.company,
              COALESCE(t.extra->>'リードソース', t.extra->>'LeadSource', t.extra->>'Lead Source') AS src_extra,
              cl.group_id, g.name AS group_name, l.result, count(*)::int AS n
         FROM call_logs l
         JOIN call_targets t ON t.id = l.target_id
         JOIN call_lists cl  ON cl.id = t.list_id
         LEFT JOIN call_list_groups g ON g.id = cl.group_id
        WHERE COALESCE(l.result,'') <> '資料送付' AND (l.at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date
          AND (l.at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date
        GROUP BY t.id, t.lead_id, t.company, src_extra, cl.group_id, g.name, l.result`, [fromJst, toJst]);
    return rows;
  } catch (e) { console.error("[db] callStatsByTarget", e.message); return []; }
}

// あるグループの中を見る：リストごとの件数と、会社ごとの最終結果
export async function groupBreakdown(groupId, fromJst, toJst) {
  if (!pool || !groupId) return { lists: [], companies: [] };
  try {
    const { rows: lists } = await pool.query(
      `SELECT cl.id AS list_id, cl.name AS list_name, l.result, count(*)::int AS n
         FROM call_logs l
         JOIN call_targets t ON t.id = l.target_id
         JOIN call_lists cl  ON cl.id = t.list_id
        WHERE cl.group_id = $1 AND COALESCE(l.result,'') <> '資料送付'
          AND (l.at AT TIME ZONE 'Asia/Tokyo')::date >= $2::date
          AND (l.at AT TIME ZONE 'Asia/Tokyo')::date <= $3::date
        GROUP BY cl.id, cl.name, l.result`, [groupId, fromJst, toJst]);
    const { rows: companies } = await pool.query(
      `SELECT cl.name AS list_name, t.company, t.person,
              (SELECT cl2.result FROM call_logs cl2 WHERE cl2.target_id = t.id ORDER BY cl2.at DESC LIMIT 1) AS 最終結果,
              (SELECT cl2.at FROM call_logs cl2 WHERE cl2.target_id = t.id ORDER BY cl2.at DESC LIMIT 1) AS 最終日時,
              (SELECT cl2.memo FROM call_logs cl2 WHERE cl2.target_id = t.id AND coalesce(btrim(cl2.memo),'') <> '' ORDER BY cl2.at DESC LIMIT 1) AS 最終メモ,
              (SELECT count(*) FROM call_logs cl2 WHERE cl2.target_id = t.id)::int AS コール数
         FROM call_targets t
         JOIN call_lists cl ON cl.id = t.list_id
        WHERE cl.group_id = $1 AND COALESCE(t.company,'') <> ''
        ORDER BY cl.name, t.company
        LIMIT 500`, [groupId]);
    return { lists, companies };
  } catch (e) { console.error("[db] groupBreakdown", e.message); return { lists: [], companies: [] }; }
}

// グループごとの会社名（案件化などの突合に使う）
export async function companiesByGroup() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT g.id AS group_id, g.name AS group_name, t.company
         FROM call_targets t
         JOIN call_lists cl ON cl.id = t.list_id
         JOIN call_list_groups g ON g.id = cl.group_id
        WHERE COALESCE(t.company,'') <> ''`);
    return rows;
  } catch (e) { console.error("[db] companiesByGroup", e.message); return []; }
}

// リストごとの会社名（案件化・移行率の集計に使う）
export async function listCompaniesByList() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT cl.id AS list_id, cl.name AS list_name, t.company
         FROM call_targets t
         JOIN call_lists cl ON cl.id = t.list_id
        WHERE COALESCE(t.company,'') <> ''`);
    return rows;
  } catch (e) { console.error("[db] listCompaniesByList", e.message); return []; }
}

// リスト別の集計のもと（リスト×担当×結果ごとの件数）。実績の「リスト別」で使う。
export async function callStatsByList(fromJst, toJst) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT cl.id AS list_id, cl.name AS list_name, cl.assigned_to AS assigned_to,
              l.caller, l.result, count(*)::int AS n
         FROM call_logs l
         JOIN call_targets t ON t.id = l.target_id
         JOIN call_lists cl  ON cl.id = t.list_id
        WHERE COALESCE(l.result,'') <> '資料送付' AND (l.at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date
          AND (l.at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date
        GROUP BY cl.id, cl.name, cl.assigned_to, l.caller, l.result`,
      [fromJst, toJst]);
    return rows;
  } catch (e) { console.error("[db] callStatsByList", e.message); return []; }
}

// メンバー別の分析のもとになる記録を取る（相手の属性も一緒に）
export async function callAnalysis(fromJst, toJst) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT l.caller, l.result,
              to_char(l.at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD') AS 日,
              EXTRACT(HOUR FROM (l.at AT TIME ZONE 'Asia/Tokyo'))::int AS 時,
              t.industry, t.area, t.stage
         FROM call_logs l
         LEFT JOIN call_targets t ON t.id = l.target_id
        WHERE COALESCE(l.result,'') <> '資料送付' AND (l.at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date
          AND (l.at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date`,
      [fromJst, toJst]);
    return rows;
  } catch (e) { console.error("[db] callAnalysis", e.message); return []; }
}


// 記録に書かれたコメントを取る（断られ方の分析用）
export async function callMemos(fromJst, toJst, caller = "") {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT caller, result, memo, company,
              to_char(at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD') AS 日
         FROM call_logs
        WHERE (at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date
          AND (at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date
          AND coalesce(memo,'') <> ''
          AND ($3 = '' OR lower(caller) = $3)
        ORDER BY at DESC
        LIMIT 600`,
      [fromJst, toJst, String(caller || "").toLowerCase()]);
    return rows;
  } catch (e) { console.error("[db] callMemos", e.message); return []; }
}


// 架電記録を全件消す（テストで入れたぶんを片づけるため。戻せない）
export async function clearCallLogs() {
  if (!pool) return 0;
  try {
    const { rowCount } = await pool.query(`DELETE FROM call_logs`);
    // 「済み」の印も戻す
    await pool.query(`UPDATE call_targets SET done = false WHERE done = true`).catch(() => {});
    return rowCount || 0;
  } catch (e) { console.error("[db] clearCallLogs", e.message); return 0; }
}


// kinbotがSalesforceに書き込んだ活動の一覧（消す前に確かめるため。読むだけ）
export async function sfWrittenLogs(fromJst, toJst) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT id, caller, company, result, memo, sf_task_id, lead_id,
              to_char(at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD HH24:MI') AS 日時
         FROM call_logs
        WHERE coalesce(sf_task_id,'') <> ''
          AND (at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date
          AND (at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date
        ORDER BY at DESC
        LIMIT 500`,
      [fromJst, toJst]);
    return rows;
  } catch (e) { console.error("[db] sfWrittenLogs", e.message); return []; }
}

// ===== リサイクル復活ルール（設定マスタ） =====
export async function listRecycleRules() {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT id, tag, temperature, revive_weeks_min, revive_weeks_max, revive_note,
              trigger_note, next_owner, time_slot, talk_axis, graduation, sort_order
         FROM recycle_rules ORDER BY sort_order ASC, id ASC`);
    return rows;
  } catch (e) { console.error("[db] listRecycleRules", e.message); return []; }
}
export async function updateRecycleRule(id, patch = {}) {
  if (!pool || !id) return null;
  const cols = {
    temperature: "temperature", reviveWeeksMin: "revive_weeks_min", reviveWeeksMax: "revive_weeks_max",
    reviveNote: "revive_note", triggerNote: "trigger_note", nextOwner: "next_owner",
    timeSlot: "time_slot", talkAxis: "talk_axis", graduation: "graduation",
  };
  const sets = [], vals = []; let i = 1;
  for (const k in cols) {
    if (patch[k] === undefined) continue;
    let v = patch[k];
    if (k === "reviveWeeksMin" || k === "reviveWeeksMax") {
      v = (v === "" || v === null) ? null : parseInt(v, 10);
      if (v !== null && (!Number.isFinite(v) || v < 0)) v = null;
    } else {
      v = v === null ? null : String(v);
    }
    sets.push(`${cols[k]} = $${i++}`); vals.push(v);
  }
  if (!sets.length) return null;
  sets.push(`updated_at = now()`);
  vals.push(id);
  try {
    const { rows } = await pool.query(
      `UPDATE recycle_rules SET ${sets.join(", ")} WHERE id = $${i} RETURNING id`, vals);
    return rows[0] || null;
  } catch (e) { console.error("[db] updateRecycleRule", e.message); return null; }
}

// リスト×ステージの件数（リスト状況タブ用）。アーカイブ/リサイクルは除く。
export async function listStageCountsByList() {
  if (!pool) return { stages: [], lists: [] };
  try {
    const { rows } = await pool.query(`
      SELECT l.id, l.name, l.owner, u.name AS owner_name,
             COALESCE(NULLIF(btrim(t.stage), ''), '(未設定)') AS stage, count(*)::int AS cnt
        FROM call_lists l
        JOIN call_targets t ON t.list_id = l.id
        LEFT JOIN users u ON u.email = l.owner
       WHERE l.name NOT IN ('アーカイブ', 'リサイクル')
       GROUP BY l.id, l.name, l.owner, u.name, stage`);
    const stageSet = new Set(), map = new Map();
    for (const r of rows) {
      stageSet.add(r.stage);
      if (!map.has(r.id)) map.set(r.id, { id: r.id, name: r.name, owner: (r.owner || "").toLowerCase(), owner_name: r.owner_name || "", total: 0, byStage: {} });
      const o = map.get(r.id);
      o.byStage[r.stage] = (o.byStage[r.stage] || 0) + r.cnt;
      o.total += r.cnt;
    }
    const lists = [...map.values()].sort((a, b) => b.total - a.total);
    const stages = [...stageSet].sort();
    return { stages, lists };
  } catch (e) { console.error("[db] listStageCountsByList", e.message); return { stages: [], lists: [] }; }
}

// ===== リサイクル復活リスト（グループ×担当ごとの器） =====
// 同じ (group_id, owner) で1つだけ作る。既にあればそれを返す（冪等）。
export async function ensureRecycleRevivalList({ groupId, owner, createdBy, name }) {
  if (!pool || !groupId || !owner) return null;
  try {
    const { rows } = await pool.query(
      `SELECT * FROM call_lists WHERE kind='recycle_revival' AND group_id=$1 AND lower(owner)=lower($2) LIMIT 1`,
      [groupId, owner]);
    if (rows[0]) return rows[0];
    let nm = String(name || "").trim();
    if (!nm) {
      let gname = "";
      try { const g = await pool.query(`SELECT name FROM call_list_groups WHERE id=$1`, [groupId]); gname = g.rows[0] ? g.rows[0].name : ""; } catch {}
      nm = `【復活】${gname || "グループ"} - ${owner}`;
    }
    const { rows: ins } = await pool.query(
      `INSERT INTO call_lists (name, owner, created_by, group_id, kind)
       VALUES ($1,$2,$3,$4,'recycle_revival') RETURNING *`,
      [nm.slice(0, 120), String(owner).toLowerCase(), createdBy || null, groupId]);
    return ins[0] || null;
  } catch (e) { console.error("[db] ensureRecycleRevivalList", e.message); return null; }
}
// あるリストのグループID／復活リストかどうか
export async function getListGroupId(listId) {
  if (!pool || !listId) return null;
  try { const { rows } = await pool.query(`SELECT group_id FROM call_lists WHERE id=$1`, [listId]); return rows[0] ? rows[0].group_id : null; }
  catch { return null; }
}
export async function isRevivalList(listId) {
  if (!pool || !listId) return false;
  try { const { rows } = await pool.query(`SELECT kind FROM call_lists WHERE id=$1`, [listId]); return !!rows[0] && rows[0].kind === "recycle_revival"; }
  catch { return false; }
}
// 同じグループの共有リサイクルから、温度A→B→C（同温度は古い順）で1件だけ選ぶ。
// 復活リストに既に入っているもの・除外ID（今記録したリード）は除く。
export async function pickRecycleCandidateForGroup(groupId, excludeId = 0) {
  if (!pool || !groupId) return null;
  try {
    const { rows } = await pool.query(
      `SELECT t.id FROM call_targets t
         JOIN call_lists l ON l.id = t.list_id
        WHERE l.group_id = $1
          AND COALESCE(l.kind,'') <> 'recycle_revival'
          AND COALESCE(t.stage,'') ILIKE '%リサイクル%'
          AND t.id <> $2
        ORDER BY (CASE COALESCE(NULLIF(btrim(t.temperature),''),'A')
                    WHEN 'A' THEN 0 WHEN 'B' THEN 1 WHEN 'C' THEN 2 ELSE 9 END), t.id
        LIMIT 1`, [groupId, excludeId || 0]);
    return rows[0] ? rows[0].id : null;
  } catch (e) { console.error("[db] pickRecycleCandidateForGroup", e.message); return null; }
}
// リサイクル復活リストの一覧（owner指定で絞れる）。件数つき。
export async function listRecycleRevivalLists(owner) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT l.id, l.name, l.owner, l.group_id,
              (SELECT g.name FROM call_list_groups g WHERE g.id = l.group_id) AS group_name,
              (SELECT count(*) FROM call_targets t WHERE t.list_id = l.id) AS 全部
         FROM call_lists l
        WHERE l.kind='recycle_revival' ${owner ? "AND lower(l.owner)=lower($1)" : ""}
        ORDER BY l.id DESC`,
      owner ? [String(owner).toLowerCase()] : []);
    return rows;
  } catch (e) { console.error("[db] listRecycleRevivalLists", e.message); return []; }
}

// リサイクル（ステージにリサイクルを含む）の内訳。リスト別・グループ別・温度別の件数を返す。
// 復活リスト(kind=recycle_revival)に移したものは「復活済み」として別に数える。
export async function recycleBreakdown() {
  if (!pool) return { total: 0, byList: [], byGroup: [], byTemp: {} };
  try {
    const { rows } = await pool.query(
      `SELECT l.id AS list_id, l.name AS list_name, l.kind AS list_kind,
              l.group_id, (SELECT g.name FROM call_list_groups g WHERE g.id = l.group_id) AS group_name,
              COALESCE(NULLIF(btrim(t.temperature),''),'A') AS temp,
              count(*)::int AS n
         FROM call_targets t
         JOIN call_lists l ON l.id = t.list_id
        WHERE COALESCE(t.stage,'') ILIKE '%リサイクル%'
        GROUP BY l.id, l.name, l.kind, l.group_id, group_name, temp`);
    let total = 0;
    const listMap = new Map(), groupMap = new Map(), byTemp = { A: 0, B: 0, C: 0, その他: 0 };
    for (const r of rows) {
      total += r.n;
      const lk = r.list_id;
      if (!listMap.has(lk)) listMap.set(lk, { list_id: r.list_id, list_name: r.list_name, group_name: r.group_name || "(グループ未設定)", 復活リスト: r.list_kind === "recycle_revival", 件数: 0 });
      listMap.get(lk).件数 += r.n;
      const gk = r.group_name || "(グループ未設定)";
      groupMap.set(gk, (groupMap.get(gk) || 0) + r.n);
      byTemp[["A", "B", "C"].includes(r.temp) ? r.temp : "その他"] += r.n;
    }
    const byList = [...listMap.values()].sort((a, b) => b.件数 - a.件数);
    const byGroup = [...groupMap.entries()].map(([group, 件数]) => ({ group, 件数 })).sort((a, b) => b.件数 - a.件数);
    return { total, byGroup, byTemp, byList };
  } catch (e) { console.error("[db] recycleBreakdown", e.message); return { total: 0, byList: [], byGroup: [], byTemp: {}, error: e.message }; }
}

// リサイクルにあるリードの「直近の架電結果（call_logsのresult）」の文言と件数を洗い出す。
// 温度の対応表を作るための診断。リードは触らない。
export async function recycleReasonBreakdown() {
  if (!pool) return { total: 0, reasons: [], noHistory: 0 };
  try {
    const { rows } = await pool.query(
      `WITH rc AS (
         SELECT t.id,
                (SELECT l2.result FROM call_logs l2 WHERE l2.target_id = t.id ORDER BY l2.at DESC LIMIT 1) AS last_result
           FROM call_targets t
           JOIN call_lists cl ON cl.id = t.list_id
          WHERE COALESCE(t.stage,'') ILIKE '%リサイクル%'
       )
       SELECT COALESCE(NULLIF(btrim(last_result),''),'(履歴なし)') AS reason, count(*)::int AS n
         FROM rc GROUP BY reason ORDER BY n DESC`);
    let total = 0, noHistory = 0;
    const reasons = [];
    for (const r of rows) {
      total += r.n;
      if (r.reason === "(履歴なし)") noHistory = r.n;
      reasons.push({ reason: r.reason, 件数: r.n });
    }
    return { total, noHistory, reasons };
  } catch (e) { console.error("[db] recycleReasonBreakdown", e.message); return { total: 0, reasons: [], noHistory: 0, error: e.message }; }
}

// 既存リサイクルのリードに、断り理由（履歴の直近結果＋メモ）から温度を一括で付ける。
// 粗い対応：履歴なし=A／明確拒否系=C／お断り系=B（メモに「押せば/優しい/あと一押し」等があればA）／その他=A。
// dryRun=true なら件数の試算だけ（リードは触らない）。
// 断り理由（直近の結果＋メモ）から温度を返す。対象外は null。
// 対応表：現在使われていない/アポ獲得=対象外、履歴なし/不在/コールのみ/問い合わせ=A、
// 前向きメモ=A、明確拒否/受付ブロック=C、お断り系=B。
export function recycleTempOf(res, memo) {
  const r = String(res || ""), m = String(memo || "");
  if (/現在使われて|現アナ|欠番|不通|使われていない番号/.test(r)) return null;
  if (/アポ獲得/.test(r)) return null;
  if (!r) return "A";
  if (/押せば|優しい|あと一押し|見込み|前向き/.test(m)) return "A";
  if (/明確|今後は結構|新規.*お断り|二度と|着信拒否/.test(r + m)) return "C";
  if (/受付ブロック/.test(r)) return "C";
  if (/お断り|断り|ニーズなし|興味な/.test(r)) return "B";
  if (/不在/.test(r)) return "A";
  return "A";
}

export async function tagRecycleTemperatures({ dryRun = true, onlyMissing = true } = {}) {
  if (!pool) return {対象: 0, 内訳: {}, 更新: 0 };
  try {
    const cond = [`COALESCE(t.stage,'') ILIKE '%リサイクル%'`];
    if (onlyMissing) cond.push(`COALESCE(NULLIF(btrim(t.temperature),''),'') = ''`);  // まだ温度が無いものだけ
    const { rows } = await pool.query(
      `SELECT t.id,
              (SELECT l.result FROM call_logs l WHERE l.target_id=t.id ORDER BY l.at DESC LIMIT 1) AS last_result,
              (SELECT l.memo   FROM call_logs l WHERE l.target_id=t.id ORDER BY l.at DESC LIMIT 1) AS last_memo
         FROM call_targets t
        WHERE ${cond.join(" AND ")}`);
    const 内訳 = { A: 0, B: 0, C: 0, 対象外: 0 };
    const plan = [];
    for (const row of rows) {
      const temp = recycleTempOf(row.last_result, row.last_memo);
      if (!temp) { 内訳.対象外 = (内訳.対象外 || 0) + 1; continue; }   // 温度を付けない
      内訳[temp] = (内訳[temp] || 0) + 1;
      plan.push({ id: row.id, temp });
    }
    let 更新 = 0;
    if (!dryRun) {
      for (const p of plan) {
        try { await pool.query(`UPDATE call_targets SET temperature=$2 WHERE id=$1`, [p.id, p.temp]); 更新++; }
        catch (e) { console.error("[db] tagRecycleTemperatures update", p.id, e.message); }
      }
    }
    return { 対象: rows.length, 内訳, 更新, dryRun };
  } catch (e) { console.error("[db] tagRecycleTemperatures", e.message); return { 対象: 0, 内訳: {}, 更新: 0, error: e.message }; }
}

// リサイクル（まとめ）のリードを、インサイド各メンバーに「元グループ×そのメンバーの復活リスト」へ
// 温度A→B→C（同温度は古い順）で、1人あたり perMember 件ずつ配る。
// dryRun=true なら試算（動かさない）。members は [{email,name}] のインサイド一覧。
export async function distributeRecycleToRevival({ members = [], perMember = 50, dryRun = true, createdBy = null } = {}) {
  if (!pool) return { ok: false, error: "no pool" };
  const insiders = (members || []).map((m) => ({ email: String(m.email || "").toLowerCase(), name: m.name || m.email })).filter((m) => m.email);
  if (!insiders.length) return { ok: false, error: "インサイドがいません" };
  try {
    // 対象リード（対象外＝現在使われていない/アポ獲得 は除外）。温度A→B→C→古い順。
    const { rows } = await pool.query(
      `SELECT t.id, l.group_id,
              (SELECT g.name FROM call_list_groups g WHERE g.id = l.group_id) AS group_name,
              COALESCE(NULLIF(btrim(t.temperature),''),'A') AS temp,
              (SELECT l2.result FROM call_logs l2 WHERE l2.target_id=t.id ORDER BY l2.at DESC LIMIT 1) AS last_result
         FROM call_targets t
         JOIN call_lists l ON l.id = t.list_id
        WHERE COALESCE(t.stage,'') ILIKE '%リサイクル%'
          AND COALESCE(t.stage,'') NOT ILIKE '%アーカイブ%'
          AND COALESCE(t.status,'') !~ '使われて|現在使わ|現アナ|欠番|不通'
          AND COALESCE(l.kind,'') <> 'recycle_revival'
        ORDER BY (CASE COALESCE(NULLIF(btrim(t.temperature),''),'A')
                    WHEN 'A' THEN 0 WHEN 'B' THEN 1 WHEN 'C' THEN 2 ELSE 9 END), t.id`);
    const 対象外RE = /現在使われて|現アナ|欠番|不通|使われていない番号|アポ獲得/;
    const pool2 = rows.filter((r) => !対象外RE.test(String(r.last_result || "")));

    // ラウンドロビンで各メンバーへ perMember 件ずつ。グループ未設定(group_idなし)は配れないので別集計。
    const assignByMember = new Map();     // email -> [{id, group_id, group_name, temp}]
    for (const m of insiders) assignByMember.set(m.email, []);
    let 配布不可_グループ未設定 = 0;
    let idx = 0;
    const emails = insiders.map((m) => m.email);
    for (const r of pool2) {
      if (!r.group_id) { 配布不可_グループ未設定++; continue; }
      // 次に「まだ perMember に達していない」メンバーを探す
      let placed = false;
      for (let k = 0; k < emails.length; k++) {
        const em = emails[(idx + k) % emails.length];
        if (assignByMember.get(em).length < perMember) {
          assignByMember.get(em).push({ id: r.id, group_id: r.group_id, group_name: r.group_name || "", temp: r.temp });
          idx = (idx + k + 1) % emails.length;
          placed = true; break;
        }
      }
      if (!placed) break;   // 全員 perMember 達成
    }

    // 試算サマリ
    const summary = insiders.map((m) => {
      const arr = assignByMember.get(m.email) || [];
      const byTemp = { A: 0, B: 0, C: 0 };
      const byGroup = {};
      for (const a of arr) { byTemp[["A", "B", "C"].includes(a.temp) ? a.temp : "A"]++; byGroup[a.group_name || "(未設定)"] = (byGroup[a.group_name || "(未設定)"] || 0) + 1; }
      return { email: m.email, name: m.name, 件数: arr.length, byTemp, byGroup };
    });
    const 配布予定 = summary.reduce((s, x) => s + x.件数, 0);

    if (dryRun) {
      return { ok: true, dryRun: true, 対象プール: pool2.length, 配布予定, 配布不可_グループ未設定, perMember, members: summary };
    }

    // 実行：メンバー×グループごとに復活リストを用意し、moveでまとめて移す
    let 移動 = 0;
    for (const m of insiders) {
      const arr = assignByMember.get(m.email) || [];
      // グループごとにまとめる
      const byG = new Map();
      for (const a of arr) { if (!byG.has(a.group_id)) byG.set(a.group_id, []); byG.get(a.group_id).push(a.id); }
      for (const [gid, ids] of byG) {
        const rev = await ensureRecycleRevivalList({ groupId: gid, owner: m.email, createdBy });
        if (!rev) continue;
        const moved = await moveCallTargets(ids, rev.id).catch(() => 0);
        移動 += (typeof moved === "number" ? moved : ids.length);
      }
    }
    return { ok: true, dryRun: false, 対象プール: pool2.length, 移動, 配布不可_グループ未設定, perMember, members: summary };
  } catch (e) { console.error("[db] distributeRecycleToRevival", e.message); return { ok: false, error: e.message }; }
}

// リサイクル(まとめ)のリードを、インサイド各メンバーへ「1人あたり perMember 件」割り振る。
// ・並びは温度A→B→C（同温度は古い順）＝取れそうな順。
// ・対象外（温度が付いていない＝現在使われていない/アポ獲得 等、または明示除外）は配らない。
// ・各リードは「元のグループ × そのメンバー」の復活リスト(ensureRecycleRevivalList)へ入れる（グループ厳守）。
// ・既に復活リスト(kind=recycle_revival)に入っているものは対象にしない。
// dryRun=true なら誰に何件かの試算だけ（リードは動かさない）。
export async function distributeRecycleToMembers({ members = [], perMember = 50, dryRun = true, createdBy = null } = {}) {
  if (!pool) return { 対象候補: 0, 配布予定: 0, byMember: [], dryRun };
  const mem = (members || []).map((m) => ({ email: String(m.email || "").toLowerCase(), name: m.name || m.email })).filter((m) => m.email);
  if (!mem.length) return { 対象候補: 0, 配布予定: 0, byMember: [], dryRun, error: "メンバーがいません" };
  try {
    // 候補：リサイクルのリードで、まだ復活リストに入っていない・温度がついている（対象外は除外）・グループがある。
    const { rows } = await pool.query(
      `SELECT t.id, t.temperature AS temp, l.group_id
         FROM call_targets t
         JOIN call_lists l ON l.id = t.list_id
        WHERE COALESCE(t.stage,'') ILIKE '%リサイクル%'
          AND COALESCE(t.stage,'') NOT ILIKE '%アーカイブ%'
          AND COALESCE(t.status,'') !~ '使われて|現在使わ|現アナ|欠番|不通'
          AND COALESCE(l.kind,'') <> 'recycle_revival'
          AND l.group_id IS NOT NULL
          AND COALESCE(NULLIF(btrim(t.temperature),''),'') <> ''
        ORDER BY (CASE COALESCE(NULLIF(btrim(t.temperature),''),'A')
                    WHEN 'A' THEN 0 WHEN 'B' THEN 1 WHEN 'C' THEN 2 ELSE 9 END), t.id`);
    const 対象候補 = rows.length;
    // 候補が0のとき、どの条件で落ちているかを返す（グループ未設定・温度なし・復活リスト内）
    let 除外内訳 = null;
    if (!対象候補) {
      try {
        const { rows: dg } = await pool.query(
          `SELECT
             count(*) FILTER (WHERE COALESCE(l.kind,'') = 'recycle_revival')::int AS 復活リスト内,
             count(*) FILTER (WHERE COALESCE(l.kind,'') <> 'recycle_revival' AND l.group_id IS NULL)::int AS グループ未設定,
             count(*) FILTER (WHERE COALESCE(l.kind,'') <> 'recycle_revival' AND l.group_id IS NOT NULL
                                AND COALESCE(NULLIF(btrim(t.temperature),''),'') = '')::int AS 温度なし,
             count(*)::int AS リサイクル合計
             FROM call_targets t JOIN call_lists l ON l.id = t.list_id
            WHERE COALESCE(t.stage,'') ILIKE '%リサイクル%'`);
        除外内訳 = dg[0] || null;
      } catch {}
    }
    // メンバーへ順番に perMember 件ずつ（温度順の並びのまま先頭から詰める）
    const perList = new Map();   // key: `${email}|${groupId}` -> [ids]
    const byMemberCount = new Map();
    let idx = 0;
    for (const m of mem) {
      let got = 0;
      while (got < perMember && idx < rows.length) {
        const r = rows[idx++];
        const key = `${m.email}|${r.group_id}`;
        if (!perList.has(key)) perList.set(key, []);
        perList.get(key).push(r.id);
        got++;
      }
      byMemberCount.set(m.email, got);
      if (idx >= rows.length) break;
    }
    const 配布予定 = [...byMemberCount.values()].reduce((a, b) => a + b, 0);
    const byMember = mem.map((m) => ({ email: m.email, name: m.name, 件数: byMemberCount.get(m.email) || 0 }));

    if (!dryRun) {
      for (const [key, ids] of perList.entries()) {
        const [email, gidStr] = key.split("|");
        const groupId = parseInt(gidStr, 10);
        const rev = await ensureRecycleRevivalList({ groupId, owner: email, createdBy });
        if (rev && ids.length) await moveCallTargets(ids, rev.id);
      }
    }
    return { 対象候補, 配布予定, byMember, dryRun, ...(除外内訳 ? { 除外内訳 } : {}) };
  } catch (e) { console.error("[db] distributeRecycleToMembers", e.message); return { 対象候補: 0, 配布予定: 0, byMember: [], dryRun, error: e.message }; }
}

// 復活リストに入ってしまった「アーカイブ相当」のリードを、まとめてアーカイブへ戻す。
// ステージを ARCHIVE（引数）にし、復活リストから外す（元リストが分からないため、担当はそのまま）。
// dryRun=true なら件数の試算だけ。
export async function pullArchivedFromRevival({ archiveStage = "99アーカイブ", dryRun = true } = {}) {
  if (!pool) return { 対象: 0, 戻した: 0 };
  try {
    const { rows } = await pool.query(
      `SELECT t.id, t.company, t.stage, t.status
         FROM call_targets t
         JOIN call_lists l ON l.id = t.list_id
        WHERE COALESCE(l.kind,'') = 'recycle_revival'
          AND ( COALESCE(t.stage,'') ILIKE '%アーカイブ%'
             OR COALESCE(t.status,'') ~ '使われて|現在使わ|現アナ|欠番|不通' )`);
    if (dryRun) return { 対象: rows.length, 戻した: 0, dryRun: true };
    let 戻した = 0;
    for (const r of rows) {
      try {
        await pool.query(`UPDATE call_targets SET stage=$2, temperature=NULL WHERE id=$1`, [r.id, archiveStage]);
        戻した++;
      } catch (e) { console.error("[db] pullArchivedFromRevival", r.id, e.message); }
    }
    return { 対象: rows.length, 戻した, dryRun: false };
  } catch (e) { console.error("[db] pullArchivedFromRevival", e.message); return { 対象: 0, 戻した: 0, error: e.message }; }
}

// 復活リストに入ってしまった「アーカイブ相当」のリードを、アーカイブに戻す。
// 対象：kind='recycle_revival' のリストにいて、ステージがアーカイブ／ステータスが現在使われていない系。
// dryRun=true なら件数だけ数える。戻すときはステージをアーカイブにし、担当を外す。
export async function revertArchivedFromRevival({ dryRun = true, archiveStage = "99アーカイブ" } = {}) {
  if (!pool) return { 対象: 0, 戻した: 0 };
  try {
    const where = `l.kind='recycle_revival'
        AND ( COALESCE(t.stage,'') ILIKE '%アーカイブ%'
              OR COALESCE(t.status,'') ~ '使われて|現在使わ|現アナ|欠番|不通' )`;
    const { rows } = await pool.query(
      `SELECT t.id, l.group_id FROM call_targets t JOIN call_lists l ON l.id=t.list_id WHERE ${where}`);
    if (dryRun || !rows.length) return { 対象: rows.length, 戻した: 0, dryRun };
    // 復活リストから出す：同じグループの通常リスト（復活リストでない）へ戻す。
    // 戻し先が無ければ、そのままステージだけアーカイブにする（一覧には出ない）。
    const 戻し先 = new Map();
    for (const r of rows) {
      if (戻し先.has(r.group_id)) continue;
      const { rows: dst } = await pool.query(
        `SELECT id FROM call_lists
          WHERE group_id=$1 AND COALESCE(kind,'') <> 'recycle_revival'
          ORDER BY id LIMIT 1`, [r.group_id]);
      戻し先.set(r.group_id, dst[0] ? dst[0].id : null);
    }
    let 戻した = 0;
    for (const r of rows) {
      const to = 戻し先.get(r.group_id);
      try {
        if (to) await pool.query(`UPDATE call_targets SET list_id=$2 WHERE id=$1`, [r.id, to]);
        await pool.query(
          `UPDATE call_targets SET stage=$2, assigned_to=NULL, temperature=NULL WHERE id=$1`,
          [r.id, archiveStage]);
        戻した++;
      } catch (e) { console.error("[db] revertArchived 1件", r.id, e.message); }
    }
    return { 対象: rows.length, 戻した, dryRun: false };
  } catch (e) { console.error("[db] revertArchivedFromRevival", e.message); return { 対象: 0, 戻した: 0, error: e.message }; }
}

// 全メンバーのリストを横断して、会社名などでリードを探す（管理者だけが使う想定）。
// 「どのリストの・誰の担当か」も返すので、誰が持っているかが分かる。
export async function searchAllLeads(q, { limit = 300 } = {}) {
  if (!pool) return [];
  const kw = String(q || "").trim();
  if (!kw) return [];
  try {
    if (!normCallQuery(kw)) return [];
    const like = `%${normCallQuery(kw)}%`;
    const { rows } = await pool.query(
      `SELECT t.id, t.company, t.person, t.phone, t.email, t.stage, t.status,
              t.assigned_to, t.done, t.next_call_at, t.lead_id, t.temperature,
              l.id AS list_id, l.name AS list_name, l.owner AS list_owner, l.kind AS list_kind,
              COALESCE(l.hidden,false) AS list_hidden, COALESCE(l.closed,false) AS list_closed,
              (SELECT g.name FROM call_list_groups g WHERE g.id = l.group_id) AS group_name,
              (SELECT lu.name FROM users lu WHERE lower(lu.email) = lower(l.owner) LIMIT 1) AS list_owner_name,
              u.name AS owner_name,
              (SELECT count(*) FROM call_logs cl WHERE cl.target_id = t.id) AS 履歴数,
              (SELECT cl.result FROM call_logs cl WHERE cl.target_id = t.id ORDER BY cl.at DESC LIMIT 1) AS 最終結果,
              (SELECT cl.at FROM call_logs cl WHERE cl.target_id = t.id ORDER BY cl.at DESC LIMIT 1) AS 最終日時,
              (SELECT cl.memo FROM call_logs cl WHERE cl.target_id = t.id AND coalesce(btrim(cl.memo),'') <> '' ORDER BY cl.at DESC LIMIT 1) AS 最終メモ
         FROM call_targets t
         JOIN call_lists l ON l.id = t.list_id
         LEFT JOIN users u ON lower(u.email) = lower(coalesce(t.assigned_to, l.owner))
        WHERE (${callQueryWhere(1)}
               OR ($3 <> '' AND regexp_replace(coalesce(t.phone,''), '[^0-9]', '', 'g') LIKE $3))
        ORDER BY COALESCE(l.closed,false), t.company, t.id
        LIMIT $2`, [like, Math.min(1000, Math.max(1, parseInt(limit, 10) || 300)), (kw.replace(/[^0-9]/g, "").length >= 4 ? `%${kw.replace(/[^0-9]/g, "")}%` : "")]);
    return rows;
  } catch (e) { console.error("[db] searchAllLeads", e.message); return []; }
}

// アポ獲得者が、どれだけ埋まっているかを数える（自動照合が効いているかの確認用）。
export async function apoSetterCoverage({ from, to } = {}) {
  if (!pool) return { total: 0, 設定あり: 0, 未設定: 0, 手入力: 0, 自動: 0, 内訳: [], 未設定の例: [] };
  try {
    const cond = [], p = []; let i = 1;
    if (from) { cond.push(`created_at >= $${i++}`); p.push(from); }
    if (to) { cond.push(`created_at < ($${i++}::date + interval '1 day')`); p.push(to); }
    const where = cond.length ? "WHERE " + cond.join(" AND ") : "";
    const { rows: sum } = await pool.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE COALESCE(NULLIF(btrim(apo_setter),''),'') <> '')::int AS 設定あり,
              count(*) FILTER (WHERE COALESCE(NULLIF(btrim(apo_setter),''),'') = '')::int AS 未設定,
              count(*) FILTER (WHERE apo_setter_manual IS TRUE)::int AS 手入力
         FROM meetings ${where}`, p);
    const { rows: by } = await pool.query(
      `SELECT COALESCE(NULLIF(btrim(apo_setter),''),'(未設定)') AS 獲得者, count(*)::int AS 件数
         FROM meetings ${where} GROUP BY 獲得者 ORDER BY 件数 DESC`, p);
    const { rows: ex } = await pool.query(
      `SELECT bot_id, title, created_at FROM meetings
        ${where ? where + " AND" : "WHERE"} COALESCE(NULLIF(btrim(apo_setter),''),'') = ''
        ORDER BY created_at DESC LIMIT 10`, p);
    const s = sum[0] || {};
    return {
      total: s.total || 0, 設定あり: s["設定あり"] || 0, 未設定: s["未設定"] || 0,
      手入力: s["手入力"] || 0, 自動: (s["設定あり"] || 0) - (s["手入力"] || 0),
      内訳: by, 未設定の例: ex,
    };
  } catch (e) { console.error("[db] apoSetterCoverage", e.message); return { error: e.message }; }
}

// ===== ナーチャリング（育っている見込み）=====
// 中身：ジャッジ／営業フォロー のリード。
// ただし アポ獲得・ユーザー・失注・アーカイブ・リサイクル・死番 は入れない。
const NURTURE_WHERE = `
  ( COALESCE(t.stage,'') ILIKE '%ジャッジ%'
    OR COALESCE(t.status,'') ILIKE '%ジャッジ%'
    OR COALESCE(t.status,'') ILIKE '%営業フォロー%'
    OR COALESCE(t.stage,'') ILIKE '%営業フォロー%' )
  AND COALESCE(t.stage,'')  !~ 'アポ|ユーザー|失注|アーカイブ|リサイクル'
  AND COALESCE(t.status,'') !~ 'アポ獲得|ユーザー|使われて|現在使わ|現アナ|欠番|不通'
`;   // 2026-09-30：全リスト（過去失注グループ・終了・非表示のリストも）のジャッジ・営業フォローを対象にする
// メンバーごとのナーチャリング件数（担当＝assigned_to、無ければリストの持ち主）
export async function nurtureCountsByMember() {
  if (!pool) return [];
  try {
    // 数え方は2つを足し合わせる：
    //  ・【ナーチャリング】リストに入っているもの（移動済み。中身はそのまま数える）
    //  ・まだ移していない、ジャッジ／営業フォローのもの
    const { rows } = await pool.query(
      `SELECT lower(COALESCE(NULLIF(btrim(t.assigned_to),''), l.owner)) AS email,
              count(*)::int AS 件数,
              count(*) FILTER (WHERE COALESCE(l.kind,'') = 'nurture' OR l.name LIKE '【ナーチャリング】%')::int AS リスト内
         FROM call_targets t
         JOIN call_lists l ON l.id = t.list_id
        WHERE COALESCE(l.kind,'') = 'nurture' OR l.name LIKE '【ナーチャリング】%' OR (${NURTURE_WHERE})
        GROUP BY email
        ORDER BY 件数 DESC`);
    const emails = rows.map((r) => r.email).filter(Boolean);
    let names = {};
    if (emails.length) {
      const { rows: us } = await pool.query(
        `SELECT lower(email) AS email, name FROM users WHERE lower(email) = ANY($1::text[])`, [emails]);
      for (const u of us) names[u.email] = u.name;
      // users に名前が無い人は、ナーチャリングリストの名前（【ナーチャリング】◯◯）から取る
      const { rows: nl } = await pool.query(
        `SELECT lower(owner) AS email, name FROM call_lists
          WHERE (COALESCE(kind,'') = 'nurture' OR name LIKE '【ナーチャリング】%')
            AND lower(owner) = ANY($1::text[])`, [emails]);
      for (const l of nl) {
        if (names[l.email]) continue;
        const nm = String(l.name || "").replace(/^【ナーチャリング】\s*/, "").trim();
        if (nm) names[l.email] = nm;
      }
    }
    return rows.filter((r) => r.email).map((r) => ({ email: r.email, name: names[r.email] || r.email, 件数: r.件数, リスト内: r.リスト内 }));
  } catch (e) { console.error("[db] nurtureCountsByMember", e.message); return []; }
}
// ナーチャリング（ジャッジ・営業フォロー）のリードを、元リストに置いたまま「まとめビュー」として返す。
// 担当（assigned_to、無ければリストの持ち主）がそのメンバーのぶんだけ。かける画面の仮想リスト用。
export async function listNurtureTargetsForMember(member, { q = "", limit = 2000, until = "" } = {}) {
  if (!pool) return [];
  const m = String(member || "").trim().toLowerCase();
  try {
    const p = [];
    let where = `(${NURTURE_WHERE})`;
    if (m) { p.push(m); where += ` AND lower(COALESCE(NULLIF(btrim(t.assigned_to),''), l.owner)) = $${p.length}`; }   // 空なら全体（管理の「ナーチャリング」用）
    if (q && normCallQuery(q)) { p.push(`%${normCallQuery(q)}%`); where += ` AND ${callQueryWhere(p.length)}`; }
    // 今週かける予定：次回架電日が until まで（期限切れも含む）
    if (until) { p.push(until); where += ` AND t.next_call_at IS NOT NULL AND t.next_call_at <= $${p.length}::timestamptz AND NOT COALESCE(t.done, false)`; }
    p.push(Math.max(1, Math.min(20000, limit)));
    const { rows } = await pool.query(
      `SELECT t.*,
              l.owner AS _list_owner, l.group_id AS _list_group_id, l.name AS _list_name,
              (SELECT g.name FROM call_list_groups g WHERE g.id = l.group_id) AS _list_group_name,
              (SELECT count(*) FROM call_logs cl WHERE cl.target_id = t.id) AS 履歴数,
              (SELECT count(*) FROM call_logs cl WHERE cl.target_id = t.id AND cl.sf_task_id IS NULL) AS 未送信数,
              (SELECT cl.result FROM call_logs cl WHERE cl.target_id = t.id ORDER BY cl.at DESC LIMIT 1) AS 最終結果,
              (SELECT cl.at FROM call_logs cl WHERE cl.target_id = t.id ORDER BY cl.at DESC LIMIT 1) AS 最終日時,
              (SELECT cl.memo FROM call_logs cl WHERE cl.target_id = t.id AND coalesce(btrim(cl.memo),'') <> '' ORDER BY cl.at DESC LIMIT 1) AS 最終メモ
         FROM call_targets t
         JOIN call_lists l ON l.id = t.list_id
        WHERE ${where}
        ORDER BY (COALESCE(l.closed, false) OR COALESCE(l.hidden, false)), t.id DESC
        LIMIT $${p.length}`, p);
    // 終了・非表示のリストも含めるので、同じリードが複数リストにあるときは1件にまとめる（開いているリストの方を残す）
    const seen = new Set(), out = [];
    for (const r of rows) {
      const k = r.lead_id ? "L:" + String(r.lead_id).slice(0, 15)
        : "C:" + normCompanyKey(r.company) + "|" + String(r.phone || "").replace(/\D/g, "").slice(-9) + "|" + String(r.person || "").replace(/[\s　]/g, "");
      if (seen.has(k)) continue;
      seen.add(k); out.push(r);
    }
    return out;
  } catch (e) { console.error("[db] listNurtureTargetsForMember", e.message); return []; }
}
// ナーチャリングの件数（全体・今週かける予定、担当メンバー別）。担当＝assigned_to、無ければリストの持ち主。
export async function nurtureSummary(untilIso) {
  const out = { total: 0, week: 0, byMember: {} };
  if (!pool) return out;
  try {
    const { rows } = await pool.query(
      `SELECT lower(COALESCE(NULLIF(btrim(t.assigned_to),''), l.owner, '')) AS email,
              count(*)::int AS n,
              count(*) FILTER (WHERE t.next_call_at IS NOT NULL AND t.next_call_at <= $1::timestamptz AND NOT COALESCE(t.done,false))::int AS w
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE (${NURTURE_WHERE})
        GROUP BY 1`, [untilIso]);
    for (const r of rows) {
      out.total += r.n; out.week += r.w;
      if (r.email) out.byMember[r.email] = { all: r.n, week: r.w };
    }
  } catch (e) { console.error("[db] nurtureSummary", e.message); }
  return out;
}
// 架電先の担当を付け替える（リストはそのまま）
export async function assignTargetsTo(ids, email) {
  if (!pool) return 0;
  const nums = [...new Set((ids || []).map((x) => parseInt(x, 10)).filter(Boolean))];
  if (!nums.length || !email) return 0;
  try {
    const r = await pool.query(`UPDATE call_targets SET assigned_to = $2 WHERE id = ANY($1::int[])`, [nums, String(email).trim().toLowerCase()]);
    return r.rowCount;
  } catch (e) { console.error("[db] assignTargetsTo", e.message); return 0; }
}

// ナーチャリングリスト（担当ごとに1つ）。無ければ作る。
export async function ensureNurtureList({ owner, createdBy, name }) {
  if (!pool || !owner) return null;
  try {
    const { rows } = await pool.query(
      `SELECT * FROM call_lists WHERE kind='nurture' AND lower(owner)=lower($1) LIMIT 1`, [owner]);
    if (rows[0]) return rows[0];
    //   【ナーチャリング】のリストは、もう新しく作らない（2026-11-28 田中さん「自動で作るのも止めて」）。今あるものだけ使う
    if (process.env.NURTURE_CREATE !== "1") return null;
    let nm = String(name || "").trim();
    if (!nm) {
      let who = owner;
      try { const u = await pool.query(`SELECT name FROM users WHERE lower(email)=lower($1)`, [owner]); if (u.rows[0] && u.rows[0].name) who = u.rows[0].name; } catch {}
      nm = `【ナーチャリング】${who}`;
    }
    const { rows: ins } = await pool.query(
      `INSERT INTO call_lists (name, owner, created_by, kind) VALUES ($1,$2,$3,'nurture') RETURNING *`,
      [nm.slice(0, 120), String(owner).toLowerCase(), createdBy || null]);
    return ins[0] || null;
  } catch (e) { console.error("[db] ensureNurtureList", e.message); return null; }
}
// 対象リードを、担当ごとのナーチャリングリストへ移す。dryRun=true なら件数だけ。
export async function moveToNurtureLists({ dryRun = true, createdBy = null } = {}) {
  if (!pool) return { 対象: 0, 移動: 0, byMember: [] };
  try {
    const { rows } = await pool.query(
      `SELECT t.id, lower(COALESCE(NULLIF(btrim(t.assigned_to),''), l.owner)) AS email
         FROM call_targets t
         JOIN call_lists l ON l.id = t.list_id
        WHERE ${NURTURE_WHERE} AND COALESCE(l.kind,'') <> 'nurture'`);
    const byM = new Map();
    for (const r of rows) { if (!r.email) continue; if (!byM.has(r.email)) byM.set(r.email, []); byM.get(r.email).push(r.id); }
    const byMember = [...byM.entries()].map(([email, ids]) => ({ email, 件数: ids.length }));
    if (dryRun) return { 対象: rows.length, 移動: 0, byMember, dryRun: true };
    let 移動 = 0;
    for (const [email, ids] of byM.entries()) {
      const list = await ensureNurtureList({ owner: email, createdBy });
      if (!list) continue;
      try {
        // 元のリスト（id・名前）を覚えてから移す。あとで「元へ戻す」ができるように。
        await pool.query(
          `UPDATE call_targets t
              SET nurture_from_id = t.list_id,
                  nurture_from_name = (SELECT name FROM call_lists WHERE id = t.list_id),
                  nurture_moved_at = COALESCE(
                    (SELECT max(cl.at) FROM call_logs cl WHERE cl.target_id = t.id),
                    now()),
                  list_id = $2, assigned_to = $3
            WHERE t.id = ANY($1::int[])`, [ids, list.id, email]);
        移動 += ids.length;
      } catch (e) { console.error("[db] moveToNurtureLists move", email, e.message); }
    }
    return { 対象: rows.length, 移動, byMember, dryRun: false };
  } catch (e) { console.error("[db] moveToNurtureLists", e.message); return { 対象: 0, 移動: 0, byMember: [], error: e.message }; }
}

// ジャッジ・営業フォローだったのにリサイクルへ落ちてしまったリードを、ナーチャリングへ戻す（全メンバー）。
export async function revertRecycledJudgeFollow({ dryRun = true, createdBy = null } = {}) {
  if (!pool) return { 対象: 0, 戻した: 0, byMember: [] };
  try {
    const { rows } = await pool.query(
      `SELECT t.id, lower(COALESCE(NULLIF(btrim(t.assigned_to),''), l.owner)) AS email
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE COALESCE(t.stage,'') ILIKE '%リサイクル%'
          AND ( COALESCE(t.status,'') ILIKE '%営業フォロー%'
             OR COALESCE(t.stage,'')  ILIKE '%営業フォロー%'
             OR t.nurture_from_id IS NOT NULL )
          AND COALESCE(l.kind,'') <> 'nurture'`);
    const byM = new Map();
    for (const r of rows) { if (!r.email) continue; if (!byM.has(r.email)) byM.set(r.email, []); byM.get(r.email).push(r.id); }
    const byMember = [...byM.entries()].map(([email, ids]) => ({ email, 件数: ids.length }));
    if (dryRun) return { 対象: rows.length, 戻した: 0, byMember, dryRun: true };
    let 戻した = 0;
    for (const [email, ids] of byM.entries()) {
      const list = await ensureNurtureList({ owner: email, createdBy });
      if (!list) continue;
      try {
        // リサイクル状態を解除してナーチャリングへ。ランク・温度もクリア。
        await pool.query(
          `UPDATE call_targets
              SET list_id = $2, assigned_to = $3, stage = NULL, temperature = NULL,
                  absent_rank = NULL, absent_rank_at = NULL, done = false
            WHERE id = ANY($1::int[])`, [ids, list.id, email]);
        戻した += ids.length;
      } catch (e) { console.error("[db] revertRecycledJudgeFollow move", email, e.message); }
    }
    return { 対象: rows.length, 戻した, byMember, dryRun: false };
  } catch (e) { console.error("[db] revertRecycledJudgeFollow", e.message); return { 対象: 0, 戻した: 0, byMember: [], error: e.message }; }
}

// ナーチャリングリストのリードを、元のリストへ戻す。
// ids を渡せばそれだけ、owner を渡せばその人のぶん全部。
export async function revertFromNurture({ ids = null, owner = "", dryRun = false } = {}) {
  if (!pool) return { 対象: 0, 戻した: 0 };
  try {
    const cond = [`l.kind = 'nurture'`, `t.nurture_from_id IS NOT NULL`], p = []; let i = 1;
    if (Array.isArray(ids) && ids.length) { cond.push(`t.id = ANY($${i++}::int[])`); p.push(ids.map((x) => parseInt(x, 10)).filter(Boolean)); }
    if (owner) { cond.push(`lower(l.owner) = lower($${i++})`); p.push(String(owner)); }
    const { rows } = await pool.query(
      `SELECT t.id, t.nurture_from_id FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE ${cond.join(" AND ")}`, p);
    if (dryRun || !rows.length) return { 対象: rows.length, 戻した: 0, dryRun };
    let 戻した = 0;
    for (const r of rows) {
      try {
        // 元のリストがまだ残っているときだけ戻す
        const { rows: ex } = await pool.query(`SELECT id FROM call_lists WHERE id=$1`, [r.nurture_from_id]);
        if (!ex[0]) continue;
        await pool.query(
          `UPDATE call_targets SET list_id=$2, nurture_from_id=NULL, nurture_from_name=NULL WHERE id=$1`,
          [r.id, r.nurture_from_id]);
        戻した++;
      } catch (e) { console.error("[db] revertFromNurture 1件", r.id, e.message); }
    }
    return { 対象: rows.length, 戻した };
  } catch (e) { console.error("[db] revertFromNurture", e.message); return { 対象: 0, 戻した: 0, error: e.message }; }
}

// リストの表示／非表示を切り替える（データは消さない）
export async function setCallListHidden(listId, hidden) {
  if (!pool || !listId) return null;
  try {
    const { rows } = await pool.query(
      `UPDATE call_lists SET hidden = $2 WHERE id = $1 RETURNING id, name, hidden`,
      [listId, !!hidden]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setCallListHidden", e.message); return null; }
}

// リードの「担当者名・メール・SFの紐づけ」を、空欄のときだけ埋める。
export async function fillCallTargetContact(id, { person, email, leadId } = {}) {
  if (!pool || !id) return null;
  const sets = [], vals = []; let i = 1;
  if (person) { sets.push(`person = COALESCE(NULLIF(btrim(person),''), $${i++})`); vals.push(String(person)); }
  if (email) { sets.push(`email = COALESCE(NULLIF(btrim(email),''), $${i++})`); vals.push(String(email)); }
  if (leadId) { sets.push(`lead_id = COALESCE(NULLIF(btrim(lead_id),''), $${i++})`); vals.push(String(leadId)); }
  if (!sets.length) return null;
  vals.push(id);
  try {
    const { rows } = await pool.query(`UPDATE call_targets SET ${sets.join(", ")} WHERE id = $${i} RETURNING id`, vals);
    return rows[0] || null;
  } catch (e) { console.error("[db] fillCallTargetContact", e.message); return null; }
}

// ナーチャリングの条件がデータと合っているかを確認する（実際のステージ・ステータスの値と件数）。
export async function nurtureDiag() {
  if (!pool) return {};
  try {
    const { rows: stages } = await pool.query(
      `SELECT COALESCE(NULLIF(btrim(stage),''),'(空)') AS ステージ, count(*)::int AS 件数
         FROM call_targets GROUP BY 1 ORDER BY 2 DESC LIMIT 30`);
    const { rows: statuses } = await pool.query(
      `SELECT COALESCE(NULLIF(btrim(status),''),'(空)') AS ステータス, count(*)::int AS 件数
         FROM call_targets GROUP BY 1 ORDER BY 2 DESC LIMIT 30`);
    const { rows: hit } = await pool.query(
      `SELECT count(*)::int AS 条件に合う FROM call_targets t JOIN call_lists l ON l.id=t.list_id WHERE ${NURTURE_WHERE}`);
    const { rows: judge } = await pool.query(
      `SELECT count(*)::int AS ジャッジっぽい FROM call_targets WHERE COALESCE(stage,'') ILIKE '%ジャッジ%'`);
    const { rows: follow } = await pool.query(
      `SELECT count(*)::int AS 営業フォローっぽい FROM call_targets
        WHERE COALESCE(status,'') ILIKE '%営業フォロー%' OR COALESCE(stage,'') ILIKE '%営業フォロー%'`);
    const { rows: nl } = await pool.query(
      `SELECT l.id, l.name, l.owner, count(t.id)::int AS 件数
         FROM call_lists l LEFT JOIN call_targets t ON t.list_id = l.id
        WHERE COALESCE(l.kind,'') = 'nurture' OR l.name LIKE '【ナーチャリング】%'
        GROUP BY l.id, l.name, l.owner ORDER BY 件数 DESC`);
    const { rows: nk } = await pool.query(
      `SELECT l.id, l.name, l.kind, l.owner,
              count(t.id)::int AS 件数,
              count(t.id) FILTER (WHERE COALESCE(NULLIF(btrim(t.assigned_to),''),'') = '')::int AS 担当が空
         FROM call_lists l LEFT JOIN call_targets t ON t.list_id = l.id
        WHERE l.name LIKE '%ナーチャリング%'
        GROUP BY l.id, l.name, l.kind, l.owner ORDER BY 件数 DESC`);
    return {
      ナーチャリングリスト: nl,
      名前にナーチャリングを含むリスト: nk,
      条件に合う: (hit[0] || {}).条件に合う || 0,
      ジャッジっぽい: (judge[0] || {}).ジャッジっぽい || 0,
      営業フォローっぽい: (follow[0] || {}).営業フォローっぽい || 0,
      ステージの内訳: stages, ステータスの内訳: statuses,
    };
  } catch (e) { return { error: e.message }; }
}

// 【ナーチャリング】◯◯ のリストに入っている件数を、名前ごとに返すだけ。
export async function nurtureCountsByListName() {
  if (!pool) return {};
  try {
    // その人が担当（assigned_to、無ければリストの持ち主）の、ナーチャリング相当（ジャッジ・営業フォロー）のリード数。
    // ＝かける画面の「ナーチャリング（まとめ）」と同じ数え方（全リスト。終了・非表示のリストも含む）。キーはメール（実績カードの key と一致させる）。
    const { rows } = await pool.query(
      `SELECT lower(COALESCE(NULLIF(btrim(t.assigned_to),''), l.owner)) AS email, count(*)::int AS 件数
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE (${NURTURE_WHERE}) AND COALESCE(NULLIF(btrim(t.assigned_to),''), l.owner) IS NOT NULL
        GROUP BY 1`);
    const out = {};
    for (const r of rows) { if (r.email) out[r.email] = Number(r.件数 || 0); }
    return out;
  } catch (e) { console.error("[db] nurtureCountsByListName", e.message); return {}; }
}

// ナーチャリングのうち、今週（JSTの月〜日）に架電予定（next_call_at）が入っている件数を名前ごとに返す。
export async function nurtureWeekPlanByListName() {
  if (!pool) return {};
  try {
    const { rows } = await pool.query(
      `WITH wk AS (SELECT date_trunc('week', (now() AT TIME ZONE 'Asia/Tokyo')) AS mon)
       SELECT lower(COALESCE(NULLIF(btrim(t.assigned_to),''), l.owner)) AS email, count(*)::int AS 件数
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id, wk
        WHERE (${NURTURE_WHERE}) AND COALESCE(NULLIF(btrim(t.assigned_to),''), l.owner) IS NOT NULL
          AND t.done = false AND t.next_call_at IS NOT NULL
          AND (t.next_call_at AT TIME ZONE 'Asia/Tokyo') >= wk.mon
          AND (t.next_call_at AT TIME ZONE 'Asia/Tokyo') <  wk.mon + INTERVAL '7 days'
        GROUP BY 1`);
    const out = {};
    for (const r of rows) { if (r.email) out[r.email] = Number(r.件数 || 0); }
    return out;
  } catch (e) { console.error("[db] nurtureWeekPlanByListName", e.message); return {}; }
}

// ナーチャリングリストに入っているが、条件（ジャッジ・営業フォロー）に合わないものを元へ戻す。
// 「架電予定があるだけ」で移ってしまったリードを片付けるためのもの。
export async function revertWrongNurture({ dryRun = true } = {}) {
  if (!pool) return { 対象: 0, 戻した: 0, 例: [] };
  try {
    const 合う = `( COALESCE(t.stage,'') ILIKE '%ジャッジ%'
                   OR COALESCE(t.status,'') ILIKE '%営業フォロー%'
                   OR COALESCE(t.stage,'')  ILIKE '%営業フォロー%' )`;
    const { rows } = await pool.query(
      `SELECT t.id, t.company, t.stage, t.status, t.nurture_from_id, t.nurture_from_name
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE (COALESCE(l.kind,'') = 'nurture' OR l.name LIKE '【ナーチャリング】%')
          AND NOT ${合う}
        ORDER BY t.id`);
    const 例 = rows.slice(0, 300).map((r) => ({
      会社: r.company, ステージ: r.stage || "", ステータス: r.status || "", 戻し先: r.nurture_from_name || "(元のリスト不明)",
    }));
    if (dryRun || !rows.length) return { 対象: rows.length, 戻した: 0, 例, dryRun: true };
    let 戻した = 0;
    for (const r of rows) {
      if (!r.nurture_from_id) continue;   // 元が分からないものは動かさない
      try {
        const { rows: ex } = await pool.query(`SELECT id FROM call_lists WHERE id=$1`, [r.nurture_from_id]);
        if (!ex[0]) continue;
        await pool.query(
          `UPDATE call_targets SET list_id=$2, nurture_from_id=NULL, nurture_from_name=NULL WHERE id=$1`,
          [r.id, r.nurture_from_id]);
        戻した++;
      } catch (e) { console.error("[db] revertWrongNurture 1件", r.id, e.message); }
    }
    return { 対象: rows.length, 戻した, 例, dryRun: false };
  } catch (e) { console.error("[db] revertWrongNurture", e.message); return { 対象: 0, 戻した: 0, 例: [], error: e.message }; }
}

// 期間と担当者をしぼって、文字起こしの全文をまとめて取り出す（CSVで落とすため）。
export async function listTranscriptsForCsv({ from, to, owner = "", limit = 500 } = {}) {
  if (!pool) return [];
  const conds = [`jsonb_typeof(m.transcript)='array' AND jsonb_array_length(m.transcript) > 0`];
  const vals = [];
  if (from) { vals.push(from); conds.push(`(m.created_at AT TIME ZONE 'Asia/Tokyo')::date >= $${vals.length}::date`); }
  if (to) { vals.push(to); conds.push(`(m.created_at AT TIME ZONE 'Asia/Tokyo')::date <= $${vals.length}::date`); }
  if (owner) { vals.push(String(owner).toLowerCase()); conds.push(`lower(m.owner) = $${vals.length}`); }
  try {
    const { rows } = await pool.query(
      `SELECT m.bot_id, m.title, m.created_at, m.owner, u.name AS owner_name, m.apo_setter, m.transcript
         FROM meetings m LEFT JOIN users u ON u.email = m.owner
        WHERE ${conds.join(" AND ")}
        ORDER BY m.created_at
        LIMIT ${Math.max(1, Math.min(2000, Number(limit) || 500))}`, vals);
    return rows;
  } catch (e) { console.error("[db] listTranscriptsForCsv", e.message); return []; }
}

// アポ（smart_links）を予定名で探す（診断用）
export async function searchSmartLinksByLabel(q) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT slug, label, start_time, created_at, current_owner, setter, excluded, business
         FROM smart_links WHERE label ILIKE $1 ORDER BY created_at DESC LIMIT 30`, [`%${q}%`]);
    return rows;
  } catch (e) { console.error("[db] searchSmartLinksByLabel", e.message); return []; }
}

// ナーチャリングへ入れた件数を、日（JST）×担当メールで数える（実績の内訳用）。
export async function nurtureMovedByDay(from, to) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT to_char(nurture_moved_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD') AS 日,
              lower(COALESCE(NULLIF(btrim(t.assigned_to),''), l.owner)) AS email,
              count(*)::int AS 件数
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE t.nurture_moved_at IS NOT NULL
          AND (nurture_moved_at AT TIME ZONE 'Asia/Tokyo')::date >= $1::date
          AND (nurture_moved_at AT TIME ZONE 'Asia/Tokyo')::date <= $2::date
        GROUP BY 1, 2`, [from, to]);
    return rows;
  } catch (e) { console.error("[db] nurtureMovedByDay", e.message); return []; }
}

// 【一度だけの穴埋め】すでにナーチャリングリストに入っているのに、入れた日時が無いリードへ、
// 「最後の架電記録の日」を入れた日と見なして記録する（無ければリード作成日、それも無ければ今）。
export async function backfillNurtureMovedAt({ 全部やり直す = false } = {}) {
  if (!pool) return { 埋めた: 0 };
  try {
    const { rows } = await pool.query(
      `UPDATE call_targets t
          SET nurture_moved_at = COALESCE(
            (SELECT max(cl.at) FROM call_logs cl WHERE cl.target_id = t.id),
            t.created_at)
        FROM call_lists l
       WHERE l.id = t.list_id
         AND (COALESCE(l.kind,'') = 'nurture' OR l.name LIKE '【ナーチャリング】%')
         AND ($1::boolean OR t.nurture_moved_at IS NULL)
       RETURNING t.id`, [!!全部やり直す]);
    return { 埋めた: rows.length };
  } catch (e) { console.error("[db] backfillNurtureMovedAt", e.message); return { 埋めた: 0, error: e.message }; }
}

// ナーチャリングリストにいるのに、日付（いつ入れたか）が無い件数
export async function nurtureNoDateCount() {
  if (!pool) return 0;
  try {
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        WHERE (COALESCE(l.kind,'') = 'nurture' OR l.name LIKE '【ナーチャリング】%')
          AND t.nurture_moved_at IS NULL`);
    return (rows[0] || {}).n || 0;
  } catch { return 0; }
}

// ナーチャリングの日付が、どう入っているかを見る（日次カウントの確認用）。
export async function nurtureDateDiag(email = "") {
  if (!pool) return {};
  try {
    const cond = ["(COALESCE(l.kind,'') = 'nurture' OR l.name LIKE '【ナーチャリング】%')"];
    const vals = []; let i = 1;
    if (email) { cond.push(`lower(COALESCE(NULLIF(btrim(t.assigned_to),''), l.owner)) = $${i++}`); vals.push(String(email).toLowerCase()); }
    const where = "WHERE " + cond.join(" AND ");
    const { rows: byDay } = await pool.query(
      `SELECT to_char(t.nurture_moved_at AT TIME ZONE 'Asia/Tokyo','YYYY-MM-DD') AS 日, count(*)::int AS 件数
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id ${where}
        GROUP BY 1 ORDER BY 1 DESC NULLS LAST LIMIT 20`, vals);
    const { rows: nul } = await pool.query(
      `SELECT count(*)::int AS 日付なし FROM call_targets t JOIN call_lists l ON l.id = t.list_id
        ${where} AND t.nurture_moved_at IS NULL`, vals);
    const { rows: ex } = await pool.query(
      `SELECT t.company,
              to_char(t.nurture_moved_at AT TIME ZONE 'Asia/Tokyo','MM-DD HH24:MI') AS 記録の日付,
              to_char((SELECT max(cl.at) FROM call_logs cl WHERE cl.target_id=t.id) AT TIME ZONE 'Asia/Tokyo','MM-DD HH24:MI') AS 最後の架電,
              t.stage, t.status
         FROM call_targets t JOIN call_lists l ON l.id = t.list_id ${where}
        ORDER BY t.nurture_moved_at DESC NULLS LAST LIMIT 15`, vals);
    return { 日ごと: byDay, 日付なし: (nul[0] || {}).日付なし || 0, 直近: ex };
  } catch (e) { return { error: e.message }; }
}

// index.js などから、そのままSQLを流すとき用（pool を外に出さない）
export async function dbQuery(text, params) {
  if (!pool) throw new Error("データベースに接続できません");
  return pool.query(text, params);
}

// ===== kincall のメルマガ（トラッキング資料をまとめて送る） =====
//   mailmaga_campaigns … 1回の配信（件名・本文・資料・送る人・状態）
//   mailmaga_sends     … 宛先ごとの1通（資料URL・配信停止の合言葉・送れたか）
//   mail_optout        … 配信停止したメールアドレス（どの配信からも送らない）
let _mmReady = false;
async function ensureMailmaga() {
  if (_mmReady || !pool) return;
  await sq(`CREATE TABLE IF NOT EXISTS mailmaga_campaigns (
      id SERIAL PRIMARY KEY, name TEXT, subject TEXT, body TEXT, doc_id INT, sender TEXT, created_by TEXT,
      status TEXT NOT NULL DEFAULT 'running', note TEXT, list_ids JSONB, filters JSONB, total INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT now(), started_at TIMESTAMPTZ DEFAULT now(), finished_at TIMESTAMPTZ)`);
  await sq(`CREATE TABLE IF NOT EXISTS mailmaga_sends (
      id SERIAL PRIMARY KEY, campaign_id INT REFERENCES mailmaga_campaigns(id) ON DELETE CASCADE,
      target_id INT, email TEXT, company TEXT, person TEXT, link_slug TEXT, token TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'queued', error TEXT, sent_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT now())`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_mm_sends_c ON mailmaga_sends(campaign_id, status, id)`);
  await sq(`CREATE INDEX IF NOT EXISTS ix_mm_sends_t ON mailmaga_sends(target_id)`);
  await sq(`CREATE TABLE IF NOT EXISTS mail_optout (
      email TEXT PRIMARY KEY, at TIMESTAMPTZ DEFAULT now(), campaign_id INT, how TEXT)`);
  _mmReady = true;
}
// 宛先にできるリスト（アーカイブ以外）と、メールアドレスのあるリード数
export async function mailmagaListOptions() {
  if (!pool) return [];
  try {
    await ensureMailmaga();
    const { rows } = await pool.query(
      `SELECT cl.id, cl.name, (SELECT g.name FROM call_list_groups g WHERE g.id = cl.group_id) AS group_name,
              COALESCE(cl.hidden,false) AS hidden, count(t.id)::int AS total,
              count(t.id) FILTER (WHERE COALESCE(t.email,'') ~ '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$')::int AS with_email
         FROM call_lists cl LEFT JOIN call_targets t ON t.list_id = cl.id
        GROUP BY cl.id ORDER BY COALESCE(cl.hidden,false), cl.id DESC`);
    return rows;
  } catch (e) { console.error("[db] mailmagaListOptions", e.message); return []; }
}
// 選んだリストのリード（メールあり）。配信停止の印も付ける
export async function mailmagaCandidates(listIds) {
  if (!pool || !Array.isArray(listIds) || !listIds.length) return [];
  try {
    await ensureMailmaga();
    const { rows } = await pool.query(
      `SELECT t.id, t.company, t.person, t.email, t.stage, t.status, t.source, t.list_id, cl.name AS list_name,
              EXISTS (SELECT 1 FROM mail_optout o WHERE o.email = lower(trim(t.email))) AS optout
         FROM call_targets t JOIN call_lists cl ON cl.id = t.list_id
        WHERE t.list_id = ANY($1::int[]) AND COALESCE(t.email,'') <> ''
        ORDER BY t.id`, [listIds.map((x) => parseInt(x, 10)).filter(Boolean)]);
    return rows;
  } catch (e) { console.error("[db] mailmagaCandidates", e.message); return []; }
}
export async function createMailmagaCampaign(c, recipients) {
  if (!pool) return null;
  await ensureMailmaga();
  const cli = await pool.connect();
  try {
    await cli.query("BEGIN");
    const { rows } = await cli.query(
      `INSERT INTO mailmaga_campaigns (name, subject, body, doc_id, sender, created_by, status, list_ids, filters, total)
       VALUES ($1,$2,$3,$4,$5,$6,'running',$7,$8,$9) RETURNING *`,
      [c.name, c.subject, c.body, c.docId || null, c.sender, c.createdBy, JSON.stringify(c.listIds || []), JSON.stringify(c.filters || {}), recipients.length]);
    const camp = rows[0];
    for (const r of recipients) {
      await cli.query(
        `INSERT INTO mailmaga_sends (campaign_id, target_id, email, company, person, token) VALUES ($1,$2,$3,$4,$5,$6)`,
        [camp.id, r.id, r.email, r.company || null, r.person || null, r.token]);
    }
    await cli.query("COMMIT");
    return camp;
  } catch (e) { await cli.query("ROLLBACK").catch(() => {}); throw e; }
  finally { cli.release(); }
}
export async function listMailmagaCampaigns(limit = 50) {
  if (!pool) return [];
  try {
    await ensureMailmaga();
    const { rows } = await pool.query(
      `SELECT c.*,
              count(s.id) FILTER (WHERE s.status='sent')::int AS sent,
              count(s.id) FILTER (WHERE s.status='queued')::int AS queued,
              count(s.id) FILTER (WHERE s.status='failed')::int AS failed,
              count(s.id) FILTER (WHERE s.status='skipped')::int AS skipped,
              count(s.id) FILTER (WHERE EXISTS (SELECT 1 FROM doc_links l JOIN doc_views v ON v.link_id = l.id WHERE l.slug = s.link_slug))::int AS opened,
              count(s.id) FILTER (WHERE EXISTS (SELECT 1 FROM mail_optout o WHERE o.campaign_id = c.id AND o.email = lower(s.email)))::int AS optouts
         FROM mailmaga_campaigns c LEFT JOIN mailmaga_sends s ON s.campaign_id = c.id
        GROUP BY c.id ORDER BY c.id DESC LIMIT $1`, [limit]);
    return rows;
  } catch (e) { console.error("[db] listMailmagaCampaigns", e.message); return []; }
}
export async function getMailmagaCampaign(id) {
  if (!pool) return null;
  try {
    await ensureMailmaga();
    const { rows } = await pool.query(`SELECT * FROM mailmaga_campaigns WHERE id=$1`, [id]);
    return rows[0] || null;
  } catch { return null; }
}
// 1回の配信の宛先ごとの状態（開いたか・何秒見たか）
export async function mailmagaSendsOf(id) {
  if (!pool) return [];
  try {
    await ensureMailmaga();
    const { rows } = await pool.query(
      `SELECT s.*, l.id AS link_id,
              (SELECT count(*)::int FROM doc_views v WHERE v.link_id = l.id) AS views,
              (SELECT COALESCE(sum(v.seconds),0)::int FROM doc_views v WHERE v.link_id = l.id) AS seconds,
              (SELECT max(v.started_at) FROM doc_views v WHERE v.link_id = l.id) AS last_view,
              EXISTS (SELECT 1 FROM mail_optout o WHERE o.email = lower(s.email)) AS optout
         FROM mailmaga_sends s LEFT JOIN doc_links l ON l.slug = s.link_slug
        WHERE s.campaign_id = $1 ORDER BY s.id`, [id]);
    return rows;
  } catch (e) { console.error("[db] mailmagaSendsOf", e.message); return []; }
}
export async function setMailmagaStatus(id, status, note = null) {
  if (!pool) return null;
  try {
    await ensureMailmaga();
    const { rows } = await pool.query(
      `UPDATE mailmaga_campaigns SET status=$2, note=$3, finished_at = CASE WHEN $2 IN ('done','stopped') THEN now() ELSE finished_at END
        WHERE id=$1 RETURNING *`, [id, status, note]);
    if (status === "stopped") await pool.query(`UPDATE mailmaga_sends SET status='skipped', error='止めたため送っていません' WHERE campaign_id=$1 AND status='queued'`, [id]);
    return rows[0] || null;
  } catch (e) { console.error("[db] setMailmagaStatus", e.message); return null; }
}
// 送る順番が来た1通（動いている配信の、まだ送っていないもの）
export async function nextMailmagaSends(limit = 20) {
  if (!pool) return [];
  try {
    await ensureMailmaga();
    const { rows } = await pool.query(
      `SELECT s.*, c.subject, c.body, c.doc_id, c.sender, c.name AS campaign_name
         FROM mailmaga_sends s JOIN mailmaga_campaigns c ON c.id = s.campaign_id
        WHERE c.status = 'running' AND s.status = 'queued'
        ORDER BY s.id LIMIT $1`, [limit]);
    return rows;
  } catch (e) { console.error("[db] nextMailmagaSends", e.message); return []; }
}
export async function markMailmagaSend(id, status, { error = null, linkSlug = null } = {}) {
  if (!pool) return;
  try {
    await pool.query(
      `UPDATE mailmaga_sends SET status=$2, error=$3, link_slug=COALESCE($4, link_slug), sent_at = CASE WHEN $2='sent' THEN now() ELSE sent_at END WHERE id=$1`,
      [id, status, error, linkSlug]);
  } catch (e) { console.error("[db] markMailmagaSend", e.message); }
}
// 送る人ごとの、今日（日本時間）送った数
export async function mailmagaSentToday(sender) {
  if (!pool) return 0;
  try {
    await ensureMailmaga();
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM mailmaga_sends s JOIN mailmaga_campaigns c ON c.id = s.campaign_id
        WHERE lower(c.sender) = lower($1) AND s.status = 'sent'
          AND (s.sent_at AT TIME ZONE 'Asia/Tokyo')::date = (now() AT TIME ZONE 'Asia/Tokyo')::date`, [sender]);
    return rows[0] ? rows[0].n : 0;
  } catch { return 0; }
}
// 配信が全部送り終わったら「終わり」にする
export async function finishMailmagaIfDone() {
  if (!pool) return;
  try {
    await ensureMailmaga();
    await pool.query(
      `UPDATE mailmaga_campaigns c SET status='done', finished_at=now()
        WHERE c.status='running' AND NOT EXISTS (SELECT 1 FROM mailmaga_sends s WHERE s.campaign_id=c.id AND s.status='queued')`);
  } catch (e) { console.error("[db] finishMailmagaIfDone", e.message); }
}
// 配信停止
export async function mailmagaSendByToken(token) {
  if (!pool || !token) return null;
  try {
    await ensureMailmaga();
    if (/^seq-[a-f0-9-]{36}$/i.test(token)) {
      const { rows } = await pool.query("SELECT recipient AS email, true AS mc_sequence FROM mc_mail_sequence WHERE optout_token=$1 AND status<>'draft'", [token.slice(4)]);
      return rows[0] || null;
    }
    const { rows } = await pool.query(`SELECT * FROM mailmaga_sends WHERE token=$1`, [token]);
    return rows[0] || null;
  } catch { return null; }
}
export async function addMailOptout(email, campaignId, how) {
  if (!pool || !email) return;
  try {
    await ensureMailmaga();
    await pool.query(
      `INSERT INTO mail_optout (email, campaign_id, how) VALUES (lower(trim($1)), $2, $3) ON CONFLICT (email) DO NOTHING`,
      [email, campaignId || null, how || null]);
  } catch (e) { console.error("[db] addMailOptout", e.message); }
}
export async function isMailOptout(email) {
  if (!pool || !email) return false;
  try {
    await ensureMailmaga();
    const { rows } = await pool.query(`SELECT 1 FROM mail_optout WHERE email = lower(trim($1))`, [email]);
    return !!rows[0];
  } catch { return false; }
}

// ===== CS：DOC 回収MTG（キックオフ）→ CSへの連携 =====
//   cs_kickoffs … キックオフの議事録1件ごとに、読み取った項目・CS担当・確認MTG・OBスレの投稿・御礼メールの下書き
let _csReady = false;
async function ensureCs() {
  if (_csReady || !pool) return;
  await sq(`CREATE TABLE IF NOT EXISTS cs_kickoffs (
      bot_id TEXT PRIMARY KEY, account TEXT, company TEXT, title TEXT, meeting_at TIMESTAMPTZ,
      fs_email TEXT, fs_name TEXT, fields JSONB, cs_email TEXT, cs_name TEXT,
      confirm_start TIMESTAMPTZ, confirm_from TEXT, confirm_slug TEXT, client_email TEXT, client_name TEXT,
      chat_thread TEXT, chat_message TEXT, posted_at TIMESTAMPTZ, draft_id TEXT, draft_at TIMESTAMPTZ,
      status TEXT, error TEXT, created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now())`);
  await sq(`ALTER TABLE cs_kickoffs ADD COLUMN IF NOT EXISTS sf_url TEXT;`).catch(() => {});
  await sq(`ALTER TABLE cs_kickoffs ADD COLUMN IF NOT EXISTS confirm_event_id TEXT;`).catch(() => {});
  for (const c of ["portal_id TEXT", "portal_text TEXT", "portal_at TIMESTAMPTZ", "portal_error TEXT", "portal_shot TEXT", "portal_cs TEXT", "client_phone TEXT", "mail_subject TEXT", "mail_body TEXT", "ai_login_id TEXT", "ai_pass_enc TEXT", "ai_set_by TEXT", "ai_set_at TIMESTAMPTZ", "ai_views JSONB", "is_test BOOLEAN DEFAULT false", "ai_accounts JSONB", "dismissed BOOLEAN DEFAULT false", "dismissed_by TEXT", "dismissed_at TIMESTAMPTZ"]) await sq(`ALTER TABLE cs_kickoffs ADD COLUMN IF NOT EXISTS ${c};`).catch(() => {});
  await sq(`ALTER TABLE cs_kickoffs ADD COLUMN IF NOT EXISTS confirm_event_owner TEXT;`).catch(() => {});
  await sq(`ALTER TABLE cs_kickoffs ADD COLUMN IF NOT EXISTS confirm_event_cal TEXT;`).catch(() => {});
  await sq(`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS doc_admin_url TEXT;`).catch(() => {});
  await sq(`ALTER TABLE accounts ADD COLUMN IF NOT EXISTS doc_candidate_url TEXT;`).catch(() => {});
  _csReady = true;
}
// まだ連携していない、議事録のできたキックオフ（直近 days 日）
export async function pendingKickoffMeetings(days = 7, sinceIso = null) {
  if (!pool) return [];
  try {
    await ensureCs();
    const { rows } = await pool.query(
      `SELECT m.bot_id, m.title, m.owner, m.account, m.created_at, m.summary
         FROM meetings m
        WHERE m.created_at > now() - ($1 || ' days')::interval
          AND ($2::timestamptz IS NULL OR m.created_at >= $2::timestamptz)
          AND COALESCE(m.title,'') ~ 'キックオフ'
          AND m.summary IS NOT NULL AND jsonb_array_length(COALESCE(m.transcript,'[]'::jsonb)) > 0
          AND NOT EXISTS (SELECT 1 FROM cs_kickoffs k WHERE k.bot_id = m.bot_id)
        ORDER BY m.created_at`, [String(days), sinceIso]);
    return rows;
  } catch (e) { console.error("[db] pendingKickoffMeetings", e.message); return []; }
}
export async function upsertCsKickoff(botId, v) {
  if (!pool || !botId) return null;
  try {
    await ensureCs();
    const cols = ["account", "company", "title", "meeting_at", "fs_email", "fs_name", "fields", "cs_email", "cs_name", "confirm_start", "confirm_from",
      "confirm_slug", "client_email", "client_name", "chat_thread", "chat_message", "posted_at", "draft_id", "draft_at", "status", "error", "sf_url",
      "confirm_event_id", "confirm_event_owner", "confirm_event_cal", "portal_id", "portal_text", "portal_at", "portal_error", "portal_shot", "portal_cs", "client_phone", "mail_subject", "mail_body", "ai_login_id", "ai_pass_enc", "ai_set_by", "ai_set_at", "ai_views", "is_test", "ai_accounts", "dismissed", "dismissed_by", "dismissed_at"];
    const keys = cols.filter((c) => v[c] !== undefined);
    const vals = keys.map((c) => (c === "fields" ? JSON.stringify(v[c] || {}) : v[c]));
    const ins = `INSERT INTO cs_kickoffs (bot_id${keys.map((k) => `, ${k}`).join("")}) VALUES ($1${keys.map((_, i) => `, $${i + 2}`).join("")})
      ON CONFLICT (bot_id) DO UPDATE SET ${keys.length ? keys.map((k) => `${k} = EXCLUDED.${k}`).join(", ") + "," : ""} updated_at = now() RETURNING *`;
    const { rows } = await pool.query(ins, [botId, ...vals]);
    return rows[0] || null;
  } catch (e) { console.error("[db] upsertCsKickoff", e.message); return null; }
}
// CS担当ごとの件数（直近 days 日の回収MTG）。担当を均等にするために使う
export async function csAssignCounts(days = 90) {
  if (!pool) return {};
  try {
    await ensureCs();
    const { rows } = await pool.query(
      `SELECT lower(cs_email) AS em, count(*)::int AS n FROM cs_kickoffs
        WHERE COALESCE(cs_email,'') <> '' AND COALESCE(meeting_at, created_at) > now() - ($1 || ' days')::interval GROUP BY 1`, [String(days)]);
    const out = {}; for (const r of rows) out[r.em] = r.n; return out;
  } catch (e) { console.error("[db] csAssignCounts", e.message); return {}; }
}
export async function getCsKickoff(botId) {
  if (!pool || !botId) return null;
  try { await ensureCs(); const { rows } = await pool.query(`SELECT * FROM cs_kickoffs WHERE bot_id = $1`, [botId]); return rows[0] || null; }
  catch { return null; }
}
export async function listCsKickoffs(limit = 100) {
  if (!pool) return [];
  try {
    await ensureCs();
    const { rows } = await pool.query(
      `SELECT k.*, a.doc_admin_url, a.doc_candidate_url FROM cs_kickoffs k LEFT JOIN accounts a ON a.key = k.account
        WHERE COALESCE(k.dismissed,false)=false
        ORDER BY COALESCE(k.meeting_at, k.created_at) DESC LIMIT $1`, [limit]);
    return rows;
  } catch (e) { console.error("[db] listCsKickoffs", e.message); return []; }
}
// 会社ごとのDOCのURL（管理画面・候補者用画面）。会社プロフィールに入れる
export async function getDocUrls(key) {
  if (!pool || !key) return {};
  try { await ensureCs(); const { rows } = await pool.query(`SELECT doc_admin_url, doc_candidate_url FROM accounts WHERE key = $1`, [key]); return rows[0] || {}; }
  catch { return {}; }
}
export async function setDocUrls(key, { adminUrl, candidateUrl }) {
  if (!pool || !key) return null;
  try {
    await ensureCs();
    await pool.query(
      `INSERT INTO accounts (key, doc_admin_url, doc_candidate_url, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (key) DO UPDATE SET
         doc_admin_url = CASE WHEN $2::text IS NULL THEN accounts.doc_admin_url ELSE NULLIF($2,'') END,
         doc_candidate_url = CASE WHEN $3::text IS NULL THEN accounts.doc_candidate_url ELSE NULLIF($3,'') END,
         updated_at = now()`, [key, adminUrl === undefined ? null : String(adminUrl || ""), candidateUrl === undefined ? null : String(candidateUrl || "")]);
    return await getDocUrls(key);
  } catch (e) { console.error("[db] setDocUrls", e.message); return null; }
}
// 会社名で、SF立ち上げ・紐付けをしたアポのSF商談ID（いちばん新しいもの）
export async function sfOppIdByCompany(keyFn, company) {
  if (!pool || !company) return "";
  try {
    const { rows } = await pool.query(`SELECT company, title, opp_id FROM sf_autolaunch WHERE COALESCE(opp_id,'') <> '' ORDER BY tried_at DESC LIMIT 3000`);
    const k = keyFn(company);
    const hit = rows.find((r) => k && (keyFn(r.company || "") === k || keyFn(r.title || "") === k));
    return hit ? hit.opp_id : "";
  } catch { return ""; }
}
// 会社名から、アポで分かっている先方のメール・担当者名（いちばん新しいもの）
export async function clientContactByCompanyKey(keyFn, company) {
  if (!pool || !company) return null;
  try {
    const { rows } = await pool.query(
      `SELECT label, client_email, client_name FROM smart_links WHERE COALESCE(client_email,'') <> '' ORDER BY COALESCE(start_time, created_at) DESC LIMIT 3000`);
    const k = keyFn(company);
    return rows.find((r) => k && keyFn(r.label) === k) || null;
  } catch { return null; }
}

// ===== 担当者の印象（kincallの記録の窓）=====
//   company_id … 架電先（call_targets.id）。company_key は同じ会社が別のリストにいても前回の印象を出すため
let _impReady = false;
async function ensureImpressions() {
  if (_impReady || !pool) return;
  await sq(`CREATE TABLE IF NOT EXISTS contact_impressions (
      id SERIAL PRIMARY KEY, company_id INT NOT NULL, contact_name TEXT NOT NULL,
      gender TEXT, age_band TEXT, impressions TEXT[] DEFAULT '{}',
      updated_by TEXT, updated_at TIMESTAMPTZ DEFAULT now(), UNIQUE (company_id, contact_name))`);
  await sq(`ALTER TABLE contact_impressions ADD COLUMN IF NOT EXISTS company_key TEXT;`).catch(() => {});
  await sq(`CREATE INDEX IF NOT EXISTS ix_contact_imp_key ON contact_impressions(company_key, contact_name)`).catch(() => {});
  _impReady = true;
}
const impName = (s) => String(s || "").normalize("NFKC").replace(/[\s　]/g, "").replace(/(様|さん)$/, "").slice(0, 60);
// 前回の印象：同じ架電先・同じ担当者 → 同じ会社（別のリスト）・同じ担当者 の新しいもの
export async function getContactImpression(targetId, companyKey, contactName) {
  if (!pool) return null;
  try {
    await ensureImpressions();
    const nm = impName(contactName);
    if (!nm) return null;
    const { rows } = await pool.query(
      `SELECT * FROM contact_impressions WHERE contact_name = $3 AND (company_id = $1 OR ($2 <> '' AND company_key = $2))
        ORDER BY (company_id = $1) DESC, updated_at DESC LIMIT 1`, [parseInt(targetId, 10) || 0, String(companyKey || ""), nm]);
    return rows[0] || null;
  } catch (e) { console.error("[db] getContactImpression", e.message); return null; }
}
export async function saveContactImpression({ targetId, companyKey, contactName, gender, ageBand, impressions, by }) {
  if (!pool) return null;
  try {
    await ensureImpressions();
    const nm = impName(contactName);
    if (!nm || !parseInt(targetId, 10)) return null;
    const g = ["male", "female"].includes(gender) ? gender : null;
    const a = ["20s", "30s", "40s", "50s+"].includes(ageBand) ? ageBand : null;
    const im = (Array.isArray(impressions) ? impressions : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 2);
    const { rows } = await pool.query(
      `INSERT INTO contact_impressions (company_id, company_key, contact_name, gender, age_band, impressions, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7, now())
       ON CONFLICT (company_id, contact_name) DO UPDATE SET company_key = EXCLUDED.company_key, gender = EXCLUDED.gender,
         age_band = EXCLUDED.age_band, impressions = EXCLUDED.impressions, updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING *`, [parseInt(targetId, 10), String(companyKey || ""), nm, g, a, im, by || null]);
    return rows[0] || null;
  } catch (e) { console.error("[db] saveContactImpression", e.message); return null; }
}

// 自分（caller）がかけた記録の数を、架電先ごとに（履歴を見せないリストで、自分の履歴の数だけ出すため）
export async function countMyCallLogs(targetIds, caller) {
  if (!pool || !targetIds || !targetIds.length || !caller) return {};
  try {
    const { rows } = await pool.query(
      `SELECT target_id, count(*)::int AS n FROM call_logs WHERE target_id = ANY($1::int[]) AND lower(COALESCE(caller,'')) = lower($2) GROUP BY 1`,
      [[...new Set(targetIds.map(Number).filter(Boolean))], String(caller)]);
    const out = {}; for (const r of rows) out[r.target_id] = r.n; return out;
  } catch (e) { console.error("[db] countMyCallLogs", e.message); return {}; }
}

// いま復活のリストにいて、まだかけていない（復活させたあとに記録が無い）リードのステージを NEW にそろえる。何度動かしても同じ
export async function resetRevivalStagesToNew() {
  if (!pool) return 0;
  try {
    const r = await pool.query(
      `UPDATE call_targets t SET stage = 'NEW'
         FROM call_lists l
        WHERE l.id = t.list_id AND (l.kind = 'recycle_revival' OR l.name ~ '【\\s*復活\\s*】')
          AND NOT COALESCE(l.closed,false)
          AND COALESCE(t.stage,'') ~ 'リサイクル|アーカイブ'
          AND NOT EXISTS (SELECT 1 FROM call_logs g WHERE g.target_id = t.id AND g.at > COALESCE(l.created_at, now() - interval '30 days'))`);
    return r.rowCount || 0;
  } catch (e) { console.error("[db] resetRevivalStagesToNew", e.message); return 0; }
}

// アポ獲得の記録（録音の一覧用）：期間内の アポ獲得 の架電記録と、架電先の会社・担当者・電話・リスト
export async function listApoCallLogs(fromDay, toDay, caller = "") {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(
      `SELECT l.id, l.at, l.caller, l.result, l.zoom_rec_id, l.target_id, t.company, t.person, t.phone, cl.name AS list_name
         FROM call_logs l JOIN call_targets t ON t.id = l.target_id LEFT JOIN call_lists cl ON cl.id = t.list_id
        WHERE l.result ~ 'アポ獲得' AND (l.at AT TIME ZONE 'Asia/Tokyo')::date BETWEEN $1::date AND $2::date
          AND ($3 = '' OR lower(COALESCE(l.caller,'')) = lower($3))
        ORDER BY l.at DESC LIMIT 1000`, [fromDay, toDay, String(caller || "")]);
    return rows;
  } catch (e) { console.error("[db] listApoCallLogs", e.message); return []; }
}

// リストの名前の頭を、決めた対応で一括で変える（「 - 担当者名」から後ろはそのまま）。dryRun で変わる一覧だけ返す
export async function renameListPrefixes(map, { dryRun = false } = {}) {
  if (!pool) return [];
  const keys = Object.keys(map).sort((a, b) => b.length - a.length);   // 長いものから当てる（MO失注1000名以下 を MO失注 より先に）
  const { rows } = await pool.query(`SELECT id, name FROM call_lists`);
  const changes = [];
  for (const r of rows) {
    const name = String(r.name || "");
    for (const k of keys) {
      if (!name.startsWith(k)) continue;
      const rest = name.slice(k.length);
      // 頭のあとが「空」か「 - 」で始まるときだけ（MO失注リサイクル などは変えない）
      if (rest && !/^\s*[-－−]\s*/.test(rest)) continue;
      const nn = map[k] + rest;
      if (nn !== name) changes.push({ id: r.id, from: name, to: nn });
      break;
    }
  }
  if (!dryRun) for (const c of changes) await pool.query(`UPDATE call_lists SET name = $2 WHERE id = $1`, [c.id, c.to]);
  return changes;
}

// 資料を送った相手の閲覧：メールアドレスごと・会社名ごとに、閲覧の回数・合計の秒数・最後に見た日時（かける画面の目のマーク用）
export async function docViewSummary() {
  if (!pool) return { byEmail: new Map(), byCompany: new Map() };
  try {
    // 人が本当に見た閲覧だけを数える（2026-10-20：メルマガを送った直後に、メールの安全チェックの機械が全員分のリンクを開き、
    //   みんな「10/10 07:00に閲覧」になっていた）。
    //   ・ロボットの名前が入ったブラウザは外す
    //   ・5秒未満でページもめくっていないものは外す
    //   ・同じ資料が同じ1分に10回以上開かれたもの（一斉に開く機械）は外す
    const { rows } = await pool.query(
      `WITH v0 AS (
         SELECT v.*, l.doc_id,
                count(*) OVER (PARTITION BY l.doc_id, date_trunc('minute', v.started_at)) AS burst,
                -- 同じリンクが10分のあいだに何回開かれたか（安全チェックの機械は、1通のリンクを短い間に何度も開く）
                count(*) OVER (PARTITION BY v.link_id, to_timestamp(floor(extract(epoch FROM v.started_at) / 600) * 600)) AS link_burst,
                -- メルマガで送ったリンクなら、送った時刻
                (SELECT max(ms.sent_at) FROM mailmaga_sends ms WHERE ms.link_slug = l.slug) AS mm_sent_at
           FROM doc_views v JOIN doc_links l ON l.id = v.link_id
       )
       SELECT lower(COALESCE(NULLIF(v.viewer_email,''), l.email, '')) AS email, COALESCE(l.company,'') AS company,
              count(*)::int AS n, COALESCE(sum(v.seconds),0)::int AS sec, max(v.last_at) AS last_at, max(d.name) AS doc
         FROM v0 v JOIN doc_links l ON l.id = v.link_id LEFT JOIN doc_files d ON d.id = l.doc_id
        WHERE (v.seconds >= 5 OR v.max_page > 1)
          AND v.burst < 10
          AND v.link_burst < 5
          -- メルマガを送ってから15分のあいだの閲覧は、安全チェックの機械とみなして数えない
          AND (v.mm_sent_at IS NULL OR v.started_at > v.mm_sent_at + interval '15 minutes')
          AND COALESCE(v.ua,'') !~* '(bot|crawl|spider|scan|preview|proofpoint|mimecast|barracuda|safelinks|microsoft office|headless|python|curl|wget|java/|go-http|okhttp|axios|node-fetch|facebookexternalhit|slack|google-safety|googleimageproxy)'
        GROUP BY 1, 2`);
    const byEmail = new Map(), byCompany = new Map();
    const add = (m, k, r) => { if (!k) return; const c = m.get(k) || { n: 0, sec: 0, last: null, docs: new Set() }; c.n += r.n; c.sec += r.sec; if (!c.last || r.last_at > c.last) c.last = r.last_at; if (r.doc) c.docs.add(r.doc); m.set(k, c); };
    // メールアドレスは「@」が入っているものだけ（「-」などの空の代わりの文字で、関係ない会社どうしがつながっていた：2026-10-20）
    const okMail = (m) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(m || "").trim());
    for (const r of rows) { if (okMail(r.email)) add(byEmail, String(r.email).trim(), r); add(byCompany, normCompanyKey(String(r.company || "").normalize("NFKC")), r); }
    return { byEmail, byCompany };
  } catch (e) { console.error("[db] docViewSummary", e.message); return { byEmail: new Map(), byCompany: new Map() }; }
}
// 確かめ用：ある会社あての資料のリンクの閲覧（目のマークがどの閲覧で付いているか見る）
export async function docViewCheck(company) {
  if (!pool) return [];
  const { rows } = await pool.query(`SELECT l.slug, l.company, l.email, l.shared_link, v.viewer_email, v.started_at, v.last_at, v.seconds, v.max_page, left(v.ua, 120) AS ua,
      (SELECT max(ms.sent_at) FROM mailmaga_sends ms WHERE ms.link_slug = l.slug) AS mm_sent_at
    FROM doc_views v JOIN doc_links l ON l.id = v.link_id WHERE l.company ILIKE $1 ORDER BY v.started_at DESC LIMIT 60`, [`%${company}%`]);
  return rows;
}

// アポの通話の会話をカレンダーに入れる対象：kincallから作ったアポ（架電先がわかる）で、直近 days 日・まだ入れていないもの
export async function listApoForCallConversation(days = 3) {
  if (!pool) return [];
  try {
    await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS call_conv_at TIMESTAMPTZ;`).catch(() => {});
    await sq(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS call_conv_note TEXT;`).catch(() => {});
    const { rows } = await pool.query(
      `SELECT s.*, t.phone AS target_phone, t.company AS target_company
         FROM smart_links s JOIN call_targets t ON t.id = s.origin_target_id
        WHERE s.origin_target_id IS NOT NULL AND s.call_conv_at IS NULL AND NOT COALESCE(s.excluded, false)
          AND COALESCE(s.apo_at, s.created_at) > now() - ($1 || ' days')::interval
        ORDER BY COALESCE(s.apo_at, s.created_at) DESC LIMIT 30`, [String(days)]);
    return rows;
  } catch (e) { console.error("[db] listApoForCallConversation", e.message); return []; }
}
export async function markApoCallConversation(slug, note) {
  if (!pool) return;
  await pool.query(`UPDATE smart_links SET call_conv_at = now(), call_conv_note = $2 WHERE slug = $1`, [slug, String(note || "").slice(0, 4000)]).catch(() => {});
}
export async function listApoConvDoneSince(sinceIso) {
  if (!pool) return [];
  try {
    const { rows } = await pool.query(`SELECT * FROM smart_links WHERE call_conv_at IS NOT NULL AND call_conv_at > $1 ORDER BY call_conv_at DESC LIMIT 50`, [sinceIso]);
    return rows;
  } catch { return []; }
}

// ===== kinXs（DOC導入企業のCS一元管理）=====
// 1企業＝1レコード（SFの取引先ID）。契約商品は子データ（products）。更新確度は手で付ける（S/A/B/C/Z/F）。変更は履歴に残す
export async function kinxsInit() {
  if (!pool) return;
  await sq(`CREATE TABLE IF NOT EXISTS kinxs_accounts (
    account_id TEXT PRIMARY KEY, name TEXT, products JSONB DEFAULT '[]'::jsonb, booked_on DATE, start_on DATE, end_on DATE,
    end_estimated BOOLEAN DEFAULT false, renew_month TEXT, fs_name TEXT, cs_name TEXT, rank TEXT DEFAULT 'Z', rank_by TEXT, rank_at TIMESTAMPTZ,
    main_label TEXT, label_locked BOOLEAN DEFAULT false, error TEXT, memo TEXT, opp_ids JSONB DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now())`).catch(() => {});
  for (const c of ["prod_labels JSONB", "archived BOOLEAN DEFAULT false", "archived_at TIMESTAMPTZ", "sns_phase TEXT", "doc_schedule JSONB", "former_names JSONB DEFAULT '[]'::jsonb", "name_override TEXT", "merged_into TEXT", "logo_manual BOOLEAN DEFAULT false", "logo_data TEXT", "logo_type TEXT", "info JSONB", "usage_status TEXT", "purpose TEXT", "website TEXT", "logo_url TEXT", "logo_at TIMESTAMPTZ", "first_booked_on DATE", "na_type TEXT", "na_owner TEXT", "na_done TEXT", "na_at TIMESTAMPTZ", "na_source TEXT", "na_suggest JSONB", "na_scan_at TIMESTAMPTZ", "renew_locked BOOLEAN DEFAULT false", "source TEXT DEFAULT 'sf'", "na_text TEXT", "na_due DATE", "kenshu_done BOOLEAN", "mail_done BOOLEAN", "published BOOLEAN", "published_on DATE", "kickoff_on DATE", "use_plan_on DATE", "stage_manual TEXT", "kenshu_month TEXT", "kenshu_on DATE", "invoice_need BOOLEAN", "invoice_state TEXT", "invoice_date DATE", "mtg_summary JSONB", "na_detail JSONB", "kenshu_na BOOLEAN", "renew_month2 TEXT", "manual_updated_at TIMESTAMPTZ", "alert_dismiss JSONB DEFAULT '{}'::jsonb", "contacts JSONB DEFAULT '[]'::jsonb"])
    await sq(`ALTER TABLE kinxs_accounts ADD COLUMN IF NOT EXISTS ${c}`).catch(() => {});
  await sq(`CREATE TABLE IF NOT EXISTS kinxs_history (id SERIAL PRIMARY KEY, account_id TEXT, kind TEXT, from_v TEXT, to_v TEXT, by_user TEXT, auto BOOLEAN DEFAULT false, at TIMESTAMPTZ DEFAULT now())`).catch(() => {});
}
export async function kinxsUpsertFromSf(a) {
  if (!pool) return null;
  const { rows } = await pool.query(
    `INSERT INTO kinxs_accounts (account_id, name, products, booked_on, start_on, end_on, end_estimated, renew_month, fs_name, cs_name, error, opp_ids, first_booked_on, website, updated_at)
     VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14, now())
     ON CONFLICT (account_id) DO UPDATE SET name=$2,
       former_names=CASE WHEN COALESCE(kinxs_accounts.name,'') <> '' AND kinxs_accounts.name IS DISTINCT FROM $2 AND NOT (COALESCE(kinxs_accounts.former_names,'[]'::jsonb) ? kinxs_accounts.name)
         THEN COALESCE(kinxs_accounts.former_names,'[]'::jsonb) || to_jsonb(kinxs_accounts.name) ELSE COALESCE(kinxs_accounts.former_names,'[]'::jsonb) END,
       products=$3::jsonb, booked_on=$4, start_on=$5, end_on=$6, end_estimated=$7, first_booked_on=$13, website=COALESCE($14, kinxs_accounts.website),
       renew_month=CASE WHEN COALESCE(kinxs_accounts.renew_locked,false) THEN kinxs_accounts.renew_month ELSE $8 END, fs_name=$9,
       cs_name=COALESCE(kinxs_accounts.cs_name, $10), error=$11, opp_ids=$12::jsonb, updated_at=now()
     RETURNING (xmax = 0) AS inserted`,
    [a.account_id, a.name, JSON.stringify(a.products || []), a.booked_on || null, a.start_on || null, a.end_on || null, !!a.end_estimated, a.renew_month || null,
     a.fs_name || null, a.cs_name || null, a.error || null, JSON.stringify(a.opp_ids || []), a.first_booked_on || null, a.website || null]);
  return rows[0] || null;
}
export async function kinxsList() {
  if (!pool) return [];
  const { rows } = await pool.query(`SELECT * FROM kinxs_accounts ORDER BY renew_month NULLS LAST, name`);
  return rows;
}
export async function kinxsSetRank(accountId, rank, by) {
  if (!pool) return null;
  const { rows: cur } = await pool.query(`SELECT rank FROM kinxs_accounts WHERE account_id=$1`, [accountId]);
  if (!cur[0]) return null;
  await pool.query(`UPDATE kinxs_accounts SET rank=$2, rank_by=$3, rank_at=now(), updated_at=now() WHERE account_id=$1`, [accountId, rank, by]);
  await pool.query(`INSERT INTO kinxs_history (account_id, kind, from_v, to_v, by_user, auto) VALUES ($1,'rank',$2,$3,$4,false)`, [accountId, cur[0].rank || "", rank, by]);
  return { from: cur[0].rank, to: rank };
}
export async function kinxsHistory(accountId, limit = 30) {
  if (!pool) return [];
  const { rows } = await pool.query(`SELECT * FROM kinxs_history WHERE account_id=$1 ORDER BY at DESC LIMIT $2`, [accountId, limit]);
  return rows;
}

// 御礼メールのトラッキング：リンク（token→飛び先）と、開いた・押した記録
export async function csTrackInit() {
  if (!pool) return;
  await sq(`CREATE TABLE IF NOT EXISTS cs_mail_links (token TEXT PRIMARY KEY, bot_id TEXT, key TEXT, label TEXT, url TEXT, created_at TIMESTAMPTZ DEFAULT now())`).catch(() => {});
  await sq(`CREATE TABLE IF NOT EXISTS cs_mail_hits (id SERIAL PRIMARY KEY, token TEXT, bot_id TEXT, kind TEXT, key TEXT, label TEXT, ua TEXT, at TIMESTAMPTZ DEFAULT now())`).catch(() => {});
  await sq(`CREATE INDEX IF NOT EXISTS cs_mail_hits_bot ON cs_mail_hits (bot_id, at)`).catch(() => {});
}
export async function csTrackLink(token, botId, key, label, url) {
  if (!pool) return;
  await pool.query(`INSERT INTO cs_mail_links (token, bot_id, key, label, url) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (token) DO UPDATE SET url=$5, label=$4`, [token, botId, key, label, url]);
}
export async function csTrackGet(token) {
  if (!pool) return null;
  const { rows } = await pool.query(`SELECT * FROM cs_mail_links WHERE token=$1`, [token]);
  return rows[0] || null;
}
export async function csTrackHit(l, kind, ua) {
  if (!pool || !l) return;
  await pool.query(`INSERT INTO cs_mail_hits (token, bot_id, kind, key, label, ua) VALUES ($1,$2,$3,$4,$5,$6)`, [l.token, l.bot_id, kind, l.key, l.label, String(ua || "").slice(0, 300)]);
}
export async function csTrackSummary(botIds) {
  if (!pool || !botIds || !botIds.length) return {};
  const { rows } = await pool.query(`SELECT bot_id, kind, key, label, ua, at FROM cs_mail_hits WHERE bot_id = ANY($1::text[]) ORDER BY at ASC`, [botIds]);
  const out = {};
  for (const r of rows) (out[r.bot_id] = out[r.bot_id] || []).push(r);
  return out;
}

// テスト用の企業カードを消す（テスト用だけ）
export async function deleteTestCsKickoff(botId) {
  if (!pool || !botId) return 0;
  const r = await pool.query(`DELETE FROM cs_kickoffs WHERE bot_id=$1 AND COALESCE(is_test,false)=true`, [botId]);
  await pool.query(`DELETE FROM cs_mail_links WHERE bot_id=$1`, [botId]).catch(() => {});
  await pool.query(`DELETE FROM cs_mail_hits WHERE bot_id=$1`, [botId]).catch(() => {});
  return r.rowCount || 0;
}

// kinXs：手で入れる項目を直す（直した項目ごとに履歴を残す）
export async function kinxsUpdate(accountId, patch, by) {
  if (!pool) return null;
  const { rows: cur } = await pool.query(`SELECT * FROM kinxs_accounts WHERE account_id=$1`, [accountId]);
  if (!cur[0]) return null;
  const allow = ["na_owner", "na_done", "prod_labels", "archived", "archived_at", "sns_phase", "doc_schedule", "info", "usage_status", "purpose", "na_type", "na_at", "na_source", "na_suggest", "na_scan_at", "na_text", "na_due", "memo", "kenshu_done", "mail_done", "published", "published_on", "kickoff_on", "use_plan_on", "stage_manual", "kenshu_month", "kenshu_on", "invoice_need", "invoice_state", "invoice_date", "mtg_summary", "na_detail", "kenshu_na", "start_on", "end_on", "end_estimated", "renew_month2", "main_label", "label_locked", "cs_name", "alert_dismiss", "contacts", "renew_month", "renew_locked"];
  const sets = [], vals = [accountId];
  for (const k of allow) {
    if (!(k in patch)) continue;
    let v = patch[k];
    if (k === "alert_dismiss" || k === "contacts" || k === "na_suggest" || k === "info" || k === "prod_labels" || k === "doc_schedule" || k === "mtg_summary" || k === "na_detail") v = v == null ? null : JSON.stringify(v);
    vals.push(v === "" ? null : v);
    sets.push(`${k}=$${vals.length}${k === "alert_dismiss" || k === "contacts" || k === "na_suggest" || k === "info" || k === "prod_labels" || k === "doc_schedule" || k === "mtg_summary" || k === "na_detail" ? "::jsonb" : ""}`);
    if (!["alert_dismiss", "contacts", "na_suggest", "na_scan_at", "na_source", "na_at", "info", "doc_schedule", "archived_at", "mtg_summary", "na_detail"].includes(k) && String(cur[0][k] ?? "") !== String(patch[k] ?? "")) {
      await pool.query(`INSERT INTO kinxs_history (account_id, kind, from_v, to_v, by_user, auto) VALUES ($1,$2,$3,$4,$5,false)`,
        [accountId, k, cur[0][k] == null ? "" : String(cur[0][k]).slice(0, 200), patch[k] == null ? "" : String(patch[k]).slice(0, 200), by]).catch(() => {});
    }
  }
  if (!sets.length) return cur[0];
  vals.push(by);
  const { rows } = await pool.query(`UPDATE kinxs_accounts SET ${sets.join(", ")}, manual_updated_at=now(), updated_at=now(), rank_by=COALESCE(rank_by, $${vals.length}) WHERE account_id=$1 RETURNING *`, vals);
  return rows[0];
}
export async function kinxsLogAuto(accountId, kind, from, to) {
  if (!pool) return;
  await pool.query(`INSERT INTO kinxs_history (account_id, kind, from_v, to_v, by_user, auto) VALUES ($1,$2,$3,$4,'kinXs',true)`, [accountId, kind, from || "", to || ""]).catch(() => {});
}

// kinXs：手で入れたユーザー（SFに無い会社など）
export async function kinxsAddManual(a, by) {
  if (!pool) return null;
  const id = `manual-${Date.now()}`;
  const { rows } = await pool.query(
    `INSERT INTO kinxs_accounts (account_id, name, products, booked_on, end_on, end_estimated, renew_month, fs_name, cs_name, source, rank, rank_by, rank_at, memo)
     VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9,'manual','Z',$10,now(),$11) RETURNING *`,
    [id, a.name, JSON.stringify(a.products || []), a.booked_on || null, a.end_on || null, !!a.end_estimated, a.renew_month || null, a.fs_name || null, a.cs_name || null, by, a.memo || null]);
  await pool.query(`INSERT INTO kinxs_history (account_id, kind, from_v, to_v, by_user, auto) VALUES ($1,'add','','手で追加',$2,false)`, [id, by]).catch(() => {});
  return rows[0];
}
export async function kinxsDeleteManual(accountId) {
  if (!pool) return 0;
  const r = await pool.query(`DELETE FROM kinxs_accounts WHERE account_id=$1 AND source='manual'`, [accountId]);
  return r.rowCount || 0;
}
// SFから取り込んだ会社のうち、もう対象でないもの（商品を確かめ終わって、アチコチバースが無かった会社）を消す
export async function kinxsPruneSf(keepIds, checkedOppIds) {
  if (!pool) return 0;
  // 手で紐づけたSFの会社（info.sf_linked）は、取り込みの対象に入っていなくても消さない
  // 手で足した会社・テスト用の会社（source='test'）は消さない（2026-11-10：テスト用の会社がSFの取り込みで消えていた）
  const { rows } = await pool.query(`SELECT account_id, opp_ids FROM kinxs_accounts WHERE COALESCE(source,'sf') NOT IN ('manual','test') AND COALESCE(info->>'sf_linked','') <> 'true'`);
  const keep = new Set(keepIds), checked = new Set(checkedOppIds);
  const del = rows.filter((r) => !keep.has(r.account_id) && (Array.isArray(r.opp_ids) ? r.opp_ids : []).every((o) => checked.has(o))).map((r) => r.account_id);
  if (!del.length) return 0;
  await pool.query(`DELETE FROM kinxs_accounts WHERE account_id = ANY($1::text[]) AND COALESCE(source,'sf') NOT IN ('manual','test')`, [del]);
  return del.length;
}

export async function kinxsSetLogo(accountId, logoUrl) {
  if (!pool) return;
  // 手で決めたロゴは、自動の取り直しで上書きしない
  await pool.query(`UPDATE kinxs_accounts SET logo_url=$2, logo_at=now() WHERE account_id=$1 AND COALESCE(logo_manual,false)=false`, [accountId, logoUrl || null]).catch(() => {});
}
// 手でロゴを決める：画像のURL か、アップロードした画像（base64）。clear で「ロゴなし」、auto で自動に戻す
export async function kinxsSetLogoManual(accountId, { url = null, data = null, type = null, mode = "set" } = {}) {
  if (!pool) return;
  if (mode === "auto") { await pool.query(`UPDATE kinxs_accounts SET logo_manual=false, logo_data=NULL, logo_type=NULL, logo_at=NULL WHERE account_id=$1`, [accountId]); return; }
  if (mode === "clear") { await pool.query(`UPDATE kinxs_accounts SET logo_manual=true, logo_url=NULL, logo_data=NULL, logo_type=NULL, logo_at=now() WHERE account_id=$1`, [accountId]); return; }
  await pool.query(`UPDATE kinxs_accounts SET logo_manual=true, logo_url=$2, logo_data=$3, logo_type=$4, logo_at=now() WHERE account_id=$1`, [accountId, url || (data ? `upload:${accountId}` : null), data, type]);
}

// 社名を変える（手で）：今の名前を旧社名に足す。SFから取り込んだ会社は、SFの名前を上書きしないように name_override に入れる
export async function kinxsRename(accountId, newName, by) {
  if (!pool) return null;
  const { rows: cur } = await pool.query(`SELECT * FROM kinxs_accounts WHERE account_id=$1`, [accountId]);
  const r = cur[0]; if (!r) return null;
  const nowName = r.name_override || r.name || "";
  const nn = String(newName || "").trim();
  if (!nn || nn === nowName) return r;
  const former = [...new Set([...(Array.isArray(r.former_names) ? r.former_names : []), nowName].filter((x) => x && x !== nn))];
  const manual = r.source === "manual";
  const { rows } = await pool.query(`UPDATE kinxs_accounts SET ${manual ? "name=$2, name_override=NULL" : "name_override=$2"}, former_names=$3::jsonb, updated_at=now() WHERE account_id=$1 RETURNING *`, [accountId, nn, JSON.stringify(former)]);
  await pool.query(`INSERT INTO kinxs_history (account_id, kind, from_v, to_v, by_user, auto) VALUES ($1,'name',$2,$3,$4,false)`, [accountId, nowName, nn, by]).catch(() => {});
  return rows[0];
}
export async function kinxsSetFormer(accountId, list) {
  if (!pool) return;
  await pool.query(`UPDATE kinxs_accounts SET former_names=$2::jsonb WHERE account_id=$1`, [accountId, JSON.stringify((list || []).filter(Boolean).slice(0, 5))]);
}

// ===== kinXs のタスク（ホームのやること）：手で足したタスクと、自動のタスクの状態（2026-10-27）=====
let _kxTaskReady = false;
async function kxTaskInit() {
  if (!pool || _kxTaskReady) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_tasks (
    id SERIAL PRIMARY KEY, owner TEXT NOT NULL, key TEXT NOT NULL, title TEXT, account_id TEXT, account_name TEXT,
    due TEXT, status TEXT DEFAULT '未着手', src TEXT DEFAULT '手入力', note TEXT, created_by TEXT,
    created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now(), done_at TIMESTAMPTZ, deleted BOOLEAN DEFAULT false,
    UNIQUE (owner, key))`);
  _kxTaskReady = true;
}
export async function kxTaskList(owner) {
  if (!pool) return [];
  await kxTaskInit();
  const { rows } = await pool.query(`SELECT * FROM kinxs_tasks WHERE owner=$1 AND (done_at IS NULL OR done_at > now() - interval '30 days' OR status <> '完了') ORDER BY created_at DESC LIMIT 500`, [String(owner || "").toLowerCase()]);
  return rows;
}
export async function kxTaskAdd(owner, t) {
  if (!pool) return null;
  await kxTaskInit();
  const key = t.key || `m:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const { rows } = await pool.query(`INSERT INTO kinxs_tasks (owner, key, title, account_id, account_name, due, status, src, note, created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    ON CONFLICT (owner, key) DO UPDATE SET title=COALESCE(EXCLUDED.title, kinxs_tasks.title), status=EXCLUDED.status, deleted=false, updated_at=now()
    RETURNING *`, [String(owner || "").toLowerCase(), key, t.title || null, t.account_id || null, t.account_name || null, t.due || null, t.status || "未着手", t.src || "手入力", t.note || null, t.created_by || null]);
  return rows[0];
}
export async function kxTaskUpdate(owner, id, patch) {
  if (!pool) return null;
  await kxTaskInit();
  const sets = [], vals = [String(owner || "").toLowerCase(), Number(id)];
  for (const k of ["title", "account_id", "account_name", "due", "status", "note", "deleted"]) if (k in patch) { vals.push(patch[k]); sets.push(`${k}=$${vals.length}`); }
  if ("status" in patch) sets.push(patch.status === "完了" ? "done_at=now()" : "done_at=NULL");
  if (!sets.length) return null;
  const { rows } = await pool.query(`UPDATE kinxs_tasks SET ${sets.join(", ")}, updated_at=now() WHERE owner=$1 AND id=$2 RETURNING *`, vals);
  return rows[0] || null;
}

// 欠勤を付ける・外す（予定が無い日でも付けられる。外したとき、時間も無ければ行を消す）
export async function setInsideShiftAbsent(email, name, day, absent) {
  if (!pool || !email || !day) return;
  const em = String(email).trim().toLowerCase();
  await pool.query(`INSERT INTO inside_shifts (email, name, day, start_min, end_min, absent, updated_at) VALUES ($1,$2,$3,NULL,NULL,$4,now())
    ON CONFLICT (email, day) DO UPDATE SET absent=$4, name=COALESCE(NULLIF($2,''), inside_shifts.name), updated_at=now()`, [em, String(name || "").trim(), day, !!absent]);
  if (!absent) await pool.query(`DELETE FROM inside_shifts WHERE email=$1 AND day=$2 AND start_min IS NULL AND COALESCE(absent,false)=false`, [em, day]).catch(() => {});
}

export async function setDocBundle(parentSlug, slugs) {
  if (!pool) return;
  await pool.query(`UPDATE doc_links SET bundle_slugs=$2::jsonb WHERE slug=$1`, [parentSlug, JSON.stringify(slugs)]);
  await pool.query(`UPDATE doc_links SET bundle_parent=$1 WHERE slug = ANY($2::text[]) AND slug <> $1`, [parentSlug, slugs]);
}
export async function getDocBundleInfo(slugs) {
  if (!pool || !Array.isArray(slugs) || !slugs.length) return [];
  const { rows } = await pool.query(`SELECT l.slug, l.doc_id, f.name, f.filename, f.mime FROM doc_links l JOIN doc_files f ON f.id=l.doc_id WHERE l.slug = ANY($1::text[]) AND NOT l.revoked AND (l.expires_at IS NULL OR l.expires_at > now())`, [slugs]);
  return slugs.map((sl) => rows.find((r) => r.slug === sl)).filter(Boolean);
}

// ===== kincall のリード表（スプレッドシートのように全部のリードを見て、1件ずつ行き先を決める）（2026-10-30）=====
export async function callSheet(p = {}) {
  if (!pool) return { total: 0, rows: [], lists: [], stages: [] };
  const where = [], vals = [];
  const add = (sql, v) => { vals.push(v); where.push(sql.replace("?", `$${vals.length}`)); };
  const st = String(p.state || "open");
  if (st === "open") where.push("t.done = false AND COALESCE(t.excluded,false) = false");
  else if (st === "done") where.push("(t.done = true OR COALESCE(t.excluded,false) = true)");
  if (p.q) { const q = `%${String(p.q).trim()}%`; vals.push(q); const k = `$${vals.length}`; where.push(`(t.company ILIKE ${k} OR t.person ILIKE ${k} OR t.phone ILIKE ${k} OR t.area ILIKE ${k} OR t.industry ILIKE ${k})`); }
  if (p.list) add("t.list_id = ?", parseInt(p.list, 10) || 0);
  if (p.assigned === "none") where.push("COALESCE(t.assigned_to,'') = ''");
  else if (p.assigned) add("LOWER(t.assigned_to) = ?", String(p.assigned).toLowerCase());
  if (p.stage === "__none") where.push("COALESCE(t.stage,'') = ''");
  else if (p.stage) add("t.stage = ?", String(p.stage));
  if (p.absent) add("COALESCE(t.consecutive_absent,0) >= ?", parseInt(p.absent, 10) || 0);
  if (p.idle) where.push(`NOT EXISTS (SELECT 1 FROM call_logs c2 WHERE c2.target_id=t.id AND c2.at > now() - (${Math.max(1, parseInt(p.idle, 10) || 30)} || ' days')::interval)`);
  if (p.notBoxed) where.push(`NOT EXISTS (SELECT 1 FROM call_boxes b2 WHERE b2.target_id = t.id AND b2.day = (now() AT TIME ZONE 'Asia/Tokyo')::date)`);
  const W = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const SORT = { company: "t.company", list: "l.name", assigned: "t.assigned_to", stage: "t.stage", status: "t.status", last: "lg.last_at", calls: "lg.n", next: "t.next_call_at", absent: "t.consecutive_absent", area: "t.area", industry: "t.industry", score: "t.score" };
  const sortCol = SORT[p.sort] || "t.id";
  const dir = String(p.dir || "").toLowerCase() === "asc" ? "ASC" : "DESC";
  const limit = Math.max(1, Math.min(500, parseInt(p.limit, 10) || 200));
  const offset = Math.max(0, parseInt(p.offset, 10) || 0);
  const lat = `LEFT JOIN LATERAL (SELECT count(*)::int AS n, max(c.at) AS last_at, (array_agg(c.result ORDER BY c.at DESC))[1] AS last_result, (array_agg(c.memo ORDER BY c.at DESC) FILTER (WHERE coalesce(btrim(c.memo),'') <> ''))[1] AS last_memo FROM call_logs c WHERE c.target_id = t.id) lg ON true
    LEFT JOIN call_boxes bx ON bx.target_id = t.id AND bx.day = (now() AT TIME ZONE 'Asia/Tokyo')::date`;
  await ensureBoxes();
  const totalQ = await pool.query(`SELECT count(*)::int AS n FROM call_targets t JOIN call_lists l ON l.id = t.list_id ${W}`, vals);
  const { rows } = await pool.query(
    `SELECT t.id, t.company, t.person, t.phone, t.area, t.industry, t.list_id, l.name AS list_name, t.assigned_to, t.stage, t.status, t.done, COALESCE(t.excluded,false) AS excluded,
            t.next_call_at, t.score, COALESCE(t.consecutive_absent,0) AS absent, t.temperature, t.lead_id, lg.n AS calls, lg.last_at, lg.last_result, lg.last_memo, bx.member AS box_member
       FROM call_targets t JOIN call_lists l ON l.id = t.list_id ${lat} ${W}
      ORDER BY ${sortCol} ${dir} NULLS LAST, t.id DESC LIMIT ${limit} OFFSET ${offset}`, vals);
  return { total: totalQ.rows[0].n, rows };
}
export async function callSheetFacets() {
  if (!pool) return { lists: [], stages: [] };
  const lists = (await pool.query(`SELECT l.id, l.name, l.owner, COALESCE(l.hidden,false) AS hidden, (SELECT count(*)::int FROM call_targets t WHERE t.list_id=l.id AND t.done=false) AS open FROM call_lists l WHERE COALESCE(l.closed,false)=false ORDER BY l.name`)).rows;
  const stages = (await pool.query(`SELECT stage, count(*)::int AS n FROM call_targets WHERE COALESCE(stage,'') <> '' GROUP BY stage ORDER BY n DESC LIMIT 40`)).rows;
  return { lists, stages };
}
export async function callSheetSetAssigned(ids, email) {
  if (!pool || !ids.length) return 0;
  const r = await pool.query(`UPDATE call_targets SET assigned_to = $2 WHERE id = ANY($1::int[])`, [ids, email || null]);
  return r.rowCount;
}
export async function callSheetSetDone(ids, done) {
  if (!pool || !ids.length) return 0;
  const r = await pool.query(`UPDATE call_targets SET done = $2 WHERE id = ANY($1::int[])`, [ids, !!done]);
  return r.rowCount;
}

// リードごとに、これまでの架電の結果（重ならないように）（2026-11-02：最終フェーズのため）
export async function callLogResultsByTargets(ids) {
  const out = new Map();
  if (!pool || !Array.isArray(ids) || !ids.length) return out;
  const { rows } = await pool.query(`SELECT target_id, array_agg(DISTINCT result) AS rs FROM call_logs WHERE target_id = ANY($1::int[]) AND COALESCE(result,'') <> '' GROUP BY target_id`, [ids.map((x) => parseInt(x, 10)).filter(Boolean)]);
  for (const r of rows) out.set(Number(r.target_id), r.rs || []);
  return out;
}


// リストの名前とグループ名（IDか名前で）。日程の候補・割り振りの決まりに使う（2026-11-04）
export async function callListAndGroup({ id = null, name = "" } = {}) {
  if (!pool || (!id && !name)) return { name: String(name || ""), group: "" };
  try {
    const { rows } = id
      ? await pool.query(`SELECT l.name, g.name AS group_name FROM call_lists l LEFT JOIN call_list_groups g ON g.id = l.group_id WHERE l.id = $1`, [id])
      : await pool.query(`SELECT l.name, g.name AS group_name FROM call_lists l LEFT JOIN call_list_groups g ON g.id = l.group_id WHERE l.name = $1 ORDER BY COALESCE(l.closed,false), l.id DESC LIMIT 1`, [String(name)]);
    return rows[0] ? { name: String(rows[0].name || ""), group: String(rows[0].group_name || "") } : { name: String(name || ""), group: "" };
  } catch { return { name: String(name || ""), group: "" }; }
}

// ===== kinXs 年間施策・電話フォロー（UI刷新 第3弾・2026-11-04）=====
//   kinxs_actions：会社×施策×月 の実施記録（未対応／架電済み（不在）／対応中／完了／対象外、結果、架電回数、最終架電日、メモ・次のアクション、NA日）
//   kinxs_access：会社×月 の月間アクセス数（CSVで取り込む。レイヤーA/B・0件の判定）
let _kxActReady = false;
async function ensureKxActions() {
  if (_kxActReady || !pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_actions (
    account_id TEXT NOT NULL, mkey TEXT NOT NULL, ym TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT '未対応', result TEXT, memo TEXT, na_date DATE, call_count INT NOT NULL DEFAULT 0, last_call_on DATE,
    owner TEXT, done_on DATE, updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, mkey, ym))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_access (account_id TEXT NOT NULL, ym TEXT NOT NULL, count INT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (account_id, ym))`);
  // どこから入れた数か（csv＝手で貼った／ga＝アクセス分析ダッシュボードから自動）。前からある行は手入力として扱い、自動では上書きしない（2026-11-22）
  await pool.query(`ALTER TABLE kinxs_access ADD COLUMN IF NOT EXISTS src TEXT`);
  // ダッシュボード（GA4）の月ごとの中身：基本のサイト（basic）と AI面談（ai）を分けて、セッション・ユーザー・PV などを全部持つ
  await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_access_ga (account_id TEXT NOT NULL, ym TEXT NOT NULL, kind TEXT NOT NULL,
    sessions INT, users INT, new_users INT, pv INT, key_events INT, engaged INT, duration_sec BIGINT, events INT, sites TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (account_id, ym, kind))`);
  _kxActReady = true;
}
export async function kxActionsList({ yms = [] } = {}) {
  if (!pool) return [];
  await ensureKxActions();
  const { rows } = yms.length ? await pool.query(`SELECT * FROM kinxs_actions WHERE ym = ANY($1::text[])`, [yms]) : await pool.query(`SELECT * FROM kinxs_actions`);
  return rows;
}
export async function kxActionUpsert(accountId, mkey, ym, patch = {}, by = "") {
  if (!pool) return null;
  await ensureKxActions();
  const cols = ["status", "result", "memo", "na_date", "owner", "done_on"];
  // 値の位置を確実にするため、INSERT の値は列ごとに並べ直す
  const insVals = [accountId, mkey, ym, by, ...cols.filter((c) => c in patch).map((c) => (patch[c] === "" ? null : patch[c]))];
  const insSql = `INSERT INTO kinxs_actions (account_id, mkey, ym, updated_by${cols.filter((c) => c in patch).map((c) => `, ${c}`).join("")}${patch.call ? ", call_count, last_call_on" : ""})
     VALUES (${insVals.map((_, i) => `$${i + 1}`).join(",")}${patch.call ? ", 1, (now() AT TIME ZONE 'Asia/Tokyo')::date" : ""})
     ON CONFLICT (account_id, mkey, ym) DO UPDATE SET updated_by = $4, updated_at = now()${cols.filter((c) => c in patch).map((c, i) => `, ${c} = $${5 + i}`).join("")}${patch.call ? ", call_count = kinxs_actions.call_count + 1, last_call_on = (now() AT TIME ZONE 'Asia/Tokyo')::date" : ""}
     RETURNING *`;
  const { rows } = await pool.query(insSql, insVals);
  return rows[0] || null;
}
export async function kxAccessList() {
  if (!pool) return [];
  await ensureKxActions();
  const { rows } = await pool.query(`SELECT account_id, ym, count, src FROM kinxs_access`);
  return rows;
}
// アクセス分析ダッシュボードの中身をそのまま持つ（2026-11-23 田中さん「全社全情報を読み込む」）。
//   k は「config」「summary:期間」「site:サイト:期間」「spatial:…」「ai:…」「report:…」。毎朝入れ直すので、最新の1つだけ持つ
let _bvdReady = false;
async function ensureBvd() { if (_bvdReady) return; await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_bvdash (k TEXT PRIMARY KEY, data JSONB, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`); _bvdReady = true; }
export async function bvdPut(k, data) { if (!pool) return; await ensureBvd(); await pool.query(`INSERT INTO kinxs_bvdash (k, data) VALUES ($1,$2) ON CONFLICT (k) DO UPDATE SET data=$2, updated_at=now()`, [k, JSON.stringify(data)]); }
export async function bvdGet(keys = []) {
  if (!pool || !keys.length) return {}; await ensureBvd();
  const { rows } = await pool.query(`SELECT k, data, updated_at FROM kinxs_bvdash WHERE k = ANY($1::text[])`, [keys]);
  return Object.fromEntries(rows.map((r) => [r.k, { data: r.data, at: r.updated_at }]));
}
// ダッシュボードから入れる：手で入れた行（src が ga 以外）は overwrite のときだけ上書きする
export async function kxAccessSetGa(rows = [], { overwrite = false } = {}) {
  if (!pool || !rows.length) return { saved: 0, kept: 0 };
  await ensureKxActions();
  let saved = 0, kept = 0;
  for (const r of rows) {
    const q = await pool.query(`INSERT INTO kinxs_access (account_id, ym, count, src) VALUES ($1,$2,$3,'ga')
      ON CONFLICT (account_id, ym) DO UPDATE SET count = $3, src = 'ga', updated_at = now() WHERE kinxs_access.src = 'ga' OR $4::boolean`, [r.account_id, r.ym, r.count, !!overwrite]);
    if (q.rowCount) saved++; else kept++;
  }
  return { saved, kept };
}
export async function kxAccessGaSet(rows = []) {
  if (!pool || !rows.length) return 0;
  await ensureKxActions();
  for (const r of rows) await pool.query(`INSERT INTO kinxs_access_ga (account_id, ym, kind, sessions, users, new_users, pv, key_events, engaged, duration_sec, events, sites)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
    ON CONFLICT (account_id, ym, kind) DO UPDATE SET sessions=$4, users=$5, new_users=$6, pv=$7, key_events=$8, engaged=$9, duration_sec=$10, events=$11, sites=$12, updated_at=now()`,
    [r.account_id, r.ym, r.kind, r.sessions, r.users, r.new_users, r.pv, r.key_events, r.engaged, r.duration_sec, r.events, r.sites]);
  return rows.length;
}
export async function kxAccessSet(rows = []) {
  if (!pool || !rows.length) return 0;
  await ensureKxActions();
  let n = 0;
  for (const r of rows) { await pool.query(`INSERT INTO kinxs_access (account_id, ym, count, src) VALUES ($1,$2,$3,'csv') ON CONFLICT (account_id, ym) DO UPDATE SET count = $3, src = 'csv', updated_at = now()`, [r.account_id, r.ym, r.count]); n++; }
  return n;
}

// ===== kincall 今日の箱（2026-11-05 田中さん）：リーダーが全部のリードを見て、メンバーごとの「今日の箱」に入れる。その日だけ（リードは元のリストに残したまま）=====
let _boxReady = false;
async function ensureBoxes() {
  if (_boxReady || !pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS call_boxes (day DATE NOT NULL, target_id INT NOT NULL, member TEXT NOT NULL, pos INT NOT NULL DEFAULT 0, by_user TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (day, target_id))`);
  await pool.query(`CREATE INDEX IF NOT EXISTS call_boxes_member ON call_boxes (day, member)`);
  _boxReady = true;
}
const jstToday = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
export async function boxSummary(day = jstToday()) {
  if (!pool) return [];
  await ensureBoxes();
  const { rows } = await pool.query(
    `SELECT b.member, count(*)::int AS n, json_agg(json_build_object('list', l.name) ) AS lists
       FROM call_boxes b JOIN call_targets t ON t.id = b.target_id JOIN call_lists l ON l.id = t.list_id
      WHERE b.day = $1 GROUP BY b.member`, [day]);
  return rows.map((r) => { const by = {}; for (const x of r.lists || []) by[x.list] = (by[x.list] || 0) + 1; return { member: r.member, n: r.n, byList: by }; });
}
export async function boxAdd(member, ids = [], by = "", day = jstToday()) {
  if (!pool || !member || !ids.length) return 0;
  await ensureBoxes();
  const { rows: mx } = await pool.query(`SELECT COALESCE(max(pos),0)::int AS p FROM call_boxes WHERE day=$1 AND member=$2`, [day, member]);
  let pos = mx[0].p, n = 0;
  for (const id of ids) { pos++; const r = await pool.query(`INSERT INTO call_boxes (day, target_id, member, pos, by_user) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (day, target_id) DO UPDATE SET member=$3, pos=$4, by_user=$5`, [day, parseInt(id, 10), String(member).toLowerCase(), pos, by]); n += r.rowCount; }
  return n;
}
export async function boxRemove(ids = [], day = jstToday()) {
  if (!pool || !ids.length) return 0;
  await ensureBoxes();
  const r = await pool.query(`DELETE FROM call_boxes WHERE day=$1 AND target_id = ANY($2::int[])`, [day, ids.map((x) => parseInt(x, 10))]);
  return r.rowCount;
}
export async function boxIdsOf(member, day = jstToday()) {
  if (!pool) return [];
  await ensureBoxes();
  const { rows } = await pool.query(`SELECT target_id FROM call_boxes WHERE day=$1 AND member=$2 ORDER BY pos`, [day, String(member).toLowerCase()]);
  return rows.map((r) => r.target_id);
}
// かける画面の「今日の箱」：その人の今日の箱のリード（並べた順）
export async function listBoxTargetsForMember(member, day = jstToday()) {
  if (!pool || !member) return [];
  await ensureBoxes();
  const { rows } = await pool.query(
    `SELECT t.*,
            l.owner AS _list_owner, l.group_id AS _list_group_id, l.name AS _list_name,
            (SELECT g.name FROM call_list_groups g WHERE g.id = l.group_id) AS _list_group_name,
            (SELECT count(*) FROM call_logs cl WHERE cl.target_id = t.id) AS 履歴数,
            (SELECT count(*) FROM call_logs cl WHERE cl.target_id = t.id AND cl.sf_task_id IS NULL) AS 未送信数,
            (SELECT cl.result FROM call_logs cl WHERE cl.target_id = t.id ORDER BY cl.at DESC LIMIT 1) AS 最終結果,
            (SELECT cl.at FROM call_logs cl WHERE cl.target_id = t.id ORDER BY cl.at DESC LIMIT 1) AS 最終日時,
            (SELECT cl.memo FROM call_logs cl WHERE cl.target_id = t.id AND coalesce(btrim(cl.memo),'') <> '' ORDER BY cl.at DESC LIMIT 1) AS 最終メモ
       FROM call_boxes b JOIN call_targets t ON t.id = b.target_id JOIN call_lists l ON l.id = t.list_id
      WHERE b.day = $1 AND b.member = $2 ORDER BY b.pos`, [day, String(member).toLowerCase()]);
  return rows;
}

// かける画面の行に出す「最後のメモ」と、それを書いた人・日（2026-11-07 田中さん：誰がかけたか・どんな会話か、履歴を開かずに分かるように）
export async function lastMemoLogs(ids = []) {
  if (!pool || !ids.length) return new Map();
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (target_id) target_id, caller, memo, at, result FROM call_logs
      WHERE target_id = ANY($1::int[]) AND coalesce(btrim(memo),'') <> '' ORDER BY target_id, at DESC`, [ids.map((x) => parseInt(x, 10)).filter(Boolean)]);
  return new Map(rows.map((r) => [r.target_id, r]));
}

// ===== Zoom Phone のアカウントの貸し出し（2026-11-07 田中さん：5アカウントをほかの人で使い回す）=====
let _zsReady = false;
async function ensureZoomShare() {
  if (_zsReady || !pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS zoom_shared (account TEXT PRIMARY KEY, pass_enc TEXT, memo TEXT, updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query(`ALTER TABLE zoom_shared ADD COLUMN IF NOT EXISTS emp_enc TEXT`);   // Okta の社員番号（暗号化）（2026-11-07）
  await pool.query(`CREATE TABLE IF NOT EXISTS zoom_checkouts (id SERIAL PRIMARY KEY, account TEXT NOT NULL, member TEXT NOT NULL, start_at TIMESTAMPTZ NOT NULL DEFAULT now(), end_at TIMESTAMPTZ)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS zoom_checkouts_acc ON zoom_checkouts (account, start_at)`);
  await pool.query(`ALTER TABLE zoom_checkouts ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ`);   // Zoomにログインできたのを確かめた時刻（2026-11-07）
  _zsReady = true;
}
export async function zoomShareList() {
  if (!pool) return [];
  await ensureZoomShare();
  const { rows } = await pool.query(`SELECT s.account, (s.pass_enc IS NOT NULL) AS has_pass, (s.emp_enc IS NOT NULL) AS has_emp, s.memo, c.member AS holder, c.start_at AS since, c.confirmed_at
      FROM zoom_shared s LEFT JOIN LATERAL (SELECT member, start_at, confirmed_at FROM zoom_checkouts k WHERE k.account = s.account AND k.end_at IS NULL
        AND (k.start_at AT TIME ZONE 'Asia/Tokyo')::date = (now() AT TIME ZONE 'Asia/Tokyo')::date ORDER BY start_at DESC LIMIT 1) c ON true ORDER BY s.account`);
  return rows;
}
export async function zoomShareUpsert(account, { passEnc, memo, empEnc } = {}, by = "") {
  if (!pool) return null;
  await ensureZoomShare();
  const a = String(account || "").trim().toLowerCase(); if (!a) return null;
  await pool.query(`INSERT INTO zoom_shared (account, pass_enc, memo, updated_by, emp_enc) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (account) DO UPDATE SET pass_enc = COALESCE($2, zoom_shared.pass_enc), memo = COALESCE($3, zoom_shared.memo), emp_enc = COALESCE($5, zoom_shared.emp_enc), updated_by = $4, updated_at = now()`, [a, passEnc ?? null, memo ?? null, by, empEnc ?? null]);
  return a;
}
export async function zoomShareRemove(account) { if (!pool) return 0; await ensureZoomShare(); return (await pool.query(`DELETE FROM zoom_shared WHERE account = $1`, [String(account).toLowerCase()])).rowCount; }
export async function zoomSharePass(account) { if (!pool) return null; await ensureZoomShare(); const { rows } = await pool.query(`SELECT pass_enc FROM zoom_shared WHERE account = $1`, [String(account).toLowerCase()]); return rows[0] ? rows[0].pass_enc : null; }
export async function zoomShareEmp(account) { if (!pool) return null; await ensureZoomShare(); const { rows } = await pool.query(`SELECT emp_enc FROM zoom_shared WHERE account = $1`, [String(account).toLowerCase()]); return rows[0] ? rows[0].emp_enc : null; }
// 借りる（その日だけ。前の日の貸し出しは自動で終わったものとみなす）。同じ人がほかに借りていれば返してから
export async function zoomCheckout(account, member) {
  if (!pool) return { ok: false };
  await ensureZoomShare();
  const a = String(account).toLowerCase(), m = String(member).toLowerCase();
  const { rows } = await pool.query(`SELECT member FROM zoom_checkouts WHERE account = $1 AND end_at IS NULL AND (start_at AT TIME ZONE 'Asia/Tokyo')::date = (now() AT TIME ZONE 'Asia/Tokyo')::date ORDER BY start_at DESC LIMIT 1`, [a]);
  if (rows[0] && rows[0].member !== m) return { ok: false, holder: rows[0].member };
  if (rows[0]) return { ok: true, already: true };
  await pool.query(`UPDATE zoom_checkouts SET end_at = now() WHERE member = $1 AND end_at IS NULL`, [m]);
  await pool.query(`UPDATE zoom_checkouts SET end_at = now() WHERE account = $1 AND end_at IS NULL`, [a]);
  await pool.query(`INSERT INTO zoom_checkouts (account, member) VALUES ($1,$2)`, [a, m]);
  return { ok: true };
}
export async function zoomRelease(member, account = "") {
  if (!pool) return 0; await ensureZoomShare();
  const r = await pool.query(`UPDATE zoom_checkouts SET end_at = now() WHERE end_at IS NULL AND (member = $1 OR ($2 <> '' AND account = $2))`, [String(member).toLowerCase(), String(account).toLowerCase()]);
  return r.rowCount;
}
// いま（その日）その人が借りているアカウント
export async function zoomHeldBy(member) {
  if (!pool) return ""; await ensureZoomShare();
  const { rows } = await pool.query(`SELECT account FROM zoom_checkouts WHERE member = $1 AND end_at IS NULL AND (start_at AT TIME ZONE 'Asia/Tokyo')::date = (now() AT TIME ZONE 'Asia/Tokyo')::date ORDER BY start_at DESC LIMIT 1`, [String(member).toLowerCase()]);
  return rows[0] ? rows[0].account : "";
}
// 期間の貸し出しの記録（通話・録音の持ち主を、そのとき借りていた人に読みかえる）
export async function zoomCheckoutsBetween(fromIso, toIso) {
  if (!pool) return []; await ensureZoomShare();
  const { rows } = await pool.query(`SELECT account, member, start_at, end_at FROM zoom_checkouts WHERE start_at <= $2 AND (end_at IS NULL OR end_at >= $1)`, [fromIso, toIso]);
  return rows;
}

// Zoomにログインできたのを確かめた（今日の貸し出しに印）
export async function zoomConfirm(account, member = "") {
  if (!pool) return 0; await ensureZoomShare();
  const r = await pool.query(`UPDATE zoom_checkouts SET confirmed_at = COALESCE(confirmed_at, now()) WHERE account = $1 AND end_at IS NULL
      AND (start_at AT TIME ZONE 'Asia/Tokyo')::date = (now() AT TIME ZONE 'Asia/Tokyo')::date ${member ? "AND member = $2" : ""}`, member ? [String(account).toLowerCase(), String(member).toLowerCase()] : [String(account).toLowerCase()]);
  return r.rowCount;
}

// 最後にかけた記録（メモが無くても）：だれが・いつ・結果・メモ（2026-11-07：メモの無い最新の架電があると、前の人のメモがその人の名前で出ていた）
export async function lastCallLogs(ids = []) {
  if (!pool || !ids.length) return new Map();
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (target_id) target_id, caller, memo, at, result FROM call_logs WHERE target_id = ANY($1::int[]) ORDER BY target_id, at DESC`,
    [ids.map((x) => parseInt(x, 10)).filter(Boolean)]);
  return new Map(rows.map((r) => [r.target_id, r]));
}

// ===== kincs（kinXs のコピー）の「kincs だけの人」と、その人の保存先（2026-11-08 田中さん）=====
//   kincs の招待リンクから作ったアカウントは kincs しか見られず、直した内容は kincs にだけ残す（本番の kinXs のデータは変えない）
let _kcsReady = false;
async function ensureKincs() {
  if (_kcsReady || !pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS kincs_users (email TEXT PRIMARY KEY, name TEXT, invited_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS kincs_overlay (account_id TEXT PRIMARY KEY, patch JSONB NOT NULL DEFAULT '{}'::jsonb, updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  _kcsReady = true;
}
let _kcsSet = { at: 0, set: new Set() };
export async function isKincsOnlyUser(email) {
  if (!pool || !email) return false;
  if (Date.now() - _kcsSet.at > 60 * 1000) { await ensureKincs(); const { rows } = await pool.query(`SELECT email FROM kincs_users`); _kcsSet = { at: Date.now(), set: new Set(rows.map((r) => r.email)) }; }
  return _kcsSet.set.has(String(email).toLowerCase());
}
export async function addKincsUser(email, name = "", by = "") {
  if (!pool) return; await ensureKincs();
  await pool.query(`INSERT INTO kincs_users (email, name, invited_by) VALUES ($1,$2,$3) ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name`, [String(email).toLowerCase(), name, by]);
  _kcsSet.at = 0;
}
export async function listKincsUsers() { if (!pool) return []; await ensureKincs(); return (await pool.query(`SELECT email, name, invited_by, created_at FROM kincs_users ORDER BY created_at`)).rows; }
export async function kincsOverlayAll() {
  if (!pool) return new Map(); await ensureKincs();
  const { rows } = await pool.query(`SELECT account_id, patch FROM kincs_overlay`);
  return new Map(rows.map((r) => [r.account_id, r.patch || {}]));
}
export async function kincsOverlayPatch(accountId, patch, by = "") {
  if (!pool) return; await ensureKincs();
  await pool.query(`INSERT INTO kincs_overlay (account_id, patch, updated_by) VALUES ($1,$2::jsonb,$3)
    ON CONFLICT (account_id) DO UPDATE SET patch = kincs_overlay.patch || $2::jsonb, updated_by = $3, updated_at = now()`, [String(accountId), JSON.stringify(patch || {}), by]);
}

// 案件共有の下書きを埋めるための、アポ一覧（smart_links）と kincall のリードの情報（会社名で探す）（2026-11-08）
export async function caseSharePrefillLocal(company, email = "") {
  const out = { apo: null, lead: null };
  if (!pool) return out;
  const c = String(company || "").normalize("NFKC").replace(/株式会社|有限会社|合同会社|（株）|\(株\)|\s|　/g, "").trim();
  const em = String(email || "").trim().toLowerCase();
  if (c.length < 2 && !em) return out;
  try {
    const { rows } = await pool.query(
      `SELECT label, client_name, client_email, client_phone, created_at FROM smart_links
        WHERE ($2 <> '' AND lower(client_email) = $2) OR ($1 <> '' AND replace(replace(replace(label,'株式会社',''),' ',''),'　','') ILIKE '%' || $1 || '%')
        ORDER BY created_at DESC LIMIT 5`, [c.length >= 2 ? c : "", em]);
    const r = rows.find((x) => x.client_name || x.client_email || x.client_phone) || rows[0];
    if (r) out.apo = { name: r.client_name || "", email: r.client_email || "", phone: r.client_phone || "" };
  } catch {}
  try {
    const { rows } = await pool.query(
      `SELECT person, person_kana, phone, email, extra, lead_id FROM call_targets
        WHERE ($2 <> '' AND lower(email) = $2) OR ($1 <> '' AND replace(replace(replace(company,'株式会社',''),' ',''),'　','') ILIKE '%' || $1 || '%')
        ORDER BY (coalesce(person,'') <> '') DESC, id DESC LIMIT 5`, [c.length >= 2 ? c : "", em]);
    const r = rows[0];
    if (r) { const ex = r.extra && typeof r.extra === "object" ? r.extra : {};
      out.lead = { name: r.person || "", kana: r.person_kana || "", phone: r.phone || "", email: r.email || "", leadId: r.lead_id || "",
        address: ex["住所"] || ex["所在地"] || ex["本社所在地"] || "", url: ex["URL"] || ex["HP"] || ex["ホームページ"] || ex["企業URL"] || ex["Webサイト"] || "" }; }
  } catch {}
  return out;
}

// 案件共有：その会社のいちばん新しい議事録（要約と、文字起こしの始めの方）（2026-11-08）
export async function caseShareMeetingText(company) {
  if (!pool) return null;
  const c = String(company || "").normalize("NFKC").replace(/株式会社|有限会社|合同会社|（株）|\(株\)|\s|　/g, "").trim();
  if (c.length < 2) return null;
  const { rows } = await pool.query(
    `SELECT bot_id, title, created_at, summary, left(coalesce(transcript::text,''), 12000) AS tx FROM meetings
      WHERE replace(replace(coalesce(account,'') || ' ' || coalesce(title,''),' ',''),'株式会社','') ILIKE '%' || $1 || '%'
        AND (coalesce(summary::text,'') <> '' OR coalesce(transcript::text,'') <> '')
      ORDER BY created_at DESC LIMIT 1`, [c]).catch(() => ({ rows: [] }));
  const r = rows[0]; if (!r) return null;
  const sum = typeof r.summary === "string" ? r.summary : JSON.stringify(r.summary || "");
  return { botId: r.bot_id, title: r.title || "", at: r.created_at, text: `${sum}\n\n${r.tx || ""}`.slice(0, 14000) };
}

// リストのカードを別のカードに重ねたとき：元のリストのリードを、先のリストへ移す（2026-11-08 田中さん）
//   keepJudge=true なら、ジャッジ・営業フォロー（ナーチャリング）のリードは元のリストに残す。移したリードの担当（assigned_to）は外す（先のリストの持ち主になる）
export async function mergeCallListInto(srcId, dstId, { keepJudge = true } = {}) {
  if (!pool) return { moved: 0 };
  const s = parseInt(srcId, 10), d = parseInt(dstId, 10);
  if (!s || !d || s === d) throw new Error("リストが正しくありません");
  const cond = keepJudge ? `AND NOT (${NURTURE_WHERE}) AND t.judged_at IS NULL` : "";
  const r = await pool.query(`UPDATE call_targets t SET list_id = $2, assigned_to = NULL WHERE t.list_id = $1 ${cond}`, [s, d]);
  const left = (await pool.query(`SELECT count(*)::int AS n FROM call_targets WHERE list_id = $1`, [s])).rows[0].n;
  return { moved: r.rowCount, left };
}

// リスト管理のカードの並び順を保存する（ids の順に 1,2,3…）（2026-11-08）
export async function setCallListsOrder(ids = []) {
  if (!pool) return 0;
  await pool.query(`ALTER TABLE call_lists ADD COLUMN IF NOT EXISTS view_order INT`).catch(() => {});
  const arr = ids.map((x) => parseInt(x, 10)).filter(Boolean);
  if (!arr.length) return 0;
  await pool.query(`UPDATE call_lists l SET view_order = v.ord FROM unnest($1::int[]) WITH ORDINALITY AS v(id, ord) WHERE l.id = v.id`, [arr]);
  return arr.length;
}

// ===== グループのリードを、メンバーのリスト（「グループ名 - 名前」）に配る（2026-11-08 田中さん）=====
//   poolIds：配る前のリスト（人の名前が付いていない元のリスト）。filters：size（all|lt50|100_500|gt500）・lastDays（0|7|30）・stages（new|absent|reception）
function _distWhere(filters = {}) {
  const w = [`NOT (${NURTURE_WHERE})`, `t.judged_at IS NULL`, `COALESCE(t.stage,'') !~ 'ユーザー|失注|アーカイブ|リサイクル|ジャッジ|営業フォロー'`, `COALESCE(t.status,'') !~ '営業フォロー|アポ獲得|使われて|現在使わ|現アナ|欠番|不通'`];
  const sz = String(filters.size || "all");
  const EMP = `NULLIF(regexp_replace(COALESCE(t.employees::text,''), '[^0-9]', '', 'g'), '')::bigint`;   // 従業員数（文字で入っていても数に）
  if (sz === "lt50") w.push(`${EMP} BETWEEN 1 AND 49`);
  else if (sz === "100_500") w.push(`${EMP} BETWEEN 100 AND 500`);
  else if (sz === "gt500") w.push(`${EMP} > 500`);
  const ld = parseInt(filters.lastDays || 0, 10);
  if (ld > 0) w.push(`(lg.last IS NULL OR lg.last < now() - interval '${ld} days')`);
  const st = Array.isArray(filters.stages) ? filters.stages : [];
  if (st.length) {
    const o = [];
    if (st.includes("new")) o.push(`lg.last IS NULL`);
    if (st.includes("absent")) o.push(`COALESCE(t.status,'') ILIKE '%担当者不在%'`);
    if (st.includes("reception")) o.push(`COALESCE(t.status,'') ILIKE '%受付%'`);
    if (o.length) w.push(`(${o.join(" OR ")})`);
  }
  return w.join(" AND ");
}
export async function groupPoolCount(poolIds = [], filters = {}) {
  if (!pool) return 0;
  const ids = poolIds.map((x) => parseInt(x, 10)).filter(Boolean); if (!ids.length) return 0;
  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM call_targets t LEFT JOIN LATERAL (SELECT max(at) AS last FROM call_logs l WHERE l.target_id = t.id) lg ON true
    WHERE t.list_id = ANY($1::int[]) AND ${_distWhere(filters)}`, [ids]);
  return rows[0].n;
}
// members: [{ email, name }]。それぞれ per 件ずつ、最後にかけた日が古い順（かけていないものが先）に配る
export async function distributeGroupLeads({ groupId, groupName, poolIds = [], members = [], per = 0, filters = {}, by = "" }) {
  if (!pool) return { results: [] };
  const ids = poolIds.map((x) => parseInt(x, 10)).filter(Boolean); const n = Math.max(0, parseInt(per, 10) || 0);
  if (!ids.length || !members.length || !n) throw new Error("配る前のリスト・メンバー・件数を選んでください");
  const out = [];
  for (const m of members) {
    const listName = `${groupName} - ${m.name || m.email}`;
    let dst = (await pool.query(`SELECT id FROM call_lists WHERE lower(owner) = lower($1) AND (group_id = $2 OR name = $3) AND name = $3 ORDER BY id LIMIT 1`, [m.email, groupId, listName])).rows[0];
    if (!dst) {
      dst = (await pool.query(`INSERT INTO call_lists (name, owner, note, created_by, group_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [listName.slice(0, 120), m.email, "グループから配ったリスト", by, groupId])).rows[0];
    } else await pool.query(`UPDATE call_lists SET hidden = false WHERE id = $1`, [dst.id]).catch(() => {});
    const r = await pool.query(`UPDATE call_targets SET list_id = $1, assigned_to = NULL WHERE id IN (
        SELECT t.id FROM call_targets t LEFT JOIN LATERAL (SELECT max(at) AS last FROM call_logs l WHERE l.target_id = t.id) lg ON true
         WHERE t.list_id = ANY($2::int[]) AND ${_distWhere(filters)} ORDER BY lg.last NULLS FIRST, t.id LIMIT $3)`, [dst.id, ids, n]);
    out.push({ email: m.email, listId: dst.id, listName, moved: r.rowCount });
  }
  return { results: out };
}

// リサイクルで温度C（リサイクルC）になったリードを、コールドのグループの「コールドリスト」へ移す（2026-11-09 田中さん）
//   ステージは「コールド」にして、リサイクルの数からは外す。担当は外す
export async function moveRecycleCToCold() {
  if (!pool) return { moved: 0 };
  let g = (await pool.query(`SELECT id FROM call_list_groups WHERE replace(name,' ','') = 'コールド' ORDER BY id LIMIT 1`)).rows[0];
  if (!g) g = (await pool.query(`INSERT INTO call_list_groups (name) VALUES ('コールド') RETURNING id`)).rows[0];
  let l = (await pool.query(`SELECT id FROM call_lists WHERE name = 'コールドリスト' AND group_id = $1 ORDER BY id LIMIT 1`, [g.id])).rows[0];
  if (!l) l = (await pool.query(`INSERT INTO call_lists (name, owner, note, created_by, group_id) VALUES ('コールドリスト', NULL, 'リサイクルで温度Cになったリード（自動）', 'kincall', $1) RETURNING id`, [g.id])).rows[0];
  const r = await pool.query(`UPDATE call_targets SET list_id = $1, stage = 'コールド', assigned_to = NULL
      WHERE COALESCE(stage,'') ILIKE '%リサイクル%' AND upper(COALESCE(temperature,'')) = 'C' AND list_id IS DISTINCT FROM $1 AND judged_at IS NULL`, [l.id]);
  // 「当分架電しない」（次にかける日が150日より先）もコールドへ（2026-11-09 田中さん）。ジャッジ・営業フォローは除く
  const r2 = await pool.query(`UPDATE call_targets t SET list_id = $1, stage = 'コールド', assigned_to = NULL
      WHERE t.next_call_at > now() + interval '150 days' AND t.list_id IS DISTINCT FROM $1 AND NOT (${NURTURE_WHERE}) AND t.judged_at IS NULL`, [l.id]);
  return { moved: r.rowCount + r2.rowCount, recycleC: r.rowCount, hold: r2.rowCount, listId: l.id, groupId: g.id };
}

// メンバーごとの決まったリスト（新卒・フロッグ・MO失注・MOユーザー・MO解約・LINE・過去失注・その他）を、ほかのリストと同じ本物のリストとして作っておく（2026-11-09 田中さん）
//   slots: [{ slot, groupId, groupIds }]。そのメンバーが groupIds のどれかのリスト（非表示も含む）を持っていれば作らない。名前は「枠の名前 - メンバー名」
export async function ensureMemberSlotLists(members = [], slots = [], by = "") {
  if (!pool) return { made: 0 };
  let made = 0;
  for (const m of members) {
    const em = String(m.email || "").toLowerCase(); if (!em) continue;
    const { rows } = await pool.query(`SELECT group_id, name FROM call_lists WHERE lower(owner) = $1`, [em]);
    const have = new Set(rows.filter((r) => r.group_id != null).map((r) => String(r.group_id)));
    const names = new Set(rows.map((r) => String(r.name || "").normalize("NFKC").replace(/[\s　]/g, "")));
    for (const s of slots) {
      if (!s.groupId) continue;
      const nm = `${s.slot} - ${m.name || em.split("@")[0]}`;
      // byName の枠（過去失注リスト・その他リスト）は、同じ名前のリストが無ければ作る（グループのほかのリストを持っていても）（2026-11-09 田中さん）
      if (s.byName ? names.has(nm.normalize("NFKC").replace(/[\s　]/g, "")) : (s.groupIds || [s.groupId]).some((g) => have.has(String(g)))) continue;
      await pool.query(`INSERT INTO call_lists (name, owner, note, created_by, group_id) VALUES ($1,$2,$3,$4,$5)`, [nm.slice(0, 120), em, "メンバーの決まったリスト（自動）", by, s.groupId]);
      have.add(String(s.groupId)); names.add(nm.normalize("NFKC").replace(/[\s　]/g, "")); made++;
    }
  }
  return { made };
}

// 選んだリストをまとめて削除（中にリードが1件でもあるリストは消さずに残す）（2026-11-09）
export async function bulkDeleteEmptyLists(ids = []) {
  const deleted = [], kept = [];
  if (!pool) return { deleted, kept };
  for (const id of ids.map((x) => parseInt(x, 10)).filter(Boolean)) {
    const { rows } = await pool.query(`SELECT l.name, (SELECT count(*)::int FROM call_targets t WHERE t.list_id = l.id) AS n FROM call_lists l WHERE l.id = $1`, [id]);
    const r = rows[0]; if (!r) continue;
    if (r.n > 0) { kept.push({ id, name: r.name, n: r.n }); continue; }
    await pool.query(`DELETE FROM call_lists WHERE id = $1`, [id]); deleted.push({ id, name: r.name });
  }
  return { deleted, kept };
}

// リストのグループ名（MOユーザーリスト などを見分けるため）（2026-11-09）
export async function listGroupNameOf(listId) {
  if (!pool || !listId) return "";
  const { rows } = await pool.query(`SELECT l.name AS list_name, g.name AS group_name FROM call_lists l LEFT JOIN call_list_groups g ON g.id = l.group_id WHERE l.id = $1`, [parseInt(listId, 10)]).catch(() => ({ rows: [] }));
  return rows[0] ? { list: rows[0].list_name || "", group: rows[0].group_name || "" } : { list: "", group: "" };
}

// MOユーザー・MO解約リストで、ある日（日本時間）にアポ獲得を記録したもの（スプレッドシートへのさかのぼり用）（2026-11-09）
export async function moApoLogsOn(ymd) {
  if (!pool) return [];
  const { rows } = await pool.query(`
    SELECT lg.at, lg.caller, lg.memo, lg.result, t.id AS target_id, t.list_id, t.company, t.person, t.phone, t.email, t.extra,
           l.name AS list_name, g.name AS group_name,
           (SELECT COALESCE(s.start_time_manual, s.start_time) FROM smart_links s
             WHERE replace(replace(s.label,' ',''),'株式会社','') ILIKE '%' || replace(replace(t.company,' ',''),'株式会社','') || '%' AND COALESCE(s.start_time_manual, s.start_time) IS NOT NULL
             ORDER BY s.created_at DESC LIMIT 1) AS apo_start,
           (SELECT s.current_owner FROM smart_links s
             WHERE replace(replace(s.label,' ',''),'株式会社','') ILIKE '%' || replace(replace(t.company,' ',''),'株式会社','') || '%'
             ORDER BY s.created_at DESC LIMIT 1) AS apo_owner
      FROM call_logs lg JOIN call_targets t ON t.id = lg.target_id
      LEFT JOIN call_lists l ON l.id = t.list_id LEFT JOIN call_list_groups g ON g.id = l.group_id
     WHERE lg.result ILIKE '%アポ獲得%'
       AND (lg.at AT TIME ZONE 'Asia/Tokyo')::date = $1::date
       AND (COALESCE(g.name,'') ~* '[MＭ][OＯ][ 　]*(ユーザー|解約)' OR COALESCE(l.name,'') ~* '[MＭ][OＯ][ 　]*(ユーザー|解約)')
     ORDER BY lg.at`, [ymd]);
  return rows;
}

// 会社名から、アポ一覧のいちばん新しい予定の担当（割り振られた人のメール）（2026-11-09）
export async function apoOwnerByCompany(company) {
  if (!pool) return "";
  const c = String(company || "").replace(/株式会社|\s|　/g, ""); if (c.length < 2) return "";
  const { rows } = await pool.query(`SELECT current_owner FROM smart_links WHERE replace(replace(replace(label,' ',''),'　',''),'株式会社','') ILIKE '%' || $1 || '%' AND COALESCE(current_owner,'') <> '' ORDER BY created_at DESC LIMIT 1`, [c]).catch(() => ({ rows: [] }));
  return rows[0] ? String(rows[0].current_owner || "").toLowerCase() : "";
}

// ===== DOC（アチコチバース）1ヶ月ごとの自動更新（2026-11-09 幸地美穂さんの要件・田中さん）=====
//   kinxs_accounts に：プラン区分・サーカスの申込番号・契約開始月・自動更新のステータス・解約（申請日・希望月・解約月・申請者・連絡先）・月ごとの SF 計上／入金
let _arReady = false;
async function ensureAutoRenew() {
  if (_arReady || !pool) return;
  for (const c of ["ar_plan TEXT", "ar_no TEXT", "ar_start TEXT", "ar_status TEXT", "ar_cancel_applied DATE", "ar_cancel_wish TEXT", "ar_cancel_month TEXT", "ar_applicant TEXT", "ar_contact TEXT", "ar_months JSONB", "ar_note TEXT", "ar_url TEXT"])
    await pool.query(`ALTER TABLE kinxs_accounts ADD COLUMN IF NOT EXISTS ${c}`).catch(() => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_ar_recon (ym TEXT PRIMARY KEY, invoices INT, bv INT, note TEXT, updated_by TEXT, updated_at TIMESTAMPTZ DEFAULT now())`).catch(() => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_ar_exports (id SERIAL PRIMARY KEY, ym TEXT, version INT, by_user TEXT, at TIMESTAMPTZ DEFAULT now(), counts JSONB)`).catch(() => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_ar_history (id SERIAL PRIMARY KEY, account_id TEXT, by_user TEXT, at TIMESTAMPTZ DEFAULT now(), change JSONB)`).catch(() => {});
  _arReady = true;
}
// SF の商品から見たプラン区分：いちばん新しいアチコチバースの商品名で決める（受注したばかりで、納品一覧のシートにまだ無い会社のため）（2026-12-24 田中さん）
export function arPlanFromProducts(products) {
  const n = (p) => String((p && typeof p === "object" ? p.name : p) || "").normalize("NFKC"), d = (p) => String((p && p.booked) || "");
  const p = (Array.isArray(products) ? products : []).filter((x) => /アチコチバース/.test(n(x))).sort((a, b) => d(b).localeCompare(d(a)))[0];
  return { plan: !p ? "" : /自動更新/.test(n(p)) ? "自動更新" : /年間/.test(n(p)) ? "年間" : "", product: p ? n(p) : "", booked: p ? d(p) : "" };
}
//   SF に「自動更新」の受注があるのに、プラン区分がまだ入っていない会社も並べる（契約開始月は空なので「開始待ち」になり、請求には入らない）。
//   ar_plan には書かずに読むたびに決めるので、SF の商品が直されればそれに合う。シートに載るか「直す」で保存すると、ふつうの行になる（2026-12-24 田中さん「自動って出たけど、ここに表示されなきゃ」）
export async function arList() {
  if (!pool) return []; await ensureAutoRenew();
  await ensureArSync();
  const { rows } = await pool.query(`SELECT account_id AS id, name, ar_plan, ar_no, ar_start, ar_end, ar_product, ar_status, ar_cancel_applied, ar_cancel_wish, ar_cancel_month, ar_applicant, ar_contact, ar_months, ar_note, cs_name, ar_cs, ar_url, info->>'vr_url' AS info_vr, info->>'prod_url' AS info_prod, products
    FROM kinxs_accounts WHERE COALESCE(ar_plan,'') <> '' OR (products::text LIKE '%自動更新%' AND NOT COALESCE(archived,false) AND COALESCE(merged_into,'') = '') ORDER BY ar_start NULLS LAST, name`);
  return rows.map(({ products, ...r }) => {
    if (r.ar_plan) return r;
    const s = arPlanFromProducts(products); if (s.plan !== "自動更新") return null;
    return { ...r, ar_plan: s.plan, ar_product: r.ar_product || s.product, ar_booked: s.booked.slice(0, 7), ar_from_sf: true };
  }).filter(Boolean);
}
export async function arUpdate(id, patch = {}, by = "") {
  if (!pool) return null; await ensureAutoRenew();
  const map = { plan: "ar_plan", no: "ar_no", start: "ar_start", status: "ar_status", cancelApplied: "ar_cancel_applied", cancelWish: "ar_cancel_wish", cancelMonth: "ar_cancel_month", applicant: "ar_applicant", contact: "ar_contact", note: "ar_note", url: "ar_url" };
  const sets = [], vals = [String(id)];
  for (const [k, col] of Object.entries(map)) if (patch[k] !== undefined) { vals.push(patch[k] === "" ? null : patch[k]); sets.push(`${col} = $${vals.length}`); }
  if (patch.months && typeof patch.months === "object") { vals.push(JSON.stringify(patch.months)); sets.push(`ar_months = COALESCE(ar_months, '{}'::jsonb) || $${vals.length}::jsonb`); }
  if (!sets.length) return null;
  const { rows } = await pool.query(`UPDATE kinxs_accounts SET ${sets.join(", ")} WHERE account_id = $1 RETURNING account_id AS id`, vals);
  await pool.query(`INSERT INTO kinxs_ar_history (account_id, by_user, change) VALUES ($1,$2,$3::jsonb)`, [String(id), by, JSON.stringify(patch)]).catch(() => {});
  return rows[0] || null;
}
export async function arFindByNo(no) {
  if (!pool) return null; await ensureAutoRenew();
  const n = String(no || "").replace(/[\s　]/g, ""); if (!n) return null;
  // 同じ番号が本物とテスト用の両方にあれば、本物を先に（2026-11-10）
  const { rows } = await pool.query(`SELECT account_id AS id, name FROM kinxs_accounts WHERE replace(COALESCE(ar_no,''),' ','') = $1 ORDER BY (COALESCE(source,'') = 'test') LIMIT 1`, [n]);
  return rows[0] || null;
}
export async function arRecon(ym) { if (!pool) return null; await ensureAutoRenew(); return (await pool.query(`SELECT * FROM kinxs_ar_recon WHERE ym = $1`, [ym])).rows[0] || null; }
export async function arReconSet(ym, { invoices, bv, note } = {}, by = "") {
  if (!pool) return; await ensureAutoRenew();
  await pool.query(`INSERT INTO kinxs_ar_recon (ym, invoices, bv, note, updated_by, updated_at) VALUES ($1,$2,$3,$4,$5,now())
    ON CONFLICT (ym) DO UPDATE SET invoices = COALESCE($2, kinxs_ar_recon.invoices), bv = COALESCE($3, kinxs_ar_recon.bv), note = COALESCE($4, kinxs_ar_recon.note), updated_by = $5, updated_at = now()`,
    [ym, invoices == null || invoices === "" ? null : Number(invoices), bv == null || bv === "" ? null : Number(bv), note == null ? null : String(note), by]);
}
export async function arExportLog(ym, by, counts) {
  if (!pool) return 1; await ensureAutoRenew();
  const v = ((await pool.query(`SELECT COALESCE(max(version),0)::int AS v FROM kinxs_ar_exports WHERE ym = $1`, [ym])).rows[0].v || 0) + 1;
  await pool.query(`INSERT INTO kinxs_ar_exports (ym, version, by_user, counts) VALUES ($1,$2,$3,$4::jsonb)`, [ym, v, by, JSON.stringify(counts || {})]);
  return v;
}
export async function arExports(ym) { if (!pool) return []; await ensureAutoRenew(); return (await pool.query(`SELECT ym, version, by_user, at, counts FROM kinxs_ar_exports WHERE ($1 = '' OR ym = $1) ORDER BY at DESC LIMIT 30`, [ym || ""])).rows; }
export async function arHistory(id) { if (!pool) return []; await ensureAutoRenew(); return (await pool.query(`SELECT by_user, at, change FROM kinxs_ar_history WHERE account_id = $1 ORDER BY at DESC LIMIT 50`, [String(id)])).rows; }

// 解約フォームの回答の受け箱（取り込んだもの・要確認・無視）（2026-11-10）
// 列を足し終わる前に読み書きしないよう、準備は1つの約束（Promise）にまとめて、みんなでそれを待つ
let _arInboxP = null;
function ensureArInbox() { if (!pool) return Promise.resolve(); if (!_arInboxP) _arInboxP = _ensureArInbox(); return _arInboxP; }
async function _ensureArInbox() {
  await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_ar_inbox (id SERIAL PRIMARY KEY, row_key TEXT UNIQUE, at TIMESTAMPTZ, company TEXT, applicant TEXT, email TEXT, no TEXT, wish TEXT,
    raw JSONB, matched_id TEXT, state TEXT, replied BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now())`).catch(() => {});
  // 解約フォーム連携の改修（2026-11-16 改修指示書）：空間URL・紐付けの状態と候補・CSの確認・メモ・自動返信の結果・停止月の判定・紐付けの変更履歴
  //   confirmed は既定値を付けない：前からある回答は NULL（＝前の流れで対応済みとして扱う）、新しく入る回答だけ false（未確認）にするため
  for (const c of ["url TEXT", "link_state TEXT", "candidates JSONB", "confirmed BOOLEAN", "confirmed_by TEXT", "confirmed_at TIMESTAMPTZ", "memo TEXT",
    "reply_at TIMESTAMPTZ", "reply_error TEXT", "stop_month TEXT", "earliest TEXT", "overdue BOOLEAN", "link_log JSONB"])
    await pool.query(`ALTER TABLE kinxs_ar_inbox ADD COLUMN IF NOT EXISTS ${c}`).catch(() => {});
}
export async function arInboxHas(key) { if (!pool) return true; await ensureArInbox(); return !!(await pool.query(`SELECT 1 FROM kinxs_ar_inbox WHERE row_key = $1`, [key])).rows[0]; }
export async function arInboxAdd(r) {
  if (!pool) return null; await ensureArInbox();
  const { rows } = await pool.query(`INSERT INTO kinxs_ar_inbox (row_key, at, company, applicant, email, no, wish, raw, matched_id, state, replied,
      url, link_state, candidates, confirmed, reply_at, reply_error, stop_month, earliest, overdue) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17,$18,$19,$20)
    ON CONFLICT (row_key) DO NOTHING RETURNING id`, [r.key, r.at || null, r.company || "", r.applicant || "", r.email || "", r.no || "", r.wish || "", JSON.stringify(r.raw || {}), r.matched || null, r.state || "要確認", !!r.replied,
      r.url || null, r.linkState || null, JSON.stringify(r.candidates || []), r.confirmed === undefined ? false : r.confirmed, r.replyAt || null, r.replyError || null, r.stopMonth || null, r.earliest || null, !!r.overdue]);
  return rows[0] || null;
}
export async function arInboxList(state = "") { if (!pool) return []; await ensureArInbox(); return (await pool.query(`SELECT * FROM kinxs_ar_inbox WHERE ($1 = '' OR state = $1) ORDER BY at DESC NULLS LAST, id DESC LIMIT 300`, [state])).rows; }
export async function arInboxGet(id) { if (!pool) return null; await ensureArInbox(); return (await pool.query(`SELECT * FROM kinxs_ar_inbox WHERE id = $1`, [parseInt(id, 10)])).rows[0] || null; }
export async function arInboxSet(id, patch = {}) {
  if (!pool) return; await ensureArInbox();
  const sets = [], vals = [parseInt(id, 10)];
  for (const k of ["matched_id", "state", "replied", "link_state", "confirmed", "confirmed_by", "confirmed_at", "memo", "reply_at", "reply_error", "stop_month", "earliest", "overdue"]) if (patch[k] !== undefined) { vals.push(patch[k]); sets.push(`${k} = $${vals.length}`); }
  if (patch.candidates !== undefined) { vals.push(JSON.stringify(patch.candidates || [])); sets.push(`candidates = $${vals.length}::jsonb`); }
  // 紐付けの変更は、だれが・いつ・どこからどこへ を1件ずつ足していく（消さない）
  if (patch.logEntry) { vals.push(JSON.stringify([patch.logEntry])); sets.push(`link_log = COALESCE(link_log, '[]'::jsonb) || $${vals.length}::jsonb`); }
  if (sets.length) await pool.query(`UPDATE kinxs_ar_inbox SET ${sets.join(", ")} WHERE id = $1`, vals);
}
// 未確認の解約申請の数（サイドメニューのバッジ用。軽く数えるだけ）
export async function arInboxUnconfirmed() {
  if (!pool) return 0; await ensureArInbox();
  return (await pool.query(`SELECT count(*)::int AS n FROM kinxs_ar_inbox WHERE confirmed = false AND COALESCE(state,'') <> '無視'`)).rows[0].n || 0;
}

// リスト名から、リストの種類のグループへ自動で入れる（グループが無いか、種類の木に無いグループのリストだけ。木のグループに入れたものは動かさない）（2026-11-10）
//   rules: [{ re: 'LINE', gid }]（re は PostgreSQL の正規表現・大文字小文字を区別しない）、treeIds: 木のグループの id
export async function autoGroupListsByName(rules = [], treeIds = []) {
  if (!pool || !rules.length) return [];
  const out = [];
  for (const r of rules) {
    if (!r.gid) continue;
    const q = await pool.query(`UPDATE call_lists SET group_id = $1
      WHERE (group_id IS NULL OR NOT (group_id = ANY($2::int[]))) AND name ~* $3 ${r.not ? "AND NOT (name ~* $4)" : ""} RETURNING name`,
      r.not ? [r.gid, treeIds, r.re, r.not] : [r.gid, treeIds, r.re]);
    if (q.rowCount) out.push({ group: r.name, n: q.rowCount, names: q.rows.slice(0, 5).map((x) => x.name) });
  }
  return out;
}

// 納品一覧シートとの同期（契約開始月・終了月・プラン区分）（2026-11-10 幸地さん）
let _arSyncReady = false;
async function ensureArSync() {
  if (!pool || _arSyncReady) return; _arSyncReady = true;   // 列を足すのは1回だけ（毎回 ALTER すると表を長く止めてしまう）
  await pool.query(`ALTER TABLE kinxs_accounts ADD COLUMN IF NOT EXISTS ar_end TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE kinxs_accounts ADD COLUMN IF NOT EXISTS ar_product TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE kinxs_accounts ADD COLUMN IF NOT EXISTS ar_cs TEXT`).catch(() => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_ar_sync (id SERIAL PRIMARY KEY, at TIMESTAMPTZ DEFAULT now(), by_user TEXT, rows INT, matched INT, changed INT, unmatched JSONB, unknown JSONB, error TEXT)`).catch(() => {});
}
export async function arSyncAccounts() {
  if (!pool) return []; await ensureArSync();
  return (await pool.query(`SELECT account_id AS id, name, name_override, former_names, ar_plan, ar_start, ar_end, ar_product, ar_cs, renew_month, cs_name, COALESCE(archived,false) AS archived, merged_into FROM kinxs_accounts`)).rows;
}
// 納品一覧のCS担当（企業ごと）。同期のたびに上書き（2026-11-10 幸地さん：自動返信はこのCS担当へ）
export async function arSyncSetCs(id, cs) {
  if (!pool) return false; await ensureArSync();
  const { rowCount } = await pool.query(`UPDATE kinxs_accounts SET ar_cs = $2 WHERE account_id = $1 AND COALESCE(ar_cs,'') IS DISTINCT FROM COALESCE($2,'')`, [String(id), cs || null]);
  return rowCount > 0;
}
export async function arSyncApply(id, { start, end, product, plan }) {
  if (!pool) return false; await ensureArSync();
  const { rowCount } = await pool.query(`UPDATE kinxs_accounts SET ar_start = $2, ar_end = $3, ar_product = $4, ar_plan = $5
     WHERE account_id = $1 AND (COALESCE(ar_start,'') IS DISTINCT FROM COALESCE($2,'') OR COALESCE(ar_end,'') IS DISTINCT FROM COALESCE($3,'') OR COALESCE(ar_product,'') IS DISTINCT FROM COALESCE($4,'') OR COALESCE(ar_plan,'') IS DISTINCT FROM COALESCE($5,''))`,
    [String(id), start || null, end || null, product || null, plan || null]);
  return rowCount > 0;
}
export async function arSyncLog(r) { if (!pool) return; await ensureArSync(); await pool.query(`INSERT INTO kinxs_ar_sync (by_user, rows, matched, changed, unmatched, unknown, error) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7)`, [r.by || "", r.rows || 0, r.matched || 0, r.changed || 0, JSON.stringify(r.unmatched || []), JSON.stringify(r.unknown || []), r.error || null]); }
export async function arSyncLast() { if (!pool) return null; await ensureArSync(); return (await pool.query(`SELECT * FROM kinxs_ar_sync ORDER BY at DESC LIMIT 1`)).rows[0] || null; }

// kinXs：メールの一斉配信・返信の送信の記録（2026-11-10 田中さん）
let _kxMailReady = false;
async function ensureKxMail() {
  if (!pool || _kxMailReady) return; _kxMailReady = true;
  await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_mail_log (id SERIAL PRIMARY KEY, at TIMESTAMPTZ DEFAULT now(), by_user TEXT, account_id TEXT, company TEXT, to_addr TEXT, cc TEXT, subject TEXT, body TEXT, thread_id TEXT, mode TEXT, ok BOOLEAN, error TEXT, batch TEXT)`).catch(() => {});
}
export async function kxMailLog(e) {
  if (!pool) return; await ensureKxMail();
  await pool.query(`INSERT INTO kinxs_mail_log (by_user, account_id, company, to_addr, cc, subject, body, thread_id, mode, ok, error, batch) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [e.by || "", e.accountId || "", e.company || "", e.to || "", e.cc || "", e.subject || "", e.body || "", e.threadId || "", e.mode || "", !!e.ok, e.error || "", e.batch || ""]).catch(() => {});
}
export async function kxMailLogList(limit = 100) {
  if (!pool) return []; await ensureKxMail();
  return (await pool.query(`SELECT id, at, by_user, account_id, company, to_addr, subject, mode, ok, error, batch FROM kinxs_mail_log ORDER BY at DESC LIMIT $1`, [limit])).rows;
}

// kinXs：企業ごとのファイル（検収書のPDFなど）（2026-11-10 田中さん）
let _kxFilesReady = false;
async function ensureKxFiles() {
  if (!pool || _kxFilesReady) return; _kxFilesReady = true;
  await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_files (id SERIAL PRIMARY KEY, account_id TEXT, kind TEXT, name TEXT, mime TEXT, size INT, data BYTEA, by_user TEXT, at TIMESTAMPTZ DEFAULT now(), circus_no TEXT, chat_at TIMESTAMPTZ, chat_error TEXT)`).catch(() => {});
  await pool.query(`CREATE INDEX IF NOT EXISTS kinxs_files_acc ON kinxs_files (account_id)`).catch(() => {});
  await pool.query(`ALTER TABLE kinxs_files ADD COLUMN IF NOT EXISTS drive_link TEXT`).catch(() => {});
}
export async function kxFileAdd(f) {
  if (!pool) return null; await ensureKxFiles();
  return (await pool.query(`INSERT INTO kinxs_files (account_id, kind, name, mime, size, data, by_user, circus_no) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, account_id, kind, name, mime, size, by_user, at, circus_no`,
    [String(f.accountId), f.kind || "検収書", f.name || "file.pdf", f.mime || "application/pdf", f.data.length, f.data, f.by || "", f.circusNo || ""])).rows[0];
}
export async function kxFileList(accountId) {
  if (!pool) return []; await ensureKxFiles();
  return (await pool.query(`SELECT id, account_id, kind, name, mime, size, by_user, at, circus_no, chat_at, chat_error, drive_link FROM kinxs_files WHERE account_id = $1 ORDER BY at DESC`, [String(accountId)])).rows;
}
export async function kxFileGet(id) {
  if (!pool) return null; await ensureKxFiles();
  return (await pool.query(`SELECT * FROM kinxs_files WHERE id = $1`, [Number(id) || 0])).rows[0] || null;
}
export async function kxFileDelete(id) { if (!pool) return; await ensureKxFiles(); await pool.query(`DELETE FROM kinxs_files WHERE id = $1`, [Number(id) || 0]); }
export async function kxFileChat(id, { at, error }) { if (!pool) return; await ensureKxFiles(); await pool.query(`UPDATE kinxs_files SET chat_at = $2, chat_error = $3 WHERE id = $1`, [Number(id) || 0, at || null, error || null]); }
export async function kxFileDrive(id, link) { if (!pool) return; await ensureKxFiles(); await pool.query(`UPDATE kinxs_files SET drive_link = $2 WHERE id = $1`, [Number(id) || 0, link || null]); }

// アポのカードを消す（一覧から外し、集計からも外す）。カレンダーのスキャンで同じ予定を拾っても、消したまま（2026-11-10 田中さん）
let _apoDelReady = false;
async function ensureApoDel() { if (!pool || _apoDelReady) return; _apoDelReady = true; await pool.query(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`).catch(() => {}); await pool.query(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS deleted_by TEXT`).catch(() => {}); await pool.query(`ALTER TABLE smart_links ADD COLUMN IF NOT EXISTS excluded_reason TEXT`).catch(() => {}); }
export async function setApoDeleted(slug, on, by = "") {
  if (!pool || !slug) return null; await ensureApoDel();
  const { rows } = await pool.query(on
    ? `UPDATE smart_links SET deleted_at = now(), deleted_by = $2, excluded = true, excluded_reason = '削除' WHERE slug = $1 RETURNING slug, label`
    : `UPDATE smart_links SET deleted_at = NULL, deleted_by = NULL, excluded = false, excluded_reason = '' WHERE slug = $1 RETURNING slug, label`, on ? [slug, by] : [slug]);
  return rows[0] || null;
}
export async function listApoDeletedSlugs() {
  if (!pool) return new Set(); await ensureApoDel();
  try { return new Set((await pool.query(`SELECT slug FROM smart_links WHERE deleted_at IS NOT NULL`)).rows.map((r) => r.slug)); } catch { return new Set(); }
}

// kinXs：テスト用の会社（source='test'、id は test-…）。ふだんの一覧・集計には出さず、テストを表示しているときだけ出す（2026-11-10 田中さん）
export async function kinxsAddTest(name, by, csName = "", opts = {}) {
  if (!pool) return null;
  const id = `test-${Date.now()}`;
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  // opts.from：本物の会社のコピーのとき（商品・企業情報（先方の担当者など）・受注日も写す）（2026-11-10 田中さん）
  const f = opts.from || null;
  const prods = f && Array.isArray(f.products) && f.products.length ? f.products : [{ name: "アチコチバース（月額利用料／自動更新）", opp: null, booked: today, stage: "テスト" }];
  const { rows } = await pool.query(
    `INSERT INTO kinxs_accounts (account_id, name, products, booked_on, cs_name, source, rank, rank_by, rank_at, memo, info, renew_month)
     VALUES ($1,$2,$3::jsonb,$4,$5,'test','Z',$6,now(),$7,$8::jsonb,$9) RETURNING *`,
    [id, name, JSON.stringify(prods), (f && f.booked_on) || today, csName || null, by, f ? `テスト用のコピー（元：${f.name || ""}）` : "テスト用の会社", JSON.stringify((f && f.info) || {}), (f && f.renew_month) || null]);
  await pool.query(`INSERT INTO kinxs_history (account_id, kind, from_v, to_v, by_user, auto) VALUES ($1,'add','','テスト用に追加',$2,false)`, [id, by]).catch(() => {});
  return rows[0];
}
export async function kinxsDeleteTest(accountId) {
  if (!pool || !String(accountId).startsWith("test-")) return 0;
  for (const t of ["kinxs_history", "kinxs_ar_history", "kinxs_files"]) await pool.query(`DELETE FROM ${t} WHERE account_id = $1`, [accountId]).catch(() => {});
  return (await pool.query(`DELETE FROM kinxs_accounts WHERE account_id = $1 AND source = 'test'`, [accountId])).rowCount || 0;
}
// テスト用の会社の名前を、申込番号で変える（前の名前は残さない）
export async function kinxsTestRenameByNo(no, name) {
  if (!pool) return 0;
  return (await pool.query(`UPDATE kinxs_accounts SET name = $2, name_override = NULL, former_names = '[]'::jsonb WHERE source = 'test' AND ar_no = $1`, [no, name])).rowCount || 0;
}

// DOC自動更新：その企業に当てはまった解約フォームの回答（申請内容を見る）（2026-11-10 幸地さん）
export async function arInboxForAccount(accId) {
  if (!pool) return []; await ensureArInbox();
  return (await pool.query(`SELECT * FROM kinxs_ar_inbox WHERE matched_id = $1 ORDER BY at DESC NULLS LAST, id DESC LIMIT 20`, [String(accId)])).rows;
}
// テスト用の会社の一覧（申込番号・CS担当を振り直すため）
export async function kinxsTestRows() {
  if (!pool) return []; await ensureAutoRenew();
  return (await pool.query(`SELECT account_id, name, ar_no, ar_start FROM kinxs_accounts WHERE source = 'test' ORDER BY account_id`)).rows;
}
export async function kinxsTestSet(id, { no, cs }) {
  if (!pool) return; await ensureAutoRenew();
  await pool.query(`UPDATE kinxs_accounts SET ar_no = COALESCE($2, ar_no), cs_name = COALESCE($3, cs_name) WHERE account_id = $1 AND source = 'test'`, [String(id), no || null, cs || null]);
}
// 申込番号が本物の会社（テスト用でない）にもあるか
export async function arNoUsedByReal(no) {
  if (!pool) return false; await ensureAutoRenew();
  return (await pool.query(`SELECT 1 FROM kinxs_accounts WHERE replace(COALESCE(ar_no,''),' ','') = $1 AND COALESCE(source,'') <> 'test' LIMIT 1`, [String(no)])).rowCount > 0;
}

// 解約月の意味を「最後に使う月」→「解約になる月（この月から使わない）」に変えたので、今ある値を1か月うしろにずらす（1回だけ）（2026-11-10 幸地さん）
export async function arShiftCancelMonthsOnce() {
  if (!pool) return 0; await ensureAutoRenew();
  const r = await pool.query(`UPDATE kinxs_accounts SET ar_cancel_month = to_char((ar_cancel_month || '-01')::date + interval '1 month', 'YYYY-MM') WHERE ar_cancel_month ~ '^[0-9]{4}-[0-9]{2}$'`);
  return r.rowCount || 0;
}

// kinXs：会社ごとのタスク（だれが足したものでも）（2026-11-11 田中さん：企業の詳細の「タスク」タブ）
export async function kxTaskListByAccount(accountId) {
  if (!pool) return [];
  await kxTaskInit();
  return (await pool.query(`SELECT * FROM kinxs_tasks WHERE account_id = $1 AND NOT COALESCE(deleted,false) AND (status <> '完了' OR done_at > now() - interval '14 days') ORDER BY (status = '完了'), due NULLS LAST, created_at DESC LIMIT 200`, [String(accountId)])).rows;
}
export async function kxTaskUpdateAny(id, patch) {
  if (!pool) return null;
  await kxTaskInit();
  const sets = [], vals = [Number(id)];
  for (const k of ["title", "due", "status", "note", "deleted", "owner"]) if (k in patch) { vals.push(k === "owner" ? String(patch[k] || "").toLowerCase() : patch[k]); sets.push(`${k}=$${vals.length}`); }
  if ("status" in patch) sets.push(patch.status === "完了" ? "done_at=now()" : "done_at=NULL");
  if (!sets.length) return null;
  return (await pool.query(`UPDATE kinxs_tasks SET ${sets.join(", ")}, updated_at=now() WHERE id=$1 RETURNING *`, vals)).rows[0] || null;
}

// 新卒リストか（名前が「新卒リスト」で始まる）（2026-11-11：新卒リストではリサイクルも日をおいてかける）
export async function isShinsotsuList(listId) {
  if (!pool || !listId) return false;
  try { const { rows } = await pool.query(`SELECT name FROM call_lists WHERE id=$1`, [listId]); return !!rows[0] && /^\s*新卒リスト/.test(String(rows[0].name || "")); }
  catch { return false; }
}

// 文字起こしが空のまま残っている最近の商談（Deepgram のキー切れなどで作れなかったもの）（2026-11-11）
let _retrReady = false;
export async function listEmptyTranscriptMeetings(days = 3, limit = 5) {
  if (!pool) return [];
  if (!_retrReady) { _retrReady = true; await pool.query(`ALTER TABLE meetings ADD COLUMN IF NOT EXISTS retrans_try INT DEFAULT 0`).catch(() => {}); }
  try {
    return (await pool.query(`SELECT bot_id, title, rep_name, owner, created_at FROM meetings
      WHERE created_at > now() - ($1 || ' days')::interval AND (transcript IS NULL OR jsonb_typeof(transcript) <> 'array' OR jsonb_array_length(transcript) = 0)
        AND COALESCE(retrans_try, 0) < 2 AND bot_id NOT LIKE 'upload_%' AND bot_id NOT LIKE 'manual_%'
      ORDER BY created_at DESC LIMIT $2`, [String(days), limit])).rows;
  } catch { return []; }
}
export async function bumpRetransTry(botId) { if (!pool) return; await pool.query(`UPDATE meetings SET retrans_try = COALESCE(retrans_try,0) + 1 WHERE bot_id = $1`, [botId]).catch(() => {}); }

// 「録音から取り込む」で入ってしまった、中身の無い「議事録」（会議に入れなかったボット）を消す（2026-11-11）
export async function listEmptyImportedMeetings(hours = 48) {
  if (!pool) return [];
  try {
    return (await pool.query(`SELECT bot_id FROM meetings WHERE imported_at > now() - ($1 || ' hours')::interval
      AND COALESCE(title,'') IN ('議事録','')
      AND (transcript IS NULL OR jsonb_typeof(transcript) <> 'array' OR jsonb_array_length(transcript) = 0)
      AND summary IS NULL`, [String(hours)])).rows.map((r) => r.bot_id);
  } catch (e) { console.warn("[db] listEmptyImportedMeetings", e.message); return []; }
}

// 自動でタスクを作るとき、一度読んだもの（メールのメッセージ・議事録）を覚えておく（同じものを何度もAIに読ませない）（2026-11-11）
let _kxAutoReady = false;
async function ensureKxAuto() { if (!pool || _kxAutoReady) return; _kxAutoReady = true; await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_auto_seen (owner TEXT, ref TEXT, at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (owner, ref))`).catch(() => {}); }
export async function kxAutoSeen(owner, refs) {
  if (!pool || !refs.length) return new Set(); await ensureKxAuto();
  return new Set((await pool.query(`SELECT ref FROM kinxs_auto_seen WHERE owner = $1 AND ref = ANY($2::text[])`, [String(owner).toLowerCase(), refs])).rows.map((r) => r.ref));
}
export async function kxAutoMark(owner, refs) {
  if (!pool || !refs.length) return; await ensureKxAuto();
  await pool.query(`INSERT INTO kinxs_auto_seen (owner, ref) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`, [String(owner).toLowerCase(), refs]).catch(() => {});
}
export async function kxTaskKeyExists(owner, key) {
  if (!pool) return false; await kxTaskInit();
  return (await pool.query(`SELECT 1 FROM kinxs_tasks WHERE owner = $1 AND key = $2 LIMIT 1`, [String(owner).toLowerCase(), key])).rowCount > 0;
}
// 直近に要約ができた商談（議事録）
export async function listRecentSummarizedMeetings(hours = 2, limit = 60) {
  if (!pool) return [];
  try { return (await pool.query(`SELECT bot_id, title, owner, summary, created_at FROM meetings WHERE summary IS NOT NULL AND updated_at > now() - ($1 || ' hours')::interval ORDER BY updated_at DESC LIMIT $2`, [String(hours), Math.max(1, Math.min(2000, Number(limit) || 60))])).rows; }
  catch { return []; }
}

// メールワイズから拡張機能が読んできたメール（2026-11-11）
let _kxMwReady = false;
async function ensureKxMw() { if (!pool || _kxMwReady) return; _kxMwReady = true; await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_mw_mails (id TEXT PRIMARY KEY, url TEXT, space TEXT, owner TEXT, subject TEXT, body TEXT, emails JSONB, from_email TEXT, account_id TEXT, account_name TEXT, sent_by TEXT, at TIMESTAMPTZ DEFAULT now())`).catch(() => {}); }
export async function kxMwAdd(m) {
  if (!pool) return false; await ensureKxMw();
  const r = await pool.query(`INSERT INTO kinxs_mw_mails (id, url, space, owner, subject, body, emails, from_email, account_id, account_name, sent_by) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
    [m.id, m.url, m.space || "", m.owner || null, m.subject || "", m.body || "", JSON.stringify(m.emails || []), m.from || "", m.accountId || null, m.accountName || "", m.sentBy || ""]).catch(() => ({ rowCount: 0 }));
  return r.rowCount > 0;
}
export async function kxMwRecent(hours = 2, limit = 300) {
  if (!pool) return []; await ensureKxMw();
  return (await pool.query(`SELECT * FROM kinxs_mw_mails WHERE at > now() - ($1 || ' hours')::interval AND account_id IS NOT NULL ORDER BY at DESC LIMIT $2`, [String(hours), Math.max(1, Math.min(3000, Number(limit) || 300))])).rows;
}

// メールワイズの読み取り状況（設定の「拡張機能」で確かめる）（2026-11-11）
export async function kxMwStatus() {
  if (!pool) return { total: 0, day: 0, matched: 0, last: null, recent: [] }; await ensureKxMw();
  const a = (await pool.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE at > now() - interval '1 day')::int AS day, count(*) FILTER (WHERE at > now() - interval '1 day' AND account_id IS NOT NULL)::int AS matched, max(at) AS last FROM kinxs_mw_mails`)).rows[0];
  const recent = (await pool.query(`SELECT space, owner, subject, from_email, account_name, sent_by, at FROM kinxs_mw_mails ORDER BY at DESC LIMIT 12`)).rows;
  return { ...a, recent };
}
// 結びつけ直し用（2026-11-11）
export async function kxMwForRematch(days = 3) {
  if (!pool) return []; await ensureKxMw();
  return (await pool.query(`SELECT id, space, subject, body, emails, from_email, account_id, account_name FROM kinxs_mw_mails WHERE at > now() - ($1 || ' days')::interval`, [String(days)])).rows;
}
export async function kxMwSetAccount(id, accountId, accountName) { if (!pool) return; await pool.query(`UPDATE kinxs_mw_mails SET account_id=$2, account_name=$3 WHERE id=$1`, [id, accountId || null, accountName || ""]).catch(() => {}); }
export async function kxMwDelete(id) { if (!pool) return; await pool.query(`DELETE FROM kinxs_mw_mails WHERE id=$1`, [id]).catch(() => {}); }

// 全員のまだ済んでいないタスク（ホームの「全員」）（2026-11-12）
export async function kxTaskListAllOpen() {
  if (!pool) return [];
  await kxTaskInit();
  const { rows } = await pool.query(`SELECT * FROM kinxs_tasks WHERE COALESCE(status,'') <> '完了' AND COALESCE(deleted,false) = false AND COALESCE(title,'') <> '' ORDER BY due NULLS LAST, created_at DESC LIMIT 800`);
  return rows;
}

// MOCHICA：MiiTel の Outgoing Webhook で届いた会議履歴（2026-11-12）
let _mcMtInit = false;
async function ensureMcMiitel() {
  if (!pool || _mcMtInit) return; _mcMtInit = true;
  await pool.query(`CREATE TABLE IF NOT EXISTS mochica_miitel_events (
    id TEXT PRIMARY KEY, received_at TIMESTAMPTZ DEFAULT now(), kind TEXT, title TEXT, started_at TIMESTAMPTZ, host TEXT, participants TEXT,
    duration_sec INT, transcript_len INT DEFAULT 0, url TEXT, payload JSONB)`).catch(() => {});
}
// 長さ（秒）は整数で入れる（2026-11-20：新しい会議履歴一覧は 1660.97 のような小数で、INT の列に入らず黙って保存されていなかった）
export async function mcMiitelSave(ev) {
  if (!pool) return null; await ensureMcMiitel();
  const r = await pool.query(`INSERT INTO mochica_miitel_events (id, kind, title, started_at, host, participants, duration_sec, transcript_len, url, payload)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    ON CONFLICT (id) DO UPDATE SET received_at=now(), kind=COALESCE(EXCLUDED.kind, mochica_miitel_events.kind), title=COALESCE(NULLIF(EXCLUDED.title,''), mochica_miitel_events.title),
      started_at=COALESCE(EXCLUDED.started_at, mochica_miitel_events.started_at), host=COALESCE(NULLIF(EXCLUDED.host,''), mochica_miitel_events.host), participants=COALESCE(NULLIF(EXCLUDED.participants,''), mochica_miitel_events.participants),
      duration_sec=COALESCE(EXCLUDED.duration_sec, mochica_miitel_events.duration_sec), transcript_len=GREATEST(EXCLUDED.transcript_len, mochica_miitel_events.transcript_len), url=COALESCE(NULLIF(EXCLUDED.url,''), mochica_miitel_events.url),
      payload = mochica_miitel_events.payload || EXCLUDED.payload
    RETURNING id`, [ev.id, ev.kind || null, ev.title || "", ev.startedAt || null, ev.host || "", ev.participants || "", (ev.durationSec == null || isNaN(Number(ev.durationSec))) ? null : Math.round(Number(ev.durationSec)), Math.round(Number(ev.transcriptLen) || 0), ev.url || "", JSON.stringify(ev.payload || {})]).catch((e) => { console.warn("[MiiTel] 保存できませんでした", e.message); return null; });
  return r && r.rows[0] ? r.rows[0].id : null;
}
export async function mcMiitelList(limit = 100) {
  if (!pool) return []; await ensureMcMiitel();
  return (await pool.query(`SELECT id, received_at, kind, title, started_at, host, participants, duration_sec, transcript_len, url, payload->'mt_cal' AS cal, payload->'mt_rep' AS mrep, (payload ? 'mt_video') AS has_video, ((payload ? 'mt_phrases') OR COALESCE(transcript_len,0) > 0) AS has_tr FROM mochica_miitel_events ORDER BY COALESCE(started_at, received_at) DESC LIMIT $1`, [limit]).catch(() => ({ rows: [] }))).rows;
}
export async function mcMiitelGet(id) {
  if (!pool) return null; await ensureMcMiitel();
  return (await pool.query(`SELECT * FROM mochica_miitel_events WHERE id=$1`, [id]).catch(() => ({ rows: [] }))).rows[0] || null;
}

// 取り消した変更（2026-11-12zu）で kinbot の商談に入れてしまった MiiTel の会議（bot_id=miitel-…）を消す
export async function deleteMiitelMeetings() {
  if (!pool) return 0;
  try { const r = await pool.query(`DELETE FROM meetings WHERE bot_id LIKE 'miitel-%'`); return r.rowCount || 0; } catch (e) { console.warn("[db] deleteMiitelMeetings", e.message); return 0; }
}

// MOCHICA：Claude（MiiTel の MCP）から取り込んだ会議を消す（2026-11-12 田中さん「いったんこれまでのやつなくして」）
export async function mcMiitelDeleteImported() {
  if (!pool) return 0; await ensureMcMiitel();
  try { const r = await pool.query(`DELETE FROM mochica_miitel_events WHERE kind LIKE 'Claude%'`); return r.rowCount || 0; } catch (e) { console.warn("[db] mcMiitelDeleteImported", e.message); return 0; }
}

// MOCHICA：一覧から入った「題名も日時も無い」もの（会議でないものを拾っていた）を消す（2026-11-12）
export async function mcMiitelCleanJunk() {
  if (!pool) return 0; await ensureMcMiitel();
  try { const r = await pool.query(`DELETE FROM mochica_miitel_events WHERE COALESCE(title,'')='' AND started_at IS NULL AND COALESCE(transcript_len,0)=0 AND NOT (payload ? 'mt_phrases') AND NOT (payload ? 'mt_summary') AND NOT (payload ? 'mt_media')`); return r.rowCount || 0; } catch (e) { console.warn("[db] mcMiitelCleanJunk", e.message); return 0; }
}

// MOCHICA：拡張機能に「次に読む会議」を渡す（文字起こしか録画がまだのもの・60日以内・新しい順）（2026-11-12）
// 文字起こしを読みに行く期間の上限は3650日（2026-11-19 福井さん「直近だけでなく、過去参照できるすべての商談履歴を」。前の400日では古い会議を読みに行かなかった）
export async function mcMiitelTodo(limit = 10, { days = 60, novideo = false, skip = [] } = {}) {
  if (!pool) return []; await ensureMcMiitel();
  // novideo：過去の会議をまとめて読むときは、録画は後回しにして文字起こし・議事録だけ（2026-11-15）
  // 何度開いても文字起こしが取れない会議（短い・録音なし）で止まらないよう、2回まで（mt_tr_try）
  const need = novideo ? `(COALESCE(transcript_len,0)=0 AND NOT (payload ? 'mt_phrases') AND COALESCE((payload->>'mt_tr_try')::int, 0) < 2)` : `((COALESCE(transcript_len,0)=0 AND NOT (payload ? 'mt_phrases')) OR NOT (payload ? 'mt_video'))`;
  const rows = (await pool.query(`SELECT id, url, COALESCE(transcript_len,0) AS tl, (payload ? 'mt_video') AS hv FROM mochica_miitel_events
    WHERE ${need} AND COALESCE(started_at, received_at) > now() - make_interval(days => $2) AND COALESCE(title,'') <> ''
      AND COALESCE((payload->>'mt_grab_fail')::int, 0) < 3 AND NOT (id = ANY($3::text[]))
    ORDER BY COALESCE(started_at, received_at) DESC LIMIT $1`, [limit, Math.max(1, Math.min(3650, Number(days) || 60)), skip]).catch(() => ({ rows: [] }))).rows;
  if (novideo && rows.length) await pool.query(`UPDATE mochica_miitel_events SET payload = jsonb_set(COALESCE(payload,'{}'::jsonb), '{mt_tr_try}', to_jsonb(COALESCE((payload->>'mt_tr_try')::int, 0) + 1)) WHERE id = ANY($1::text[])`, [rows.map((r) => r.id)]).catch(() => {});
  return rows;
}

// kinXs：受信メール・チャットを AI で読んだ結果を、メールごとに覚えておく（2026-11-21 田中さん「同じメールは2回読まない」）。
//   キーは「だれの・どのメール（送った人と本文）」の印。30日たったものは消す（このための置き場なので、ほかのデータには触れない）
let _kxIaInit = false;
async function kxIaEnsure() { if (!pool || _kxIaInit) return; _kxIaInit = true; await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_inbox_ai (k TEXT PRIMARY KEY, result JSONB, at TIMESTAMPTZ DEFAULT now())`).catch(() => {}); }
export async function kxInboxAiGet(keys) {
  const m = new Map(); if (!pool || !keys || !keys.length) return m; await kxIaEnsure();
  const { rows } = await pool.query(`SELECT k, result FROM kinxs_inbox_ai WHERE k = ANY($1::text[])`, [keys]).catch(() => ({ rows: [] }));
  for (const r of rows) m.set(r.k, r.result || {});
  return m;
}
export async function kxInboxAiPut(pairs) {
  if (!pool || !pairs || !pairs.length) return; await kxIaEnsure();
  for (const [k, v] of pairs) await pool.query(`INSERT INTO kinxs_inbox_ai (k, result) VALUES ($1, $2) ON CONFLICT (k) DO UPDATE SET result = EXCLUDED.result, at = now()`, [k, JSON.stringify(v || {})]).catch(() => {});
  await pool.query(`DELETE FROM kinxs_inbox_ai WHERE at < now() - interval '30 days'`).catch(() => {});
}

// 文字起こしがまだの会議の「試した回数」を0に戻す（2026-11-20：餌取さんの会議を、見る権限のない MiiTel のアカウントで2回開いて
//   あきらめ扱いになっていた。権限のあるアカウントでもう一度読めるように）。戻した件数を返す
export async function mcMiitelResetTries() {
  if (!pool) return 0; await ensureMcMiitel();
  const r = await pool.query(`UPDATE mochica_miitel_events SET payload = COALESCE(payload,'{}'::jsonb) - 'mt_tr_try' - 'mt_grab_fail'
    WHERE COALESCE(transcript_len,0)=0 AND NOT (COALESCE(payload,'{}'::jsonb) ? 'mt_phrases') AND (payload ? 'mt_tr_try' OR payload ? 'mt_grab_fail')`).catch(() => ({ rowCount: 0 }));
  return r.rowCount || 0;
}

// kinXs 企業の詳細「採用状況」（議事録から読み取ったもの）（2026-11-13）
let _kxHiringInit = false;
async function kxHiringEnsure() { if (!pool || _kxHiringInit) return; _kxHiringInit = true; await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_hiring (account_id TEXT PRIMARY KEY, data JSONB, sources JSONB, updated_at TIMESTAMPTZ DEFAULT now(), updated_by TEXT)`).catch(() => {}); }
export async function kxHiringGetDb(id) { if (!pool) return null; await kxHiringEnsure(); return (await pool.query(`SELECT * FROM kinxs_hiring WHERE account_id=$1`, [id]).catch(() => ({ rows: [] }))).rows[0] || null; }
export async function kxHiringSaveDb(id, data, sources, by) { if (!pool) return; await kxHiringEnsure(); await pool.query(`INSERT INTO kinxs_hiring (account_id, data, sources, updated_at, updated_by) VALUES ($1,$2,$3,now(),$4) ON CONFLICT (account_id) DO UPDATE SET data=EXCLUDED.data, sources=EXCLUDED.sources, updated_at=now(), updated_by=EXCLUDED.updated_by`, [id, JSON.stringify(data || {}), JSON.stringify(sources || []), by || ""]).catch(() => {}); }

// MOCHICA：カレンダーとまだ突き合わせていない会議（2026-11-13）
// 3/1 からの過去の会議もカレンダーと突き合わせる（2026-11-16：MiiTel の過去の会議 1600件を読んだため 60日→300日）。60日より前で見つからなかったものは、1時間ごとでなく7日ごとに試し直す
export async function mcMiitelNeedCal(limit = 40) {
  if (!pool) return []; await ensureMcMiitel();
  // 版12（2026-11-19：商談・取引先でも探す・古い会議も7日ごとに試し直す）／版11（2026-11-18：前後だけ違う会社名・自社だけの会議）／版10（2026-11-18：題名の余計な言葉・参加者の「会社 人」）／版9（2026-11-18：カレンダーを月ごとに読む・担当のフルネーム）／版8（2026-11-16）：メールのドメイン・参加者名・文字起こしでも照合。会社名があるのに SF が空のものも6時間ごとに試し直す（SF の照会が黙って失敗していたため）
  return (await pool.query(`SELECT id, title, started_at, host, participants, duration_sec, payload->'mt_rep' AS mrep, payload->'mt_pmails' AS pemails FROM mochica_miitel_events WHERE started_at IS NOT NULL AND started_at > now() - interval '3650 days' AND COALESCE(payload->'mt_cal'->>'manual','') <> 'true' AND (NOT (payload ? 'mt_cal') OR COALESCE(payload->'mt_cal'->>'v','') <> '12' OR (COALESCE(payload->'mt_cal'->>'none','') <> 'true' AND COALESCE(payload->'mt_cal'->'sf'->>'leadId','') = '' AND COALESCE(payload->'mt_cal'->'sf'->>'accountId','') = '' AND COALESCE((payload->'mt_cal'->>'at')::bigint, 0) < (extract(epoch from now()) * 1000 - (CASE WHEN started_at > now() - interval '60 days' THEN 6 * 3600000 ELSE 7 * 86400000 END))) OR ((payload->'mt_cal'->>'none') = 'true' AND COALESCE(payload->'mt_cal'->>'nodeal','') <> 'true' AND COALESCE((payload->'mt_cal'->>'at')::bigint, 0) < (extract(epoch from now()) * 1000 - (CASE WHEN started_at > now() - interval '60 days' THEN 3600000 ELSE 7 * 86400000 END)))) ORDER BY started_at DESC LIMIT $1`, [limit]).catch(() => ({ rows: [] }))).rows;
}

// MiiTel の webhook で参加者が「[object Object]」で入った会議・長さが空の会議（payload から直すため）（2026-11-16）
// 画面で手で決めた照合（manual）で、会社名はあるのに SF が空のもの（2026-11-18：手で決めたときの SF の照会が黙って失敗していた）。
//   題名・会社名は人が決めたものなので変えず、SF の結びつきだけを足すために読む。6時間ごとに試し直す
export async function mcMiitelManualNoSf(limit = 40) {
  if (!pool) return []; await ensureMcMiitel();
  return (await pool.query(`SELECT id, payload->'mt_cal' AS cal FROM mochica_miitel_events WHERE COALESCE(payload->'mt_cal'->>'manual','') = 'true' AND COALESCE(payload->'mt_cal'->>'company','') <> '' AND COALESCE(payload->'mt_cal'->'sf'->>'leadId','') = '' AND COALESCE(payload->'mt_cal'->'sf'->>'accountId','') = '' AND COALESCE((payload->'mt_cal'->>'sfAt')::bigint, 0) < (extract(epoch from now()) * 1000 - 6 * 3600000) ORDER BY started_at DESC NULLS LAST LIMIT $1`, [limit]).catch(() => ({ rows: [] }))).rows;
}
export async function mcMiitelBrokenParts(limit = 100) {
  if (!pool) return []; await ensureMcMiitel();
  return (await pool.query(`SELECT id, participants, duration_sec, payload - 'mt_phrases' - 'mt_summary' - 'mt_media' - 'mt_cal' AS payload FROM mochica_miitel_events WHERE (participants LIKE '%[object Object]%' OR (duration_sec IS NULL AND (payload ? 'video' OR payload ? 'meeting' OR payload ? 'data'))) AND NOT (payload ? 'mt_pfix') ORDER BY started_at DESC NULLS LAST LIMIT $1`, [limit]).catch(() => ({ rows: [] }))).rows;
}

// ===== レコーディング中の「事前情報」（2026-11-24 田中さん「事前情報・メモ・文字起こしの3つに」）=====
//   kinbot の中にあるものだけ集める：アポ（スマートリンク）・kincall の架電先と架電の記録・担当者の印象。SF は index.js 側で足す
export async function prebriefLocal(company) {
  if (!pool) return null;
  const key = normCompanyKey(company);
  const core = String(company || "").normalize("NFKC").replace(/【[^】]*】/g, "").replace(/(株式会社|有限会社|合同会社|㈱|\(株\)|（株）|様)/g, "").replace(/[\s　]/g, "").slice(0, 40);
  if (!key || core.length < 2) return { key, apo: null, target: null, calls: [], people: [] };
  const same = (v) => { const k = normCompanyKey(String(v || "").replace(/【[^】]*】/g, "")); return k && (k === key || (key.length >= 3 && (k.includes(key) || key.includes(k)))); };
  // アポ：同じ会社の、新しいもの
  const ap = (await pool.query(`SELECT slug, label, setter, setter_email, apo_at, created_at, start_time, client_name, client_email, client_phone, origin_target_id
      FROM smart_links WHERE label ILIKE '%' || $1 || '%' ORDER BY COALESCE(apo_at, created_at) DESC LIMIT 20`, [core]).catch(() => ({ rows: [] }))).rows.filter((x) => same(x.label));
  const apo = ap[0] || null;
  // kincall の架電先：アポを取った架電先 → 同じ会社名の架電先（記録の新しい順）
  const tg = (await pool.query(`SELECT t.id, t.company, t.person, t.phone, t.email, t.industry, t.employees, t.emp_size, t.hires, t.media_tags, t.posted_media, t.extra,
      (SELECT max(l.at) FROM call_logs l WHERE l.target_id = t.id) AS last_at
      FROM call_targets t WHERE t.id = $2 OR t.company ILIKE '%' || $1 || '%' ORDER BY (t.id = $2) DESC, last_at DESC NULLS LAST, t.id DESC LIMIT 30`, [core, apo && apo.origin_target_id ? Number(apo.origin_target_id) : 0]).catch(() => ({ rows: [] }))).rows
    .filter((x) => (apo && Number(apo.origin_target_id) === x.id) || same(x.company));
  const target = tg[0] || null;
  const ids = tg.map((x) => x.id);
  const calls = ids.length ? (await pool.query(`SELECT at, result, memo, caller FROM call_logs WHERE target_id = ANY($1::int[]) ORDER BY at DESC LIMIT 15`, [ids]).catch(() => ({ rows: [] }))).rows : [];
  await ensureImpressions().catch(() => {});
  const people = (await pool.query(`SELECT contact_name, gender, age_band, impressions, updated_at FROM contact_impressions
      WHERE ($1::int[] <> '{}' AND company_id = ANY($1::int[])) OR company_key = $2 ORDER BY updated_at DESC LIMIT 6`, [ids, key]).catch(() => ({ rows: [] }))).rows;
  return { key, apo, target, calls, people };
}

// 採用媒体の検索結果を会社ごとに1週間覚える（同じ会社を何度も検索しないため）。見つからなかったときは1日だけ覚える
let _pbMediaInit = false;
export async function prebriefMediaCache(key, items) {
  if (!pool || !key) return null;
  if (!_pbMediaInit) { _pbMediaInit = true; await pool.query(`CREATE TABLE IF NOT EXISTS prebrief_media (key TEXT PRIMARY KEY, items JSONB, at TIMESTAMPTZ DEFAULT now())`).catch(() => {}); }
  if (items) { await pool.query(`INSERT INTO prebrief_media (key, items, at) VALUES ($1,$2,now()) ON CONFLICT (key) DO UPDATE SET items=EXCLUDED.items, at=now()`, [key, JSON.stringify(items)]).catch(() => {}); return items; }
  const r = (await pool.query(`SELECT items, at FROM prebrief_media WHERE key=$1 AND at > now() - interval '7 days' AND (jsonb_array_length(COALESCE(items,'[]'::jsonb)) > 0 OR at > now() - interval '1 day')`, [key]).catch(() => ({ rows: [] }))).rows[0];
  return r ? { items: r.items || [], at: r.at } : null;
}

// SF の立ち上げ：kincall の架電先から、会社の従業員数・業種を探す（2026-11-13 田中さん「従業員数は基本 kincall の情報から」）
export async function findCallTargetCompanyInfo({ company = "", email = "", phone = "", leadId = "" } = {}) {
  if (!pool) return null;
  const core = String(company || "").normalize("NFKC").replace(/[\s　]/g, "").replace(/(株式会社|有限会社|合同会社|㈱|\(株\)|（株）|一般社団法人|一般財団法人|公益社団法人|公益財団法人|医療法人社団|医療法人|社会福祉法人|学校法人)/g, "");
  const ph = String(phone || "").replace(/[^0-9]/g, "");
  if (!core && !ph && !leadId) return null;
  const r = await pool.query(`SELECT company, phone, lead_id, employees::text AS employees, industry, email FROM call_targets
    WHERE (($1 <> '' AND lead_id = $1) OR ($2 <> '' AND company ILIKE '%' || $2 || '%') OR ($3 <> '' AND regexp_replace(COALESCE(phone,''),'[^0-9]','','g') = $3) OR ($4 <> '' AND lower(email) = lower($4)))
    ORDER BY id DESC LIMIT 30`, [String(leadId || ""), core.length >= 2 ? core : "", ph.length >= 9 ? ph : "", String(email || "")]).catch(() => ({ rows: [] }));
  const nz = (v) => String(v || "").normalize("NFKC").replace(/[\s　]/g, "").replace(/(株式会社|有限会社|合同会社|㈱|\(株\)|（株）)/g, "");
  const rows = r.rows || []; const same = rows.filter((x) => (leadId && x.lead_id === leadId) || nz(x.company) === core || (ph && String(x.phone || "").replace(/[^0-9]/g, "") === ph));
  const pool2 = same.length ? same : rows.filter((x) => nz(x.company).includes(core) && core.length >= 3);
  const emp = pool2.map((x) => String(x.employees || "").trim()).find((v) => v && v !== "-" && /\d/.test(v)) || "";
  const ind = pool2.map((x) => String(x.industry || "").trim()).find((v) => v) || "";
  return emp || ind ? { employees: emp, industry: ind } : null;
}

// 文字起こしがあるのに数が0になっていたものを直す（2026-11-13：「文字起こしがあるのに無い判定」）
export async function mcMiitelFixTrLen() {
  if (!pool) return 0; await ensureMcMiitel();
  try { const r = await pool.query(`UPDATE mochica_miitel_events SET transcript_len = 1 WHERE COALESCE(transcript_len,0) = 0 AND payload ? 'mt_phrases'`); return r.rowCount || 0; } catch { return 0; }
}

// ===== Bales のリスト（拡張機能が Bales の画面から読んだもの）（2026-11-15 田中さん「Bales のリストを全部 kinbot に」）=====
//   Bales は CSV が2000件まで・API なし。拡張機能が Bales の画面の一覧のデータを横で受け取り、最後のページまでめくって送ってくる。
//   取り込み直したときに一覧から消えた行は消さずに残し（run_at が古いまま）、画面には今回の取り込みの行だけを出す
let _mcBalesInit = false;
async function ensureMcBales() {
  if (!pool || _mcBalesInit) return; _mcBalesInit = true;
  await pool.query(`CREATE TABLE IF NOT EXISTS mochica_bales_lists (
    list_key TEXT PRIMARY KEY, name TEXT, src TEXT, status TEXT, total INT, got INT DEFAULT 0, count INT DEFAULT 0,
    cols JSONB, run_at TIMESTAMPTZ, done_at TIMESTAMPTZ, prev_count INT, error TEXT)`).catch(() => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS mochica_bales_rows (
    seq BIGSERIAL, list_key TEXT, row_key TEXT, data JSONB, run_at TIMESTAMPTZ, PRIMARY KEY (list_key, row_key))`).catch(() => {});
  // 元の形のまま（raw）と、リード1件ずつの詳しい中身（架電履歴・カスタム情報など：detail）も持つ（2026-11-15 田中さん「全部取り込みたい」）
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS raw JSONB`).catch(() => {});
  //   かけるリストの式（bCanCall）が流れの判定の表を読むので、流れをまだ一度も数えていない DB でも表だけは先に作る（2026-12-14。無いと件数・今日の分がエラーで止まる）
  await pool.query(`CREATE TABLE IF NOT EXISTS mc_flow_rows (list_key TEXT, row_key TEXT, st SMALLINT, icp SMALLINT, band TEXT, drop TEXT, uni BOOLEAN, PRIMARY KEY (list_key, row_key))`).catch(() => {});
  // 重複のまとめ（kinbot の画面だけ・Bales は変えない）（2026-11-23 田中さん）：dup_of＝まとめた先（残すリード）の印。dup_note＝残すリードに足した古い架電の記録、dup_n＝まとめた件数
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS dup_of TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS dup_note TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS dup_n INT`).catch(() => {});
  // アプローチ禁止企業（スプレッドシートの「②企業リスト_All」の企業名に当たる）の印（2026-11-23 田中さん）。取り込み直すたびに付け直す
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS ng BOOLEAN`).catch(() => {});
  // kinbot の中の担当（SHOWIN のリスト管理で割り振った人）（2026-11-23 田中さん）。メンバー別などでは Bales の所有者より先に見る
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS assign_email TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS assign_name TEXT`).catch(() => {});
  // 未割り振りに移す前の担当（元に戻すための控え）（2026-11-23 過去失注を未割り振りへ）
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS assign_prev JSONB`).catch(() => {});
  // 企業の優先度（2026-11-25 福井さん「その企業の優先度も設定できるように」）：3＝高・2＝中・1＝低、空＝未設定（中と同じ扱い）。
  //   kinbot の中だけ（Bales は変えない）。2026-11-27 から読まない（オーナー「優先度という概念を削除」。並びはアポ確率で決める）。付けた値は消さずに残す
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS prio SMALLINT`).catch(() => {});
  // アポ確率（2026-11-27 オーナー）：毎晩 server/mcapojob.js が付ける。今日の100件の各枠の中の並びと、表の「アポ率」に使う
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS apo_p REAL`).catch(() => {});
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS apo_why JSONB`).catch(() => {});
  // その人のかけるリストに追加した会社（2026-11-25 福井さん「個人が持っているリストに特定の企業・リードを追加できるイメージ」）：表で選んだ会社を1件ずつ追加する。
  //   member＝メンバー別のカードの名前（担当の名前と同じ書き方）。1件の追加先は1人（ほかの人に追加し直すと付け替わる）。
  //   追加するとその人の担当にし、その人のかけるリスト（件数・表）と今日かけるリストの候補に入れる（どのリストの会社でも）
  await pool.query(`CREATE TABLE IF NOT EXISTS mochica_bales_handoff (list_key TEXT, row_key TEXT, member TEXT, email TEXT, added_by TEXT, added_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, row_key))`).catch(() => {});
  await pool.query(`CREATE INDEX IF NOT EXISTS mochica_bales_handoff_m ON mochica_bales_handoff (member)`).catch(() => {});
  // 担当の総数（1人300件まで）を数えるとき、ほかのリスト（全リード統合の17万行など）を担当の名前で引くための索引（2026-12-01）。
  //   無いと1人数えるたびに全部の行を読み、本番で1人あたり数十秒かかった。作る間も書き込みを止めないよう CONCURRENTLY で、待たずに後ろで作る
  pool.query(`CREATE INDEX CONCURRENTLY IF NOT EXISTS mochica_bales_rows_asg ON mochica_bales_rows (assign_name) WHERE assign_name IS NOT NULL`).catch((e) => console.warn("[mcBales] 担当の索引を作れませんでした", e.message));
  // Bales の一覧の見出しと、データの項目の結びつき（[{label, key}]。拡張機能が画面の表から見つける）
  await pool.query(`ALTER TABLE mochica_bales_lists ADD COLUMN IF NOT EXISTS view JSONB`).catch(() => {});
  // SF との結びつき（リード・取引先・過去の商談）（2026-11-15 田中さん「2万件のリードを SF と紐付けて過去商談履歴を見たい」）
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS sf JSONB`).catch(() => {});
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS sf_at TIMESTAMPTZ`).catch(() => {});
  await pool.query(`ALTER TABLE mochica_bales_lists ADD COLUMN IF NOT EXISTS sf_info JSONB`).catch(() => {});
  // Bales に書き込んだ印（SF の失注情報などをカスタム情報へ）（2026-11-15）
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS w_at TIMESTAMPTZ`).catch(() => {});
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS w_err TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS detail JSONB`).catch(() => {});
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS detail_at TIMESTAMPTZ`).catch(() => {});
  // ホット度（担当者名・ニーズ・検討時期のそろった数 0〜3 と、それぞれの根拠）（2026-11-16 依頼「架電時のホットリスト化」）
  //   判定は server/mchot.js。取り込み直し・SF との結びつき・ルールの版が変わったら hot_at／hot_v で分かり、やり直す
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS hot SMALLINT`).catch(() => {});
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS hot_d JSONB`).catch(() => {});
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS hot_at TIMESTAMPTZ`).catch(() => {});
  await pool.query(`ALTER TABLE mochica_bales_rows ADD COLUMN IF NOT EXISTS hot_v SMALLINT`).catch(() => {});
  // 取り込み（生リード）ごとのリードソース名（2026-11-27 福井さん「リードソース名を画面で編集できるように」）。
  //   その取り込みのリードに自分のリードソースが無いときに、そのリードのリード元として使う（Bales の行が持っているものは消さない）
  await pool.query(`ALTER TABLE mochica_bales_lists ADD COLUMN IF NOT EXISTS lead_source TEXT`).catch(() => {});
  // 統合リード（2026-11-27 福井さん）：全部の取り込みを会社名の鍵・電話の末尾10けたで1件にまとめたときの、残す行（代表）だけの控え。
  //   ここから作り直せる写しなので、作り直すときは中身を入れ替える（元のリードの行は変えない）
  await pool.query(`CREATE TABLE IF NOT EXISTS mochica_bales_uni (list_key TEXT, row_key TEXT, grp_n INT, PRIMARY KEY (list_key, row_key))`).catch(() => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS mochica_bales_uni_sig (id INT PRIMARY KEY, sig TEXT, made_at TIMESTAMPTZ, raw INT, uni INT)`).catch(() => {});
  // 件数を数えるための細い写し（mochica_bales_facts）は、待たずに裏で用意する（用意できるまでは今までどおり元の表で数える）
  mcBalesFactsInit().catch((e) => console.warn("[mcBales] 集計用の写しを用意できませんでした（元の表で数えます）:", e.message));
}
// ===== 集計用の細い写し mochica_bales_facts（2026-12-01 福井さん「リスト管理の表示を根本から軽く。0.5秒以内に」）=====
//   なぜ：リスト管理の件数（リスト・5段・ステージ・メンバー別・出どころ・SF の絞り込み）と表の絞り込みは、どれも mochica_bales_rows を
//   端から端まで読んで数えていた。この表は1行に Bales の全部の項目（data・raw・詳しい中身で数 KB）を持つので、1回数えるたびに
//   何百 MB も読むことになり、1本で何秒もかかっていた（控えが切れる・捨てられるたびに、開いた人がそれを待っていた）。
//   そこで、数えるのに使う項目だけを写した細い表を持ち、件数と表の絞り込み・並べ替えはそちらで行う（表に出す中身だけ元の表から読む）。
//   ・写しは DB の決まり（トリガー）が、行が入る・変わる・消えるたびに同じ取引の中で直す。書き込む側のコードは変えていないので、書きもらしが起きない
//   ・列の名前と項目の名前は元の表と同じにしてあるので、数え方の式（BALES_MCU・BALES_STG・BALES_OUT など）は1文字も変えずにそのまま使える
//   ・写しがまだ無い・作り直し中・信用できない（トリガーが1度でも失敗した）ときは、今までどおり元の表で数える（遅いが正しい）
//   ・Railway の変数 MC_BALES_FACTS=0 で、写しを使わない前の動きに戻せる
//   ・重い判定（MOCHICA ユーザー・過去失注・対象外・ステージの分け・アポ獲得・架電済み）は、行が変わったときに1回だけ計算して写しに持つ（f_ で始まる列）。
//     数えるときは、式の文字をその列の名前に置きかえる（mcFactsFz）。置きかえそこねた式は元のまま動くので、遅くなるだけで答えは変わらない
//   ・写す項目や判定の式を変えると、式の文字から作る印（factsSig）が変わり、次に立ち上がったときに写しを作り直す（上げ忘れで古い判定が残らない）
// 写しに残す Bales の項目。これ以外に、所有者・担当の列（名前に operator・owner・所有・担当 が入る項目。次回アクションの中のものは除く）も残す
const FACT_KEYS = ["callResult", "lastLeadStageName", "numberOfEmployees", "lastCalledAt", "companyName", "company_name", "companyTel1", "company_tel1", "personalTel", "targetName",
  ...[0, 1, 2, 3, 4].flatMap((i) => [`freeTags.${i}.text`, `leadSources.${i}.name`])];
const FACT_OWN_RE = /operator|owner|所有|担当/i;
// その項目で絞る・数えるときに、写しで足りるか（足りなければ元の表で数える）
const balesFactHas = (k) => { const s = String(k || ""); return FACT_KEYS.includes(s) || (FACT_OWN_RE.test(s) && !/^nextActions\./.test(s)); };
// 終わっていない次回アクションの日時（balesNextAt と同じ決まりで拾い、早い順に並べて持つ。「90日より前は数えない」は読むときに当てる）
const factsNxa = (a) => `(SELECT array_agg(z.t ORDER BY z.t) FROM (SELECT CASE WHEN ${a}data->>('nextActions.' || i || '.reservedAt') ~ '^\\d{4}-\\d{2}-\\d{2}T'
    THEN (${a}data->>('nextActions.' || i || '.reservedAt'))::timestamptz END AS t FROM generate_series(0, 29) i
    WHERE COALESCE(${a}data->>('nextActions.' || i || '.isDone'), 'false') <> 'true') z WHERE z.t IS NOT NULL)`;
const factsHotD = (a) => `CASE WHEN jsonb_typeof(${a}hot_d) = 'object' THEN jsonb_build_object('name', jsonb_build_object('st', ${a}hot_d->'name'->>'st'),
    'need', jsonb_build_object('st', ${a}hot_d->'need'->>'st'), 'when', jsonb_build_object('st', ${a}hot_d->'when'->>'st')) END`;
// data・sf が変わらない書きかえ（担当を付ける・ホット度を付け直す・重複をまとめる など。数が多い）のとき：大きな data を読み直さず、
//   写しに持っている細い data・sf のまま、ほかの列だけ写して判定を計算し直す（1行あたりの上乗せを小さくするため）
const FACT_PLAIN = ["seq", "run_at", "ng", "dup_of", "assign_name", "hot", "apo_p", "detail_at", "w_at"];
const factsTouch = () => `UPDATE mochica_bales_facts f SET (${FACT_PLAIN.join(", ")}, w_err, hot_d, ${factFlags().map(([n]) => n).join(", ")}) =
    (SELECT ${FACT_PLAIN.map((c) => `p.${c}`).join(", ")}, p.w_err, p.hot_d, ${factFlags().map(([, ex]) => `(${ex})`).join(", ")}
     FROM (SELECT ${FACT_PLAIN.map((c) => `NEW.${c} AS ${c}`).join(", ")}, CASE WHEN NEW.w_err IS NOT NULL THEN '1' END AS w_err, ${factsHotD("NEW.")} AS hot_d,
       f.data AS data, f.sf AS sf, f.nxa AS nxa, f.list_key AS list_key, f.row_key AS row_key OFFSET 0) p)
    WHERE f.list_key = NEW.list_key AND f.row_key = NEW.row_key`;
const FACT_BASE = "list_key, row_key, seq, run_at, data, sf, ng, dup_of, assign_name, hot, hot_d, apo_p, detail_at, w_at, w_err, nxa";
// 先に計算して持つ判定（列の名前と、その式）。式は下で決めている BALES_ の定数そのもの（写しの data・sf に当てて計算する）
const factFlags = () => [["f_mcu", BALES_MCU], ["f_pl", BALES_PL], ["f_out", BALES_OUT], ["f_arch", BALES_STG.archive], ["f_recy", BALES_STG.recycle], ["f_nur", BALES_STG.nurture],
  ["f_act", BALES_STG.active], ["f_tnur", T_NUR], ["f_srcb", SRC_BLANK()], ["f_apo", BAPO.replace(/r\.data/g, "data")], ["f_called", BCALLED.replace(/r\.data/g, "data")]];
const factCols = () => `${FACT_BASE}, ${factFlags().map(([n]) => n).join(", ")}`;
// 写しで数えるとき：SQL の中の判定の式を、先に計算してある列の名前に置きかえる（長い式から。「r.」付きの形も）
let _fzReps = null;
function mcFactsFz(sql) {
  if (!_fzReps) { _fzReps = [];
    for (const [name, ex] of factFlags()) { _fzReps.push([ex, name]); const q = ex.replace(/data->>/g, "r.data->>"); if (q !== ex) _fzReps.push([q, "r." + name]); }
    _fzReps.sort((a, b) => b[0].length - a[0].length); }
  for (const [from, to] of _fzReps) sql = sql.split(from).join(to);
  return sql;
}
// 写しを使うときだけ式を置きかえて問い合わせる
const factsQ = (fx, sql, args) => pool.query(fx ? mcFactsFz(sql) : sql, args);
// 元の行（a＝"NEW." や "r."）から写しの1行（判定の列つき）を作る SELECT。判定は、細くした data・sf（p）に当てて計算する
//   元の行の data・sf は大きく、DB の中で圧縮してしまってある。式の中で名前を書くたびに広げ直すと1行に何十回も広げることになるので、
//   先に1回だけ広げた形（jsonb_path_query_first(…, '$') は中身をそのまま返す）にしてから項目を拾う（OFFSET 0 は、それをばらして元の書き方に戻させないため）
const FACT_SRC = ["list_key", "row_key", "seq", "run_at", "ng", "dup_of", "assign_name", "hot", "hot_d", "apo_p", "detail_at", "w_at", "w_err"];
const factsRow = (a, src = "") => `SELECT p.*, ${factFlags().map(([, ex]) => `(${ex})`).join(", ")} FROM (SELECT ${factsProj("x.")}
  FROM (SELECT ${FACT_SRC.map((c) => `${a}${c} AS ${c}`).join(", ")}, jsonb_path_query_first(${a}data, '$') AS data, jsonb_path_query_first(${a}sf, '$') AS sf ${src} OFFSET 0) x OFFSET 0) AS p(${FACT_BASE})`;
const factsSig = () => crypto.createHash("sha1").update(factsRow("r.") + factsTouch()).digest("hex").slice(0, 16);
// 元の行（a＝"NEW." や "r."）から写しの1行を作る式。sf は「リードと結びついたか・まとめ（sum）・商談名に新規が付く商談の名前とフェーズ」だけ、
//   ホット度の根拠は「聞けたか（st）」だけ、書き込みの失敗は「あったかどうか」だけを残す（どれも数えるのに使うのはそこだけ）
const factsProj = (a) => `${a}list_key, ${a}row_key, ${a}seq, ${a}run_at,
  CASE WHEN jsonb_typeof(${a}data) = 'object' THEN (SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb) FROM jsonb_each(${a}data) e
    WHERE e.key = ANY(ARRAY[${FACT_KEYS.map((k) => `'${k}'`).join(",")}]::text[]) OR (e.key ~* '(operator|owner|所有|担当)' AND e.key !~ '^nextActions[.]')) END,
  CASE WHEN ${a}sf IS NULL OR jsonb_typeof(${a}sf) <> 'object' THEN ${a}sf ELSE
    (CASE WHEN ${a}sf ? 'lead' THEN '{"lead":true}'::jsonb ELSE '{}'::jsonb END)
    || (CASE WHEN ${a}sf ? 'sum' THEN jsonb_build_object('sum', ${a}sf->'sum') ELSE '{}'::jsonb END)
    || jsonb_build_object('opps', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', mo->>'name', 'stage', mo->>'stage'))
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${a}sf->'opps') = 'array' THEN ${a}sf->'opps' ELSE '[]'::jsonb END) mo WHERE mo->>'name' LIKE '%新規%'), '[]'::jsonb)) END,
  ${a}ng, ${a}dup_of, ${a}assign_name, ${a}hot,
  ${factsHotD(a)},
  ${a}apo_p, ${a}detail_at, ${a}w_at, CASE WHEN ${a}w_err IS NOT NULL THEN '1' END, ${factsNxa(a)}`;
let _factsOn = false, _factsInit = null, _factsPollAt = 0, _factsForce = null;
const factsWanted = () => process.env.MC_BALES_FACTS !== "0";
// 件数を数える表の名前（写しが使えるときは写し、そうでなければ元の表）
const balesT = () => (_factsOn ? "mochica_bales_facts" : "mochica_bales_rows");
// 確かめ（dev/mcfacts_test.mjs）用：写しを使う・使わないを切りかえて、同じ答えになるかを比べる
//   null を渡すと切りかえをやめ、DB の印どおりに戻す（_mcBalesFactsCheckNow で印を読み直す）
export function mcBalesFactsUse(on) { _factsForce = on == null ? null : !!on; if (on != null) _factsOn = !!on; }
export async function mcBalesFactsReady() { await ensureMcBales(); await (_factsInit || Promise.resolve()).catch(() => {}); return _factsOn; }
// 写しの様子（管理者が確かめる用）：使っているか・件数・作った時刻
export async function mcBalesFactsState() {
  if (!pool) return { on: false }; await ensureMcBales(); await (_factsInit || Promise.resolve()).catch(() => {});
  const m = (await pool.query(`SELECT v, ready, bad, built_at, n, ms, note FROM mochica_bales_facts_meta WHERE id=1`).catch(() => ({ rows: [] }))).rows[0] || null;
  return { on: _factsOn, wanted: factsWanted(), v: factsSig(), meta: m };
}
// 写しが信用できるかを、ときどき（3秒に1回まで。小さな表を1行読むだけ）DB の印で確かめる。トリガーが失敗して bad が付いていたら、元の表に戻して作り直しを頼む
//   デプロイで新旧のサーバーが重なる間は、写す項目・判定の式（印 factsSig）が違うサーバーが同時に動く。取り合って作り直しを繰り返さないよう、
//   立ち上がってから見つけた「別の版の印」では作り直さず、元の表で数えるだけにする（新しいサーバーが立ち上がるときに作り直す）。
//   10分たっても別の版の印のままなら（古いサーバーが後から立ち上がり直したなど）、1回だけ自分の版で作り直す
let _factsMisAt = 0, _factsMisRetried = false;
async function mcBalesFactsCheck() {
  if (!pool || _factsForce != null || !factsWanted() || Date.now() - _factsPollAt < 3000) return;
  _factsPollAt = Date.now();
  try {
    const m = (await pool.query(`SELECT v, ready, bad FROM mochica_bales_facts_meta WHERE id=1`)).rows[0];
    const sigOk = !!m && m.v === factsSig(), ok = sigOk && m.ready === true && m.bad !== true;
    if (sigOk) _factsMisAt = 0;
    if (_factsOn && !ok) {
      _factsOn = false;
      if (sigOk && m.bad === true) { console.warn("[mcBales] 集計用の写しが信用できない印になっています。元の表で数え、作り直します"); mcBalesFactsRebuild("信用できない印").catch(() => {}); }
      else console.warn("[mcBales] 集計用の写しを、ほかのサーバーが作り直しています（または別の版の印です）。その間は元の表で数えます");
    } else if (!_factsOn && ok && _factsInit) { await _factsInit.catch(() => {}); if (!_factsBuilding) _factsOn = true; }
    if (!_factsOn && m && !sigOk && !_factsBuilding) {
      if (!_factsMisAt) _factsMisAt = Date.now();
      else if (Date.now() - _factsMisAt > 10 * 60000 && !_factsMisRetried && _factsInit) { _factsMisRetried = true; mcBalesFactsRebuild("別の版の印が10分残っていた").catch(() => {}); }
    }
  } catch { /* 印が読めないときは今のまま */ }
}
export async function _mcBalesFactsCheckNow() { _factsPollAt = 0; await mcBalesFactsCheck(); }   // 確かめ（dev/mcfacts_test.mjs）用：3秒を待たずに印を見る
// 写しを直す決まり（トリガーが呼ぶ関数）を、このサーバーの版の式で入れ直す。立ち上がるとき・作り直すときに呼ぶ（中身と印 factsSig をそろえるため）
async function mcFactsInstallFns() {
  // 行が入る・変わる・消えるたびに写しを直す決まり。写しが作れなくても元の書き込みは止めない（印 bad を付けて、元の表で数える動きに戻す）
  await pool.query(`CREATE OR REPLACE FUNCTION mochica_bales_facts_sync() RETURNS trigger LANGUAGE plpgsql AS $facts$
    BEGIN
      BEGIN
        IF TG_OP = 'DELETE' THEN
          DELETE FROM mochica_bales_facts WHERE list_key = OLD.list_key AND row_key = OLD.row_key;
        ELSE
          IF TG_OP = 'UPDATE' AND (OLD.list_key IS DISTINCT FROM NEW.list_key OR OLD.row_key IS DISTINCT FROM NEW.row_key) THEN
            DELETE FROM mochica_bales_facts WHERE list_key = OLD.list_key AND row_key = OLD.row_key;
          ELSIF TG_OP = 'UPDATE' AND NEW.data IS NOT DISTINCT FROM OLD.data AND NEW.sf IS NOT DISTINCT FROM OLD.sf THEN
            ${factsTouch()};
            IF FOUND THEN RETURN NULL; END IF;
          END IF;
          INSERT INTO mochica_bales_facts (${factCols()}) ${factsRow("NEW.")}
          ON CONFLICT (list_key, row_key) DO UPDATE SET ${factCols().split(", ").slice(2).map((c) => `${c} = EXCLUDED.${c}`).join(", ")};
        END IF;
      EXCEPTION WHEN OTHERS THEN
        UPDATE mochica_bales_facts_meta SET bad = true, note = left(SQLERRM, 300) WHERE id = 1 AND bad IS NOT TRUE;
      END;
      RETURN NULL;
    END $facts$`);
  // 表を丸ごと空にしたとき（TRUNCATE）は行ごとの決まりが動かないので、写しも空にする決まりを別に付ける
  await pool.query(`CREATE OR REPLACE FUNCTION mochica_bales_facts_trunc() RETURNS trigger LANGUAGE plpgsql AS $facts$
    BEGIN
      BEGIN TRUNCATE mochica_bales_facts;
      EXCEPTION WHEN OTHERS THEN UPDATE mochica_bales_facts_meta SET bad = true, note = left(SQLERRM, 300) WHERE id = 1 AND bad IS NOT TRUE;
      END;
      RETURN NULL;
    END $facts$`);
}
function mcBalesFactsInit() {
  if (!pool || !factsWanted()) return Promise.resolve(false);
  if (!_factsInit) _factsInit = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS mochica_bales_facts (list_key TEXT, row_key TEXT, seq BIGINT, run_at TIMESTAMPTZ, data JSONB, sf JSONB, ng BOOLEAN, dup_of TEXT,
      assign_name TEXT, hot SMALLINT, hot_d JSONB, apo_p REAL, detail_at TIMESTAMPTZ, w_at TIMESTAMPTZ, w_err TEXT, nxa TIMESTAMPTZ[], ${factFlags().map(([n]) => `${n} BOOLEAN`).join(", ")}, PRIMARY KEY (list_key, row_key)) WITH (fillfactor = 85)`);   // 少し空きを残し、行の書きかえで表がふくらみにくくする
    for (const [n] of factFlags()) await pool.query(`ALTER TABLE mochica_bales_facts ADD COLUMN IF NOT EXISTS ${n} BOOLEAN`);
    await pool.query(`CREATE INDEX IF NOT EXISTS mochica_bales_facts_seq ON mochica_bales_facts (list_key, seq)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS mochica_bales_facts_meta (id INT PRIMARY KEY, v TEXT, ready BOOLEAN, bad BOOLEAN, built_at TIMESTAMPTZ, n INT, ms INT, note TEXT)`);
    await pool.query(`INSERT INTO mochica_bales_facts_meta (id, v, ready, bad) VALUES (1, '', false, false) ON CONFLICT (id) DO NOTHING`);
    await mcFactsInstallFns();
    const has = (await pool.query(`SELECT 1 FROM pg_trigger WHERE tgname = 'mochica_bales_facts_trg' AND tgrelid = 'mochica_bales_rows'::regclass AND NOT tgisinternal`)).rowCount;
    if (!has) {
      // 決まりを付ける一瞬だけ、この表への書き込みを待たせる。長い取り込みの最中は5秒であきらめ、次に立ち上がったときにやり直す（それまでは元の表で数える）
      const c = await pool.connect();
      try { await c.query("BEGIN"); await c.query("SET LOCAL lock_timeout = '5s'");
        await c.query(`CREATE TRIGGER mochica_bales_facts_trg AFTER INSERT OR UPDATE OR DELETE ON mochica_bales_rows FOR EACH ROW EXECUTE FUNCTION mochica_bales_facts_sync()`);
        await c.query(`DROP TRIGGER IF EXISTS mochica_bales_facts_trunc_trg ON mochica_bales_rows`);
        await c.query(`CREATE TRIGGER mochica_bales_facts_trunc_trg AFTER TRUNCATE ON mochica_bales_rows FOR EACH STATEMENT EXECUTE FUNCTION mochica_bales_facts_trunc()`);
        await c.query("COMMIT"); }
      catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
    }
    const m = (await pool.query(`SELECT v, ready, bad FROM mochica_bales_facts_meta WHERE id=1`)).rows[0] || {};
    let ok = has && m.v === factsSig() && m.ready === true && m.bad !== true;
    // 件数が元の表と合っているかも確かめる（合わなければ作り直す）
    if (ok) { const c = (await pool.query(`SELECT (SELECT count(*) FROM mochica_bales_rows) AS a, (SELECT count(*) FROM mochica_bales_facts) AS b`)).rows[0]; ok = String(c.a) === String(c.b); }
    if (ok) { if (_factsForce == null) _factsOn = true; return true; }
    return mcBalesFactsRebuild(has ? "版・件数が合わない" : "初めて作る");
  })().catch((e) => { _factsInit = null; throw e; });
  return _factsInit;
}
// 写しを元の表から作り直す（リストごと）。作り直している間は元の表で数える。2つ同時には作らない（ほかのサーバーが作っていれば任せる）
let _factsBuilding = null, _factsRetryT = null;
export function mcBalesFactsRebuild(why = "") {
  if (!pool) return Promise.resolve(false);
  if (_factsBuilding) return _factsBuilding;
  _factsBuilding = (async () => {
    const c = await pool.connect(); const t0 = Date.now();
    try {
      const got = (await c.query(`SELECT pg_try_advisory_lock(hashtext('mochica-bales-facts')) AS ok`)).rows[0].ok;
      if (!got) { console.log("[mcBales] 集計用の写しは、ほかで作り直しているので任せます"); return false; }
      try {
        if (_factsForce == null) _factsOn = false;
        await mcFactsInstallFns();
        const was = (await c.query(`UPDATE mochica_bales_facts_meta m SET ready = false, bad = false, note = $1 FROM (SELECT ready FROM mochica_bales_facts_meta WHERE id = 1) o WHERE m.id = 1 RETURNING o.ready AS was`, [String(why).slice(0, 200)])).rows[0];
        //   ほかのサーバーがこの写しで数えている最中かもしれない。「作り直し中」の印に気づいて元の表へ切りかえる（3秒に1回見ている）のを待ってから空にする
        if (was && was.was === true) await new Promise((r) => setTimeout(r, 4500));
        const keys = (await c.query(`SELECT list_key FROM mochica_bales_rows GROUP BY list_key`)).rows.map((r) => r.list_key);
        // 元の表に無いリストの写しは消す。あるリストは、消してから入れ直す（入れている間に変わった行は、決まり（トリガー）が入れた新しいほうを残す）
        //   まず丸ごと空にする（消した跡が表に残って、読むたびに遅くなるのを防ぐ）。長い取り込みの最中で空にできないときは、リストごとに消して入れ直す
        let emptied = false;
        try { await c.query("BEGIN"); await c.query("SET LOCAL lock_timeout = '3s'"); await c.query(`TRUNCATE mochica_bales_facts`); await c.query("COMMIT"); emptied = true; }
        catch { await c.query("ROLLBACK").catch(() => {}); }
        if (!emptied) await c.query(`DELETE FROM mochica_bales_facts WHERE NOT (list_key = ANY($1::text[]))`, [keys]);
        for (const k of keys) {
          if (!emptied) await c.query(`DELETE FROM mochica_bales_facts WHERE list_key = $1`, [k]);
          await c.query(`INSERT INTO mochica_bales_facts (${factCols()}) ${factsRow("r.", "FROM mochica_bales_rows r WHERE r.list_key = $1")} ON CONFLICT (list_key, row_key) DO NOTHING`, [k]);
        }
        await c.query(emptied ? `ANALYZE mochica_bales_facts` : `VACUUM (ANALYZE) mochica_bales_facts`).catch(() => {});
        const n = (await c.query(`SELECT (SELECT count(*) FROM mochica_bales_rows) AS a, (SELECT count(*) FROM mochica_bales_facts) AS b`)).rows[0];
        const bad = (await c.query(`SELECT bad FROM mochica_bales_facts_meta WHERE id = 1`)).rows[0];
        const ok = String(n.a) === String(n.b) && !(bad && bad.bad);
        await c.query(`UPDATE mochica_bales_facts_meta SET v = $1, ready = $2, built_at = now(), n = $3, ms = $4 WHERE id = 1`, [factsSig(), ok, Number(n.b), Date.now() - t0]);
        console.log(`[mcBales] 集計用の写しを作り直しました（${why}）：${n.b}行・${Date.now() - t0}ms${ok ? "" : "（元の表と件数が合わないので、まだ使いません）"}`);
        if (ok && _factsForce == null) _factsOn = true;
        //   作っている最中の取り込みなどで件数が合わなかったときは、30秒後に1回だけやり直す（合わないままだと、次に立ち上がるまで元の表で数え続けて遅い）
        if (!ok && !_factsRetryT) { _factsRetryT = setTimeout(() => mcBalesFactsRebuild("件数が合わなかったのでやり直し").catch(() => {}), 30000); if (_factsRetryT.unref) _factsRetryT.unref(); }
        return ok;
      } finally { await c.query(`SELECT pg_advisory_unlock(hashtext('mochica-bales-facts'))`).catch(() => {}); }
    } finally { c.release(); }
  })().finally(() => { _factsBuilding = null; });
  return _factsBuilding;
}
// ホット度をまだ付けていない（または古い）行に付ける。今の取り込みの行だけ。2000件ずつ
export async function mcBalesHotFill(listKey) {
  if (!pool) return 0; await ensureMcBales();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l || !l.run_at) return 0;
  let done = 0;
  for (let i = 0; i < 200; i++) {
    const rows = (await pool.query(`SELECT row_key, data, sf->'lead' AS lead FROM mochica_bales_rows
      WHERE list_key=$1 AND run_at=$2 AND (hot_at IS NULL OR hot_v IS DISTINCT FROM $3 OR hot_at < run_at OR (sf_at IS NOT NULL AND hot_at < sf_at))
      ORDER BY seq LIMIT 2000`, [listKey, l.run_at, HOT_VERSION])).rows;
    if (!rows.length) break;
    const items = rows.map((r) => { const j = judgeHot(r.data, r.lead); return { k: r.row_key, n: j.n, d: { name: j.name, need: j.need, when: j.when } }; });
    await pool.query(`UPDATE mochica_bales_rows r SET hot=x.n, hot_d=x.d, hot_at=now(), hot_v=$3 FROM jsonb_to_recordset($2::jsonb) AS x(k text, n int, d jsonb) WHERE r.list_key=$1 AND r.row_key=x.k`, [listKey, JSON.stringify(items), HOT_VERSION]);
    done += items.length; if (rows.length < 2000) break;
  }
  return done;
}
async function mcBalesRegisteredIds(client) {
  const ids = new Set();
  const rows = await client.query(`SELECT DISTINCT left(id,15) AS id
    FROM mochica_bales_rows r JOIN mochica_bales_lists l USING (list_key,run_at)
    CROSS JOIN LATERAL unnest(ARRAY[r.sf->'lead'->>'id',r.data->>'システム管理情報：Salesforce：リードID',
      (regexp_match(r.data::text, '"(00Q[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?)"'))[1],
      (regexp_match(r.raw::text, '"(00Q[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?)"'))[1],
      (regexp_match(r.detail::text, '"(00Q[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?)"'))[1]]) AS ids(id)
    WHERE id IS NOT NULL`);
  for (const row of rows.rows) ids.add(row.id);
  const calls = await client.query("SELECT to_regclass('mc_call_leads') AS t");
  if (calls.rows[0].t) {
    const registered = await client.query("SELECT DISTINCT left(sf_lead_id,15) AS id FROM mc_call_leads WHERE sf_lead_id IS NOT NULL");
    for (const row of registered.rows) ids.add(row.id);
  }
  return ids;
}
// 取り込んだリスト（csv:）に、あとから行を足す（2026-12-22 福井さん「これらの企業も追加」）。
//   前は足すたびに別のリストになり、リストを条件にしたグループに入らなかった。いまの回（run_at）の行として足すだけで、前からある行は触らない
export async function mcBalesAppendRows(listKey, recs) {
  if (!pool) throw new Error("データベースに接続できません");
  await ensureMcBales();
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const l = (await c.query(`SELECT run_at, status FROM mochica_bales_lists WHERE list_key=$1 FOR UPDATE`, [listKey])).rows[0];
    if (!l) throw new Error("足す先のリストが見つかりません");
    if (l.status === "running") throw new Error("このリストは取り込みの途中です。終わってからもう一度お試しください");
    const top = Number((await c.query(`SELECT COALESCE(max(row_key::bigint),0) AS n FROM mochica_bales_rows WHERE list_key=$1 AND row_key ~ '^[0-9]{1,12}$'`, [listKey])).rows[0].n);
    await c.query(`INSERT INTO mochica_bales_rows (list_key,row_key,data,run_at) SELECT $1,k,d,$3 FROM jsonb_to_recordset($2::jsonb) AS x(k text,d jsonb)`,
      [listKey, JSON.stringify(recs.map((d, i) => ({ k: String(top + i + 1), d }))), l.run_at]);
    const n = Number((await c.query(`UPDATE mochica_bales_lists SET count=(SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2) WHERE list_key=$1 RETURNING count`, [listKey, l.run_at])).rows[0].count);
    await c.query("COMMIT"); return n;
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
}
export async function mcBalesImportList(listKey, name, source, records) {
  if (!pool) throw new Error("データベースに接続できません");
  await ensureMcBales();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialize list imports so two SF requests compare against the same committed lists.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('mochica-bales-import'))");
    const known = source === "sf" ? await mcBalesRegisteredIds(client) : null;
    const created = await client.query(`INSERT INTO mochica_bales_lists (list_key,name,src,run_at,status)
      VALUES ($1,$2,$3,date_trunc('milliseconds',now()),'running') ON CONFLICT DO NOTHING RETURNING list_key`, [listKey, name, source]);
    if (!created.rowCount) {
      const prior = await client.query("SELECT count FROM mochica_bales_lists WHERE list_key=$1", [listKey]);
      await client.query("COMMIT");
      return prior.rows[0].count;
    }
    let count = 0, columns;
    const batch = [];
    async function flush() {
      await client.query(`INSERT INTO mochica_bales_rows (list_key,row_key,data,sf,run_at)
        SELECT $1,k,d,sf,date_trunc('milliseconds',now()) FROM jsonb_to_recordset($2::jsonb) AS x(k text,d jsonb,sf jsonb)`, [listKey, JSON.stringify(batch)]);
      batch.length = 0;
    }
    for await (const record of records) {
      if (record.header) { columns = [...new Set(['companyName', ...record.header])].map(key => ({ key, n: 0 })); continue; }
      if (known) {
        const id = record.k.slice(0, 15);
        if (known.has(id)) continue;
        known.add(id);
      }
      for (const column of columns) {
        const value = record.d[column.key];
        if (value != null && value !== "") column.n++;
      }
      batch.push(record);
      count++;
      if (batch.length >= 100) await flush();
    }
    if (!count) {
      await client.query("ROLLBACK");
      return 0;
    }
    if (batch.length) await flush();
    await client.query(`UPDATE mochica_bales_lists SET status='done', total=$2, got=$2, count=$2,
      cols=$3, done_at=now() WHERE list_key=$1`, [listKey, count, JSON.stringify(columns)]);
    await client.query("COMMIT");
    return count;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally { client.release(); }
}
export async function mcBalesStart({ listKey, name, src, total, view = null }) {
  if (!pool) return null; await ensureMcBales();
  const r = await pool.query(`INSERT INTO mochica_bales_lists (list_key, name, src, status, total, got, run_at, error)
    VALUES ($1,$2,$3,'running',$4,0,date_trunc('milliseconds', now()),NULL)
    ON CONFLICT (list_key) DO UPDATE SET name=EXCLUDED.name, src=EXCLUDED.src, status='running', total=EXCLUDED.total, got=0, run_at=EXCLUDED.run_at, error=NULL, prev_count=mochica_bales_lists.count
    RETURNING run_at`, [listKey, name, src, total]);
  if (Array.isArray(view) && view.length) await pool.query(`UPDATE mochica_bales_lists SET view=$2 WHERE list_key=$1`, [listKey, JSON.stringify(view.slice(0, 40))]);
  return r.rows[0].run_at;
}
export async function mcBalesAddRows(listKey, rows, total) {
  if (!pool) return 0; await ensureMcBales();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) throw new Error("先に取り込みを始めてください");
  if (rows.length) await pool.query(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at, raw)
    SELECT $1, x.k, x.d, $2, x.r FROM jsonb_to_recordset($3::jsonb) AS x(k text, d jsonb, r jsonb)
    ON CONFLICT (list_key, row_key) DO UPDATE SET data=EXCLUDED.data, run_at=EXCLUDED.run_at, raw=EXCLUDED.raw`, [listKey, l.run_at, JSON.stringify(rows)]);
  await pool.query(`UPDATE mochica_bales_lists SET got=got+$2, total=COALESCE($3,total) WHERE list_key=$1`, [listKey, rows.length, total ?? null]);
  return rows.length;
}
// 取り込み直した行に、前の行（同じリード番号）の SF との結びつき・詳しい中身・書き込みの記録を写す（2026-11-16）
//   行の印が中身のハッシュだったころの行は、中身が変わると別の行になり、結びつきが 0 に見えていた
export async function mcBalesCarryOver(listKey) {
  if (!pool) return 0; await ensureMcBales();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return 0;
  // 前の取り込み（call_targets の snake_case）は id がリード番号だった → それも使う
  const cid = (a) => `COALESCE(NULLIF(${a}.data->>'callTargetId',''), NULLIF(${a}.data->>'call_target_id',''), NULLIF(${a}.data->>'id',''))`;
  const a = await pool.query(`UPDATE mochica_bales_rows cur SET sf=o.sf, sf_at=o.sf_at FROM (
      SELECT DISTINCT ON (${cid("r")}) ${cid("r")} AS cid, r.sf, r.sf_at FROM mochica_bales_rows r WHERE r.list_key=$1 AND r.sf IS NOT NULL AND ${cid("r")} IS NOT NULL ORDER BY ${cid("r")}, r.sf_at DESC NULLS LAST) o
    WHERE cur.list_key=$1 AND cur.run_at=$2 AND cur.sf IS NULL AND ${cid("cur")} = o.cid`, [listKey, l.run_at]);
  const b = await pool.query(`UPDATE mochica_bales_rows cur SET detail=o.detail, detail_at=o.detail_at FROM (
      SELECT DISTINCT ON (${cid("r")}) ${cid("r")} AS cid, r.detail, r.detail_at FROM mochica_bales_rows r WHERE r.list_key=$1 AND r.detail_at IS NOT NULL AND ${cid("r")} IS NOT NULL ORDER BY ${cid("r")}, r.detail_at DESC NULLS LAST) o
    WHERE cur.list_key=$1 AND cur.run_at=$2 AND cur.detail_at IS NULL AND ${cid("cur")} = o.cid`, [listKey, l.run_at]);
  const c = await pool.query(`UPDATE mochica_bales_rows cur SET w_at=o.w_at, w_err=o.w_err FROM (
      SELECT DISTINCT ON (${cid("r")}) ${cid("r")} AS cid, r.w_at, r.w_err FROM mochica_bales_rows r WHERE r.list_key=$1 AND r.w_at IS NOT NULL AND ${cid("r")} IS NOT NULL ORDER BY ${cid("r")}, r.w_at DESC NULLS LAST) o
    WHERE cur.list_key=$1 AND cur.run_at=$2 AND cur.w_at IS NULL AND ${cid("cur")} = o.cid`, [listKey, l.run_at]);
  return { sf: a.rowCount, detail: b.rowCount, written: c.rowCount };
}
export async function mcBalesFinish(listKey, error = "") {
  if (!pool) return null; await ensureMcBales();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return null;
  try { const co = await mcBalesCarryOver(listKey); if (co) console.log(`[Bales] ${listKey} 前の行から写した：SF ${co.sf}・詳しい中身 ${co.detail}・書き込み ${co.written}`); } catch (e) { console.warn("[Bales] 写し戻し失敗:", e.message); }
  const n = Number((await pool.query(`SELECT count(*) FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2`, [listKey, l.run_at])).rows[0].count);
  // 列：今回の行でよく埋まっている順
  const cols = (await pool.query(`SELECT k, count(*) AS n FROM (SELECT data FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2 LIMIT 3000) t, jsonb_each_text(t.data) AS e(k, v)
    WHERE COALESCE(v,'') <> '' GROUP BY k ORDER BY n DESC LIMIT 400`, [listKey, l.run_at])).rows.map((r) => ({ key: r.k, n: Number(r.n) }));
  await pool.query(`UPDATE mochica_bales_lists SET status=$2, count=$3, cols=$4, done_at=now(), error=NULLIF($5,'') WHERE list_key=$1`, [listKey, error ? "error" : "done", n, JSON.stringify(cols), String(error || "").slice(0, 300)]);
  // 取り込み直したら、すぐホット度を付け直す（待たせないよう裏で）
  mcBalesHotFill(listKey).then((h) => { if (h) console.log(`[Bales] ${listKey} ホット度を付けた：${h}件`); }).catch((e) => console.warn("[Bales] ホット度の判定に失敗:", e.message));
  return n;
}
export async function mcBalesLists() {
  if (!pool) return []; await ensureMcBales(); await mcBalesFactsCheck();
  // 前は件数ごとに別の問い合わせ（1リストにつき9回、行を端から端まで読む）だった。1回読むだけで9つとも数える（2026-12-01 福井さん「根本から軽く」）。
  //   MOCHICA ユーザー（mcu）・対象外（outx）の判定は重いので、1行につき1回だけ計算して使い回す（OFFSET 0 は、その計算をばらして何度もやり直させないため）
  const V = `r.dup_of IS NULL AND NOT r.mcu AND r.ng IS NOT TRUE AND NOT r.outx`;
  const T = balesT();
  return (await factsQ(T === "mochica_bales_facts", `SELECT l.list_key, l.name, l.src, l.status, l.total, l.got, l.count, l.prev_count, l.cols, l.view, l.run_at, l.done_at, l.error, l.lead_source,
    a.detail_n, a.sf_n, l.sf_info, a.w_n, a.hot_n, a.user_hidden, a.ng_hidden, a.out_hidden, a.dup_hidden
    FROM mochica_bales_lists l LEFT JOIN LATERAL (SELECT
      count(*) FILTER (WHERE r.detail_at IS NOT NULL)::int AS detail_n,
      count(*) FILTER (WHERE r.sfl)::int AS sf_n,
      count(*) FILTER (WHERE r.w_at IS NOT NULL AND r.w_err IS NULL)::int AS w_n,
      json_build_object('hot', count(*) FILTER (WHERE ${V} AND r.hot >= 3), 'warm', count(*) FILTER (WHERE ${V} AND r.hot = 2), 'cold', count(*) FILTER (WHERE ${V} AND r.hot <= 1), 'yet', count(*) FILTER (WHERE ${V} AND r.hot IS NULL),
        'name', count(*) FILTER (WHERE ${V} AND r.hot_d->'name'->>'st' = 'あり'), 'need', count(*) FILTER (WHERE ${V} AND r.hot_d->'need'->>'st' = 'あり'), 'when', count(*) FILTER (WHERE ${V} AND r.hot_d->'when'->>'st' = 'あり')) AS hot_n,
      count(*) FILTER (WHERE r.dup_of IS NULL AND r.mcu)::int AS user_hidden,
      count(*) FILTER (WHERE r.dup_of IS NULL AND r.ng IS TRUE AND NOT r.mcu)::int AS ng_hidden,
      count(*) FILTER (WHERE r.dup_of IS NULL AND NOT r.mcu AND r.ng IS NOT TRUE AND r.outx)::int AS out_hidden,
      count(*) FILTER (WHERE r.dup_of IS NOT NULL)::int AS dup_hidden
      FROM (SELECT detail_at, (sf IS NOT NULL AND sf ? 'lead') AS sfl, w_at, w_err, dup_of, ng, hot, hot_d, ${BALES_MCU} AS mcu, ${BALES_OUT} AS outx
        FROM ${T} WHERE list_key = l.list_key AND run_at = l.run_at OFFSET 0) r) a ON true
    ORDER BY l.run_at DESC NULLS LAST`)).rows;
}
// Bales の架電結果（callResult）を、kincall と同じ6つの結果に読みかえる（2026-11-22 田中さん「kincall と同じ架電結果の選択肢に」）。
//   上から順に当てはめる（「担当者不在」を「不在」より先に・「お断り」を「再コール」より先に）。どれにも当たらなければ「その他」
// 架電結果：MOCHICALL（SF）と同じ8つの選択肢にそろえる（2026-11-22 田中さん）。Bales の結果は SF と同じ言葉で入っているので、言葉どおりに当てる。
//   「担当者接触ニーズなし」はお断り、「資料送付」は営業フォローに入れる（田中さん）。どれにも当たらないもの・空のものは「-」
export const BALES_CR = [
  ["受付ブロック", "^\\s*受付ブロック\\s*$"],
  ["担当者不在", "^\\s*担当者不在\\s*$"],
  ["担当者接触：お断り", "^\\s*(担当者接触[:：]?\\s*お断り|担当者接触[:：]?\\s*ニーズなし)\\s*$"],
  ["担当者接触：アポ獲得", "^\\s*担当者接触[:：]?\\s*アポ獲得\\s*$"],
  ["担当者接触：営業フォロー", "^\\s*(担当者接触[:：]?\\s*営業フォロー|資料送付)\\s*$"],
  ["現在使われていない", "^\\s*現在使われていない\\s*$"],
  ["コールのみ", "^\\s*コールのみ\\s*$"],
  ["問い合わせ", "^\\s*問い合わせ\\s*$"],
];
// ステージ別（2026-11-23 田中さん）：Bales のリードステージ（lastLeadStageName）と最終架電結果から3つに分ける。
//   アーカイブ＝ステージに「アーカイブ」、リサイクル＝ステージに「リサイクル」、
//   ナーチャリング＝その2つ以外で、ステージが「ジャッジ」か、最終架電結果が営業フォロー・資料送付（「ジャッジや営業フォロー、資料送付などはナーチャリング」）
//   残りの架け先（active）＝リサイクルにもアーカイブにもしていないもの
const BST = `COALESCE(data->>'lastLeadStageName','')`, BCR = `COALESCE(data->>'callResult','')`;
export const BALES_STG = {
  archive: `${BST} ~ 'アーカイブ'`,
  recycle: `(${BST} ~ 'リサイクル' AND ${BST} !~ 'アーカイブ')`,
  nurture: `(${BST} !~ '(アーカイブ|リサイクル)' AND (${BST} ~ 'ジャッジ' OR ${BCR} ~ '(営業フォロー|資料送付)'))`,
  active: `${BST} !~ '(アーカイブ|リサイクル)'`,
  // かけるリスト：リサイクル・アーカイブ以外（ナーチャリングも含む＝残りの架け先と同じ）（2026-11-23 田中さん「かけるリストにはナーチャリングも含まれる」）
  call: `${BST} !~ '(アーカイブ|リサイクル)'`,
};
// ===== 追いかけ（2026-11-27 福井さん「所有者リストのうち、追いかけ設定があるもの・BALES で次回アクションが設定済のものを MOCHICALL で追いかけられるように」）=====
//   p は行の表の名前（"r." など。mochica_bales_rows を名前なしで読むところは "mochica_bales_rows."）。
//   BALES の次回アクション：終わっていない予定のいちばん早い日時。90日より前に過ぎた予定は「予定なし」と同じに数える（引き継ぎ・かけるの決まりと同じ）
const balesNextAt = (p) => `(SELECT min(z.t) FROM (SELECT CASE WHEN ${p}data->>('nextActions.' || i || '.reservedAt') ~ '^\\d{4}-\\d{2}-\\d{2}T'
    THEN (${p}data->>('nextActions.' || i || '.reservedAt'))::timestamptz END AS t FROM generate_series(0, 29) i
    WHERE COALESCE(${p}data->>('nextActions.' || i || '.isDone'), 'false') <> 'true') z WHERE z.t > now() - interval '90 days')`;
//   その行の MOCHICALL のリード（重複でまとめたものは、まとめ先）。src_key の索引は mccall.js で作る
import { leadOfKeys, leadOfRow, listKeyOfLead, rowKeyOfLead } from "./mcrowlink.js";   // MOCHICALL のリードと行の結び方（新旧の切り替えは mcrowlink.js）
const mcLeadOfRow = (p) => `FROM mc_call_leads c JOIN mc_call_leads k ON k.id = COALESCE(c.dup_of, c.id) WHERE ${leadOfKeys("c", `${p}list_key`, `${p}row_key`)}`;
//   BALES 側の追いかけ：次回アクションがあり、MOCHICALL でまだ終わっていない・予定日のあとにかけていない（かけたら MOCHICALL の掛け直しに任せる）
//   集計用の写し（mochica_bales_facts）で数えるときは、写しに持っている日時の並び（nxa）から同じ答えを出す（nx に balesNextAtF を渡す）
const balesNextAtF = (p) => `(SELECT min(t) FROM unnest(${p}nxa) t WHERE t > now() - interval '90 days')`;
const balesFollowSql = (p, nx = balesNextAt) => `(${nx(p)} IS NOT NULL AND NOT EXISTS (SELECT 1 ${mcLeadOfRow(p)} AND (k.done OR k.last_at >= ${nx(p)})))`;
//   MOCHICALL 側の追いかけ：かけた人が時刻を決めた掛け直し（mccadence.js の WHY_HUMAN と同じ文字）が終わらずに残っている
const MC_WHY_HUMAN = "記録した人が決めた時刻";
const mcFollowSql = (p) => `EXISTS (SELECT 1 ${mcLeadOfRow(p)} AND NOT k.done AND k.next_at IS NOT NULL AND k.next_why = '${MC_WHY_HUMAN}')`;
// 飛ばした会社（2026-12-02 福井さん「飛ばした企業は今後出てこないように」）：その人が「飛ばす」を押した会社は、その人の「かける」・今日の分・追いかけに二度と出さない。
//   前は飛ばした印をブラウザの中にだけ持っていたので、タブを閉じると同じ会社がまた出ていた。
//   飛ばしたあとに本人がその会社にかけて記録したときは、飛ばしていない扱いに戻す（検索や追いかけから開いてかけ直した会社の約束を消さないため。押し間違えたときの戻し方にもなる）。
//   lead＝リードの id の式、who＝その人のメール（小文字。mc_call_skips・mc_call_logs の caller も小文字で入る）の式
export const mcSkippedSql = (lead, who) => `EXISTS (SELECT 1 FROM mc_call_skips s WHERE s.lead_id = ${lead} AND s.caller = ${who}
  AND NOT EXISTS (SELECT 1 FROM mc_call_logs g WHERE g.lead_id = s.lead_id AND g.caller = s.caller AND NOT g.undone AND g.created_at > s.created_at))`;
//   BALES の行の印（list_key|row_key）のうち、MOCHICALL の担当の人が飛ばした会社。今日の分を選ぶときに外す
//   （手持ちの作り方は担当の名前で動くので、メールは MOCHICALL のリードの担当で見る。今日の分に入れた会社には担当が付いている）
async function mcSkippedKeys(keys) {
  if (!keys.length) return new Set();
  const r = await pool.query(`SELECT c.src_key FROM mc_call_leads c JOIN mc_call_leads k ON k.id = COALESCE(c.dup_of, c.id)
    WHERE c.src = 'bales' AND c.src_key = ANY($1::text[]) AND k.assigned_to IS NOT NULL AND ${mcSkippedSql("k.id", "k.assigned_to")}`, [keys]);
  return new Set(r.rows.map((x) => x.src_key));
}
//   MOCHICALL の記録だけにあるアポ・ナーチャリング（2026-12-25 所有者を1つにするときに守る）。
//   なぜ：BALES への書き込みを 12/15 に止めたので、それからのアポ・営業フォロー・資料送付は BALES の列（callResult・lastLeadStageName）に入らない。
//   BALES の列だけで見ると、MOCHICALL で取ったアポやコネクト情報の会社まで外してしまう。
//   ナーチャリング＝SF のステージがコネクト情報・ジャッジ（アーカイブ・リサイクルは除く）か、営業フォロー・資料送付のあとに断り・番号違いなどが無いもの
const mcOwnApoSql = (p) => `EXISTS (SELECT 1 ${mcLeadOfRow(p)} AND EXISTS (SELECT 1 FROM mc_call_logs g WHERE g.lead_id IN (c.id, k.id) AND NOT g.undone AND (g.outcome = 'apo' OR g.apo_at IS NOT NULL)))`;
//   コネクト情報・ジャッジ（SF のステージ）だけを分けて数えられるように、式を切り出してある（所有者を1つにするときの下見。2026-12-25）
const mcOwnCxSql = (p) => `EXISTS (SELECT 1 ${mcLeadOfRow(p)} AND COALESCE(k.sfx->>'Status','') ~ '(コネクト情報|ジャッジ)' AND COALESCE(k.sfx->>'Status','') !~ '(アーカイブ|リサイクル)')`;
const mcOwnNurSql = (p) => `(${mcOwnCxSql(p)} OR EXISTS (SELECT 1 ${mcLeadOfRow(p)} AND (EXISTS (SELECT 1 FROM mc_call_logs g WHERE g.lead_id IN (c.id, k.id) AND NOT g.undone AND g.outcome IN ('follow', 'doc_send')
    AND NOT EXISTS (SELECT 1 FROM mc_call_logs z WHERE z.lead_id IN (c.id, k.id) AND NOT z.undone AND z.created_at > g.created_at AND z.outcome IN ('reject', 'ban', 'single', 'invalid'))))))`;
//   追いかけリスト＝BALES 側（今日かけるリストに入れてよい行だけ）か MOCHICALL 側のどちらか
const followListSql = (p, facts = false) => `((${balesFollowSql(p, facts ? balesNextAtF : balesNextAt)} AND ${bAlive().replace(/\br\./g, p)}) OR ${mcFollowSql(p)})`;
// ナーチャリングの決まり（2026-12-10 福井さん「ナーチャリング定義に追いかけリストも追加」）：
//   ステージ・結果のナーチャリング（T_NUR：ジャッジ・コネクト情報・営業フォロー・資料送付）か、追いかけリスト（followListSql）に入る会社。
//   p は BALES の行の表の名前（"r." など）
export const mcNurtureSql = (p) => `(${T_NUR.replace(/(?<![.\w])data->>/g, `${p}data->>`)} OR ${followListSql(p)})`;
//   ナーチャリングの会社を MOCHICALL でだれかが担当していれば、その人のメール（小文字）。いなければ NULL。
//   リストを配り直すとき（配る・グループで入れる・補充・今日の分の写し）は、この会社をその人からはがさない
//   （2026-12-10 福井さん「松村物産が足立の追いかけリストなのに岩浪に割り振られていた。リストシャッフル時にナーチャリングのものははがさない」）。
//   MOCHICALL の掛け直しの約束（追いかけ）は、BALES の行を読む前に見る（軽いものから先に）
//   持っている人＝MOCHICALL の担当。担当が空でも、人が決めた掛け直しの約束が残っていれば最後にかけた人（追いかけの一覧と同じ決まり。
//   松村物産は担当が空のまま足立さんの追いかけだった）
export const MC_CHASE_SQL = (k) => `(${k}.next_at IS NOT NULL AND ${k}.next_why = '${MC_WHY_HUMAN}')`;
export const mcHolderSql = (k) => `lower(COALESCE(${k}.assigned_to, CASE WHEN ${MC_CHASE_SQL(k)}
    THEN (SELECT g.caller FROM mc_call_logs g WHERE g.lead_id = ${k}.id AND NOT g.undone ORDER BY g.created_at DESC LIMIT 1) END))`;
export const mcNurHeldSql = (p) => `(SELECT h.e FROM mc_call_leads c JOIN mc_call_leads k ON k.id = COALESCE(c.dup_of, c.id) CROSS JOIN LATERAL (SELECT ${mcHolderSql("k")} AS e) h
  WHERE ${leadOfKeys("c", `${p}list_key`, `${p}row_key`)} AND NOT k.done AND h.e IS NOT NULL
    AND (${MC_CHASE_SQL("k")} OR ${mcNurtureSql(p)}) LIMIT 1)`;
// アポ率（2026-11-23 田中さん「それぞれのリストのアポ率も」）：アポ＝最終架電結果がアポ獲得のリードだけ（立ち上げ済み＝コンバートは数えない：2026-11-23 田中さん）。
//   分母＝架電したリード（最終架電結果があるもの）。未架電は入れない
const BAPO = `(COALESCE(r.data->>'callResult','') ~ 'アポ獲得')`;
// 今日以降の商談の予定がある（mochica_bales_rows の行 r の商談日。2026-12-23 福井さん「重要なのは未来日で商談予定があるかどうか」）。かけるリストから外すのはこれで、BAPO（昔のアポの印）は率を数えるだけに使う
const BMEET = `(CASE WHEN r.data->>'lastOpportunity.startedAt' ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN (r.data->>'lastOpportunity.startedAt')::timestamptz >= (date_trunc('day', now() AT TIME ZONE 'Asia/Tokyo') AT TIME ZONE 'Asia/Tokyo') ELSE false END)`;
const BCALLED = `(COALESCE(r.data->>'callResult','') <> '')`;
const BAPO_SEL = `count(*) FILTER (WHERE ${BAPO}) AS apo, count(*) FILTER (WHERE ${BCALLED}) AS called`;
// 担当接続（2026-12-02 福井さん「コールからのアポ率・コールからの接続率・接続からのアポ率を、リスト管理のすべての段で」）：
//   最終架電結果が担当者と話せたもの。切り口タブの接続率（server/mccuts.js の apoRate().conn）と同じ決まりにするため、言葉はここに1つだけ置いて mccuts.js も読む。
//   アポ獲得はいつも担当接続。受付・不在・コールのみ・使われていない番号は話せていない。担当者接触・お断り・営業フォロー・資料送付・ニーズなし・見送りは話せた。
//   問い合わせ・アプローチ禁止・窓口一本化は受付でも言われ、名前だけでは分けられないので数えない。
//   アポ・架電と同じ「最終架電結果」で数える（数え方をそろえないと、接続からのアポ率が 100% を超えることがあるため）
export const MC_CONN_YES = "(接触|断り|フォロー|資料送付|ニーズなし|見送り)", MC_CONN_NO = "(受付|不在|コールのみ|使われて)";
//   アポの判定は BAPO をそのまま使う（控えの表で数えるときは、先に計算してある列 f_apo に置きかわって軽くなる）
const BCONN = `(CASE WHEN ${BAPO} THEN true WHEN COALESCE(r.data->>'callResult','') ~ '${MC_CONN_NO}' THEN false ELSE COALESCE(r.data->>'callResult','') ~ '${MC_CONN_YES}' END)`;
const BCONN_SEL = `count(*) FILTER (WHERE ${BCONN}) AS conn`;
// ホット度ごとの件数（メンバー別のカードにも出す：2026-11-23 田中さん）。コールドは判定前も含む
const BHOT_SEL = `count(*) FILTER (WHERE r.hot >= 3) AS h_hot, count(*) FILTER (WHERE r.hot = 2) AS h_warm, count(*) FILTER (WHERE COALESCE(r.hot,0) <= 1) AS h_cold`;
const hotOf = (x) => ({ hot: Number(x.h_hot || 0), warm: Number(x.h_warm || 0), cold: Number(x.h_cold || 0) });
const apoOf = (x) => ({ apo: Number(x.apo || 0), called: Number(x.called || 0) });
// MOCHICA ユーザーは省く（2026-11-23 田中さん「MOCHICAユーザーを省きたい」）：SF と結びついた取引先に、商談名に「新規」が付いていて
//   フェーズが「08：受注処理完了」の商談があるリード（レコードタイプではなく商談名で見る：2026-11-23 田中さん）。表・件数・絞り込みの数から外す（データは消さない）
export const BALES_MCU = `EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(sf->'opps') = 'array' THEN sf->'opps' ELSE '[]'::jsonb END) mo WHERE mo->>'name' LIKE '%新規%' AND mo->>'stage' LIKE '%受注処理完了%')`;
// 所有者の列で数える・絞るときは、kinbot で割り振った担当（assign_name）を先に見る（無ければ Bales の所有者）
const isOwnCol = (col) => /operator|owner|所有|担当/i.test(String(col || ""));
// assign_name が「__none__」＝kinbot の中で未割り振りにしたもの（Bales の所有者が入っていても、だれの担当でもない扱い）（2026-11-23 田中さん「過去失注を未割り振りへ」）
export const BALES_NONE = "__none__";
//   取り込んだ所有者の列は balesOwnSql で読む（所有者を1つにしたあとは空＝割り振りだけ。「担当者」など所有者でない列はそのまま読む。2026-12-22 福井さん）
const colX = (col, ref, a = "") => (isOwnCol(col) ? `CASE WHEN ${a}assign_name = '${BALES_NONE}' THEN '' ELSE COALESCE(NULLIF(${a}assign_name,''), ${/operator|owner|所有/i.test(String(col)) ? balesOwnSql(a, ref) : `${a}data->>${ref}`}) END` : `${a}data->>${ref}`);
// 過去失注リスト（2026-11-23 田中さん）：SF と結びついた取引先に、商談名に「新規」が付いた商談が1つでもあるリード
//   （受注処理完了まで行った MOCHICA ユーザーは、ふだんの表からもう省いているので、残るのは新規商談をして取れなかった会社）
export const BALES_PL = `EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(sf->'opps') = 'array' THEN sf->'opps' ELSE '[]'::jsonb END) po WHERE po->>'name' LIKE '%新規%')`;
// かけるリストの内訳（2026-11-23 田中さん「新規リスト＋過去失注リスト＝かけるリスト」）：
//   過去失注リスト＝かけるリストのうち新規の商談がある会社、新規リスト＝かけるリストのうち新規の商談が無い会社
BALES_STG.pastlost = `(${BALES_STG.call} AND ${BALES_PL})`;
BALES_STG.newlist = `(${BALES_STG.call} AND NOT ${BALES_PL})`;
// 対象外（2026-11-23 田中さん「一旦、従業員数99名以下」）：Bales の従業員数（numberOfEmployees）で見る。
//   「50～100人未満」「～50人未満」のような帯は上の数が100以下なら対象外、数字だけなら99以下。従業員数が無い・「不明」のときは
//   タグの「【0831従業員数】～50人未満」「50～100人未満」で見る。どちらにも無ければ対象外にしない（わからないものは残す）
const BEMP = `translate(COALESCE(data->>'numberOfEmployees',''), '〜~，, ', '～～')`;
const BTAGS = `concat_ws(' ', data->>'freeTags.0.text', data->>'freeTags.1.text', data->>'freeTags.2.text', data->>'freeTags.3.text', data->>'freeTags.4.text')`;
export const BALES_OUT = `(CASE WHEN ${BEMP} ~ '^[0-9]+$' THEN (${BEMP})::bigint <= 99
  WHEN ${BEMP} ~ '人' THEN ${BEMP} ~ '^([0-9]*～)?(1|5|10|20|30|50|100)人未満$'
  ELSE translate(${BTAGS}, '〜~', '～～') ~ '従業員数】([0-9]*～)?(5|10|20|30|50|100)人未満' END)`;
// アーカイブの中のカード（MOCHICAユーザー・アプローチ禁止・対象外）に入ったリードは、kinbot の中ではステージをアーカイブとして扱う
//   （2026-11-23 田中さん「アーカイブのカードに入ったものは全部ステージアーカイブに」→ kinbot の中だけ。Bales のステージは変えない）
//   ステージ別のアーカイブの件数・メンバーごとの件数・表に入れ、表のステージの列も「アーカイブ」と出す
export const BALES_HID = `(${BALES_MCU} OR ng IS TRUE OR ${BALES_OUT})`;
const stgVis = (stg) => (stg === "archive" ? `(${BALES_HID} OR ${BALES_STG.archive.replace(/data->>/g, "r.data->>")})` : `NOT ${BALES_HID}${Object.hasOwn(BALES_STG, stg) ? ` AND ${BALES_STG[stg].replace(/data->>/g, "r.data->>")}` : ""}`);
export const BALES_SRC_COLS = [0, 1, 2, 3, 4].map((i) => `data->>'leadSources.${i}.name'`).join(",");
export function balesCr(v) { const t = String(v || ""); for (const [k, re] of BALES_CR) if (new RegExp(re).test(t)) return k; return "-"; }
// 架電画面の「探してかける」から、リスト管理の行も探す（2026-12-22 福井さん「リスト管理からアクセスできる企業と MOCHICALL 検索からアクセスできる企業を完全一致するように」）。
//   前は MOCHICALL のリード（mc_call_leads）しか探さなかったので、まだだれの今日の分にも入っていない会社が出てこなかった。
//   見るのは、リスト管理で開ける行と同じ：どのリストでも、いまの取り込みの行で、まとめた重複（dup_of）でないもの。
//   MOCHICAユーザー・アプローチ禁止・対象外（アーカイブの中のカード）も、リスト管理では開けるので外さない。
//   co＝会社名・担当者名の形（空白なし・LIKE の形）、tel＝電話の数字（先頭の 0 なし）、mail＝メールの一部。
//   会社名・担当者・電話は集計用の細い写しにあるので写しで探す（元の表は1行が大きく、端から読むと何秒もかかる）。メールは写しに無いので元の表で探す。
//   返すのは、名前の短い順（打った名前に近い順）に cap 件まで。capped＝それより多い
export async function mcBalesFindRows({ co = [], tel = "", mail = "", cap = 2000 } = {}) {
  if (!pool || (!co.length && !tel && !mail)) return { rows: [], capped: false };
  await ensureMcBales(); await mcBalesFactsCheck();
  const T = mail ? "mochica_bales_rows" : balesT();
  const flat = (x) => `translate(COALESCE(${x},''), ' \u3000', '')`, p = [], w = [];
  if (co.length) { p.push(co); for (const k of ["companyName", "company_name", "targetName"]) w.push(`${flat(`r.data->>'${k}'`)} ILIKE ANY($${p.length}::text[])`); }
  //   社名変更で直した行（server/mcrenamefix.js の控え mc_rename_log）は、旧社名で探しても出す（2026-12-24 福井さん。控えの表がまだ無ければ何も足さない）
  if (co.length) { const old = (await pool.query(`SELECT DISTINCT a || '|' || b AS x FROM mc_rename_log WHERE kind = 'row' AND NOT undone AND ${flat("old_v->>'co'")} ILIKE ANY($1::text[]) LIMIT 2000`, [co]).catch(() => ({ rows: [] }))).rows.map((r) => r.x);
    if (old.length) { p.push(old); w.push(`r.list_key || '|' || r.row_key = ANY($${p.length}::text[])`); } }
  if (tel) { p.push(`%${tel}%`); w.push(`translate(concat_ws('/', r.data->>'companyTel1', r.data->>'company_tel1', r.data->>'personalTel'), '-‐ー－() （）.\u3000', '') LIKE $${p.length}`); }
  if (mail) { p.push(`%${mail}%`); w.push(`concat_ws(' ', r.data->>'email', r.data->>'担当者情報：メール') ILIKE $${p.length}`); }
  p.push(cap + 1);
  const rows = (await pool.query(`SELECT r.list_key AS l, r.row_key AS k, COALESCE(NULLIF(r.data->>'companyName',''), r.data->>'company_name', '') AS company,
      COALESCE(NULLIF(r.data->>'companyTel1',''), NULLIF(r.data->>'company_tel1',''), r.data->>'personalTel', '') AS phone
    FROM ${T} r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at
    WHERE r.dup_of IS NULL AND (${w.join(" OR ")})
    ORDER BY length(COALESCE(r.data->>'companyName','')), l.run_at DESC, r.row_key LIMIT $${p.length}`, p)).rows;
  return { rows: rows.slice(0, cap), capped: rows.length > cap };
}
//   上で見つけた行のうち、画面に出す分だけの中身（キーは 'リスト鍵|行の鍵'）。いまの取り込みに無い行・まとめた重複は返さない
export async function mcBalesFindDetail(refs = []) {
  if (!pool || !refs.length) return new Map();
  const r = await pool.query(`SELECT r.list_key, r.row_key, r.data, r.hot, r.ng, r.assign_name, r.assign_email, h.email AS ho_email, r.sf->'lead'->>'id' AS lid, l.name AS list, (${BALES_MCU.replace(/\bsf->/g, "r.sf->")}) AS mcu
    FROM unnest($1::text[], $2::text[]) AS u(l, k) JOIN mochica_bales_rows r ON r.list_key = u.l AND r.row_key = u.k
    JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at
    LEFT JOIN mochica_bales_handoff h ON h.list_key = r.list_key AND h.row_key = r.row_key
    WHERE r.dup_of IS NULL`, [refs.map((x) => x.l), refs.map((x) => x.k)]);
  return new Map(r.rows.map((x) => [`${x.list_key}|${x.row_key}`, x]));
}
//   管理者が企業リスト（シート）の禁止を確かめて OK にした行の印。毎朝の付け直し（mcBalesNgSet）でも、この印のある行には禁止を付けない
export async function mcBalesNgOk(listKey, rowKey, by = "") {
  if (!pool) return 0;
  return (await pool.query(`UPDATE mochica_bales_rows SET ng = NULL, data = data || jsonb_build_object('banOk', jsonb_build_object('by', $3::text, 'at', now(), 'sheet', true)) WHERE list_key=$1 AND row_key=$2`, [listKey, rowKey, String(by)])).rowCount;
}
export async function mcBalesRows(listKey, { q = "", col = "", val = "", offset = 0, limit = 100, hot = "", sort = "", cr = "", col2 = "", val2 = "", sf = "", src = "", stg = "", pr = "", uni = "", tier = "", grp = "", gw = "", cf = "", vals = "" } = {}) {
  if (!pool) return { total: 0, rows: [] }; await ensureMcBales(); await mcBalesFactsCheck();
  // 列ごとの絞り込み・並べ替え（2026-12-22 福井さん。作り方は server/mcrowsfs.js）。おかしな条件は全件にせず、ここで止める
  const cfs = parseCf(cf), srt = parseSort(sort);
  // 絞り込み・件数・並べ替えは集計用の細い写しで行い、表に出す中身（1ページ分）だけ元の表から読む（2026-12-01 福井さん「根本から軽く」）。
  //   全部の項目の中身から探す検索（q）と、写しに無い項目での絞り込みは、今までどおり元の表で行う。
  //   グループの行（grp：2026-12-01 メンバーごとに見る）は、元の表の名前を書いた式と引き継ぎ先で担当を見るので、元の表で行う（写しの式に直していない）
  const fx = _factsOn && !q && !String(grp || "").trim() && (!col || balesFactHas(col)) && (!col2 || balesFactHas(col2)) && [...cfs, ...(srt ? [srt] : []), ...(vals ? [{ k: vals }] : [])].every((x) => onFacts(x.k, balesFactHas));
  const T = fx ? "mochica_bales_facts" : "mochica_bales_rows";
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return { total: 0, rows: [] };
  // まとめた重複は出さない。MOCHICA ユーザーもふだんは出さず、stg=mcuser のときだけ MOCHICA ユーザーを出す（アーカイブの中のカード：2026-11-23 田中さん）
  const w = [`list_key=$1`, `run_at=$2`, stg === "mcuser" ? `dup_of IS NULL AND ${BALES_MCU}` : stg === "ng" ? `dup_of IS NULL AND ng IS TRUE AND NOT ${BALES_MCU}` : stg === "out" ? `dup_of IS NULL AND NOT ${BALES_MCU} AND ng IS NOT TRUE AND ${BALES_OUT}` : stg === "archive" ? `dup_of IS NULL AND (${BALES_HID} OR ${BALES_STG.archive})` : `dup_of IS NULL AND NOT ${BALES_MCU} AND ng IS NOT TRUE AND NOT ${BALES_OUT}`]; const p = [listKey, l.run_at];
  // 統合リード（2026-11-27 福井さん）：全部の取り込みを1件にまとめたときに残す行だけ（どのリストの行でも）。
  //   温度・ステージの段の数と合うように、MOCHICAユーザー・アプローチ禁止・対象外も含める（ステージではアーカイブ）。$1・$2 は形だけ使う
  //   uni=call・uni=mql は、そのうち架けるリスト（流れで架けるリストまで進んだ）の行だけ。段で見るの温度・ステージはこちらで数える
  //   （2026-11-30 福井さん「MQL・かけられる・ICP 適合をまとめて架けるリストに。段で見るの総合リードも架けるリストに」。mql・call は前の画面のリンクのために残す）
  if (uni === "1" || uni === "call" || uni === "mql") { await mcBalesUniEnsure();
    w[0] = `$1::text IS NOT NULL AND EXISTS (SELECT 1 FROM mochica_bales_uni u WHERE u.list_key = ${T}.list_key AND u.row_key = ${T}.row_key)`;
    w[1] = `($2::timestamptz IS NULL OR TRUE)`; w[2] = "TRUE";
    if (uni === "call" || uni === "mql") { await ensureMcFlowRows(); w.push(`EXISTS (SELECT 1 FROM mc_flow_rows fr WHERE fr.list_key = ${T}.list_key AND fr.row_key = ${T}.row_key AND fr.st >= ${FLOW_KAKERU})`); }
    if (Object.hasOwn(BALES_TIER, tier)) w.push(BALES_TIER[tier]); }
  // グループの行（2026-12-01 福井さん「グループもメンバーごとに見る」）：グループの条件に当たる MOCHICALL のリードと結びつくリスト管理の行（どのリストの行でも）。
  //   グループのカードの「配れる会社」と同じ集まり（server/mccuts.js cutsBalesKeys）。gw＝その人の担当の分（グループのカードと同じく、kinbot の割り振り → 無ければ引き継ぎ先で見る）。
  //   gw が __none__ のときは担当なし。$1・$2 は形だけ使う
  const grpMode = !!String(grp || "").trim();
  if (grpMode) { const { cutGroupOf, cutsBalesKeys } = await import("./mccuts.js");
    const g = await cutGroupOf(grp); const ks = g ? await cutsBalesKeys(g.filters) : [];
    p.push(ks.map((x) => x[0])); p.push(ks.map((x) => x[1]));
    w[0] = `$1::text IS NOT NULL AND (list_key, row_key) IN (SELECT u.a, u.b FROM unnest($${p.length - 1}::text[], $${p.length}::text[]) AS u(a, b))`;
    w[1] = `($2::timestamptz IS NULL OR TRUE) AND run_at = (SELECT l2.run_at FROM mochica_bales_lists l2 WHERE l2.list_key = mochica_bales_rows.list_key)`; w[2] = "TRUE";
    const ASN = `NULLIF(NULLIF(assign_name, ''), '${BALES_NONE}')`, HO = `mochica_bales_handoff h WHERE h.list_key = mochica_bales_rows.list_key AND h.row_key = mochica_bales_rows.row_key`;
    if (gw === BALES_NONE) w.push(`${ASN} IS NULL AND NOT EXISTS (SELECT 1 FROM ${HO})`);
    else if (gw) { p.push(String(gw).slice(0, 80)); w.push(`COALESCE(${ASN}, (SELECT h.member FROM ${HO} LIMIT 1)) = $${p.length}`); } }
  const uniMode = uni === "1" || uni === "call" || uni === "mql" || grpMode;
  if (q) { p.push(`%${String(q).slice(0, 80)}%`); w.push(`EXISTS (SELECT 1 FROM jsonb_each_text(data) e WHERE e.value ILIKE $${p.length})`); }   // 項目の名前ではなく中身だけで探す
  //   今日かけるリストは下で今日の分の行だけにする（未割り振りから入れた過去失注もあるので、所有者では絞らない）
  if (col && stg !== "today") { p.push(String(col).slice(0, 80)); p.push(String(val)); w.push(`COALESCE(${colX(col, `$${p.length - 1}`)},'') = $${p.length}`);
    // その人のかけるリストに追加した会社（2026-11-25 福井さん「個人が持っているリストに特定の企業・リードを追加」）：
    //   すべてのリード（主のリスト）でその人の分を見るときは、ほかのリストから追加した会社も同じ表に出す（ステージなどの絞り込みはそのまま効く）
    //   統合リード・グループの表（どのリストの行も出す）では、上の行の集まりを消さないよう、この入れ替えはしない（2026-12-01 メンバーごとに見る）
    //   2026-12-07：ほかのリストの会社は、カードの件数（mcBalesStages）・担当の総数（mcOwnedAll）と同じ集まりにした
    //   （担当の名前が付いた会社＋担当が空で渡した印のある会社。前は渡した印のある会社だけで、補充で配った SF リードなどが表に出ていなかった）
    if (isOwnCol(col) && String(val) !== "" && !uniMode && listKey === await mcBalesMainKey()) {
      const vi = p.length, own = w.pop();
      w[0] = `((list_key=$1 AND run_at=$2 AND ${own}) OR (list_key <> $1 AND EXISTS (SELECT 1 FROM mochica_bales_lists l2
        WHERE l2.list_key = ${T}.list_key AND l2.run_at = ${T}.run_at AND l2.status IS DISTINCT FROM 'running')
        AND (assign_name = $${vi} OR (COALESCE(assign_name,'') = '' AND EXISTS (SELECT 1 FROM mochica_bales_handoff h
          WHERE h.list_key = ${T}.list_key AND h.row_key = ${T}.row_key AND h.member = $${vi})))))`; w[1] = "TRUE"; } }
  // 2つめの項目で絞る（所有者など）（2026-11-22 田中さん「所有者で絞り込みたい」）
  //   架電結果・所有者・SF は「|」でつないで複数選べる（どれかに当たれば出す）（2026-11-22 田中さん「複数選択できるように」）
  const many = (v) => [...new Set(String(v || "").split("|").map((x) => x.trim()).filter(Boolean))].slice(0, 60);
  if (col2 && many(val2).length) { p.push(String(col2).slice(0, 80)); p.push(many(val2)); w.push(`COALESCE(${colX(col2, `$${p.length - 1}`)},'') = ANY($${p.length}::text[])`); }
  // SF で絞る：none＝SF に無い／won・lost・open＝商談あり（受注・失注・進行中）／lead:〇〇＝商談の無いリードの状況（2026-11-22）
  const sn = `COALESCE((sf->'sum'->>'n')::int,0)`;
  const sfCond = (v) => {
    if (v === "none") return `(${sn} = 0 AND COALESCE(sf->'sum'->>'status','') = '')`;
    if (v === "won") return `(${sn} > 0 AND COALESCE(sf->'sum'->>'won','') = 'true')`;
    if (v === "lost") return `(${sn} > 0 AND COALESCE(sf->'sum'->>'won','') <> 'true' AND COALESCE(sf->'sum'->>'lost','') = 'true')`;
    if (v === "open") return `(${sn} > 0 AND COALESCE(sf->'sum'->>'won','') <> 'true' AND COALESCE(sf->'sum'->>'lost','') <> 'true')`;
    if (v.startsWith("lead:")) { p.push(v.slice(5, 80)); return `(${sn} = 0 AND COALESCE(sf->'sum'->>'status','') = $${p.length})`; }
    return "";
  };
  const sfW = many(sf).map(sfCond).filter(Boolean); if (sfW.length) w.push(`(${sfW.join(" OR ")})`);
  //   リードの出どころ（Bales の leadSources。1件に複数あり、平らにして leadSources.0.name〜4.name に入っている）（2026-11-23 田中さん「リードのでどころでリスト作って」）
  if (Object.hasOwn(BALES_STG, stg) && stg !== "archive") w.push(BALES_STG[stg]);   // アーカイブは上で（カードの分も含めて）
  // 追いかけリスト（2026-11-27 福井さん）：BALES の次回アクションか MOCHICALL の掛け直しの約束が残っている行
  if (stg === "followup") w.push(followListSql(`${T}.`, fx));
  // 今日かけるリスト：その人（col/val）の今日の分の行だけ
  //   人に足したリストから入れた分（ほかのリストの行・ext）も同じ表に出す（2026-11-25）。その行は取り込みの日時をそのリストのもので見る
  if (stg === "today") { const t = await mcBalesToday(listKey, { col, val }); const ext = t && Array.isArray(t.ext) ? t.ext : [];
    p.push(t ? t.keys : []); const a = p.length; p.push(ext.map((x) => String(x[0]))); p.push(ext.map((x) => String(x[1])));
    w[0] = `((list_key=$1 AND run_at=$2 AND row_key = ANY($${a}::text[])) OR ((list_key, row_key) IN (SELECT u.a, u.b FROM unnest($${a + 1}::text[], $${a + 2}::text[]) AS u(a, b))
      AND run_at = (SELECT l2.run_at FROM mochica_bales_lists l2 WHERE l2.list_key = ${T}.list_key)))`; w[1] = "TRUE"; }
  //   自分のリードソースが無い行は、取り込みに付けたリードソース名（mochica_bales_lists.lead_source）をリード元として見る（2026-11-27）
  const LSRC = `NULLIF((SELECT l3.lead_source FROM mochica_bales_lists l3 WHERE l3.list_key = ${T}.list_key), '')`;
  const srcs = many(src); if (srcs.length) { const sw = []; const names = srcs.filter((x) => x !== "-");
    if (names.length) { p.push(names); sw.push(`(ARRAY[${BALES_SRC_COLS}] && $${p.length}::text[] OR (${SRC_BLANK()} AND ${LSRC} = ANY($${p.length}::text[])))`); }
    if (srcs.includes("-")) sw.push(`(${SRC_BLANK()} AND ${LSRC} IS NULL)`);
    w.push(`(${sw.join(" OR ")})`); }
  // ホット度で絞る：hot（3つそろい）／warm（2つ）／cold（1つ以下）／warm+（2つ以上）
  const HW = { hot: "hot >= 3", warm: "hot = 2", cold: "COALESCE(hot,0) <= 1", "warm+": "hot >= 2" }; if (HW[hot]) w.push(HW[hot]);
  // 架電結果（kincall の6つ）で絞る。前の結果に当たるものは外す（上から順に当てはめるのと同じにする）。「未架電」は結果が空のもの
  // 8つは重ならないので、そのまま当てる。「-」は空・どれにも当たらないもの
  const crCond = (v) => {
    const x = BALES_CR.find(([k]) => k === v);
    if (x) { p.push(x[1]); return `COALESCE(data->>'callResult','') ~ $${p.length}`; }
    if (v === "-") { const cw = []; for (const [, re] of BALES_CR) { p.push(re); cw.push(`COALESCE(data->>'callResult','') !~ $${p.length}`); } return `(${cw.join(" AND ")})`; }
    return "";
  };
  const crW = many(cr).map(crCond).filter(Boolean); if (crW.length) w.push(`(${crW.join(" OR ")})`);
  const rfx = { p, T, fx, cr: BALES_CR, hid: BALES_HID, nxa: fx ? "nxa" : factsNxa(""), own: (ref) => colX("operator", ref), one: ownerOne(), users: !ownerOne() && [vals, srt && srt.k, ...cfs.map((x) => x.k)].some((k) => String(k || "").startsWith("__own:")) ? await listUsers().catch(() => []) : [] };
  for (const f of cfs) w.push(cfWhere(f, rfx));
  //   vals＝絞り込みの選択肢だけを返す（行は読まない）
  if (vals) { const vq = valuesSql(vals, rfx, w.join(" AND ")); return { items: (await factsQ(fx, vq, p)).rows }; }
  //   件数と、そのページの行は別々に読めるので、同時に流す（2026-12-01）
  const totalP = factsQ(fx, `SELECT count(*) FROM ${T} WHERE ${w.join(" AND ")}`, [...p]); totalP.catch(() => {});
  const srtQ = srt ? sortedKeysSql(srt, rfx, w.join(" AND ")) : "";   // 並べ替えだけに使う値は、件数の問い合わせには渡さない（使わない値を渡すと断られるため、ここで足す）
  p.push(Math.min(Math.max(Number(limit) || 100, 1), 5000)); p.push(Math.max(Number(offset) || 0, 0));
  //   アポ確率の高い順（2026-11-27。前の「優先度順」の代わり。確率がまだ無い行は後ろ）
  const ord = sort === "hot" ? "COALESCE(hot,0) DESC, seq" : sort === "apo" ? "apo_p DESC NULLS LAST, seq" : "seq";
  //   写しで数えたときは、そのページの行の印だけを写しで選び、中身は元の表から印で引く（並びは選んだ順のまま）
  const SEL = `SELECT list_key, row_key, data, detail_at IS NOT NULL AS hd, sf->'sum' AS sfs, hot, hot_d, dup_note, dup_n, assign_name, apo_p, apo_why, (${BALES_HID}) AS hid FROM mochica_bales_rows`;
  let got;
  if (fx || srt) { const ks = (await factsQ(fx, `${srtQ || `SELECT list_key, row_key FROM ${T} WHERE ${w.join(" AND ")} ORDER BY ${ord}`} LIMIT $${p.length - 1} OFFSET $${p.length}`, p)).rows;
    got = ks.length ? await pool.query(`${SEL} JOIN unnest($1::text[], $2::text[]) WITH ORDINALITY AS pk(pl, pr, pi) ON list_key = pk.pl AND row_key = pk.pr ORDER BY pk.pi`, [ks.map((x) => x.list_key), ks.map((x) => x.row_key)]) : { rows: [] }; }
  else got = await pool.query(`${SEL} WHERE ${w.join(" AND ")} ORDER BY ${ord} LIMIT $${p.length - 1} OFFSET $${p.length}`, p);
  const rows = got.rows.map((r) => ({ ...r.data, ...(r.hid ? { lastLeadStageName: "アーカイブ", __balesStage: r.data?.lastLeadStageName || "" } : {}), __k: r.row_key, __l: r.list_key, __apo: r.apo_p == null ? null : Number(r.apo_p), __apoWhy: Array.isArray(r.apo_why) ? r.apo_why : null, __d: r.hd, __dupNote: r.dup_note || "", __dupN: r.dup_n || 0, __as: r.assign_name === BALES_NONE ? "（未割り振り）" : r.assign_name || "", __sf: r.sfs || null, __hot: r.hot == null ? null : { n: r.hot, ...(r.hot_d || {}) } }));
  // 所有者の列に出す「今の担当」（2026-12-22 福井さん「リスト管理の検索と MOCHICALL の検索で持ち主が違う」）：
  //   MOCHICALL の「探してかける」（server/mctransfer.js judgeOwner）と同じく、MOCHICALL の担当（assigned_to）を先に出す（__mc）。
  //   無ければ kinbot の割り振り（__as）。
  //   読むのはこのページの行だけ（100件ほど・src_key の索引で引く）
  //   所有者を1つにしたあと（ownerOne）は、正本 mc_owner だけを出す（__ow。いなければ空）
  if (ownerOne() && rows.length) {
    const m = await mcOwnersOf(rows.map((r) => [r.__l, r.__k]));
    for (const r of rows) r.__ow = m.get(`${r.__l}|${r.__k}`) || "";
  } else if (rows.length) {
    try {
      const hs = (await pool.query(`SELECT src_key, lower(assigned_to) AS e FROM mc_call_leads WHERE src = 'bales' AND src_key = ANY($1::text[]) AND dup_of IS NULL AND COALESCE(assigned_to,'') <> ''`, [rows.map((r) => `${r.__l}|${r.__k}`)])).rows;
      if (hs.length) {
        const nm = new Map((await listUsers().catch(() => [])).filter((u) => u && u.email).map((u) => [String(u.email).toLowerCase(), u.name || u.email]));
        const m = new Map(hs.map((h) => [h.src_key, nm.get(h.e) || h.e]));
        for (const r of rows) { const v = m.get(`${r.__l}|${r.__k}`); if (v) r.__mc = v; }
      }
    } catch (e) { console.warn("[mcBales] MOCHICALL の担当を読めませんでした（kinbot の割り振りだけで出します）", e.message); }
  }
  const total = Number((await totalP).rows[0].count);
  return { total, rows };
}
// SF の絞り込みの選択肢：商談の無いリードの状況ごとの件数と、商談あり（受注・失注・進行中）・SF に無いの件数（2026-11-22）
export async function mcBalesSfValues(listKey) {
  if (!pool) return { leads: [], won: 0, lost: 0, open: 0, none: 0 }; await ensureMcBales(); await mcBalesFactsCheck(); const T = balesT();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return { leads: [], won: 0, lost: 0, open: 0, none: 0 };
  const sn = `COALESCE((sf->'sum'->>'n')::int,0)`;
  const lP = factsQ(T === "mochica_bales_facts", `SELECT sf->'sum'->>'status' AS v, count(*) AS n FROM ${T} WHERE list_key=$1 AND run_at=$2 AND dup_of IS NULL AND NOT ${BALES_MCU} AND ng IS NOT TRUE AND NOT ${BALES_OUT} AND ${sn} = 0 AND COALESCE(sf->'sum'->>'status','') <> '' GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 40`, [listKey, l.run_at]);
  const cP = factsQ(T === "mochica_bales_facts", `SELECT
      count(*) FILTER (WHERE ${sn} > 0 AND COALESCE(sf->'sum'->>'won','') = 'true') AS won,
      count(*) FILTER (WHERE ${sn} > 0 AND COALESCE(sf->'sum'->>'won','') <> 'true' AND COALESCE(sf->'sum'->>'lost','') = 'true') AS lost,
      count(*) FILTER (WHERE ${sn} > 0 AND COALESCE(sf->'sum'->>'won','') <> 'true' AND COALESCE(sf->'sum'->>'lost','') <> 'true') AS open,
      count(*) FILTER (WHERE ${sn} = 0 AND COALESCE(sf->'sum'->>'status','') = '') AS none
    FROM ${T} WHERE list_key=$1 AND run_at=$2 AND dup_of IS NULL AND NOT ${BALES_MCU} AND ng IS NOT TRUE AND NOT ${BALES_OUT}`, [listKey, l.run_at]);
  const [lq, cq] = await Promise.all([lP, cP]);   // 2つの集計を同時に流す（2026-12-01）
  const leads = lq.rows.map((r) => ({ v: r.v, n: Number(r.n) })); const c = cq.rows[0] || {};
  return { leads, won: Number(c.won || 0), lost: Number(c.lost || 0), open: Number(c.open || 0), none: Number(c.none || 0) };
}
// リードの出どころごとの件数（リスト管理の「出どころ」のカード）。出どころの無いリードは「-」
export async function mcBalesSources(listKey, { col = "", val = null } = {}) {
  if (!pool) return []; await ensureMcBales(); await mcBalesFactsCheck(); const T = balesT();
  // col・val を付けると、その人（所有者）のリードだけで数える。val が空文字なら未割り振り（2026-11-23 田中さん「メンバーを選んだらリードソース別のカード」）
  const args = [listKey]; let who = "";
  if (col && val != null) { args.push(String(col).slice(0, 80), String(val)); who = ` AND COALESCE(${colX(col, "$2", "r.")},'') = $3`; }
  //   残りの架け先（active）は、メンバー別のカード・かけるリストの内訳と同じ決まり（今日かけるリストに入れてよい会社＝bCanCall）で数える（2026-12-07。前はステージだけで見ていた）
  const stgSel = `, count(*) FILTER (WHERE ${bCanCall()}) AS active, count(*) FILTER (WHERE ${BALES_STG.nurture.replace(/data->>/g, "r.data->>")}) AS nurture`;
  const base = `FROM ${T} r JOIN mochica_bales_lists l ON l.list_key=r.list_key AND l.run_at=r.run_at WHERE r.list_key=$1 AND r.dup_of IS NULL AND NOT ${BALES_MCU} AND ng IS NOT TRUE AND NOT ${BALES_OUT}${who}`;
  //   conn＝担当者と話せた件数（SFリードソースの行にも接続率・接続からのアポ率を出す：2026-12-02）
  const more = (x) => ({ ...apoOf(x), conn: Number(x.conn || 0), active: Number(x.active || 0), nurture: Number(x.nurture || 0) });
  //   自分のリードソースが無い行は、取り込みに付けたリードソース名で数える（2026-11-27。付けていなければ今までどおり「-」）
  //   名前のある出どころと、出どころの無い件数は別の集計なので、同時に流す（2026-12-01）
  const [nq, nrq] = await Promise.all([factsQ(T === "mochica_bales_facts", `SELECT v, count(*) AS n, ${BAPO_SEL}, ${BCONN_SEL}${stgSel} ${base.replace("WHERE", ", LATERAL (SELECT DISTINCT x AS v FROM unnest(ARRAY[" + BALES_SRC_COLS.replace(/data->>/g, "r.data->>") + ", CASE WHEN " + SRC_BLANK("r.") + " THEN NULLIF(l.lead_source,'') END]) x WHERE COALESCE(x,'') <> '') s WHERE")} GROUP BY v ORDER BY 2 DESC, 1 LIMIT 200`, args),
    factsQ(T === "mochica_bales_facts", `SELECT count(*) AS n, ${BAPO_SEL}, ${BCONN_SEL}${stgSel} ${base} AND ${SRC_BLANK("r.")} AND COALESCE(l.lead_source,'') = ''`, args)]);
  const named = nq.rows.map((x) => ({ v: x.v, n: Number(x.n), ...more(x) }));
  const nr = nrq.rows[0]; const none = Number(nr.n);
  return none ? [...named, { v: "-", n: none, ...more(nr) }] : named;
}
// MOCHICALL へ引き継ぐナーチャリング（2026-11-25 福井さん「ジャッジ・コネクト情報・営業フォロー・次回アクション設定のリードは
//   すべて MOCHICALL でも引き継ぐ」）：主のリストのいまの取り込みのうち、リサイクル・アーカイブ以外で、
//   ステージがジャッジかコネクト情報（獲得）、または最終架電結果が営業フォロー・資料送付、または終わっていない次回アクションがあるもの。
//   お断り・アポ獲得も含める（福井さん決定）。重複でまとめた行と MOCHICA ユーザーは、ほかの表と同じく省く（かける相手ではないため）。
//   所有者は表と同じく kinbot の割り振りを先に見る。中身（data）は丸ごと返さず、引き継ぐのに要る項目だけにする（10分ごとに読むので軽くする）。
//   next_at＝終わっていない次回アクションのいちばん早い日時（無ければ null）
//   2026-11-26 福井さん「今週は移行期間。週末に BALES のコネクト情報獲得とジャッジを丸ごと MOCHICALL へ（所有者の担当のまま）」：
//   引き継ぐのはステージがジャッジかコネクト情報（獲得）のものだけにした（営業フォロー・次回アクションだけのものは、手持ち300件の補充で配る）
//   2026-11-30 福井さん「BALES のナーチャリングは全件 SHOBO のリストに移行」：移行期間が終わったので、11/25 と同じ範囲
//   （ジャッジ・コネクト情報・営業フォロー・資料送付・終わっていない次回アクション）に戻した
export async function mcNurtureTargets(listKey, col) {
  if (!pool) return []; await ensureMcBales();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l || !l.run_at) return [];
  const na = (i) => `r.data->>('nextActions.' || ${i} || '.reservedAt')`;
  return (await pool.query(`SELECT r.row_key, ${colX(col, "$3", "r.")} AS owner, r.hot, r.sf->'lead'->>'id' AS lid,
      r.data->>'companyName' AS company, COALESCE(NULLIF(r.data->>'companyTel1',''), r.data->>'personalTel') AS phone, r.data->>'targetName' AS person,
      r.data->>'lastLeadStageName' AS stage, r.data->>'callResult' AS cres,
      (SELECT min(CASE WHEN ${na("i")} ~ '^\\d{4}-\\d{2}-\\d{2}T' THEN (${na("i")})::timestamptz END) FROM generate_series(0, 29) i
        WHERE COALESCE(r.data->>('nextActions.' || i || '.isDone'), 'false') <> 'true') AS next_at
    FROM mochica_bales_rows r WHERE r.list_key=$1 AND r.run_at=$2 AND r.dup_of IS NULL AND NOT ${BALES_MCU}
      AND ${BST.replace(/data/g, "r.data")} !~ '(アーカイブ|リサイクル)'
      AND (${BST.replace(/data/g, "r.data")} ~ '(ジャッジ|コネクト情報)' OR ${BCR.replace(/data/g, "r.data")} ~ '(営業フォロー|資料送付)'
        OR EXISTS (SELECT 1 FROM generate_series(0, 29) i WHERE ${na("i")} ~ '^\\d{4}-\\d{2}-\\d{2}T'
          AND COALESCE(r.data->>('nextActions.' || i || '.isDone'), 'false') <> 'true'))`, [listKey, l.run_at, col])).rows;
}
export async function mcBalesValues(listKey, col, { stg = "", blank = false } = {}) {
  if (!pool) return []; await ensureMcBales(); await mcBalesFactsCheck(); const T = _factsOn && balesFactHas(col) ? "mochica_bales_facts" : "mochica_bales_rows";
  // stg（ステージ別）を付けると、その分だけ数える（メンバー別の「残りの架け先」＝active）
  return (await factsQ(T === "mochica_bales_facts", `SELECT ${colX(col, "$2", "r.")} AS v, count(*) AS n, ${BAPO_SEL}, ${BCONN_SEL}, ${BHOT_SEL} FROM ${T} r JOIN mochica_bales_lists l ON l.list_key=r.list_key AND l.run_at=r.run_at
    WHERE r.list_key=$1 AND r.dup_of IS NULL AND ${stgVis(stg)} AND COALESCE(${colX(col, "$2", "r.")},'') <> '' GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 60`, [listKey, String(col).slice(0, 80)])).rows.map((r) => ({ v: r.v, n: Number(r.n), ...apoOf(r), conn: Number(r.conn || 0), ...hotOf(r) }));
}
// その項目が空のもの（所有者がいない＝未割り振り）の件数（2026-11-23 田中さん「未割り振りのカードを」）
export async function mcBalesBlankCount(listKey, col, { stg = "", full = false } = {}) {
  if (!pool) return 0; await ensureMcBales(); await mcBalesFactsCheck(); const T = _factsOn && balesFactHas(col) ? "mochica_bales_facts" : "mochica_bales_rows";
  const x = (await factsQ(T === "mochica_bales_facts", `SELECT count(*) AS n, ${BAPO_SEL}, ${BCONN_SEL}, ${BHOT_SEL} FROM ${T} r JOIN mochica_bales_lists l ON l.list_key=r.list_key AND l.run_at=r.run_at
    WHERE r.list_key=$1 AND r.dup_of IS NULL AND ${stgVis(stg)} AND COALESCE(${colX(col, "$2", "r.")},'') = ''`, [listKey, String(col).slice(0, 80)])).rows[0];
  return full ? { n: Number(x.n), ...apoOf(x), conn: Number(x.conn || 0), ...hotOf(x) } : Number(x.n);
}
// ステージ別の件数（ナーチャリング・リサイクル・アーカイブ・残りの架け先）
export async function mcBalesStages(listKey, { col = "", val = null } = {}) {
  if (!pool) return {}; await ensureMcBales(); await mcBalesFactsCheck();
  const fx = _factsOn && (!col || balesFactHas(col)); const T = fx ? "mochica_bales_facts" : "mochica_bales_rows";
  //   total_conn＝担当者と話せた件数（段で見るの主のリストのカードに、接続率・接続からのアポ率を出すため：2026-12-02）
  const sel = Object.entries(BALES_STG).map(([k, c]) => { const cc = c.replace(/data->>/g, "r.data->>"); return `count(*) FILTER (WHERE ${cc}) AS ${k}, count(*) FILTER (WHERE ${cc} AND ${BAPO}) AS ${k}_apo, count(*) FILTER (WHERE ${cc} AND ${BCALLED}) AS ${k}_called, count(*) FILTER (WHERE ${cc} AND ${BCONN}) AS ${k}_conn`; }).join(", ") + `, count(*) FILTER (WHERE ${BAPO}) AS total_apo, count(*) FILTER (WHERE ${BCALLED}) AS total_called, count(*) FILTER (WHERE ${BCONN}) AS total_conn`
    // ホット度ごと（すべてのリードの隣のカード）（2026-11-23 田中さん）。コールドは判定前も含む（表の「コールドだけ」と同じ）
    + Object.entries({ hot: "r.hot >= 3", warm: "r.hot = 2", cold: "COALESCE(r.hot,0) <= 1" }).map(([k, c]) => `, count(*) FILTER (WHERE ${c}) AS h_${k}, count(*) FILTER (WHERE ${c} AND ${BAPO}) AS h_${k}_apo, count(*) FILTER (WHERE ${c} AND ${BCALLED}) AS h_${k}_called, count(*) FILTER (WHERE ${c} AND ${BCONN}) AS h_${k}_conn`).join("")
    // 追いかけリスト（2026-11-27 福井さん）：メンバーの画面のカード。1人分を見るときだけ数える（全員分だと重いため）
    //   件数だけ（アポ率は出さない。同じ式を何度も数えると重くなるため）
    + (col && val != null ? `, count(*) FILTER (WHERE ${followListSql("r.", fx)}) AS followup` : "")
    // 持ち（リサイクル・アーカイブ以外）のうち、かけるリストに入らない会社（2026-12-07 福井さん「かけるリストと残りの架け先の件数が合わない」）：
    //   2026-12-14 から、かけるリスト＝bCanCall（流れの判定を含む）。持ち＝かけるリスト＋かけるリストに入らない会社、になるように
    //   入らない理由を重ならない2つ（SF の状態がアーカイブ／リサイクル→かけるリストの条件外）に分けて数える（2026-12-23 アポ済み・お断りでは外さなくなった。商談の予定は、件数用の写しに商談日が無いので条件外に含める）
    + (col && val != null ? (() => { const cl = BALES_STG.call.replace(/data->>/g, "r.data->>"), can = bCanCall();
      return `, count(*) FILTER (WHERE ${cl} AND NOT (${can})) AS cant`
        + `, count(*) FILTER (WHERE ${cl} AND NOT (${can}) AND COALESCE(r.sf->'sum'->>'status','') ~ '(アーカイブ|リサイクル)') AS cant_sf`
        //   かけるリストの条件外（流れの判定。最近かけた・必須の証拠・採用人数・商談の予定など。2026-12-14）：上に当たらず外れた会社
        + `, count(*) FILTER (WHERE ${cl} AND NOT (${can}) AND COALESCE(r.sf->'sum'->>'status','') !~ '(アーカイブ|リサイクル)') AS cant_flow`; })() : "");
  //   アーカイブの中のカードの分は別の集計なので、先に流し始めておく（順に流すと2本分待たせる）（2026-12-01）
  const hP = factsQ(fx, `SELECT count(*) AS n, ${BAPO_SEL} FROM ${T} r JOIN mochica_bales_lists l ON l.list_key=r.list_key AND l.run_at=r.run_at WHERE r.list_key=$1 AND r.dup_of IS NULL AND ${BALES_HID}${col && val != null ? ` AND COALESCE(${colX(col, "$2", "r.")},'') = $3` : ""}`, col && val != null ? [listKey, String(col).slice(0, 80), String(val)] : [listKey]).catch(() => ({ rows: [{}] }));
  const r = (await factsQ(fx, `SELECT ${sel}, count(*) AS total FROM ${T} r JOIN mochica_bales_lists l ON l.list_key=r.list_key AND l.run_at=r.run_at WHERE r.list_key=$1 AND r.dup_of IS NULL AND NOT ${BALES_MCU} AND ng IS NOT TRUE AND NOT ${BALES_OUT}${col && val != null ? ` AND COALESCE(${colX(col, "$2", "r.")},'') = $3` : ""}`, col && val != null ? [listKey, String(col).slice(0, 80), String(val)] : [listKey])).rows[0] || {};
  const o = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)]));
  // その人のかけるリストに追加した会社（ほかのリストの会社）も、その人の件数に足す（2026-11-25 福井さん）。表（mcBalesRows）と同じ数え方。added＝その件数
  //   2026-12-07：ほかのリストの会社は、担当の総数（300件の上限・mcOwnedAll）と同じ集まりにした
  //   （担当の名前が付いた会社＋担当が空で渡した印のある会社）。前は渡した印のある会社だけを数えていたので、
  //   SF リードから補充で配った会社などが、上限には数えられているのに、かけるリストの件数と表には出ていなかった。
  //   担当の名前で引く分と渡した印で引く分は、OR でまとめずに別々に読んで足す（mcOwnedAll と同じ。OR だと全部の行を読むため）
  if (col && isOwnCol(col) && val != null && String(val) !== "" && listKey === await mcBalesMainKey()) {
    const lj = `JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.list_key <> $1 AND l.status IS DISTINCT FROM 'running'`;
    const vis = `r.dup_of IS NULL AND NOT ${BALES_MCU} AND r.ng IS NOT TRUE AND NOT ${BALES_OUT}`;
    const a = (await factsQ(fx, `SELECT ${sel}, count(*) AS total FROM (
        SELECT r.* FROM ${T} r ${lj} WHERE r.assign_name = $2 AND ${vis}
        UNION ALL
        SELECT r.* FROM mochica_bales_handoff h JOIN ${T} r ON r.list_key = h.list_key AND r.row_key = h.row_key ${lj}
          WHERE h.member = $2 AND COALESCE(r.assign_name,'') = '' AND ${vis}) r`, [listKey, String(val)])
      .catch((e) => { console.warn("[mcBales] かけるリストに追加した会社を数えられませんでした", e.message); return { rows: [{}] }; })).rows[0] || {};
    for (const [k, v] of Object.entries(a)) o[k] = (o[k] || 0) + Number(v || 0);
    o.added = Number(a.total || 0);
  }
  //   残りの架け先＝かけるリスト−かけられない会社（足すとかけるリストになるように、引き算で出す）。cant_apo＝アポ済み（call_apo と同じ）
  if (o.cant != null) { o.can = (o.call || 0) - o.cant; }
  // アーカイブの中のカードの分も、アーカイブの件数に足す（kinbot の中ではアーカイブ扱い）
  const h = (await hP).rows[0] || {};
  o.archive = (o.archive || 0) + Number(h.n || 0); o.archive_apo = (o.archive_apo || 0) + Number(h.apo || 0); o.archive_called = (o.archive_called || 0) + Number(h.called || 0);
  return o;
}
// Bales のリストを消す（画面の「消す」から。リストと、その行を全部）（2026-11-15 田中さん「消せるように」）
// ===== リスト管理の5段（2026-11-27 福井さん「生リード → 統合リード → 温度 → ステージ → メンバー別」）=====
//   生リード＝取り込み1回ごとのまとまり（Bales・CSV・SF）。統合リード＝それを会社名の鍵・電話の末尾10けたで1件にまとめたもの。
//   温度とステージは統合リードを分けたものなので、どちらも合計が統合リードと同じになる（同じ行の集まりを、重ならない条件で分ける）
// 会社名の鍵（server/mcseg.js の ckeyOf と同じ形。db.js から mcseg.js を読むと読み込みが輪になるので、同じ式をここにも置く）
//   （2026-12-10 mcmodel_company.js は何も読み込まないので輪にならない。会社名の入口に一本化。結果は前と同じ）
const uniCkey = (name) => companyKeyOf(name);
// 電話の末尾10けた（mcmodel_phone.js の PhoneNumber.tail10）。0000000000 のような仮の番号で別の会社どうしがまとまらないよう、同じ数字だけのものは使わない。
//   2026-12-10 から +81 形式も 0 始まりにそろえ、9 桁の番号も対象にする（前は 10 桁以上だけ・+81 はそのまま末尾10けた）。まとまる向きにしか変わらないので、別の会社がまとまる心配は小さい
const uniTel = (v) => phoneTail10(v);
// ステージの段（下段）：ナーチャリング＝コネクト情報（獲得）・ジャッジ・営業フォロー・資料送付。MOCHICAユーザー・アプローチ禁止・対象外は
//   いまのステージ別と同じくアーカイブに入れる。どれでもないもの（新規・担当者未接触など）は「そのほか」にして、合計を統合リードとそろえる。
//   いまの BALES_STG.nurture（今日かけるリストやメンバー別で使っている）は変えず、この段だけコネクト情報も足す
const T_NUR = `(${BST} !~ '(アーカイブ|リサイクル)' AND (${BST} ~ '(ジャッジ|コネクト情報)' OR ${BCR} ~ '(営業フォロー|資料送付)'))`;
export const BALES_TIER = {
  nurture: `(NOT ${BALES_HID} AND ${T_NUR})`,
  recycle: `(NOT ${BALES_HID} AND ${BALES_STG.recycle})`,
  archive: `(${BALES_HID} OR ${BALES_STG.archive})`,
  other: `(NOT ${BALES_HID} AND ${BST} !~ '(アーカイブ|リサイクル)' AND NOT ${T_NUR})`,
};
// 自分のリードソースが無い行か（取り込みに付けたリードソース名を使う行）
const SRC_BLANK = (a = "") => `COALESCE(array_to_string(ARRAY[${BALES_SRC_COLS.replace(/data->>/g, `${a}data->>`)}], ''), '') = ''`;
// 統合リードの控え（mochica_bales_uni）を、取り込みが変わったときだけ作り直す。同時に頼まれても1回だけ作る
const UNI_MAX_AGE = 30 * 60 * 1000;   // 重複のまとめ・取り込み直しのほかに、30分たったら念のため作り直す
let _uniBusy = null;
export async function mcBalesUniEnsure() {
  if (!pool) return null; await ensureMcBales(); await mcBalesFactsCheck();
  //   会社の番号で作るとき（段階2・フラグが新）は、夜の番号付けが終わった時刻も印に入れる（番号が変わったら作り直す）。旧のときの印は前と同じ
  //   読み込みは、ここ（統合リード）だけで使うので、ここで（mccompanylink.js は何も読み込まないので輪にならない。2回目からは読み込み済みのものが返る）
  const { companyReadMode, groupByCompany } = await import("./mccompanylink.js");
  const coMode = companyReadMode() === "company";
  const coAt = coMode ? ((await pool.query(`SELECT made_at FROM mc_rebuild_check WHERE id = 2`).catch(() => ({ rows: [] }))).rows[0] || {}).made_at : null;
  const sig = (await pool.query(`SELECT COALESCE(string_agg(list_key || '@' || COALESCE(run_at::text,'') || '#' || COALESCE(count,0), '|' ORDER BY list_key), '') AS s FROM mochica_bales_lists WHERE status IS DISTINCT FROM 'running'`)).rows[0].s
    + (coMode ? `|company@${coAt ? new Date(coAt).toISOString() : ""}` : "");
  const cur = (await pool.query(`SELECT sig, made_at, raw, uni FROM mochica_bales_uni_sig WHERE id=1`)).rows[0];
  if (cur && cur.sig === sig && Date.now() - new Date(cur.made_at).getTime() < UNI_MAX_AGE) return cur;
  //   取り込みが変わっていない（印が同じ）のに30分たっただけのときは、前の控えのまま返して待たせず、裏で作り直す（2026-12-01 福井さん「表示を0.5秒以内に」）
  const soft = !!cur && cur.sig === sig;
  if (_uniBusy) return soft ? cur : _uniBusy;
  _uniBusy = (async () => {
    const main = await mcBalesMainKey(); const T = balesT();   // 会社名と電話だけ読めばよいので、細い写しがあればそちらで読む
    //   会社の番号で作るときは、行の番号（段階1）から会社の番号（mc_company_row）を引く。細い写しには行の番号が無いので、元の表から番号だけ引く
    const coJoin = !coMode ? "" : T === "mochica_bales_facts"
      ? `LEFT JOIN mochica_bales_rows ri ON ri.list_key = r.list_key AND ri.row_key = r.row_key LEFT JOIN mc_company_row cr ON cr.row_id = ri.id`
      : `LEFT JOIN mc_company_row cr ON cr.row_id = r.id`;
    // 残す行の順：主のリスト（Bales の全部）→ ほかの Bales → CSV・SF。同じ種類の中は新しい取り込みを先に
    const rows = (await pool.query(`SELECT r.list_key, r.row_key, COALESCE(r.data->>'companyName', r.data->>'company_name', '') AS co,
        COALESCE(NULLIF(r.data->>'companyTel1',''), NULLIF(r.data->>'company_tel1',''), r.data->>'personalTel', '') AS tel${coMode ? ", cr.company_id::text AS cid" : ""}
      FROM ${T} r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at ${coJoin}
      WHERE l.status IS DISTINCT FROM 'running'
      ORDER BY (l.list_key = $1) DESC, (COALESCE(l.src,'') NOT IN ('csv','sf')) DESC, l.run_at DESC NULLS LAST, (r.dup_of IS NULL) DESC, r.seq`, [main])).rows;
    let find;
    if (coMode) {
      // 会社の番号ごとに1社（支店・グループ会社は分けたまま）。番号のまだ無い行は、今までどおり会社名の鍵か電話でつなぐ（mccompanylink.js）
      const root = groupByCompany(rows.map((r) => ({ cid: r.cid, ck: uniCkey(r.co), tel: uniTel(r.tel) })));
      find = (i) => root[i];
    } else {
      // 会社名の鍵か電話のどちらかが同じなら同じ会社（つながったものは全部1つに）。先に出た行が残る
      const par = rows.map((_, i) => i); find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
      const seen = new Map();
      rows.forEach((r, i) => { const ks = []; const ck = uniCkey(r.co); if (ck.length >= 2) ks.push("c" + ck); const t = uniTel(r.tel); if (t) ks.push("t" + t);
        for (const k of ks) { if (!seen.has(k)) { seen.set(k, i); continue; } const a = find(seen.get(k)), b = find(i); if (a !== b) { if (a < b) par[b] = a; else par[a] = b; } } });
    }
    const size = new Map(); rows.forEach((_, i) => { const g = find(i); size.set(g, (size.get(g) || 0) + 1); });
    const reps = rows.map((r, i) => [r, i]).filter(([, i]) => find(i) === i);
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`DELETE FROM mochica_bales_uni`);
      for (let i = 0; i < reps.length; i += 5000) { const ch = reps.slice(i, i + 5000);
        await c.query(`INSERT INTO mochica_bales_uni (list_key, row_key, grp_n) SELECT * FROM unnest($1::text[], $2::text[], $3::int[]) ON CONFLICT DO NOTHING`, [ch.map(([r]) => r.list_key), ch.map(([r]) => r.row_key), ch.map(([, j]) => size.get(j) || 1)]); }
      await c.query(`INSERT INTO mochica_bales_uni_sig (id, sig, made_at, raw, uni) VALUES (1, $1, now(), $2, $3) ON CONFLICT (id) DO UPDATE SET sig = EXCLUDED.sig, made_at = EXCLUDED.made_at, raw = EXCLUDED.raw, uni = EXCLUDED.uni`, [sig, rows.length, reps.length]);
      await c.query("COMMIT");
    } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
    return { sig, made_at: new Date(), raw: rows.length, uni: reps.length };
  })().finally(() => { _uniBusy = null; });
  if (soft) { _uniBusy.catch((e) => console.warn("[mcBales] 統合リードの控えを作り直せませんでした（前の控えを使い続けます）:", e.message)); return cur; }
  return _uniBusy;
}
// 5段の件数。温度・ステージは統合リードと同じ行の集まりで数える
export async function mcBalesTiers() {
  if (!pool) return null; await ensureMcBales();
  const meta = await mcBalesUniEnsure(); const T = balesT();
  //   段ごとに アポ・架電・担当接続（_conn）を数える（2026-12-02 福井さん「コールからのアポ率・接続率・接続からのアポ率をすべての段で」）。
  //   段の条件（温度・ステージ）を先に書くので、担当接続の式はその段の行でだけ調べる（1行に1つの温度・1つのステージ）。
  //   式を1行1回にまとめる形（LATERAL）も試したが、3万件で速さが変わらなかったので、読みやすいこの形にした（dev/mcbales_rates_test.mjs）
  const apoSel = (k, c) => `count(*) FILTER (WHERE ${c}) AS ${k}, count(*) FILTER (WHERE ${c} AND ${BAPO}) AS ${k}_apo, count(*) FILTER (WHERE ${c} AND ${BCALLED}) AS ${k}_called, count(*) FILTER (WHERE ${c} AND ${BCONN}) AS ${k}_conn`;
  const parts = [["h_hot", "r.hot >= 3"], ["h_warm", "r.hot = 2"], ["h_cold", "COALESCE(r.hot,0) <= 1"], ...Object.entries(BALES_TIER).map(([k, c]) => [`s_${k}`, c.replace(/data->>/g, "r.data->>")])]
    .map(([k, c]) => apoSel(k, c)).join(", ");
  //   統合リード・架けるリスト・取り込みごとの3つは別々の集計なので、同時に流す（順に流すと3本分待たせる）（2026-12-01 福井さん「表示を0.5秒以内に」）
  const tP = factsQ(T === "mochica_bales_facts", `SELECT count(*) AS total, ${BAPO_SEL}, ${BCONN_SEL}, ${parts}, count(*) FILTER (WHERE r.hot IS NULL) AS h_yet, count(*) FILTER (WHERE ${BALES_HID.replace(/data->>/g, "r.data->>")}) AS hid
    FROM mochica_bales_uni u JOIN ${T} r ON r.list_key = u.list_key AND r.row_key = u.row_key JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at`);
  //   取り込みごとの率（生リードのカード）：主のリストのカード（mcBalesStages の total_）と同じく、重複・MOCHICAユーザー・アプローチ禁止・対象外を省いた行で数える
  //   （カードに「〜を省いた」と書いてあるので、率もその残りで出す）
  const RS = `r.dup_of IS NULL AND NOT ${BALES_HID}`;
  const perP = factsQ(T === "mochica_bales_facts", `SELECT l.list_key, count(*) AS raw, count(u.row_key) AS kept, count(*) FILTER (WHERE ${SRC_BLANK("r.")}) AS src_blank,
      count(*) FILTER (WHERE ${RS} AND ${BAPO}) AS apo, count(*) FILTER (WHERE ${RS} AND ${BCALLED}) AS called, count(*) FILTER (WHERE ${RS} AND ${BCONN}) AS conn
    FROM ${T} r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at
    LEFT JOIN mochica_bales_uni u ON u.list_key = r.list_key AND u.row_key = r.row_key
    WHERE l.status IS DISTINCT FROM 'running' GROUP BY l.list_key`);
  tP.catch(() => {}); perP.catch(() => {});   // 先に片方が失敗しても、もう片方の失敗が「受け取り手なし」にならないように（失敗は下の await で投げる）
  // 架けるリスト（2026-11-30 福井さん「MQL・かけられる・ICP 適合をまとめて架けるリストに。段で見るの総合リードも架けるリストに」）：
  //   統合リードのうち、流れ（server/mcflow.js）で架けるリストまで進んだ行。温度・ステージも同じ行の集まりで数え、mql に入れて返す（名前は前の画面に合わせて残す）。
  //   外す条件は切り口タブの「条件を直す」で管理者が選ぶ。アーカイブ・リサイクル・お断りなどを外すと、ナーチャリング・リサイクル・アーカイブの数は小さくなる（前に段3で数えたときと同じ）。
  //   流れの印（mc_flow_rows）は流れの画面・今日の100件で数え直している。6時間より古ければ数え直しを頼む（待たずに今の印で数える）
  let mql = null;
  try {
    await ensureMcFlowRows(); await mcFlowFresh();
    const fm = (await pool.query(`SELECT made_at FROM mc_flow_meta WHERE id=1`)).rows[0];
    const ct = (await factsQ(T === "mochica_bales_facts", `SELECT count(*) AS total, ${BAPO_SEL}, ${BCONN_SEL}, ${parts}, count(*) FILTER (WHERE r.hot IS NULL) AS h_yet
      FROM mochica_bales_uni u JOIN mc_flow_rows fr ON fr.list_key = u.list_key AND fr.row_key = u.row_key AND fr.st >= ${FLOW_KAKERU}
      JOIN ${T} r ON r.list_key = u.list_key AND r.row_key = u.row_key JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at`)).rows[0] || {};
    mql = { ...Object.fromEntries(Object.entries(ct).map(([k, v]) => [k, Number(v || 0)])), made_at: fm ? fm.made_at : null };
  } catch (e) { console.warn("[mcBales] MQL 適合リストを数えられませんでした（統合リードだけ出します）", e.message); }
  const t = (await tP).rows[0] || {};
  const o = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Number(v || 0)]));
  // 取り込みごと：生の件数・統合リードに残った件数・自分のリードソースが無い件数（取り込みのリードソース名を使う行）
  const per = (await perP).rows.map((x) => ({ list_key: x.list_key, raw: Number(x.raw), kept: Number(x.kept), src_blank: Number(x.src_blank), apo: Number(x.apo), called: Number(x.called), conn: Number(x.conn) }));
  const raw = per.reduce((a, x) => a + x.raw, 0);
  return { ...o, raw, merged: Math.max(0, raw - o.total), per, made_at: meta && meta.made_at, mql };
}
// 架けるリスト・温度を、所有者ごとに分けた件数（2026-12-01 福井さん「ナーチャリングのメンバーごとに見るの画面を、温度とかけるリストにも」）。
//   段で見るのカードと同じ行の集まり（統合リード、call のときはそのうち流れで架けるリストまで進んだ行）を、所有者（kinbot の割り振り → 無ければ BALES の所有者）で数える。
//   v が空＝未割り振り。表（mcBalesRows の uni・hot・col/val）で開いたときと同じ数になるよう、同じ式で数える
export async function mcBalesTierMembers(col, { hot = "", call = true } = {}) {
  if (!pool) return null; await ensureMcBales(); await mcBalesUniEnsure();
  const HW = { hot: "r.hot >= 3", warm: "r.hot = 2", cold: "COALESCE(r.hot,0) <= 1" };
  if (call) await ensureMcFlowRows();
  const fr = call ? `JOIN mc_flow_rows fr ON fr.list_key = u.list_key AND fr.row_key = u.row_key AND fr.st >= ${FLOW_KAKERU}` : "";
  const rows = (await pool.query(`SELECT COALESCE(${colX(col, "$1", "r.")}, '') AS v, count(*) AS n, ${BAPO_SEL}, ${BCONN_SEL}
    FROM mochica_bales_uni u ${fr} JOIN mochica_bales_rows r ON r.list_key = u.list_key AND r.row_key = u.row_key JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at
    WHERE ${HW[hot] || "TRUE"} GROUP BY 1 ORDER BY 2 DESC LIMIT 300`, [String(col).slice(0, 80)])).rows.map((x) => ({ v: x.v, n: Number(x.n), ...apoOf(x), conn: Number(x.conn || 0) }));
  const blank = rows.find((x) => x.v === "") || { v: "", n: 0, apo: 0, called: 0, conn: 0 };
  const sum = (k) => rows.reduce((a, x) => a + x[k], 0);
  return { items: rows.filter((x) => x.v !== ""), blank, total: { n: sum("n"), apo: sum("apo"), called: sum("called"), conn: sum("conn") } };
}
// 取り込みのリードソース名を変える（空にすると、付けていない状態に戻す）
export async function mcBalesSetLeadSource(listKey, name) {
  if (!pool) return null; await ensureMcBales();
  const v = String(name || "").replace(/[\r\n\t]/g, " ").trim().slice(0, 80) || null;
  const r = await pool.query(`UPDATE mochica_bales_lists SET lead_source = $2 WHERE list_key = $1 RETURNING list_key, lead_source`, [String(listKey), v]);
  return r.rows[0] || null;
}
export async function mcBalesDelete(listKey) {
  if (!pool) return 0; await ensureMcBales();
  const r = await pool.query(`DELETE FROM mochica_bales_rows WHERE list_key=$1`, [listKey]);
  await pool.query(`DELETE FROM mochica_bales_lists WHERE list_key=$1`, [listKey]);
  return r.rowCount;
}

// 詳しい中身がまだのリード（拡張機能が順に読む）
export async function mcBalesTodo(listKey, limit = 60) {
  if (!pool) return { ids: [], left: 0 }; await ensureMcBales();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return { ids: [], left: 0, none: true };
  const ids = (await pool.query(`SELECT row_key FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2 AND detail_at IS NULL ORDER BY seq LIMIT $3`, [listKey, l.run_at, Math.min(Number(limit) || 60, 300)])).rows.map((r) => r.row_key);
  const c = (await pool.query(`SELECT count(*) FILTER (WHERE detail_at IS NULL)::int AS left, count(*)::int AS all FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2`, [listKey, l.run_at])).rows[0];
  return { ids, left: c.left, all: c.all };
}
export async function mcBalesSetDetail(listKey, items) {
  if (!pool || !items.length) return 0; await ensureMcBales();
  const r = await pool.query(`UPDATE mochica_bales_rows r SET detail=x.d, detail_at=now() FROM jsonb_to_recordset($2::jsonb) AS x(k text, d jsonb) WHERE r.list_key=$1 AND r.row_key=x.k`, [listKey, JSON.stringify(items)]);
  return r.rowCount;
}
export async function mcBalesRow(listKey, rowKey) {
  if (!pool) return null; await ensureMcBales();
  return (await pool.query(`SELECT data, raw, detail, detail_at, sf, sf_at FROM mochica_bales_rows WHERE list_key=$1 AND row_key=$2`, [listKey, rowKey])).rows[0] || null;
}

// 会社まとめの「MOCHICALL で掛けた履歴」：Bales の行・SF のリード・会社名のどれかで当たる架電を新しい順に（2026-11-20 福井）
//   同じ会社が別のリストから入っていることがあるので、行の印だけでなく SF のリードと会社名でも拾う
export async function mcCompanyCalls(srcKey, sfLeadIds = [], company = "") {
  if (!pool) return [];
  try {
    return (await pool.query(`SELECT g.created_at, g.caller, g.reach, g.outcome, g.reason, g.memo, g.next_at, g.apo_at, c.person
      FROM mc_call_logs g JOIN mc_call_leads c ON c.id = g.lead_id
      WHERE NOT g.undone AND (c.src_key = $1 OR (c.sf_lead_id IS NOT NULL AND c.sf_lead_id = ANY($2::text[])) OR ($3 <> '' AND c.company = $3))
      ORDER BY g.created_at DESC LIMIT 50`, [srcKey, sfLeadIds, company])).rows;
  } catch { return []; }   // MOCHICALL の表がまだ無いときも、会社まとめは開けるように
}

// SF と結びつける：今の取り込みの行（row_key と data）を渡す／結果を書く／進み具合を残す
// 選んだリードをホットな順に並べる（割り振りで偏らないように）
// ===== 今日かけるリスト（2026-11-23 田中さん「かけるリストの左隣に今日かけるリスト。ナーチャリングで次かける日が今日のものを優先、アポ率が3%になる150件を自動で」）=====
//   1人1日1つ作って保存する（その日のうちに中身が入れ替わると、かけている途中で表が変わって困るため）。リサイクル・アーカイブは入れない
//   ① ナーチャリングで次回アクション日（Bales の次のアクションの終わっていない予定）が今日以前 → ② それ以外で次回アクション日が今日以前 → ③ 残りの枠
//   （2026-11-23 田中さん「予定は次回アクション日が、その日以前で設定されているリード」。①②の中は予定日の新しい順）
//   ③は「取れそうな率」（リードソース・過去失注かどうか・ホット度ごとの、これまでのアポ÷架電）を1件ずつ出し、高い順に埋める
//   （はじめは3%に寄せて混ぜていたが、2026-11-23 田中さん「150件の中で MAX のアポ率に」で高い順に変えた）
export const BALES_TODAY_N = 150, BALES_TODAY_MIN = 100;   // 多くて150件・少なくとも100件
// 過去失注の枠（2026-11-24 福井さん「架けるリストには過去失注も含めるように」）：過去失注は 11/23 に全部「未割り振り」へ移したので、
//   本人のリードだけで作ると1件も入らなくなっていた。本人の過去失注＋未割り振りの過去失注から、1人1日この件数まで先に入れる。
//   未割り振りの分は同じ日のほかの人の今日の分と重ならないように配る（1人がこの件数より多く取らない＝みんなに行き渡る）
export const BALES_TODAY_PL = 50;
//   人に足したリストから1日に入れる件数（2026-11-25 福井さん）。足したリストだけで今日の分が埋まらないよう、過去失注の枠と同じ50件にする
export const BALES_TODAY_EXT = 50;
const BALES_TODAY_V = 24;   // 24＝同じ電話番号の会社を、同じ日の今日の分に2回入れない（自分の分の中・ほかの人の今日の分と。約束は残す。mcTelDedupe。2026-12-14 オーナー決定）。23＝新卒媒体の証拠を、MOCHICALL のリードになっていない会社（リスト管理の行）にもその場の照合で付ける（server/mcmust.js enrich。2026-12-11 福井さん）。22＝必須の証拠（新卒媒体の掲載・従業員100名以上・直近30日のお断り。server/mcmust.js）がそろわない会社を補充で配らず、手持ちからも今日の分に入れない（2026-12-11 福井さん）。21＝今日の分は切り出さず、かけるリスト（今日かけられる会社の全部）にする。直近14日以内に動きがあった会社は入れない。今日の分の並び（info.order）を持つ（2026-12-09 福井さん）。20＝20＝SF の Mochica リードの「前回の結果」がアポ獲得（コンバート前）の会社も外す（2026-12-09 福井さん）。19＝SF でアポ獲得済み（商談が進行中・受注でアポ禁の名簿に入った会社）を、まだ MOCHICALL に入っていない BALES の行でも外す（2026-12-09 福井さん）。18＝商談も含めた直近7日の活動（BALES の最終活動・最終架電・MOCHICALL の最終架電）がある会社を今日の分に入れない（2026-12-09 福井さん。server/mctodayout.js の recent）。17＝従業員99名以下・SF のリードがアーカイブの会社も、今日の分に入れない（「かける」の queueOut と同じ。2026-12-07 福井さん「今かけられる企業の数を精緻に」）。16＝「かける」に出ない会社（お客さまの引用・リサイクル待ち・MQL 外・要確認）・アポ禁・今日もうかけた会社を今日の分に入れない。作り直しても、かけ済みの会社は残す（2026-12-07 福井さん）。15＝今日かけられない会社（断られて90日以内・飛ばした・次にかける日が先など）は手持ち300件の枠に数えず、その分を補充で配る。今日の分に「今日かけられる数（usable）」を持つ（2026-12-07 福井さん）。14＝手持ちを300件までにする（超えた分は手持ちの外。担当は消さない）（2026-11-30 福井さん）。13＝流れの段5・段6（ICP B 以上・アポ獲得条件）で今日の100件の枠を決める（2026-11-29 福井さん）。12＝「かける」に出す条件（MQL）で外れる会社を、手持ち300件・今日の100件に入れない（2026-11-27）。11＝本人のコネクト情報獲得を毎日の選び直しで入れ替えず、今日の分に必ず入れる（2026-11-26 福井さん）。10＝BALES の所有者がほかの人の会社を手持ち・補充から外す（2026-11-26 福井さん）。作り方を変えたら上げる（その日の保存が古い作り方なら作り直す）。8＝優先度と人に足したリスト（2026-11-25）
//   9＝手持ち300件から選び方で100件（2026-11-26）。上げ忘れて、朝に前の作り方（過去失注50件の枠＋アポ率の高い順）で作った分が
//   その日ずっと使われ、コールド育成にしても過去失注の多いアポ率の高いリストのままだった（2026-11-26 福井さん）
const jstDay = (t = Date.now()) => new Date(t).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
let _mcTodayInit = false;
async function ensureMcToday() {
  if (!pool || _mcTodayInit) return; _mcTodayInit = true;
  await pool.query(`CREATE TABLE IF NOT EXISTS mochica_bales_today (list_key TEXT, owner_key TEXT, day TEXT, keys JSONB, info JSONB, made_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, owner_key, day))`).catch(() => {});
  // 人に足したリストから入れた分（[[list_key, row_key], …]）（2026-11-25）。keys は主のリストの行だけのまま（今までの読み方を変えないため）
  await pool.query(`ALTER TABLE mochica_bales_today ADD COLUMN IF NOT EXISTS ext JSONB`).catch(() => {});
}
const VIS = `dup_of IS NULL AND NOT ${BALES_MCU} AND ng IS NOT TRUE AND NOT ${BALES_OUT}`;
// 従業員数99名以下を今日の分・手持ち・補充に入れない（2026-11-30 困ったボタン「MOCHICALL のかけるに従業員が少ない企業が入っている」→ 福井さん「99名以下を外す」）。
//   VIS（BALES_OUT）は BALES の従業員数とタグだけを見るので、BALES に人数が無い会社は企業調査（gBiz・公式サイト）で10名と分かっていても残っていた。
//   bemp＝行に書いてある人数（BALES の numberOfEmployees、CSV・SF のリストは「従業員数」）。数字が無いときだけ remp＝MOCHICALL の企業調査の人数を読む。
//   どちらも分からない会社は今までどおり入れる（わからないものは残す）。リスト管理の「対象外」の数え方（BALES_OUT）は変えていない
const EMP_COLS = `COALESCE(NULLIF(r.data->>'numberOfEmployees',''), r.data->>'従業員数') AS bemp,
      CASE WHEN COALESCE(NULLIF(r.data->>'numberOfEmployees',''), r.data->>'従業員数', '') ~ '[0-9]' THEN NULL
        ELSE (SELECT k.research->>'employees' FROM mc_call_leads k WHERE ${leadOfKeys("k", "r.list_key", "r.row_key")} AND COALESCE(k.research->>'employees', '') <> ''
          ORDER BY (k.dup_of IS NULL) DESC, k.id DESC LIMIT 1) END AS remp`;
const empOut = (c) => { const b = empSmall99(c.bemp); return b != null ? b : empSmall99(c.remp) === true; };
const _mcSegCache = new Map();
// ===== 手持ち300件と、今日かける100件の選び方（2026-11-26 福井さん） =====
//   「BALES から MOCHICALL への移行期間。MOCHICALL で配るナーチャリング・ホットは未割り振り・SF リード・過去失注から。
//    週末に BALES のコネクト情報獲得・ジャッジを丸ごと所有者の担当で移し、そのほかは1人300件になるまで埋める。
//    300件から『全力でアポ』『バランス』『コールド育成』のどれかで今日の100件を選ぶ（種類の割合を守る）。選び方は管理者だけが決める」。
//   手持ち＝主のリストで kinbot が割り振った会社（assign_name）＋本人のコネクト情報獲得・ジャッジ＋ほかのリスト（SF・CSV）でその人の担当の会社・その人に渡した会社。
//     BALES の所有者のままの、そのほかの会社は入れない（今週は人が精査している最中のため）
//   補充：件数の目標を持たず（2026-12-10 上限の撤廃）、未割り振り（主のリストで担当が空。過去失注を含む）と SF リード（SF から足したリストで担当が空）から、
//     約束の日 → アポ確率 → 接続率の1本の並びで、まだ今日の分を作っていない人数おきに上から配る（人の間で質をそろえる。server/mcfair.js）。
//     kinbot の担当＝assign_name を付ける。BALES の所有者は変えない。
//     配ったものは mochica_bales_hold に残す（いつ・だれに配ったか）。1人ずつ順に作るので、同じ会社を2人に配らない
//   種類（cat。数えて画面に出すだけ）：ナーチャリング・ホット＝ステージがジャッジかコネクト情報・最終結果が営業フォローか資料送付・終わっていない次回アクションがある・ホット／ウォーム／コールド
//   選び方（全力でアポ・バランス・コールド育成の割合の枠）は 2026-12-10 にやめた（福井さん「割り振り枠の概念はなくしてほしい」）
//   今日の分は200件（2026-12-07 福井さん「今日かけるは100件ではなく200件に」）。日中の補充（mcBalesTodayTopUp）で、残りが少なくなったら足す
//   MC_TODAY_N は試験用（件数の決まりを100件のまま確かめる試験が残っているため）。本番では指定しない
export const TODAY_N = Math.max(1, parseInt(process.env.MC_TODAY_N, 10) || 200);
//   日中の補充：今日かけられる残りが TOPUP_LOW 件を切ったら、残りが TODAY_N 件になるまで足す。1人1日 TOPUP_MAX 回まで（暴走して配り切らないため）
export const TOPUP_LOW = 60, TOPUP_MAX = 4;
let _mcHoldInit = false;
// 手持ちの上限（1人300件）はなくした：2026-12-08 福井さん「上限撤回しろ」で強制（超えた担当を外す・超える追加を断る）を止め、
//   2026-12-10 福井さん「300件上限は撤廃してください」「網羅的に上限撤廃」で、補充の目標の300件と、上限まわりの処理・表示を全部やめた。
//   手持ちの件数で配る・配らない・外すを決める所は、もうどこにも無い
//   今日の分を「手持ちから毎朝100〜200件を切り出す」作り方に戻すスイッチ（2026-12-09 福井さん「毎朝100件を切り出す仕組みはやめる。最適化されたかけるリストを分配し、各メンバーは上から順にかける」）。
//   ふだんは切り出さない（手持ちのうち今日かけられる会社を全部、並べて今日の分にする）。本番で戻すときは環境変数 MC_TODAY_CUT=1。試験で前の作り方を確かめるときにも使う
export const TODAY_CUT = process.env.MC_TODAY_CUT === "1";
async function ensureMcHold() {
  if (!pool || _mcHoldInit) return; _mcHoldInit = true;
  await pool.query(`CREATE TABLE IF NOT EXISTS mochica_bales_hold (list_key TEXT, row_key TEXT, member TEXT, src TEXT, added_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (list_key, row_key))`).catch(() => {});
}
// BALES の所有者がほかの人の会社を見分ける（2026-11-26 福井さん「足立くんが過去に架電している 株式会社都筑製作所 が僕のリストに紛れていた。
//   混乱を招くので、BALES の所有者をそのまま MOCHICALL に移して、ほかの人が架電しないように」）。
//   11/23 に過去失注を kinbot の中で「未割り振り」にしたため、BALES では足立さんの会社でも、300件の補充でほかの人に配られていた。
//   主のリストで所有者の列に「本人以外の名前」が入っている行と、その会社（会社名・SF のリード）を、ほかのリスト（SF リード）でも本人以外のものとして扱う。
//   名前は空白を外して比べる（kinbot の担当名は BALES の書き方に合わせているが、空白の有無だけずれることがあるため）
const spName = (s) => String(s || "").replace(/[\s　]+/g, "");
// 同じ人の所有者の書き方の別名（2026-12-09 福井さん「青山商事が趙のリードなのに趙のリードになっていない」）。
//   BALES の所有者は「趙」（名字だけ）、kinbot で割り振った担当は「趙彩娟」（フルネーム）と、同じ人が2通りで入る。
//   本人の名前は完全に一致する方（趙彩娟）に決まる（mccall.js todayOwnerOf）ので、名字だけの行（趙さんは360件）が
//   「ほかの人の会社」になり、本人が探してもかけられず、今日の分にも入らなかった。
//   名字だけの名前は、その名字で始まる長い名前が、所有者の書き方と kinbot の人の名前を合わせて1つだけのときに、その人の別名とみなす。
//   同じ名字の人が2人いたら当てない（ほかの人の会社をかけるよりは、かけられないほうがよい）。名前は空白を外して比べる。
//   返すのは「空白を外した名前 → 同じ人の名前の集まり（自分も入る）」。別名の無い人は入らない
export function ownerAliasMap(values, people = []) {
  const vs = [...new Set((values || []).map(spName).filter(Boolean))];
  const all = [...new Set([...vs, ...(people || []).map(spName).filter(Boolean)])];
  const out = new Map();
  const add = (a, b) => { const s = out.get(a) || new Set([a]); s.add(b); out.set(a, s); };
  for (const b of vs) {
    const longer = all.filter((x) => x.length > b.length && x.startsWith(b));
    if (longer.length !== 1) continue;
    add(longer[0], b); add(b, longer[0]);
  }
  return out;
}
const ownSame = (a, b) => spName(a) === spName(b);
//   val と同じ人の名前（空白を外したもの）。主のリストの所有者の書き方（kinbot の割り振りを含む）と kinbot の人の名前から作る
async function ownerAliasesOf(listKey, run_at, col, val) {
  const me = spName(val); if (!me) return [];
  const [vals, users] = await Promise.all([
    pool.query(`SELECT DISTINCT ${colX(col, "$3", "r.")} AS v FROM mochica_bales_rows r WHERE r.list_key=$1 AND r.run_at=$2`, [listKey, run_at, String(col).slice(0, 80)]).then((x) => x.rows.map((r) => r.v)),
    listUsers().then((u) => u.map((x) => x && x.name)).catch(() => []),
  ]);
  return [...(ownerAliasMap(vals, users).get(me) || [me])];
}
//   重複でまとめて隠した行のうち、まとめ先の会社の担当を外したもの（2026-12-22）。隠した行には外した印が付かないので、ここで見ないと同じ会社が BALES の元の所有者のままになる
export const MC_FREED_DUP = `(COALESCE(r.assign_name,'') = '' AND r.dup_of IS NOT NULL AND EXISTS (SELECT 1 FROM mochica_bales_rows m
      WHERE m.list_key = r.list_key AND m.row_key = r.dup_of AND (m.assign_name = '${BALES_NONE}' OR m.assign_prev IS NOT NULL)))`;
//   補充で見る「行の持ち主」（2026-12-22 福井さん「自動補充の判定を直して」）。
//   前は BALES の元の所有者をそのまま読んでいたので、担当を外して未割り振りに戻した会社（大沢さんなど）が、補充だけ「ほかの人の会社」のままで、同じ会社の別の行まで配られなかった。
//   ・未割り振りに戻した行（BALES_NONE）は持ち主なし。mcBalesOwnerIndex（手で配る・「かける」）と同じ
//   ・外したあとに配り直した行（assign_prev が残っている）は、いまの担当が持ち主。BALES の元の所有者に戻すと、配った次の作り直しでまた取り上げてしまうため
//   ・所有者を1つにしたあと（server/mcowner.js）は、下の mcOwnedByOthers が正本で見るので、ここでは読まない
const mcRefillOwnSql = (ref) => (ownerOne() ? balesOwnSql("r.", ref)
  : `(CASE WHEN r.assign_name = '${BALES_NONE}' OR btrim(COALESCE(${balesOwnSql("r.", ref)},'')) = '' OR ${MC_FREED_DUP} THEN NULL
      WHEN r.assign_prev IS NOT NULL AND COALESCE(r.assign_name,'') <> '' THEN r.assign_name ELSE ${balesOwnSql("r.", ref)} END)`);
//   x の会社が val 以外の人のものか、を答える関数を返す（export は試験のため。dev/mcownidx_none_test.mjs）
export async function mcOwnedByOthers(listKey, run_at, col, val) {
  //   所有者を1つにしたあとは、正本（同じ会社の番号の行・同じ会社名・同じ SF リード）で見る
  if (ownerOne()) { const idx = await mcBalesOwnerIndex(listKey, col); if (!idx) throw new Error("所有者を読めませんでした"); return (x) => mcOwnedByOther(idx, val, { src: "bales", src_key: `${x.list_key}|${x.row_key}`, company: x.cn, sf_lead_id: x.lid }); }
  await ensureMcHold();
  const BO = mcRefillOwnSql("$3");
  const rows = (await pool.query(`SELECT ${BO} AS bo, r.data->>'companyName' AS cn, r.sf->'lead'->>'id' AS lid FROM mochica_bales_rows r
      WHERE r.list_key=$1 AND r.run_at=$2 AND ${BO} IS NOT NULL`, [listKey, run_at, col])).rows;
  const co = new Set(), lid = new Set();
  const users = await listUsers().then((u) => u.map((x) => x && x.name)).catch(() => []);
  const mine = ownerAliasMap(rows.map((r) => r.bo), users).get(spName(val)) || new Set([spName(val)]);
  const isMine = (bo) => mine.has(spName(bo));
  for (const r of rows) {
    if (isMine(r.bo)) continue;
    const k = normCompanyKey(r.cn || ""); if (k) co.add(k);
    if (r.lid) lid.add(String(r.lid).slice(0, 15));
  }
  // 1行ずつ：主のリストなら行の所有者そのもの、どのリストでも同じ会社・同じ SF リードがほかの人の所有ならほかの人のもの
  return (x) => (x.list_key === listKey && String(x.bo || "").trim() !== "" && !isMine(x.bo))
    || (!!x.lid && lid.has(String(x.lid).slice(0, 15))) || (!!x.cn && co.has(normCompanyKey(x.cn)));
}
// MOCHICALL の「かける」で、ほかの人の会社を出さないための見分け（2026-11-26 福井さん「所有者が大沢 瑛太の 親和電機株式会社 が福井の架電リストに出てきた」）。
//   今日の100件の補充だけ直しても、「かける」には本人の掛け直し・リストを選んだときの担当なしのリードなども出るため、出す直前の最後の段で見る。
//   会社の持ち主＝kinbot で割り振った担当（assign_name。未割り振り __none__ は担当なし扱い）、無ければ BALES の所有者。
//   主のリストの行はその行の持ち主、SF・CSV など主のリスト以外のリードは、同じ会社名・同じ SF リードの主のリストの行の持ち主で見る。
//   主のリスト全体を読むので、10分は覚えておく（「かける」は1件ごとに呼ばれるため）
const _ownIdx = new Map();
export async function mcBalesOwnerIndex(listKey, col) {
  if (!pool || !listKey || !col) return null;
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return null;
  const ck = `${listKey}|${col}|${new Date(l.run_at).getTime()}|${ownerOne() ? 1 : 0}`, c = _ownIdx.get(ck);
  if (c && Date.now() - c.at < 10 * 60 * 1000) return c.v;
  if (ownerOne()) { const v = await ownerOneIndex(listKey); _ownIdx.clear(); _ownIdx.set(ck, { at: Date.now(), v }); return v; }
  //   300件の補充で自動に付いた担当（mochica_bales_hold の auto:）は持ち主に数えない（BALES の所有者を先にする）。管理者が手で割り振った担当だけを生かす
  await ensureMcHold();
  //   管理者が未割り振りに戻した行（assign_name＝BALES_NONE：担当を全部外す・没収）は持ち主なしにする（2026-12-14 福井さん）。
  //   前は BALES の元の所有者（data の列）を読み直していたので、外したのに「ほかの人の会社」のままで、メンバーを選んで配れなかった。
  //   画面や件数の数え方（colX）は前から BALES_NONE を空として扱っているので、それにそろえる
  //   担当を外したあとに補充で配った行（assign_prev が残っている）は、自動で付いた担当を持ち主にする（2026-12-22）。BALES の元の所有者で見ると、配った本人の「かける」に出ないため
  const OWN = `CASE WHEN r.assign_name = '${BALES_NONE}' OR ${MC_FREED_DUP} THEN NULL WHEN COALESCE(r.assign_name,'') NOT IN ('', '${BALES_NONE}') AND NOT (r.assign_prev IS NULL AND btrim(COALESCE(${balesOwnSql("r.", "$3")},'')) <> '' AND EXISTS (SELECT 1 FROM mochica_bales_hold h
      WHERE h.list_key = r.list_key AND h.row_key = r.row_key AND h.member = r.assign_name AND h.src LIKE 'auto:%')) THEN r.assign_name ELSE ${balesOwnSql("r.", "$3")} END`;
  const rows = (await pool.query(`SELECT r.row_key, ${OWN} AS o, r.data->>'companyName' AS cn, r.sf->'lead'->>'id' AS lid FROM mochica_bales_rows r
      WHERE r.list_key=$1 AND r.run_at=$2 AND btrim(COALESCE(${OWN},'')) <> ''`, [listKey, l.run_at, col])).rows;
  const row = new Map(), co = new Map(), lid = new Map();
  const put = (m, k, o) => { if (!k) return; const s = m.get(k) || new Set(); s.add(String(o).replace(/[\s　]+/g, "")); m.set(k, s); };
  for (const r of rows) { row.set(r.row_key, String(r.o).replace(/[\s　]+/g, "")); put(co, normCompanyKey(r.cn || ""), r.o); if (r.lid) put(lid, String(r.lid).slice(0, 15), r.o); }
  //   alias＝同じ人の名前の別の書き方（「趙」と「趙彩娟」。ownerAliasMap）
  const alias = ownerAliasMap(rows.map((r) => r.o), await listUsers().then((u) => u.map((x) => x && x.name)).catch(() => []));
  const v = { listKey, row, co, lid, alias };
  _ownIdx.clear(); _ownIdx.set(ck, v); return v;
}
//   正本 mc_owner（server/mcowner.js）から作る索引。形は上と同じで、all＝どのリストの行でも引ける所有者（空白を外した名前）、name＝そのままの名前
//   co・lid（会社名・SF のリードで引く）は、行に結びつかないリードのため。今までと同じく主のリストの行から作る
async function ownerOneIndex(listKey) {
  const rows = (await pool.query(`SELECT r.list_key AS l, r.row_key AS k, o.name AS o, CASE WHEN r.list_key = $1 THEN r.data->>'companyName' END AS cn, CASE WHEN r.list_key = $1 THEN r.sf->'lead'->>'id' END AS lid
      FROM mc_owner o JOIN mc_company_row m ON m.company_id = o.cid JOIN mochica_bales_rows r ON r.id = m.row_id
    UNION ALL SELECT r.list_key, r.row_key, o.name, CASE WHEN r.list_key = $1 THEN r.data->>'companyName' END, CASE WHEN r.list_key = $1 THEN r.sf->'lead'->>'id' END
      FROM mc_owner o JOIN mochica_bales_rows r ON r.list_key = o.lk AND r.row_key = o.rk WHERE o.cid IS NULL`, [listKey])).rows;
  const row = new Map(), co = new Map(), lid = new Map(), all = new Map(), name = new Map();
  const put = (m, k, o) => { if (!k) return; const s = m.get(k) || new Set(); s.add(spName(o)); m.set(k, s); };
  for (const r of rows) {
    all.set(`${r.l}|${r.k}`, spName(r.o)); name.set(`${r.l}|${r.k}`, r.o);
    if (r.l !== listKey) continue;
    row.set(r.k, spName(r.o)); put(co, normCompanyKey(r.cn || ""), r.o); if (r.lid) put(lid, String(r.lid).slice(0, 15), r.o);
  }
  //   本人の名前の別の書き方：正本と一緒に持っている結びつき（mc_owner_person）と、今までの別名の両方
  const alias = ownerAliasMap(rows.map((r) => r.o), await listUsers().then((u) => u.map((x) => x && x.name)).catch(() => []));
  for (const p of (await pool.query(`SELECT f, name FROM mc_owner_person WHERE position('@' in f) = 0`)).rows) {
    const c = spName(p.name); if (!c || !p.f || p.f === c) continue;
    for (const [a, b] of [[p.f, c], [c, p.f]]) { const s = alias.get(a) || new Set([a]); s.add(b); alias.set(a, s); }
  }
  return { listKey, row, co, lid, alias, all, name };
}
//   行の一覧 [リスト, 行] → いまの所有者（画面に出す用。覚えずに毎回読む）
export async function mcOwnersOf(pairs) {
  if (!pool || !pairs.length) return new Map();
  return new Map((await pool.query(`SELECT x.l, x.k, o.name FROM unnest($1::text[], $2::text[]) AS x(l, k) JOIN mochica_bales_rows r ON r.list_key = x.l AND r.row_key = x.k
      LEFT JOIN mc_company_row m ON m.row_id = r.id JOIN mc_owner o ON o.k = COALESCE('c' || m.company_id, 'r' || x.l || '|' || x.k)`, [pairs.map((x) => x[0]), pairs.map((x) => x[1])])).rows.map((r) => [`${r.l}|${r.k}`, r.name]));
}
//   リードの移行（2026-11-27 福井さん）で持ち主を付け替えたら、すぐ「かける」に効くように、覚えている索引を捨てる
export function mcOwnerIndexReset() { _ownIdx.clear(); }
//   リード1件がほかの人の会社か。me は本人の BALES での名前（空なら、持ち主のいる会社はすべてほかの人の会社）
export function mcOwnedByOther(idx, me, { src, src_key, company, sf_lead_id } = {}) {
  if (!idx) return false;
  //   本人の名前の別の書き方（「趙」と「趙彩娟」）も本人とみなす（ownerAliasMap）
  const m = spName(me), ms = (m && idx.alias && idx.alias.get(m)) || new Set(m ? [m] : []);
  const other = (s) => !!s && s.size > 0 && ![...ms].some((x) => s.has(x));
  //   所有者を1つにしたあと（idx.all）は、どのリストの行でも、その会社の所有者で決まる
  if (idx.all && src === "bales") { const o = idx.all.get(String(src_key || "")); if (o) return !ms.has(o); }
  if (src === "bales" && String(src_key || "").startsWith(idx.listKey + "|")) {
    const o = idx.row.get(String(src_key).slice(idx.listKey.length + 1));
    if (o) return !ms.has(o);
  }
  if (sf_lead_id && other(idx.lid.get(String(sf_lead_id).slice(0, 15)))) return true;
  const k = normCompanyKey(company || "");
  return !!k && other(idx.co.get(k));
}
// ===== 「かける」に出す条件（MQL）を、手持ち300件・今日の100件の選び方にも効かせる（2026-11-27 オーナー） =====
//   いままでは「かける」に出す直前だけで外していたので、外れる会社（オプトアウト・使えない番号・実績ゼロ帯のリード元など）が
//   今日の100件の枠を取ったまま「かける」に出ず、実際にかけられる数が100件より少なくなっていた。
//   MOCHICALL に入っている会社は、その印（mc_call_leads.mql：夜に SF の項目まで読んで付けたもの）で見る。
//   まだ入っていない会社は、BALES の行にある値でその場で判定する（mcmql.js mqlOfBales）。
//   外した会社は消さない・担当も変えない。理由は /api/mccall/mql/out で見られる。MCCALL_MQL_GATE=0 で外すのをやめられる（「かける」と同じ切り替え）
export const mcMqlGateOn = () => process.env.MCCALL_MQL_GATE !== "0";
import { balesCallableSql, emptyOutCount, isRecent, setFlowPassReady, setFlowJudged, GATE_WHY, gateStrict, gateOff } from "./mccallable.js";   // 「かけられる」の決まり（2026-12-09 福井さん。bCanCall・今日の分の判定・「かける」の並びを1か所に）
import { mustCheck, mustOn, MUST_WHY } from "./mcmust.js";   // 必須の証拠（2026-12-11。どれを見るかは mc_flow_cfg の設定。mcmust.js は db.js を読み込まないので輪にならない）
//   判定の関数（DB を使わない関数だけの部品）。import はファイルのどこに書いても先に読まれるので、MOCHICA の場所にまとめて置く
import { mqlOfBales, mqlWhyNow, MQL_V as MQL_VER } from "./mcmql.js";
import { balesOwnSql, ownerOne } from "./mcmodel_owner.js";   // 会社の所有者は1つ（正本 mc_owner・server/mcowner.js。2026-12-22。mcmodel_owner.js は何も読み込まないので輪にならない）
import { parseCf, parseSort, onFacts, cfWhere, sortedKeysSql, valuesSql } from "./mcrowsfs.js";   // リスト管理の表の列ごとの絞り込み・並べ替え
import { companyKeyOf } from "./mcmodel_company.js";   // 統合リードの会社名の鍵（mcmodel_company.js は何も読み込まないので輪にならない）
import { phoneTail10 } from "./mcmodel_phone.js";
import { fairOrd, strideTakeBal, fairKOf, fairK, canonName, rosterAllNow, personOf } from "./mcfair.js";   // MOCHICALL の手持ちの補充（mochica_bales_hold）を人の間で公平にする（2026-12-10。割合の枠＝選び方はやめた）
import { empSmall99 } from "./mcicp.js";
//   禁止名簿と同じ鍵を、MOCHICALL のほかの突き合わせでも使う（SF 立ち上げで「SF に同じ会社があるか」を見る・商談中の取引先を会社名で当てる）（2026-11-23）。
//   禁止名簿の作り（banKeys・banLooseCo）はそのまま借りるだけで、変えない
export function approachKeys(phone, company) { return banKeys("", phone, company); }
export function approachCoKey(company) { return banLooseCo(String(company || "").normalize("NFKC")); }
//   判定に要る行の値（電話・リード元・会社名の列と、行に付いた SF の値）。行ごとの data を丸ごと読むと重いので、要る列だけにする
export const MQ_COLS = `(SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(r.data) e WHERE e.key ~* '(tel|phone)' OR e.key IN ('companyName', 'leadSources.0.name')) AS mq_d, r.sf->'lead' AS mq_lead`;
let _busyCo = { at: 0, v: new Set() };
async function mcBusyCoKeys() {
  if (_busyCo.at && Date.now() - _busyCo.at < 10 * 60e3) return _busyCo.v;
  //   商談中・利用中の取引先（mcsfsync.js が夜に入れ替える表）。まだ無ければ空（＝これでは外さない）
  const v = new Set((await pool.query(`SELECT ckey FROM mc_sf_accts`).catch(() => ({ rows: [] }))).rows.map((r) => r.ckey).filter((k) => k && k.length >= 2));
  _busyCo = { at: Date.now(), v }; return v;
}
//   前の版の印（v が古い）は、今の定義に残る理由だけで見る（起動のあとに付け直すまでの間、外さなくなった理由で外さないため）
const mqlNow = (m) => (!m || (m.v || 0) >= MQL_VER ? m : (() => { const why = mqlWhyNow(m.why); return { ...m, why, ok: !why.length, until: null }; })());
const mqlPassed = (m0, now = Date.now()) => { const m = mqlNow(m0); return !m || m.ok || (m.until && Date.parse(m.until) <= now); };
//   rows：[{ list_key, row_key, mq_d, mq_lead }] → 外れる行だけの Map（「リストの印|行の印」→ { why, until, by }）。by＝どこで判定したか
export async function mcBalesMqlOut(rows) {
  const out = new Map(); if (!pool || !rows.length) return out;
  const sk = [...new Set(rows.map((r) => `${r.list_key}|${r.row_key}`))];
  //   MOCHICALL に入っている会社の印。同じ会社が重複で2件あれば、重複でないほう（dup_of が空）を使う
  const stored = new Map();
  for (const r of (await pool.query(`SELECT src_key, mql FROM mc_call_leads WHERE src = 'bales' AND src_key = ANY($1::text[]) AND mql IS NOT NULL ORDER BY (dup_of IS NULL), id DESC`, [sk])
    .catch(() => ({ rows: [] }))).rows) stored.set(r.src_key, r.mql);
  const busy = await mcBusyCoKeys(), now = new Date();
  for (const r of rows) {
    const k = `${r.list_key}|${r.row_key}`; if (out.has(k)) continue;
    const s = stored.get(k);
    if (s) { if (!mqlPassed(s, now.getTime())) { const m = mqlNow(s); out.set(k, { why: Array.isArray(m.why) ? m.why : [], until: m.until || null, by: "MOCHICALL" }); } continue; }
    const d = r.mq_d || {}, ck = approachCoKey(d.companyName || "");
    const m = mqlOfBales({ d, lead: r.mq_lead, busyAcct: !!ck && ck.length >= 2 && busy.has(ck) }, now);
    if (!m.ok) out.set(k, { why: m.why, until: m.until || null, by: "BALES" });
  }
  return out;
}
//   外した数を理由ごとに（今日の分の info に残す。リスト管理の画面で「何件・なぜ外れたか」を出せるように）
const mqlCount = (keys, out) => { const why = {}; let n = 0; for (const k of keys) { const x = out.get(k); if (!x) continue; n++; for (const w of x.why) why[w] = (why[w] || 0) + 1; } return { n, why }; };
//   リスト管理の分け口から使う（API は /api/mccall/mql/out?bales=…）：BALES のリスト1つで、かけられる行（今日の分の候補になる行）のうち
//   MQL で外れる行と理由。name を渡せば kinbot の担当がその人の行だけ
export async function mcBalesMqlRows(listKey, { name = "" } = {}) {
  if (!pool || !listKey) return null; await ensureMcBales();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return null;
  const p = [listKey, l.run_at]; if (name) p.push(String(name).slice(0, 200));
  const rows = (await pool.query(`SELECT r.list_key, r.row_key, r.data->>'companyName' AS company, NULLIF(r.assign_name, '${BALES_NONE}') AS assign_name, ${MQ_COLS}
      FROM mochica_bales_rows r WHERE r.list_key=$1 AND r.run_at=$2 AND ${VIS} AND ${bCanCall()}${name ? " AND r.assign_name = $3" : ""} ORDER BY r.seq`, p)).rows;
  const out = await mcBalesMqlOut(rows);
  return { total: rows.length, out: out.size,
    rows: rows.filter((r) => out.has(`${r.list_key}|${r.row_key}`)).map((r) => ({ row_key: r.row_key, company: r.company || "", assign_name: r.assign_name || "", ...out.get(`${r.list_key}|${r.row_key}`) })) };
}
//   dry＝読むだけ（割り振りの事前表示：mcHoldPeek）。戻す・補充で配るなど、表を書き換えることは何もしない。
//   extra＝配る前に「この会社を足したら」を見るための会社（[{ l, k }]。手持ちに足して今日の100件の内訳を作り直す）
// ===== リードの流れ（2026-11-29 福井さん「段4〜6（ICP 該当・ICP スコア・アポ獲得条件）と割り振り」） =====
//   行ごとの段は server/mcflow.js が数えて mc_flow_rows に入れる（ここは表と、今日の100件から読むところだけ）。
//   st＝通った最後の段（1 架けるリストの外・4 架けるリスト・5 ICP B 以上・6 アポ獲得条件。2・3 は前の MQL・かけられるの番号で、今は使わない）
let _flowInit = null;
// 架けるリスト（2026-11-30 福井さん：MQL・かけられる・ICP 該当をまとめた）。mc_flow_rows.st がこの数以上なら架けるリストの会社。
//   段で見るの温度・ステージの総数・MOCHICALL に入れる対象・切り口の「かけるリスト」はみなこれで数える（server/mcicp.js の FLOW_KAKERU と同じ数）
export const FLOW_KAKERU = 4;
// 段の決まり（MQL の定義・段の作り）を変えたら上げる。表の印がこの数より古ければ、次に読んだときに数え直しを頼む（6時間を待たない）
//   2＝MQL を8つの定義にし、段3の外す条件を管理者が選べるようにした（2026-11-30）
//   3＝MQL・かけられる・ICP 該当を架けるリストにまとめた（2026-11-30）。前の mc_flow_rows の st 2・3 を残さないため
//   4＝「最近かけた」を180日から90日にした（2026-12-14 かけるリストの定義を1つに）。出したあと最初に読むときに mc_flow_rows を数え直させるため
//   5＝売れる形がはっきりした会社はお断り・アーカイブ／リサイクルで外さない（2026-12-15 福井さん）。その会社に pass の印を付けるので数え直させる
//   6＝同じ会社の別の行も、代表の行が条件外なら条件外にする（2026-12-15 足立さんのかけるリスト。mcicp.js companyCap）
//   8＝管理者の例外の会社の印（mc_flow_forced）を付けるので数え直させる（2026-12-22）
export const FLOW_V = 10;   // MOCHICALL の流れ（mc_flow_meta.v）の版（10＝アポ獲得・お断りでは外さず、今日以降の商談の予定で外す 2026-12-23・7＝採用人数をすべての出どころで見る 2026-12-15・9＝最近かけたを30日、断りは90日 2026-12-22）
export function ensureMcFlowRows() {
  if (!pool) return Promise.resolve();
  if (!_flowInit) _flowInit = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS mc_flow_rows (list_key TEXT, row_key TEXT, st SMALLINT, icp SMALLINT, band TEXT, drop TEXT, uni BOOLEAN, PRIMARY KEY (list_key, row_key))`);
    //   mc_flow_pass＝お断り・アーカイブ／リサイクルの印があるが架けるリストに入れた行（mcicp.js strongOk）。今日の分・「かける」がこの印で通す。
    //   mc_flow_rows に列を足すと、表を読んでいる処理と鍵を取り合って失敗した（2026-12-15）ので、別の表にする。
    //   作れなかったときは印を見ない（前と同じく、お断り・アーカイブで外す）だけで、ほかは止めない
    try {
      await pool.query(`CREATE TABLE IF NOT EXISTS mc_flow_pass (list_key TEXT, row_key TEXT, PRIMARY KEY (list_key, row_key))`);
      //   mc_flow_forced＝管理者の例外（mc_flow_force）に登録した会社の行（2026-12-22）。pass の行のうち、今日の分が「最近かけた」を14日で見るもの
      await pool.query(`CREATE TABLE IF NOT EXISTS mc_flow_forced (list_key TEXT, row_key TEXT, PRIMARY KEY (list_key, row_key))`);
      setFlowPassReady(true);
    } catch (e) { console.warn("[mc-flow] mc_flow_pass を作れませんでした（お断り・アーカイブの見直しは効かせません）", e.message); }
    await pool.query(`CREATE TABLE IF NOT EXISTS mc_flow_meta (id INT PRIMARY KEY, made_at TIMESTAMPTZ, n INT, ms INT, cfg_at TIMESTAMPTZ)`);
    await pool.query(`ALTER TABLE mc_flow_meta ADD COLUMN IF NOT EXISTS v INT`);
    //   流れを一度でも数えた DB なら、関所を厳しくする（判定の無い行は通さない。mccallable.js gateStrict・2026-12-15 福井さん「絶対に混ざらない」）
    const fm = (await pool.query(`SELECT 1 FROM mc_flow_meta WHERE id=1 AND made_at IS NOT NULL`).catch(() => ({ rows: [] }))).rows[0];
    if (fm) setFlowJudged(true);
  })().catch((e) => { _flowInit = null; throw e; });
  return _flowInit;
}
//   今日の100件が流れの段を使ってよいか（36時間より前に数えたものは使わない）。6時間より前なら、数え直しを頼む（待たない）
let _flowRefresh = null;
export function setFlowRefresher(fn) { _flowRefresh = fn; }
async function mcFlowFresh(dry = false) {
  try {
    await ensureMcFlowRows();
    const m = (await pool.query(`SELECT made_at, v FROM mc_flow_meta WHERE id=1`)).rows[0];
    const old = !!m && (m.v || 0) < FLOW_V;
    const age = m && m.made_at ? Date.now() - new Date(m.made_at).getTime() : Infinity;
    if (!dry && (age > 6 * 3600e3 || old) && _flowRefresh) Promise.resolve().then(() => _flowRefresh("今日の100件を作るとき")).catch(() => {});
    return age < 36 * 3600e3;
  } catch { return false; }
}
//   流れを数えるための行（いま見えている取り込みの全部の行。重複でまとめて隠した行は除く）。keyset で limit 件ずつ。
//   段2・段3で落ちる理由を、今日の100件・「かける」と同じ式（VIS・bCanCall の部品）で別々に返す
const FLOW_KEYS = ["companyName", "companyTel1", "targetName", "companyAddress", "businessCategory", "numberOfEmployees", "leadSources.0.name", "lastLeadStageName", "callResult", "lastCalledAt",
  "会社名", "電話", "担当者", "住所", "業種", "従業員数", "採用人数", "リードソース", "ステータス", "最終活動日", "検討開始時期", "現利用サービス更新予定月", "利用中ATS", "顧客の課題感"];
export async function mcFlowBaseRows(after = ["", ""], limit = 2000, { mainKey = "", col = "" } = {}) {
  if (!pool) return []; await ensureMcBales(); await ensureMcHold();
  const sel = `jsonb_build_object(${FLOW_KEYS.map((k) => `'${k}', r.data->>'${k}'`).join(", ")}, '_sf', r.data->'_sf', '_hot', r.data->'_hot')`;
  const A = (x) => x.replace(/(?<![.\w])data->>/g, "r.data->>").replace(/(?<![.\w])sf->/g, "r.sf->");
  return (await pool.query(`SELECT r.list_key, r.row_key, l.src AS lsrc, (u.row_key IS NOT NULL) AS uni, r.hot, r.hot_d, r.apo_p,
      NULLIF(NULLIF(r.assign_name, ''), '${BALES_NONE}') AS asg, CASE WHEN r.list_key = $4 AND $5 <> '' THEN NULLIF(btrim(${balesOwnSql("r.", "$5")}), '') END AS bo,
      CASE WHEN l.src = 'csv' THEN r.data ELSE ${sel} END AS d, r.sf->'lead' AS sl, ${MQ_COLS},
      (r.ng IS TRUE) AS ng, ${A(BALES_MCU)} AS mcu, ${A(BALES_OUT)} AS eout, NOT (${A(BALES_STG.call)}) AS arch,
      (COALESCE(r.sf->'sum'->>'status','') ~ '(アーカイブ|リサイクル)') AS sfarch, ${BMEET} AS meet,
      (${balesNextAt("r.")} IS NOT NULL) AS bna,
      (SELECT h.member FROM mochica_bales_handoff h WHERE h.list_key = r.list_key AND h.row_key = r.row_key) AS hof
    FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.status IS DISTINCT FROM 'running'
    LEFT JOIN mochica_bales_uni u ON u.list_key = r.list_key AND u.row_key = r.row_key
    WHERE r.dup_of IS NULL AND (r.list_key, r.row_key) > ($1, $2) ORDER BY r.list_key, r.row_key LIMIT $3`, [String(after[0] || ""), String(after[1] || ""), Math.min(5000, Math.max(1, limit)), mainKey, col])).rows;
}
//   その人の手持ちと今日の100件を、作らずに見る（割り振りの事前表示）。extra を足したらどうなるかも見られる
export async function mcHoldPeek(listKey, col, val, extra = []) {
  if (!pool || !listKey || !col || !val) return null; await ensureMcBales(); await ensureMcToday();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return null;
  const rate = await mcRateFn(listKey, l.run_at);
  return (await mcTodayHold(listKey, l.run_at, col, String(val), jstDay(), rate, { dry: true, extra })).info;
}
// その人が担当している会社の総数（SHOWIN のメンバー別「残りの架け先」と同じ数え方＋ほかのリストの担当）。
//   rows の id は手持ち（H）と同じ形（主のリストは row_key、ほかのリストは list_key\trow_key）。apo＝アポを取った会社の数
//   withOut（2026-12-15 従業員99名以下を抜く small だけ）：BALES の従業員数が数字だけで 99以下などの「対象外」（BALES_OUT）の行も入れる。
//     対象外の行はかけるリストには出ないが担当は付いたままなので、「全件抜く」ときはこれも抜く（段は問わない）
async function mcOwnedAll(listKey, run_at, col, val, { withOut = false } = {}) {
  const act = BALES_STG.active.replace(/data->>/g, "r.data->>");
  const A = withOut ? `r.dup_of IS NULL AND NOT (${BALES_MCU} OR ng IS TRUE) AND (${act} OR ${BALES_OUT})`
    : `r.dup_of IS NULL AND NOT ${BALES_HID} AND ${act}`;
  const own = `COALESCE(${colX(col, "$3", "r.")},'')`;
  const m = (await pool.query(`SELECT r.list_key, r.row_key, ${BAPO} AS apo, ${bAlive()} AS cc, r.apo_p AS ap, COALESCE(r.hot,0) AS h FROM mochica_bales_rows r WHERE r.list_key=$1 AND r.run_at=$2 AND ${A} AND ${own} = $4`,
    [listKey, run_at, String(col).slice(0, 80), val])).rows;
  //   ほかのリスト：担当の名前（索引）で引く分と、渡した印（handoff の索引）から引く分を別々に読む（OR でまとめると全部の行を読むため）
  //   cc は没収（mcSeizePlan）だけが見る。没収の範囲を変えないよう、流れの判定を見ない前の式（bAlive）で数える（2026-12-14）
  const sel = `SELECT r.list_key, r.row_key, ${BAPO} AS apo, ${bAlive()} AS cc, r.apo_p AS ap, COALESCE(r.hot,0) AS h`;
  const lj = `JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.list_key <> $1 AND l.status IS DISTINCT FROM 'running'`;
  const o = (await pool.query(`${sel} FROM mochica_bales_rows r ${lj} WHERE r.assign_name = $2 AND ${A}
    UNION ALL
    ${sel} FROM mochica_bales_handoff hh JOIN mochica_bales_rows r ON r.list_key = hh.list_key AND r.row_key = hh.row_key ${lj}
      WHERE hh.member = $2 AND COALESCE(r.assign_name,'') = '' AND ${A}`,
    [listKey, val])).rows;
  const one = (r, id) => ({ l: r.list_key, k: r.row_key, id, apo: !!r.apo, cc: !!r.cc, p: r.ap != null ? Number(r.ap) : 0, h: Number(r.h) || 0 });
  const rows = [...m.map((r) => one(r, r.row_key)), ...o.map((r) => one(r, `${r.list_key}\t${r.row_key}`))];
  return { rows, apo: rows.filter((x) => x.apo).length };
}
// 300件を超えた分の担当を外して未割り振りへ戻す。元の担当を assign_prev に控える（why=cap。ほかのリストの会社は渡した人の名前を控える）。
//   外した会社が MOCHICALL の「かける」に今日の分として出ていたら外す（掛け直しの予定・架電の記録は消さない）。
//   保存してある今日の分に外した会社が入っていたら、その人の今日の分を作り直す（外した会社をかけないように）
//   why＝控えに残す理由（cap＝300件の上限、clear＝管理者がその人の担当を全部外した）。m＝外した人（clear を戻すときに使う）
//   nur＝ナーチャリングの会社も外す（2026-12-15 従業員99名以下を抜く small だけ。福井さん「全件抜いて」）
async function mcHoldRelease(listKey, col, val, rows, why = "cap", { nur = false } = {}) {
  if (!rows.length) return 0;
  const L = rows.map((x) => x.l), K = rows.map((x) => x.k);
  //   コネクト情報を獲得した会社などナーチャリングの会社は、上限・没収（cap・seize）では外さない（2026-12-08 福井さん「コネクト情報を獲得したリードは入れ替えで外さない」。
  //   12/14 に本番で、コネクト情報の会社が担当を外されたまま 229件残っていた）。管理者がその人の担当を全部外す clear だけは、決めた操作なので外す
  //   clear は控えを上書きする（前に cap で外して戻った会社でも、この人の分として戻せるように）
  //   seize（残りの架け先でない会社の没収：2026-12-07）も上書きし、元の担当の名前はそのまま（ほかのリストで担当が空なら空）と、
  //   渡した印（handoff）・配った印（hold）の中身も控える（下で印を消すので、戻すときに元どおりに入れ直せるように。mcBalesSeizeUndo）
  const prev = why === "seize"
    ? `jsonb_build_object('e', COALESCE(r.assign_email,''), 'n', COALESCE(r.assign_name,''), 'at', now(), 'why', $5::text, 'm', $3::text, 'main', r.list_key = $4,
        'ho', (SELECT jsonb_build_object('m', h.member, 'e', h.email, 'b', h.added_by, 'at', h.added_at) FROM mochica_bales_handoff h WHERE h.list_key = r.list_key AND h.row_key = r.row_key AND h.member = $3),
        'hd', (SELECT jsonb_build_object('m', h.member, 's', h.src, 'at', h.added_at) FROM mochica_bales_hold h WHERE h.list_key = r.list_key AND h.row_key = r.row_key AND h.member = $3))`
    : `jsonb_build_object('e', COALESCE(r.assign_email,''), 'n', CASE WHEN r.list_key <> $4 THEN $3 ELSE COALESCE(r.assign_name,'') END, 'at', now(), 'why', $5::text, 'm', $3::text)`;
  const u = (await pool.query(`UPDATE mochica_bales_rows r SET assign_prev = ${why === "clear" || why === "seize" ? prev : `COALESCE(r.assign_prev, ${prev})`},
      assign_email = NULL, assign_name = '${BALES_NONE}'
    FROM unnest($1::text[], $2::text[]) AS x(lk, rk) WHERE r.list_key = x.lk AND r.row_key = x.rk AND (r.assign_name = $3 OR COALESCE(r.assign_name,'') = '')
      ${why === "clear" || nur ? "" : `AND NOT ${mcNurtureSql("r.")}`}
    RETURNING r.list_key, r.row_key`, [L, K, val, listKey, why])).rows;
  if (!u.length) return 0;
  _ownIdx.clear();   // 外した会社をすぐ「持ち主なし」として配れるように、覚えている持ち主の索引（10分）を捨てる
  const UL = u.map((x) => x.list_key), UK = u.map((x) => x.row_key);
  await pool.query(`DELETE FROM mochica_bales_handoff h USING unnest($1::text[], $2::text[]) AS x(lk, rk) WHERE h.list_key = x.lk AND h.row_key = x.rk AND h.member = $3`, [UL, UK, val])
    .catch((e) => console.warn("[mcToday] 渡した印を消せませんでした", e.message));
  await pool.query(`DELETE FROM mochica_bales_hold h USING unnest($1::text[], $2::text[]) AS x(lk, rk) WHERE h.list_key = x.lk AND h.row_key = x.rk AND h.member = $3`, [UL, UK, val])
    .catch((e) => console.warn("[mcToday] 配った印を消せませんでした", e.message));
  const sks = u.map((x) => `${x.list_key}|${x.row_key}`);
  await pool.query(`UPDATE mc_call_leads SET today_day = NULL WHERE src = 'bales' AND src_key = ANY($1::text[]) AND today_day IS NOT NULL`, [sks])
    .catch((e) => console.warn("[mcToday] MOCHICALL の今日の印を外せませんでした", e.message));
  const ok = `${String(col).slice(0, 80)}|${String(val).slice(0, 200)}`, set = new Set(sks);
  const t = (await pool.query(`SELECT keys, ext FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day=$3`, [listKey, ok, jstDay()]).catch(() => ({ rows: [] }))).rows[0];
  if (t && [...(t.keys || []).map((k) => `${listKey}|${k}`), ...(Array.isArray(t.ext) ? t.ext : []).map((x) => `${x[0]}|${x[1]}`)].some((s) => set.has(s)))
    await pool.query(`DELETE FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day=$3`, [listKey, ok, jstDay()]).catch(() => {});
  return u.length;
}
// 全員の担当を300件までにそろえる処理（mcHoldCapAll）は 2026-12-10 にやめた（上限の撤廃）。前に外した担当を戻すのは下の mcHoldCapUndo
// その人の担当を全部外して未割り振りへ戻し、メンバー別からも外す（2026-12-01 福井さん「山田のリストをすべて空にしてメンバーリスト削除して」）。
//   外すのは SHOWIN のメンバー別「残りの架け先」と同じ数え方の会社（主のリストの所有者＋ほかのリストの担当）。アポを取った会社も外す。
//   外した人は設定 mcHoldStop に入れ、今日の分を作るときの補充（未割り振り・SF リードから配る）とナーチャリングの引き継ぎの渡し先から外す。
//   dry＝数えるだけ。undo＝この処理で外した会社を元の担当に戻し、補充の止めを解く（メンバー別には戻さない。画面の「メンバー追加」で戻す）
export async function mcBalesClearMember(name, { dry = false, undo = false } = {}) {
  if (!pool) throw new Error("データベースに接続できません"); await ensureMcBales(); await ensureMcToday();
  const val = String(name || "").trim(); if (!val) throw new Error("名前を指定してください");
  const st = await getSettings().catch(() => ({}));
  const stop = Array.isArray(st.mcHoldStop) ? st.mcHoldStop : [], mem = Array.isArray(st.mcBalesMembers) ? st.mcBalesMembers : null;
  const listKey = await mcBalesMainKey(); const col = listKey ? await mcBalesMainCol(listKey) : "";
  if (undo) {
    const r = await pool.query(`UPDATE mochica_bales_rows SET assign_email = NULLIF(assign_prev->>'e',''), assign_name = NULLIF(assign_prev->>'n',''), assign_prev = NULL
      WHERE assign_name = '${BALES_NONE}' AND assign_prev->>'why' = 'clear' AND assign_prev->>'m' = $1`, [val]);
    await saveSettings({ mcHoldStop: stop.filter((x) => x !== val) });
    if (listKey) await mcTodayReset(listKey);
    return { name: val, undo: true, n: r.rowCount };
  }
  if (!listKey || !col) throw new Error("BALES の主のリストがありません");
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) throw new Error("BALES の主のリストがありません");
  //   メンバー別のカードは全部のステージ（リサイクル・アーカイブ・隠した会社も）の所有者で出すので、残りの架け先だけ外すとカードが残る。
  //   ここでは全部のステージの担当を外す（カードの数え方＝主のリストのいまの取り込み・重複を除く、に合わせる）
  const own = `COALESCE(${colX(col, "$3", "r.")},'')`;
  const m = (await pool.query(`SELECT r.list_key, r.row_key, ${BAPO} AS apo FROM mochica_bales_rows r WHERE r.list_key=$1 AND r.run_at=$2 AND r.dup_of IS NULL AND ${own} = $4`,
    [listKey, l.run_at, String(col).slice(0, 80), val])).rows;
  const x = (await pool.query(`SELECT r.list_key, r.row_key, ${BAPO} AS apo FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.list_key <> $1
      WHERE r.dup_of IS NULL AND (r.assign_name = $2 OR (COALESCE(r.assign_name,'') = '' AND EXISTS (SELECT 1 FROM mochica_bales_handoff h WHERE h.list_key = r.list_key AND h.row_key = r.row_key AND h.member = $2)))`,
    [listKey, val])).rows;
  const rows = [...m, ...x].map((r) => ({ l: r.list_key, k: r.row_key, apo: !!r.apo }));
  const o = { rows, apo: rows.filter((r) => r.apo).length, active: (await mcOwnedAll(listKey, l.run_at, col, val)).rows.length };
  const base = { name: val, total: o.rows.length, active: o.active, apo: o.apo, inMembers: !!(mem && mem.includes(val)), members: mem };
  if (dry) return { dry: true, ...base };
  const released = await mcTodayLocked(() => mcHoldRelease(listKey, col, val, o.rows, "clear"));
  const left = Number((await pool.query(`SELECT count(*) AS n FROM mochica_bales_rows r WHERE r.list_key=$1 AND r.run_at=$2 AND r.dup_of IS NULL AND ${own} = $4`,
    [listKey, l.run_at, String(col).slice(0, 80), val])).rows[0].n);
  const s2 = { mcHoldStop: [...new Set([...stop, val])] };
  if (mem) s2.mcBalesMembers = mem.filter((x) => x !== val);
  await saveSettings(s2);
  await pool.query(`DELETE FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2`, [listKey, `${String(col).slice(0, 80)}|${val.slice(0, 200)}`]).catch(() => {});
  console.log(`[mcBales] ${val} の担当を全部外して未割り振りに戻しました：${released}件（残り ${left}件）・メンバー別から外しました`);
  return { ...base, released, left, members: s2.mcBalesMembers || mem };
}
// 担当を全部外した人か（補充・引き継ぎの渡し先にしない）
export async function mcHoldStopped(name) { const st = await getSettings().catch(() => ({})); return Array.isArray(st.mcHoldStop) && st.mcHoldStop.includes(String(name || "")); }
// 300件を超えた分として外した担当を元に戻す（管理者だけ。外したあとほかの人に配られたものは戻さない）
export async function mcHoldCapUndo() {
  if (!pool) return { n: 0 }; await ensureMcBales();
  await saveSettings({ mcHoldCapOff: true });   // 戻したあと、今日の分を作るときにまた外さないように止める（mcHoldCapAll を動かすと再開）
  const r = await pool.query(`UPDATE mochica_bales_rows SET assign_email = NULLIF(assign_prev->>'e',''), assign_name = NULLIF(assign_prev->>'n',''), assign_prev = NULL
    WHERE assign_name = '${BALES_NONE}' AND assign_prev->>'why' = 'cap'`);
  const k = await mcBalesMainKey(); if (k) await mcTodayReset(k);
  return { n: r.rowCount };
}
// ===== メンバー別の「残りの架け先」と「かけるリスト」（2026-12-07 福井さん「かけるリストの件数と残りの架け先の件数が合わない」）=====
//   前は、メンバー別のカードの「残りの架け先」が主のリストだけをステージで数えた件数（アポ済み・お断りも入り、ほかのリストの担当は入らない）で、
//   その人の画面の「かけるリスト」はほかのリストから追加した会社も足した件数だったので、同じ人でも数が合わなかった。
//   いまは2つを同じ集まり＝その人の担当（担当の総数300件の上限と同じ mcOwnedAll の数え方：主のリストの所有者＋ほかのリストの担当。
//   リサイクル・アーカイブ・隠した会社は数えない）で数え、かけるリスト＝call、残りの架け先＝そのうち今日かけるリストに入れてよい会社（bCanCall）＝can にする。
//   人の画面の内訳（mcBalesStages の can・cant）と、没収の下見（mcSeizePlan）も同じ式。
//   全員分を1人ずつ数えると重いので、主のリスト（所有者ごと）・ほかのリストの担当の名前ごと・渡した印ごとの3つにまとめて数えて足す
export async function mcBalesCallSplitAll() {
  if (!pool) return { items: [] }; await ensureMcBales(); await mcBalesFactsCheck();
  const listKey = await mcBalesMainKey(); const col = listKey ? await mcBalesMainCol(listKey) : ""; if (!listKey || !col) return { items: [] };
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return { items: [] };
  const fx = _factsOn && balesFactHas(col), T = fx ? "mochica_bales_facts" : "mochica_bales_rows";
  const A = `r.dup_of IS NULL AND NOT ${BALES_HID} AND ${BALES_STG.active.replace(/data->>/g, "r.data->>")}`;   // mcOwnedAll と同じ
  const F = `count(*) AS call, count(*) FILTER (WHERE ${bCanCall()}) AS can, count(*) FILTER (WHERE ${BAPO}) AS apo, count(*) FILTER (WHERE ${BCALLED}) AS called, count(*) FILTER (WHERE ${BCONN}) AS conn`;   // 2026-12-08 アポ・架電・接続も同じ集まりで数える（ほかのリストから配った分もカードの率に入れるため）
  const lj = `JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.list_key <> $1 AND l.status IS DISTINCT FROM 'running'`;
  const [m, o] = await Promise.all([
    factsQ(fx, `SELECT COALESCE(${colX(col, "$3", "r.")},'') AS v, ${F} FROM ${T} r WHERE r.list_key=$1 AND r.run_at=$2 AND ${A} GROUP BY 1`, [listKey, l.run_at, String(col).slice(0, 80)]),
    factsQ(fx, `SELECT r.assign_name AS v, ${F} FROM ${T} r ${lj} WHERE r.assign_name IS NOT NULL AND r.assign_name NOT IN ('', '${BALES_NONE}') AND ${A} GROUP BY 1
      UNION ALL
      SELECT hh.member AS v, ${F} FROM mochica_bales_handoff hh JOIN ${T} r ON r.list_key = hh.list_key AND r.row_key = hh.row_key ${lj}
        WHERE COALESCE(hh.member,'') <> '' AND COALESCE(r.assign_name,'') = '' AND ${A} GROUP BY 1`, [listKey])]);
  const by = new Map();
  const add = (x, isO) => { const c = by.get(x.v) || { v: x.v, call: 0, can: 0, apo: 0, called: 0, conn: 0, oth: 0 }; c.call += Number(x.call || 0); c.can += Number(x.can || 0); c.apo += Number(x.apo || 0); c.called += Number(x.called || 0); c.conn += Number(x.conn || 0); if (isO) c.oth += Number(x.call || 0); by.set(x.v, c); };
  for (const x of m.rows) add(x, false); for (const x of o.rows) add(x, true);
  return { items: [...by.values()].map((x) => ({ ...x, cant: x.call - x.can })).sort((a, b) => b.call - a.call) };
}
// ===== 残りの架け先でない会社をリストから外す（没収）（2026-12-07 福井さん「割り振っているかけるリストのうち、残りの架け先になっていない企業を没収する。
//   ナーチャリングと追いかけのリストは対象外」）=====
//   対象＝その人の担当（mcOwnedAll）のうち、残りの架け先でない会社（bCanCall が偽＝アポ済み・お断り・SF でアーカイブ／リサイクル）。
//   外さない会社（迷うものは外さない側に倒す）：アポを取った会社（11/30 cap2 の決め）／今日の分に入っている・今日かけた会社（外すと今日の分が作り直されるため）／
//     追いかけ（BALES の終わっていない次回アクションがある・MOCHICALL で本人が決めた掛け直しが残っている）／ナーチャリング（ジャッジ・コネクト情報・営業フォロー・資料送付）
//   行き先は未割り振り（担当だけ外す。リード・架電の記録は消さない）。元の担当・渡した印・配った印は assign_prev（why=seize）に控え、mcBalesSeizeUndo で戻せる。
//   管理者が画面で押したときだけ動く（自動では動かさない）。AI・有料の API は使わない
//   wide（2026-12-08 福井さん「全メンバーのナーチャリングと追いかけ以外をすべて引っこ抜く」）：かけられる会社も含めて、担当の全部を対象にする。
//     残すのは アポを取った会社・今日かけた会社・追いかけ・ナーチャリングだけ（今日の分に入っていてまだかけていない会社は抜く。抜いた人の今日の分は作り直しになる）
//   must（2026-12-11 福井さん「条件に合わない会社を抜いて配り直す」）：必須の証拠（新卒媒体の掲載・従業員100名以上・直近30日のお断り。server/mcmust.js）が
//     そろわない会社だけを対象にする（かけられる会社でも抜く）。残すのは wide と同じ（アポ・今日かけた・追いかけ・ナーチャリング）。今日の分に入っているだけの会社は抜く。
//     証拠を読めなかったときは何も抜かない（止めて知らせる）
//   small（2026-12-15 福井さん「従業員数100名以下を全件、小賀坂から条件を見直して抜いて」）：従業員数が 99名以下と読めた会社（server/mcmust.js の
//     従業員数の判定。どれか1つの出どころでも 99名以下なら）を、追いかけ・ナーチャリング・今日の分・今日かけた会社でも抜く。
//     must は「追いかけ・ナーチャリングは残す」ので、小さい会社が持ちに残り続けていた。残すのはアポを取った会社だけ（商談の担当を外さないため）。
//     従業員数が分からないだけの会社（証拠なし）は抜かない（大きい会社も混じるため）。件数は unknown に出す。「条件を直す」の設定に関係なく従業員数だけを見る
//   gate（2026-12-15 福井さん「いま混ざっている分」）：関所（mcGateRows）と同じ判定で、かけてはいけない会社だけを対象にする。
//     残すのは must と同じ（アポ・今日かけた・追いかけ・ナーチャリング＝コネクト情報など）。残した数は keep に理由ごとに出す（福井さんが決めるため）
//   担当から外さない・ほかの人へ移さない会社の見方（2026-12-25 福井さん「判定を2か所に分けて持たない」）。
//   いまは所有者を1つにするとき（server/mcowner.js）が使う。関所で外すとき（mcSeizePlan の gate）も、関所の直しを出すときにこの式へそろえる。行 r（mochica_bales_rows）に対する式
//     apo＝アポ済み／cx＝コネクト情報・ジャッジ／nur＝cx と営業フォロー・資料送付／promise＝約束の日（人が決めた掛け直し）／fol＝promise と追いかけ／called＝今日かけた
//   追いかけは、BALES の次回アクションの予定日を過ぎて掛け直しに入れたもの（next_why＝BALES_OVER）も入れる。
//   過ぎたものを外すと、約束して待たせている会社の担当が消えるため。行の側の次回アクションは90日で見なくなるが、MOCHICALL の掛け直しに残っている間は守る
const MC_WHY_BALES_OVER = "BALES の次回アクション（予定日を過ぎています）";   // mccall.js BALES_OVER_WHY と同じ文字
function mcKeepCols() {
  const R = (s) => s.replace(/(?<![.\w])data->>/g, "r.data->>"), day = jstDay(), L = mcLeadOfRow("r.");
  const promise = mcFollowSql("r."), nst = R(`(${BST} !~ '(アーカイブ|リサイクル)' AND ${BST} ~ '(ジャッジ|コネクト情報)')`);
  return { apo: `(${BAPO} OR ${mcOwnApoSql("r.")})`, cx: `(${nst} OR ${mcOwnCxSql("r.")})`, nur: `(${R(T_NUR)} OR ${mcOwnNurSql("r.")})`, promise,
    fol: `(${balesNextAt("r.")} IS NOT NULL OR ${promise} OR EXISTS (SELECT 1 ${L} AND NOT k.done AND k.next_at IS NOT NULL AND k.next_why = '${MC_WHY_BALES_OVER}'))`,
    called: `(left(COALESCE(r.data->>'lastCalledAt',''), 10) = '${day}' OR EXISTS (SELECT 1 ${L} AND k.last_at >= '${day}T00:00:00+09:00'::timestamptz))` };
}
//   行の一覧（[{l,k}]）→ 守る理由（"l|k" → ["apo","cx",…]）。理由の無い行は入れない。読むだけ
export async function mcKeepOf(pairs, { chunk = 2000 } = {}) {
  const K = mcKeepCols(), names = Object.keys(K), out = new Map();
  for (let i = 0; i < pairs.length; i += chunk) {
    const b = pairs.slice(i, i + chunk);
    const rs = (await pool.query(`SELECT r.list_key AS l, r.row_key AS k, ${names.map((n) => `${K[n]} AS "${n}"`).join(", ")}
      FROM mochica_bales_rows r JOIN unnest($1::text[], $2::text[]) AS x(lk, rk) ON r.list_key = x.lk AND r.row_key = x.rk`, [b.map((x) => x.l), b.map((x) => x.k)])).rows;
    for (const r of rs) { const w = names.filter((n) => r[n]); if (w.length) out.set(`${r.l}|${r.k}`, w); }
  }
  return out;
}
async function mcSeizePlan(listKey, run_at, col, val, { wide = false, must = false, small = false, gate = false, hard = false } = {}) {   // hard＝gate で、追いかけ・ナーチャリングも残さず抜く（2026-12-15 福井さん「すでに入っているものも含めて全件抜いて」。アポ済み・今日かけた会社は残す）
  const owned = await mcOwnedAll(listKey, run_at, col, val, { withOut: small });
  let cant = wide ? owned.rows : owned.rows.filter((x) => !x.cc), mu = null, unknown = 0, gw = null, gd = null;
  if (gate) {
    const g = await mcGateRows(owned.rows.map((x) => ({ l: x.l, k: x.k })), { stage: "sweep", member: val, log: false });
    gw = new Map(g.ng.map((x) => [`${x.l}	${x.k}`, x.why])); gd = new Map(g.ng.map((x) => [`${x.l}	${x.k}`, x.drop || ""]));
    cant = owned.rows.filter((x) => gw.has(`${x.l}	${x.k}`));
    must = false; small = false;
  }
  if (small) {
    mu = await mustCheck(pool, owned.rows.map((x) => ({ l: x.l, k: x.k })), { on: { rej30: false, evGrad: false, evEmp: true }, humanWhy: MC_WHY_HUMAN });
    if (!mu) throw new Error("従業員数を確かめられませんでした。少し待ってから、もう一度下見してください");
    cant = owned.rows.filter((x) => { const v = mu.get(`${x.l}|${x.k}`); if (v && !v.ev.emp) unknown++; return v && v.ev.emp && !v.ev.emp.ok; });
  } else if (must) {
    const on = await mustOn(pool, { force: true });
    mu = on ? await mustCheck(pool, owned.rows.map((x) => ({ l: x.l, k: x.k })), { on, humanWhy: MC_WHY_HUMAN }) : new Map();
    if (!mu) throw new Error("必須の証拠（新卒媒体・従業員数・お断り）を確かめられませんでした。少し待ってから、もう一度下見してください");
    cant = owned.rows.filter((x) => { const v = mu.get(`${x.l}|${x.k}`); return v && !v.ok; });
  }
  const out = { name: val, call: owned.rows.length, can: owned.rows.length - cant.length, cant: cant.length,
    why: { apo: 0, rej: 0, sf: 0, can: 0, ...(must ? { must: 0 } : {}), ...(gate ? { gate: 0 } : {}) }, keep: { apo: 0, today: 0, follow: 0, nurture: 0, other: 0 }, n: 0, by: { rej: 0, sf: 0, can: 0, ...(must ? { must: 0 } : {}), ...(gate ? { gate: 0 } : {}) }, rows: [], sample: [],
    ...(must ? { mustWhy: {} } : {}), ...(small ? { small: 0, unknown, hit: { today: 0, follow: 0, nurture: 0 } } : {}), ...(gate ? { gateWhy: {}, keepWhy: {}, keepDrop: {}, gateDrop: {} } : {}) };
  if (small) { out.why.small = 0; out.by.small = 0; }
  if (!cant.length) return out;
  //   その人の今日の分（今日かけるリスト）に入っている会社
  const t = (await pool.query(`SELECT keys, ext FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day=$3`,
    [listKey, `${String(col).slice(0, 80)}|${String(val).slice(0, 200)}`, jstDay()])).rows[0];
  const inToday = new Set([...(t && Array.isArray(t.keys) ? t.keys : []).map((k) => `${listKey}\t${k}`), ...(t && Array.isArray(t.ext) ? t.ext : []).map((x) => `${x[0]}\t${x[1]}`)]);
  const R = (s) => s.replace(/(?<![.\w])data->>/g, "r.data->>");
  //   今日かけた＝BALES の最後の架電日が今日（頭の10文字。mcBalesToday と同じ見方）か、MOCHICALL で今日かけた
  const det = (await pool.query(`SELECT r.list_key, r.row_key, r.data->>'companyName' AS co, ${BAPO} AS apo, (COALESCE(r.data->>'callResult','') ~ 'お断り') AS rej, (${bAlive()}) AS cc,
      ${R(T_NUR)} AS nur, (${balesNextAt("r.")} IS NOT NULL OR ${mcFollowSql("r.")}) AS fol,
      (left(COALESCE(r.data->>'lastCalledAt',''), 10) = $3 OR EXISTS (SELECT 1 ${mcLeadOfRow("r.")} AND k.last_at >= $4::timestamptz)) AS called
    FROM mochica_bales_rows r JOIN unnest($1::text[], $2::text[]) AS x(lk, rk) ON r.list_key = x.lk AND r.row_key = x.rk`,
    [cant.map((x) => x.l), cant.map((x) => x.k), jstDay(), `${jstDay()}T00:00:00+09:00`])).rows;
  const D = new Map(det.map((r) => [`${r.list_key}\t${r.row_key}`, r]));
  for (const x of cant) {
    const id = `${x.l}\t${x.k}`, d = D.get(id);
    if (!d || (d.cc && !wide && !must && !small && !gate)) { out.keep.other++; continue; }   // 数えている間に消えた・かけられる会社に戻った行（外さない）
    const why = gate ? "gate" : small ? "small" : must ? "must" : d.cc ? "can" : d.apo ? "apo" : d.rej ? "rej" : "sf"; out.why[why]++;
    //   wide・must・gate では今日の分に入っているだけの会社は抜く（今日かけた会社は残す）。must は人が決めた掛け直し（mustCheck の keep）も残す
    const mv = must ? mu.get(`${x.l}|${x.k}`) : null;
    const kp = d.apo ? "apo" : small ? "" : (!wide && !must && !gate && inToday.has(id)) || d.called || (mv && mv.keep) ? "today" : gate && hard ? "" : d.fol ? "follow" : d.nur ? "nurture" : "";
    const gwy = gw ? gw.get(id) : "";
    //   keepDrop・gateDrop（2026-12-16 福井さん「外さない会社の条件外の理由を見えるように」）：flow のときは流れのどの条件で落ちたか（mc_flow_rows.drop）まで分ける
    const gdr = gw ? (gwy === "flow" ? (gd.get(id) || "（理由なし）") : (GATE_WHY[gwy] || gwy)) : "";
    if (kp) { out.keep[kp]++; if (gw) { out.keepWhy[`${kp}:${gwy}`] = (out.keepWhy[`${kp}:${gwy}`] || 0) + 1; out.keepDrop[`${kp}:${gdr}`] = (out.keepDrop[`${kp}:${gdr}`] || 0) + 1; } continue; }
    if (gw) { out.gateWhy[gwy] = (out.gateWhy[gwy] || 0) + 1; out.gateDrop[gdr] = (out.gateDrop[gdr] || 0) + 1; }
    if (small) {   // must なら残していた会社（今日かけた・追いかけ・ナーチャリング）がいくつ入るかも数える
      const sv = mu.get(`${x.l}|${x.k}`), h = d.called ? "today" : d.fol ? "follow" : d.nur ? "nurture" : ""; if (h) out.hit[h]++;
      out.small++; out.n++; out.by.small++; out.rows.push({ l: x.l, k: x.k, co: d.co || "", why, mw: sv && sv.ev.emp ? `従業員 ${sv.ev.emp.text}（${sv.ev.emp.src}）` : "" }); continue; }
    if (mv) for (const f of mv.flags) out.mustWhy[f] = (out.mustWhy[f] || 0) + 1;   // どの証拠が足りなかったか（1社で2つ以上のこともある）
    out.n++; out.by[why]++; out.rows.push({ l: x.l, k: x.k, co: d.co || "", why, ...(mv ? { mw: mv.why } : {}), ...(gwy ? { mw: GATE_WHY[gwy] || gwy } : {}) });
  }
  out.sample = [...out.rows].sort((a, b) => a.co.localeCompare(b.co, "ja")).slice(0, SEIZE_SAMPLE).map((r) => ({ co: r.co, why: r.why, other: r.l !== listKey, ...(r.mw ? { mw: r.mw } : {}) }));
  return out;
}
const SEIZE_SAMPLE = 5;   // 1人の下見で見せる、外す会社の例の数（mcSeizePlan が使う）
//   name＝1人、all＝全員（メンバー別に出している人。選んでいなければ担当のいる全員）。dry＝下見だけ。
//   expect＝下見の件数。確定のときに数え直した件数と違えば、何も変えずに changed を返す（下見のあとに変わった分まで黙って外さないため）
export async function mcBalesSeize({ name = "", all = false, dry = false, expect = null, by = "", wide = false, must = false, small = false, gate = false, hard = false } = {}) {   // small＝従業員99名以下と読めた会社を追いかけ・ナーチャリングでも抜く（2026-12-15）   // must＝必須の証拠がそろわない会社だけ抜く（どれを見るかは mc_flow_cfg の設定。2026-12-11）   // gate＝関所の条件外の会社だけ抜く（2026-12-15）
  if (!pool) throw new Error("データベースに接続できません"); await ensureMcBales(); await ensureMcToday(); await ensureMcHold();
  const listKey = await mcBalesMainKey(); const col = listKey ? await mcBalesMainCol(listKey) : "";
  if (!listKey || !col) throw new Error("BALES の主のリストがありません");
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) throw new Error("BALES の主のリストがありません");
  let names;
  if (all) {
    const st = await getSettings().catch(() => ({}));
    names = Array.isArray(st.mcBalesMembers) && st.mcBalesMembers.length ? st.mcBalesMembers.map(String)
      : (await mcBalesCallSplitAll()).items.filter((x) => x.v && (wide || must || small || gate ? x.call > 0 : x.cant > 0)).map((x) => x.v);
  } else { const v = String(name || "").trim(); if (!v) throw new Error("名前を指定してください"); names = [v]; }
  const go = async () => {
    const people = [];
    for (const v of [...new Set(names)]) people.push(await mcSeizePlan(listKey, l.run_at, col, v, { wide, must, small, gate, hard }));
    const sum = (f) => people.reduce((s, x) => s + f(x), 0), keys = (o) => Object.keys(o);
    const add = (f) => people.reduce((o, x) => { for (const [k, v] of Object.entries(f(x) || {})) o[k] = (o[k] || 0) + v; return o; }, {});
    const head = { wide: !!wide, must: !!must, small: !!small, gate: !!gate, ...(gate ? { gateWhy: add((x) => x.gateWhy), keepWhy: add((x) => x.keepWhy), keepDrop: add((x) => x.keepDrop), gateDrop: add((x) => x.gateDrop) } : {}), all: !!all, name: all ? "" : names[0], n: sum((x) => x.n), call: sum((x) => x.call), can: sum((x) => x.can), cant: sum((x) => x.cant),
      ...(must ? { mustWhy: people.reduce((o, x) => { for (const [k, v] of Object.entries(x.mustWhy || {})) o[k] = (o[k] || 0) + v; return o; }, {}) } : {}),
      ...(small ? { unknown: sum((x) => x.unknown || 0), hit: ["today", "follow", "nurture"].reduce((o, k) => ({ ...o, [k]: sum((x) => (x.hit ? x.hit[k] : 0)) }), {}) } : {}),
      why: Object.fromEntries(keys(people[0] ? people[0].why : {}).map((k) => [k, sum((x) => x.why[k])])),
      keep: Object.fromEntries(keys(people[0] ? people[0].keep : {}).map((k) => [k, sum((x) => x.keep[k])])),
      by: Object.fromEntries(keys(people[0] ? people[0].by : {}).map((k) => [k, sum((x) => x.by[k])])),
      sample: !all && people[0] ? people[0].sample : [] };   // 1人のときは外す会社の見本（数社）も返す
    const pub = (x) => { const { rows, ...rest } = x; return rest; };
    if (dry) return { dry: true, ...head, people: people.map(pub) };
    if (expect != null && Number(expect) !== head.n) return { changed: true, expect: Number(expect), ...head, people: people.map(pub) };
    let released = 0;
    for (const x of people) { x.released = x.rows.length ? await mcHoldRelease(listKey, col, x.name, x.rows, "seize", { nur: !!small || (!!gate && !!hard) }) : 0; released += x.released; }
    if (released) console.log(`[mcBales] 残りの架け先でない会社の担当を外して未割り振りに戻しました（没収）：${people.filter((x) => x.released).map((x) => `${x.name} ${x.released}件`).join("・")}${by ? ` by ${by}` : ""}`);
    return { ...head, released, people: people.map(pub) };
  };
  //   確定は今日の分を作る処理と同じ順番待ちに入れる（数え直し〜外すまでの間に、今日の分の作り直しと重ならないように）
  return dry ? go() : mcTodayLocked(go);
}
//   没収で外した会社を元の担当に戻す（外したあと、ほかの人に配られた会社は戻さない＝担当が未割り振りのままのものだけ）。
//   担当と一緒に、渡した印・配った印も入れ直す（そのあと別の人の印が付いていたら、そちらを残す）。dry＝数えるだけ（gone＝ほかの人に配られて戻せない件数）
// 今日の分の必須の証拠の一覧（2026-12-11 福井さん「エビデンス込みで」。GET /api/mccall/must）。
//   人ごとの今日の分（mochica_bales_today の今日の行）の会社を、server/mcmust.js と同じ判定で見て、件数と1社ずつの証拠（媒体名と URL・従業員数と出どころ・断り）を返す。
//   member＝1人の分の行も返す（無ければ件数だけ）。all＝全員の行も返す（CSV 用）。読むだけで何も変えない
export async function mcMustReport({ member = "", all = false, limit = 3000 } = {}) {
  if (!pool) throw new Error("データベースに接続できません"); await ensureMcBales(); await ensureMcToday();
  const listKey = await mcBalesMainKey(); const col = listKey ? await mcBalesMainCol(listKey) : "";
  if (!listKey || !col) throw new Error("BALES の主のリストがありません");
  const day = jstDay(), pre = `${String(col).slice(0, 80)}|`;
  const on = await mustOn(pool, { force: true });
  const ts = (await pool.query(`SELECT substr(owner_key, $3) AS m, keys, ext FROM mochica_bales_today WHERE list_key = $1 AND day = $2 AND left(owner_key, $4) = $5 AND right(owner_key, 1) <> '|'`,
    [listKey, day, pre.length + 1, pre.length, pre])).rows;
  const people = [], rows = [];
  for (const t of ts) {
    const pairs = [...(Array.isArray(t.keys) ? t.keys : []).map((k) => ({ l: listKey, k })), ...(Array.isArray(t.ext) ? t.ext : []).map((x) => ({ l: x[0], k: x[1] }))];
    const mu = on ? await mustCheck(pool, pairs, { on, humanWhy: MC_WHY_HUMAN }) : new Map();
    if (!mu) throw new Error("必須の証拠を確かめられませんでした。少し待ってからもう一度開いてください");
    const p = { name: t.m, n: pairs.length, ok: 0, ng: 0, keep: 0, why: {} };
    //   架けるリストの条件（流れの判定 mc_flow_rows）で条件外の行・まだ判定していない行の数（2026-12-15 足立さんのかけるリストの確かめ）。
    //   今日の分は作ったときの判定なので、そのあと流れを数え直すと条件外が出る（次に今日の分を作り直すと外れる）
    if (pairs.length) {
      const f = (await pool.query(`SELECT count(*) FILTER (WHERE f.st < ${FLOW_KAKERU})::int AS out, count(*) FILTER (WHERE f.st IS NULL)::int AS none
          FROM unnest($1::text[], $2::text[]) AS u(a, b) LEFT JOIN mc_flow_rows f ON f.list_key = u.a AND f.row_key = u.b`,
        [pairs.map((x) => String(x.l)), pairs.map((x) => String(x.k))]).catch(() => ({ rows: [] }))).rows[0];
      if (f) { p.flowOut = f.out; p.flowNone = f.none; }
    }
    for (const x of pairs) {
      const v = mu.get(`${x.l}|${x.k}`); if (!v) continue;
      if (v.ok) p.ok++; else if (v.keep) p.keep++; else p.ng++;
      for (const f of v.flags) p.why[f] = (p.why[f] || 0) + 1;
      if ((all || t.m === member) && rows.length < limit) rows.push({ who: t.m, co: v.cn, ok: v.ok, keep: !v.ok && v.keep, why: v.flags.map((f) => MUST_WHY[f] || f), ev: v.ev });
    }
    people.push(p);
  }
  people.sort((a, b) => b.n - a.n);
  return { day, on, people, rows, limited: rows.length >= limit };
}
//   since・until・keep（2026-12-15 福井さん「追いかけとナーチャリングは戻して」）：外した時刻（assign_prev.at）がこの間の没収だけを戻す。
//   keep＝その中でも追いかけ・ナーチャリングの会社だけ（mcSeizePlan が残す決まりの follow・nurture と同じ式）。指定しなければ前と同じ
export async function mcBalesSeizeUndo({ name = "", all = false, dry = false, expect = null, since = null, until = null, keep = false } = {}) {
  if (!pool) throw new Error("データベースに接続できません"); await ensureMcBales(); await ensureMcHold();
  const v = String(name || "").trim(); if (!all && !v) throw new Error("名前を指定してください");
  const args = all ? [] : [v];
  let w = `assign_prev->>'why' = 'seize'${all ? "" : ` AND assign_prev->>'m' = $1`}`;
  if (since) { args.push(new Date(since).toISOString()); w += ` AND (assign_prev->>'at')::timestamptz >= $${args.length}::timestamptz`; }
  if (until) { args.push(new Date(until).toISOString()); w += ` AND (assign_prev->>'at')::timestamptz <= $${args.length}::timestamptz`; }
  if (keep) w += ` AND (${T_NUR.replace(/(?<![.\w])data->>/g, "r.data->>")} OR ${balesNextAt("r.")} IS NOT NULL OR ${mcFollowSql("r.")})`;
  if (dry) {
    const c = (await pool.query(`SELECT assign_prev->>'m' AS m, count(*) FILTER (WHERE assign_name = '${BALES_NONE}')::int AS n, count(*) FILTER (WHERE assign_name <> '${BALES_NONE}')::int AS gone,
        max(assign_prev->>'at') AS at FROM mochica_bales_rows r WHERE assign_name IS NOT NULL AND ${w} GROUP BY 1 ORDER BY 2 DESC`, args)).rows;
    return { dry: true, undo: true, all: !!all, name: all ? "" : v, n: c.reduce((s, x) => s + x.n, 0), gone: c.reduce((s, x) => s + x.gone, 0), people: c.map((x) => ({ name: x.m, n: x.n, gone: x.gone, at: x.at })) };
  }
  return mcTodayLocked(async () => {
    const cl = await pool.connect();
    try {
      await cl.query("BEGIN");
      const u = (await cl.query(`WITH t AS (SELECT r.list_key, r.row_key, r.assign_prev AS p FROM mochica_bales_rows r WHERE r.assign_name = '${BALES_NONE}' AND ${w} FOR UPDATE)
        UPDATE mochica_bales_rows r SET assign_email = NULLIF(t.p->>'e',''), assign_name = NULLIF(t.p->>'n',''), assign_prev = NULL
        FROM t WHERE r.list_key = t.list_key AND r.row_key = t.row_key RETURNING r.list_key, r.row_key, t.p`, args)).rows;
      if (expect != null && Number(expect) !== u.length) { await cl.query("ROLLBACK"); return { changed: true, undo: true, expect: Number(expect), n: u.length }; }
      const ho = u.filter((x) => x.p && x.p.ho && x.p.ho.m), hd = u.filter((x) => x.p && x.p.hd && x.p.hd.m);
      if (ho.length) await cl.query(`INSERT INTO mochica_bales_handoff (list_key, row_key, member, email, added_by, added_at)
          SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::timestamptz[]) ON CONFLICT (list_key, row_key) DO NOTHING`,
        [ho.map((x) => x.list_key), ho.map((x) => x.row_key), ho.map((x) => x.p.ho.m), ho.map((x) => x.p.ho.e || null), ho.map((x) => x.p.ho.b || null), ho.map((x) => x.p.ho.at || new Date().toISOString())]);
      if (hd.length) await cl.query(`INSERT INTO mochica_bales_hold (list_key, row_key, member, src, added_at)
          SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::timestamptz[]) ON CONFLICT (list_key, row_key) DO NOTHING`,
        [hd.map((x) => x.list_key), hd.map((x) => x.row_key), hd.map((x) => x.p.hd.m), hd.map((x) => x.p.hd.s || null), hd.map((x) => x.p.hd.at || new Date().toISOString())]);
      await cl.query("COMMIT");
      const per = new Map(); for (const x of u) { const m = (x.p && x.p.m) || ""; per.set(m, (per.get(m) || 0) + 1); }
      if (u.length) console.log(`[mcBales] 没収した会社を元の担当に戻しました：${[...per].map(([m, n]) => `${m} ${n}件`).join("・")}`);
      return { undo: true, all: !!all, name: all ? "" : v, n: u.length, handoff: ho.length, hold: hd.length, people: [...per].map(([m, n]) => ({ name: m, n })) };
    } catch (e) { await cl.query("ROLLBACK").catch(() => {}); throw e; } finally { cl.release(); }
  });
}
// 毎朝の配り直し（2026-12-10 福井さん「今日かける＝かけるリストなので、毎朝のかけるリストをリストの均等化と接続率、アポ率の最大化を実現して」）。
//   MOCHICALL が自動で配った会社（mochica_bales_hold の src が auto:日付）のうち、前の日までに配って、まだだれも手を付けていない会社を、
//   その日いちばん初めに今日の分を作るときに、いったん未割り振りへ戻す。戻した会社は、そのあと各人の補充で人の間に交互に配り直される。
//   なぜ：補充を交互にしても、前の日までに配った会社は配ったときの人に残り続けるので、人の間の差（見込みアポで1.6倍など）が縮まらないため。
//   戻さない会社：アポ・ナーチャリング（追いかけを含む）・配ったあとにかけた会社（MOCHICALL・BALES のどちらでも）・掛け直しの約束がある会社・終わった会社。
//   管理者が配った会社（メンバーを選んで配る・グループ）・BALES の所有者の会社・本人のジャッジ／コネクト情報は、自動で配った印が無いので触らない。
//   1日1回だけ（その日を設定 mcFairRecallDay に残す。再起動しても日中にもう一度戻さない）。その日まだだれも今日の分を作っていないときだけ（昼間は戻さない）。読むのも書くのも DB だけ（AI・有料の API は使わない）
async function mcFairRecall(day, st) {
  if ((st && st.mcFairRecallDay) === day) return 0;
  await saveSettings({ mcFairRecallDay: day });
  //   朝いちばん（その日まだだれも今日の分を作っていない）ときだけ戻す。昼間に動くと、かけている途中の人のリストから会社が消えるため
  //   （本番に出した日の昼間・その日に出勤の遅い人の初めての作り直しなど）。その日はもう戻さず、翌朝に戻す
  const made = (await pool.query(`SELECT 1 FROM mochica_bales_today WHERE day = $1 AND right(owner_key, 1) <> '|' LIMIT 1`, [day]).catch(() => ({ rows: [{}] }))).rows.length;
  if (made) { console.log("[mcToday] 毎朝の配り直し：今日はもうだれかが今日の分を作っているので、戻すのは翌朝にします"); return 0; }
  const u = await pool.query(`WITH t AS (
      SELECT h.list_key, h.row_key, h.member FROM mochica_bales_hold h JOIN mochica_bales_rows r ON r.list_key = h.list_key AND r.row_key = h.row_key
      WHERE h.src LIKE 'auto:%' AND h.src <> $1 AND r.assign_name = h.member
        AND NOT (COALESCE(r.data->>'callResult','') ~ 'アポ獲得')
        AND NOT ${mcNurtureSql("r.")}
        AND NOT (COALESCE(r.data->>'lastCalledAt','') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' AND left(r.data->>'lastCalledAt', 19) >= to_char(h.added_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD"T"HH24:MI:SS'))
        AND NOT EXISTS (SELECT 1 FROM mc_call_leads c WHERE ${leadOfKeys("c", "h.list_key", "h.row_key")} AND (c.last_at >= h.added_at OR c.next_at IS NOT NULL OR c.done)))
    UPDATE mochica_bales_rows r SET assign_name = CASE WHEN r.assign_prev IS NOT NULL THEN '${BALES_NONE}' ELSE NULL END
    FROM t WHERE r.list_key = t.list_key AND r.row_key = t.row_key AND r.assign_name = t.member RETURNING r.list_key, r.row_key, t.member`, [`auto:${day}`]);
  if (!u.rows.length) { console.log("[mcToday] 毎朝の配り直し：戻す会社はありませんでした"); return 0; }
  const L = u.rows.map((x) => x.list_key), K = u.rows.map((x) => x.row_key);
  await pool.query(`DELETE FROM mochica_bales_hold h USING unnest($1::text[], $2::text[]) AS x(lk, rk) WHERE h.list_key = x.lk AND h.row_key = x.rk AND h.src LIKE 'auto:%'`, [L, K])
    .catch((e) => console.warn("[mcToday] 毎朝の配り直し：配った印を消せませんでした", e.message));
  //   MOCHICALL の「かける」に前の日の分として残っていたら外す（かけていない会社だけなので、架電の記録は無い）
  await pool.query(`UPDATE mc_call_leads SET today_day = NULL WHERE src = 'bales' AND src_key = ANY($1::text[]) AND today_day IS NOT NULL AND last_at IS NULL`, [u.rows.map((x) => `${x.list_key}|${x.row_key}`)])
    .catch((e) => console.warn("[mcToday] 毎朝の配り直し：MOCHICALL の今日の印を外せませんでした", e.message));
  const per = new Map(); for (const x of u.rows) per.set(x.member, (per.get(x.member) || 0) + 1);
  console.log(`[mcToday] 毎朝の配り直し：まだ手を付けていない会社 ${u.rows.length}件を戻しました（${[...per].map(([m, n]) => `${m} ${n}件`).join("・")}）。このあと各人の補充で交互に配り直します`);
  return u.rows.length;
}
// MOCHICALL の今日の分で読む列・行の形・補充の候補（2026-12-11）。
//   人の今日の分（mcTodayHold）と、未割り振りのカードの見込み（mcTodayFree）で同じ決まりを使うため、1か所にまとめた。
//   片方だけ直すと「メンバーと未割り振りで数え方が違う」に戻るので、変えるときはここを直す
const mcHoldPick0 = () => { const STG = `COALESCE(r.data->>'lastLeadStageName','')`;
  return `r.list_key, r.row_key, COALESCE(NULLIF(r.data->>'leadSources.0.name',''),'-') AS s, (${BALES_PL}) AS pl, LEAST(GREATEST(COALESCE(r.hot,0),1),3) AS h, r.apo_p AS ap,
      (${STG} ~ '(ジャッジ|コネクト情報)' OR COALESCE(r.data->>'callResult','') ~ '(営業フォロー|資料送付)') AS nur, (${STG} ~ 'コネクト情報') AS cx, r.data->>'lastCalledAt' AS lc, r.data->>'lastActivityAt' AS la, r.data->>'callResult' AS cr,
      (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(r.data) e WHERE e.key ~ '^nextActions\\.[0-9]+\\.(reservedAt|isDone|id)$') AS na, ${MQ_COLS},
      (SELECT f.st FROM mc_flow_rows f WHERE f.list_key = r.list_key AND f.row_key = r.row_key) AS fst, ${EMP_COLS}, ${MC_TEL_SQL("r.")} AS tel`; };
// 会社の電話番号（会社の番号付け mcrebuild.js loadRows・統合の控えと同じ読み方）。今日の分で、同じ電話番号の会社を2回入れないために読む
const MC_TEL_SQL = (p = "r.") => `COALESCE(NULLIF(${p}data->>'companyTel1',''), NULLIF(${p}data->>'company_tel1',''), ${p}data->>'personalTel', '')`;
// 同じ電話番号の会社を、同じ日の今日の分に2回入れない（2026-12-14 オーナー決定「同じ受付に同じ日に2回かけない」）。
//   電話だけが同じで会社名に共通点の無い2社は、段階2で別の会社にした（mcrebuild.js の groupCompanies。関係は「電話が同じ」）。
//   別の会社のまま両方を今日の分に入れると、同じ受付に1日2回かけてしまうので、電話番号の下10けたが同じ会社は1日1社だけにする。
//   ・約束（グループで配った・追いかけ・本人のコネクト情報）は必ず残す（時刻や管理者の指定があるため）。そのほかは、同じ番号のうち並び（ord）の上の1社だけ。
//   ・ほかの人の今日の分（takenTel）にもう入っている番号の会社も入れない（同じ受付には、だれがかけても1日1回）。先に今日の分を作った人が持つ。
//   ・外した会社は手持ちに残る（担当は変えない）。翌日以降、相手の会社をかけ終われば（直近にかけた会社は今日の分に入らない）こちらが入る。
//   keep＝約束と同じく必ず残す会社（今日もうかけた会社）の集まり。
//   返り値 { items, self＝自分の分の中で重なって外した数, other＝押さえた番号（takenTel：ほかの人の今日の分・今日もうかけた会社）と重なって外した数 }
export function mcTelDedupe(items, ord, takenTel = null, keep0 = null) {
  const must = (x) => !!(x.grp || x.ov || x.fu || x.pin || (keep0 && keep0.has(x)));
  const used = new Set(), keep = new Set(); let self = 0, other = 0;
  //   約束を先に（約束は必ず残し、その番号を押さえる）、そのあと並びの順
  const sorted = [...items].sort((a, b) => (must(b) ? 1 : 0) - (must(a) ? 1 : 0) || ord(a, b));
  for (const x of sorted) {
    const t = x.tel || "";
    if (must(x) || !t) { keep.add(x); if (t) used.add(t); continue; }
    if (takenTel && takenTel.has(t)) { other++; continue; }
    if (used.has(t)) { self++; continue; }
    used.add(t); keep.add(x);
  }
  return { items: items.filter((x) => keep.has(x)), self, other };
}
// 今日の分に入れてはいけない電話番号（下10けた）：ほかの人の今日の分（同じリスト・同じ日・同じ所有者の列）に入っている会社と、
//   自分の今日の分のうち今日もうかけた会社（作り直すとアポ獲得・お断りなどで候補から外れるが、同じ番号の別の会社をその日に入れないため）。
//   未割り振りの分（名前が空）は人ではないので見ない
async function mcTodayTelsTaken(listKey, col, val, day) {
  const pre = `${String(col).slice(0, 80)}|`, me = `${pre}${String(val).slice(0, 200)}`;
  const ts = (await pool.query(`SELECT owner_key, keys, ext FROM mochica_bales_today WHERE list_key = $1 AND day = $2 AND left(owner_key, $3) = $4 AND right(owner_key, 1) <> '|'`,
    [listKey, day, pre.length, pre])).rows;
  const L = [], K = [], mine = [];
  for (const t of ts) {
    const own = t.owner_key === me;
    for (const k of Array.isArray(t.keys) ? t.keys : []) { if (own) mine.push([listKey, String(k)]); else { L.push(listKey); K.push(String(k)); } }
    for (const x of Array.isArray(t.ext) ? t.ext : []) { if (own) mine.push([String(x[0]), String(x[1])]); else { L.push(String(x[0])); K.push(String(x[1])); } }
  }
  if (mine.length) for (const r of await mcCalledAmong(mine, day)) { L.push(r.list_key); K.push(r.row_key); }
  if (!L.length) return new Set();
  const rs = (await pool.query(`SELECT ${MC_TEL_SQL("r.")} AS tel FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at
      WHERE (r.list_key, r.row_key) IN (SELECT u.a, u.b FROM unnest($1::text[], $2::text[]) AS u(a, b))`, [L, K])).rows;
  return new Set(rs.map((r) => phoneTail10(r.tel)).filter(Boolean));
}
//   p＝アポ確率（夜に学んだもの。まだ無い行は、今までのかたまりごとのアポ率）。pv は前の優先度の名残で、全部同じ値（並びに効かない）（2026-11-27）
//   fc＝アポ獲得条件（段6）に当てはまる、fb＝ICP スコア B 以上（段5まで来た）。当てはまるコールドはウォームの枠に入れる（2026-11-29 福井さん）
function mcHoldToL(listKey, day, rate, flowOn) {
  const nextDay = (na) => { let t = null; for (let i = 0; i < 50; i++) { if (!na || na[`nextActions.${i}.id`] == null && na[`nextActions.${i}.reservedAt`] == null) break;
    if (String(na[`nextActions.${i}.isDone`]) === "true") continue; const x = Date.parse(na[`nextActions.${i}.reservedAt`]); if (Number.isFinite(x) && (t == null || x < t)) t = x; } return t == null ? "" : jstDay(t); };
  return (c) => { const nd = nextDay(c.na), h = Number(c.h) || 1, ext = c.list_key !== listKey;
    const fs = flowOn && c.fst != null ? Number(c.fst) : null, fc = fs != null && fs >= 6, fb = fs != null && fs >= 5;
    return { k: c.row_key, l: c.list_key, ext, id: ext ? `${c.list_key}\t${c.row_key}` : c.row_key, pv: 2, h, p: c.ap != null ? Number(c.ap) : rate(c.s, c.pl, c.h), ap: c.ap != null, pl: c.pl, s: c.s || "-", nd, due: !!nd && nd <= day,
      cn: rate && rate.conn ? rate.conn(c.s, c.h) : null, lc: c.lc ? Date.parse(c.lc) || 0 : 0, la: c.la ? Date.parse(c.la) || 0 : 0, cat: c.nur || !!nd || h >= 3 ? 0 : h === 2 || fc ? 1 : 2, fc, fb, pin: false, cr: c.cr || "", nur: !!c.nur,
      tel: phoneTail10(c.tel) }; };   // tel＝電話の下10けた（同じ番号の会社を今日の分に2回入れないため。mcTelDedupe）
}
//   補充で配れる会社の候補：主のリストで所有者も担当も無い会社と、SF リードでだれにも渡していない会社。ナーチャリング（追いかけを含む）で MOCHICALL のだれかが持っている会社は入れない。
//   引数は $1＝主のリスト・$2＝その取り込み・$3＝所有者の列。own＝所有者の式・canCall＝かけてよい行の式
const mcFairPoolSql = (pick0, own, canCall, nurHeld = true) => `SELECT ${pick0}, ${mcRefillOwnSql("$3")} AS bo, r.data->>'companyName' AS cn, r.sf->'lead'->>'id' AS lid FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.status IS DISTINCT FROM 'running'
        WHERE ${VIS} AND ${canCall} AND (r.list_key <> $1 OR r.run_at = $2) AND (
          (r.list_key = $1 AND ${own} = '')
          OR (l.src = 'sf' AND COALESCE(NULLIF(r.assign_name, '${BALES_NONE}'), '') = '' AND NOT EXISTS (SELECT 1 FROM mochica_bales_handoff h WHERE h.list_key = r.list_key AND h.row_key = r.row_key)))
        ${nurHeld ? `AND ${mcNurHeldSql("r.")} IS NULL` : ""}`;
// 補充の候補のうち、ナーチャリング（追いかけを含む）で MOCHICALL のだれかが持っている会社（2026-12-15 朝の直し）。
//   前は候補の1社ずつに mcNurHeldSql をかけていたが、未割り振りが増えた朝に問い合わせが返らなくなり、全員の今日の分が作られなかった。
//   担当のいるリード（担当あり・人の約束あり）だけを先に絞り、その会社だけナーチャリングかを確かめる。答えは同じ（mcNurHeldSql と同じ決まり）
async function mcFairNurHeld(keys) {
  if (!keys.length) return new Set();
  const r = await mcQueryCapped(`SELECT c.src_key FROM mc_call_leads c JOIN mc_call_leads k ON k.id = COALESCE(c.dup_of, c.id)
      JOIN mochica_bales_rows r ON r.list_key = ${listKeyOfLead("c")} AND r.row_key = ${rowKeyOfLead("c")}
      WHERE c.src = 'bales' AND c.src_key = ANY($1::text[]) AND NOT k.done AND (k.assigned_to IS NOT NULL OR ${MC_CHASE_SQL("k")})
        AND ${mcHolderSql("k")} IS NOT NULL AND (${MC_CHASE_SQL("k")} OR ${mcNurtureSql("r.")})`, [keys], 60e3);
  return new Set(r.rows.map((x) => x.src_key));
}
// 時間切れ付きの問い合わせ（2026-12-15）。今日の分は1人ずつ順番に作るので、1つの問い合わせが返らないと全員が止まる。
//   ms を超えたら DB 側で打ち切り（statement_timeout）、呼ぶ側の catch で「補充なし」にして今日の分は手持ちで作る
async function mcQueryCapped(sql, params, ms) {
  const c = await pool.connect();
  try { await c.query(`SET statement_timeout = ${Math.round(ms)}`); return await c.query(sql, params); }
  finally { await c.query("RESET statement_timeout").catch(() => {}); c.release(); }
}
// 未割り振りのカードの「今日かける見込みアポ率」（2026-12-11 福井さん「未割り振りの見込みアポが、配っているメンバーより大きいのはなぜ」→「メンバーと同じ決まりで数える」）。
//   前は統合前の作り方のまま（未割り振り全体から、ナーチャリング → ホット・ウォームをアポ確率の高い順に、上位150件だけ選ぶ）で、
//   直近14日に動きがあった・断られた・次にかける日が先・検討時期待ちの会社も外していなかった。配れない会社も入った上澄みの平均なので、
//   手持ち全部の平均のメンバーより高く出ていた。いまは毎朝の補充で配れる会社と同じ決まり（mcFairPoolSql・BALES の所有者・MQL・従業員数・
//   直近14日・今日入れない会社）で選んだ会社を全部並べ、その平均を出す。
//   読むだけ（担当は付けない・配らない）。今日入れない会社の判定は、その日の補充で覚えた結果（_fairOut）があれば使い、無い会社だけ判定する。
//   覚えた結果には書き足さない（未割り振りでは、人ごとに変わる「掛け直しの時刻待ち」を見ていないため、補充の判定に混ぜると配ってはいけない会社を配りうる）
async function mcTodayFree(listKey, run_at, col, day, rate) {
  const pick0 = mcHoldPick0(), own = `COALESCE(${colX(col, "$3", "r.")},'')`, toL = mcHoldToL(listKey, day, rate, await mcFlowFresh(true));
  //   BALES の所有者がいる会社（ほかのリストでも、同じ会社・同じ SF リードを含む）は、その人にしか配らないので入れない。読めなければ外さない（見込みの数を出すだけなので）
  const others = await mcOwnedByOthers(listKey, run_at, col, "").catch((e) => { console.warn("[mcToday] 未割り振りの見込み：BALES の所有者を読めませんでした（外さずに数えます）", e.message); return null; });
  const raw0 = (await pool.query(mcFairPoolSql(pick0, own, bCanCall()), [listKey, run_at, col])).rows;
  const raw1 = others ? raw0.filter((x) => !others(x)) : raw0;
  const mq = mcMqlGateOn() && raw1.length ? await mcBalesMqlOut(raw1).catch((e) => { console.warn("[mcToday] 未割り振りの見込み：MQL を判定できませんでした（外さずに数えます）", e.message); return new Map(); }) : new Map();
  const sk = (x) => `${x.l}|${x.k}`;
  const ok1 = raw1.filter((x) => !mq.has(`${x.list_key}|${x.row_key}`) && !empOut(x)).map(toL);
  const fresh = ok1.filter((x) => !isRecent(Math.max(x.lc || 0, x.la || 0), { day, nd: x.nd, fu: x.fu }));
  const fo = _fairOut && _fairOut.day === day ? _fairOut : null;
  const chk = _mcTodayOut ? fresh.filter((x) => !(fo && (fo.ok.has(sk(x)) || fo.bad.has(sk(x))))) : [];
  const w = chk.length ? await _mcTodayOut(chk.map((x) => ({ sk: sk(x), cr: x.cr, lc: x.lc, la: x.la, nd: x.nd, fu: !!x.fu })), day, { listKey, col, val: "" })
    .catch((e) => { console.warn("[mcToday] 未割り振りの見込み：今日入れない会社を判定できませんでした（外さずに数えます）", e.message); return new Map(); }) : new Map();
  const out0 = fresh.filter((x) => !(fo && fo.bad.has(sk(x))) && !w.has(sk(x)));
  //   必須の証拠（2026-12-11 福井さん。server/mcmust.js・設定は mc_flow_cfg）：補充と同じく、証拠がそろわない会社は数えない。読めなければ外さない（見込みの数を出すだけなので）
  const mustUse = await mustOn(pool).catch(() => null);
  const mu = mustUse && out0.length ? await mustCheck(pool, out0.map((x) => ({ l: x.l, k: x.k })), { humanWhy: MC_WHY_HUMAN }) : null;
  const out = (mu ? out0.filter((x) => { const v = mu.get(sk(x)); return v && v.ok; }) : out0).sort(fairOrd);
  const ap = out.filter((x) => x.ap);
  //   内訳は、カードの吹き出し（title）がそのまま使う名前で返す（予定のナーチャリング・予定のそのほか・過去失注・新規）
  const info = { free: true, n: out.length, exp: out.length ? out.reduce((t, x) => t + x.p, 0) / out.length : 0, v: BALES_TODAY_V,
    due_nurture: out.filter((x) => x.nur && x.due).length, due_other: out.filter((x) => !x.nur && x.due).length,
    pastlost: out.filter((x) => !x.due && x.pl).length, newlist: out.filter((x) => !x.due && !x.pl).length, ext_n: out.filter((x) => x.ext).length,
    //   外した数（pool＝候補・owned＝BALES の所有者がいる・mql・emp＝従業員数・recent＝直近14日・out＝今日入れない会社）
    free_out: { pool: raw0.length, owned: raw0.length - raw1.length, mql: mq.size, emp: raw1.length - mq.size - ok1.length, recent: ok1.length - fresh.length, out: fresh.length - out0.length, ...(mustUse ? { must: out0.length - out.length } : {}) },
    ap_n: ap.length, ap_sum: ap.reduce((t, x) => t + x.p, 0) };
  return { keys: out.filter((x) => !x.ext).map((x) => x.k), ext: out.filter((x) => x.ext).map((x) => [x.l, x.k]), info };
}
async function mcTodayHold(listKey, run_at, col, val, day, rate, { dry = false, extra = [], raw = false, total = TODAY_N, exclude = null, fairK: fixK = null } = {}) {
  const TN = total;   // 今日の分の件数（日中の補充では「足す件数」。exclude＝すでに今日の分に入れた会社は選ばない）
  await ensureMcHold();
  // BALES の所有者がほかの人の会社は、本人の手持ちにも補充にも入れない（2026-11-26 福井さん）
  const others = await mcOwnedByOthers(listKey, run_at, col, val).catch((e) => { console.warn("[mcToday] BALES の所有者を読めませんでした", e.message); return null; });
  //   読めなければ補充はしない（ほかの人の会社を配るよりは、手持ちが300件に足りないほうがよい）
  // すでに補充で配ってしまった、ほかの人の会社は戻す（自動で配ったものだけ。管理者が割り振り・追加したものは触らない）。
  //   戻し先：未割り振りにしていたもの（assign_prev あり）は未割り振りへ、そうでないものは担当を空に（＝BALES の所有者のもの）
  if (others && !dry) {
    const hd = (await pool.query(`SELECT DISTINCT h.list_key, h.row_key, ${mcRefillOwnSql("$3")} AS bo, r.data->>'companyName' AS cn, r.sf->'lead'->>'id' AS lid
        FROM mochica_bales_hold h JOIN mochica_bales_rows r ON r.list_key = h.list_key AND r.row_key = h.row_key
        WHERE h.member = $1 AND h.src LIKE 'auto:%' AND r.assign_name = $1 AND (r.list_key <> $2 OR r.run_at = $4)`, [val, listKey, col, run_at])
      .catch((e) => { console.warn("[mcToday] 配った手持ちを読めませんでした", e.message); return { rows: [] }; })).rows.filter(others);
    if (hd.length) {
      const L = hd.map((x) => x.list_key), K = hd.map((x) => x.row_key);
      const u = await pool.query(`UPDATE mochica_bales_rows r SET assign_name = CASE WHEN r.assign_prev IS NOT NULL THEN '${BALES_NONE}' ELSE NULL END
          FROM unnest($1::text[], $2::text[]) AS x(lk, rk) WHERE r.list_key = x.lk AND r.row_key = x.rk AND r.assign_name = $3`, [L, K, val]);
      await pool.query(`DELETE FROM mochica_bales_hold h USING unnest($1::text[], $2::text[]) AS x(lk, rk) WHERE h.list_key = x.lk AND h.row_key = x.rk AND h.member = $3`, [L, K, val])
        .catch((e) => console.warn("[mcToday] 配った印を消せませんでした", e.message));
      //   MOCHICALL の「かける」に今日の分として出ていたら外す（掛け直しの予定・架電の記録は消さない）
      await pool.query(`UPDATE mc_call_leads SET today_day = NULL WHERE src = 'bales' AND src_key = ANY($1::text[]) AND today_day IS NOT NULL`, [hd.map((x) => `${x.list_key}|${x.row_key}`)])
        .catch((e) => console.warn("[mcToday] MOCHICALL の今日の印を外せませんでした", e.message));
      console.log(`[mcToday] ${val} の手持ちから、BALES の所有者がほかの人の会社を戻しました：${u.rowCount}件`);
    }
  }
  const st = await getSettings().catch(() => ({}));
  //   その日いちばん初めの作り直しなら、前の日までに自動で配って手を付けていない会社を戻してから作る（毎朝の配り直し。mcFairRecall）。
  //   戻せなくても今日の分は作る（配り直しが無いだけで、「かける」は止めない）
  if (!dry && !raw) await mcFairRecall(day, st).catch((e) => console.warn("[mcToday] 毎朝の配り直しができませんでした（今日の分はそのまま作ります）", e.message));
  //   割合の枠はやめた（2026-12-10 福井さん「バランス、全力、コールドみたいな割り振り枠の概念はなくしてほしい」）。
  //   前は人ごとの選び方（全力でアポ 70/25/5・バランス 40/40/20・コールド育成 15/25/60）と、管理者が決める人ごとの配分（どのグループから何件）で、
  //   補充する会社の種類を枠で決めていた。枠を埋めるためにアポ確率の低い会社を先に配ることがあり、人によって中身もばらばらだった。
  //   いまは全員同じ1本の並び（約束の日 → アポ確率 → 接続率。server/mcfair.js）で、上の会社を人の間で交互に配る。
  //   決めてあった選び方（settings.mcTodayMode）と配分（mc_today_mix の表）は消さずに残している（読まないだけ）
  const mixCfg = null;
  const STG = `COALESCE(r.data->>'lastLeadStageName','')`;
  const pick0 = mcHoldPick0();
  //   流れの段（2026-11-29 福井さん）：段6（アポ獲得条件）に当てはまる会社はウォームの枠へ、ICP B 以上で今かける理由が無い会社はコールド育成の枠の先頭へ。
  //   流れをまだ数えていない・古い（36時間より前）ときは使わない（今までの枠の決め方のまま）
  const flowOn = await mcFlowFresh(dry);
  const canCall = bCanCall(), own = `COALESCE(${colX(col, "$3", "r.")},'')`;
  // 手持ち（主のリスト）：kinbot で割り振った会社＋本人のコネクト情報獲得・ジャッジ＋本人の追いかけ（BALES の次回アクション）
  //   追いかけ（2026-11-27 福井さん）：BALES の所有者のままの会社でも、次回アクションが残っているものは手持ちに入れる（今週の精査の対象から外す）。
  //   fu＝追いかけ中（MOCHICALL で予定日のあとにかけたものは外す）、fu_at＝その予定日時
  //   所有者が本人の別の書き方の会社（「趙彩娟」の人の「趙」の行）も本人の手持ちに入れる（2026-12-09 ownerAliasMap）。別名の無い人は今までどおり
  const al = await ownerAliasesOf(listKey, run_at, col, val).catch((e) => { console.warn("[mcToday] 名前の別の書き方を読めませんでした（今までどおり作ります）", e.message); return []; });
  const ownW = al.length > 1 ? `regexp_replace(${own}, '[\\s　]+', '', 'g') = ANY($5::text[])` : `${own} = $4`;
  const mine = (await pool.query(`SELECT ${pick0}, ${balesFollowSql("r.")} AS fu, ${balesNextAt("r.")} AS fu_at FROM mochica_bales_rows r WHERE r.list_key=$1 AND r.run_at=$2 AND ${VIS} AND ${canCall}
      AND ${ownW} AND (COALESCE(r.assign_name,'') = $4 OR ${STG} ~ '(ジャッジ|コネクト情報)' OR ${balesFollowSql("r.")})`, al.length > 1 ? [listKey, run_at, col, val, al] : [listKey, run_at, col, val])).rows;
  // 手持ち（ほかのリスト）：SF・CSV のリストでその人の担当の会社と、その人に渡した会社（取り込み直して担当が空に戻っていても渡した印で入れる）
  const other = (await pool.query(`SELECT ${pick0} FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.list_key <> $1 AND l.status IS DISTINCT FROM 'running'
      WHERE ${VIS} AND ${canCall} AND (r.assign_name = $2 OR (COALESCE(r.assign_name,'') = '' AND EXISTS (SELECT 1 FROM mochica_bales_handoff h WHERE h.list_key = r.list_key AND h.row_key = r.row_key AND h.member = $2)))`,
    [listKey, val]).catch((e) => { console.warn("[mcToday] ほかのリストの手持ちを読めませんでした", e.message); return { rows: [] }; })).rows;
  const toL = mcHoldToL(listKey, day, rate, flowOn);
  //   本人の手持ちのコネクト情報獲得は、ナーチャリングとして毎日の選び直しで入れ替えない（pin）（2026-11-26 福井さん）。
  //   補充で配る候補（未割り振り・SF リード）はまだ本人のものと決まっていないので pin にしない
  //   MQL で外れる会社は手持ちに数えない＝今日の100件にも入らず、300件の残りは補充で埋まる（2026-11-27）。担当は付けたまま・消さない。
  //   判定できなかったときは外さずに作る（「かける」に出す直前でもう一度外れるので、かけてはいけない会社にはかからない）
  const gate = mcMqlGateOn();
  const mqOut = gate ? await mcBalesMqlOut([...mine, ...other]).catch((e) => { console.warn("[mcToday] MQL の判定ができませんでした（外さずに作ります）", e.message); return new Map(); }) : new Map();
  const mqHold = mqlCount(new Set([...mine, ...other].map((c) => `${c.list_key}|${c.row_key}`)), mqOut);
  let mqRefill = 0;
  //   追いかけ（fu）で予定日が今日以前のものも pin にする（予定の日に必ず今日の100件に入れる。2026-11-27 福井さん）。fa＝その予定日時（MOCHICALL の掛け直しの時刻にする）
  const mqIds = new Set([...mine, ...other].filter((c) => mqOut.has(`${c.list_key}|${c.row_key}`)).map((c) => (c.list_key !== listKey ? `${c.list_key}\t${c.row_key}` : c.row_key)));
  //   従業員数99名以下（BALES に人数が無く企業調査で分かったもの）も手持ちに数えない（2026-11-30。担当は付けたまま）
  let empHold = 0;
  const H = new Map(); for (const c of [...mine, ...other]) { if (mqOut.has(`${c.list_key}|${c.row_key}`)) continue; if (empOut(c)) { empHold++; continue; } const x = toL(c);
    const fd = c.fu && c.fu_at ? jstDay(new Date(c.fu_at).getTime()) : ""; x.fu = !!fd && fd <= day; if (x.fu) { x.fa = new Date(c.fu_at).toISOString(); x.cat = 0; x.ov = Date.parse(x.fa) <= Date.now(); }
    x.pin = !!c.cx || x.fu; if (!H.has(x.id)) H.set(x.id, x); }
  // グループの会社（2026-12-01 福井さん「特定のリード（グループ）を指定して、今日かけるリストに配る」）：止めていないグループで本人に入れた会社のうち、まだかけていないもの。
  //   所有者が本人のまま（BALES の所有者が本人で kinbot の担当なし）の会社は上の手持ちに入っていないことがあるので、ここで足す。
  //   読めなければ、いつもの作り方で作る（グループが入らないだけで、今日の分は止めない）
  const grpRows = await mcGrpPushRowsOf(listKey, col, val, pick0, canCall).catch((e) => { console.warn("[mcToday] グループの会社を読めませんでした（いつもの作り方で作ります）", e.message); return []; });
  const grpOut = gate && grpRows.length ? await mcBalesMqlOut(grpRows).catch(() => new Map()) : new Map();
  //   グループの会社は全部手持ちに入れる（2026-12-02 福井さん「配られるリードが少なすぎる。今日かけるリストを上書きする形ですべて配って」。
  //   前は1日100件までにしていた）。グループの会社は300件の枠の外として数える（下の切り方・担当の外し方・補充はグループ以外の会社だけで見る）
  let grpLeft = 0;
  for (const x of grpRows.filter((c) => !grpOut.has(`${c.list_key}|${c.row_key}`)).map(toL).sort((a, b) => b.p - a.p)) {
    grpLeft++; const h = H.get(x.id);
    if (h) h.grp = true; else { x.grp = true; H.set(x.id, x); } }
  const grpIds = new Set([...H.values()].filter((x) => x.grp).map((x) => x.id));
  //   必須の証拠（2026-12-11 福井さん「新卒媒体掲載・従業員数100名以上・直近1か月でコールで断られた企業を除くを、エビデンス込みで必須項目として配って」。server/mcmust.js）：
  //   手持ちのうち証拠がそろわない会社は今日の分に入れない（担当は付けたまま。持ちから抜くのはリスト管理の没収の must＝mcBalesSeize）。
  //   残す会社：グループ（管理者が指定した会社）・ナーチャリング・追いかけ・約束の日が来た会社・人が決めた掛け直し・今日かけた会社。
  //   読めなかったときは外さない（今ある手持ちを、確かめられないだけで今日の分から消さない）。どれを見るかは mc_flow_cfg の設定
  let mustHold = 0, mustRefill = 0;
  const mustUse = await mustOn(pool).catch(() => null);
  if (mustUse && H.size) {
    //   2026-12-14 福井さん「抜け道も閉じて」：グループ・ナーチャリング・追いかけ・約束の日・人が決めた掛け直しの会社も、
    //   従業員100名以上の証拠が無ければ今日の分に入れない（前はこれらを確かめずに入れていたので、99名以下の会社がかけるリストに出た）。
    //   これらの会社で見るのは従業員数だけ（新卒媒体・お断りはいままでどおり見ない）。今日かけた会社は残す（記録が画面から消えないように）
    const exempt = (x) => x.grp || x.pin || x.nur || x.due || x.fu;
    const mc0 = [...H.values()];
    const mu = mc0.length ? await mustCheck(pool, mc0.map((x) => ({ l: x.l, k: x.k })), { humanWhy: MC_WHY_HUMAN }) : new Map();
    //   管理者の例外（mc_flow_force）に登録した会社は、従業員数の証拠が無くても外さない（2026-12-23）。例外は「条件に関係なくかける」と
    //   管理者が決めた会社なのに、ここだけが例外を知らず、施策（グループ）で入れた会社が今日の分から黙って消えていた（足立さんで34社）。
    //   99名以下と分かっている会社は、下の「今日の分に入れない会社」（out）で今までどおり外れる
    const forced = mu ? await mcForcedOf(mc0.filter((x) => { const v = mu.get(`${x.l}|${x.k}`); return v && !v.ok; })) : new Set();
    if (mu) for (const x of mc0) {
      const v = mu.get(`${x.l}|${x.k}`); if (!v || v.ok || forced.has(`${x.l}|${x.k}`)) continue;
      const drop = exempt(x) ? v.flags.includes("evEmp") && !v.today : !v.keep;
      if (drop) { H.delete(x.id); mustHold++; }
    }
  }
  const hold0 = H.size;
  //   配る前の下見：足す会社も、手持ちと同じ決まり（かけられる・MQL）で数える
  let extraN = 0;
  if (dry && extra.length) {
    const xr = (await pool.query(`SELECT ${pick0} FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.status IS DISTINCT FROM 'running'
        WHERE (r.list_key, r.row_key) IN (SELECT u.a, u.b FROM unnest($1::text[], $2::text[]) AS u(a, b)) AND ${VIS} AND ${canCall}`, [extra.map((x) => String(x.l)), extra.map((x) => String(x.k))])).rows;
    const xo = gate && xr.length ? await mcBalesMqlOut(xr).catch(() => new Map()) : new Map();
    for (const c of xr) { if (xo.has(`${c.list_key}|${c.row_key}`) || empOut(c)) continue; const x = toL(c); if (!H.has(x.id)) { H.set(x.id, x); extraN++; } }
  }
  // 手持ちの上限（300件）はなくした（2026-12-08 福井さん「上限撤回しろ」で強制をやめ、2026-12-10 福井さん「300件上限は撤廃してください」
  //   「網羅的に上限撤廃」「今日かける＝かけるリスト」で補充の目標の300件もやめた）。
  //   前は ①手持ちを300件に切る ②300件を超えた担当を外す ③300件に足りない分だけ補充する、をしていた。いまは手持ちの件数を見ない。
  //   補充は「残っている配れる会社のうち、自分の取り分（人数で割った分）を全部」（下の補充・server/mcfair.js）。
  //   今日かけられない会社（飛ばした・断り・次にかける日が先・直近にかけた など＝freeIds）は、数えて画面に出すだけ（hold_use＝今日かけられる手持ち）
  //   ここで読んだ判定（sk0・ow0）は、下の「今日の分に入れない会社」でもそのまま使う（手持ちが上限なしで大きくなったので、手持ち全部の判定を2回かけないため。2026-12-10）
  const freeIds = new Set(), seen0 = new Set();
  let sk0 = new Set(), ow0 = new Map();
  if (H.size) {
    const hv = [...H.values()].filter((x) => !x.grp);
    for (const x of hv) seen0.add(`${x.l}|${x.k}`);
    sk0 = await mcSkippedKeys(hv.map((x) => `${x.l}|${x.k}`)).catch((e) => { console.warn("[mcToday] 飛ばした会社を読めませんでした（数えずに作ります）", e.message); return new Set(); });
    ow0 = _mcTodayOut ? await _mcTodayOut(hv.map((x) => ({ sk: `${x.l}|${x.k}`, cr: x.cr, lc: x.lc, la: x.la, nd: x.nd, fu: !!x.fu })), day, { listKey, col, val })
      .catch((e) => { console.warn("[mcToday] 今日の分に入れない会社を判定できませんでした（数えずに作ります）", e.message); return new Map(); }) : new Map();
    for (const x of hv) { const sk = `${x.l}|${x.k}`; if (sk0.has(sk) || ow0.get(sk)) freeIds.add(x.id); }
  }
  // 補充：未割り振り・SF リードのうち配れる会社を、1本の並び（約束の日 → アポ確率 → 接続率）で人の間で交互に配る（2026-12-10）。件数の目標は持たない
  let refilled = 0, fairN = null;
  const need = Infinity;
  //   管理者が担当を全部外した人（mcHoldStop）には補充しない（2026-12-01）
  //   役割で配り直した日（mcroledeal.js が設定 mcRoleDealDay に入れる）は、補充しない（2026-12-15 福井さん「1人約500件・役割どおり」。
  //   補充は未割り振りの会社を全部、人数おきに配るので、配り直したあとに開いた人へ数千件が足されて役割と件数が崩れるため。翌日からはいつもどおり）
  const stopped = (Array.isArray(st.mcHoldStop) && st.mcHoldStop.includes(val)) || st.mcRoleDealDay === day;
  //   名簿の人だけに配る（上の setFairPeople）。名簿を読めないときも配らない（配りすぎるより、配らないほうがよい）
  const fairSet = !dry && need > 0 ? await fairPeopleNow() : undefined;
  const notPerson = fairSet === null || (fairSet instanceof Set && !fairSet.has(fairNameKey(val)));
  if (notPerson && !dry) console.log(`[mcToday] ${val} はインターン生の名簿の人ではないので、補充はしません（今日の分は手持ちだけで作ります）`);
  if (need > 0 && others && !dry && !stopped && !notPerson) {
    //   ナーチャリング（追いかけを含む）で MOCHICALL のだれかが持っている会社も補充に入れない（2026-12-10 福井さん「ナーチャリングのものははがさない」。mcNurHeldSql）
    //   補充の候補から、持ち主がほかの人の会社を外す。本人が持ち主のものは本人だけに配る（2026-11-26 福井さん）。
    //   未割り振りに戻した会社（過去失注を含む）は持ち主なしなので配る（2026-12-22 福井さん。持ち主の決まりは mcRefillOwnSql）
    //   2026-12-15：候補は時間切れ付き（60秒）で集め、ナーチャリングの持ち主の確かめは担当のいる会社だけ別に1回（mcFairNurHeld）。返らないと全員の今日の分が止まるため
    const t0p = Date.now();
    const raw1 = (await mcQueryCapped(mcFairPoolSql(pick0, own, canCall, false),
      [listKey, run_at, col], 60e3).catch((e) => { console.warn("[mcToday] 補充の候補を読めませんでした（今回は補充しません）", e.message); return { rows: [] }; })).rows.filter((x) => !others(x));
    const nh = await mcFairNurHeld(raw1.map((x) => `${x.list_key}|${x.row_key}`)).catch((e) => { console.warn("[mcToday] 補充の候補のナーチャリングを確かめられませんでした（今回は補充しません）", e.message); return null; });
    const raw0 = nh ? raw1.filter((x) => !nh.has(`${x.list_key}|${x.row_key}`)) : [];
    console.log(`[mcToday] ${val} の補充の候補 ${raw0.length}件（ナーチャリングで外した ${nh ? nh.size : "-"}件・${Date.now() - t0p}ms）`);
    //   補充の候補からも MQL で外れる会社を外す（配らない＝担当も付けない）（2026-11-27）
    const out0 = gate && raw0.length ? await mcBalesMqlOut(raw0).catch((e) => { console.warn("[mcToday] 補充の候補の MQL を判定できませんでした（外さずに配ります）", e.message); return new Map(); }) : new Map();
    mqRefill = out0.size;
    //   BALES の最終架電が直近14日以内の会社は、はじめから候補に入れない（上位が全部これだと、選び直しの8回でも良い会社に届かず補充が止まるため）。約束の日が来ている会社は入れる
    const pool0 = raw0.filter((x) => !out0.has(`${x.list_key}|${x.row_key}`) && !empOut(x)).map(toL).filter((x) => !H.has(x.id)).filter((x) => !isRecent(Math.max(x.lc || 0, x.la || 0), { day, nd: x.nd, fu: x.fu }));
    //   必須の証拠（2026-12-11。上の手持ちと同じ server/mcmust.js）：証拠がそろう会社だけ配る。
    //   読めなかったときは配らない（必須の条件なので、確かめられないまま配らない。手持ちは上で残している）
    if (mustUse && pool0.length) {
      const mu = await mustCheck(pool, pool0.map((x) => ({ l: x.l, k: x.k })), { humanWhy: MC_WHY_HUMAN });
      for (let i = pool0.length - 1; i >= 0; i--) { const v = mu ? mu.get(`${pool0[i].l}|${pool0[i].k}`) : null; if (!v || !v.ok) { pool0.splice(i, 1); mustRefill++; } }
    }
    //   並び：約束の日 → アポ確率（0.1% きざみ）→ 接続率（2026-12-10。前は種類ごとの割合の枠で選び、接続率は見ていなかった）
    const sorted0 = [...pool0].sort(fairOrd);
    //   人の間で公平に（2026-12-10 福井さん「リストの均等化」）：まだ今日の分を作っていない人数おきに上から取る（日中の足しは今日作った人数おき）。
    //   前は開いた人が上から取っていたので、先に「かける」を開いた人ほどアポ確率の高い会社を持っていった。決まりは server/mcfair.js。
    //   人数を読めなければ1人とみなす（上から取る＝前と同じ）
    const fairRows = (await pool.query(`SELECT substr(owner_key, $2) AS m, bool_or(day = $3) AS today FROM mochica_bales_today
        WHERE list_key = $1 AND left(owner_key, $4) = $5 AND right(owner_key, 1) <> '|' AND day >= $6 GROUP BY 1`,
      [listKey, `${String(col).slice(0, 80)}|`.length + 1, day, `${String(col).slice(0, 80)}|`.length, `${String(col).slice(0, 80)}|`, jstDay(Date.now() - 7 * 864e5)])
      .catch((e) => { console.warn("[mcToday] 公平に配るための人数を読めませんでした（上から配ります）", e.message); return { rows: [] }; })).rows
      .filter((r) => !(Array.isArray(st.mcHoldStop) && st.mcHoldStop.includes(r.m)))
      .filter((r) => !(fairSet instanceof Set) || fairSet.has(fairNameKey(r.m)));   // 名簿にない名前（別の書き方・インターン生でない所有者）は数えない
    //   朝（今日まだ作っていない人）は「自分＋まだ作っていない人」の人数おき、もう今日作った人の作り直し・日中の足しは「ふだん動いている人（直近7日）」の人数おき。
    //   作り直しで1人おき（全部）になって、まだ開いていない人の取り分まで1人が持っていかないようにするため
    const again = fairRows.some((r) => r.m === val && r.today);   // 今日もう作った人の作り直し
    //   全員の分をまとめて作るとき（mctodayall.js）は、まだ作っていない人数を呼ぶ側が数えて渡す（fixK）。直近7日に作っていない人も数に入るように
    fairN = fixK ? fairK(fixK) : fairKOf(fairRows, val, { topup: !!exclude || again });
    //   今日もう自分の取り分を取った人の作り直しは、今日かけられる手持ちが少ない（TOPUP_LOW 件未満）ときだけ補充する。
    //   手持ちが十分あるのに作り直しのたびに取ると、まだ開いていない人の取り分を持っていくため（2026-12-10）。日中の足し（exclude あり）は今までどおり
    //   全員の分をまとめてそろえるとき（fixK あり）は、必ず人数おきに配る（そろえるのが目的なので）
    const skipAgain = !fixK && again && !exclude && (H.size - [...grpIds].filter((id) => H.has(id)).length - freeIds.size) >= TOPUP_LOW;
    //   配る会社も、今日の分に入れない会社（断られて90日以内・次にかける日が先・検討時期待ち・直近にかけた など）なら配らない（配っても持ちが増えるだけなので）。
    //   件数の目標が無くなり候補を全部見るので、判定は候補ぜんぶに1回だけかける。会社の判定は人によって変わらないので、その日のうちは覚えておく
    //   （人ごとに変わる「掛け直しの時刻待ち（wait）」だけは覚えない）。判定できなければ外さずに配る＝今までどおり
    if (!_fairOut || _fairOut.day !== day) _fairOut = { day, bad: new Set(), ok: new Set() };
    const chk = _mcTodayOut && !skipAgain ? sorted0.filter((x) => { const sk = `${x.l}|${x.k}`; return !_fairOut.bad.has(sk) && !_fairOut.ok.has(sk); }) : [];
    const w = chk.length ? await _mcTodayOut(chk.map((x) => ({ sk: `${x.l}|${x.k}`, cr: x.cr, lc: x.lc, la: x.la, nd: x.nd, fu: !!x.fu })), day, { listKey, col, val })
      .catch((e) => { console.warn("[mcToday] 補充の候補が今日の分に入れる会社か判定できませんでした（判定せずに配ります）", e.message); return null; }) : null;
    const wait = new Set();
    if (w) for (const x of chk) { const sk = `${x.l}|${x.k}`, why = w.get(sk); if (!why) _fairOut.ok.add(sk); else if (why === "wait") wait.add(sk); else _fairOut.bad.add(sk); }
    const clean = sorted0.filter((x) => { const sk = `${x.l}|${x.k}`; return !_fairOut.bad.has(sk) && !wait.has(sk); });
    //   リードソース×過去失注の組ごとに人数おきに取る（2026-12-14 福井さん 12/9「リードソースと過去失注が均等になるように」。mcfair.js strideTakeBal）
    const got = skipAgain ? [] : strideTakeBal(clean, need, fairN);
    if (sorted0.length > clean.length) console.log(`[mcToday] ${val} の補充の候補のうち、今日の分に入れない会社を${sorted0.length - clean.length}件、配らずに除きました`);
    if (got.length) {
      // 配る直前にもう一度「担当が空」を確かめて付ける（ほかで割り振られていたら配らない）
      //   担当を書くのは関所を通す mcGiveRows だけ（2026-12-15）。条件外の会社は配らない
      const u = await mcGiveRows(got.map((x) => ({ l: x.l, k: x.k, n: val })), { stage: "refill", onlyFree: true, setEmail: false });
      const ok = new Set(u.rows.map((r) => `${r.list_key}\t${r.row_key}`));
      await pool.query(`INSERT INTO mochica_bales_hold (list_key, row_key, member, src) SELECT a, b, $3, $4 FROM unnest($1::text[], $2::text[]) AS t(a, b)
          ON CONFLICT (list_key, row_key) DO UPDATE SET member = EXCLUDED.member, src = EXCLUDED.src, added_at = now()`,
        [u.rows.map((r) => r.list_key), u.rows.map((r) => r.row_key), val, `auto:${day}`]).catch((e) => console.warn("[mcToday] 配った印を残せませんでした", e.message));
      for (const x of got) if (ok.has(`${x.l}\t${x.k}`)) { H.set(x.id, x); refilled++; }
      console.log(`[mcToday] ${val} の手持ちを補充しました：${refilled}件（手持ち ${H.size}件・${fairN}人おきに上から）`);
    }
  }
  // 今日の分：手持ちのうち今日かけられる会社を全部、下の並びで（切り出すとき＝MC_TODAY_CUT も、約束を先に、残りは同じ並び。種類ごとの割合の枠は 2026-12-10 にやめた）
  //   2026-11-27 オーナー：優先度とホット度を並びから外し、アポ確率で決める（ホット度は確率の中に入っている。種類の分け方・割合は今までどおり）
  //   コールド育成の枠の中は、ICP B 以上（今かける理由は無いが、良い客の形）を先に（2026-11-29 福井さん。ほかの枠の並びはアポ確率のまま）
  //   追いかけの超過（ov）は種類に関係なくいちばん先（2026-11-30 福井さん）
  const ord = (a, b) => (b.ov ? 1 : 0) - (a.ov ? 1 : 0) || (b.due ? 1 : 0) - (a.due ? 1 : 0) || (a.cat === 2 && b.cat === 2 ? (b.fb ? 1 : 0) - (a.fb ? 1 : 0) : 0) || Math.round(b.p * 1000) - Math.round(a.p * 1000) || (b.cn ?? -1) - (a.cn ?? -1) || b.p - a.p || a.lc - b.lc;   // アポ確率は 0.1% きざみ、同じきざみの中は接続率の高い順（2026-12-08）
  //   本人が飛ばした会社は今日の分に入れない（2026-12-02 福井さん「飛ばした企業は今後出てこないように」）。手持ち（300件）の数え方・補充・担当は変えない。
  //   読めなければ外さずに作る（「かける」に出す直前でもう一度外れるので、飛ばした会社は出ない）
  const fresh = [...H.values()].filter((x) => !seen0.has(`${x.l}|${x.k}`));   // 上で判定していない会社（補充で足した・グループの会社）
  const skipKeys = new Set([...sk0, ...(fresh.length ? await mcSkippedKeys(fresh.map((x) => `${x.l}|${x.k}`)).catch((e) => { console.warn("[mcToday] 飛ばした会社を読めませんでした（外さずに作ります）", e.message); return new Set(); }) : [])]);
  //   今日かけても仕方のない会社は今日の分に入れない（2026-12-06 福井さん）：直近90日以内に断られた（担当者・受付）／次にかける日が明日以降／検討時期待ち。
  //   決まりは server/mctodayout.js。飛ばした会社と同じく、手持ち（300件）の数え方・補充・担当は変えない。判定できなければ外さずに作る
  //   自動の掛け直し（不在など）で、時刻がまだ来ていない本人の会社（wait）も外す（2026-12-07 福井さん。時刻が来たら本人の掛け直しとして「かける」に出る）。
  //   BALES の追いかけ（fu）は今までどおり入れるので印を渡す。だれの今日の分か（listKey・col・val）も渡す（担当が本人かを確かめるため）
  const outWhy = new Map(ow0);
  //   補充で配った会社は、配る前に同じ判定を済ませている（その日覚えている _fairOut の「入れてよい」）ので、もう一度は読まない
  const fresh2 = fresh.filter((x) => !(_fairOut && _fairOut.day === day && _fairOut.ok.has(`${x.l}|${x.k}`)));
  if (_mcTodayOut && fresh2.length) for (const [k, v] of await _mcTodayOut(fresh2.map((x) => ({ sk: `${x.l}|${x.k}`, cr: x.cr, lc: x.lc, la: x.la, nd: x.nd, fu: !!x.fu })), day, { listKey, col, val })
    .catch((e) => { console.warn("[mcToday] 今日の分に入れない会社を判定できませんでした（外さずに作ります）", e.message); return new Map(); })) outWhy.set(k, v);
  const outN = emptyOutCount();
  let waitN = 0;   // wait は today_out に入れず別に数える（今日かけても仕方のない会社ではなく、あとで出る会社なので）
  for (const x of H.values()) { const w = outWhy.get(`${x.l}|${x.k}`); if (w && !skipKeys.has(`${x.l}|${x.k}`)) { if (w === "wait") { waitN++; continue; } outN.n++; if (outN[w] != null) outN[w]++; } }
  const all0 = [...H.values()].filter((x) => !skipKeys.has(`${x.l}|${x.k}`) && !outWhy.has(`${x.l}|${x.k}`) && !(exclude && exclude.has(`${x.l}|${x.k}`))), taken = new Set(), out = [];
  //   同じ電話番号の会社は1日1社だけ（2026-12-14 オーナー決定「同じ受付に同じ日に2回かけない」。mcTelDedupe）。選ぶ前の候補で外すので、件数・割合の決め方はそのまま。
  //   ほかの人の今日の分の番号・自分の今日の分で今日もうかけた会社の番号と、日中の足しでは自分の今日の分（exclude）の番号も押さえる。
  //   読めなければ自分の分の中だけで外す（今日の分は止めない）
  const takenTel = await mcTodayTelsTaken(listKey, col, val, day).catch((e) => { console.warn("[mcToday] ほかの人の今日の分の電話番号を読めませんでした（自分の分の中だけで重なりを外します）", e.message); return new Set(); });
  if (exclude) for (const x of H.values()) if (x.tel && exclude.has(`${x.l}|${x.k}`)) takenTel.add(x.tel);
  //   自分の手持ちで今日もうかけた会社（done・BALES の最終架電が今日）：候補に残っていれば約束と同じく必ず残し、候補から外れていれば番号だけ押さえる。
  //   押さえないと、作り直したときに同じ番号の別の会社がその枠に入り、同じ受付に同じ日にもう1回かけてしまう
  const inAll = new Set(all0), calledToday = new Set();
  for (const x of H.values()) {
    if (!x.tel || !(outWhy.get(`${x.l}|${x.k}`) === "done" || (x.lc && jstDay(x.lc) === day))) continue;
    if (inAll.has(x)) calledToday.add(x); else takenTel.add(x.tel);
  }
  const telD = mcTelDedupe(all0, ord, takenTel, calledToday), all = telD.items;
  //   本人のコネクト情報獲得（pin）は先に全部入れる（2026-11-26 福井さん「自分の所持してるリードのコネクト情報獲得はナーチャリングとして、毎日のリサイクルで取り替えられないように」）。
  //   これまでは種類0（ナーチャリング・ホット）の枠を、次回アクション・ホットなどと取り合い、選ばれなかった日は「かける」から消えていた。
  //   pin はナーチャリングの枠に数え、枠を超えた分は、残りの件数をウォームとコールドに割合のまま分ける（pin が枠以内なら今までと同じ件数）
  //   画面の下見用：選ぶ前の候補（手持ちから、飛ばした会社・今日入れない会社を外したもの）と並べ方だけを返す
  if (raw) return { all, ord, hold: H.size, mixCfg };
  const G = all.filter((y) => y.grp);
  //   配分どおりに選ぶ（各グループからアポ確率の順）。グループを今日かけるリストに入れている間（G）は、その上書きを先にする。
  //   配分で選べなかったとき（読めない・エラー）は、今までの選び方で作る（「かける」を止めないため）
  const mixSel = TODAY_CUT && mixCfg && !G.length ? await _mcTodayMix.pick({ cfg: mixCfg, items: all, ord, total: TN }).catch((e) => { console.warn("[mcToday] 配分どおりに選べませんでした（今までの選び方で作ります）", e.message); return null; }) : null;
  if (!TODAY_CUT) {
    //   かけるリスト（2026-12-09 福井さん）：切り出さない。手持ちのうち今日かけられる会社（飛ばした・断り・次にかける日が先・検討時期待ち・直近14日以内にかけた、を除いたもの）を全部、
    //   約束の追いかけ → 予定日が今日以前 → アポ確率（0.1%きざみ）→ 接続率の順（ord）に並べて今日の分にする。グループで配った会社は先に並べる。
    //   各メンバーはこのリストを上から順にかける。補充（人の間で交互に配る）は上で済んでいる
    //   並びは「アポ確率（0.1%きざみ）→ 接続率」だけ（福井さんの決めた並び）。切り出していた頃の ord にあった「予定日が今日以前を先に」「コールド育成の ICP B 以上を先に」は、
    //   選ぶための決まりだったので使わない（全部入るので、予定の会社も入る）。BALES の追いかけの超過（ov）だけは、時刻が決まった約束なので先頭
    const ordAll = (a, b) => (b.grp ? 1 : 0) - (a.grp ? 1 : 0) || (b.ov ? 1 : 0) - (a.ov ? 1 : 0) || Math.round(b.p * 1000) - Math.round(a.p * 1000) || (b.cn ?? -1) - (a.cn ?? -1) || b.p - a.p || a.lc - b.lc;
    for (const x of [...all].sort(ordAll)) { taken.add(x.id); out.push(x); }
  } else if (G.length) {
    // グループがあるとき（2026-12-02 福井さん「配られるリードが少なすぎる。すでに設定されている今日かけるリストを上書きする形ですべて配って」）：
    //   今日の分をグループの会社で上書きする。グループの会社は件数の上限なしで全部（アポ確率の高い順）。
    //   グループが100件に満たない人だけ、残りをいつもの選び方（コネクト情報・追いかけを先に、選び方の割合で）で100件まで埋める（「かける」が空かないように）。
    //   （2026-12-01 の「約束と超ホットを3割まで・残り7割をグループ」は、この上書きに置きかえた）
    for (const x of G.sort(ord)) { taken.add(x.id); out.push(x); }
    if (out.length < TN) {
      for (const x of all.filter((y) => y.pin && !taken.has(y.id)).sort(ord)) { if (out.length >= TN) break; taken.add(x.id); out.push(x); }
    }
  } else if (mixSel) {
    for (const x of mixSel.items) { taken.add(x.id); out.push(x); }
  } else {
  for (const x of all.filter((y) => y.pin).sort(ord)) { taken.add(x.id); out.push(x); }
  }
  //   残りは同じ並び（ord）で埋める。種類ごとの割合の枠は 2026-12-10 にやめた
  if (TODAY_CUT && !mixSel && out.length < TN) for (const x of all.sort(ord)) { if (out.length >= TN) break; if (taken.has(x.id)) continue; taken.add(x.id); out.push(x); }
  const byCat = (arr) => [0, 1, 2].map((c) => arr.filter((x) => x.cat === c).length);
  const cnN = out.filter((x) => x.cn != null);   // 接続率が分かる会社だけで平均する（2026-12-14。全員そろえの結果に、見込みアポと並べて出す）
  const info = { n: out.length, exp: out.length ? out.reduce((t, x) => t + x.p, 0) / out.length : 0, fair_n: fairN, conn: cnN.length ? cnN.reduce((t, x) => t + Number(x.cn), 0) / cnN.length : null,   // fair_n＝補充で何人おきに取ったか（補充しなかった日は null。2026-12-10）
    hold: H.size, hold_use: H.size - freeIds.size, hold_free: freeIds.size, usable: all.length, hold_over: 0,   // hold_use＝枠に数える手持ち（今日かけられない会社を除く）・usable＝今日の分に入れられる会社の数（2026-12-07）
 refilled, released: 0, cats: byCat(out), hold_cats: byCat(all),
    prio_hi: out.filter((x) => x.pv >= 3).length, due_nurture: out.filter((x) => x.cat === 0 && x.due).length, due_other: out.filter((x) => x.cat !== 0 && x.due).length,
    pastlost: out.filter((x) => !x.due && x.pl).length, newlist: out.filter((x) => !x.due && !x.pl).length, pl_free: 0, pool: H.size,
    ext_n: out.filter((x) => x.ext).length, ext_pool: all.filter((x) => x.ext).length, cold_left: all.filter((x) => !taken.has(x.id) && x.cat === 2).length, pin: out.filter((x) => x.pin).length, v: BALES_TODAY_V,
    skip_out: skipKeys.size,   // 手持ちのうち、本人が飛ばしたので今日の分に入れなかった数（2026-12-02）
    tel_dup: { self: telD.self, other: telD.other },   // 同じ電話番号の会社で今日の分に入れなかった数（self＝自分の分の中で重なった・other＝ほかの人の今日の分か、今日もうかけた会社と重なった。2026-12-14）
    order: out.map((x) => `${x.l}|${x.k}`),   // 今日の分の並び（主のリストと足したリストをまとめた1本。「かける」が上から順に出す。mccall.js syncToday が today_ord にする）（2026-12-09）
    mix: mixSel ? mixSel.info : mixCfg ? { off: G.length ? "grp" : "err" } : null,   // 配分で作ったときの内訳（グループごとの 欲しい件数・取れた件数・ほかから埋めた件数）。配分が無ければ null（2026-12-06）
    today_out: outN,   // 手持ちのうち、今日かけても仕方がないので今日の分に入れなかった数（reject＝担当者のお断り・gate＝受付での断り・later＝次にかける日が先・when＝検討時期待ち）（2026-12-06）
    today_wait: waitN,   // 手持ちのうち、自動の掛け直しの時刻がまだなので今日の分の枠に入れなかった数（時刻が来たら「かける」に出る）（2026-12-07）
    //   グループ（2026-12-01）：n＝今日の分に入れたグループの会社・left＝まだかけていないグループの会社（今日かけてよいもの）・other＝グループのほかに入れた会社（グループが100件に満たない人だけ）。グループが無ければ null
    grp: G.length ? { n: out.filter((x) => x.grp).length, left: grpLeft, other: out.filter((x) => !x.grp).length } : null,
    //   追いかけ（2026-11-27 福井さん）：今日の分に入れた追いかけの件数と、行ごとの予定日時（「かける」に出す時刻にする。mccall.js syncToday）
    fu_n: out.filter((x) => x.fu).length, fu_at: Object.fromEntries(out.filter((x) => x.fu && !x.ext).map((x) => [x.k, x.fa])),
    //   MQL で外した数（hold_out＝本人の手持ちから・refill_out＝補充の候補から）と理由ごとの数（2026-11-27）
    mql: gate ? { hold_out: mqHold.n, why: mqHold.why, refill_out: mqRefill } : null,
    //   従業員数99名以下で手持ちから外した数（BALES に人数が無く、企業調査で分かったもの。2026-11-30）
    emp_out: empHold,
    //   必須の証拠（2026-12-11。server/mcmust.js）：hold＝手持ちから今日の分に入れなかった数・refill＝補充の候補から外した数。null＝見ていない
    must: mustUse ? { hold: mustHold, refill: mustRefill, on: mustUse } : null,
    //   流れ（2026-11-29）：今日の分のうちアポ獲得条件に当てはまる数・コールド育成の枠に入れた ICP B 以上の数。flow が null なら流れを使っていない
    flow: flowOn ? { cond: out.filter((x) => x.fc).length, icpb: out.filter((x) => x.cat === 2 && x.fb).length } : null,
    //   見込みアポ：夜に学んだアポ確率がある会社だけの合計（ap_n＝その件数。確率がまだ無い会社は数に入れない）
    ap_n: out.filter((x) => x.ap).length, ap_sum: out.filter((x) => x.ap).reduce((t, x) => t + x.p, 0) };
  if (dry) Object.assign(info, { hold0, extra_n: extraN });
  return { keys: out.filter((x) => !x.ext).map((x) => x.k), ext: out.filter((x) => x.ext).map((x) => [x.l, x.k]), info };
}
// これまでのアポ率をかたまりごとに（リスト全体・見えているリード全部で数える。1人分だと件数が少なくぶれるため）
//   メンバー別のカードで全員分を続けて作るので、15分は覚えておく（毎回リスト全体を数え直さないため）
async function mcRateFn(listKey, run_at) {
  const ck = `${listKey}|${new Date(run_at).getTime()}`, cc = _mcSegCache.get(ck);
  const seg = cc && Date.now() - cc.at < 15 * 60 * 1000 ? cc.seg : (await pool.query(`SELECT COALESCE(NULLIF(r.data->>'leadSources.0.name',''),'-') AS s, (${BALES_PL}) AS pl, LEAST(GREATEST(COALESCE(r.hot,0),1),3) AS h, ${BAPO_SEL}, ${BCONN_SEL}
    FROM mochica_bales_rows r WHERE r.list_key=$1 AND r.run_at=$2 AND ${VIS} GROUP BY 1,2,3`, [listKey, run_at])).rows;
  if (!cc || cc.seg !== seg) _mcSegCache.set(ck, { at: Date.now(), seg });
  const add = (m, k, a, c) => { const x = m.get(k) || [0, 0]; x[0] += a; x[1] += c; m.set(k, x); };
  const all = [0, 0], mid = new Map(), fine = new Map(), cAll = [0, 0], cSeg = new Map();
  for (const g of seg) { const a = Number(g.apo), c = Number(g.called); all[0] += a; all[1] += c; add(mid, `${g.pl}|${g.h}`, a, c); add(fine, `${g.s}|${g.pl}|${g.h}`, a, c);
    const cn = Number(g.conn || 0); cAll[0] += cn; cAll[1] += c; add(cSeg, `${g.s}|${g.h}`, cn, c); }
  // 件数の少ないかたまりは、ひとつ上のまとまりの率に寄せる（数件の架電で 0% や 50% と決めつけないため）
  const K = 30, base = all[1] ? all[0] / all[1] : 0.03;
  const sm = (x, prior) => (x ? (x[0] + K * prior) / (x[1] + K) : prior);
  const fn = (s, pl, h) => { const pm = sm(mid.get(`${pl}|${h}`), base); return sm(fine.get(`${s}|${pl}|${h}`), pm); };
  // 接続率（2026-12-08 福井さん「接続率とアポ率が最大化するように」）：リードソース×ホット度のかたまりの接続率（件数の少ないかたまりは全体に寄せる）。
  //   今日の分の並びで、アポ確率が同じ 0.1% のきざみの中なら接続率の高い順にするために使う（配る処理 mcflow.js planOf と同じ決まり）
  const cb = cAll[1] ? cAll[0] / cAll[1] : 0.1; fn.conn = (s, h) => sm(cSeg.get(`${s}|${h}`), cb);
  return fn;
}
async function mcTodayBuild(listKey, run_at, col, val, day, ok = "", opt = {}) {
  const rate = await mcRateFn(listKey, run_at);
  // 人の今日の分は「手持ち300件から選び方で100件」で作る（2026-11-26 福井さん）。未割り振りの表（名前が空）などは今までの作り方のまま
  if (col && isOwnCol(col) && String(val) !== "") return mcTodayHold(listKey, run_at, col, String(val), day, rate, opt);
  //   未割り振りのカード（所有者の列で名前が空）は、毎朝の補充で配れる会社を全部（2026-12-11。上の mcTodayFree）
  if (col && isOwnCol(col)) return mcTodayFree(listKey, run_at, col, day, rate);
  // その人のかけるリスト（アポ獲得済みは外す）
  //   SF のリードの状況がアーカイブ・リサイクルのもの、最終架電結果がお断りのものも外す（2026-11-23 田中さん：Bales のステージはかけるリストのままでも、今日かける先ではないため）
  //   所有者で作る人（名前のある人）は、未割り振りの過去失注も候補に入れる（free＝未割り振りから。ほかの人が今日もう持っている分は外す）
  const p = [listKey, run_at]; let ow = "", freeSel = "false", taken0 = new Set(), extErr = "";
  if (col) {
    p.push(String(col).slice(0, 80)); p.push(String(val)); const own = `COALESCE(${colX(col, `$3`, "r.")},'')`;
    if (isOwnCol(col) && String(val) !== "") {
      freeSel = `(${own} = '')`; ow = ` AND (${own} = $4 OR (${own} = '' AND ${BALES_PL}))`;
      //   未割り振りの人の今日の分（名前が空＝owner_key が「|」で終わる）は人ではないので数えない
      for (const o of (await pool.query(`SELECT keys FROM mochica_bales_today WHERE list_key=$1 AND day=$2 AND owner_key <> $3 AND right(owner_key, 1) <> '|'`, [listKey, day, ok])).rows)
        for (const k of Array.isArray(o.keys) ? o.keys : []) taken0.add(k);
    } else ow = ` AND ${own} = $4`;
  }
  const pick0 = `COALESCE(NULLIF(r.data->>'leadSources.0.name',''),'-') AS s, (${BALES_PL}) AS pl, LEAST(GREATEST(COALESCE(r.hot,0),1),3) AS h, r.apo_p AS ap,
      (${BALES_STG.nurture.replace(/data->>/g, "r.data->>")}) AS nur, r.data->>'lastCalledAt' AS lc,
      (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(r.data) e WHERE e.key ~ '^nextActions\\.[0-9]+\\.(reservedAt|isDone|id)$') AS na, ${MQ_COLS}, ${EMP_COLS}`;
  const canCall = bCanCall();
  const cand =(await pool.query(`SELECT r.row_key, ${pick0}, ${freeSel} AS free
    FROM mochica_bales_rows r WHERE r.list_key=$1 AND r.run_at=$2 AND ${VIS} AND ${canCall}${ow}`, p)).rows;
  // かけるリストに追加した会社（2026-11-25 福井さん）：ほかのリストの会社でも、その人に追加したものは候補に入れる（かけてよいものの決まりは同じ）。
  //   すべてのリード（このリスト）の会社は担当を付け替えるだけで上の cand に入るので、ここでは外す。
  //   取り込み直して担当が空に戻っても追加した印で入れる。ほかの人に割り振り直したものは入れない
  const ext = col && isOwnCol(col) && String(val) !== "" ? (await pool.query(`SELECT r.list_key, r.row_key, ${pick0}, false AS free
    FROM mochica_bales_handoff h JOIN mochica_bales_lists l ON l.list_key = h.list_key AND l.list_key <> $1 AND l.status IS DISTINCT FROM 'running'
      JOIN mochica_bales_rows r ON r.list_key = l.list_key AND r.run_at = l.run_at AND r.row_key = h.row_key
    WHERE h.member = $2 AND COALESCE(r.assign_name, h.member) = $2 AND ${VIS} AND ${canCall}`, [listKey, String(val)]).catch((e) => { extErr = e.message; console.warn("[mcToday] かけるリストに追加した会社を読めませんでした", e.message); return { rows: [] }; })).rows : [];
  const nextDay = (na) => { let t = null; for (let i = 0; i < 50; i++) { if (!na || na[`nextActions.${i}.id`] == null && na[`nextActions.${i}.reservedAt`] == null) break;
    if (String(na[`nextActions.${i}.isDone`]) === "true") continue; const x = Date.parse(na[`nextActions.${i}.reservedAt`]); if (Number.isFinite(x) && (t == null || x < t)) t = x; } return t == null ? "" : jstDay(t); };
  //   id＝重ならない印（ほかのリストの行は、同じ Bales の ID でも別の行なのでリストの印を付ける）。pv＝優先度（未設定は中＝2）
  const toL = (c, el) => { const nd = nextDay(c.na); return { k: c.row_key, l: el || "", id: el ? `${el}\t${c.row_key}` : c.row_key, ext: !!el, pv: c.pr == null ? 2 : Number(c.pr), h: Number(c.h) || 1, p: rate(c.s, c.pl, c.h), nur: c.nur, pl: c.pl, free: !!c.free, nd, due: !!nd && nd <= day, lc: c.lc ? Date.parse(c.lc) || 0 : 0, la: c.la ? Date.parse(c.la) || 0 : 0 }; };
  //   MQL で外れる会社は入れない（2026-11-27。手持ち300件の作り方と同じ。判定できなければ外さない）
  const gate = mcMqlGateOn(), mqRows = [...cand.map((c) => ({ ...c, list_key: listKey })), ...ext];
  const mqOut = gate ? await mcBalesMqlOut(mqRows).catch((e) => { console.warn("[mcToday] MQL の判定ができませんでした（外さずに作ります）", e.message); return new Map(); }) : new Map();
  const mqIn = (c, l) => !mqOut.has(`${l}|${c.row_key}`) && !empOut(c);   // 従業員数99名以下も入れない（2026-11-30。手持ち300件の作り方と同じ）
  const L = [...cand.filter((c) => !(c.free && taken0.has(c.row_key)) && mqIn(c, listKey)).map((c) => toL(c, "")), ...ext.filter((c) => mqIn(c, c.list_key)).map((c) => toL(c, c.list_key))];
  const N = BALES_TODAY_N, PLQ = BALES_TODAY_PL, EXQ = BALES_TODAY_EXT;
  //   並べた順に n 件まで取る。未割り振りの過去失注は1人 PLQ 件まで（全部の段を通して）
  const taken = new Set(); let freeN = 0;
  const fill = (arr, n) => { const r = []; for (const x of arr) { if (r.length >= n) break; if (taken.has(x.id) || (x.free && freeN >= PLQ)) continue; if (x.free) freeN++; taken.add(x.id); r.push(x); } return r; };
  // アポ確率（2026-11-27 オーナー）：夜に学んだ確率があれば、見込みアポ率（p）をそれにする。pr（前の優先度）は読まないので pv は全部 2（並びに効かない）。
  //   前の「⓪ 優先度が高のものを先に入れる」はやめた（並びはアポ確率で決める）
  const apOf = new Map([...cand.map((c) => [c.row_key, c.ap]), ...ext.map((c) => [`${c.list_key}\t${c.row_key}`, c.ap])]);
  for (const x of L) { const q = apOf.get(x.id); if (q != null) x.p = Number(q); }
  const hi = [];
  // 並べ方（2026-11-23 田中さん「コールドは無理に入れなくて良い。基本ホット→ウォーム→コールドの順で」）：
  //   ① ナーチャリングで次回アクション日が今日以前 … ホット度に関係なく入れる（約束した掛け直しのため）。ホット→ウォーム→コールドの順
  //   ② 残りの枠はホット→ウォームだけ。同じホット度の中は「次回アクション日が今日以前」→ 見込みアポ率の高い順
  //   コールド（判定前も含む）は②に入れない。足りなければ150件に満たなくてよい（ただし③で100件までは埋める）
  //   段の中はアポ確率の高い順（2026-11-27 オーナー。前は優先度 → ホット度の順）
  const byDue = (a, b) => b.p - a.p || b.nd.localeCompare(a.nd);
  const pri = fill(L.filter((x) => x.nur && x.due).sort(byDue), N - taken.size);
  const ord = (a, b) => (b.due ? 1 : 0) - (a.due ? 1 : 0) || b.p - a.p || a.lc - b.lc;
  //   人に足したリストの枠（2026-11-25 福井さん）：その人に足したリストのリードを1日 EXQ 件まで、ホット度に関係なく入れる
  //   （取り込んだばかりのリストはホット度の判定が無く、②に入らないため。入れないと足しても今日かけるリストに出てこない）
  const exp0 = fill(L.filter((x) => x.ext).sort(ord), Math.min(N - taken.size, EXQ));
  //   ②の前に過去失注の枠（2026-11-24 福井さん）：①に入った過去失注と合わせて PLQ 件まで、ホット→ウォーム→コールドの順で入れる
  //   （コールドの過去失注もここでは入れる。一度は新規の商談まで進んだ会社で、入れないと過去失注がほとんど入らないため）
  const plp = fill(L.filter((x) => x.pl).sort(ord), Math.min(N - taken.size, Math.max(0, PLQ - [...hi, ...pri, ...exp0].filter((x) => x.pl).length)));
  const pick = [...exp0, ...plp, ...fill(L.filter((x) => x.h >= 2).sort(ord), N - taken.size)].sort(ord);
  //   ③ それでも100件に届かなければ、コールドを「予定あり→見込みアポ率の高い順」で100件まで足す（2026-11-23 田中さん「最低でも100件は入っていてほしい」）
  if (taken.size < BALES_TODAY_MIN) pick.push(...fill([...L].sort(ord), BALES_TODAY_MIN - taken.size));
  const out = [...hi, ...pri, ...pick];
  const info = { n: out.length, exp: out.length ? out.reduce((t, x) => t + x.p, 0) / out.length : 0, prio_hi: hi.length, due_nurture: pri.length, due_other: pick.filter((x) => x.due).length,
    pastlost: pick.filter((x) => !x.due && x.pl).length, newlist: pick.filter((x) => !x.due && !x.pl).length, pl_free: out.filter((x) => x.free).length, pool: L.filter((x) => !x.free).length,
    ext_n: out.filter((x) => x.ext).length, ext_pool: L.filter((x) => x.ext).length, ...(extErr ? { ext_err: extErr } : {}),
    cold_left: L.filter((x) => !x.free && !taken.has(x.id) && x.h < 2).length, v: BALES_TODAY_V,
    mql: gate ? { hold_out: mqOut.size, why: mqlCount(mqOut.keys(), mqOut).why, refill_out: 0 } : null };   // 内訳は足すと件数になるよう、優先度：高と予定の分を除いて過去失注・新規に分ける。pl_free＝未割り振りから入れた過去失注。cold_left＝入れなかった本人のコールド。ext_n＝人に足したリストから入れた件数
  return { keys: out.filter((x) => !x.ext).map((x) => x.k), ext: out.filter((x) => x.ext).map((x) => [x.l, x.k]), info };
}
// かけるリストに入れてよい行（mochica_bales_rows。リサイクル・アーカイブでない・今日以降の商談の予定が無い・SF でアーカイブ／リサイクルでない・流れでかけるリストの条件外と判定されていない）。
//   人に渡して今日の分へ足すとき・配る候補・リスト管理の件数（かけるリスト）も同じ決まりで見る
//   決まりの本体は mccallable.js（今日の分の判定・「かける」の並びと同じ場所）。ここは mochica_bales_rows の行（r）の式を渡すだけ
//   2026-12-14 福井さん「かけるリストをすべて一つの定義で数字をそろえて」：流れの判定（mc_flow_rows.st が FLOW_KAKERU 以上＝架けるリスト）も見るようにした。
//   前は流れの「かけるリスト」と、ここで数える「残りの架け先」が別の式で、同じ人でも数が合わなかった
//   止めるスイッチ：MC_KAKE_ONE_OFF=1 で流れの判定を見ない前の式に戻す。MC_MUST_OFF=1（必須の証拠を全部止める）でも戻す
//   （流れの判定の表には証拠で外した印が数え直すまで残るので、見たままだと証拠を止めても証拠の無い会社が入らない）
function bCanCall() {
  const off = process.env.MC_KAKE_ONE_OFF === "1" || process.env.MC_MUST_OFF === "1";
  return balesCallableSql({ call: BALES_STG.call.replace(/data->>/g, "r.data->>"), meet: BMEET, kakeru: off ? null : FLOW_KAKERU });   // 見る行は mochica_bales_rows（別名 r）
}
// 流れの判定を見ない前の式（mochica_bales_rows の、今日以降の商談の予定・アーカイブ／リサイクルだけを外す。アポ済み・お断りは 2026-12-23 にやめた）。没収（担当を外す）と追いかけ（約束の掛け直し）だけが使う。
//   没収に流れの判定を入れると、条件外の会社まで黙って担当が外れる（条件外を抜くのは「条件外を抜く（全員）」で、管理者が件数を見てから押す）。
//   追いかけに入れると、約束した会社に電話できなくなる
function bAlive() {
  return balesCallableSql({ call: BALES_STG.call.replace(/data->>/g, "r.data->>"), meet: BMEET });   // 見る行は mochica_bales_rows（別名 r）
}
let _mcTodayQ = Promise.resolve();
//   1人の作成が MC_TODAY_LOCK_MS（3分）を超えたら、順番待ちだけは次の人へ進める（2026-12-15 朝：1か所の問い合わせが返ってこず、
//   全員の今日の分づくりが後ろで止まって、かけるリストが配られなかったため）。止まった作成そのものは続き、終われば結果を返す
const MC_TODAY_LOCK_MS = 180e3;
const mcTodayLocked = (fn) => { const r = _mcTodayQ.then(fn, fn);
  let tm; const cap = new Promise((ok) => { tm = setTimeout(() => { console.warn(`[mcToday] 今日の分づくりが${MC_TODAY_LOCK_MS / 1000}秒を超えたので、順番待ちを次の人へ進めます`); ok(); }, MC_TODAY_LOCK_MS); tm.unref?.(); });
  _mcTodayQ = Promise.race([r.catch(() => {}), cap]).finally(() => clearTimeout(tm)); return r; };
// 今日かけるリストに入れない会社の決まり（server/mctodayout.js が起動時に渡す。渡されていなければ今までどおり＝何も外さない）（2026-12-06 福井さん）
let _mcTodayOut = null;
// 補充を受け取れる人＝インターン生の名簿の人の、リスト管理の持ち主の名前（2026-12-10）。mccall.js が起動時に渡す（setFairPeople）。
//   なぜ：手持ちの上限をなくしたので、補充は「残りの配れる会社のうち自分の取り分を全部」になった。名簿にない名前（BALES の所有者の別の書き方・
//   インターン生でない所有者）で今日の分が作られると、その名前に何千件も配られてしまう（12/10 に「足立瞬弥」「足立」の名前で約4,800件ずつ配られた）。
//   名簿にない名前には配らず、何人おきかも名簿の人だけで数える。渡されていなければ（試験で db.js だけ使うとき）今までどおり
let _fairPeople = null, _fairPeopleMemo = null;
export function setFairPeople(fn) { _fairPeople = fn; _fairPeopleMemo = null; }
//   名前は一字一句そのまま比べる（MOCHICALL の補充＝mochica_bales_hold。空白を除いて比べると「足立瞬弥」が本人の「足立 瞬弥」と同じになり、読み取りで作られた別の書き方にも配ってしまうため）
const fairNameKey = (s) => String(s || "").trim();
//   名簿の人の名前（空白を除いた形）の集まり。10分覚える。読めなければ null（呼ぶ側で「配らない」にする）
export const mcTodayOutCheck = (items, day, opt) => (_mcTodayOut ? _mcTodayOut(items, day, opt) : Promise.resolve(null));   // 今日の分に入れない会社の判定（mctodayout.js）を mochica_bales_rows の行に当てる（役割の配り直しで、今日かけられる会社だけを数えるため。2026-12-15）
export const mcRoleSql = () => ({ vis: VIS, canCall: bCanCall(), nurture: mcNurtureSql("r."), apo: BMEET });   // mochica_bales_rows の見える行・かけられる行・ナーチャリング・アポの式（役割で配り直す mcroledeal.js が使う。2026-12-15）
export const mcFairPeople = () => fairPeopleNow();   // 名簿の人の正式な名前（mochica_bales_rows のコネクト情報の戻し・mcalloccheck.js で使う。2026-12-14）
async function fairPeopleNow() {
  if (!_fairPeople) return undefined;
  if (_fairPeopleMemo && Date.now() - _fairPeopleMemo.at < 10 * 60e3) return _fairPeopleMemo.set;
  try { const s = new Set([...(await _fairPeople())].map(fairNameKey).filter(Boolean)); _fairPeopleMemo = { at: Date.now(), set: s }; return s; }
  catch (e) { console.warn("[mcToday] 補充を受け取れる人（名簿）を読めませんでした（今回は補充しません）", e.message); return null; }
}
// 12/10 の後始末（1回だけ。設定 mcFairRepair1210）：上限をなくした版を出した 15:21 からあと、名簿にない名前へ自動で配った会社を未割り振りへ戻し、
//   その名前で作った今日の分を消す。戻す決まりは毎朝の配り直し（mcFairRecall）と同じ（担当を空へ・配った印を消す・MOCHICALL の今日の印を外す）。
//   名簿にない名前でも、配ったあとに手を付けた会社（かけた・アポ・ナーチャリング）は戻さない
export async function mcFairRepair1210() {
  if (!pool) return null;
  const st = await getSettings().catch(() => ({}));
  if (st.mcFairRepair1210b) return { skipped: "済み" };   // b＝名前を一字一句で比べる版（前の版は空白を除いて比べ、別の書き方を戻せなかった）
  const people = await fairPeopleNow();
  if (!people || !people.size) return { skipped: "名簿を読めない" };
  await ensureMcHold(); await ensureMcToday();
  const rows = (await pool.query(`SELECT h.list_key, h.row_key, h.member FROM mochica_bales_hold h JOIN mochica_bales_rows r ON r.list_key = h.list_key AND r.row_key = h.row_key
      WHERE h.src = 'auto:2026-12-10' AND h.added_at >= '2026-12-10T06:21:00Z' AND r.assign_name = h.member
        AND NOT (COALESCE(r.data->>'callResult','') ~ 'アポ獲得') AND NOT ${mcNurtureSql("r.")}
        AND NOT EXISTS (SELECT 1 FROM mc_call_leads c WHERE ${leadOfKeys("c", "h.list_key", "h.row_key")} AND (c.last_at >= h.added_at OR c.next_at IS NOT NULL OR c.done))`)).rows
    .filter((x) => !people.has(fairNameKey(x.member)));
  const names = [...new Set(rows.map((x) => x.member))];
  if (rows.length) {
    const L = rows.map((x) => x.list_key), K = rows.map((x) => x.row_key), M = rows.map((x) => x.member);
    const u = await pool.query(`UPDATE mochica_bales_rows r SET assign_name = CASE WHEN r.assign_prev IS NOT NULL THEN '${BALES_NONE}' ELSE NULL END
        FROM unnest($1::text[], $2::text[], $3::text[]) AS x(lk, rk, m) WHERE r.list_key = x.lk AND r.row_key = x.rk AND r.assign_name = x.m`, [L, K, M]);
    await pool.query(`DELETE FROM mochica_bales_hold h USING unnest($1::text[], $2::text[]) AS x(lk, rk) WHERE h.list_key = x.lk AND h.row_key = x.rk AND h.src = 'auto:2026-12-10'`, [L, K]);
    await pool.query(`UPDATE mc_call_leads SET today_day = NULL WHERE src = 'bales' AND src_key = ANY($1::text[]) AND today_day IS NOT NULL AND last_at IS NULL`, [rows.map((x) => `${x.list_key}|${x.row_key}`)]).catch(() => {});
    console.log(`[mcToday] 12/10 の後始末：名簿にない名前（${names.join("・")}）へ配った ${u.rowCount}件を未割り振りへ戻しました`);
  }
  //   名簿にない名前で 12/10 に作った今日の分も消す（何人おきかの数に入らないように。読み取りで作られたもの）
  const td = (await pool.query(`SELECT owner_key FROM mochica_bales_today WHERE day = '2026-12-10' AND right(owner_key, 1) <> '|'`)).rows
    .map((x) => x.owner_key).filter((k) => !people.has(fairNameKey(String(k).slice(String(k).indexOf("|") + 1))));
  if (td.length) await pool.query(`DELETE FROM mochica_bales_today WHERE day = '2026-12-10' AND owner_key = ANY($1::text[])`, [td]);
  await saveSettings({ mcFairRepair1210b: new Date().toISOString() });
  return { back: rows.length, names, todayRemoved: td };
}
//   MOCHICALL の補充の候補を「今日の分に入れない会社」で判定した結果（その日のうちだけ覚える。人ごとに同じ候補を何度も判定しないため。2026-12-10）
let _fairOut = null;
// 今日の100件の配分（メンバーごとに、どのグループから何件。server/mctodaymix.js が起動時に渡す。渡されていなければ今までの選び方）（2026-12-06 福井さん）
let _mcTodayMix = null;
export function setTodayMix(o) { _mcTodayMix = o; }
//   その人の今日の分の候補（手持ちから、飛ばした会社・今日入れない会社を外したもの）を読むだけ（作らない・担当も付けない）。配分の画面の「使える件数」と下見に使う
export async function mcTodayItems(listKey, col, val) {
  if (!pool) return null; await ensureMcBales();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return null;
  return mcTodayHold(listKey, l.run_at, col, String(val), jstDay(), await mcRateFn(listKey, l.run_at), { dry: true, raw: true });
}
export function setTodayOutRule(fn) { _mcTodayOut = fn; }
// その人の今日のリスト（無ければ作る。rebuild で作り直す）
export async function mcBalesToday(listKey, { col = "", val = "", rebuild = false, withLeft = false, fairK: fixK = null } = {}) {
  if (!pool) return null; await ensureMcBales(); await ensureMcToday();
  //   書き方違いの名前（「岩浪大己」など）は名簿の正式な名前にそろえる（同じ人の今日の分を2つ作らない。2026-12-14 mcfair.js canonName）
  //   名簿は全員（mcfair.js rosterAllNow。新しく配る人だけに絞った名簿では、ほかの人の書き方違いをそろえられないため）。読めなければ配る人の名簿で
  if (val) { const ra = await rosterAllNow().catch(() => null), pe = ra ? personOf(val, ra) : null;
    if (pe && pe.owner) val = pe.owner; else if (!ra) { const ps = await fairPeopleNow().catch(() => null); if (ps instanceof Set) val = canonName(val, ps); } }
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return null;
  const day = jstDay(), ok = `${String(col).slice(0, 80)}|${String(val).slice(0, 200)}`;
  const load = async () => (await pool.query(`SELECT keys, ext, info, made_at FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day=$3`, [listKey, ok, day])).rows[0];
  //   未割り振り（所有者の列で名前が空）は、配れる会社の数え直し（mcTodayFree）。朝の補充や日中の配りで未割り振りは減っていくので、
  //   1日1回ではなく15分たったら数え直す。前の作り方（上位150件）で作ってあった今日の分も数え直す（free の印が無いもの）
  const free = isOwnCol(col) && String(val) === "";
  const stale = (x) => !x || Number((x.info || {}).v || 1) < BALES_TODAY_V
    || (free && (!(x.info || {}).free || !x.made_at || Date.now() - new Date(x.made_at).getTime() > 15 * 60e3));
  let t = rebuild ? null : await load();
  //   グループを今日かけるリストに入れた・止めた時刻より前に作った今日の分なら、それを反映して作り直す（もうかけた会社は残す）。
  //   2026-12-02：確定のあとの作り直しが、デプロイの再起動で4人目まで進んだところで切れ、3人の今日の分が古いままだった。
  //   読むたびに見ておけば、本人が「かける」を開いたときに必ず上書きされる
  if (!rebuild && t && !stale(t) && isOwnCol(col) && String(val) !== "" && t.made_at) {
    const pa = await mcGrpPushChangedAt(String(val)).catch(() => null);
    if (pa && new Date(t.made_at).getTime() < pa) {
      const r = await mcGrpPushRebuild(listKey, col, String(val)).catch((e) => { console.warn(`[mcToday] ${val} の今日の分をグループに合わせて作り直せませんでした`, e.message); return null; });
      if (r) return r;
    }
  }
  //   作るのは1つずつ（未割り振りの過去失注を2人に同時に配って重ならないように）。順番を待つ間にほかで作られていたらそれを使う
  //   未割り振りは読むだけで配らないので順番を待たない（数え直しの間、メンバーが「かける」を開いて今日の分を作るのを待たせないため）
  if (rebuild || stale(t)) t = await (free ? (fn) => fn() : mcTodayLocked)(async () => {
    const prev0 = await load();   // 作り直す前の今日の分（もうかけた会社を残すため）
    if (!rebuild && !stale(prev0)) return prev0;
    const keepC = new Set();   // 今日もうかけたので関所に関係なく残す会社
    const b = await mcTodayBuild(listKey, l.run_at, col, val, day, ok, fixK ? { fairK: fixK } : {});   // fixK＝全員の分をまとめて作るときの「何人おき」（mctodayall.js。2026-12-10）
    //   作り直しても、今日もうかけた会社は今日の分に残す（2026-12-07 福井さん「リセットしてもすぐになくなる」）。
    //   かけ済みの会社は「かける」に出ないので、選び直しの100件には入れていない（mctodayout.js の done）。残さないと、かけた件数が今日の分から消えて分析の数がずれる。
    //   残した分は「残り」に数えない（かけ済み）ので、作り直した100件がそのまま今かけられる件数になる
    //   未割り振りは残さない（前の数え直しのあとに配られて、だれかがかけた会社が、未割り振りの分に戻ってしまうため）
    if (prev0 && !free) {
      const pv = [...(Array.isArray(prev0.keys) ? prev0.keys : []).map((k) => [listKey, String(k)]), ...(Array.isArray(prev0.ext) ? prev0.ext : []).map((x) => [String(x[0]), String(x[1])])];
      const called = await mcCalledAmong(pv, day).catch(() => []);
      const hk = new Set(b.keys), he = new Set(b.ext.map((x) => `${x[0]}	${x[1]}`)); let kept = 0;
      for (const r of called) {
        if (r.list_key === listKey) { if (!hk.has(r.row_key)) { hk.add(r.row_key); b.keys.push(r.row_key); kept++; } }
        else if (!he.has(`${r.list_key}	${r.row_key}`)) { he.add(`${r.list_key}	${r.row_key}`); b.ext.push([r.list_key, r.row_key]); kept++; }
      }
      if (kept) b.info = { ...b.info, kept_called: kept };
      for (const r of called) keepC.add(`${r.list_key}	${r.row_key}`);
    }
    //   保存は関所（mcTodaySave）を通す：条件外の会社は今日の分に入れない（今日もうかけた会社だけは残す。2026-12-15）
    return (await mcTodaySave({ listKey, ownerKey: ok, day, keys: b.keys, ext: b.ext, info: b.info, upsert: true, stage: free ? "today-free" : "today", member: String(val), keep: keepC })).row;
  });
  const keys = Array.isArray(t.keys) ? t.keys : [], ext = Array.isArray(t.ext) ? t.ext : [];
  // 今日もうかけた件数（取り込み直すと Bales の最後の架電日時が入る）・その中のアポ
  //   Bales の日時は「2026-11-06T16:29:40+09:00」と日本時間で入っているので頭の10文字で見る（日時に直すと、形の違う値が1つあるだけで全部0になっていた）
  //   人に足したリストから入れた分（ext）も数える（そのリストのいまの取り込みの行だけ）
  const c = keys.length || ext.length ? (await pool.query(`SELECT count(*) FILTER (WHERE left(COALESCE(r.data->>'lastCalledAt',''), 10) = $3)::int AS called_today,
      count(*) FILTER (WHERE ${BAPO})::int AS apo, ${BHOT_SEL} FROM mochica_bales_rows r WHERE (r.list_key=$1 AND r.row_key = ANY($2::text[]))
      OR ((r.list_key, r.row_key) IN (SELECT u.a, u.b FROM unnest($4::text[], $5::text[]) AS u(a, b)) AND r.run_at = (SELECT l2.run_at FROM mochica_bales_lists l2 WHERE l2.list_key = r.list_key))`,
    [listKey, keys, day, ext.map((x) => String(x[0])), ext.map((x) => String(x[1]))]).catch(() => ({ rows: [{}] }))).rows[0] : {};
  // リードソース別の内訳（2026-12-08 福井さん「今日の分の内訳（リードソース別）を見れるように」）：今日の分の会社を、リードソース（無ければ取り込みに付けた名前）ごとに数える。
  //   pl＝そのうち過去失注（SF に新規商談のあるリード）。ホット度と同じく後から変わるので毎回数える。読めなければ出さない（今日の分は止めない）
  const srcs = await todaySrcsOf(listKey, keys, ext);
  // ホット・ウォーム・コールドの内訳（2026-11-23 田中さん「今日かけるにホット・ウォーム・コールドの内訳も」）。ホット度は後から変わるので毎回数える
  //   かけるリストの残り（left）：今日の分から、もう今日かけた会社を引いた数。かけた会社は「直近14日以内にかけた」になって明日からは入らないので、かけた分だけ減る。
  //   メンバー別のカードの大きい数字（保有しているかけるリストの件数）はこれ。今日の分を作ったときの件数（n）ではなく、いまの件数を出す
  //   数えるのは画面から頼まれたとき（withLeft）だけ。「かける」を開くたびに呼ばれる今日の分の移し（mccall.js syncToday）では数えない（その分の問い合わせを増やさないため）
  const calledNow = withLeft && (keys.length || ext.length) ? await mcCalledAmong([...keys.map((k) => [listKey, String(k)]), ...ext.map((x) => [String(x[0]), String(x[1])])], day).catch(() => null) : [];
  const left = withLeft && calledNow ? Math.max(0, keys.length + ext.length - calledNow.length) : null;
  return { day, keys, ext, srcs, ...(t.info || {}), left, made_at: t.made_at, called_today: c.called_today || 0, apo_today: c.apo || 0, hot: { hot: Number(c.h_hot || 0), warm: Number(c.h_warm || 0), cold: Number(c.h_cold || 0) } };
}
// 日中の補充（2026-12-07 福井さん「日中に補充しなおす仕組みを構築して」）：今日の分に入れた会社はそのまま残し、
//   手持ちから「まだ今日の分に入れていない会社」を want 件まで足す。手持ちの補充（300件まで未割り振り・SF リードから配る）も同時に走るので、
//   断られて枠から外れた分の代わりも入る。なぜ作り直さないか：作り直すと並びが入れ替わり、かけ途中の人の画面の中身が変わってしまうため。
//   1人1日 TOPUP_MAX 回まで。足せた回だけ数える（足せないときの数え直しは呼ぶ側が30分あける）。読むのは DB だけ（AI・SF・有料の API は呼ばない）
export async function mcBalesTodayTopUp(listKey, { col = "", val = "", want = TODAY_N } = {}) {
  if (!pool || !(col && isOwnCol(col) && String(val) !== "")) return null;
  await ensureMcBales(); await ensureMcToday();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return null;
  const day = jstDay(), ok = `${String(col).slice(0, 80)}|${String(val).slice(0, 200)}`;
  return mcTodayLocked(async () => {
    const old = (await pool.query(`SELECT keys, ext, info FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day=$3`, [listKey, ok, day])).rows[0];
    if (!old) return null;   // まだ今日の分を作っていない人は、開いたときに作られる
    const info0 = old.info || {}, n0 = Number(info0.topups || 0);
    if (n0 >= TOPUP_MAX) return { added: 0, skipped: "max", topups: n0 };
    const keys0 = Array.isArray(old.keys) ? old.keys : [], ext0 = Array.isArray(old.ext) ? old.ext : [];
    const exclude = new Set([...keys0.map((k) => `${listKey}|${k}`), ...ext0.map((x) => `${x[0]}|${x[1]}`)]);
    const b = await mcTodayBuild(listKey, l.run_at, col, String(val), day, ok, { total: Math.max(1, Number(want) || TODAY_N), exclude });
    const hk = new Set(keys0), he = new Set(ext0.map((x) => `${x[0]}	${x[1]}`));
    const addK = b.keys.filter((k) => !hk.has(k)), addE = b.ext.filter((x) => !he.has(`${x[0]}	${x[1]}`));
    const keys = [...keys0, ...addK], ext = [...ext0, ...addE], added = addK.length + addE.length;
    const bi = b.info || {};
    const addSet = new Set([...addK.map((k) => `${listKey}|${k}`), ...addE.map((x) => `${x[0]}|${x[1]}`)]);
    const info = { ...info0, order: [...(Array.isArray(info0.order) ? info0.order : []), ...(Array.isArray(bi.order) ? bi.order : []).filter((o) => addSet.has(o))], n: keys.length + ext.length, hold: bi.hold, hold_use: bi.hold_use, hold_free: bi.hold_free, usable: bi.usable, refilled: Number(info0.refilled || 0) + Number(bi.refilled || 0),
      today_out: bi.today_out, today_wait: bi.today_wait, skip_out: bi.skip_out, topups: added ? n0 + 1 : n0, topup_at: new Date().toISOString(), topup_added: Number(info0.topup_added || 0) + added };
    // made_at を更新する＝「かける」へ移す側（syncToday）が、足した分を拾い直す合図にする
    //   保存は関所（mcTodaySave）を通す。前から入っていた会社も、そのあと条件外になっていれば外れる（2026-12-15）
    await mcTodaySave({ listKey, ownerKey: ok, day, keys, ext, info, stage: "topup", member: String(val) });
    console.log(`[mcToday] ${val} の今日の分に日中の補充：${added}件を足しました（${added ? n0 + 1 : n0}回目・今日の分 ${keys.length + ext.length}件・手持ち ${bi.hold}件）`);
    return { added, topups: added ? n0 + 1 : n0, n: keys.length + ext.length };
  });
}
// その人の今日のリストを読むだけ（作らない）。管理者の「かけるの状態」で使う。
//   mcBalesToday は無ければ作る（手持ちの補充で担当も付く）ので、様子を見るだけの画面からは呼ばない。まだ作っていなければ null
// 今日の分の会社のリードソース別の件数（過去失注つき）。リード元が無ければ取り込みに付けた名前、それも無ければ「-」（2026-12-08 福井さん）。読めなければ空（今日の分は止めない）
async function todaySrcsOf(listKey, keys, ext) {
  if (!pool || !(keys.length || ext.length)) return [];
  return (await pool.query(`SELECT COALESCE(NULLIF(r.data->>'leadSources.0.name',''), NULLIF(l.lead_source,''), '-') AS s, count(*)::int AS n, count(*) FILTER (WHERE ${BALES_PL})::int AS pl
      FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at
      WHERE (r.list_key=$1 AND r.row_key = ANY($2::text[])) OR ((r.list_key, r.row_key) IN (SELECT u.a, u.b FROM unnest($3::text[], $4::text[]) AS u(a, b)))
      GROUP BY 1 ORDER BY 2 DESC LIMIT 30`, [listKey, keys, ext.map((x) => String(x[0])), ext.map((x) => String(x[1]))]).catch(() => ({ rows: [] }))).rows;
}
export async function mcBalesTodayPeek(listKey, { col = "", val = "" } = {}) {
  if (!pool) return null; await ensureMcToday();
  const ok = `${String(col).slice(0, 80)}|${String(val).slice(0, 200)}`;
  const t = (await pool.query(`SELECT keys, ext, info, made_at FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day=$3`, [listKey, ok, jstDay()])).rows[0];
  if (!t) return null;
  const n = (Array.isArray(t.keys) ? t.keys.length : 0) + (Array.isArray(t.ext) ? t.ext.length : 0);
  return { n, info: t.info || {}, made_at: t.made_at, old: Number((t.info || {}).v || 1) < BALES_TODAY_V, srcs: await todaySrcsOf(listKey, Array.isArray(t.keys) ? t.keys : [], Array.isArray(t.ext) ? t.ext : []) };
}
export async function mcBalesHotOrder(listKey, keys = []) {
  if (!pool || !keys.length) return []; await ensureMcBales();
  return (await pool.query(`SELECT r.row_key FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key=r.list_key AND l.run_at=r.run_at WHERE r.list_key=$1 AND r.row_key = ANY($2::text[]) ORDER BY COALESCE(r.hot,0) DESC, r.seq`, [listKey, keys])).rows;
}
// kinbot の中の担当を付ける（items＝[{ k, email, name }]）
//   2026-12-15 関所：人に付ける行は mcGiveRows（かけてよい会社か確かめてから書く）。名前が空の行（担当を外す）はそのまま外す。
//   弾いた会社は mcBalesAssignSetLast() で読める（画面の返事に入れるため。数を返す前の形を変えないため別にした）
let _assignLast = { refused: [], why: {} };
export const mcBalesAssignSetLast = () => _assignLast;
export async function mcBalesAssignSet(listKey, items = []) {
  if (!pool || !items.length) return 0; await ensureMcBales();
  const who = (x) => String(x.name || "").trim() || String(x.email || "").trim();   // 名前が無ければメールで渡す（前の書き方と同じく人に付く）
  const clr = items.filter((x) => !who(x)), give = items.filter((x) => who(x));
  let n = 0;
  if (clr.length) n += (await pool.query(`UPDATE mochica_bales_rows r SET assign_email=NULL, assign_name=NULL FROM unnest($2::text[]) AS x(k) WHERE r.list_key=$1 AND r.row_key=x.k`, [listKey, clr.map((x) => String(x.k))])).rowCount;
  const g = give.length ? await mcGiveRows(give.map((x) => ({ l: listKey, k: x.k, n: String(x.name || "").trim() || String(x.email || "").trim(), e: x.email })), { stage: "assign" }) : { rows: [], refused: [], why: {} };
  _assignLast = { refused: g.refused, why: g.why };
  return n + g.rows.length;
}
// 主のリストの所有者の列（mccall.js の balesMain と同じ決め方）
export async function mcBalesMainCol(listKey) {
  const l = (await pool.query(`SELECT list_key, cols, view FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return "";
  const keys = new Set((Array.isArray(l.cols) ? l.cols : []).map((c) => c && c.key));
  if (keys.has("companyName") || keys.has("company_name") || String(l.list_key).startsWith("bales:")) return !keys.has("operatorName") && keys.has("operator_name") ? "operator_name" : "operatorName";
  const v = (Array.isArray(l.view) ? l.view : []).find((x) => /所有者|オーナー/.test(String((x && x.label) || "")));
  return (v ? v.key : ((Array.isArray(l.cols) ? l.cols : []).find((x) => /(^|\.)owner(\.name|Name|\.fullName)?$/i.test(String((x && x.key) || ""))) || {}).key) || "";
}
// リスト管理の主のリスト（画面の mainList と同じ：CSV・SF から足したものでない、取り込み中でない、いちばん新しいもの）
export async function mcBalesMainKey() {
  if (!pool) return ""; await ensureMcBales();
  const ls = (await pool.query(`SELECT list_key, src, status FROM mochica_bales_lists ORDER BY run_at DESC NULLS LAST`)).rows;
  return ((ls.find((l) => l.src !== "csv" && l.src !== "sf" && l.status !== "running") || ls.find((l) => l.status !== "running") || ls[0] || {}).list_key) || "";
}
// ===== 関所（2026-12-15 福井さん「条件に合わない会社が割り振られる。絶対に混ざらない仕組みを。手動追加もあらゆる例外なく、絞り込みの時点と各メンバーの受け口の時点で」）=====
//   なぜ：担当を書く道が12以上（毎朝の補充・かけるリストに追加・表で担当・付け替え申請・役割の配り直し・グループ・リードを作る など）、
//   今日の分を保存する所が6か所あり、それぞれが違う決まりで（または何も見ずに）書いていた。どれか1つでも見落とすと条件外の会社が混ざる。
//   いまは「かけてよい会社か」を mcGateRows の1か所で判定し、担当を渡すのは mcGiveRows、今日の分を保存するのは mcTodaySave だけにした。
//   どちらも書く前に必ず mcGateRows を通す（dev/mcgate_test.mjs が、ほかの場所で直接書いていないかをソースで確かめる）。
//   かけてよい＝流れが「かけるリストに入る」と判定した行（mc_flow_rows.st が FLOW_KAKERU 以上。判定の無い行は通さない）で、
//   いまもアポ獲得・お断り・アーカイブ／リサイクルでない行（bCanCall。条件は mc_flow_cfg のまま管理者が「条件を直す」で変えられる）。
//   弾いた会社は書かずに、理由を返す（画面は「条件外のため追加できません：理由」）。弾いた件数と理由は mc_gate_log・mc_gate_tally に残す（alloc_check で見える）
let _gateInit = null;
function ensureMcGate() {
  if (!pool) return Promise.resolve();
  if (!_gateInit) _gateInit = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS mc_gate_log (id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ DEFAULT now(), day TEXT, stage TEXT, member TEXT, by_user TEXT, list_key TEXT, row_key TEXT, co TEXT, why TEXT, fdrop TEXT)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS mc_gate_log_day ON mc_gate_log (day, stage)`);
    //   「かける」・リードへ移すときは開くたびに見るので、1件ずつは残さず、その日のいちばん多かった件数だけ残す
    await pool.query(`CREATE TABLE IF NOT EXISTS mc_gate_tally (day TEXT, stage TEXT, member TEXT, why TEXT, n INT, at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (day, stage, member, why))`);
  })().catch((e) => { _gateInit = null; throw e; });
  return _gateInit;
}
//   1件の理由（mccallable.js GATE_WHY のキー）。strict＝判定の無い行を通さない（流れを一度でも数えた DB）
export function mcGateWhy(r, strict = gateStrict()) {
  if (!r || !r.has) return "none";
  if (!r.vis) return "hidden";
  if (r.st == null) { if (strict) return "unjudged"; }
  else if (Number(r.st) < FLOW_KAKERU) return "flow";
  if (!r.cc) return "dead";
  return "";
}
//   pairs＝[{ l: list_key, k: row_key }]。返す：ok（通した行）・ng（弾いた行と理由）・why（理由ごとの件数）。
//   log＝"rows"（1件ずつ残す：担当を書く・今日の分を保存する）／"tally"（件数だけ：「かける」・リードへ移す）／false（下見・数えるだけ）
//   読めなかったときは全部弾く（確かめられない会社は渡さない側に倒す）
export async function mcGateRows(pairs = [], { stage = "", member = "", by = "", log = "rows" } = {}) {
  const out = { ok: [], ng: [], why: {} };
  if (!pool || !pairs.length) return out;
  //   止めるスイッチ（MC_GATE_OFF=1）：関所を通さず全部通す（前の動き。何か起きたときにすぐ戻せるように）
  if (gateOff()) { out.ok = pairs.map((x) => ({ l: String(x.l), k: String(x.k) })); return out; }
  await ensureMcBales(); await ensureMcFlowRows();
  const L = pairs.map((x) => String(x.l)), K = pairs.map((x) => String(x.k));
  let rows;
  try {
    rows = (await pool.query(`SELECT x.lk, x.rk, (r.row_key IS NOT NULL) AS has, r.data->>'companyName' AS co,
        COALESCE((${VIS}), false) AS vis, COALESCE((${bCanCall()}), false) AS cc,
        (SELECT fx.st FROM mc_flow_rows fx WHERE fx.list_key = x.lk AND fx.row_key = x.rk) AS st,
        (SELECT fx.drop FROM mc_flow_rows fx WHERE fx.list_key = x.lk AND fx.row_key = x.rk) AS fdrop
      FROM unnest($1::text[], $2::text[]) AS x(lk, rk)
        LEFT JOIN mochica_bales_lists l ON l.list_key = x.lk
        LEFT JOIN mochica_bales_rows r ON r.list_key = x.lk AND r.row_key = x.rk AND r.run_at = l.run_at`, [L, K])).rows;
  } catch (e) {
    console.warn(`[mc-gate] ${stage}：かけてよい会社か確かめられませんでした（${pairs.length}件を渡しません）`, e.message);
    rows = pairs.map((x) => ({ lk: String(x.l), rk: String(x.k), has: false, err: true }));
  }
  //   流れの判定を見ない設定（MC_KAKE_ONE_OFF=1・MC_MUST_OFF=1。bCanCall と同じスイッチ）のときは、関所も流れを見ない（前の式＝アポ・お断り・アーカイブだけ）
  const useFlow = process.env.MC_KAKE_ONE_OFF !== "1" && process.env.MC_MUST_OFF !== "1";
  const strict = useFlow && gateStrict(), seen = new Set();
  for (const r of rows) {
    const id = `${r.lk}\t${r.rk}`; if (seen.has(id)) continue; seen.add(id);
    const w = r.err ? "none" : mcGateWhy(useFlow ? r : { ...r, st: null }, strict);
    if (!w) { out.ok.push({ l: r.lk, k: r.rk }); continue; }
    out.ng.push({ l: r.lk, k: r.rk, co: r.co || "", why: w, text: GATE_WHY[w] || w, drop: r.fdrop || "" });
    out.why[w] = (out.why[w] || 0) + 1;
  }
  if (out.ng.length && log) await mcGateNote(out.ng, { stage, member, by, rows: log === "rows" }).catch((e) => console.warn("[mc-gate] 弾いた記録を残せませんでした", e.message));
  return out;
}
//   弾いた記録。rows＝1件ずつ（最大2000件）、そうでなければ理由ごとの件数だけ（その日のいちばん多かった数）
export async function mcGateNote(ng, { stage = "", member = "", by = "", rows = true } = {}) {
  if (!pool || !ng.length) return; await ensureMcGate();
  const day = jstDay(), by_ = String(by || "").slice(0, 200), m = String(member || "").slice(0, 200), st = String(stage || "").slice(0, 60);
  if (rows) {
    const a = ng.slice(0, 2000);
    await pool.query(`INSERT INTO mc_gate_log (day, stage, member, by_user, list_key, row_key, co, why, fdrop) SELECT $1, $2, $3, $4, u.l, u.k, u.c, u.w, u.d
        FROM unnest($5::text[], $6::text[], $7::text[], $8::text[], $9::text[]) AS u(l, k, c, w, d)`,
      [day, st, m, by_, a.map((x) => x.l), a.map((x) => x.k), a.map((x) => String(x.co || "").slice(0, 200)), a.map((x) => x.why), a.map((x) => String(x.drop || "").slice(0, 200))]);
  }
  const per = new Map(); for (const x of ng) per.set(x.why, (per.get(x.why) || 0) + 1);
  for (const [w, n] of per) await pool.query(`INSERT INTO mc_gate_tally (day, stage, member, why, n) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (day, stage, member, why) DO UPDATE SET n = ${rows ? "mc_gate_tally.n + EXCLUDED.n" : "GREATEST(mc_gate_tally.n, EXCLUDED.n)"}, at = now()`, [day, st, m, w, n]);
}
//   今日弾いた件数（道・人・理由ごと）。alloc_check（mcalloccheck.js）が見せる。読むだけ
export async function mcGateToday({ day = jstDay(), limit = 30 } = {}) {
  if (!pool) return null; await ensureMcGate();
  const t = (await pool.query(`SELECT stage, member, why, n FROM mc_gate_tally WHERE day = $1 ORDER BY n DESC`, [day])).rows;
  const s = (await pool.query(`SELECT stage, member, co, why, fdrop, at FROM mc_gate_log WHERE day = $1 ORDER BY id DESC LIMIT $2`, [day, limit])).rows;
  return { day, strict: gateStrict(), tally: t, recent: s, why: GATE_WHY };
}
// 担当を渡す（書く）のはこの1つだけ（2026-12-15 関所）。items＝[{ l, k, n: 渡す人の名前, e: メール }]。
//   onlyFree＝担当が空（または未割り振り）の行だけに書く（毎朝の補充）。setEmail＝メールも書く（補充は名前だけ）。
//   外す（空・未割り振りに戻す）・前の担当へ戻す処理は、渡すのではないのでここを通らない（mcgate_test.mjs の決まりの一覧にある）
export async function mcGiveRows(items = [], { stage = "", by = "", onlyFree = false, setEmail = true } = {}) {
  if (!pool) throw new Error("データベースに接続できません");
  const give = items.filter((x) => x && String(x.n || "").trim() && x.n !== BALES_NONE);
  if (!give.length) return { rows: [], refused: [], why: {} };
  const member = [...new Set(give.map((x) => x.n))].join("・").slice(0, 200);
  const g = await mcGateRows(give, { stage, member, by });
  const okSet = new Set(g.ok.map((x) => `${x.l}\t${x.k}`)), ok = give.filter((x) => okSet.has(`${x.l}\t${x.k}`));
  if (!ok.length) return { rows: [], refused: g.ng, why: g.why };
  const u = await pool.query(`UPDATE mochica_bales_rows r SET assign_name = x.n${setEmail ? ", assign_email = NULLIF(x.e, '')" : ""}
      FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) AS x(lk, rk, n, e), mochica_bales_lists l
      WHERE r.list_key = x.lk AND r.row_key = x.rk AND l.list_key = r.list_key AND r.run_at = l.run_at
        ${onlyFree ? `AND COALESCE(NULLIF(r.assign_name, '${BALES_NONE}'), '') = ''` : ""} RETURNING r.list_key, r.row_key`,
    [ok.map((x) => String(x.l)), ok.map((x) => String(x.k)), ok.map((x) => String(x.n)), ok.map((x) => String(x.e || ""))]);
  if (ownerOne() && u.rows.length) _ownIdx.clear();   // 続けて次の人に配るとき、同じ会社の別の行をまた配らないように
  return { rows: u.rows, refused: g.ng, why: g.why };
}
// 今日の分（mochica_bales_today）を書くのはこの1つだけ（2026-12-15 関所）。書く前に全部の会社を mcGateRows に通し、通らない会社は入れない。
//   keep＝関所に関係なく残す会社（「list_key\trow_key」の Set）：今日もうかけた会社（かけた件数が今日の分から消えないように。「かける」にはもう出ない）。
//   upsert＝無ければ作る（info・made_at も入れる）。そうでなければ今ある行の keys・ext（info を渡せば info・made_at も）を書きかえる。
//   返す：書いた行（upsert のとき）と、弾いた件数
export async function mcTodaySave({ listKey, ownerKey, day, keys = [], ext = [], info = null, upsert = false, stage = "today", member = "", keep = null } = {}) {
  await ensureMcToday();
  const pairs = [...keys.map((k) => ({ l: listKey, k: String(k) })), ...ext.map((x) => ({ l: String(x[0]), k: String(x[1]) }))];
  const kp = keep instanceof Set ? keep : new Set();
  const chk = pairs.filter((x) => !kp.has(`${x.l}\t${x.k}`));
  const g = chk.length ? await mcGateRows(chk, { stage, member: member || String(ownerKey || "").split("|").slice(1).join("|") }) : { ng: [] };
  const bad = new Set(g.ng.map((x) => `${x.l}\t${x.k}`));
  //   今日もうかけた会社は、だれが書き直しても残す（日中の補充・追加・グループの作り直しで、かけた数が消えないように）。読めなければ外す側
  if (bad.size) for (const r of await mcCalledAmong(g.ng.map((x) => [x.l, x.k]), day).catch(() => [])) bad.delete(`${r.list_key}\t${r.row_key}`);
  const k2 = keys.filter((k) => !bad.has(`${listKey}\t${k}`)), e2 = ext.filter((x) => !bad.has(`${x[0]}\t${x[1]}`));
  let inf = info;
  if (inf && bad.size) {
    //   並びの印は、主のリストの行なら行の鍵だけ、ほかのリストなら「リストの鍵|行の鍵」（alloc_check と同じ読み方）
    const ord = Array.isArray(inf.order) ? inf.order.filter((o) => { const s = String(o), i = s.indexOf("|"); return !bad.has(i < 0 ? `${listKey}\t${s}` : `${s.slice(0, i)}\t${s.slice(i + 1)}`); }) : inf.order;
    inf = { ...inf, order: ord, n: k2.length + e2.length, gate_out: Number(inf.gate_out || 0) + bad.size };
  }
  let row = null;
  if (upsert) row = (await pool.query(`INSERT INTO mochica_bales_today (list_key, owner_key, day, keys, ext, info) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (list_key, owner_key, day) DO UPDATE SET keys=EXCLUDED.keys, ext=EXCLUDED.ext, info=EXCLUDED.info, made_at=now() RETURNING keys, ext, info, made_at`,
    [listKey, ownerKey, day, JSON.stringify(k2), JSON.stringify(e2), JSON.stringify(inf || {})])).rows[0];
  else if (inf) await pool.query(`UPDATE mochica_bales_today SET keys=$4, ext=$5, info=$6, made_at=now() WHERE list_key=$1 AND owner_key=$2 AND day=$3`, [listKey, ownerKey, day, JSON.stringify(k2), JSON.stringify(e2), JSON.stringify(inf)]);
  else await pool.query(`UPDATE mochica_bales_today SET keys=$4, ext=$5 WHERE list_key=$1 AND owner_key=$2 AND day=$3`, [listKey, ownerKey, day, JSON.stringify(k2), JSON.stringify(e2)]);
  if (bad.size) console.log(`[mc-gate] ${stage}：${member || ownerKey} の今日の分に条件外の会社を${bad.size}件入れませんでした（${Object.entries(g.why).map(([w, n]) => `${GATE_WHY[w] || w} ${n}`).join("・")}）`);
  return { row, keys: k2, ext: e2, info: inf, out: bad.size, why: g.why || {} };
}
// ===== その人のかけるリストに追加した会社（2026-11-25 福井さん「個人が持っているリストに特定の企業・リードを追加できるイメージ」）=====
//   追加＝表で選んだ会社（どのリストでも）をその人の担当にする（kinbot の中だけ・Bales の所有者は変えない）＋追加した印を残す。
//   印は、ほかのリストの会社をその人のかけるリスト（件数・表）と今日かけるリストに入れるために使う
//   その人の一覧：追加した会社を、元のリストごとにまとめた件数
export async function mcBalesHandoffList(member = "") {
  if (!pool) return []; await ensureMcBales();
  const p = []; const w = member ? (p.push(String(member)), "WHERE h.member = $1") : "";
  return (await pool.query(`SELECT h.member, h.list_key, max(h.added_at) AS added_at, min(l.name) AS name, min(l.src) AS src,
      count(r.row_key)::int AS n,
      count(r.row_key) FILTER (WHERE ${bCanCall()})::int AS active   -- 残りの架け先＝今日かけるリストに入れてよい会社（アポ獲得・お断りは数えない）
    FROM mochica_bales_handoff h JOIN mochica_bales_lists l ON l.list_key = h.list_key
      LEFT JOIN mochica_bales_rows r ON r.list_key = l.list_key AND r.run_at = l.run_at AND r.row_key = h.row_key AND ${VIS}
    ${w} GROUP BY h.member, h.list_key ORDER BY max(h.added_at) DESC`, p)).rows;
}
//   items＝[{ l: list_key, k: row_key }]。
//   今日かけるリストがもう作ってあれば、その日の分にも足す（追加した会社を今日かけられるように。件数の上限なし）
//   件数の上限は無い（2026-12-10 上限の撤廃。前は手持ち300件まで・今日の分へは1日50件までだった）。cap は前の呼び方の名残で、見ない
export async function mcBalesHandoff(items = [], member, { email = "", by = "", cap = true, stage = "" } = {}) {
  if (!pool) throw new Error("データベースに接続できません"); await ensureMcBales(); await ensureMcToday();
  member = String(member || "").trim(); if (!member || !items.length) return { n: 0, today: 0, over: 0 };
  let ls = items.map((x) => String(x.l)), ks = items.map((x) => String(x.k));
  const run = (await pool.query(`SELECT list_key FROM mochica_bales_lists WHERE list_key = ANY($1::text[]) AND status = 'running'`, [[...new Set(ls)]])).rows;
  if (run.length) throw new Error("取り込み中のリストの会社は追加できません。取り込みが終わってから追加してください");
  const over = 0, hold = null;
  //   関所（2026-12-15 福井さん「手動追加もあらゆる例外なく」）：かけてよい会社だけ渡す。条件外の会社は渡さず、理由を返す（refused）。
  //   だれが呼んでも（かけるリストに追加・流れの配る・グループ・役割の配り直し・付け替え申請・一括の直し・リードを作る）ここを通る
  const g = await mcGiveRows(items.map((x) => ({ l: String(x.l), k: String(x.k), n: member, e: email || `name:${member}` })), { stage: stage || "handoff", by });
  const refused = g.refused.map((x) => ({ l: x.l, k: x.k, co: x.co, why: x.why, text: x.text, drop: x.drop }));
  ls = g.rows.map((x) => x.list_key); ks = g.rows.map((x) => x.row_key);
  if (!ls.length) return { n: 0, today: 0, over, hold, refused, refusedWhy: g.why };
  // 1件の追加先は1人：前にほかの人へ追加していたら付け替える（印を付けるのも渡せた会社だけ）
  await pool.query(`INSERT INTO mochica_bales_handoff (list_key, row_key, member, email, added_by) SELECT u.a, u.b, $3, $4, $5 FROM unnest($1::text[], $2::text[]) AS u(a, b)
    ON CONFLICT (list_key, row_key) DO UPDATE SET member=EXCLUDED.member, email=EXCLUDED.email, added_by=EXCLUDED.added_by, added_at=now()`, [ls, ks, member, email || null, by || null]);
  const r = { rowCount: g.rows.length };
  // 今日の分へ：その人の今日のリスト（担当の名前で作ったもの）に、まだ入っていない会社を足す。
  //   すべてのリードの会社は keys に、ほかのリストの会社は ext に（作るときと同じ分け方）
  let today = 0;
  const main = await mcBalesMainKey(), day = jstDay();
  //   今日かけてよい会社だけ（アポ獲得・お断りなどは、作るときと同じく入れない）。アポ確率の高い順に足す（2026-11-27。前は優先度・ホット順）
  const ok = (await pool.query(`SELECT r.list_key AS l, r.row_key AS k FROM mochica_bales_rows r JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at
    WHERE (r.list_key, r.row_key) IN (SELECT u.a, u.b FROM unnest($1::text[], $2::text[]) AS u(a, b)) AND ${VIS} AND ${bCanCall()}
    ORDER BY r.apo_p DESC NULLS LAST, COALESCE(r.hot,0) DESC, r.seq`, [ls, ks])).rows;
  if (ok.length) for (const t of (await pool.query(`SELECT list_key, owner_key, keys, ext FROM mochica_bales_today WHERE day=$1 AND list_key=$2 AND right(owner_key, length($3) + 1) = '|' || $3`, [day, main, member])).rows) {
    const keys = Array.isArray(t.keys) ? t.keys : [], ext = Array.isArray(t.ext) ? t.ext : [];
    const hk = new Set(keys), he = new Set(ext.map((x) => `${x[0]}\t${x[1]}`));
    const addK = [], addE = [];
    for (const x of ok) {
      if (x.l === main) { if (!hk.has(x.k)) { hk.add(x.k); addK.push(x.k); } }
      else if (!he.has(`${x.l}	${x.k}`)) { he.add(`${x.l}	${x.k}`); addE.push([x.l, x.k]); } }
    if (!addK.length && !addE.length) continue;
    const sv = await mcTodaySave({ listKey: t.list_key, ownerKey: t.owner_key, day, keys: [...keys, ...addK], ext: [...ext, ...addE], stage: `${stage || "handoff"}-today`, member });
    today = Math.max(today, addK.length + addE.length - sv.out);
  }
  return { n: r.rowCount, today, over, hold, refused, refusedWhy: g.why };
}
// かけるリストから外す：追加した印を消し、その人の担当にしていた行の担当を外す（Bales の所有者に戻る）。
//   items なら選んだ会社（member が空ならだれに追加したものでも）、listKey ならそのリストからその人に追加した分を全部
export async function mcBalesHandoffRemove(member, { listKey = "", items = [] } = {}) {
  if (!pool) throw new Error("データベースに接続できません"); await ensureMcBales();
  const p = [String(member || "")]; let w;
  if (items.length) { p.push(items.map((x) => String(x.l)), items.map((x) => String(x.k))); w = `(list_key, row_key) IN (SELECT u.a, u.b FROM unnest($2::text[], $3::text[]) AS u(a, b))`; }
  else if (listKey && member) { p.push(String(listKey)); w = `list_key = $2`; }
  else return 0;
  const del = (await pool.query(`DELETE FROM mochica_bales_handoff WHERE ($1 = '' OR member = $1) AND ${w} RETURNING list_key, row_key, member`, p)).rows;
  if (!del.length) return 0;
  return (await pool.query(`UPDATE mochica_bales_rows r SET assign_email=NULL, assign_name=NULL FROM unnest($1::text[], $2::text[], $3::text[]) AS u(a, b, m)
    WHERE r.list_key = u.a AND r.row_key = u.b AND r.assign_name = u.m`, [del.map((x) => x.list_key), del.map((x) => x.row_key), del.map((x) => x.member)])).rowCount;
}
// ===== リスト管理で1社ずつ作るリード（2026-12-08 福井さん「リスト管理からリード追加作成」。作る先は MOCHICALL だけ・SF には作らない）=====
//   作ったリードは、生リードの取り込み「手で作ったリード」（list_key='hand:new'）に1行ずつ足す。
//   いつも使っている取り込みの行と同じ形にしておけば、表・件数・かけるリストへの追加・今日の分・「かける」がそのまま使えるため。
//   src は 'csv' にする：主のリスト（毎日の今日の分を作る元）は「CSV・SF から足したものでない、いちばん新しい取り込み」で決まるので、
//   'csv' 以外にすると、作った瞬間にこの小さなリストが主のリストに入れ替わり、全員の今日の分が崩れる。
//   見出し（view）も付けて、表の列が日本語で出るようにする。行の中身は Bales と同じ項目名にそろえる（fromBales・会社の画面が読めるように）
export const MC_HAND_KEY = "hand:new";
const MC_HAND_VIEW = [["会社名", "companyName"], ["電話番号", "companyTel1"], ["担当者名", "targetName"], ["役職", "position"], ["部署", "department"], ["担当者の電話", "personalTel"],
  ["メール", "email"], ["住所", "companyAddress"], ["会社 URL", "companyUrl"], ["業種", "businessCategory"], ["リードソース", "leadSource"], ["メモ", "memo"], ["作った人", "createdBy"], ["作った日時", "createdAt"]];
//   sameAs(rows)：このリストにもうある行（[{row_key, company, phone}]）から同じ会社を探す関数。見つけたらその行を返す（作らない）。
//   確かめと書き込みを同じ鍵の中で行うので、2人が同じ会社を同時に作っても1件しか入らない
export async function mcBalesHandAdd(data, sameAs = null) {
  if (!pool) throw new Error("データベースに接続できません"); await ensureMcBales();
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    // 2人が同時に作っても件数・列の数がずれないよう、このリストへの書き込みは1つずつ
    await c.query("SELECT pg_advisory_xact_lock(hashtext('mochica-bales-hand'))");
    if (sameAs) {
      //   手で作るリストは小さい（人が1件ずつ作る）ので全部読んで比べる
      const rows = (await c.query(`SELECT row_key, data->>'companyName' AS company, data->>'companyTel1' AS phone FROM mochica_bales_rows WHERE list_key=$1 LIMIT 20000`, [MC_HAND_KEY])).rows;
      const hit = sameAs(rows);
      if (hit) { await c.query("ROLLBACK"); return { dup: hit }; }
    }
    await c.query(`INSERT INTO mochica_bales_lists (list_key, name, src, status, run_at, done_at, total, got, count, cols, view)
      VALUES ($1, '手で作ったリード', 'csv', 'done', date_trunc('milliseconds', now()), now(), 0, 0, 0, '[]'::jsonb, $2) ON CONFLICT (list_key) DO NOTHING`,
      [MC_HAND_KEY, JSON.stringify(MC_HAND_VIEW.map(([label, key]) => ({ label, key })))]);
    const l = (await c.query(`SELECT run_at, cols FROM mochica_bales_lists WHERE list_key=$1`, [MC_HAND_KEY])).rows[0];
    const rowKey = "h" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    await c.query(`INSERT INTO mochica_bales_rows (list_key, row_key, data, run_at) VALUES ($1,$2,$3,$4)`, [MC_HAND_KEY, rowKey, JSON.stringify(data), l.run_at]);
    //   列ごとの「入っている件数」（表の列の出し分けに使う）を足す
    const cols = Array.isArray(l.cols) ? l.cols.map((x) => ({ key: x.key, n: Number(x.n || 0) })) : [];
    for (const [k, v] of Object.entries(data)) { if (v == null || v === "") continue; const x = cols.find((y) => y.key === k); if (x) x.n++; else cols.push({ key: k, n: 1 }); }
    await c.query(`UPDATE mochica_bales_lists SET count=COALESCE(count,0)+1, total=COALESCE(total,0)+1, got=COALESCE(got,0)+1, cols=$2, done_at=now(), status='done' WHERE list_key=$1`, [MC_HAND_KEY, JSON.stringify(cols)]);
    await c.query("COMMIT");
    return { listKey: MC_HAND_KEY, rowKey };
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
}
// 作った行に、企業リストのアプローチ禁止の印（ng）が付いたか
export async function mcBalesHandNg(rowKey) {
  if (!pool) return false; await ensureMcBales();
  return !!((await pool.query(`SELECT ng FROM mochica_bales_rows WHERE list_key=$1 AND row_key=$2`, [MC_HAND_KEY, String(rowKey)])).rows[0] || {}).ng;
}
// 作ったばかりの1行を取り消す（アプローチ禁止に当たった・手持ちがいっぱいで追加できなかったとき）。だれにも渡していない、この手で作ったリストの行だけ
export async function mcBalesHandDrop(rowKey) {
  if (!pool) return 0; await ensureMcBales();
  const d = await pool.query(`DELETE FROM mochica_bales_rows WHERE list_key=$1 AND row_key=$2 AND NOT EXISTS (SELECT 1 FROM mochica_bales_handoff h WHERE h.list_key=$1 AND h.row_key=$2)`, [MC_HAND_KEY, String(rowKey)]);
  if (d.rowCount) await pool.query(`UPDATE mochica_bales_lists SET count=GREATEST(0, COALESCE(count,0)-1), total=GREATEST(0, COALESCE(total,0)-1), got=GREATEST(0, COALESCE(got,0)-1) WHERE list_key=$1`, [MC_HAND_KEY]);
  return d.rowCount;
}
// ===== グループを今日かけるリストに入れる（2026-12-01 福井さん「特定のリード（グループ）を指定して、今日かけるリストに配る仕組み」）=====
//   決め（福井さん）：
//   ① 所有者が配る相手に入っている会社は、その人の今日の分へ（所有者は変えない）。それ以外の会社は全部、選んだ人に同じ件数ずつ配る（server/mcflow.js）。
//      所有者はリードの所有者（kinbot の割り振り・BALES の所有者）だけで決め、SF の担当は見ない
//      2026-12-02 福井さん「配られるリードが少なすぎる。すべて配って」：所有者がほかの人（配る相手にいない人）の会社も配る（kinbot の担当を付け替える。BALES の所有者は変えない）。
//      持ちの300件の空きでも止めない（グループの会社は300件の枠の外として数える）
//   ② 今日の分はグループの会社で上書きする（件数の上限なし）。グループが100件に満たない人だけ、いつもの選び方で100件まで埋める（mcTodayHold）
//   ③ かけ終わるまで毎日。グループを入れたあとに1回かけた会社は終わり（結果は問わない。掛け直しはいつもの決まりで入る）。止めたら次の作り直しから外れる
//   どの会社をだれに入れたかは入れたときに写して持つ（グループの条件はあとで変わるので、毎日数え直すと入れた中身がずれるため）
let _grpPushP = null;
function ensureMcGrpPush() {
  if (!pool) return Promise.resolve();
  if (!_grpPushP) _grpPushP = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS mc_grp_push (id SERIAL PRIMARY KEY, group_id INT, name TEXT, by_user TEXT, at TIMESTAMPTZ DEFAULT now(),
      stop_at TIMESTAMPTZ, stop_by TEXT, per JSONB, n INT DEFAULT 0)`);
    await pool.query(`CREATE TABLE IF NOT EXISTS mc_grp_push_rows (push_id INT, list_key TEXT, row_key TEXT, member TEXT, email TEXT, owned BOOLEAN DEFAULT false,
      PRIMARY KEY (push_id, list_key, row_key))`);
    await pool.query(`CREATE INDEX IF NOT EXISTS ix_mc_grp_push_rows_member ON mc_grp_push_rows (member)`);
  })().catch((e) => { _grpPushP = null; throw e; });
  return _grpPushP;
}
//   今日の分を作るとき（mcTodayHold）に読む：止めていないグループで本人に入れた会社のうち、今日かけてよく、まだかけていないもの。
//   かけた＝グループを入れたあとに MOCHICALL でかけた（まとめた先のリードでかけたものも）か、BALES の最後の架電日時が入れたあと。
//   ほかの人のものになった会社（入れたあとで割り振りを変えた・BALES の所有者が変わった）は入れない
async function mcGrpPushRowsOf(listKey, col, val, pick0, canCall) {
  await ensureMcGrpPush();
  //   配列を展開してつなぐ形（unnest の JOIN）は3000件で7秒かかったので、入れた記録の表から直接つなぐ（2026-12-01 試験で測った）
  const rows = (await pool.query(`SELECT ${pick0}, g.at AS gat, r.assign_name AS an, ${balesOwnSql("r.", "$2")} AS bo,
      (SELECT h.member FROM mochica_bales_handoff h WHERE h.list_key = r.list_key AND h.row_key = r.row_key) AS hof
    FROM (SELECT pr.list_key AS gl, pr.row_key AS gk, min(p.at) AS at FROM mc_grp_push_rows pr JOIN mc_grp_push p ON p.id = pr.push_id AND p.stop_at IS NULL
        WHERE pr.member = $1 GROUP BY 1, 2) g
      JOIN mochica_bales_rows r ON r.list_key = g.gl AND r.row_key = g.gk
      JOIN mochica_bales_lists l ON l.list_key = r.list_key AND l.run_at = r.run_at AND l.status IS DISTINCT FROM 'running'
    WHERE ${VIS} AND ${canCall}`, [val, String(col).slice(0, 80)])).rows;
  if (!rows.length) return [];
  //   MOCHICALL でかけた日時（まとめた先のリードでかけたものも）は別に読む（行ごとに探すと遅いため、索引のある src_key でまとめて）
  const la = new Map((await pool.query(`SELECT c.src_key, GREATEST(c.last_at, d.last_at) AS la FROM mc_call_leads c LEFT JOIN mc_call_leads d ON d.id = c.dup_of
      WHERE c.src = 'bales' AND c.src_key = ANY($1::text[]) AND (c.last_at IS NOT NULL OR d.last_at IS NOT NULL)`, [rows.map((c) => `${c.list_key}|${c.row_key}`)])).rows
    .map((x) => [x.src_key, new Date(x.la).getTime()]));
  const idx = ownerOne() ? await mcBalesOwnerIndex(listKey, col) : null;
  return rows.filter((c) => {
    const at = new Date(c.gat).getTime(), mc = la.get(`${c.list_key}|${c.row_key}`);
    if (mc != null && mc >= at) return false;
    //   BALES の日時は形がそろわないことがあるので、SQL で日時に直さずここで読む（読めない値は「かけていない」とみなす）
    const lc = c.lc ? Date.parse(c.lc) : NaN;
    if (Number.isFinite(lc) && lc >= at) return false;
    //   管理者・配り直しで「未割り振り」に戻した会社（BALES_NONE）は、だれのものでもない。グループを入れた人へ戻さない
    //   （2026-12-15 役割の配り直し mcroledeal.js で小賀坂さんから戻した会社が、グループ経由で小賀坂さんのかけるリストに残っていた）
    if (c.an === BALES_NONE) return false;
    //   所有者を1つにしたあとは正本だけで決める（だれのものでもなければ、入れた人の分にする）
    if (idx) { const o = idx.all.get(`${c.list_key}|${c.row_key}`); return !o || !mcOwnedByOther(idx, val, { src: "bales", src_key: `${c.list_key}|${c.row_key}` }); }
    const an = c.an ? c.an : "";
    if (an) return ownSame(an, val);
    if (c.hof) return ownSame(c.hof, val);
    return c.list_key !== listKey || !String(c.bo || "").trim() || ownSame(c.bo, val);
  });
}
//   渡した会社のうち、管理者の例外（流れの数え直しが作る mc_flow_forced）に入っているもの。読めなければ空（例外なし＝今までどおり外す）
async function mcForcedOf(xs = []) {
  if (!xs.length) return new Set();
  return new Set((await pool.query(`SELECT f.list_key, f.row_key FROM mc_flow_forced f JOIN unnest($1::text[], $2::text[]) AS u(l, k) ON f.list_key = u.l AND f.row_key = u.k`,
    [xs.map((x) => String(x.l)), xs.map((x) => String(x.k))])
    .catch((e) => { console.warn("[mcToday] 管理者の例外を読めませんでした（例外なしで作ります）", e.message); return { rows: [] }; })).rows.map((r) => `${r.list_key}|${r.row_key}`));
}
//   その人の今日の分（sks＝「リストの鍵|行の鍵」）のうち、いま入れている施策（グループ）の会社：Map(sk → { name, at })。
//   「かける」で施策の会社を先に出し、施策の名前を見せるために使う（2026-12-23）。2つの施策に入っている会社は、新しく入れたほうの名前と時刻
export async function mcGrpPushMarks(member, sks = []) {
  const out = new Map(); if (!pool || !member || !sks.length) return out;
  await ensureMcGrpPush();
  const names = (await pool.query(`SELECT DISTINCT pr.member FROM mc_grp_push_rows pr JOIN mc_grp_push p ON p.id = pr.push_id AND p.stop_at IS NULL`)).rows.map((r) => r.member).filter((m) => ownSame(m, member));
  if (!names.length) return out;
  const want = new Set(sks);
  for (const r of (await pool.query(`SELECT pr.list_key || '|' || pr.row_key AS sk, p.name, p.at FROM mc_grp_push_rows pr JOIN mc_grp_push p ON p.id = pr.push_id AND p.stop_at IS NULL
      WHERE pr.member = ANY($1::text[]) ORDER BY p.id`, [names])).rows) if (want.has(r.sk)) out.set(r.sk, { name: String(r.name || ""), at: new Date(r.at).getTime() });
  return out;
}
//   その人に入れている施策（グループ）ごとの会社：Map(グループの番号 → { id, name, at, ids: リードの id の集まり })（2026-12-24 福井さん
//   「かけるリストに入ると混ざって見れないから、施策のグループ別にリスト選択で別に出したい」）。
//   上の印（mcGrpPushMarks）は1社に施策1つ・今日の分だけだが、こちらは2つの施策に入っている会社をどちらにも入れ、かけたあとの掛け直しも追えるよう入れた会社を全部返す。
//   番号の無い施策は、入れた記録の番号にマイナスを付けて分ける。まとめた会社は、まとめた先のリードで数える
export async function mcGrpPushGroups(member) {
  const out = new Map(); if (!pool || !member) return out;
  await ensureMcGrpPush();
  const names = (await pool.query(`SELECT DISTINCT pr.member FROM mc_grp_push_rows pr JOIN mc_grp_push p ON p.id = pr.push_id AND p.stop_at IS NULL`)).rows.map((r) => r.member).filter((m) => ownSame(m, member));
  if (!names.length) return out;
  for (const r of (await pool.query(`SELECT COALESCE(p.group_id, -p.id) AS g, p.name, p.at, COALESCE(c.dup_of, c.id) AS id
      FROM mc_grp_push_rows pr JOIN mc_grp_push p ON p.id = pr.push_id AND p.stop_at IS NULL
        LEFT JOIN mc_call_leads c ON c.src = 'bales' AND c.src_key = pr.list_key || '|' || pr.row_key
      WHERE pr.member = ANY($1::text[]) ORDER BY p.id`, [names])).rows) {
    const g = Number(r.g); let x = out.get(g);
    if (!x) out.set(g, (x = { id: g, name: "", at: 0, ids: new Set() }));
    x.name = String(r.name || "") || "施策"; x.at = new Date(r.at).getTime();
    if (r.id != null) x.ids.add(Number(r.id));
  }
  return out;
}
//   その人に関わるグループを入れた・止めた、いちばん新しい時刻（ミリ秒）。無ければ null（mcBalesToday が、これより前に作った今日の分を作り直す）。
//   止めたものは1日たったら見ない（毎回古い分まで探さないため）
async function mcGrpPushChangedAt(member) {
  await ensureMcGrpPush();
  const r = (await pool.query(`SELECT max(GREATEST(p.at, COALESCE(p.stop_at, p.at))) AS t FROM mc_grp_push p
    WHERE (p.stop_at IS NULL OR p.stop_at > now() - interval '1 day') AND EXISTS (SELECT 1 FROM mc_grp_push_rows pr WHERE pr.push_id = p.id AND pr.member = $1)`, [member])).rows[0];
  return r && r.t ? new Date(r.t).getTime() : null;
}
//   入れたことを残す。rows＝[{ l, k, member, email, owned }]（owned＝もとから本人が所有者の会社）
export async function mcGrpPushSave({ groupId = null, name = "", by = "", per = [], rows = [] } = {}) {
  if (!pool) throw new Error("データベースに接続できません"); await ensureMcGrpPush();
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const id = (await c.query(`INSERT INTO mc_grp_push (group_id, name, by_user, per, n) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [groupId, String(name).slice(0, 200), by || null, JSON.stringify(per), rows.length])).rows[0].id;
    for (let i = 0; i < rows.length; i += 2000) {
      const s = rows.slice(i, i + 2000);
      await c.query(`INSERT INTO mc_grp_push_rows (push_id, list_key, row_key, member, email, owned) SELECT $1, u.l, u.k, u.m, u.e, u.o
        FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::boolean[]) AS u(l, k, m, e, o) ON CONFLICT DO NOTHING`,
        [id, s.map((x) => String(x.l)), s.map((x) => String(x.k)), s.map((x) => String(x.member)), s.map((x) => x.email || null), s.map((x) => !!x.owned)]);
    }
    await c.query("COMMIT");
    _grpPushMemo = null;
    return id;
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
}
//   止める：次に今日の分を作るときからグループを先に入れない（配った会社の担当はそのまま）。止めた人たちの名前を返す（今日の分を作り直すため）
export async function mcGrpPushStop(id, by = "") {
  if (!pool) throw new Error("データベースに接続できません"); await ensureMcGrpPush();
  const r = await pool.query(`UPDATE mc_grp_push SET stop_at = now(), stop_by = $2 WHERE id = $1 AND stop_at IS NULL RETURNING id`, [parseInt(id, 10) || 0, by || null]);
  if (!r.rowCount) return null;
  _grpPushMemo = null;
  return (await pool.query(`SELECT DISTINCT member FROM mc_grp_push_rows WHERE push_id = $1`, [r.rows[0].id])).rows.map((x) => x.member);
}
//   今日の分の中で、もう今日かけた会社（BALES の最後の架電日が今日・MOCHICALL で今日かけた）を探す。prev＝[[list_key, row_key]]
async function mcCalledAmong(prev, day) {
  if (!prev.length) return [];
  return (await pool.query(`SELECT r.list_key, r.row_key FROM unnest($1::text[], $2::text[]) AS u(a, b) JOIN mochica_bales_rows r ON r.list_key = u.a AND r.row_key = u.b
    WHERE left(COALESCE(r.data->>'lastCalledAt',''), 10) = $3
      OR EXISTS (SELECT 1 FROM mc_call_leads c WHERE ${leadOfRow("c", "r")} AND c.last_at >= (($3::date)::timestamp AT TIME ZONE 'Asia/Tokyo'))`,
    [prev.map((x) => x[0]), prev.map((x) => x[1]), day])).rows;
}
//   その人の今日の分を作り直す（グループを入れた・止めたとき）。まだ今日の分を作っていない人は作らない（開いたときに新しい作り方で作られる）。
//   作り直す前の今日の分のうち、もうかけた会社は残す（リスト管理の「かけ先分析」の、割り振った会社の中でかけた数がずれないように）
export async function mcGrpPushRebuild(listKey, col, member) {
  if (!pool || !listKey || !col || !member) return null; await ensureMcToday();
  const day = jstDay(), ok = `${String(col).slice(0, 80)}|${String(member).slice(0, 200)}`;
  const old = (await pool.query(`SELECT keys, ext FROM mochica_bales_today WHERE list_key=$1 AND owner_key=$2 AND day=$3`, [listKey, ok, day])).rows[0];
  if (!old) return null;
  const t = await mcBalesToday(listKey, { col, val: member, rebuild: true });
  if (!t) return null;
  const prev = [...(Array.isArray(old.keys) ? old.keys : []).map((k) => [listKey, String(k)]), ...(Array.isArray(old.ext) ? old.ext : []).map((x) => [String(x[0]), String(x[1])])];
  if (!prev.length) return { ...t, kept: 0 };
  const called = await mcCalledAmong(prev, day);
  const keys = [...t.keys], ext = [...t.ext], hk = new Set(keys), he = new Set(ext.map((x) => `${x[0]}\t${x[1]}`));
  let kept = 0;
  for (const r of called) {
    if (r.list_key === listKey) { if (!hk.has(r.row_key)) { hk.add(r.row_key); keys.push(r.row_key); kept++; } }
    else if (!he.has(`${r.list_key}\t${r.row_key}`)) { he.add(`${r.list_key}\t${r.row_key}`); ext.push([r.list_key, r.row_key]); kept++; }
  }
  if (kept) await mcTodaySave({ listKey, ownerKey: ok, day, keys, ext, stage: "group", member: String(member), keep: new Set(called.map((r) => `${r.list_key}	${r.row_key}`)) });   // 足すのは今日もうかけた会社だけ（関所に関係なく残す）
  return { ...t, keys, ext, kept };
}
//   グループのカードに出す様子：止めていないものと、ここ14日に止めた・かけ終わったもの。人ごとの件数と残り（まだかけていない・今日かけてよい会社）。
//   段で見るタブを開くたびに読むので30秒ためる。止めていないもので残りが0になったものは「かけ終わり」として止める
let _grpPushMemo = null;
export async function mcGrpPushList() {
  if (!pool) return []; await ensureMcGrpPush();
  if (_grpPushMemo && Date.now() - _grpPushMemo.at < 30e3) return _grpPushMemo.v;
  const ps = (await pool.query(`SELECT id, group_id, name, by_user, at, stop_at, stop_by, n FROM mc_grp_push
    WHERE stop_at IS NULL OR stop_at > now() - interval '14 days' ORDER BY id DESC LIMIT 100`)).rows;
  const live = ps.filter((p) => !p.stop_at), per = new Map();
  if (live.length) {
    const rs = (await pool.query(`SELECT pr.push_id, pr.member, pr.owned, p.at, r.data->>'lastCalledAt' AS lc,
        COALESCE((r.row_key IS NOT NULL AND ${VIS} AND ${bCanCall()}), false) AS cc,
        EXISTS (SELECT 1 FROM mc_call_leads c LEFT JOIN mc_call_leads d ON d.id = c.dup_of
          WHERE ${leadOfKeys("c", "pr.list_key", "pr.row_key")} AND GREATEST(c.last_at, d.last_at) >= p.at) AS mc
      FROM mc_grp_push_rows pr JOIN mc_grp_push p ON p.id = pr.push_id
        LEFT JOIN mochica_bales_lists l ON l.list_key = pr.list_key
        LEFT JOIN mochica_bales_rows r ON r.list_key = pr.list_key AND r.row_key = pr.row_key AND r.run_at = l.run_at
      WHERE pr.push_id = ANY($1::int[])`, [live.map((p) => p.id)])).rows;
    for (const x of rs) {
      const lc = x.lc ? Date.parse(x.lc) : NaN, called = x.mc || (Number.isFinite(lc) && lc >= new Date(x.at).getTime());
      const m = per.get(x.push_id) || new Map(); per.set(x.push_id, m);
      const o = m.get(x.member) || { member: x.member, n: 0, left: 0, called: 0, owned: 0 }; m.set(x.member, o);
      o.n++; if (x.owned) o.owned++; if (called) o.called++; else if (x.cc) o.left++;
    }
    const done = live.filter((p) => ![...(per.get(p.id) || new Map()).values()].some((o) => o.left > 0)).map((p) => p.id);
    if (done.length) {
      await pool.query(`UPDATE mc_grp_push SET stop_at = now(), stop_by = 'かけ終わり' WHERE id = ANY($1::int[]) AND stop_at IS NULL`, [done]);
      for (const p of live) if (done.includes(p.id)) { p.stop_at = new Date(); p.stop_by = "かけ終わり"; }
    }
  }
  const v = ps.map((p) => { const m = [...(per.get(p.id) || new Map()).values()].sort((a, b) => b.n - a.n);
    return { ...p, per: m, left: m.reduce((a, o) => a + o.left, 0), called: m.reduce((a, o) => a + o.called, 0) }; });
  _grpPushMemo = { at: Date.now(), v };
  return v;
}
export const mcGrpPushReset = () => { _grpPushMemo = null; };
// 担当のいる過去失注リストを、kinbot の中で未割り振りに移す（2026-11-23 田中さん「各メンバーの過去失注リストは全部、未割り振りの過去失注リストに」）
//   Bales の所有者は変えない。元の担当は assign_prev に控え、undo で戻せる。dry＝件数だけ（担当ごと）
export async function mcBalesUnassignPastlost(listKey, col, { dry = false, undo = false } = {}) {
  if (!pool || !col) return { n: 0 }; await ensureMcBales();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return { n: 0 };
  if (undo) {
    const r = await pool.query(`UPDATE mochica_bales_rows SET assign_email = NULLIF(assign_prev->>'e',''), assign_name = NULLIF(assign_prev->>'n',''), assign_prev = NULL
      WHERE list_key=$1 AND assign_name = '${BALES_NONE}' AND assign_prev IS NOT NULL`, [listKey]);
    await mcTodayReset(listKey);
    return { n: r.rowCount, undo: true };
  }
  const own = colX(col, "$3");
  const where = `list_key=$1 AND run_at=$2 AND dup_of IS NULL AND NOT ${BALES_HID} AND ${BALES_STG.pastlost} AND COALESCE(${own},'') <> ''`;
  const by = (await pool.query(`SELECT ${own} AS v, count(*)::int AS n FROM mochica_bales_rows WHERE ${where} GROUP BY 1 ORDER BY 2 DESC`, [listKey, l.run_at, String(col).slice(0, 80)])).rows;
  const n = by.reduce((t, x) => t + x.n, 0);
  if (dry) return { n, by, dry: true };
  const r = await pool.query(`UPDATE mochica_bales_rows SET assign_prev = COALESCE(assign_prev, jsonb_build_object('e', COALESCE(assign_email,''), 'n', COALESCE(assign_name,''), 'at', now())),
      assign_email = NULL, assign_name = '${BALES_NONE}' WHERE ${where}`, [listKey, l.run_at, String(col).slice(0, 80)]);
  await mcTodayReset(listKey);
  return { n: r.rowCount, by };
}
// 担当が変わったら、今日かけるリストを作り直す（保存してある今日の分は担当が変わる前の中身のため。作り直せるのでこれは消してよい）
async function mcTodayReset(listKey) { await ensureMcToday(); await pool.query(`DELETE FROM mochica_bales_today WHERE list_key=$1 AND day=$2`, [listKey, jstDay()]).catch(() => {}); }
// アプローチ禁止の印を付け直す（keys＝当たった行の印）。いったん全部外してから付ける
export async function mcBalesNgSet(listKey, keys = []) {
  if (!pool) return 0; await ensureMcBales();
  await pool.query(`UPDATE mochica_bales_rows SET ng=NULL WHERE list_key=$1 AND ng IS NOT NULL`, [listKey]);
  //   リスト管理の「リードを作る」で、人がシートの禁止を確かめて OK にした行（data.banOk.sheet）には付けない（2026-12-08 福井さん。server/mcleadnew.js）
  if (keys.length) await pool.query(`UPDATE mochica_bales_rows SET ng=true WHERE list_key=$1 AND row_key = ANY($2::text[]) AND (data->'banOk'->>'sheet') IS DISTINCT FROM 'true'`, [listKey, keys]);
  return keys.length;
}
// 重複のまとめを付ける・外す。groups＝[{ keep, note, n, merge:[印…] }]。毎回いったん全部外してから付け直す（取り込み直すたびに作り直す印で、手入力ではない）
export async function mcBalesDupSet(listKey, groups = []) {
  if (!pool) return 0; await ensureMcBales();
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`UPDATE mochica_bales_rows SET dup_of=NULL, dup_note=NULL, dup_n=NULL WHERE list_key=$1 AND (dup_of IS NOT NULL OR dup_note IS NOT NULL OR dup_n IS NOT NULL)`, [listKey]);
    if (groups.length) {
      await c.query(`UPDATE mochica_bales_rows r SET dup_note=x.note, dup_n=x.n FROM jsonb_to_recordset($2::jsonb) AS x(k text, note text, n int) WHERE r.list_key=$1 AND r.row_key=x.k`, [listKey, JSON.stringify(groups.map((g) => ({ k: g.keep, note: g.note, n: g.n })))]);
      await c.query(`UPDATE mochica_bales_rows r SET dup_of=x.o FROM jsonb_to_recordset($2::jsonb) AS x(k text, o text) WHERE r.list_key=$1 AND r.row_key=x.k`, [listKey, JSON.stringify(groups.flatMap((g) => g.merge.map((k) => ({ k, o: g.keep }))))]);
    }
    await c.query("COMMIT");
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
  return groups.reduce((t, g) => t + g.merge.length, 0);
}
// 重複のまとめの下見用：重複を見分けて、残す1件を選ぶのに要る項目だけを全行ぶん（2026-11-23 田中さん「重複が多すぎる」）
export async function mcBalesDupRows(listKey) {
  if (!pool) return []; await ensureMcBales();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return [];
  return (await pool.query(`SELECT row_key AS k, data->>'companyName' AS co, data->>'companyTel1' AS tel, data->>'targetName' AS tn, data->>'callResult' AS cr, data->>'lastCalledAt' AS called,
      data->>'lastCalledComment' AS cc, data->>'lastActivityComment' AS ac, data->>'lastActivityAt' AS act, data->>'createdAt' AS created, data->>'lastLeadStageName' AS stage, data->>'operatorName' AS op
    FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2`, [listKey, l.run_at])).rows;
}
export async function mcBalesRowsForSf(listKey) {
  if (!pool) return []; await ensureMcBales();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return [];
  // 一覧の項目に無くても、元の形や詳しい中身のどこかに SalesforceID（00Q…）があれば拾う
  return (await pool.query(`SELECT row_key, data, (regexp_match(COALESCE(raw::text,'') || COALESCE(detail::text,''), '"(00Q[0-9A-Za-z]{15}|00Q[0-9A-Za-z]{12})"'))[1] AS sfid
    FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2 ORDER BY seq`, [listKey, l.run_at])).rows;
}
export async function mcBalesSetSf(listKey, items) {
  if (!pool || !items.length) return 0; await ensureMcBales();
  const r = await pool.query(`UPDATE mochica_bales_rows r SET sf=x.d, sf_at=now() FROM jsonb_to_recordset($2::jsonb) AS x(k text, d jsonb) WHERE r.list_key=$1 AND r.row_key=x.k`, [listKey, JSON.stringify(items)]);
  return r.rowCount;
}
export async function mcBalesSfInfo(listKey, info) {
  if (!pool) return; await ensureMcBales();
  await pool.query(`UPDATE mochica_bales_lists SET sf_info=$2 WHERE list_key=$1`, [listKey, JSON.stringify(info)]);
}

// Bales に書き込む：まだ書いていない、SF と結びついたリード（id と SF のリード）を渡す／書いた印を付ける
export async function mcBalesWriteTodo(listKey, limit = 40, only = "") {
  if (!pool) return { items: [], left: 0 }; await ensureMcBales();
  const l = (await pool.query(`SELECT run_at FROM mochica_bales_lists WHERE list_key=$1`, [listKey])).rows[0]; if (!l) return { items: [], left: 0, none: true };
  const p = [listKey, l.run_at]; let w = `list_key=$1 AND run_at=$2 AND sf IS NOT NULL AND sf ? 'lead'`;
  // 拡張機能に渡す id は Bales のリード番号（callTargetId）。行の印（row_key）が中身のハッシュの行もあるので、そちらでは書けない（2026-11-16
  //   田中さん「入力できていない気がする」：/call_targets/<ハッシュ>/custom_field_value に書こうとして失敗、1件だけはリード番号で探して見つからなかった）
  const BID = `COALESCE(NULLIF(data->>'callTargetId',''), NULLIF(data->>'call_target_id',''), NULLIF(data->>'id',''), row_key)`;
  if (only) { p.push(String(only)); w += ` AND (row_key=$${p.length} OR ${BID}=$${p.length})`; } else w += ` AND w_at IS NULL`;
  p.push(Math.min(Number(limit) || 40, 200));
  const items = (await pool.query(`SELECT ${BID} AS bid, sf->'lead' AS lead FROM mochica_bales_rows WHERE ${w} ORDER BY seq LIMIT $${p.length}`, p)).rows.map((r) => ({ id: r.bid, lead: r.lead }));
  const c = (await pool.query(`SELECT count(*) FILTER (WHERE w_at IS NULL)::int AS left, count(*)::int AS all FROM mochica_bales_rows WHERE list_key=$1 AND run_at=$2 AND sf IS NOT NULL AND sf ? 'lead'`, [listKey, l.run_at])).rows[0];
  return { items, left: c.left, all: c.all };
}
export async function mcSequenceOptedOut(email) {
  await ensureMailmaga();
  const { rowCount } = await pool.query("SELECT 1 FROM mail_optout WHERE email=lower(trim($1))", [email]);
  return rowCount > 0;
}

export async function mcBalesWritten(listKey, items) {
  if (!pool || !items.length) return 0; await ensureMcBales();
  // 拡張機能はリード番号（callTargetId）で返してくるので、行の印でもリード番号でも当てる
  const r = await pool.query(`UPDATE mochica_bales_rows r SET w_at=now(), w_err=NULLIF(x.e,'') FROM jsonb_to_recordset($2::jsonb) AS x(k text, e text) WHERE r.list_key=$1 AND (r.row_key=x.k OR COALESCE(NULLIF(r.data->>'callTargetId',''), NULLIF(r.data->>'call_target_id',''), NULLIF(r.data->>'id',''))=x.k)`, [listKey, JSON.stringify(items)]);
  return r.rowCount;
}

// ===== Bales の見張り（平日10〜19時に拡張機能が新しい分を読む。架電の記録など）（2026-11-15 田中さん「その日にどこに架電したか・結果を分析したい」）=====
let _mcFeedInit = false;
async function ensureMcFeed() {
  if (!pool || _mcFeedInit) return; _mcFeedInit = true;
  await pool.query(`CREATE TABLE IF NOT EXISTS mochica_bales_feeds (feed TEXT PRIMARY KEY, name TEXT, src TEXT, view JSONB, last_sync TIMESTAMPTZ, last_new INT, total INT DEFAULT 0, by_user TEXT)`).catch(() => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS mochica_bales_feed_rows (feed TEXT, row_key TEXT, data JSONB, first_at TIMESTAMPTZ DEFAULT now(), seen_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (feed, row_key))`).catch(() => {});
}
export async function mcFeedUpsert(feed, { name, src, view, by }, rows) {
  if (!pool) return { n: 0, nw: 0 }; await ensureMcFeed();
  await pool.query(`INSERT INTO mochica_bales_feeds (feed, name, src, view, by_user) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (feed) DO UPDATE SET name=COALESCE(EXCLUDED.name, mochica_bales_feeds.name), src=COALESCE(EXCLUDED.src, mochica_bales_feeds.src), view=COALESCE(EXCLUDED.view, mochica_bales_feeds.view)`, [feed, name || null, src || null, view ? JSON.stringify(view) : null, by || null]);
  let nw = 0;
  if (rows.length) {
    const r = await pool.query(`INSERT INTO mochica_bales_feed_rows (feed, row_key, data) SELECT $1, x.k, x.d FROM jsonb_to_recordset($2::jsonb) AS x(k text, d jsonb)
      ON CONFLICT (feed, row_key) DO UPDATE SET data=EXCLUDED.data, seen_at=now() RETURNING (xmax = 0) AS ins`, [feed, JSON.stringify(rows)]);
    nw = r.rows.filter((x) => x.ins).length;
  }
  return { n: rows.length, nw };
}
export async function mcFeedSynced(feed, nw) {
  if (!pool) return; await ensureMcFeed();
  await pool.query(`UPDATE mochica_bales_feeds SET last_sync=now(), last_new=$2, total=(SELECT count(*) FROM mochica_bales_feed_rows WHERE feed=$1) WHERE feed=$1`, [feed, nw]);
}
export async function mcFeedList() {
  if (!pool) return []; await ensureMcFeed();
  return (await pool.query(`SELECT feed, name, src, view, last_sync, last_new, total FROM mochica_bales_feeds ORDER BY name`)).rows;
}
export async function mcFeedRange(feed, key, from, to) {
  if (!pool) return []; await ensureMcFeed();
  return (await pool.query(`SELECT data, first_at FROM mochica_bales_feed_rows WHERE feed=$1 AND ((data->>$2) BETWEEN $3 AND $4 OR ($2 = '' AND first_at BETWEEN $3::timestamptz AND $4::timestamptz)) LIMIT 20000`, [feed, key || "", from, to])).rows;
}
// 見張りで届いた新しい架電を、取り込んだリストの同じリードに写す（2026-11-25 福井さん「BALES架電履歴の更新を追跡してリストの優先度に反映」）
//   リストは丸ごと取り込んだ時点の中身のままなので、そのあと BALES でかけた結果が今日かけるリスト・MOCHICALL の順番に出てこなかった。
//   写すのは架電で変わる項目だけ（mcbalessync.js の pickCallFields）。BALES の日時は「…+09:00」の同じ形なので文字のまま比べる（日時に直すと、形の違う値が1つで全部止まるため）
export async function mcFeedApply(rows = []) {
  if (!pool || !rows.length) return { in: 0, n: 0 }; await ensureMcBales();
  const { pickCallFields } = await import("./mcbalessync.js");   // MOCHICA の決まりは mcbalessync.js に1つだけ置く（読み込みはここだけで使うので、ここで）
  const by = new Map();
  for (const { d } of rows) {
    const id = String((d && (d.callTargetId || d.call_target_id)) || "").slice(0, 120), t = String((d && (d.lastCalledAt || d.last_called_at)) || "");
    if (!id || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) continue;
    const prev = by.get(id); if (prev && prev.t >= t) continue;
    const f = pickCallFields({ ...d, lastCalledAt: t }); by.set(id, { id, t, s: f.set, nx: f.hasNext });
  }
  if (!by.size) return { in: rows.length, n: 0 };
  const r = await pool.query(`UPDATE mochica_bales_rows r
      SET data = (CASE WHEN x.nx THEN COALESCE((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(r.data) e WHERE e.key !~ '^nextActions\\.'), '{}'::jsonb) ELSE r.data END) || x.s
    FROM mochica_bales_lists l, jsonb_to_recordset($1::jsonb) AS x(id text, t text, s jsonb, nx boolean)
    WHERE l.list_key = r.list_key AND l.run_at = r.run_at AND (r.row_key = x.id OR r.data->>'callTargetId' = x.id)
      AND COALESCE(r.data->>'lastCalledAt', '') < x.t`, [JSON.stringify([...by.values()])]);
  return { in: by.size, n: r.rowCount };
}
export async function mcFeedDelete(feed) {
  if (!pool) return; await ensureMcFeed();
  await pool.query(`DELETE FROM mochica_bales_feed_rows WHERE feed=$1`, [feed]); await pool.query(`DELETE FROM mochica_bales_feeds WHERE feed=$1`, [feed]);
}

// まとめて読むときの残り（文字起こし・議事録がまだで、2回まで試していない会議）
export async function mcMiitelTodoCount(days = 60) {
  if (!pool) return 0; await ensureMcMiitel();
  return Number((await pool.query(`SELECT count(*) FROM mochica_miitel_events WHERE COALESCE(transcript_len,0)=0 AND NOT (payload ? 'mt_phrases') AND COALESCE((payload->>'mt_tr_try')::int, 0) < 2
    AND COALESCE(started_at, received_at) > now() - make_interval(days => $1) AND COALESCE(title,'') <> ''`, [Math.max(1, Math.min(3650, Number(days) || 60))])).rows[0].count);
}

// ===== アプローチ禁止企業（2026-11-16）=====
// 「この会社にはかけてはいけない」を、どの取り込み・どの画面・どの記録からでも必ず止めるための名簿。
//   ・source='sf'     … Salesforce のリード／取引先の「アプローチ禁止の種類（Ban_Type__c）」が入っているもの（定期で入れ替え）
//   ・source='manual' … kinbot の設定画面から人が登録したもの（SF の入れ替えでは消えない）
// 突き合わせは「リードID」「電話番号（末尾10けた）」「会社名（株式会社などを外した形）」のどれか1つでも一致したら禁止。
//   取りこぼしより、かけてしまうほうが重いので、一致しやすい側に倒している。
let _banReady = false;
async function ensureApproachBans() {
  if (_banReady || !pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS approach_bans (
    id SERIAL PRIMARY KEY, company TEXT, phone TEXT, lead_id TEXT, reason TEXT,
    source TEXT NOT NULL DEFAULT 'manual', sf_id TEXT, created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query(`CREATE INDEX IF NOT EXISTS ix_approach_bans_source ON approach_bans(source)`);
  _banReady = true;
}
// 会社名だけで止めると「不明」「個人」のような埋め草で大量に止まってしまうので、それは鍵にしない
const BAN_JUNK_CO = new Set(["不明", "なし", "無し", "個人", "test", "テスト", "-", "ー", "未設定", "担当者"]);
// 名簿と架電先で書き方がずれても一致させるための、ゆるい会社名（法人格・記号・「様」・空白をすべて外す）
//   例：「（株）ABC・ホールディングス 様」と「ABCホールディングス株式会社」を同じにする（2026-11-20 取りこぼしゼロのため）
function banLooseCo(company) {
  return String(company || "").normalize("NFKC").toLowerCase()
    .replace(/株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|社会福祉法人|医療法人(社団|財団)?|学校法人|特定非営利活動法人|npo法人|\(株\)|\(有\)|\(同\)|\(社\)|\(医\)|㈱|㈲/g, "")
    .replace(/[\s・,.、。'"「」『』()（）［］\[\]\-ー‐－―~〜&＆]/g, "")
    .replace(/様$/u, "");
}
function banKeys(leadId, phone, company) {
  const co = String(company || "").normalize("NFKC");
  const keys = callDedupeKeys(leadId, phone, co);
  const loose = banLooseCo(co);
  if (loose) keys.push("cl:" + loose);
  return keys.filter((k) => {
    if (!k.startsWith("co:") && !k.startsWith("cl:")) return true;
    const v = k.slice(3);
    return v.length >= 2 && !BAN_JUNK_CO.has(v);
  });
}
// 毎回 DB を読むと重いので名簿を手元に持つ（変更したら作り直す。ほかのサーバーで変わった分も1分で読み直す）
let _banCache = { at: 0, map: new Map(), count: 0 };
export async function loadApproachBans(force = false) {
  if (!pool) return _banCache;
  if (!force && _banCache.at && Date.now() - _banCache.at < 60000) return _banCache;
  await ensureApproachBans();
  const { rows } = await pool.query(`SELECT id, company, phone, lead_id, reason, source FROM approach_bans`);
  const map = new Map();
  for (const r of rows) {
    const hit = { id: r.id, company: r.company || "", reason: r.reason || "", source: r.source };
    for (const k of banKeys(r.lead_id, r.phone, r.company)) if (!map.has(k)) map.set(k, hit);
  }
  _banCache = { at: Date.now(), map, count: rows.length };
  return _banCache;
}
// 手元の名簿で判定する。呼ぶ前に必ず loadApproachBans を待つこと（approachBanHit / dropApproachBanned は自分で待つ）
export function approachBanHitSync(x = {}) {
  for (const k of banKeys(x.leadId || x.lead_id, x.phone, x.company)) {
    const h = _banCache.map.get(k);
    if (h) return { ...h, by: k.split(":")[0] };
  }
  return null;
}
export async function approachBanHit(x = {}) { await loadApproachBans(); return approachBanHitSync(x); }
// 1つのリードが持つ電話番号すべて（代表・追加の番号・担当者の番号）で確かめる。
//   代表番号だけ見ると、禁止の会社の別の番号から入ったリードを取りこぼすため（2026-11-20）
export function approachBanHitLeadSync(lead = {}, extraPhones = []) {
  const I = (lead && lead.info) || {};
  const phones = [lead.phone, ...(I.phones || []).map((p) => p && p.number), ...(I.contacts || []).map((p) => p && p.phone), ...extraPhones].filter(Boolean);
  const leadId = lead.sf_lead_id || lead.leadId || lead.lead_id;
  for (const ph of phones.length ? phones : [""]) {
    const h = approachBanHitSync({ company: lead.company, phone: ph, leadId });
    if (h) return h;
  }
  return null;
}
// 名簿が読めないときは throw する（呼ぶ側は「禁止かもしれない」として止める。読めないまま通すと禁止の会社にかけてしまう）
export async function approachBanHitLead(lead = {}, extraPhones = []) { await loadApproachBans(); return approachBanHitLeadSync(lead, extraPhones); }
// 一覧などの行の配列から、禁止の会社を取り除く
export async function dropApproachBanned(rows) {
  if (!Array.isArray(rows) || !rows.length) return rows;
  await loadApproachBans();
  if (!_banCache.map.size) return rows;
  return rows.filter((r) => !r || typeof r !== "object" || !approachBanHitSync(r));
}
export async function listApproachBans({ q = "", source = "", limit = 500 } = {}) {
  if (!pool) return { items: [], total: 0, counts: {} };
  await ensureApproachBans();
  const p = []; const w = [];
  if (source) { p.push(source); w.push(`source = $${p.length}`); }
  const nq = String(q || "").trim();
  if (nq) { p.push(`%${nq}%`); w.push(`(company ILIKE $${p.length} OR phone ILIKE $${p.length} OR reason ILIKE $${p.length})`); }
  const where = w.length ? `WHERE ${w.join(" AND ")}` : "";
  const total = Number((await pool.query(`SELECT count(*) FROM approach_bans ${where}`, p)).rows[0].count);
  p.push(Math.max(1, Math.min(5000, Number(limit) || 500)));
  const { rows } = await pool.query(`SELECT * FROM approach_bans ${where} ORDER BY (source = 'manual') DESC, created_at DESC, id DESC LIMIT $${p.length}`, p);
  const counts = (await pool.query(`SELECT source, count(*)::int AS n FROM approach_bans GROUP BY source`)).rows;
  return { items: rows, total, counts: Object.fromEntries(counts.map((r) => [r.source, r.n])) };
}
// 人が登録する（会社名か電話番号のどちらかは必須。鍵がすべて登録済みなら足さない）
export async function addApproachBans(items = [], by = "") {
  if (!pool) return { added: 0, skipped: 0 };
  await loadApproachBans(true);
  let added = 0, skipped = 0;
  for (const x of items) {
    const company = String((x && x.company) || "").trim().slice(0, 200), phone = String((x && x.phone) || "").trim().slice(0, 40);
    const reason = String((x && x.reason) || "").trim().slice(0, 200);
    const keys = banKeys("", phone, company);
    if (!keys.length || keys.every((k) => _banCache.map.has(k))) { skipped++; continue; }
    await pool.query(`INSERT INTO approach_bans (company, phone, reason, source, created_by) VALUES ($1,$2,$3,'manual',$4)`,
      [company, phone, reason || "手動登録", String(by || "").toLowerCase()]);
    added++;
    for (const k of keys) if (!_banCache.map.has(k)) _banCache.map.set(k, { company, reason, source: "manual" });
  }
  await loadApproachBans(true);
  return { added, skipped };
}
// 外せるのは人が登録したものだけ（SF 由来は SF 側で外さないと次の入れ替えで戻るため）
export async function removeApproachBan(id) {
  if (!pool) return 0;
  await ensureApproachBans();
  const n = (await pool.query(`DELETE FROM approach_bans WHERE id = $1 AND source = 'manual'`, [id])).rowCount;
  await loadApproachBans(true);
  return n;
}
// SF 由来の名簿をまるごと入れ替える。0件のときは入れ替えない（SF が読めなかっただけで名簿が空になり、かけてしまうのを防ぐ）
export async function replaceSfApproachBans(rows = []) {
  if (!pool || !rows.length) return { replaced: false, count: 0 };
  await ensureApproachBans();
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`DELETE FROM approach_bans WHERE source = 'sf'`);
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500); const vals = []; const p = [];
      for (const r of chunk) {
        p.push(String(r.company || "").slice(0, 200), String(r.phone || "").slice(0, 40), String(r.leadId || ""), String(r.reason || "").slice(0, 200), String(r.sfId || ""));
        const b = p.length - 4;
        vals.push(`($${b},$${b + 1},$${b + 2},$${b + 3},'sf',$${b + 4})`);
      }
      await c.query(`INSERT INTO approach_bans (company, phone, lead_id, reason, source, sf_id) VALUES ${vals.join(",")}`, p);
    }
    await c.query("COMMIT");
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; }
  finally { c.release(); }
  await loadApproachBans(true);
  return { replaced: true, count: rows.length };
}
// すでにリストに入っている架電先にも印（excluded）を付ける。名簿から外れたものは印を外す。
//   画面・記録は名簿で直接止めているので、これは管理画面などで「禁止で外れている」と分かるようにするため。
export async function applyApproachBansToTargets() {
  if (!pool) return { marked: 0, cleared: 0 };
  await loadApproachBans(true);
  const { rows } = await pool.query(`SELECT id, lead_id, phone, company, excluded, excluded_reason FROM call_targets`);
  const mark = [], clear = [];
  for (const r of rows) {
    const h = approachBanHitSync(r);
    const was = !!r.excluded && String(r.excluded_reason || "").startsWith("アプローチ禁止");
    if (h && !was) mark.push([r.id, `アプローチ禁止：${h.reason || h.company || ""}`.slice(0, 200)]);
    else if (!h && was) clear.push(r.id);
  }
  for (const [id, why] of mark) await pool.query(`UPDATE call_targets SET excluded = true, excluded_reason = $2 WHERE id = $1`, [id, why]);
  if (clear.length) await pool.query(`UPDATE call_targets SET excluded = false, excluded_reason = NULL WHERE id = ANY($1::int[])`, [clear]);
  return { marked: mark.length, cleared: clear.length };
}

// 取り込みで「担当者（相手の人）」に、リード所有者（こちらの人）が入ってしまった行を直す（2026-11-16 田中さん「リード所有者と採用担当者名が逆になっている」）
//   条件：元の列に「担当者名」（または「採用担当者名」）があり、いまの担当者と違う。かつ、いまの担当者が
//   リード所有者（owner_name・元の列の「所有者」など）と同じ、または「管理者」の名前のとき。前の値は元の列「リード所有者（取り込み時）」に残す
export async function fixPersonOwnerSwap(listId = null) {
  if (!pool) return 0;
  const r = await pool.query(`
    WITH c AS (
      SELECT t.id, t.person, COALESCE(NULLIF(t.extra->>'担当者名',''), NULLIF(t.extra->>'採用担当者名','')) AS want
        FROM call_targets t
       WHERE t.extra IS NOT NULL AND ($1::int IS NULL OR t.list_id = $1)
         AND COALESCE(NULLIF(t.extra->>'担当者名',''), NULLIF(t.extra->>'採用担当者名','')) IS NOT NULL
         AND COALESCE(t.person,'') <> COALESCE(NULLIF(t.extra->>'担当者名',''), NULLIF(t.extra->>'採用担当者名',''))
         AND COALESCE(t.person,'') <> ''
         AND ( t.person = t.owner_name OR t.person LIKE '%管理者%'
               OR EXISTS (SELECT 1 FROM jsonb_each_text(t.extra) e WHERE e.value = t.person AND e.key ~* '所有者|owner|^担当者$|^担当$') )
    )
    UPDATE call_targets t SET person = c.want, person_kana = NULL,
           extra = t.extra || jsonb_build_object('リード所有者（取り込み時）', c.person)
      FROM c WHERE t.id = c.id`, [listId]);
  return r.rowCount;
}

// 担当者（相手の人）に、こちらの社員の名前が入ってしまった行を直すための読み書き（2026-11-26 田中さん「担当者が俺とか植野さんとか中村圭佑さんになっている」）
//   直す前の名前は元の列「担当者（直す前）」に残す（消さない）
export async function personFixCandidates(listId = null) {
  if (!pool) return [];
  const r = await pool.query(`SELECT id, lead_id, person FROM call_targets WHERE COALESCE(btrim(person),'') <> '' AND ($1::int IS NULL OR list_id = $1)`, [listId]);
  return r.rows;
}
export async function setTargetPersonFixed(id, person, old) {
  if (!pool) return;
  await pool.query(`UPDATE call_targets SET person = $2, person_kana = NULL, extra = COALESCE(extra, '{}'::jsonb) || jsonb_build_object('担当者（直す前）', $3::text) WHERE id = $1`, [id, person || null, String(old || "")]);
}

// ===== kinXs：会社からの要望・問い合わせ（2026-11-17 久野さん「議事録からまとまって入る欄・解決したら消せるチェック・まとめた表」）=====
//   kinxs_voices：1件＝1つの要望か問い合わせ。議事録（source_bot）から AI が拾ったものと、手で足したもの（manual）
//   kinxs_voice_scans：読んだ議事録の印（同じ議事録を何度も読んで同じ要望を増やさないため）
let _kxVoiceP = null;
function ensureKxVoices() {
  if (!pool) return Promise.resolve();
  if (!_kxVoiceP) _kxVoiceP = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_voices (id SERIAL PRIMARY KEY, account_id TEXT, kind TEXT, title TEXT, detail TEXT, quote TEXT, priority TEXT, status TEXT DEFAULT '未解決',
      source_bot TEXT, source_title TEXT, source_at TIMESTAMPTZ, manual BOOLEAN DEFAULT false, created_by TEXT, resolved_by TEXT, resolved_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT now(), dedupe_key TEXT UNIQUE)`).catch(() => {});
    await pool.query(`CREATE INDEX IF NOT EXISTS kinxs_voices_acc ON kinxs_voices (account_id)`).catch(() => {});
    // 中身の分類（AI面接官・管理画面 など）。似た要望をまとめて見るため（2026-11-17 田中さん）
    await pool.query(`ALTER TABLE kinxs_voices ADD COLUMN IF NOT EXISTS category TEXT`).catch(() => {});
    await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_voice_scans (bot_id TEXT PRIMARY KEY, account_id TEXT, n INT DEFAULT 0, at TIMESTAMPTZ DEFAULT now())`).catch(() => {});
  })();
  return _kxVoiceP;
}
export async function kxVoiceList({ accountId = "", status = "" } = {}) {
  if (!pool) return []; await ensureKxVoices();
  const p = [], w = ["1=1"];
  if (accountId) { p.push(String(accountId)); w.push(`account_id = $${p.length}`); }
  if (status) { p.push(status); w.push(`status = $${p.length}`); }
  return (await pool.query(`SELECT * FROM kinxs_voices WHERE ${w.join(" AND ")} ORDER BY (status = '未解決') DESC, CASE priority WHEN '高' THEN 0 WHEN '中' THEN 1 ELSE 2 END, COALESCE(source_at, created_at) DESC LIMIT 2000`, p)).rows;
}
export async function kxVoiceAdd(v) {
  if (!pool) return null; await ensureKxVoices();
  const { rows } = await pool.query(`INSERT INTO kinxs_voices (account_id, kind, title, detail, quote, priority, source_bot, source_title, source_at, manual, created_by, dedupe_key, category)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (dedupe_key) DO NOTHING RETURNING *`,
    [String(v.accountId), v.kind || "要望", String(v.title || "").slice(0, 120), String(v.detail || "").slice(0, 1000), String(v.quote || "").slice(0, 300), v.priority || "",
      v.sourceBot || null, v.sourceTitle || null, v.sourceAt || null, !!v.manual, v.createdBy || null, v.key || `m:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`, v.category || null]);
  return rows[0] || null;
}
export async function kxVoiceSet(id, patch = {}) {
  if (!pool) return null; await ensureKxVoices();
  const sets = [], vals = [];
  for (const k of ["status", "priority", "kind", "title", "detail", "resolved_by", "resolved_at", "category"]) if (patch[k] !== undefined) { vals.push(patch[k]); sets.push(`${k} = $${vals.length}`); }
  if (!sets.length) return null;
  vals.push(Number(id));
  return (await pool.query(`UPDATE kinxs_voices SET ${sets.join(", ")} WHERE id = $${vals.length} RETURNING *`, vals)).rows[0] || null;
}
export async function kxVoiceScanned(botIds = []) {
  if (!pool || !botIds.length) return new Set(); await ensureKxVoices();
  return new Set((await pool.query(`SELECT bot_id FROM kinxs_voice_scans WHERE bot_id = ANY($1)`, [botIds.map(String)])).rows.map((r) => r.bot_id));
}
export async function kxVoiceMarkScanned(botId, accountId, n) {
  if (!pool) return; await ensureKxVoices();
  await pool.query(`INSERT INTO kinxs_voice_scans (bot_id, account_id, n) VALUES ($1,$2,$3) ON CONFLICT (bot_id) DO UPDATE SET account_id = EXCLUDED.account_id, n = EXCLUDED.n, at = now()`, [String(botId), String(accountId), Number(n) || 0]);
}

// ===== kinXs：DOC の AI（次面談話）の候補者チャット（2026-11-18 田中さん「管理画面の質問内容を kinXs にまとめたい」）=====
//   管理画面には API が無いので、拡張機能が「回答レビュー」を開いたときに中身を読んで送ってくる。
//   1行＝1つのチャット（企業ID＋セッションの頭8文字）。同じチャットを開き直したら上書きする（増やさない）
let _kxDocAiP = null;
function ensureKxDocAi() {
  if (!pool) return Promise.resolve();
  if (!_kxDocAiP) _kxDocAiP = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS kinxs_docai_chats (company_id TEXT NOT NULL, session_key TEXT NOT NULL, session_id TEXT, profile JSONB, qa JSONB, raw TEXT,
      url TEXT, sent_by TEXT, first_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY (company_id, session_key))`).catch(() => {});
    await pool.query(`CREATE INDEX IF NOT EXISTS kinxs_docai_co ON kinxs_docai_chats (company_id)`).catch(() => {});
    //   読んだときの管理画面のメッセージ数（増えていたら読み直す。2026-12-06）
    await pool.query(`ALTER TABLE kinxs_docai_chats ADD COLUMN IF NOT EXISTS msgs INT`).catch(() => {});
  })();
  return _kxDocAiP;
}
export async function kxDocAiSave(c) {
  if (!pool) return null; await ensureKxDocAi();
  const { rows } = await pool.query(`INSERT INTO kinxs_docai_chats (company_id, session_key, session_id, profile, qa, raw, url, sent_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT (company_id, session_key) DO UPDATE SET session_id = COALESCE(EXCLUDED.session_id, kinxs_docai_chats.session_id), profile = EXCLUDED.profile, qa = EXCLUDED.qa,
      raw = EXCLUDED.raw, url = EXCLUDED.url, sent_by = EXCLUDED.sent_by, updated_at = now()
    RETURNING company_id, session_key, (xmax = 0) AS inserted`,
    [c.companyId, c.sessionKey, c.sessionId || null, JSON.stringify(c.profile || {}), JSON.stringify(c.qa || []), c.raw || "", c.url || "", c.sentBy || ""]);
  if (c.msgs > 0) await pool.query(`UPDATE kinxs_docai_chats SET msgs = $3 WHERE company_id = $1 AND session_key = $2`, [c.companyId, c.sessionKey, Number(c.msgs)]).catch(() => {});
  return rows[0] || null;
}
export async function kxDocAiList(companyId) {
  if (!pool) return []; await ensureKxDocAi();
  return (await pool.query(`SELECT company_id, session_key, session_id, profile, qa, sent_by, first_at, updated_at FROM kinxs_docai_chats WHERE company_id = $1 ORDER BY first_at DESC LIMIT 500`, [String(companyId)])).rows;
}
export async function kxDocAiCounts() {
  if (!pool) return {}; await ensureKxDocAi();
  return Object.fromEntries((await pool.query(`SELECT company_id, COUNT(*)::int n FROM kinxs_docai_chats GROUP BY company_id`)).rows.map((r) => [r.company_id, r.n]));
}
export async function kxDocAiAll() {
  if (!pool) return []; await ensureKxDocAi();
  return (await pool.query(`SELECT company_id, session_key, qa, first_at, updated_at FROM kinxs_docai_chats ORDER BY first_at DESC LIMIT 5000`)).rows;
}
// コネクタで候補者の質問を読むとき用：プロフィール（区分・アンケートの答え）も付けて全部（2026-11-20）
export async function kxDocAiAllFull() {
  if (!pool) return [];
  return (await pool.query(`SELECT company_id, session_key, profile, qa, first_at, updated_at FROM kinxs_docai_chats ORDER BY first_at DESC LIMIT 10000`)).rows;
}
export async function kxDocAiKeys() {
  if (!pool) return new Map(); await ensureKxDocAi();
  const m = new Map(); for (const r of (await pool.query(`SELECT company_id, session_key FROM kinxs_docai_chats WHERE jsonb_array_length(COALESCE(qa, '[]'::jsonb)) > 0`)).rows) { if (!m.has(r.company_id)) m.set(r.company_id, []); m.get(r.company_id).push(r.session_key); }
  return m;
}
export async function kxDocAiRaw(companyId, key) {
  if (!pool) return null; await ensureKxDocAi();
  return (await pool.query(`SELECT company_id, session_key, profile, qa, raw, updated_at FROM kinxs_docai_chats WHERE company_id = $1 AND ($2 = '' OR session_key = $2) ORDER BY updated_at DESC LIMIT 1`, [String(companyId), String(key || "")])).rows[0] || null;
}
export async function kxDocAiNoQa() {
  if (!pool) return []; await ensureKxDocAi();
  return (await pool.query(`SELECT company_id, session_key, raw FROM kinxs_docai_chats WHERE jsonb_array_length(COALESCE(qa, '[]'::jsonb)) = 0 AND raw LIKE '%質問%' LIMIT 2000`)).rows;
}
export async function kxDocAiSetQa(companyId, key, qa) {
  if (!pool) return; await ensureKxDocAi();
  await pool.query(`UPDATE kinxs_docai_chats SET qa = $3 WHERE company_id = $1 AND session_key = $2`, [companyId, key, JSON.stringify(qa || [])]);
}
export async function kxDocAiLast() {
  if (!pool) return new Map(); await ensureKxDocAi();
  return new Map((await pool.query(`SELECT company_id, MAX(updated_at) AS last FROM kinxs_docai_chats GROUP BY company_id`)).rows.map((r) => [r.company_id, r.last]));
}
// 同じチャット（セッションIDは会社をまたいで重ならない）が2つの会社に入っていたら、あとから入った方を消す。
//   拡張機能が、右の画面が前の会社のまま次の会社として保存してしまった分（2026-11-18）。先に入った方は残す
export async function kxDocAiDedupe() {
  if (!pool) return 0; await ensureKxDocAi();
  const r = await pool.query(`DELETE FROM kinxs_docai_chats a USING kinxs_docai_chats b WHERE a.session_key = b.session_key AND a.company_id <> b.company_id AND (a.first_at > b.first_at OR (a.first_at = b.first_at AND a.company_id > b.company_id))`);
  return r.rowCount;
}
export async function kxDocAiOther(companyId, key) {
  if (!pool) return null; await ensureKxDocAi();
  return (await pool.query(`SELECT company_id FROM kinxs_docai_chats WHERE session_key = $1 AND company_id <> $2 LIMIT 1`, [key, companyId])).rows[0]?.company_id || null;
}
// 1回だけの直し（2026-11-18）：拡張機能が、右の画面がネオキャリアのまま「明豊建設」として保存した29件を、ネオキャリアに付け直す。
//   セッションIDがネオキャリアの一覧（ad935ca2・ef1b6ec3…）と同じだったので、ネオキャリアのチャットと分かっている。消さずに付け直すだけ
export async function kxDocAiFixMeihou() {
  if (!pool) return 0; await ensureKxDocAi();
  const r = await pool.query(`UPDATE kinxs_docai_chats SET company_id = 'neocareer' WHERE company_id = 'meihou_construction'
    AND first_at >= '2026-11-18T07:20:00Z' AND first_at < '2026-11-18T07:40:00Z'
    AND NOT EXISTS (SELECT 1 FROM kinxs_docai_chats x WHERE x.company_id = 'neocareer' AND x.session_key = kinxs_docai_chats.session_key)`);
  return r.rowCount;
}

// ===== AI（Gemini）の使用量を、機能ごと・日ごとに貯める（2026-11-18 田中さん「機能ごとの使用量数えて欲しい」）=====
let _aiUseP = null;
function ensureAiUsage() {
  if (!pool) return Promise.resolve();
  if (!_aiUseP) _aiUseP = pool.query(`CREATE TABLE IF NOT EXISTS ai_usage (day DATE NOT NULL, feature TEXT NOT NULL, via TEXT NOT NULL DEFAULT '', model TEXT NOT NULL,
    calls INT DEFAULT 0, in_text BIGINT DEFAULT 0, in_audio BIGINT DEFAULT 0, in_other BIGINT DEFAULT 0, out_tokens BIGINT DEFAULT 0, thoughts BIGINT DEFAULT 0, search INT DEFAULT 0, errors INT DEFAULT 0,
    PRIMARY KEY (day, feature, via, model))`).catch(() => {});
  return _aiUseP;
}
export async function aiUsageAdd(rows = []) {
  if (!pool || !rows.length) return 0; await ensureAiUsage();
  for (const r of rows) {
    await pool.query(`INSERT INTO ai_usage (day, feature, via, model, calls, in_text, in_audio, in_other, out_tokens, thoughts, search, errors) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      ON CONFLICT (day, feature, via, model) DO UPDATE SET calls = ai_usage.calls + EXCLUDED.calls, in_text = ai_usage.in_text + EXCLUDED.in_text, in_audio = ai_usage.in_audio + EXCLUDED.in_audio,
      in_other = ai_usage.in_other + EXCLUDED.in_other, out_tokens = ai_usage.out_tokens + EXCLUDED.out_tokens, thoughts = ai_usage.thoughts + EXCLUDED.thoughts, search = ai_usage.search + EXCLUDED.search, errors = ai_usage.errors + EXCLUDED.errors`,
      [r.day, String(r.feature).slice(0, 80), String(r.via || "").slice(0, 80), String(r.model).slice(0, 60), r.calls, r.inText, r.inAudio, r.inOther, r.out, r.thoughts, r.search, r.errors]);
  }
  return rows.length;
}
export async function aiUsageList(days = 30) {
  if (!pool) return []; await ensureAiUsage();
  return (await pool.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day, feature, via, model, calls, in_text, in_audio, in_other, out_tokens, thoughts, search, errors FROM ai_usage WHERE day >= (now() AT TIME ZONE 'Asia/Tokyo')::date - $1::int ORDER BY day DESC`, [Math.max(1, Math.min(400, Number(days) || 30))])).rows;
}
// その会社の最近のタスクの題（済み・消したものも含む）。自動タスクで、済ませたものと同じ内容をまた作らないために使う（2026-11-19）
export async function kxTaskRecentTitles(accountId, days = 60) {
  if (!pool || !accountId) return []; await kxTaskInit();
  return (await pool.query(`SELECT title, status, deleted FROM kinxs_tasks WHERE account_id = $1 AND created_at > now() - ($2::int || ' days')::interval ORDER BY created_at DESC LIMIT 200`, [String(accountId), Math.max(1, Number(days) || 60)])).rows;
}

// ===== kinbot for PS（メディアの部署の Gemini メモを企業ごとに見る別の箱）（2026-12-02 田中さん）=====
//   kinbot・kinXs・kincall のメンバーや商談には入れない。ここだけのメンバー表（ps_members）と、読んだメモ（ps_notes）を持つ。
//   メモは DOC サポートのアカウントで読む（メンバー本人の Google 連携は要らない）
let _psReady = false;
async function ensurePs() {
  if (_psReady || !pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS ps_members (email TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', active BOOLEAN NOT NULL DEFAULT true, added_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS ps_notes (file_id TEXT PRIMARY KEY, event_id TEXT, member_email TEXT, title TEXT, company TEXT, co_key TEXT, start_at TIMESTAMPTZ, url TEXT, notes TEXT, transcript TEXT, read_err TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query(`CREATE INDEX IF NOT EXISTS ps_notes_co_key ON ps_notes (co_key)`);
  //   部署（RM東・RM西・RI東・RI西）と、RM東の中のチーム（NEXT・FRONTIER・GROWTH・CORE）（2026-12-02 田中さん）
  await pool.query(`ALTER TABLE ps_members ADD COLUMN IF NOT EXISTS dept TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE ps_members ADD COLUMN IF NOT EXISTS team TEXT NOT NULL DEFAULT ''`);
  //   メモの種類（notes＝Gemini のメモ・transcript＝文字起こしのドキュメント）。同じ会議の2つを1つにまとめて見せるため（2026-12-02）
  await pool.query(`ALTER TABLE ps_notes ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT ''`);
  //   社外の人（カレンダーで招かれた neo 以外の人）と、その人がメモに出てくるか（＝実際に参加したか）（2026-12-02 田中さん「メモにネオキャリア外部の方が参加しているものをピックアップ」）
  await pool.query(`ALTER TABLE ps_notes ADD COLUMN IF NOT EXISTS ext_names TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE ps_notes ADD COLUMN IF NOT EXISTS ext_joined BOOLEAN NOT NULL DEFAULT false`);
  //   DOC の話をしている会議か（doc_hit）と、見積・送付の言葉が出たところ（quote_snip）（2026-12-02 田中さん「DOC提案履歴」）
  await pool.query(`ALTER TABLE ps_notes ADD COLUMN IF NOT EXISTS doc_hit BOOLEAN`);
  await pool.query(`ALTER TABLE ps_notes ADD COLUMN IF NOT EXISTS quote_snip TEXT NOT NULL DEFAULT ''`);
  //   どの言葉で DOC の話と見たか（前後の会話）と、何回出たか。人が見て「本当に DOC の話か」を確かめられるように（2026-12-02 田中さん「入っているか微妙な企業もある」）
  await pool.query(`ALTER TABLE ps_notes ADD COLUMN IF NOT EXISTS doc_snip TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE ps_notes ADD COLUMN IF NOT EXISTS doc_n INT NOT NULL DEFAULT 0`);
  _psReady = true;
}
//   kinbot で作った見積（2026-12-06 田中さん「スプレッドシートを動かすよりはkinbotが作っちゃう仕様に」）。中身（宛名・品目・金額など）は data に丸ごと持つ
let _psqReady = false;
async function ensurePsQuotes() {
  if (_psqReady || !pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS ps_quotes (id TEXT PRIMARY KEY, co_key TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '', total BIGINT NOT NULL DEFAULT 0, data JSONB NOT NULL DEFAULT '{}'::jsonb, created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  _psqReady = true;
}
export async function psQuoteSave({ id, coKey, company, total, data, by }) {
  if (!pool) throw new Error("データベースにつながっていません");
  await ensurePsQuotes();
  const r = await pool.query(`INSERT INTO ps_quotes (id, co_key, company, total, data, created_by) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (id) DO UPDATE SET co_key = EXCLUDED.co_key, company = EXCLUDED.company, total = EXCLUDED.total, data = EXCLUDED.data, updated_at = now() RETURNING id, created_at`, [id, coKey || "", company || "", total || 0, data || {}, by || ""]);
  return r.rows[0];
}
export async function psQuoteGet(id) { if (!pool) return null; await ensurePsQuotes(); return (await pool.query(`SELECT * FROM ps_quotes WHERE id = $1`, [id])).rows[0] || null; }
export async function psQuoteList(limit = 300) { if (!pool) return []; await ensurePsQuotes(); return (await pool.query(`SELECT id, co_key, company, total, created_by, created_at, updated_at FROM ps_quotes ORDER BY created_at DESC LIMIT $1`, [limit])).rows; }
export async function psMembersList() { if (!pool) return []; await ensurePs(); return (await pool.query(`SELECT email, name, active, dept, team, created_at FROM ps_members ORDER BY dept, team, created_at, email`)).rows; }
export async function psMembersUpsert(rows, by = "") {
  if (!pool) return 0; await ensurePs(); let n = 0;
  for (const r of rows) { await pool.query(`INSERT INTO ps_members (email, name, added_by, dept, team) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (email) DO UPDATE SET name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE ps_members.name END, dept = EXCLUDED.dept, team = EXCLUDED.team, active = true`, [String(r.email).toLowerCase(), r.name || "", by, r.dept || "", r.team || ""]); n++; }
  return n;
}
//   メンバーを外すときは消さずに「使わない」にする（読んだメモは残す）
export async function psMemberSetDept(email, dept, team) { if (!pool) return; await ensurePs(); await pool.query(`UPDATE ps_members SET dept=$2, team=$3 WHERE email=$1`, [String(email).toLowerCase(), dept || "", team || ""]); }
export async function psMemberSetActive(email, active) { if (!pool) return; await ensurePs(); await pool.query(`UPDATE ps_members SET active=$2 WHERE email=$1`, [String(email).toLowerCase(), !!active]); }
export async function psNoteIds() { if (!pool) return new Set(); await ensurePs(); return new Set((await pool.query(`SELECT file_id FROM ps_notes WHERE read_err IS NULL OR read_err = ''`)).rows.map((r) => r.file_id)); }
//   読み方を変えたときに、読んだメモを読み直すため全部消す（中身は Google のメモにあるので、次の読み取りで戻る）
export async function psNotesClearAll() { if (!pool) return; await ensurePs(); await pool.query(`DELETE FROM ps_notes`); }
export async function psNoteSave(n) {
  if (!pool) return; await ensurePs();
  await pool.query(`INSERT INTO ps_notes (file_id, event_id, member_email, title, company, co_key, start_at, url, notes, transcript, read_err, kind, ext_names, ext_joined, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,now())
    ON CONFLICT (file_id) DO UPDATE SET kind=EXCLUDED.kind, ext_names=EXCLUDED.ext_names, ext_joined=EXCLUDED.ext_joined, event_id=EXCLUDED.event_id, title=EXCLUDED.title, company=EXCLUDED.company, co_key=EXCLUDED.co_key, start_at=EXCLUDED.start_at, url=EXCLUDED.url,
      notes=CASE WHEN EXCLUDED.read_err <> '' THEN ps_notes.notes ELSE EXCLUDED.notes END, transcript=CASE WHEN EXCLUDED.read_err <> '' THEN ps_notes.transcript ELSE EXCLUDED.transcript END, read_err=EXCLUDED.read_err, updated_at=now()`,
    [n.fileId, n.eventId || "", n.member || "", n.title || "", n.company || "", n.coKey || "", n.start || null, n.url || "", n.notes || "", n.transcript || "", n.err || "", n.kind || "", n.extNames || "", !!n.extJoined]);
}
//   DOC の話か・見積や送付の言葉が出たかを、SQL の正規表現で決める（保存のときと、前に読んだ分の付け直しで同じ式を使う）
//   「DOCサポート」（読み取り用のアカウント名）と「人間ドック」は DOC の話ではないので外してから見る
const PS_TXT = `regexp_replace(regexp_replace(coalesce(notes,'') || ' ' || coalesce(transcript,''), 'DOC ?サポート|人間ドック', '', 'g'), '\\s+', ' ', 'g')`;
//   言葉は4つだけにしぼる（2026-12-02 田中さん「DOC・どこでもオープンカンパニー・AIカジュアル面談・AIチャットボット」）。
//   前は「オープンカンパニー」（インターンの催しの言葉）や「ドック」でも拾っていて、DOC と関係ない会議が多く入っていた
const PS_DOC_RE = `(^|[^A-Za-z])DOC([^A-Za-z]|$)|どこでもオープンカンパニー|AI ?カジュアル面談|AI ?チャット ?ボット`;
const PS_DOC_SQL = `(${PS_TXT} ~ '${PS_DOC_RE}')`;
const PS_DOC_N_SQL = `(SELECT count(*) FROM regexp_matches(${PS_TXT}, '${PS_DOC_RE}', 'g'))::int`;
const PS_DOC_SNIP_SQL = `coalesce((regexp_match(${PS_TXT}, '(.{0,40}(${PS_DOC_RE}).{0,40})'))[1], '')`;
//   見積見込み：「見積」と一緒に「送ります・お送り・送付・ください・いただけ・ほしい・お願い・出します」が出たときだけ（2026-12-02 田中さん
//   「見積を送りますとか見積くださいっていう言葉が拾えているものだけに『見積見込み』のタグ」）。「資料をお送りします」だけでは付けない
const PS_QUOTE_SQL = `coalesce((regexp_match(${PS_TXT}, '(.{0,40}(見積[^。？?]{0,15}(送り|送付|お送り|ください|下さい|いただけ|頂け|いただき|頂き|ほしい|欲しい|お願い|出し|提出)|(送り|送付|お送り|出し)[^。？?]{0,8}見積).{0,40})'))[1], '')`;
const PS_MARK_SET = `doc_hit = ${PS_DOC_SQL}, quote_snip = CASE WHEN ${PS_DOC_SQL} THEN ${PS_QUOTE_SQL} ELSE '' END, doc_snip = CASE WHEN ${PS_DOC_SQL} THEN ${PS_DOC_SNIP_SQL} ELSE '' END, doc_n = CASE WHEN ${PS_DOC_SQL} THEN ${PS_DOC_N_SQL} ELSE 0 END`;
export async function psDocMark(fileId) { if (!pool) return; await ensurePs(); await pool.query(`UPDATE ps_notes SET ${PS_MARK_SET} WHERE file_id=$1`, [fileId]); }
//   言葉の決まりを変えたときに、全部の印を付け直す（印を消すと、起動後の付け直しで新しい決まりの印が付く）
export async function psDocResetAll() { if (!pool) return; await ensurePs(); await pool.query(`UPDATE ps_notes SET doc_hit = NULL WHERE doc_hit IS NOT NULL`); }
//   まだ印を付けていない分に、少しずつ付ける（一度にやると表が長く止まるので 300 件ずつ）。付けた件数を返す
export async function psDocMarkPending(limit = 300) {
  if (!pool) return 0; await ensurePs();
  const r = await pool.query(`UPDATE ps_notes SET ${PS_MARK_SET} WHERE file_id IN (SELECT file_id FROM ps_notes WHERE doc_hit IS NULL LIMIT $1)`, [limit]);
  return r.rowCount || 0;
}
//   DOC提案履歴：DOC の話をした会議がある会社。見積・送付の言葉が出た会社が分かるように
//   社外の人として数えた名前のうち、4社以上の会議に出てくる人は社内の人（または広告媒体などの取引先の人）とみなす（2026-12-02 田中さん「社内の人間しか参加してないんじゃない？」）。
//   会社のアドレス帳に無い社内の人（グループ会社・入ったばかりの人など）が、社外の人として数えられていたため。お客様の担当者が4社に出ることはまず無い
const PS_FREQ_CTE = `freq AS (SELECT n FROM ps_notes, unnest(string_to_array(ext_names, '、')) AS n WHERE ext_joined AND n <> '' GROUP BY n HAVING count(DISTINCT co_key) >= 4 AND count(DISTINCT member_email) >= 4)`;   // 何社にも・何人ものメンバーの会議に出る人。同じお客様が会議名の違いで何社分かに分かれても、会うのは同じ担当なので社内とはみなさない
//   お客様との会議か：社外の人がメモの参加者にいる、または予定名に会社らしい言葉（株式会社・法人・様・御中など）がある。
//   お客様がゲストで入って参加者の欄に出ない会議（例「【DOC同席】株式会社ワイズ・パートナーズ」）も拾うため（2026-12-02 田中さん「DOCの話してるじゃん」）
const PS_EXT_SQL = `((ext_joined AND EXISTS (SELECT 1 FROM unnest(string_to_array(ext_names, '、')) AS x WHERE x <> '' AND x NOT IN (SELECT n FROM freq))) OR title ~ '(株式会社|有限会社|合同会社|合資会社|法人|組合|協会|機構|病院|クリニック|学園|学校|大学|事務所|御中|様|さま|\\(株\\)|（株）)')`;
export async function psExtFreq() { if (!pool) return []; await ensurePs(); return (await pool.query(`WITH ${PS_FREQ_CTE} SELECT n FROM freq`)).rows.map((r) => r.n); }
export async function psProposals() {
  if (!pool) return []; await ensurePs();
  return (await pool.query(`WITH ${PS_FREQ_CTE} SELECT co_key, (array_agg(company ORDER BY start_at DESC))[1] AS company, count(DISTINCT event_id)::int AS n, max(start_at) AS last, array_agg(DISTINCT member_email) AS members,
      count(DISTINCT event_id) FILTER (WHERE quote_snip <> '')::int AS n_quote, (array_agg(quote_snip ORDER BY start_at DESC) FILTER (WHERE quote_snip <> ''))[1] AS snip,
      max(start_at) FILTER (WHERE quote_snip <> '') AS quote_at, bool_or(ext_joined) AS ext, sum(doc_n)::int AS doc_n, (array_agg(doc_snip ORDER BY doc_n DESC, start_at DESC))[1] AS doc_snip
    FROM ps_notes WHERE doc_hit AND ${PS_EXT_SQL} AND co_key <> '' GROUP BY co_key ORDER BY max(start_at) DESC`)).rows;   // 社外の人が参加した会議だけ（2026-12-02 田中さん「社内の人間しか参加してないんじゃない？」）
}
export async function psNoteCounts() {
  if (!pool) return {}; await ensurePs();
  return (await pool.query(`SELECT count(*) FILTER (WHERE kind <> 'video' AND (notes <> '' OR transcript <> ''))::int AS notes, count(*) FILTER (WHERE kind = 'video')::int AS videos, count(*) FILTER (WHERE read_err <> '' AND notes = '' AND transcript = '')::int AS failed FROM ps_notes`)).rows[0] || {};
}
export async function psCompanies() {
  if (!pool) return []; await ensurePs();
  return (await pool.query(`SELECT co_key, (array_agg(company ORDER BY start_at DESC))[1] AS company, count(DISTINCT event_id)::int AS n, max(start_at) AS last, array_agg(DISTINCT member_email) AS members,
      count(DISTINCT event_id) FILTER (WHERE ext_joined)::int AS n_ext, count(*) FILTER (WHERE read_err = '' OR notes <> '' OR transcript <> '')::int AS n_read
    FROM ps_notes WHERE co_key <> '' GROUP BY co_key ORDER BY max(start_at) DESC`)).rows;
}
export async function psCompanyNotes(coKey) {
  if (!pool) return []; await ensurePs();
  return (await pool.query(`SELECT file_id, event_id, kind, member_email, title, company, start_at, url, notes, transcript, read_err, ext_names, ext_joined, doc_hit, quote_snip, doc_snip, doc_n FROM ps_notes WHERE co_key=$1 ORDER BY start_at DESC`, [coKey])).rows;
}


// ===== NEOEN（全社の接点ナビ）から拡張機能で読んだ接点（2026-12-05 田中さん「NEOEN の6万社の接点を kincall のかけるで」）=====
//   NEOEN は Apps Script の画面で、元データ（BigQuery）は直接読めない。田中さんの Chrome の拡張機能（kinbot-ext）が NEOEN の画面の中で
//   navSearch / navParts を呼び、結果をそのまま送ってくる。会社名から「株式会社」などと空白を除いた名前（co_key）でまとめる
const NEOEN_KEY_SQL = (col) => `lower(regexp_replace(normalize(coalesce(${col},''), NFKC), '株式会社|有限会社|合同会社|\\(株\\)|[[:space:]]', '', 'g'))`;
let _neoenReady = false;
async function neoenEnsure() {
  if (_neoenReady || !pool) return; 
  await pool.query(`CREATE TABLE IF NOT EXISTS neoen_contacts (co_key TEXT PRIMARY KEY, name TEXT, status TEXT, data JSONB, requested_at TIMESTAMPTZ, fetched_at TIMESTAMPTZ)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS neoen_contacts_status ON neoen_contacts (status, requested_at DESC)`);
  _neoenReady = true;
}
export function neoenKey(s) { return String(s || "").normalize("NFKC").replace(/株式会社|有限会社|合同会社|\(株\)|\s/g, "").toLowerCase(); }
export async function neoenGet(name) {
  if (!pool) return null; await neoenEnsure();
  const k = neoenKey(name); if (!k) return null;
  return (await pool.query(`SELECT co_key, name, status, data, requested_at, fetched_at FROM neoen_contacts WHERE co_key = $1`, [k])).rows[0] || null;
}
//   かけるで開いた会社を、拡張機能に先に取ってもらう（まだ取れていないときだけ）
export async function neoenRequest(name, force = false) {
  if (!pool) return; await neoenEnsure();
  const k = neoenKey(name); if (!k) return;
  //   force（手で「読み直す」）のときは、読み終わっていても読み直しに回す（前の中身は読み直せるまで残す）
  await pool.query(`INSERT INTO neoen_contacts (co_key, name, status, requested_at) VALUES ($1, $2, 'queued', now())
    ON CONFLICT (co_key) DO UPDATE SET requested_at = now(), status = CASE WHEN NOT $3 AND neoen_contacts.status IN ('ok','none','many') THEN neoen_contacts.status ELSE 'queued' END`, [k, String(name).slice(0, 200), !!force]);
}
//   拡張機能が次に取りにいく会社（2026-12-05 田中さん「自動で毎日新しいものは読み取る」）
//   ① かけるで開いた・「先に読む」にした会社 ② リストに入ったのにまだ読んでいない会社（新しいリスト・足した会社）
//   ③ 前に読んでから1日たった会社を、古い順に（NEOEN に新しい接点が増えていないかの確かめ。増えていなければ中身は読まない）
//   読めなかった会社は1時間たてば読み直す。対象のリストは、閉じていない・隠していないもの全部（「kincall にある会社」と同じ範囲。2026-12-05）
const NEOEN_EACH = process.env.NEOEN_EACH === "1";   // 1社ずつの自動の読み直しを戻すときだけ 1
export async function neoenTodo(limit = 10) {
  if (!pool) return []; await neoenEnsure();
  const n = Math.max(1, Math.min(50, Number(limit) || 10));
  //   前の数（total・last）は、人や履歴の中身（parts）まで読めている会社だけ渡す（まとめ読みで数だけある会社は、中身を読みにいく）
  const q1 = (await pool.query(`SELECT name, CASE WHEN jsonb_typeof(data->'parts') = 'object' THEN data->'pick'->>'total' END AS total, CASE WHEN jsonb_typeof(data->'parts') = 'object' THEN data->'pick'->>'last' END AS last FROM neoen_contacts WHERE status = 'queued' ORDER BY requested_at DESC NULLS LAST LIMIT $1`, [n])).rows;
  //   2026-12-05 まとめ読み（NEOEN の「リストに接点を追加」）に切り替えたので、1社ずつはかけるで開いた会社などの待ちだけ（費用を抑える）
  if (q1.length >= n || !NEOEN_EACH) return q1;
  const q2 = (await pool.query(`
    WITH lists AS (SELECT l.id FROM call_lists l WHERE NOT l.closed AND NOT coalesce(l.hidden, false)),
         tk AS (SELECT DISTINCT ON (${NEOEN_KEY_SQL("t.company")}) ${NEOEN_KEY_SQL("t.company")} AS k, t.company AS name
                  FROM call_targets t WHERE t.list_id IN (SELECT id FROM lists) AND coalesce(btrim(t.company),'') <> '')
    SELECT tk.name, c.data->'pick'->>'total' AS total, c.data->'pick'->>'last' AS last
      FROM tk LEFT JOIN neoen_contacts c ON c.co_key = tk.k
     WHERE tk.k <> '' AND (c.co_key IS NULL
        OR (c.status = 'err' AND c.fetched_at < now() - interval '1 hour')
        OR (c.status IN ('ok','none','many') AND c.fetched_at < now() - interval '1 day'))
     ORDER BY (c.co_key IS NULL) DESC, c.fetched_at ASC NULLS FIRST
     LIMIT $1`, [n - q1.length])).rows;
  return [...q1, ...q2];
}
//   確かめたが NEOEN の数が前と同じだったとき：読んだ日だけ新しくする
export async function neoenTouch(name) {
  if (!pool) return; await neoenEnsure();
  const k = neoenKey(name); if (!k) return;
  await pool.query(`UPDATE neoen_contacts SET fetched_at = now(), status = CASE WHEN status = 'queued' AND data ? 'pick' THEN 'ok' ELSE status END WHERE co_key = $1`, [k]);
}
export async function neoenSave(name, status, data) {
  if (!pool) return; await neoenEnsure();
  const k = neoenKey(name); if (!k) return;
  await pool.query(`INSERT INTO neoen_contacts (co_key, name, status, data, fetched_at) VALUES ($1, $2, $3, $4, now())
    ON CONFLICT (co_key) DO UPDATE SET name = EXCLUDED.name, status = EXCLUDED.status, data = EXCLUDED.data, fetched_at = now()`, [k, String(name).slice(0, 200), String(status).slice(0, 20), JSON.stringify(data || null)]);
}
export async function neoenStats() {
  if (!pool) return {}; await neoenEnsure();
  const rows = (await pool.query(`SELECT status, count(*)::int AS n, max(fetched_at) AS last FROM neoen_contacts GROUP BY 1`)).rows;
  return Object.fromEntries(rows.map((r) => [r.status || "", { n: r.n, last: r.last }]));
}

//   取り込みページ（kincall「NEOEN 接点」）用：リストごとに、何社読めたか（2026-12-05 田中さん「kincallにNEOENの情報を蓄積させるページ」）
//   読めなかった会社（err）は1時間たてば読み直す（上の neoenTodo）。手で「先に読む」を押した会社は queued にして先頭に回す
export async function neoenOverview() {
  if (!pool) return { lists: [], recent: [] }; await neoenEnsure();
  const lists = (await pool.query(`
    WITH tg AS (SELECT t.list_id, ${NEOEN_KEY_SQL("t.company")} AS k FROM call_targets t JOIN call_lists l ON l.id = t.list_id
                 WHERE NOT l.closed AND NOT coalesce(l.hidden, false) AND coalesce(btrim(t.company),'') <> '' GROUP BY 1, 2),
         act AS (SELECT t2.list_id, max(cl.at) AS last_call FROM call_logs cl JOIN call_targets t2 ON t2.id = cl.target_id WHERE cl.at > now() - interval '60 days' GROUP BY 1)
    SELECT l.id, l.name, count(tg.k)::int AS n,
           count(c.co_key) FILTER (WHERE c.status = 'ok')::int AS ok,
           count(c.co_key) FILTER (WHERE c.status IN ('none','many'))::int AS miss,
           count(c.co_key) FILTER (WHERE c.status = 'queued')::int AS queued,
           count(c.co_key) FILTER (WHERE c.status = 'err')::int AS err,
           act.last_call
      FROM call_lists l JOIN tg ON tg.list_id = l.id
      LEFT JOIN neoen_contacts c ON c.co_key = tg.k
      LEFT JOIN act ON act.list_id = l.id
     GROUP BY l.id, l.name, act.last_call
     ORDER BY act.last_call DESC NULLS LAST, l.id DESC LIMIT 80`)).rows;
  return { lists };
}
export async function neoenRecent({ q = "", status = "", limit = 60 } = {}) {
  if (!pool) return []; await neoenEnsure();
  const k = neoenKey(q); const st = ["ok", "none", "many", "err", "queued"].includes(status) ? status : "";
  return (await pool.query(`SELECT name, status, fetched_at, requested_at,
      data->'pick'->>'name' AS nname, data->'pick'->>'total' AS total, data->'pick'->>'last' AS last, data->'pick'->'units' AS units,
      data->>'error' AS error, data->>'partsErr' AS parts_err, jsonb_array_length(CASE WHEN jsonb_typeof(data->'cands') = 'array' THEN data->'cands' ELSE '[]'::jsonb END) AS ncand
    FROM neoen_contacts WHERE ($1 = '' OR co_key LIKE '%' || $1 || '%') AND ($2 = '' OR status = $2)
    ORDER BY coalesce(fetched_at, requested_at) DESC NULLS LAST LIMIT $3`, [k, st, Math.max(1, Math.min(300, Number(limit) || 60))])).rows;
}
//   リストの会社をまとめて「先に読む」に入れる（読み終わっている会社はそのまま）
export async function neoenQueueList(listId) {
  if (!pool) return 0; await neoenEnsure();
  const r = await pool.query(`INSERT INTO neoen_contacts (co_key, name, status, requested_at)
      SELECT DISTINCT ON (${NEOEN_KEY_SQL("company")}) ${NEOEN_KEY_SQL("company")}, company, 'queued', now() FROM call_targets
       WHERE list_id = $1 AND coalesce(btrim(company),'') <> '' AND ${NEOEN_KEY_SQL("company")} <> ''
    ON CONFLICT (co_key) DO UPDATE SET requested_at = now(), status = 'queued' WHERE neoen_contacts.status NOT IN ('ok','none','many')`, [Number(listId)]);
  return r.rowCount || 0;
}

//   kincall と NEOEN の照らし合わせ（2026-12-05 田中さん「kincallにはなくNEOENにはある企業数、NEOENにはなくkincallにはある企業数」）
//   kincall の会社＝閉じていない・隠していないリストの会社（会社名の鍵で1社に数える）
export async function neoenCompare() {
  if (!pool) return null; await neoenEnsure();
  const r = (await pool.query(`
    WITH tk AS (SELECT DISTINCT ${NEOEN_KEY_SQL("t.company")} AS k FROM call_targets t JOIN call_lists l ON l.id = t.list_id
                 WHERE NOT l.closed AND NOT coalesce(l.hidden, false) AND coalesce(btrim(t.company),'') <> '')
    SELECT count(*)::int AS kc,
           count(*) FILTER (WHERE c.status = 'ok' OR (c.status = 'queued' AND c.data ? 'pick'))::int AS both,
           count(*) FILTER (WHERE c.status = 'none')::int AS kc_only,
           count(*) FILTER (WHERE c.status = 'many')::int AS many,
           count(*) FILTER (WHERE c.co_key IS NULL OR c.status = 'err' OR (c.status = 'queued' AND NOT c.data ? 'pick'))::int AS unread,
           count(DISTINCT c.data->'pick'->>'nkey') FILTER (WHERE c.data ? 'pick')::int AS nkeys
      FROM tk LEFT JOIN neoen_contacts c ON c.co_key = tk.k WHERE tk.k <> ''`)).rows[0];
  return r;
}

//   NEOEN の仕事（拡張機能に呼んでもらう関数）の表（2026-12-05）
let _neoenJobReady = false;
async function neoenJobEnsure() {
  if (_neoenJobReady || !pool) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS neoen_jobs (id SERIAL PRIMARY KEY, kind TEXT, fn TEXT, args JSONB, meta JSONB, status TEXT DEFAULT 'queued', result JSONB, error TEXT, taken_by TEXT, created_at TIMESTAMPTZ DEFAULT now(), taken_at TIMESTAMPTZ, done_at TIMESTAMPTZ)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS neoen_jobs_status ON neoen_jobs (status, id)`);
  _neoenJobReady = true;
}
export async function neoenJobAdd(kind, fn, args, meta) {
  if (!pool) return null; await neoenJobEnsure();
  return (await pool.query(`INSERT INTO neoen_jobs (kind, fn, args, meta) VALUES ($1, $2, $3, $4) RETURNING id`, [String(kind).slice(0, 40), fn, JSON.stringify(args || []), meta ? JSON.stringify(meta) : null])).rows[0].id;
}
//   受け取って10分たっても返事が無い仕事は、もう一度渡す（タブを閉じたときなど）
export async function neoenJobTake(by, limit = 2) {
  if (!pool) return []; await neoenJobEnsure();
  return (await pool.query(`UPDATE neoen_jobs SET status = 'running', taken_at = now(), taken_by = $1
    WHERE id IN (SELECT id FROM neoen_jobs WHERE status = 'queued' OR (status = 'running' AND taken_at < now() - interval '10 minutes') ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED)
    RETURNING id, fn, args`, [String(by || "").slice(0, 200), Math.max(1, Math.min(10, limit))])).rows;
}
export const neoenJobHooks = [];   // 仕事が終わったときに結果を貯める処理（index.js で足す）
export async function neoenJobDone(id, ok, v, error) {
  if (!pool) return; await neoenJobEnsure();
  const r = (await pool.query(`UPDATE neoen_jobs SET status = $2, result = $3, error = $4, done_at = now() WHERE id = $1 RETURNING id, kind, fn, args, meta`, [id, ok ? "done" : "err", JSON.stringify(v === undefined ? null : v), error || null])).rows[0];
  if (r && ok) for (const h of neoenJobHooks) { try { await h(r, v); } catch (e) { console.error("[neoen job hook]", e.message); } }
}
export async function neoenJobGet(id) {
  if (!pool) return null; await neoenJobEnsure();
  return (await pool.query(`SELECT * FROM neoen_jobs WHERE id = $1`, [id])).rows[0] || null;
}
export async function neoenJobList() {
  if (!pool) return []; await neoenJobEnsure();
  return (await pool.query(`SELECT id, kind, fn, left(args::text, 200) AS args, status, error, taken_by, created_at, done_at, length(result::text) AS size FROM neoen_jobs ORDER BY id DESC LIMIT 100`)).rows;
}

//   まとめ読み（NEOEN の「リストに接点を追加」＝ navAttach）（2026-12-06）
//   kincall の会社名を1,000社ずつ渡し、返ってきた行（接点の数・事業部・一番会っている人・先方担当者・取引履歴・優先度）を会社ごとに貯める
export async function neoenAttachTargets(onlyNew) {
  if (!pool) return []; await neoenEnsure();
  return (await pool.query(`
    WITH tk AS (SELECT DISTINCT ON (${NEOEN_KEY_SQL("t.company")}) ${NEOEN_KEY_SQL("t.company")} AS k, btrim(t.company) AS name
                  FROM call_targets t JOIN call_lists l ON l.id = t.list_id
                 WHERE NOT l.closed AND NOT coalesce(l.hidden, false) AND coalesce(btrim(t.company),'') <> '')
    SELECT tk.name FROM tk LEFT JOIN neoen_contacts c ON c.co_key = tk.k
     WHERE tk.k <> '' AND ($1::boolean = false OR c.co_key IS NULL OR c.status = 'err' OR NOT (c.data ? 'attach' OR jsonb_typeof(c.data->'parts') = 'object'))
     ORDER BY tk.name`, [!!onlyNew])).rows.map((r) => r.name);
}
export async function neoenAttachSave(rows) {
  if (!pool) return 0; await neoenEnsure();
  let n = 0;
  for (const r of rows || []) {
    const input = String((r && r.input) || "").trim(); const k = neoenKey(input); if (!k) continue;
    const found = !!(r.name && r.nkey && Number(r.units) > 0);
    const attach = { top: r.top || "", contact: r.contact || "", deal: r.deal || "", dealUnits: r.dealUnits || "", unitNames: r.unitNames || "", rank: r.rank || "", at: new Date().toISOString() };
    const pick = found ? { name: r.name, nkey: r.nkey, total: r.total, units: r.units, people: r.people, last: r.last, industry: r.industry || "" } : null;
    //   前に1社ずつ読んだ中身（parts）は残す。数が変わっていたら、中身は古いので次にかけるで開いたとき読み直す
    await pool.query(`INSERT INTO neoen_contacts (co_key, name, status, data, fetched_at) VALUES ($1, $2, $3, $4, now())
      ON CONFLICT (co_key) DO UPDATE SET name = EXCLUDED.name, fetched_at = now(),
        status = CASE WHEN neoen_contacts.status = 'queued' THEN 'queued' ELSE EXCLUDED.status END,
        data = coalesce(neoen_contacts.data, '{}'::jsonb) - 'error' || jsonb_build_object('attach', EXCLUDED.data->'attach') ||
               CASE WHEN EXCLUDED.data ? 'pick' THEN jsonb_build_object('pick', EXCLUDED.data->'pick') ELSE '{}'::jsonb END`,
      [k, input.slice(0, 200), found ? "ok" : "none", JSON.stringify(pick ? { pick, attach } : { attach })]);
    n++;
  }
  return n;
}
export async function neoenJobPending(kind) {
  if (!pool) return 0; await neoenJobEnsure();
  return (await pool.query(`SELECT count(*)::int AS n FROM neoen_jobs WHERE kind = $1 AND status IN ('queued','running')`, [kind])).rows[0].n;
}

//   リードの並び用：会社名ごとの NEOEN の接点（数・最後に会った日・優先度）をまとめて引く（2026-12-06 田中さん「接点あるリードはないリードよりも上に」）
export async function neoenTotalsByNames(names) {
  if (!pool || !names || !names.length) return {}; await neoenEnsure();
  const keys = [...new Set(names.map(neoenKey).filter(Boolean))];
  if (!keys.length) return {};
  const rows = (await pool.query(`SELECT co_key, (data->'pick'->>'total')::int AS total, data->'pick'->>'last' AS last, data->'attach'->>'rank' AS rank
      FROM neoen_contacts WHERE co_key = ANY($1::text[]) AND data ? 'pick'`, [keys])).rows;
  return Object.fromEntries(rows.filter((r) => r.total > 0).map((r) => [r.co_key, { total: r.total, last: r.last || "", rank: r.rank || "" }]));
}

//   会社ごとの「読んだチャット → そのときのメッセージ数」（無ければ null。拡張機能が増えたチャットだけ読み直すため。2026-12-06）
export async function kxDocAiKnownMsgs() {
  if (!pool) return new Map(); await ensureKxDocAi();
  const m = new Map(); for (const r of (await pool.query(`SELECT company_id, session_key, msgs FROM kinxs_docai_chats WHERE jsonb_array_length(COALESCE(qa, '[]'::jsonb)) > 0`)).rows) { if (!m.has(r.company_id)) m.set(r.company_id, {}); m.get(r.company_id)[r.session_key] = r.msgs == null ? null : Number(r.msgs); }
  return m;
}

// ===== Claude Code にスキルを入れるコマンドの番号（2026-12-08 田中さん「10分以内はやばい。無制限でできるように」）=====
const ccHash = (code) => crypto.createHash("sha256").update(String(code || "")).digest("hex");
export async function ccSkillCodeSave(owner, isAdmin, code) {
  if (!pool) throw new Error("データベースにつながっていません");
  await pool.query(`DELETE FROM cc_skill_codes WHERE owner = $1`, [owner]);   // 1人1つ。作り直したら前のは使えない
  await pool.query(`INSERT INTO cc_skill_codes (code_hash, owner, is_admin) VALUES ($1, $2, $3)`, [ccHash(code), owner, !!isAdmin]);
}
// 使ったら消す（1回きり）。無ければ null
export async function ccSkillCodeTake(code) {
  if (!pool) return null;
  const { rows } = await pool.query(`DELETE FROM cc_skill_codes WHERE code_hash = $1 RETURNING owner, is_admin, created_at`, [ccHash(code)]);
  return rows[0] || null;
}
export async function ccSkillCodeStatus(owner) {
  if (!pool) return null;
  const { rows } = await pool.query(`SELECT created_at FROM cc_skill_codes WHERE owner = $1`, [owner]);
  return rows[0] ? rows[0].created_at : null;
}

// ===== Claude チャットで読む（読み取り専用）の鍵（2026-12-09 田中さん：組織の許可をもらって作成）=====
export async function ccReadKeySave(owner, isAdmin, key) {
  if (!pool) throw new Error("データベースにつながっていません");
  await pool.query(`DELETE FROM cc_read_keys WHERE owner = $1`, [owner]);
  await pool.query(`INSERT INTO cc_read_keys (key_hash, owner, is_admin) VALUES ($1, $2, $3)`, [ccHash(key), owner, !!isAdmin]);
}
export async function ccReadKeyFind(key) {
  if (!pool) return null;
  const { rows } = await pool.query(`UPDATE cc_read_keys SET last_used = now() WHERE key_hash = $1 RETURNING owner, is_admin`, [ccHash(key)]);
  return rows[0] || null;
}
export async function ccReadKeyStatus(owner) {
  if (!pool) return null;
  const { rows } = await pool.query(`SELECT created_at, last_used FROM cc_read_keys WHERE owner = $1`, [owner]);
  return rows[0] || null;
}
export async function ccReadKeyDelete(owner) {
  if (!pool) return 0;
  const r = await pool.query(`DELETE FROM cc_read_keys WHERE owner = $1`, [owner]); return r.rowCount;
}

// ── kincloud（kinXs の資料置き場）（2026-12-15 田中さん「打ち合わせをした順に企業カードが出てきて、資料を格納させることができる」）
// 会社のカードに入れた資料（使わないにした資料は出さない）。中身（bytes）は読まない
export async function kcCloudDocs() {
  if (!pool) return [];
  //   「使わない」にした資料でも、カードに入れたものは出す（送った資料をあとから入れることがあるため）
  const { rows } = await pool.query(
    `SELECT f.id, f.name, f.filename, f.mime, f.size, i.created_at, f.uploaded_by, i.account_id AS kc_account, i.folder_id AS kc_folder, (f.drive_file_id IS NOT NULL) AS big
       FROM kc_items i JOIN doc_files f ON f.id = i.doc_id ORDER BY i.created_at DESC LIMIT 8000`);
  return rows;
}
// 資料を会社のカードに入れる（入っていればフォルダだけ変える）
export async function kcCloudAttach(docId, accountId, folderId = null, by = null) {
  if (!pool || !accountId) return null;
  const { rows } = await pool.query(
    `INSERT INTO kc_items (account_id, doc_id, folder_id, created_by) SELECT $2, id, $3, $4 FROM doc_files WHERE id = $1
     ON CONFLICT (account_id, doc_id) DO UPDATE SET folder_id = EXCLUDED.folder_id RETURNING doc_id AS id, account_id AS kc_account, folder_id AS kc_folder`, [docId, accountId, folderId || null, by]);
  return rows[0] || null;
}
// カードから外す（資料そのもの・送ったリンク・閲覧の記録は消さない）
export async function kcCloudDetach(docId, accountId) {
  if (!pool) return null;
  const { rows } = await pool.query(`DELETE FROM kc_items WHERE account_id = $1 AND doc_id = $2 RETURNING doc_id AS id`, [accountId, docId]);
  if (rows[0]) await pool.query(`UPDATE doc_files SET kc_account = NULL, kc_folder = NULL WHERE id = $1 AND kc_account = $2`, [docId, accountId]).catch(() => {});
  return rows[0] || null;
}
export async function kcFolders() {
  if (!pool) return [];
  const { rows } = await pool.query(`SELECT id, account_id, name, created_by, created_at FROM kc_folders ORDER BY created_at`);
  return rows;
}
export async function kcFolderAdd(accountId, name, by) {
  if (!pool) return null;
  const { rows } = await pool.query(`INSERT INTO kc_folders (account_id, name, created_by) VALUES ($1, $2, $3) RETURNING id, account_id, name`, [accountId, name, by || null]);
  return rows[0] || null;
}
export async function kcFolderGet(id) {
  if (!pool) return null;
  const { rows } = await pool.query(`SELECT id, account_id, name FROM kc_folders WHERE id = $1`, [id]);
  return rows[0] || null;
}
export async function kcFolderRename(id, name) {
  if (!pool) return null;
  const { rows } = await pool.query(`UPDATE kc_folders SET name = $2 WHERE id = $1 RETURNING id, name`, [id, name]);
  return rows[0] || null;
}
// フォルダを消しても、中の資料は消さない（フォルダの外＝カードの直下に戻す）
export async function kcFolderDelete(id) {
  if (!pool) return null;
  //   フォルダのリンクは、消したときの中身のまま残す（お客様に送ったリンクが急に空にならないように）
  await pool.query(`UPDATE doc_links SET kc_folder_id = NULL WHERE kc_folder_id = $1`, [id]);
  await pool.query(`UPDATE kc_items SET folder_id = NULL WHERE folder_id = $1`, [id]);
  const { rows } = await pool.query(`DELETE FROM kc_folders WHERE id = $1 RETURNING id, name`, [id]);
  return rows[0] || null;
}
// 資料をフォルダに移す（null でフォルダの外へ）
export async function kcDocMove(docId, folderId, accountId) {
  if (!pool) return null;
  const { rows } = await pool.query(`UPDATE kc_items SET folder_id = $2 WHERE doc_id = $1 AND account_id = $3 RETURNING doc_id AS id, account_id AS kc_account, folder_id AS kc_folder`, [docId, folderId || null, accountId]);
  return rows[0] || null;
}
// 資料がいま入っているフォルダ（カードから外した・入っていないときは null）
export async function kcFolderOfDoc(docId, accountId) {
  if (!pool) return null;
  const { rows } = await pool.query(`SELECT folder_id FROM kc_items WHERE account_id = $1 AND doc_id = $2`, [accountId, docId]);
  return (rows[0] && rows[0].folder_id) || null;
}
// リンクを「このフォルダのリンク」にする
export async function setDocLinkFolder(slugs, folderId) {
  if (!pool || !slugs.length) return 0;
  const { rowCount } = await pool.query(`UPDATE doc_links SET kc_folder_id = $2 WHERE slug = ANY($1::text[]) AND bundle_parent IS NULL`, [slugs, folderId]);
  return rowCount || 0;
}
// フォルダのリンクの中身を、いまのフォルダの中身にそろえる（2026-12-22 田中さん「ファイルを追加しても一度発行したリンクでも追加したものをみれるようにしたい」）
//   ・入れた資料：送り先・期限・合言葉を親のリンクから写して子のリンクを足す（25MB を超える資料は、その資料だけ1週間。大きい資料を出しっぱなしにしない決まりのまま）
//   ・出した資料：リンクからも消す（間違えて入れたものを引っこめられるように）。閲覧の記録は残し、また入れたら同じ子を戻す
//   ・同じフォルダを同時に直すと子が二重にできるので、フォルダごとに順番に行う
const KC_FOLDER_LINK_MAX = 50, KC_BIG_DOC = 25 * 1024 * 1024;
const _kcFolderQ = new Map();
export function syncFolderLinks(folderId) {
  const id = parseInt(folderId, 10); if (!pool || !id) return Promise.resolve({ links: 0 });
  const p = (_kcFolderQ.get(id) || Promise.resolve()).catch(() => {}).then(() => syncFolderLinksCore(id));
  _kcFolderQ.set(id, p); p.finally(() => { if (_kcFolderQ.get(id) === p) _kcFolderQ.delete(id); }).catch(() => {});
  return p;
}
async function syncFolderLinksCore(folderId) {
  const { rows: links } = await pool.query(`SELECT slug, doc_id, bundle_slugs, expires_at FROM doc_links WHERE kc_folder_id = $1 AND NOT revoked AND bundle_parent IS NULL AND (expires_at IS NULL OR expires_at > now())`, [folderId]);
  if (!links.length) return { links: 0, added: 0, removed: 0 };
  const { rows: docs } = await pool.query(`SELECT i.doc_id, COALESCE(f.size,0)::bigint AS size FROM kc_items i JOIN doc_files f ON f.id = i.doc_id WHERE i.folder_id = $1 ORDER BY i.created_at, i.doc_id`, [folderId]);
  const want = new Set(docs.map((d) => d.doc_id)); let added = 0, removed = 0;
  for (const l of links) {
    const { rows: kids } = await pool.query(`SELECT slug, doc_id FROM doc_links WHERE bundle_parent = $1 ORDER BY id`, [l.slug]);
    const docOf = new Map([[l.slug, l.doc_id], ...kids.map((k) => [k.slug, k.doc_id])]);
    const slugOf = new Map(); for (const k of kids) if (!slugOf.has(k.doc_id)) slugOf.set(k.doc_id, k.slug); slugOf.set(l.doc_id, l.slug);
    const cur = Array.isArray(l.bundle_slugs) ? l.bundle_slugs : [l.slug];
    const next = cur.filter((sl) => want.has(docOf.get(sl))); const has = new Set(next.map((sl) => docOf.get(sl)));
    removed += cur.length - next.length;
    for (const d of docs) {
      if (has.has(d.doc_id) || next.length >= KC_FOLDER_LINK_MAX) continue;
      let sl = slugOf.get(d.doc_id);
      if (!sl) {
        sl = randomSlug(12);
        await pool.query(
          `INSERT INTO doc_links (slug, doc_id, company, contact, email, owner, note, expires_at, pass_hash, ask_name, bundle_parent)
           SELECT $2, $3, company, contact, email, owner, note, CASE WHEN $4::boolean THEN LEAST(COALESCE(expires_at, now() + interval '7 days'), now() + interval '7 days') ELSE expires_at END, pass_hash, ask_name, slug
             FROM doc_links WHERE slug = $1`, [l.slug, sl, d.doc_id, Number(d.size) > KC_BIG_DOC]);
      }
      if (sl === l.slug) next.unshift(sl); else next.push(sl);   // 親の資料は、いつもいちばん前
      has.add(d.doc_id); added++;
    }
    if (JSON.stringify(cur) === JSON.stringify(next) && Array.isArray(l.bundle_slugs)) continue;
    await pool.query(`UPDATE doc_links SET bundle_slugs = $2::jsonb WHERE slug = $1`, [l.slug, JSON.stringify(next)]);
    await pool.query(`UPDATE doc_links SET revoked = NOT (slug = ANY($2::text[])) WHERE bundle_parent = $1`, [l.slug, next]);
  }
  if (added || removed) console.log(`[kincloud] フォルダ ${folderId} のリンク ${links.length}本の中身をそろえました（足した ${added}・消した ${removed}）`);
  return { links: links.length, added, removed };
}
// 送ったリンク（会社名つき）と閲覧のまとめ。会社への振り分けは呼ぶ側で会社名を正規化して行う
export async function kcCloudLinks() {
  if (!pool) return [];
  const { rows } = await pool.query(
    `SELECT l.slug, l.doc_id, l.company, l.contact, l.email, l.created_at, l.owner,
            f.name AS doc_name, f.mime AS doc_mime, f.filename AS doc_filename, l.bundle_slugs, l.kc_folder_id,
            (SELECT array_agg(c.doc_id) FROM doc_links c WHERE l.bundle_slugs IS NOT NULL AND c.slug IN (SELECT jsonb_array_elements_text(l.bundle_slugs))) AS bundle_doc_ids,
            COALESCE(v.cnt,0)::int AS view_count, COALESCE(v.secs,0)::int AS total_seconds, v.last_at AS viewed_at
       FROM doc_links l
       JOIN doc_files f ON f.id = l.doc_id
       LEFT JOIN (SELECT link_id, count(*) cnt, sum(seconds) secs, max(last_at) last_at FROM doc_views GROUP BY link_id) v ON v.link_id = l.id
      WHERE NOT l.revoked AND l.bundle_parent IS NULL AND COALESCE(l.company,'') <> ''
      ORDER BY l.created_at DESC LIMIT 8000`);
  return rows;
}

// ── 空間エディタの「書きかえる前」の控え（2026-12-16）
// ── 制作タスク
export async function kxProdCoNo(name, accountId) {
  if (!pool || !name) return null;
  const { rows } = await pool.query(`INSERT INTO kx_prod_cos (name, account_id) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET account_id = COALESCE(kx_prod_cos.account_id, EXCLUDED.account_id) RETURNING no`, [name, accountId || null]);
  return rows[0] ? rows[0].no : null;
}
export async function kxProdList() {
  if (!pool) return [];
  const { rows } = await pool.query(`SELECT id, co_no, co_name, account_id, request, kind, scene, work_type, place_spec, place_note, src, src_note, to_char(due, 'YYYY-MM-DD') AS due, to_char(due_material, 'YYYY-MM-DD') AS due_material, to_char(due_confirm, 'YYYY-MM-DD') AS due_confirm, to_char(due_bv, 'YYYY-MM-DD') AS due_bv, assignee, status, to_char(requested_on, 'YYYY-MM-DD') AS requested_on, ball_at, next_note, to_char(done_on, 'YYYY-MM-DD') AS done_on, created_by, updated_at,
    (SELECT count(*)::int FROM kx_prod_updates u WHERE u.task_id = kx_prod_tasks.id AND NOT u.deleted) AS n_updates,
    (SELECT count(*)::int FROM kx_prod_files f WHERE f.task_id = kx_prod_tasks.id AND NOT f.deleted) AS n_files
    FROM kx_prod_tasks WHERE NOT deleted ORDER BY (status = '完了'), due NULLS LAST, id`);
  return rows;
}
// 自動で作るときの重なりの確かめ：同じ印（src_key）があるか／その会社の最近の制作タスクの依頼内容
export async function kxProdKeyExists(key) {
  if (!pool || !key) return false; const { rows } = await pool.query(`SELECT 1 FROM kx_prod_tasks WHERE src_key = $1 LIMIT 1`, [key]); return rows.length > 0;
}
export async function kxProdRecent(accountId, days = 60) {
  if (!pool || !accountId) return []; const { rows } = await pool.query(`SELECT request FROM kx_prod_tasks WHERE account_id = $1 AND created_at > now() - ($2 || ' days')::interval`, [accountId, String(days)]); return rows;
}
export async function kxProdAutoMailAssignees() {
  if (!pool) return []; const { rows } = await pool.query(`SELECT id, assignee FROM kx_prod_tasks WHERE created_by LIKE 'kinXs（%' AND assignee LIKE '%@%'`); return rows;
}
export async function kxProdThread(taskId) {
  if (!pool) return { updates: [], files: [], log: [] };
  const u = (await pool.query(`SELECT id, body, by_user, mentions, created_at FROM kx_prod_updates WHERE task_id = $1 AND NOT deleted ORDER BY created_at DESC`, [taskId])).rows;
  const f = (await pool.query(`SELECT id, update_id, name, mime, size, by_user, created_at FROM kx_prod_files WHERE task_id = $1 AND NOT deleted ORDER BY created_at DESC`, [taskId])).rows;
  const l = (await pool.query(`SELECT id, by_user, field, old_val, new_val, created_at FROM kx_prod_log WHERE task_id = $1 ORDER BY created_at DESC LIMIT 300`, [taskId])).rows;
  return { updates: u, files: f, log: l };
}
export async function kxProdUpdateAdd(taskId, body, byUser, mentions) {
  const { rows } = await pool.query(`INSERT INTO kx_prod_updates (task_id, body, by_user, mentions) VALUES ($1,$2,$3,$4) RETURNING id`, [taskId, body, byUser, mentions || []]); return rows[0].id;
}
export async function kxProdUpdateGet(id) { const { rows } = await pool.query(`SELECT * FROM kx_prod_updates WHERE id = $1`, [id]); return rows[0] || null; }
export async function kxProdUpdateDel(id) { await pool.query(`UPDATE kx_prod_updates SET deleted = true WHERE id = $1`, [id]); await pool.query(`UPDATE kx_prod_files SET deleted = true WHERE update_id = $1`, [id]); }
export async function kxProdFileAdd(taskId, updateId, f, byUser) {
  const { rows } = await pool.query(`INSERT INTO kx_prod_files (task_id, update_id, name, mime, size, data, by_user) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [taskId, updateId || null, f.name, f.mime, f.data.length, f.data, byUser]); return rows[0].id;
}
export async function kxProdFileGet(id) { const { rows } = await pool.query(`SELECT * FROM kx_prod_files WHERE id = $1 AND NOT deleted`, [id]); return rows[0] || null; }
export async function kxProdFileDel(id) { await pool.query(`UPDATE kx_prod_files SET deleted = true WHERE id = $1`, [id]); }
export async function kxProdLogAdd(taskId, byUser, rows) {
  if (!pool || !rows.length) return;
  for (const r of rows) await pool.query(`INSERT INTO kx_prod_log (task_id, by_user, field, old_val, new_val) VALUES ($1,$2,$3,$4,$5)`, [taskId, byUser, r.field, r.old == null ? null : String(r.old).slice(0, 500), r.new == null ? null : String(r.new).slice(0, 500)]);
}
export async function kxProdGet(id) {
  if (!pool) return null;
  const { rows } = await pool.query(`SELECT * FROM kx_prod_tasks WHERE id = $1`, [id]); return rows[0] || null;
}
export async function kxProdAdd(t) {
  if (!pool) return null;
  const { rows } = await pool.query(`INSERT INTO kx_prod_tasks (co_no, co_name, account_id, request, kind, due, assignee, status, requested_on, ball_at, next_note, created_by, scene, work_type, place_spec, place_note, src, src_key, src_note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9::date, (now() AT TIME ZONE 'Asia/Tokyo')::date),now(),$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`, [t.co_no, t.co_name, t.account_id, t.request, t.kind, t.due, t.assignee, t.status || "対応前", t.requested_on || null, t.next_note, t.created_by, t.scene || null, t.work_type || null, t.place_spec || null, t.place_note || null, t.src || null, t.src_key || null, t.src_note || null]);
  return rows[0] ? rows[0].id : null;
}
export async function kxProdUpdate(id, patch) {
  if (!pool) return false; const keys = Object.keys(patch); if (!keys.length) return true;
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(", ");
  const r = await pool.query(`UPDATE kx_prod_tasks SET ${sets}, updated_at = now() WHERE id = $1`, [id, ...keys.map((k) => patch[k])]);
  return r.rowCount > 0;
}
// ===== 空間の間取り図（2026-12-21 田中さん「左下に3Dと間取り図で切り替えられるボタン」）
//   間取り図の画像と、場面のピンの位置は kinbot だけに持つ（お客様の空間には書かない）。site ごとに1行（data は JSON）
let _smP = null;
function ensureSpaceMap() {
  if (!pool) return Promise.resolve();
  if (!_smP) _smP = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS space_maps (site TEXT PRIMARY KEY, data JSONB NOT NULL, by_user TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    await pool.query(`CREATE TABLE IF NOT EXISTS space_map_images (id SERIAL PRIMARY KEY, site TEXT NOT NULL, mime TEXT NOT NULL, data BYTEA NOT NULL, by_user TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  })().catch((e) => { _smP = null; throw e; });
  return _smP;
}
export async function spaceMapGet(site) {
  if (!pool) return null; await ensureSpaceMap();
  const { rows } = await pool.query(`SELECT data, by_user, updated_at FROM space_maps WHERE site = $1`, [site]);
  return rows[0] || null;
}
export async function spaceMapSet(site, data, by) {
  if (!pool) return false; await ensureSpaceMap();
  await pool.query(`INSERT INTO space_maps (site, data, by_user, updated_at) VALUES ($1,$2,$3,now()) ON CONFLICT (site) DO UPDATE SET data = EXCLUDED.data, by_user = EXCLUDED.by_user, updated_at = now()`, [site, data, by || null]);
  return true;
}
export async function spaceMapImageAdd(site, mime, buf, by) {
  if (!pool) return null; await ensureSpaceMap();
  const { rows } = await pool.query(`INSERT INTO space_map_images (site, mime, data, by_user) VALUES ($1,$2,$3,$4) RETURNING id`, [site, mime, buf, by || null]);
  return rows[0]?.id || null;
}
export async function spaceMapImageGet(id) {
  if (!pool) return null; await ensureSpaceMap();
  const { rows } = await pool.query(`SELECT site, mime, data FROM space_map_images WHERE id = $1`, [id]);
  return rows[0] || null;
}
export async function spaceGroupList(site) {
  if (!pool) return [];
  const { rows } = await pool.query(`SELECT id, scene_id, name, ids, by_user, created_at FROM space_groups WHERE site = $1 ORDER BY id`, [site]);
  return rows;
}
export async function spaceGroupAdd(site, sceneId, name, ids, by) {
  if (!pool) return null;
  const { rows } = await pool.query(`INSERT INTO space_groups (site, scene_id, name, ids, by_user) VALUES ($1,$2,$3,$4,$5) RETURNING id, scene_id, name, ids`, [site, sceneId || null, name || null, ids, by || null]);
  return rows[0] || null;
}
export async function spaceGroupDel(site, id) {
  if (!pool) return false;
  const r = await pool.query(`DELETE FROM space_groups WHERE site = $1 AND id = $2`, [site, id]);
  return r.rowCount > 0;
}
export async function spaceBackupAdd(site, postId, title, content, acf, by) {
  if (!pool) return null;
  const { rows } = await pool.query(`INSERT INTO space_backups (site, post_id, title, content, acf, by_user) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, created_at`, [site, postId, title || "", content || "", acf ? JSON.stringify(acf) : null, by || null]);
  return rows[0] || null;
}
export async function spaceBackupList(site, postId) {
  if (!pool) return [];
  const { rows } = await pool.query(`SELECT id, title, created_at, by_user FROM space_backups WHERE site = $1 AND post_id = $2 ORDER BY created_at DESC LIMIT 20`, [site, postId]);
  return rows;
}
export async function spaceBackupGet(id) {
  if (!pool) return null;
  const { rows } = await pool.query(`SELECT * FROM space_backups WHERE id = $1`, [id]);
  return rows[0] || null;
}
export async function spaceBackupRecent(site) {
  if (!pool) return [];
  const { rows } = await pool.query(`SELECT id, post_id, title, created_at, by_user FROM space_backups WHERE site = $1 ORDER BY created_at DESC LIMIT 30`, [site]);
  return rows;
}
