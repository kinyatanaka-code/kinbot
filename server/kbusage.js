// kinbot 本体（商談・Salesforce・MOCHICA）の「使われ方」を数える（2026-12-16 田中さん）
//
// なぜ作ったか：
//   MOCHICALL は mcusage.js で数えているが、kinbot 本体の機能（画面から呼ばれる API と、
//   コネクタ経由で Claude から呼ばれる MCP のツール）は、どれがどれくらい・何人に使われているかが分からなかった。
//   とくに「コネクタの Claude がどのツールをよく呼んでいるか」を見たい。
//   そこで軽く2つ数える：
//     1. MCP のツールの呼び出し（コネクタ×ツール×人×日で1行。失敗の回数も）
//     2. API の呼び出し（道の形（:id）×人×日で1行。/api/mccall は mcusage が数えているので外す）
//   AI も外のサービスも呼ばない。DB に足すのは小さい表2つだけ。数え損ねても本来の操作は止めない。
//   管理者が読むだけ（GET /api/kb-usage と、コネクタの kinbot_usage）。何も消さない。
import { dbPool, listUsers } from "./db.js";
import { jstDay } from "./mcnormalize.js";

const P = () => dbPool();

let _ready = null;
async function ensure() {
  if (!P()) return false;
  if (!_ready) {
    _ready = (async () => {
      await P().query(`CREATE TABLE IF NOT EXISTS kb_mcp_usage (day DATE NOT NULL, server TEXT NOT NULL, tool TEXT NOT NULL, who TEXT NOT NULL DEFAULT '', n INT NOT NULL DEFAULT 0, err INT NOT NULL DEFAULT 0, PRIMARY KEY (day, server, tool, who))`);
      await P().query(`CREATE TABLE IF NOT EXISTS kb_api_usage (day DATE NOT NULL, route TEXT NOT NULL, who TEXT NOT NULL DEFAULT '', n INT NOT NULL DEFAULT 0, PRIMARY KEY (day, route, who))`);
      return true;
    })().catch((e) => { _ready = null; throw e; });
  }
  return _ready;
}

// ---- メモリにためて、2分ごとにまとめて書く（呼び出しのたびに DB に書くと、そのぶん現場の操作が遅くなるため） ----
const _mcp = new Map();   // "day\tserver\ttool\twho" → { n, err }
const _api = new Map();   // "day\troute\twho" → 回数
let _flushT = null;
function 書く予約() {
  if (_flushT) return;
  _flushT = setTimeout(() => { _flushT = null; flushKbUsage().catch((e) => console.warn("[kb-usage] 使われ方の回数を書けませんでした：", e.message)); }, 2 * 60e3);
  _flushT.unref?.();
}
const だれ = (req) => String((req && req.user) || "").toLowerCase().slice(0, 200);

// MCP のツール（mcp.js の tools/call から呼ぶ）。server はコネクタの名前（kinbot・kincall・kinXs・SHOBO）
export function countMcpTool(server, tool, req, ok) {
  try {
    if (!tool) return;
    const k = `${jstDay()}\t${String(server || "").slice(0, 40)}\t${String(tool).slice(0, 120)}\t${だれ(req)}`;
    const o = _mcp.get(k) || { n: 0, err: 0 }; o.n++; if (!ok) o.err++; _mcp.set(k, o);
    書く予約();
  } catch {}
}

// API（index.js の入口で、返し終わったときに呼ぶ）。道に当たらなかったもの（404）は数えない
const 数えない道 = /^\/api\/mccall(\/|$)/;   // MOCHICALL は mcusage.js（mochicall_usage）で数えている
export function kbUsageMiddleware(req, res, next) {
  if (req.path.startsWith("/api/") && !数えない道.test(req.path)) {
    res.on("finish", () => {
      try {
        if (!req.route || res.statusCode === 404) return;
        const route = `${req.method} ${req.baseUrl || ""}${req.route.path}`;
        const k = `${jstDay()}\t${route.slice(0, 200)}\t${だれ(req)}`;
        _api.set(k, (_api.get(k) || 0) + 1);
        書く予約();
      } catch {}
    });
  }
  next();
}

export async function flushKbUsage() {
  if ((!_mcp.size && !_api.size) || !(await ensure())) return 0;
  const m = [..._mcp.entries()]; _mcp.clear();
  const a = [..._api.entries()]; _api.clear();
  // まとめて1回の INSERT にする（行ごとに書くと数百回 DB を呼ぶことになるため）
  if (m.length) {
    const c = [[], [], [], [], [], []];
    for (const [k, o] of m) { const [day, server, tool, who] = k.split("\t"); c[0].push(day); c[1].push(server); c[2].push(tool); c[3].push(who); c[4].push(o.n); c[5].push(o.err); }
    await P().query(`INSERT INTO kb_mcp_usage (day, server, tool, who, n, err)
      SELECT * FROM unnest($1::date[], $2::text[], $3::text[], $4::text[], $5::int[], $6::int[])
      ON CONFLICT (day, server, tool, who) DO UPDATE SET n = kb_mcp_usage.n + EXCLUDED.n, err = kb_mcp_usage.err + EXCLUDED.err`, c);
  }
  if (a.length) {
    const c = [[], [], [], []];
    for (const [k, n] of a) { const [day, route, who] = k.split("\t"); c[0].push(day); c[1].push(route); c[2].push(who); c[3].push(n); }
    await P().query(`INSERT INTO kb_api_usage (day, route, who, n)
      SELECT * FROM unnest($1::date[], $2::text[], $3::text[], $4::int[])
      ON CONFLICT (day, route, who) DO UPDATE SET n = kb_api_usage.n + EXCLUDED.n`, c);
  }
  return m.length + a.length;
}

// ---- 区分（どの機能のものか）。読む人が「商談」「Salesforce」「MOCHICA」で見分けられるように ----
function mcpCategory(server, tool) {
  const s = String(server || ""), t = String(tool || "");
  if (s === "kincall") return "kincall";
  if (s === "kinXs") return "kinXs";
  if (s === "SHOBO" || /^mochicall_/.test(t)) return "MOCHICALL";
  if (/^sf_/.test(t)) return "Salesforce";
  if (/^mochica_/.test(t)) return "MOCHICA";
  return "商談";
}
const API区分 = [
  [/^\/api\/(mochica|teleapo)(\/|$)/, "MOCHICA"],
  [/^\/api\/(salesforce|sf|sf-autolaunch)(\/|$)/, "Salesforce"],
  [/^\/api\/(calls|apo|shift|interns|inside-shifts|neoen|approach-bans)(\/|$)/, "kincall"],
  [/^\/api\/(kinxs|kincs|cs|ps|kincloud)(\/|$)/, "kinXs"],
];
function apiCategory(route) {
  const p = String(route || "").replace(/^\S+\s+/, "");
  for (const [re, c] of API区分) if (re.test(p)) return c;
  return "商談";
}
// 「kinbot 本体」として既定で見せる区分（kincall・kinXs・MOCHICALL はそれぞれ別に見られるので外す）
const 本体 = new Set(["商談", "Salesforce", "MOCHICA"]);

// ---- 管理者が読む一覧 ----
//   from・to（YYYY-MM-DD・両端を含む。既定は直近7日）、scope＝kinbot（既定。商談・Salesforce・MOCHICA）／all（kincall・kinXs・MOCHICALL も）、
//   limit（API の道を多い順に何件まで出すか。既定60）、registered（[{server, tools}]：一度も呼ばれていないツールを出すため）
export async function kbUsageReport({ from, to, scope, limit, registered } = {}) {
  if (!(await ensure())) throw new Error("データベースにつながっていません");
  await flushKbUsage().catch(() => {});
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
  const toD = ok(to) ? String(to) : jstDay();
  const fromD = ok(from) ? String(from) : new Date(Date.parse(toD + "T00:00:00Z") - 6 * 86400e3).toISOString().slice(0, 10);
  const all = scope === "all";
  const lim = Math.max(1, Math.min(parseInt(limit, 10) || 60, 1000));
  const inScope = (cat) => all || 本体.has(cat);

  // メールアドレスを名前に（人の名前で読めるように）
  const nm = new Map((await listUsers().catch(() => [])).map((u) => [String(u.email || "").toLowerCase(), u.name || u.email]));
  const nameOf = (w) => (w ? nm.get(w) || w : "（だれか分からない）");
  const 人の上位 = (list) => list.sort((x, y) => y.n - x.n).slice(0, 5).map((x) => ({ name: nameOf(x.who), n: x.n }));

  // MCP のツール
  const mr = (await P().query(`SELECT server, tool, who, sum(n)::int AS n, sum(err)::int AS err FROM kb_mcp_usage WHERE day BETWEEN $1 AND $2 GROUP BY 1,2,3`, [fromD, toD])).rows;
  const tools = new Map();
  for (const r of mr) {
    const cat = mcpCategory(r.server, r.tool); if (!inScope(cat)) continue;
    const k = `${r.server}\t${r.tool}`;
    const o = tools.get(k) || { server: r.server, tool: r.tool, category: cat, calls: 0, errors: 0, users: 0, _p: [] };
    o.calls += r.n; o.errors += r.err; if (r.who) { o.users++; o._p.push({ who: r.who, n: r.n }); }
    tools.set(k, o);
  }
  const mcpRows = [...tools.values()].sort((x, y) => y.calls - x.calls).map(({ _p, ...o }) => ({ ...o, people: 人の上位(_p) }));
  const called = new Set(mcpRows.map((r) => `${r.server}\t${r.tool}`));
  const never = [];
  for (const g of registered || []) for (const t of g.tools || []) {
    const cat = mcpCategory(g.server, t.name);
    if (inScope(cat) && !called.has(`${g.server}\t${t.name}`)) never.push({ server: g.server, tool: t.name, category: cat });
  }

  // API の道
  const ar = (await P().query(`SELECT route, who, sum(n)::int AS n FROM kb_api_usage WHERE day BETWEEN $1 AND $2 GROUP BY 1,2`, [fromD, toD])).rows;
  const routes = new Map();
  for (const r of ar) {
    const cat = apiCategory(r.route); if (!inScope(cat)) continue;
    const o = routes.get(r.route) || { route: r.route, category: cat, calls: 0, users: 0, _p: [] };
    o.calls += r.n; if (r.who) { o.users++; o._p.push({ who: r.who, n: r.n }); }
    routes.set(r.route, o);
  }
  const apiAll = [...routes.values()].sort((x, y) => y.calls - x.calls);
  const apiRows = apiAll.slice(0, lim).map(({ _p, ...o }) => ({ ...o, people: 人の上位(_p) }));

  // 区分ごと・人ごとのまとめ（人数は、その区分を1回でも使った人の数）
  const byCat = new Map();
  const catOf = (c) => byCat.get(c) || (byCat.set(c, { category: c, mcpCalls: 0, apiCalls: 0, _u: new Set() }), byCat.get(c));
  const byWho = new Map();
  const whoOf = (w) => byWho.get(w) || (byWho.set(w, { who: w, mcpCalls: 0, apiCalls: 0, _t: new Map() }), byWho.get(w));
  for (const r of mr) {
    const cat = mcpCategory(r.server, r.tool); if (!inScope(cat)) continue;
    const c = catOf(cat); c.mcpCalls += r.n; if (r.who) c._u.add(r.who);
    if (r.who) { const p = whoOf(r.who); p.mcpCalls += r.n; p._t.set(r.tool, (p._t.get(r.tool) || 0) + r.n); }
  }
  for (const r of ar) {
    const cat = apiCategory(r.route); if (!inScope(cat)) continue;
    const c = catOf(cat); c.apiCalls += r.n; if (r.who) c._u.add(r.who);
    if (r.who) whoOf(r.who).apiCalls += r.n;
  }
  const categories = [...byCat.values()].map(({ _u, ...o }) => ({ ...o, users: _u.size })).sort((x, y) => (y.mcpCalls + y.apiCalls) - (x.mcpCalls + x.apiCalls));
  const people = [...byWho.values()].sort((x, y) => (y.mcpCalls + y.apiCalls) - (x.mcpCalls + x.apiCalls)).slice(0, 50)
    .map((p) => ({ name: nameOf(p.who), mcpCalls: p.mcpCalls, apiCalls: p.apiCalls, topTools: [...p._t.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([tool, n]) => ({ tool, n })) }));

  const since = (await P().query(`SELECT (SELECT min(day)::text FROM kb_mcp_usage) AS mcp, (SELECT min(day)::text FROM kb_api_usage) AS api`)).rows[0];
  return {
    ok: true, from: fromD, to: toD, scope: all ? "all" : "kinbot", since,
    note: "この仕組みを入れた日（since）から数えています。それより前の日は 0 です。" +
      (all ? "" : "既定は kinbot 本体（商談・Salesforce・MOCHICA）だけ。kincall・kinXs・MOCHICALL も見るときは scope=all。MOCHICALL のくわしい使われ方は mochicall_usage。") +
      " MCP は Claude のコネクタから呼ばれた回数、API は画面などから呼ばれた回数です。人数はその期間に1回でも使った人の数。読むだけで、何も変えていません。",
    totals: { mcpCalls: mcpRows.reduce((s, r) => s + r.calls, 0), mcpUsers: new Set(mr.filter((r) => r.who && inScope(mcpCategory(r.server, r.tool))).map((r) => r.who)).size,
      apiCalls: apiAll.reduce((s, r) => s + r.calls, 0), apiUsers: new Set(ar.filter((r) => r.who && inScope(apiCategory(r.route))).map((r) => r.who)).size },
    categories,
    mcp: { tools: mcpRows, neverCalled: never },
    api: { routes: apiRows, shown: apiRows.length, total: apiAll.length },
    people,
  };
}
